import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { env } from "../config.js";
import { SlidingWindowLimiter, type Budget } from "./rate-limiter.js";
import { batchByTokens, estimateTokens } from "./token-batches.js";

export const EMBEDDING_DIMENSIONS = 1024;

const ENDPOINT = "https://api.voyageai.com/v1/embeddings";
const MAX_BATCH_ITEMS = 128;
const MAX_BATCH_TOKENS = 100_000;
const TIMEOUT_MS = 30_000;
const MAX_BACKOFF_MS = 30_000;

// Voyage limits are per minute; a slightly longer window absorbs clock and
// latency differences between our count and theirs.
const limiter = new SlidingWindowLimiter(62_000);

// Queries may use the whole budget. Ingestion leaves one request and 10% of the
// tokens free, so a user can still ask questions while a document is processed.
const QUERY_BUDGET: Budget = { maxRequests: env.VOYAGE_RPM, maxTokens: env.VOYAGE_TPM };
const INGEST_BUDGET: Budget = {
  maxRequests: Math.max(1, env.VOYAGE_RPM - 1),
  maxTokens: Math.floor(env.VOYAGE_TPM * 0.9),
};
// Spread the ingestion token budget evenly over its requests, so the request
// limit and the token limit run out at the same time.
const INGEST_BATCH_TOKENS = Math.min(
  MAX_BATCH_TOKENS,
  Math.floor(INGEST_BUDGET.maxTokens / INGEST_BUDGET.maxRequests),
);

type InputType = "document" | "query";

const EmbeddingResponse = z.object({
  data: z.array(z.object({ index: z.number().int(), embedding: z.array(z.number()) })),
  usage: z.object({ total_tokens: z.number().int() }),
});

export class VoyageError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "VoyageError";
  }
}

export interface EmbeddingResult {
  embeddings: number[][];
  totalTokens: number;
}

export interface EmbeddingPlan {
  batches: number;
  estimatedTokens: number;
  /** Lower bound set by the configured rate limits. */
  estimatedMinutes: number;
}

export function planDocumentEmbedding(texts: readonly string[]): EmbeddingPlan {
  const batches = batchByTokens(texts, INGEST_BATCH_TOKENS, MAX_BATCH_ITEMS);
  const estimatedTokens = batches.reduce((sum, b) => sum + b.estimatedTokens, 0);
  const estimatedMinutes = Math.max(
    estimatedTokens / INGEST_BUDGET.maxTokens,
    batches.length / INGEST_BUDGET.maxRequests,
  );
  return { batches: batches.length, estimatedTokens, estimatedMinutes: Math.ceil(estimatedMinutes) };
}

/**
 * Embeds document chunks in token-sized batches, paced by the shared limiter.
 * Retries generously because ingestion runs in the background.
 */
export async function embedDocuments(
  texts: readonly string[],
  onBatch?: (embeddedCount: number) => Promise<void> | void,
): Promise<EmbeddingResult> {
  const embeddings: number[][] = [];
  let totalTokens = 0;
  for (const batch of batchByTokens(texts, INGEST_BATCH_TOKENS, MAX_BATCH_ITEMS)) {
    const result = await embedBatch(batch.texts, "document", 6, INGEST_BUDGET);
    embeddings.push(...result.embeddings);
    totalTokens += result.totalTokens;
    await onBatch?.(embeddings.length);
  }
  return { embeddings, totalTokens };
}

/** Embeds a search query. Few retries: a user is waiting on the response. */
export async function embedQuery(text: string): Promise<EmbeddingResult> {
  return embedBatch([text], "query", 2, QUERY_BUDGET);
}

async function embedBatch(
  texts: readonly string[],
  inputType: InputType,
  maxRetries: number,
  budget: Budget,
): Promise<EmbeddingResult> {
  const estimated = texts.reduce((sum, t) => sum + estimateTokens(t), 0);
  for (let attempt = 0; ; attempt++) {
    const reservation = await limiter.acquire(Math.min(estimated, budget.maxTokens), budget);
    let res: Response;
    try {
      res = await fetch(ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.VOYAGE_API_KEY}`,
        },
        body: JSON.stringify({
          model: env.VOYAGE_MODEL,
          input: texts,
          input_type: inputType,
          output_dimension: EMBEDDING_DIMENSIONS,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      if (attempt < maxRetries) {
        await sleep(backoffMs(attempt));
        continue;
      }
      throw new VoyageError(`request failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (res.ok) {
      const result = parseResponse(await res.json(), texts.length);
      reservation.tokens = result.totalTokens;
      return result;
    }

    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < maxRetries) {
      await res.body?.cancel();
      await sleep(retryAfterMs(res) ?? backoffMs(attempt));
      continue;
    }
    // The error body is Voyage's message; it never echoes the API key.
    throw new VoyageError(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
  }
}

function parseResponse(json: unknown, expectedCount: number): EmbeddingResult {
  const parsed = EmbeddingResponse.safeParse(json);
  if (!parsed.success) throw new VoyageError("unexpected response shape");
  const data = [...parsed.data.data].sort((a, b) => a.index - b.index);
  if (data.length !== expectedCount) {
    throw new VoyageError(`expected ${expectedCount} embeddings, got ${data.length}`);
  }
  const wrongSize = data.find((d) => d.embedding.length !== EMBEDDING_DIMENSIONS);
  if (wrongSize) {
    throw new VoyageError(`expected ${EMBEDDING_DIMENSIONS} dimensions, got ${wrongSize.embedding.length}`);
  }
  return { embeddings: data.map((d) => d.embedding), totalTokens: parsed.data.usage.total_tokens };
}

function backoffMs(attempt: number): number {
  return Math.min(1_000 * 2 ** attempt, MAX_BACKOFF_MS) + Math.floor(Math.random() * 250);
}

function retryAfterMs(res: Response): number | undefined {
  const seconds = Number(res.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1_000, MAX_BACKOFF_MS * 2) : undefined;
}
