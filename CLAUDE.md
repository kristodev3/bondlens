# BondLens

AI research assistant for Indonesian bond prospectuses. Portfolio project demonstrating RAG, tool use (agent), evaluation, and cost/latency monitoring on LLM APIs.

## Stack
- Node.js 24, TypeScript (strict, ESM, NodeNext: relative imports use `.js` extension)
- Fastify 5, Zod 4 (env + request validation), `pg` (no ORM)
- Route schemas in Zod via `fastify-type-provider-zod`; they drive validation and the OpenAPI spec (`@fastify/swagger`, UI at `/docs`)
- PostgreSQL 17 + pgvector via Docker Compose (host port from `DB_PORT`, default 5434)
- Anthropic TypeScript SDK (model from `ANTHROPIC_MODEL`, Haiku in dev)
- Voyage AI embeddings via REST `fetch` (model from `VOYAGE_MODEL`, default voyage-4-lite)
- Frontend (later): Vue 3 + Vite in `web/`, built and served by Fastify in production

## Commands
- `docker compose up -d`: start the database
- `npm run dev`: dev server (tsx watch, loads .env)
- `npm run migrate`: apply `db/migrations/*.sql` (tracked in `schema_migrations`)
- `npm run typecheck`
- `npm test`: unit tests (`node:test`, `src/**/*.test.ts`); keep tested modules free of config/I/O imports
- `npm run smoke`: verify Claude and Voyage connectivity

## Layout
- `src/lib/`: thin clients and pure utilities (PDF, chunking, Voyage, Anthropic)
- `src/services/`: ingestion (background queue), retrieval (pgvector), chat, citations (pure)
- `src/routes/`: Fastify route plugins with Zod schemas

## RAG notes
- Chunks never cross pages, so each citation maps to one page.
- Chat sends chunks as `search_result` blocks (one text block per line) and maps native citations back to pages; see `src/services/citations.ts` for how verbatim quote spans are handled.
- Voyage calls go through one in-process sliding-window limiter sized by `VOYAGE_RPM`/`VOYAGE_TPM` (defaults: free tier, 3 RPM / 10K TPM). Ingestion batches by estimated tokens and leaves one request and 10% of tokens for chat queries. A 300-page prospectus takes ~25 min on the free tier; `documents.progress` reports how far it got.
- `npm run dev` restarts on file save, which interrupts a running ingestion (the document is marked failed on startup).
- Cited spans are often verbatim source copies (84% before the citation guidance in the system prompt, 46% after, on 5 real-prospectus questions). `assembleAnswer` drops a copy only when it restates the sentence before it (same numbers, or 40%+ of its words); copies with new facts stay, so a few answers still read stiffly. Measure this in eval.

## Planned features
1. Ingestion: PDF -> text per page -> chunking with overlap -> Voyage embeddings -> pgvector with document/page metadata
2. RAG chat with clickable page citations; reply "not found in the documents" when the context lacks the answer
3. Tool use: calculateYield, calculateAccruedInterest, compareBonds. Math runs in code, never in the LLM
4. Eval: ~20 Q&A pairs; `npm run eval` reports answer and citation accuracy
5. Monitoring: tokens, USD cost, latency per request; `/metrics` page; prompt caching

## Rules
- Never read, print, or log `.env` or any secret. Config comes only from `src/config.ts` (Zod-validated).
- Call the Anthropic SDK directly; no LangChain or other LLM frameworks.
- Parameterized SQL only. Validate every input with Zod. Every external call has error handling and a timeout.
- Public demo safeguards: per-IP rate limit, file size/type limits, daily cost cap.
- Small, typed, single-responsibility modules. Document trade-offs in commits and README.
- Explain changes to the developer in Indonesian; code, comments, commits, and README in English.
- Do not commit; the developer reviews and commits.

## Status
- [x] Repo bootstrap, Docker Compose + pgvector, env config
- [x] Fastify server + /health, smoke test, Swagger UI at /docs (Night 1)
- [x] Ingestion + RAG + citations (Night 2): document API, background ingestion, `/api/chat` (non-streaming; SSE planned with the UI)
- [ ] Tool use + eval + metrics + Vue UI (Night 3)
