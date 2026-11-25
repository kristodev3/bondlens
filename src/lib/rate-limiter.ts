import { setTimeout as sleep } from "node:timers/promises";

export interface Budget {
  maxRequests: number;
  maxTokens: number;
}

export interface Reservation {
  /** Corrected after the call with the provider's actual token count. */
  tokens: number;
}

interface Entry extends Reservation {
  at: number;
}

/**
 * In-process sliding-window limiter for requests and tokens per window.
 * Callers pass their own budget, so background work can use a smaller share of
 * the same window and leave headroom for interactive requests.
 */
export class SlidingWindowLimiter {
  private entries: Entry[] = [];

  constructor(
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly wait: (ms: number) => Promise<unknown> = sleep,
  ) {}

  /** Waits until `tokens` fit within `budget`, then reserves them. */
  async acquire(tokens: number, budget: Budget): Promise<Reservation> {
    if (tokens > budget.maxTokens) {
      throw new RangeError(`request of ${tokens} tokens can never fit a budget of ${budget.maxTokens}`);
    }
    for (;;) {
      const now = this.now();
      this.entries = this.entries.filter((e) => now - e.at < this.windowMs);
      const used = this.entries.reduce((sum, e) => sum + e.tokens, 0);
      if (this.entries.length < budget.maxRequests && used + tokens <= budget.maxTokens) {
        const entry: Entry = { at: now, tokens };
        this.entries.push(entry);
        return entry;
      }
      // Something must be in the window, or the check above would have passed.
      const oldest = this.entries[0]!;
      await this.wait(oldest.at + this.windowMs - now);
    }
  }
}
