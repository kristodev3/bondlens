// Deterministic grading for `npm run eval`. Pure: no config or I/O imports.
import { z } from "zod";

export const EvalCase = z.union([
  z.object({
    id: z.string().min(1),
    question: z.string().min(3),
    /** Every group must match; a group matches when the answer contains any alternative. */
    expect: z.array(z.array(z.string().min(1)).min(1)).min(1),
    /** PDF page numbers that support the answer; one cited page must be among them. */
    pages: z.array(z.number().int().positive()).min(1),
    /** Calculation tools that must each succeed at least once (e.g. "calculateYield"). */
    tools: z.array(z.string().min(1)).min(1).optional(),
  }),
  z.object({
    id: z.string().min(1),
    question: z.string().min(3),
    notFound: z.literal(true),
  }),
]);
export type EvalCase = z.infer<typeof EvalCase>;

export const EvalDataset = z.object({
  document: z.string().min(1),
  notes: z.string().optional(),
  cases: z.array(EvalCase).min(1),
});

export interface AnswerUnderTest {
  answer: string;
  found: boolean;
  sources: ReadonlyArray<{ pageNumber: number; quotes: readonly string[] }>;
  calculations?: ReadonlyArray<{ tool: string; error: string | null }>;
}

export interface Grade {
  /** Answerable: all expected facts present. Not-found: the system declined. */
  correct: boolean;
  /** Answerable only: a cited page is among the expected pages. */
  citationHit: boolean | null;
  missing: string[][];
  /** Cases with `tools` only: every listed tool ran without error. */
  toolHit: boolean | null;
  /** The answer repeats 40+ characters of a cited source line word for word. */
  verbatimCopy: boolean;
}

export function grade(testCase: EvalCase, result: AnswerUnderTest): Grade {
  const verbatimCopy = hasVerbatimCopy(result.answer, result.sources.flatMap((s) => s.quotes));

  if ("notFound" in testCase) {
    return { correct: !result.found, citationHit: null, missing: [], toolHit: null, verbatimCopy };
  }

  const answer = normalize(result.answer);
  const missing = testCase.expect.filter((group) => !group.some((alt) => answer.includes(normalize(alt))));
  const citedPages = new Set(result.sources.map((s) => s.pageNumber));
  const succeeded = new Set((result.calculations ?? []).filter((c) => c.error === null).map((c) => c.tool));
  return {
    correct: missing.length === 0,
    citationHit: testCase.pages.some((p) => citedPages.has(p)),
    missing,
    toolHit: testCase.tools ? testCase.tools.every((t) => succeeded.has(t)) : null,
    verbatimCopy,
  };
}

/** Lowercase, collapse whitespace (including NBSP), and attach "%" to its number. */
export function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").replace(/ %/g, "%");
}

const VERBATIM_CHARS = 40;

function hasVerbatimCopy(answer: string, quotes: readonly string[]): boolean {
  // Letters and digits only: the model re-punctuates copied lines.
  const strip = (s: string) => s.replace(/[^\p{L}\d]+/gu, "").toLowerCase();
  const target = strip(answer);
  return quotes.some((quote) => {
    const q = strip(quote);
    for (let i = 0; i + VERBATIM_CHARS <= q.length; i += 10) {
      if (target.includes(q.slice(i, i + VERBATIM_CHARS))) return true;
    }
    return false;
  });
}

/** Nearest-rank percentile of an unsorted list; NaN when empty. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}
