// Measured on Indonesian prospectus text: ~2.66 characters per Voyage token.
// 2.5 slightly overestimates, so batches stay under the provider's token limit.
const CHARS_PER_TOKEN = 2.5;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN) + 1;
}

export interface TextBatch {
  /** Index of the first text in the original array. */
  start: number;
  texts: string[];
  estimatedTokens: number;
}

/**
 * Groups texts into consecutive batches under both limits. A single text larger
 * than `maxTokens` gets a batch of its own; the caller decides whether that fits.
 */
export function batchByTokens(texts: readonly string[], maxTokens: number, maxItems: number): TextBatch[] {
  const batches: TextBatch[] = [];
  let current: TextBatch | null = null;
  texts.forEach((text, i) => {
    const tokens = estimateTokens(text);
    if (!current || current.texts.length >= maxItems || current.estimatedTokens + tokens > maxTokens) {
      current = { start: i, texts: [], estimatedTokens: 0 };
      batches.push(current);
    }
    current.texts.push(text);
    current.estimatedTokens += tokens;
  });
  return batches;
}
