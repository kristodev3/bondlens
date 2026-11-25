import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EvalDataset, grade, percentile, type EvalCase } from "./grading.js";

const coupons: EvalCase = {
  id: "coupon-rates",
  question: "Berapa tingkat bunga Seri A dan Seri B?",
  expect: [["10,50%", "10,5%"], ["11,00%", "11%"]],
  pages: [1, 23],
};
const notFound: EvalCase = { id: "nf", question: "Siapa juara Piala Dunia?", notFound: true };

describe("grade", () => {
  it("passes when every group matches and a cited page is expected", () => {
    const g = grade(coupons, {
      answer: "Seri A berbunga 10,50 % per tahun dan Seri B 11%  per tahun [1].",
      found: true,
      sources: [{ pageNumber: 23, quotes: ["Seri A: 10,50%"] }],
    });
    assert.deepEqual(g, { correct: true, citationHit: true, missing: [], toolHit: null, verbatimCopy: false });
  });

  it("reports missing groups and citation misses separately", () => {
    const g = grade(coupons, {
      answer: "Seri A berbunga 10,5% [1].",
      found: true,
      sources: [{ pageNumber: 99, quotes: [] }],
    });
    assert.equal(g.correct, false);
    assert.equal(g.citationHit, false);
    assert.deepEqual(g.missing, [["11,00%", "11%"]]);
  });

  it("checks that each expected tool succeeded", () => {
    const yieldCase: EvalCase = { ...coupons, expect: [["12,14"]], tools: ["calculateYield"] };
    const base = { answer: "Yield-nya 12,14% [1].", found: true, sources: [{ pageNumber: 23, quotes: [] }] };
    assert.equal(grade(yieldCase, base).toolHit, false);
    assert.equal(grade(yieldCase, { ...base, calculations: [{ tool: "calculateYield", error: "bad" }] }).toolHit, false);
    assert.equal(grade(yieldCase, { ...base, calculations: [{ tool: "calculateYield", error: null }] }).toolHit, true);
  });

  it("grades not-found cases by whether the system declined", () => {
    const declined = grade(notFound, { answer: "Informasi tersebut tidak ditemukan dalam dokumen.", found: false, sources: [] });
    const answered = grade(notFound, { answer: "Argentina [1]", found: true, sources: [{ pageNumber: 3, quotes: [] }] });
    assert.equal(declined.correct, true);
    assert.equal(declined.citationHit, null);
    assert.equal(answered.correct, false);
  });

  it("flags answers that repeat a cited line word for word, ignoring punctuation", () => {
    const quote = "Pelunasan masing-masing seri Obligasi akan dilakukan secara penuh (bullet payment) pada saat jatuh tempo.";
    const copied = grade(coupons, {
      answer: "Pelunasan masing masing seri obligasi akan dilakukan secara penuh, bullet payment [1].",
      found: true,
      sources: [{ pageNumber: 1, quotes: [quote] }],
    });
    const paraphrased = grade(coupons, {
      answer: "Pokok dibayar sekaligus saat jatuh tempo [1].",
      found: true,
      sources: [{ pageNumber: 1, quotes: [quote] }],
    });
    assert.equal(copied.verbatimCopy, true);
    assert.equal(paraphrased.verbatimCopy, false);
  });
});

describe("EvalDataset", () => {
  it("rejects an answerable case without pages", () => {
    const parsed = EvalDataset.safeParse({ document: "x", cases: [{ id: "a", question: "abc?", expect: [["x"]] }] });
    assert.equal(parsed.success, false);
  });
});

describe("percentile", () => {
  it("uses the nearest rank", () => {
    assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
    assert.equal(percentile([5, 1, 3, 2, 4], 95), 5);
    assert.ok(Number.isNaN(percentile([], 50)));
  });
});
