# BondLens

AI research assistant for Indonesian bond prospectuses. Portfolio project demonstrating RAG, tool use (agent), evaluation, and cost/latency monitoring on LLM APIs.

## Stack
- Node.js 24, TypeScript (strict, ESM, NodeNext: relative imports use `.js` extension)
- Fastify 5, Zod 4 (env + request validation), `pg` (no ORM)
- Route schemas in Zod via `fastify-type-provider-zod`; they drive validation and the OpenAPI spec (`@fastify/swagger`, UI at `/docs`)
- PostgreSQL 17 + pgvector via Docker Compose (host port from `DB_PORT`, default 5434)
- Anthropic TypeScript SDK (model from `ANTHROPIC_MODEL`, Haiku in dev)
- Voyage AI embeddings via REST `fetch` (model from `VOYAGE_MODEL`, default voyage-4-lite)
- Frontend: Vue 3 + Vite in `web/` (own package.json, TypeScript 5.9 because vue-tsc needs the classic TS API), built to `web/dist` and served by Fastify (`@fastify/static`) when that folder exists

## Commands
- `docker compose up -d`: start the database
- `npm run dev`: dev server (tsx watch, loads .env)
- `npm run dev:web`: Vite dev server on :5173, proxies `/api` to :3000
- `npm run build` / `npm start`: build the UI, then serve API + UI from one process
- `npm run migrate`: apply `db/migrations/*.sql` (tracked in `schema_migrations`)
- `npm run typecheck`: backend (tsc) and UI (vue-tsc)
- `npm test`: unit tests (`node:test`, `src/**/*.test.ts` and `web/src/**/*.test.ts`); keep tested modules free of config/I/O imports
- `npm run smoke`: verify Claude and Voyage connectivity
- `npm run eval [-- --only id1,id2]`: run `eval/dataset.json` through the real chat pipeline (needs the prospectus uploaded and ready); full results go to `eval/results/` (gitignored). ~10 min on the Voyage free tier, ~$0.03 per run

## Layout
- `src/lib/`: thin clients and pure utilities (PDF, chunking, Voyage, Anthropic)
- `src/services/`: ingestion (background queue), retrieval (pgvector), chat, citations (pure)
- `src/routes/`: Fastify route plugins with Zod schemas; `POST /api/chat/stream` is the SSE variant of `/api/chat` used by the UI (progress events, then one result or error event)
- `web/src/`: `api.ts` (typed client mirroring the route schemas, SSE reader over fetch), `lib/answer.ts` (escape-first Markdown + citation buttons, tested), views for Ask / Documents / Metrics
- `eval/dataset.json`: Q&A cases with expected facts (any-of alternatives) and PDF page numbers; graded deterministically by `src/lib/grading.ts`, no LLM judge
- `src/lib/pricing.ts`: Claude USD prices per model, shared by eval and monitoring
- `src/lib/bond-math.ts`: pure bond math (coupon schedule, accrued interest, YTM by bisection, duration); `src/lib/bond-tools.ts`: Zod schemas -> Claude tool definitions + `runTool` dispatcher

## RAG notes
- Chunks never cross pages, so each citation maps to one page.
- Chat sends chunks as `search_result` blocks (one text block per line) and maps native citations back to pages; see `src/services/citations.ts` for how verbatim quote spans are handled.
- Voyage calls go through one in-process sliding-window limiter sized by `VOYAGE_RPM`/`VOYAGE_TPM` (defaults: free tier, 3 RPM / 10K TPM). Ingestion batches by estimated tokens and leaves one request and 10% of tokens for chat queries. A 300-page prospectus takes ~25 min on the free tier; `documents.progress` reports how far it got.
- `npm run dev` restarts on file save, which interrupts a running ingestion (the document is marked failed on startup).
- Cited spans are often verbatim source copies (84% before the citation guidance in the system prompt, 46% after, on 5 real-prospectus questions). `assembleAnswer` drops a copy only when it restates the sentence before it (same numbers, or 40%+ of its words); copies with new facts stay, so a few answers still read stiffly. Measure this in eval.

## Tool use notes
- `answerQuestion` runs a manual loop (not the beta Tool Runner): usage is summed across rounds, at most 3 tool rounds, then `tool_choice: none` forces an answer. Tool errors go back as `is_error` results, never thrown.
- Coupon dates are generated backward from maturity, so bonds with an irregular last period (e.g. Seri A: coupons on the 20th, maturity 27 May 2022) get a wrong schedule.
- `searchDocuments` (`src/services/search-tool.ts`) lets Claude run its own retrieval when the top 8 chunks lack a fact (e.g. the day count page; eval case `calc-accrued-series-b`). Results come back as `search_result` blocks inside `tool_result`, skipping chunks already sent; `search_result_index` counts all search results in the request in order, so new chunks are appended to the same list `assembleAnswer` maps citations against. Max 2 searches per question: each one is a Voyage request (~20 s wait on the free tier), counted in `timings.retrievalMs`.

## Prompt caching
- Breakpoint on the system prompt: tools + system (~3.9K tokens) are cached across questions (5-minute TTL).
- From tool round 1, top-level automatic caching covers the whole conversation; round 0 is not cached because most questions end there and a cache write costs 1.25x the search results. Revisit if most real questions use tools.
- Measured on 3 eval cases: a yield question went from $0.0038 to $0.0032, a 2-search accrued-interest question from $0.0077 to $0.0052.
- Cost is priced per response (`ChatResult.costUsd`), since Haiku's long-context rate depends on each request's prompt size, not the sum across rounds.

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
- [x] Tool use + eval + metrics + prompt caching + Vue UI (Night 3)
