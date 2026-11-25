// Runs eval/dataset.json through the real chat pipeline and reports answer accuracy,
// citation accuracy, cost, and latency. Usage: npm run eval [-- --only id1,id2]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { pool } from "../src/db.js";
import { EvalDataset, grade, percentile, type Grade } from "../src/lib/grading.js";
import { answerQuestion, type ChatResult } from "../src/services/chat.js";

const evalDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../eval");

interface CaseResult {
  id: string;
  question: string;
  kind: "answerable" | "not-found";
  grade: Grade | null;
  error: string | null;
  answer: string | null;
  citedPages: number[];
  calculations: ChatResult["calculations"];
  searches: ChatResult["searches"];
  model: string | null;
  usage: ChatResult["usage"] | null;
  costUsd: number | null;
  latencyMs: number | null;
  timings: ChatResult["timings"] | null;
}

const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${n}/${d} (${Math.round((100 * n) / d)}%)`);

try {
  const { values } = parseArgs({ options: { only: { type: "string" } } });
  const only = values.only ? new Set(values.only.split(",").map((s) => s.trim())) : null;

  const dataset = EvalDataset.parse(JSON.parse(await readFile(path.join(evalDir, "dataset.json"), "utf8")));
  const cases = dataset.cases.filter((c) => !only || only.has(c.id));
  if (cases.length === 0) throw new Error("no cases selected");

  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM documents WHERE title = $1 AND status = 'ready' ORDER BY created_at DESC LIMIT 1",
    [dataset.document],
  );
  const documentId = rows[0]?.id;
  if (!documentId) throw new Error(`document "${dataset.document}" is not uploaded or not ready`);

  console.log(`Running ${cases.length} case(s) against "${dataset.document}". Voyage free tier paces queries at ~3/min.\n`);

  const results: CaseResult[] = [];
  for (const [i, testCase] of cases.entries()) {
    const kind = "notFound" in testCase ? "not-found" : "answerable";
    const base = { id: testCase.id, question: testCase.question, kind } as const;
    let result: CaseResult;
    try {
      const chat = await answerQuestion(testCase.question, [documentId]);
      result = {
        ...base,
        grade: grade(testCase, chat),
        error: null,
        answer: chat.answer,
        citedPages: [...new Set(chat.sources.map((s) => s.pageNumber))],
        calculations: chat.calculations,
        searches: chat.searches,
        model: chat.model,
        usage: chat.usage,
        costUsd: chat.costUsd,
        latencyMs: chat.latencyMs,
        timings: chat.timings,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result = { ...base, grade: null, error: message, answer: null, citedPages: [], calculations: [], searches: [], model: null, usage: null, costUsd: null, latencyMs: null, timings: null };
    }
    results.push(result);

    const g = result.grade;
    const status = result.error ? "ERROR" : g!.correct ? "PASS " : "FAIL ";
    const cite = g?.citationHit === null || !g ? "" : g.citationHit ? " cite:ok" : " cite:MISS";
    const detail = result.error ?? (g!.missing.length ? `missing ${g!.missing.map((m) => m.join("|")).join(", ")}` : "");
    const tools = g?.toolHit === null || !g ? "" : g.toolHit ? " tools:ok" : " tools:MISS";
    const searched = result.searches.length ? ` searches:${result.searches.length}` : "";
    const time = result.timings ? `${result.timings.retrievalMs}+${result.timings.generationMs}ms` : "-";
    console.log(`[${i + 1}/${cases.length}] ${status} ${testCase.id}${cite}${tools}${searched} ${time} ${detail}`);
  }

  const answerable = results.filter((r) => r.kind === "answerable" && r.grade);
  const notFound = results.filter((r) => r.kind === "not-found" && r.grade);
  const ok = results.filter((r) => r.grade);
  const latencies = ok.map((r) => r.latencyMs!);
  const generation = ok.map((r) => r.timings!.generationMs).filter((ms) => ms > 0);
  const knownCosts = ok.map((r) => r.costUsd).filter((c): c is number => c !== null);
  const totalCost = knownCosts.reduce((a, b) => a + b, 0);
  const sum = (pick: (u: ChatResult["usage"]) => number) => ok.reduce((a, r) => a + pick(r.usage!), 0);

  const summary = {
    cases: results.length,
    errors: results.length - ok.length,
    answerAccuracy: pct(answerable.filter((r) => r.grade!.correct).length, answerable.length),
    citationAccuracy: pct(answerable.filter((r) => r.grade!.citationHit).length, answerable.length),
    toolAccuracy: pct(
      answerable.filter((r) => r.grade!.toolHit).length,
      answerable.filter((r) => r.grade!.toolHit !== null).length,
    ),
    notFoundAccuracy: pct(notFound.filter((r) => r.grade!.correct).length, notFound.length),
    verbatimCopies: pct(ok.filter((r) => r.grade!.verbatimCopy).length, ok.length),
    // Total latency includes waits for the Voyage rate limiter, so it mostly measures the free tier.
    latencyMs: { p50: percentile(latencies, 50), p95: percentile(latencies, 95) },
    generationMs: { p50: percentile(generation, 50), p95: percentile(generation, 95) },
    tokens: {
      input: sum((u) => u.inputTokens),
      output: sum((u) => u.outputTokens),
      cacheRead: sum((u) => u.cacheReadInputTokens),
      embedding: sum((u) => u.embeddingTokens),
    },
    claudeCostUsd: {
      total: Number(totalCost.toFixed(4)),
      perQuestion: knownCosts.length ? Number((totalCost / knownCosts.length).toFixed(5)) : null,
      unpricedResponses: ok.length - knownCosts.length,
    },
  };

  console.log("\nSummary");
  console.log(`  answer accuracy     ${summary.answerAccuracy}`);
  console.log(`  citation accuracy   ${summary.citationAccuracy}`);
  console.log(`  tool accuracy       ${summary.toolAccuracy}`);
  console.log(`  not-found accuracy  ${summary.notFoundAccuracy}`);
  console.log(`  verbatim copies     ${summary.verbatimCopies}`);
  console.log(`  Claude p50 / p95    ${summary.generationMs.p50} / ${summary.generationMs.p95} ms`);
  console.log(`  total p50 / p95     ${summary.latencyMs.p50} / ${summary.latencyMs.p95} ms (includes rate-limit waits)`);
  console.log(`  Claude cost         $${summary.claudeCostUsd.total} total, $${summary.claudeCostUsd.perQuestion} per question`);
  if (summary.errors) console.log(`  errors              ${summary.errors}`);

  const outDir = path.join(evalDir, "results");
  await mkdir(outDir, { recursive: true });
  const outFile = path.join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  await writeFile(outFile, JSON.stringify({ summary, results }, null, 2));
  console.log(`\nFull results: ${path.relative(process.cwd(), outFile)}`);

  if (summary.errors) process.exitCode = 1;
} catch (err) {
  console.error("eval failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
