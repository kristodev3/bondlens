import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { env } from "../config.js";
import { VoyageError } from "../lib/voyage.js";
import { answerQuestion } from "../services/chat.js";
import { nextUtcMidnight, recordChatRequest, spentTodayUsd, type ChatRequestLog } from "../services/metrics.js";
import { ErrorResponse } from "./schemas.js";

/** A log row for a request that failed before producing usage numbers. */
function emptyLog(question: string, startedAt: number): ChatRequestLog {
  return {
    question,
    outcome: "error",
    model: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    embeddingTokens: 0,
    costUsd: null,
    latencyMs: Math.round(performance.now() - startedAt),
    retrievalMs: null,
    generationMs: null,
  };
}

const ChatRequest = z.object({
  question: z.string().trim().min(3).max(2_000),
  documentIds: z
    .array(z.uuid())
    .min(1)
    .max(20)
    .optional()
    .meta({ description: "Restrict the search to these documents; omit to search all ready documents" }),
});

const ChatResponse = z.object({
  answer: z.string().meta({ description: "Answer text with [n] markers that refer to `sources`" }),
  found: z.boolean().meta({ description: "False when the documents did not contain the answer" }),
  sources: z.array(
    z.object({
      id: z.number().int(),
      documentId: z.uuid(),
      documentTitle: z.string(),
      pageNumber: z.number().int(),
      quotes: z.array(z.string()).meta({ description: "Source lines cited from this page" }),
    }),
  ),
  calculations: z
    .array(
      z.object({
        tool: z.string(),
        input: z.unknown().meta({ description: "Arguments Claude passed to the tool" }),
        output: z.unknown().meta({ description: "Tool result; null when `error` is set" }),
        error: z.string().nullable(),
      }),
    )
    .meta({ description: "Bond calculations run in code (yield, accrued interest, comparison), in call order" }),
  searches: z
    .array(
      z.object({
        query: z.string(),
        pages: z.array(z.number().int()).meta({ description: "Pages of the new excerpts found" }),
        error: z.string().nullable(),
      }),
    )
    .meta({ description: "Follow-up searches Claude ran when the first excerpts lacked a fact" }),
  model: z.string().nullable(),
  stopReason: z.string().nullable(),
  costUsd: z.number().nullable().meta({ description: "Claude cost in USD; null when the model has no known price" }),
  usage: z.object({
    inputTokens: z.number().int(),
    outputTokens: z.number().int(),
    cacheReadInputTokens: z.number().int(),
    cacheCreationInputTokens: z.number().int(),
    embeddingTokens: z.number().int(),
  }),
  latencyMs: z.number().int(),
  timings: z.object({
    retrievalMs: z.number().int().meta({ description: "Query embeddings (including rate-limit waits) and vector searches, follow-up searches included" }),
    generationMs: z.number().int().meta({ description: "Claude calls and calculation tools; 0 when skipped" }),
  }),
});

export const chatRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    "/api/chat",
    {
      config: { rateLimit: { max: 30, timeWindow: "10 minutes" } },
      schema: {
        tags: ["chat"],
        summary: "Ask a question about the uploaded prospectuses",
        body: ChatRequest,
        response: { 200: ChatResponse, 502: ErrorResponse, 503: ErrorResponse },
      },
    },
    async (request, reply) => {
      const { question, documentIds } = request.body;

      // Checked before each request, so concurrent requests can overshoot the cap by a
      // few cents; acceptable for a demo budget.
      if ((await spentTodayUsd()) >= env.DAILY_COST_CAP_USD) {
        const resetAt = nextUtcMidnight();
        return reply
          .code(503)
          .header("Retry-After", String(Math.ceil((resetAt.getTime() - Date.now()) / 1000)))
          .send({
            error: "daily_budget_exceeded",
            message: `The demo's daily AI budget is used up; it resets at ${resetAt.toISOString()}`,
          });
      }

      const startedAt = performance.now();
      const log = (entry: Partial<ChatRequestLog> & Pick<ChatRequestLog, "outcome">) =>
        recordChatRequest({ ...emptyLog(question, startedAt), ...entry }).catch((err: unknown) =>
          request.log.error({ err }, "failed to record chat metrics"),
        );

      try {
        const result = await answerQuestion(question, documentIds);
        await log({
          outcome: result.stopReason === "refusal" ? "refused" : result.found ? "answered" : "not_found",
          model: result.model,
          ...result.usage,
          costUsd: result.costUsd,
          latencyMs: result.latencyMs,
          ...result.timings,
        });
        return result;
      } catch (err) {
        if (err instanceof Anthropic.RateLimitError || (err instanceof VoyageError && err.status === 429)) {
          request.log.warn({ err }, "upstream AI service rate limited");
          await log({ outcome: "rate_limited" });
          return reply
            .code(503)
            .header("Retry-After", "60")
            .send({ error: "rate_limited", message: "Too many requests to an AI service; please retry in a minute" });
        }
        await log({ outcome: "error" });
        if (err instanceof Anthropic.APIError || err instanceof VoyageError) {
          request.log.error({ err }, "upstream AI service failed");
          return reply
            .code(502)
            .send({ error: "upstream_unavailable", message: "An AI service is unavailable; please try again shortly" });
        }
        throw err;
      }
    },
  );
};
