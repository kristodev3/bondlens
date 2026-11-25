CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title       text NOT NULL,
  filename    text NOT NULL,
  sha256      char(64) NOT NULL UNIQUE,
  size_bytes  integer NOT NULL,
  page_count  integer,
  status      text NOT NULL DEFAULT 'processing'
              CHECK (status IN ('processing', 'ready', 'failed')),
  error       text,
  -- The original PDF is kept in the database so the viewer can open cited pages
  -- without a separate file store. Fine at demo scale (uploads are capped at 20 MB).
  file        bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Chunks never span pages, so every citation maps to exactly one page.
-- vector(1024) matches voyage-4-lite at output_dimension 1024; changing the
-- embedding model or dimension requires a new migration and re-ingestion.
CREATE TABLE chunks (
  id           bigserial PRIMARY KEY,
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index  integer NOT NULL,
  page_number  integer NOT NULL,
  content      text NOT NULL,
  embedding    vector(1024) NOT NULL,
  UNIQUE (document_id, chunk_index)
);

CREATE INDEX chunks_embedding_hnsw ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX chunks_document_id ON chunks (document_id);
