import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SlidingWindowLimiter } from "./rate-limiter.js";

/** Limiter on a fake clock: waiting advances time instantly and is recorded. */
function fakeLimiter(windowMs = 60_000) {
  let time = 0;
  const waits: number[] = [];
  const limiter = new SlidingWindowLimiter(
    windowMs,
    () => time,
    async (ms) => {
      waits.push(ms);
      time += ms;
    },
  );
  return { limiter, waits, advance: (ms: number) => (time += ms), now: () => time };
}

describe("SlidingWindowLimiter", () => {
  it("lets requests through immediately while under both limits", async () => {
    const { limiter, waits } = fakeLimiter();
    await limiter.acquire(100, { maxRequests: 3, maxTokens: 1_000 });
    await limiter.acquire(100, { maxRequests: 3, maxTokens: 1_000 });
    assert.deepEqual(waits, []);
  });

  it("waits for the oldest request to leave the window when the request limit is hit", async () => {
    const { limiter, waits, advance, now } = fakeLimiter();
    const budget = { maxRequests: 2, maxTokens: 10_000 };
    await limiter.acquire(1, budget);
    advance(10_000);
    await limiter.acquire(1, budget);
    await limiter.acquire(1, budget);
    assert.deepEqual(waits, [50_000]);
    assert.equal(now(), 60_000);
  });

  it("waits when the token limit would be exceeded", async () => {
    const { limiter, waits } = fakeLimiter();
    const budget = { maxRequests: 10, maxTokens: 1_000 };
    await limiter.acquire(800, budget);
    await limiter.acquire(300, budget);
    assert.deepEqual(waits, [60_000]);
  });

  it("uses corrected token counts from earlier reservations", async () => {
    const { limiter, waits } = fakeLimiter();
    const budget = { maxRequests: 10, maxTokens: 1_000 };
    const reservation = await limiter.acquire(900, budget);
    reservation.tokens = 200; // the provider reported fewer tokens than estimated
    await limiter.acquire(700, budget);
    assert.deepEqual(waits, []);
  });

  it("gives a larger budget headroom that a smaller budget cannot use", async () => {
    const { limiter, waits } = fakeLimiter();
    await limiter.acquire(100, { maxRequests: 2, maxTokens: 900 });
    await limiter.acquire(100, { maxRequests: 2, maxTokens: 900 });
    // The background budget is exhausted, but the interactive budget still has a slot.
    await limiter.acquire(10, { maxRequests: 3, maxTokens: 1_000 });
    assert.deepEqual(waits, []);
  });

  it("rejects a request that can never fit", async () => {
    const { limiter } = fakeLimiter();
    await assert.rejects(limiter.acquire(2_000, { maxRequests: 3, maxTokens: 1_000 }), RangeError);
  });
});
