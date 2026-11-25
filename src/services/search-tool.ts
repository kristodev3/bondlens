// The searchDocuments tool: lets Claude run its own retrieval query when the initial
// search results miss something it needs (e.g. the day count convention).
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { embedQuery } from "../lib/voyage.js";
import { toSearchResult } from "./citations.js";
import { searchChunks, type RetrievedChunk } from "./retrieval.js";

export const SEARCH_TOOL_NAME = "searchDocuments";
/** New chunks per search; fewer than the initial retrieval, since the query is focused. */
const SEARCH_LIMIT = 5;

const SearchInput = z
  .object({
    query: z
      .string()
      .trim()
      .min(3)
      .max(300)
      .meta({ description: "Focused query in the prospectus's language, e.g. 'perhitungan bunga 30 hari 360 hari'" }),
  })
  .strict();

const { $schema: _ignored, ...inputSchema } = z.toJSONSchema(SearchInput, { io: "input" });

export const SEARCH_TOOL: Anthropic.Tool = {
  name: SEARCH_TOOL_NAME,
  description:
    "Searches the uploaded prospectuses for more excerpts. Use it when the search results you have lack a fact the question needs. Returns only excerpts you have not seen yet; cite them like the other search results.",
  input_schema: inputSchema as Anthropic.Tool.InputSchema,
};

export interface SearchRun {
  query: string;
  /** Pages of the new excerpts, in rank order; empty when the search failed or found nothing new. */
  pages: number[];
  error: string | null;
}

export interface SearchToolResult {
  run: SearchRun;
  /** Tool result content: search_result blocks for the new chunks, or a text note. */
  content: Anthropic.ToolResultBlockParam["content"];
  isError: boolean;
  /** Chunks appended to the request, in the order their search_result blocks appear. */
  newChunks: RetrievedChunk[];
  embeddingTokens: number;
}

/**
 * Runs one search, skipping chunks already in the conversation so citations stay
 * unambiguous. Voyage errors propagate: they fail the whole request, like the
 * initial retrieval does.
 */
export async function runSearchTool(
  rawInput: unknown,
  context: { documentIds?: readonly string[] | undefined; seenChunkIds: ReadonlySet<string> },
): Promise<SearchToolResult> {
  const parsed = SearchInput.safeParse(rawInput);
  if (!parsed.success) {
    const error = `invalid input: ${z.prettifyError(parsed.error)}`;
    const query = typeof (rawInput as { query?: unknown })?.query === "string" ? (rawInput as { query: string }).query : "";
    return { run: { query, pages: [], error }, content: error, isError: true, newChunks: [], embeddingTokens: 0 };
  }

  const { query } = parsed.data;
  const { embeddings, totalTokens } = await embedQuery(query);
  // Over-fetch so that skipping already-seen chunks still leaves up to SEARCH_LIMIT new ones.
  const found = await searchChunks(embeddings[0]!, {
    limit: SEARCH_LIMIT + context.seenChunkIds.size,
    documentIds: context.documentIds,
  });
  const newChunks = found.filter((c) => !context.seenChunkIds.has(c.chunkId)).slice(0, SEARCH_LIMIT);

  return {
    run: { query, pages: newChunks.map((c) => c.pageNumber), error: null },
    content:
      newChunks.length > 0
        ? newChunks.map(toSearchResult)
        : [{ type: "text", text: "No new excerpts found for this query." }],
    isError: false,
    newChunks,
    embeddingTokens: totalTokens,
  };
}
