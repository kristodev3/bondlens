export interface Chunk {
  pageNumber: number;
  content: string;
}

export interface ChunkOptions {
  maxChars: number;
  overlapChars: number;
}

// ~1500 chars is roughly 350-450 tokens of Indonesian legal text: large enough to
// keep a clause with its numbers, small enough that retrieval stays precise.
export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = { maxChars: 1500, overlapChars: 200 };

/**
 * Splits page texts into overlapping chunks. Chunks never cross a page boundary,
 * which keeps citations exact at the cost of occasionally splitting a clause
 * that continues onto the next page.
 */
export function chunkPages(pages: readonly string[], options = DEFAULT_CHUNK_OPTIONS): Chunk[] {
  const chunks: Chunk[] = [];
  pages.forEach((raw, i) => {
    for (const content of splitText(normalizeText(raw), options)) {
      chunks.push({ pageNumber: i + 1, content });
    }
  });
  return chunks;
}

export function normalizeText(text: string): string {
  return text
    .replace(/\u0000/g, "") // Postgres text columns reject NUL
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitText(text: string, { maxChars, overlapChars }: ChunkOptions): string[] {
  if (!text) return [];
  if (text.length <= maxChars) return [text];

  const pieces: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    if (end < text.length) end = findBreak(text, start + Math.floor(maxChars * 0.6), end);

    const piece = text.slice(start, end).trim();
    if (piece) pieces.push(piece);
    if (end >= text.length) break;

    // Step back by the overlap, then forward to the next word start.
    let next = end - overlapChars;
    const space = text.indexOf(" ", next);
    if (space !== -1 && space < end) next = space + 1;
    start = Math.max(next, start + 1);
  }
  return pieces;
}

/** Latest natural break in [min, max]: paragraph, then sentence, then line, then word. */
function findBreak(text: string, min: number, max: number): number {
  for (const separator of ["\n\n", ". ", "\n", " "]) {
    const idx = text.lastIndexOf(separator, max - separator.length);
    if (idx >= min) return idx + separator.length;
  }
  return max;
}
