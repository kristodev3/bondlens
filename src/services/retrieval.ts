import { toVector, withTransaction } from "../db.js";

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  pageNumber: number;
  content: string;
  /** Cosine distance: 0 = identical direction, 2 = opposite. */
  distance: number;
}

interface ChunkRow {
  id: string;
  document_id: string;
  title: string;
  page_number: number;
  content: string;
  distance: number;
}

export async function searchChunks(
  queryEmbedding: readonly number[],
  options: { limit: number; documentIds?: readonly string[] | undefined },
): Promise<RetrievedChunk[]> {
  return withTransaction(async (client) => {
    // With a document filter, a plain HNSW scan can return fewer than `limit` rows
    // because filtered-out candidates still use up the search budget. Iterative
    // scan (pgvector >= 0.8) keeps searching; relaxed order is re-sorted below.
    await client.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
    const { rows } = await client.query<ChunkRow>(
      `WITH nearest AS MATERIALIZED (
         SELECT c.id, c.document_id, d.title, c.page_number, c.content,
                c.embedding <=> $1::vector AS distance
           FROM chunks c
           JOIN documents d ON d.id = c.document_id
          WHERE d.status = 'ready'
            AND ($2::uuid[] IS NULL OR c.document_id = ANY($2::uuid[]))
          ORDER BY c.embedding <=> $1::vector
          LIMIT $3
       )
       SELECT * FROM nearest ORDER BY distance`,
      [toVector(queryEmbedding), options.documentIds ?? null, options.limit],
    );
    return rows.map((r) => ({
      chunkId: r.id,
      documentId: r.document_id,
      documentTitle: r.title,
      pageNumber: r.page_number,
      content: r.content,
      distance: r.distance,
    }));
  });
}
