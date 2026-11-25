// Pure helpers that map retrieved chunks to Claude search results and back.
// No I/O and no config import, so they are unit-testable without credentials.
import type Anthropic from "@anthropic-ai/sdk";
import type { RetrievedChunk } from "./retrieval.js";

export interface ChatSource {
  id: number;
  documentId: string;
  documentTitle: string;
  pageNumber: number;
  /** Distinct source lines cited from this chunk, in order of first citation. */
  quotes: string[];
}

/**
 * A text block is the smallest unit Claude can cite, so each chunk is split into
 * one block per line: citations then point at the specific lines, not the whole chunk.
 */
export function toSearchResult(chunk: RetrievedChunk): Anthropic.SearchResultBlockParam {
  const lines = chunk.content.split("\n").filter((line) => line.trim() !== "");
  return {
    type: "search_result",
    source: `bondlens://documents/${chunk.documentId}#page=${chunk.pageNumber}`,
    title: `${chunk.documentTitle} (page ${chunk.pageNumber})`,
    content: lines.map((text) => ({ type: "text", text })),
    citations: { enabled: true },
  };
}

/**
 * Joins the text blocks into one answer and appends [n] markers after each cited
 * span. Sources are numbered in order of first citation; search_result_index is
 * the position of the cited block in the request, which matches `chunks`.
 *
 * Most cited spans are copied from the source (measured at 60-85% on a real
 * prospectus), which is fine when the copy carries the answer. It reads badly
 * when the model has already paraphrased the same point on that line, e.g.
 * "Seri B 11,00% per tahun. [1], dan Seri B: 11,00% (sebelas persen) per tahun".
 * Such redundant copies are dropped (the quote is still returned in
 * `sources[].quotes`) and their marker moves onto the paraphrase.
 */
export function assembleAnswer(
  content: readonly Anthropic.ContentBlock[],
  chunks: readonly RetrievedChunk[],
): { answer: string; sources: ChatSource[] } {
  const sourceIdByIndex = new Map<number, number>();
  const sources: ChatSource[] = [];
  let answer = "";
  // Punctuation the dropped span was wrapped in or followed by, e.g. ")" or ".".
  let skipLeading: string | null = null;

  for (const rawBlock of content) {
    if (rawBlock.type !== "text") continue;
    let block = rawBlock;
    if (skipLeading) {
      const match = block.text.match(/^\s*(.)/su);
      if (match?.[1] === skipLeading) block = { ...block, text: block.text.slice(match[0].length) };
      skipLeading = null;
    }

    const markers = new Set<number>();
    const citedTexts: string[] = [];
    for (const citation of block.citations ?? []) {
      if (citation.type !== "search_result_location") continue;
      const chunk = chunks[citation.search_result_index];
      if (!chunk) continue;

      let id = sourceIdByIndex.get(citation.search_result_index);
      if (id === undefined) {
        id = sources.length + 1;
        sourceIdByIndex.set(citation.search_result_index, id);
        sources.push({
          id,
          documentId: chunk.documentId,
          documentTitle: chunk.documentTitle,
          pageNumber: chunk.pageNumber,
          quotes: [],
        });
      }
      const source = sources[id - 1]!;
      if (!source.quotes.includes(citation.cited_text)) source.quotes.push(citation.cited_text);
      markers.add(id);
      citedTexts.push(citation.cited_text);
    }

    if (markers.size === 0) {
      answer += block.text;
      continue;
    }

    // Place markers before trailing whitespace so "7,5% [1] lalu" reads naturally.
    const trailing = block.text.slice(block.text.trimEnd().length);

    if (isCopiedFrom(block.text, citedTexts) && restates(block.text, lastSentence(answer))) {
      // Merge with markers the paraphrase already has, so "[1] [1]" cannot occur.
      const [, core = "", existing = ""] = answer.trimEnd().match(/^(.*?)((?:\s*\[\d+\])*)$/su) ?? [];
      for (const id of existing.match(/\d+/g) ?? []) markers.add(Number(id));
      const markerText = formatMarkers(markers);
      const last = core.at(-1) ?? "";
      if (last in CLOSERS) {
        // "... 2,5 kali (<copy>)." -> "... 2,5 kali [1]."
        answer = `${core.slice(0, -1).trimEnd()} ${markerText}${trailing}`;
        skipLeading = CLOSERS[last]!;
      } else if (/[.!?]/.test(last)) {
        // "... per tahun. <copy>." -> "... per tahun [1]."
        answer = `${core.slice(0, -1).trimEnd()} ${markerText}${last}${trailing}`;
        skipLeading = last;
      } else if (/[,;:]/.test(last)) {
        // "... jatuh tempo, <copy>" -> "... jatuh tempo [1]"
        answer = `${core.slice(0, -1).trimEnd()} ${markerText}${trailing}`;
      } else {
        answer = `${core} ${markerText}${trailing}`;
      }
      continue;
    }
    answer = `${(answer + block.text).trimEnd()} ${formatMarkers(markers)}${trailing}`;
  }
  return { answer: answer.trim(), sources };
}

function formatMarkers(ids: ReadonlySet<number>): string {
  return [...ids]
    .sort((a, b) => a - b)
    .map((id) => `[${id}]`)
    .join("");
}

const CLOSERS: Record<string, string> = { "(": ")", "[": "]", '"': '"', "“": "”", "'": "'" };

/**
 * The sentence the span follows: the text after the previous sentence end or line
 * break, without citation markers or the punctuation the span was attached to.
 * Comparing against one sentence, not the whole paragraph, keeps a span that
 * completes "Pada saat prospektus disusun, ..." from looking redundant.
 */
function lastSentence(answer: string): string {
  const text = answer
    .replace(/\[\d+\]/g, "")
    .trimEnd()
    .replace(/[.!?,;:(\["“']+$/u, "");
  const boundary = Math.max(text.lastIndexOf("\n"), ...[...text.matchAll(/[.!?]\s/g)].map((m) => m.index!));
  return text.slice(boundary + 1);
}

/** True when at least 80% of the span is one contiguous copy of the cited lines. */
function isCopiedFrom(text: string, citedTexts: readonly string[]): boolean {
  // cited_text joins the cited lines without a separator and the model adds its own
  // punctuation between them, so compare letters and digits only.
  const normalize = (s: string) => s.replace(/[^\p{L}\d]+/gu, "").toLowerCase();
  const span = normalize(text);
  if (span.length < 15) return false;
  return longestCommonSubstring(span, normalize(citedTexts.join(""))) >= span.length * 0.8;
}

/**
 * True when the copied span adds nothing to the sentence it follows: every number
 * in it already appears there (numbers survive translation, words do not), or
 * most of its words do.
 */
function restates(span: string, sentence: string): boolean {
  const spanNumbers = numbers(span);
  const sentenceNumbers = new Set(numbers(sentence));
  if (spanNumbers.length > 0 && spanNumbers.every((n) => sentenceNumbers.has(n))) return true;

  const spanWords = keywords(span);
  if (spanWords.length === 0) return false;
  const sentenceWords = new Set(keywords(sentence));
  return spanWords.filter((w) => sentenceWords.has(w)).length / spanWords.length >= 0.4;
}

/** Numbers with separators removed, so "2,5", "2.5" and "Rp1.000" compare by digits. Single digits are ignored (list numbering). */
function numbers(text: string): string[] {
  return (text.match(/\d[\d.,]*\d|\d/g) ?? []).map((n) => n.replace(/[.,]/g, "")).filter((n) => n.length > 1);
}

/** Words of 4+ letters; numbers are compared separately by `numbers`. */
function keywords(text: string): string[] {
  return (text.toLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => w.length >= 4);
}

function longestCommonSubstring(a: string, b: string): number {
  let best = 0;
  let prev = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1]! + 1;
        if (cur[j]! > best) best = cur[j]!;
      }
    }
    prev = cur;
  }
  return best;
}
