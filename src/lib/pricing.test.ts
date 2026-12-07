import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { costUsd } from "./pricing.js";

const usage = { inputTokens: 10_000, outputTokens: 10_000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
const close = (actual: number | null, expected: number) => assert.ok(Math.abs(actual! - expected) < 1e-12, `${actual} != ${expected}`);

describe("costUsd", () => {
  it("prices input, output, and cache tokens", () => {
    close(costUsd("claude-haiku-5-5", usage), (10_000 * 0.1 + 10_000 * 0.5) / 1e6);
    const cached = costUsd("claude-haiku-5-5", {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 10_000,
      cacheCreationInputTokens: 10_000,
    });
    close(cached, (10_000 * 0.1 * 0.1 + 10_000 * 0.1 * 1.25) / 1e6);
  });

  it("uses each model's own cache read discount", () => {
    const read = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 10_000, cacheCreationInputTokens: 0 };
    close(costUsd("claude-sonnet-5-5", read), (10_000 * 2 * 0.05) / 1e6);
    close(costUsd("claude-opus-5-5", read), (10_000 * 4 * 0.05) / 1e6);
  });

  it("switches to long-context rates above the threshold", () => {
    const big = { ...usage, inputTokens: 100_001, outputTokens: 0 };
    close(costUsd("claude-haiku-5-5", big), (100_001 * 0.5) / 1e6);
  });

  it("accepts dated model ids and returns null for unknown models", () => {
    close(costUsd("claude-haiku-5-5-20260101", usage), costUsd("claude-haiku-5-5", usage)!);
    assert.equal(costUsd("some-other-model", usage), null);
  });
});
