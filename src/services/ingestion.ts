import type { FastifyBaseLogger } from "fastify";
import { pool, toVector, withTransaction } from "../db.js";
import { chunkPages } from "../lib/chunking.js";
import { extractPages } from "../lib/pdf.js";
import { embedDocuments, planDocumentEmbedding, VoyageError } from "../lib/voyage.js";

// Caps embedding cost per upload; a typical prospectus is 150-400 pages.
export const MAX_PAGES = 600;

/** Errors whose message is safe to show to the uploader. */
class IngestionError extends Error {}

// Ingestions run one at a time: it keeps Voyage under its rate limit and bounds
// memory, at the cost of queueing concurrent uploads.
let queue: Promise<void> = Promise.resolve();

export function enqueueIngestion(documentId: string, data: Uint8Array, log: FastifyBaseLogger): void {
  queue = queue.then(() => ingest(documentId, data, log));
}

/**
 * Ingestion runs in-process, so a restart mid-ingestion leaves documents stuck in
 * "processing". Called on startup to mark them failed so they can be re-uploaded.
 */
export async function failInterruptedIngestions(): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE documents
        SET status = 'failed', error = 'Interrupted by a server restart; please upload again', updated_at = now()
      WHERE status = 'processing'`,
  );
  return rowCount ?? 0;
}

async function ingest(documentId: string, data: Uint8Array, log: FastifyBaseLogger): Promise<void> {
  const startedAt = performance.now();
  let pageCount: number | null = null;
  try {
    const pages = await extractPages(data).catch((err: unknown) => {
      log.warn({ err, documentId }, "PDF text extraction failed");
      throw new IngestionError("The PDF could not be read (it may be encrypted or corrupted)");
    });
    pageCount = pages.length;
    if (pages.length > MAX_PAGES) {
      throw new IngestionError(`The PDF has ${pages.length} pages; the limit is ${MAX_PAGES}`);
    }

    const chunks = chunkPages(pages);
    if (chunks.length === 0) {
      throw new IngestionError("No extractable text found; scanned PDFs need OCR, which is not supported yet");
    }

    const texts = chunks.map((c) => c.content);
    const plan = planDocumentEmbedding(texts);
    log.info({ documentId, pages: pageCount, chunks: chunks.length, ...plan }, "embedding document");

    // Progress stops at 99 until the chunks are stored and the document is ready.
    const { embeddings, totalTokens } = await embedDocuments(texts, async (embedded) => {
      const progress = Math.min(99, Math.floor((embedded / texts.length) * 100));
      log.debug({ documentId, embedded, total: texts.length }, "embedding progress");
      await pool.query("UPDATE documents SET progress = $2, updated_at = now() WHERE id = $1", [documentId, progress]);
    });

    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO chunks (document_id, chunk_index, page_number, content, embedding)
         SELECT $1, t.chunk_index, t.page_number, t.content, t.embedding::vector
           FROM unnest($2::int[], $3::int[], $4::text[], $5::text[])
                AS t(chunk_index, page_number, content, embedding)`,
        [
          documentId,
          chunks.map((_, i) => i),
          chunks.map((c) => c.pageNumber),
          chunks.map((c) => c.content),
          embeddings.map(toVector),
        ],
      );
      await client.query(
        `UPDATE documents
            SET status = 'ready', progress = 100, page_count = $2, error = NULL, updated_at = now()
          WHERE id = $1`,
        [documentId, pageCount],
      );
    });

    log.info(
      {
        documentId,
        pages: pageCount,
        chunks: chunks.length,
        embeddingTokens: totalTokens,
        durationMs: Math.round(performance.now() - startedAt),
      },
      "document ingested",
    );
  } catch (err) {
    log.error({ err, documentId }, "document ingestion failed");
    await pool
      .query(`UPDATE documents SET status = 'failed', error = $2, page_count = $3, updated_at = now() WHERE id = $1`, [
        documentId,
        publicMessage(err),
        pageCount,
      ])
      .catch((updateErr: unknown) => log.error({ err: updateErr, documentId }, "could not mark document as failed"));
  }
}

function publicMessage(err: unknown): string {
  if (err instanceof IngestionError) return err.message;
  if (err instanceof VoyageError) {
    return err.status === 429
      ? "The embedding service is rate limiting requests; please try again later"
      : "The embedding service failed; please try again later";
  }
  return "Ingestion failed due to an internal error";
}
