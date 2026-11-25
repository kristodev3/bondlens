// Claude token prices in USD per million tokens. Pure, so eval and monitoring share it.
// Source: Anthropic pricing for each model; update when ANTHROPIC_MODEL changes.

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

interface Price {
  input: number;
  output: number;
  /** Prompts above this many tokens are billed at the long-context rates. */
  longContextThreshold?: number;
  longContext?: { input: number; output: number };
}

const PRICES: Record<string, Price> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, longContextThreshold: 100_000, longContext: { input: 0.5, output: 2.5 } },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};

// Multipliers on the input price for 5-minute cache writes and cache reads.
const CACHE_WRITE = 1.25;
const CACHE_READ = 0.1;

/** USD cost of one request, or null for a model without a known price. */
export function costUsd(model: string, usage: TokenUsage): number | null {
  // Responses may carry a dated id such as "claude-haiku-5-5-20260101".
  const key = Object.keys(PRICES).find((id) => model === id || model.startsWith(`${id}-`));
  if (!key) return null;
  const price = PRICES[key]!;

  const promptTokens = usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens;
  const rates =
    price.longContext && price.longContextThreshold !== undefined && promptTokens > price.longContextThreshold
      ? price.longContext
      : price;

  const dollars =
    usage.inputTokens * rates.input +
    usage.cacheCreationInputTokens * rates.input * CACHE_WRITE +
    usage.cacheReadInputTokens * rates.input * CACHE_READ +
    usage.outputTokens * rates.output;
  return dollars / 1_000_000;
}
