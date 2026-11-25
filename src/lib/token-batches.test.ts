import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { batchByTokens, estimateTokens } from "./token-batches.js";

describe("estimateTokens", () => {
  it("overestimates the measured ratio slightly", () => {
    // 1653 characters were measured at 622 Voyage tokens.
    const estimate = estimateTokens("x".repeat(1653));
    assert.ok(estimate >= 622 && estimate < 700, `estimate ${estimate}`);
  });
});

describe("batchByTokens", () => {
  const text = (tokens: number) => "x".repeat((tokens - 1) * 2.5);

  it("keeps order and indexes while respecting the token limit", () => {
    const batches = batchByTokens([text(400), text(400), text(400), text(100)], 900, 100);
    assert.deepEqual(
      batches.map((b) => [b.start, b.texts.length, b.estimatedTokens]),
      [
        [0, 2, 800],
        [2, 2, 500],
      ],
    );
  });

  it("respects the item limit", () => {
    const batches = batchByTokens(Array.from({ length: 5 }, () => text(10)), 10_000, 2);
    assert.deepEqual(
      batches.map((b) => b.texts.length),
      [2, 2, 1],
    );
  });

  it("puts an oversized text in its own batch", () => {
    const batches = batchByTokens([text(10), text(5_000), text(10)], 1_000, 100);
    assert.deepEqual(
      batches.map((b) => b.texts.length),
      [1, 1, 1],
    );
  });

  it("returns no batches for no texts", () => {
    assert.deepEqual(batchByTokens([], 1_000, 10), []);
  });
});
