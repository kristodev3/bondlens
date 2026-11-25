import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { VoyageError } from "../lib/voyage.js";
import { answerQuestion } from "../services/chat.js";
import { ErrorResponse } from "./schemas.js";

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
  model: z.string().nullable(),
  stopReason: z.string().nullable(),
  usage: z.object({
    inputTokens: z.number().int(),
    outputTokens: z.number().int(),
    cacheReadInputTokens: z.number().int(),
    cacheCreationInputTokens: z.number().int(),
    embeddingTokens: z.number().int(),
  }),
  latencyMs: z.number().int(),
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
      try {
        return await answerQuestion(request.body.question, request.body.documentIds);
      } catch (err) {
        if (err instanceof Anthropic.RateLimitError || (err instanceof VoyageError && err.status === 429)) {
          request.log.warn({ err }, "upstream AI service rate limited");
          return reply
            .code(503)
            .header("Retry-After", "60")
            .send({ error: "rate_limited", message: "Too many requests to an AI service; please retry in a minute" });
        }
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
