import { z } from "zod";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { env } from "../config.js";
import { getMetrics, nextUtcMidnight, spentTodayUsd } from "../services/metrics.js";

const Percentiles = z.object({ p50: z.number().int().nullable(), p95: z.number().int().nullable() });

const MetricsResponse = z.object({
  budget: z
    .object({
      capUsd: z.number(),
      spentTodayUsd: z.number(),
      remainingUsd: z.number(),
      resetsAt: z.string(),
    })
    .meta({ description: "Daily Claude spend against DAILY_COST_CAP_USD (UTC day)" }),
  days: z.number().int(),
  requests: z.number().int(),
  outcomes: z.object({
    answered: z.number().int(),
    not_found: z.number().int(),
    refused: z.number().int(),
    rate_limited: z.number().int(),
    error: z.number().int(),
  }),
  costUsd: z.object({
    total: z.number(),
    perRequest: z.number().nullable(),
    unpriced: z.number().int().meta({ description: "Requests to a model without a known price" }),
  }),
  tokens: z.object({
    input: z.number().int(),
    output: z.number().int(),
    cacheRead: z.number().int(),
    cacheCreation: z.number().int(),
    embedding: z.number().int(),
  }),
  generationMs: Percentiles.meta({ description: "Claude call latency" }),
  latencyMs: Percentiles.meta({ description: "End-to-end latency, including embedding rate-limit waits" }),
  daily: z.array(z.object({ date: z.string(), requests: z.number().int(), costUsd: z.number() })),
});

export const metricsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    "/api/metrics",
    {
      schema: {
        tags: ["metrics"],
        summary: "Chat volume, cost, and latency over the last N days, plus today's budget",
        querystring: z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }),
        response: { 200: MetricsResponse },
      },
    },
    async (request) => {
      const [metrics, spent] = await Promise.all([getMetrics(request.query.days), spentTodayUsd()]);
      return {
        budget: {
          capUsd: env.DAILY_COST_CAP_USD,
          spentTodayUsd: spent,
          remainingUsd: Math.max(0, env.DAILY_COST_CAP_USD - spent),
          resetsAt: nextUtcMidnight().toISOString(),
        },
        ...metrics,
      };
    },
  );
};
