-- Ingestion of a long prospectus can take many minutes on a rate-limited
-- embedding account; expose how far it got.
ALTER TABLE documents
  ADD COLUMN progress smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100);

UPDATE documents SET progress = 100 WHERE status = 'ready';
