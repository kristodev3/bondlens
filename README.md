# BondLens

An AI research assistant for Indonesian bond prospectuses. Upload a prospectus PDF, ask questions in Indonesian or English, and get answers grounded in the document with clickable page citations. Yields, accrued interest, and bond comparisons are computed in code through tool calls, never by the model.

It is a portfolio project that shows retrieval-augmented generation (RAG), tool use, deterministic evaluation, and cost and latency monitoring on the Claude API, without an LLM framework.

## What it does

- **Cited answers.** Each statement links to the prospectus page and the source lines it came from; clicking a marker opens the cited page of the PDF.
- **Says "not found" instead of guessing.** When the documents do not contain the answer, it replies "Informasi tersebut tidak ditemukan dalam dokumen."
- **Bond math in code.** Claude calls `calculateYield`, `calculateAccruedInterest`, or `compareBonds` with inputs it reads from the prospectus (coupon, maturity, frequency, day count) and from the question (price, date, amount). Results and inputs are shown next to the answer.
- **Follow-up retrieval.** When the first excerpts miss a fact a calculation needs (often the day count convention), Claude runs its own `searchDocuments` query, up to twice per question.
- **Monitoring.** Every question is logged with tokens, USD cost, latency, and outcome; the Metrics tab and `GET /api/metrics` summarize them, and a daily cost cap protects the public demo.

## Architecture

```
PDF ─► text per page ─► chunks (1,500 chars, 200 overlap, never across pages)
    ─► Voyage embeddings ─► PostgreSQL + pgvector

question ─► Voyage query embedding ─► top 8 chunks (cosine, HNSW)
         ─► Claude (chunks as search_result blocks, citations on)
              ├─ tool_use: calculateYield / calculateAccruedInterest / compareBonds ─► src/lib/bond-math.ts
              └─ tool_use: searchDocuments ─► more chunks, appended as search_result blocks
         ─► answer with [n] markers mapped back to pages
```

| Layer | Choice |
| --- | --- |
| API | Node.js 24, TypeScript (strict), Fastify 5, Zod 4 schemas that drive validation and the OpenAPI spec at `/docs` |
| Data | PostgreSQL 17 with pgvector (Docker Compose), plain parameterized SQL through `pg` |
| Models | Claude through the Anthropic TypeScript SDK (Haiku in development); Voyage AI embeddings through `fetch` |
| UI | Vue 3 and Vite in `web/`, served by Fastify in production; progress streams over server-sent events |

## Running locally

Requirements: Node.js 24, Docker, an Anthropic API key, and a Voyage AI API key (the free tier works).

```bash
cp .env.example .env          # fill in POSTGRES_PASSWORD, DATABASE_URL, ANTHROPIC_API_KEY, VOYAGE_API_KEY
npm install                   # also installs web/ dependencies
docker compose up -d          # PostgreSQL + pgvector on localhost:5434
npm run migrate
npm run smoke                 # optional: checks Claude and Voyage connectivity
```

Development, in two terminals:

```bash
npm run dev       # API on http://localhost:3000 (Swagger UI at /docs)
npm run dev:web   # UI on http://localhost:5173, proxying /api to the API
```

Production-style, one process:

```bash
npm run build     # builds web/dist
npm start         # API and UI on http://localhost:3000
```

Other commands: `npm test` (unit tests), `npm run typecheck` (API and UI), `npm run eval` (see below).

## Evaluation

`eval/dataset.json` holds 28 questions about one real prospectus: facts such as coupon rates, maturity dates, covenants and fees, two calculation questions, and three questions whose answer is not in the document. `npm run eval` sends each through the real pipeline and grades it deterministically, with no LLM judge:

- **Answer accuracy:** every expected fact appears in the answer (each fact lists accepted spellings, such as `10,50%` or `10,5%`).
- **Citation accuracy:** at least one cited page is among the pages that hold the answer.
- **Tool accuracy:** calculation questions called the expected tool without errors.
- **Not-found accuracy:** questions outside the document get the not-found reply.

Latest full run (26 November 2026, `claude-haiku-5-5`, `voyage-4-lite`):

| Metric | Result |
| --- | --- |
| Answer accuracy | 24/25 in the full run; 25/25 after accepting one more spelling |
| Citation accuracy | 25/25 (100%) |
| Tool accuracy | 2/2 |
| Not-found accuracy | 3/3 |
| Answers that copy a cited line verbatim | 22/28 (79%) |
| Claude cost | $0.052 for 28 questions, about $0.002 per question |
| Claude latency, p50 | 5.6 s |

The one miss in the full run was the leverage covenant answer, which said "5 banding 1", a correct spelling the dataset did not list. The dataset now accepts it and that case passes. End-to-end latency is dominated by waits for the Voyage free tier (3 requests per minute), so it is not reported as a product number.

## Design decisions and trade-offs

- **No LLM framework.** The Anthropic SDK is called directly, so every request, token, and retry is visible and logged.
- **Chunks never cross pages.** Every citation then maps to exactly one page, at the cost of losing context that spans a page break (mitigated by 200-character overlap within a page).
- **Native citations with one text block per line.** Chunks are sent as `search_result` blocks split into lines, so citations point at specific lines rather than whole chunks. Claude still copies many cited lines verbatim; `assembleAnswer` drops a copy only when it restates the sentence before it, so some answers read stiffly.
- **Manual tool loop instead of the SDK's beta Tool Runner.** The loop prices each response separately (Haiku's long-context rate depends on each request's size, not the total), caps tool rounds at 3, and then forces an answer with `tool_choice: none`. Tool errors go back to Claude as `is_error` results.
- **Tool schemas from Zod.** The same schema produces the JSON schema Claude sees and validates the input Claude sends.
- **Searches are capped at 2 per question.** Each one is a Voyage request; on the free tier (3 requests per minute) one search can add about 20 seconds.
- **Prompt caching where it pays.** Tools and system prompt (about 3,900 tokens) are cached across questions. The conversation is cached only from the second tool round, because most questions finish in one round and a cache write costs 1.25 times the input price. Measured: a yield question went from $0.0038 to $0.0032, and an accrued-interest question with two searches from $0.0077 to $0.0052.
- **Progress streaming, not token streaming.** The UI shows progress events (searching, calculating, writing) and then the full answer, because citation markers are placed after the whole response is known.
- **Public demo safeguards.** Per-IP rate limits on chat and upload, a 20 MB PDF-only upload limit, and a daily Claude cost cap (`DAILY_COST_CAP_USD`) checked before each question.

## Known limitations

- There is no authentication. Anyone who can reach the server can upload, rename, delete, and read documents, so it listens on `127.0.0.1` by default. Deploying it (including in a container) requires `HOST=0.0.0.0` and access control in front. Rate limits and the daily Claude cost cap restrain spending but are not access control.
- Coupon dates are generated backward from the maturity date, so a bond with an irregular last period (for example Seri A in the eval prospectus: coupons on the 20th, maturity on 27 May) gets a wrong schedule.
- Each question is answered on its own; there is no conversation memory between questions.
- On the Voyage free tier, ingesting a 300-page prospectus takes about 25 minutes, and a question that triggers follow-up searches can take a minute.
- Closing the browser tab does not cancel a running question; it finishes and is billed and logged.

## Project layout

```
src/lib/        thin clients (Anthropic, Voyage, PDF) and pure utilities (chunking, bond math, grading, pricing)
src/services/   ingestion queue, retrieval, chat loop, citations, search tool, metrics
src/routes/     Fastify routes with Zod schemas
db/migrations/  SQL migrations, applied by npm run migrate
eval/           dataset.json (results/ is gitignored)
web/            Vue 3 UI
```

## License

[MIT](LICENSE)
