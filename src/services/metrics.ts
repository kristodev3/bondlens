// Per-request chat log, aggregates for GET /api/metrics, and the daily cost cap.
// Days are UTC days (00:00 UTC = 07:00 WIB).
import { pool } from "../db.js";

export type ChatOutcome = "answered" | "not_found" | "refused" | "rate_limited" | "error";

export interface ChatRequestLog {
  question: string;
  outcome: ChatOutcome;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  embeddingTokens: number;
  costUsd: number | null;
  latencyMs: number;
  retrievalMs: number | null;
  generationMs: number | null;
}

export async function recordChatRequest(log: ChatRequestLog): Promise<void> {
  await pool.query(
    `INSERT INTO chat_requests (question, outcome, model, input_tokens, output_tokens, cache_read_tokens,
       cache_creation_tokens, embedding_tokens, cost_usd, latency_ms, retrieval_ms, generation_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      log.question,
      log.outcome,
      log.model,
      log.inputTokens,
      log.outputTokens,
      log.cacheReadInputTokens,
      log.cacheCreationInputTokens,
      log.embeddingTokens,
      log.costUsd,
      log.latencyMs,
      log.retrievalMs,
      log.generationMs,
    ],
  );
}

const START_OF_UTC_DAY = "((now() AT TIME ZONE 'UTC')::date AT TIME ZONE 'UTC')";

/** Claude spend since 00:00 UTC. */
export async function spentTodayUsd(): Promise<number> {
  const { rows } = await pool.query<{ spent: string }>(
    `SELECT coalesce(sum(cost_usd), 0) AS spent FROM chat_requests WHERE created_at >= ${START_OF_UTC_DAY}`,
  );
  return Number(rows[0]!.spent);
}

export function nextUtcMidnight(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

export interface MetricsSummary {
  days: number;
  requests: number;
  outcomes: Record<ChatOutcome, number>;
  costUsd: { total: number; perRequest: number | null; unpriced: number };
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number; embedding: number };
  generationMs: { p50: number | null; p95: number | null };
  latencyMs: { p50: number | null; p95: number | null };
  daily: Array<{ date: string; requests: number; costUsd: number }>;
}

interface SummaryRow {
  requests: number;
  answered: number;
  not_found: number;
  refused: number;
  rate_limited: number;
  error: number;
  cost: string;
  unpriced: number;
  input: string;
  output: string;
  cache_read: string;
  cache_creation: string;
  embedding: string;
  gen_p50: number | null;
  gen_p95: number | null;
  lat_p50: number | null;
  lat_p95: number | null;
}

/** Aggregates over the last `days` UTC days, today included. */
export async function getMetrics(days: number): Promise<MetricsSummary> {
  const since = `${START_OF_UTC_DAY} - ($1::int - 1) * interval '1 day'`;
  const [summary, daily] = await Promise.all([
    pool.query<SummaryRow>(
      `SELECT count(*)::int AS requests,
         count(*) FILTER (WHERE outcome = 'answered')::int AS answered,
         count(*) FILTER (WHERE outcome = 'not_found')::int AS not_found,
         count(*) FILTER (WHERE outcome = 'refused')::int AS refused,
         count(*) FILTER (WHERE outcome = 'rate_limited')::int AS rate_limited,
         count(*) FILTER (WHERE outcome = 'error')::int AS error,
         coalesce(sum(cost_usd), 0) AS cost,
         count(*) FILTER (WHERE cost_usd IS NULL AND model IS NOT NULL)::int AS unpriced,
         coalesce(sum(input_tokens), 0) AS input,
         coalesce(sum(output_tokens), 0) AS output,
         coalesce(sum(cache_read_tokens), 0) AS cache_read,
         coalesce(sum(cache_creation_tokens), 0) AS cache_creation,
         coalesce(sum(embedding_tokens), 0) AS embedding,
         percentile_disc(0.5) WITHIN GROUP (ORDER BY generation_ms) FILTER (WHERE generation_ms > 0) AS gen_p50,
         percentile_disc(0.95) WITHIN GROUP (ORDER BY generation_ms) FILTER (WHERE generation_ms > 0) AS gen_p95,
         percentile_disc(0.5) WITHIN GROUP (ORDER BY latency_ms) AS lat_p50,
         percentile_disc(0.95) WITHIN GROUP (ORDER BY latency_ms) AS lat_p95
       FROM chat_requests WHERE created_at >= ${since}`,
      [days],
    ),
    pool.query<{ date: string; requests: number; cost: string }>(
      `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date,
         count(*)::int AS requests, coalesce(sum(cost_usd), 0) AS cost
       FROM chat_requests WHERE created_at >= ${since}
       GROUP BY 1 ORDER BY 1`,
      [days],
    ),
  ]);

  const s = summary.rows[0]!;
  const total = Number(s.cost);
  return {
    days,
    requests: s.requests,
    outcomes: {
      answered: s.answered,
      not_found: s.not_found,
      refused: s.refused,
      rate_limited: s.rate_limited,
      error: s.error,
    },
    costUsd: { total, perRequest: s.requests ? total / s.requests : null, unpriced: s.unpriced },
    tokens: {
      input: Number(s.input),
      output: Number(s.output),
      cacheRead: Number(s.cache_read),
      cacheCreation: Number(s.cache_creation),
      embedding: Number(s.embedding),
    },
    generationMs: { p50: s.gen_p50, p95: s.gen_p95 },
    latencyMs: { p50: s.lat_p50, p95: s.lat_p95 },
    daily: daily.rows.map((r) => ({ date: r.date, requests: r.requests, costUsd: Number(r.cost) })),
  };
}
