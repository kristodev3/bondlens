-- One row per /api/chat request: what it cost, how long it took, how it ended.
-- Feeds GET /api/metrics and the daily cost cap.
CREATE TABLE chat_requests (
  id                     bigserial PRIMARY KEY,
  created_at             timestamptz NOT NULL DEFAULT now(),
  question               text NOT NULL,
  outcome                text NOT NULL CHECK (outcome IN ('answered', 'not_found', 'refused', 'rate_limited', 'error')),
  model                  text,
  input_tokens           integer NOT NULL DEFAULT 0,
  output_tokens          integer NOT NULL DEFAULT 0,
  cache_read_tokens      integer NOT NULL DEFAULT 0,
  cache_creation_tokens  integer NOT NULL DEFAULT 0,
  embedding_tokens       integer NOT NULL DEFAULT 0,
  -- NULL when the model has no known price; such rows are reported, not counted as free.
  cost_usd               numeric(12, 6),
  latency_ms             integer NOT NULL,
  retrieval_ms           integer,
  generation_ms          integer
);

CREATE INDEX chat_requests_created_at_idx ON chat_requests (created_at);
