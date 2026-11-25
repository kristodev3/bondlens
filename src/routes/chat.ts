import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { env } from "../config.js";
import { VoyageError } from "../lib/voyage.js";
import { answerQuestion, type AnswerOptions, type ChatResult } from "../services/chat.js";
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

type ErrorBody = z.infer<typeof ErrorResponse>;

type ChatOutcome =
  | { ok: true; result: ChatResult }
  | { ok: false; status: 502 | 503; headers: Record<string, string>; body: ErrorBody };

/** The daily cost cap, as a ready-to-send 503, or null while there is budget left. */
async function budgetExceeded(): Promise<Extract<ChatOutcome, { ok: false }> | null> {
  // Checked before each request, so concurrent requests can overshoot the cap by a
  // few cents; acceptable for a demo budget.
  if ((await spentTodayUsd()) < env.DAILY_COST_CAP_USD) return null;
  const resetAt = nextUtcMidnight();
  return {
    ok: false,
    status: 503,
    headers: { "Retry-After": String(Math.ceil((resetAt.getTime() - Date.now()) / 1000)) },
    body: {
      error: "daily_budget_exceeded",
      message: `The demo's daily AI budget is used up; it resets at ${resetAt.toISOString()}`,
    },
  };
}

/**
 * Answers one question and records it in chat_requests. Upstream AI failures become
 * 502/503 outcomes; anything else is rethrown.
 */
async function answerAndLog(
  request: FastifyRequest,
  { question, documentIds }: z.infer<typeof ChatRequest>,
  options: AnswerOptions = {},
): Promise<ChatOutcome> {
  const startedAt = performance.now();
  const log = (entry: Partial<ChatRequestLog> & Pick<ChatRequestLog, "outcome">) =>
    recordChatRequest({ ...emptyLog(question, startedAt), ...entry }).catch((err: unknown) =>
      request.log.error({ err }, "failed to record chat metrics"),
    );

  try {
    const result = await answerQuestion(question, documentIds, options);
    await log({
      outcome: result.stopReason === "refusal" ? "refused" : result.found ? "answered" : "not_found",
      model: result.model,
      ...result.usage,
      costUsd: result.costUsd,
      latencyMs: result.latencyMs,
      ...result.timings,
    });
    return { ok: true, result };
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError || (err instanceof VoyageError && err.status === 429)) {
      request.log.warn({ err }, "upstream AI service rate limited");
      await log({ outcome: "rate_limited" });
      return {
        ok: false,
        status: 503,
        headers: { "Retry-After": "60" },
        body: { error: "rate_limited", message: "Too many requests to an AI service; please retry in a minute" },
      };
    }
    await log({ outcome: "error" });
    if (err instanceof Anthropic.APIError || err instanceof VoyageError) {
      request.log.error({ err }, "upstream AI service failed");
      return {
        ok: false,
        status: 502,
        headers: {},
        body: { error: "upstream_unavailable", message: "An AI service is unavailable; please try again shortly" },
      };
    }
    throw err;
  }
}

/** Comment lines keep proxies from closing the stream during long rate-limit waits. */
const SSE_KEEPALIVE_MS = 15_000;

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
      const outcome = (await budgetExceeded()) ?? (await answerAndLog(request, request.body));
      if (outcome.ok) return outcome.result;
      return reply.code(outcome.status).headers(outcome.headers).send(outcome.body);
    },
  );

  app.post(
    "/api/chat/stream",
    {
      config: { rateLimit: { max: 30, timeWindow: "10 minutes" } },
      schema: {
        tags: ["chat"],
        summary: "Ask a question and stream progress as server-sent events",
        description: [
          "Same request and answer as POST /api/chat, sent as `text/event-stream`:",
          "`progress` events ({stage: retrieving | generating | searching | calculating, ...}),",
          "then one `result` event (the /api/chat response body) or one `error` event ({error, message}).",
          "The daily budget check happens before the stream starts and returns a plain 503.",
        ].join(" "),
        body: ChatRequest,
        produces: ["text/event-stream"],
        response: { 503: ErrorResponse },
      },
    },
    async (request, reply) => {
      const exceeded = await budgetExceeded();
      if (exceeded) return reply.code(503).headers(exceeded.headers).send(exceeded.body);

      // From here on the handler writes the response itself.
      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      const send = (event: string, data: unknown) => {
        if (!reply.raw.writableEnded) reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      const keepalive = setInterval(() => reply.raw.write(": keepalive\n\n"), SSE_KEEPALIVE_MS);

      // A closed tab does not cancel the work: it finishes and is still logged and billed.
      try {
        const outcome = await answerAndLog(request, request.body, { onProgress: (p) => send("progress", p) });
        // Parse so the streamed body has exactly the documented /api/chat shape.
        if (outcome.ok) send("result", ChatResponse.parse(outcome.result));
        else send("error", outcome.body);
      } catch (err) {
        request.log.error({ err }, "chat stream failed");
        send("error", { error: "internal_error", message: "Something went wrong; please try again" });
      } finally {
        clearInterval(keepalive);
        reply.raw.end();
      }
    },
  );
};
