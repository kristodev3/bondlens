// Typed client for the BondLens API. Types mirror the Zod response schemas in
// src/routes/*.ts (the OpenAPI spec at /docs is the reference).

export interface DocumentInfo {
  id: string;
  title: string;
  filename: string;
  status: "processing" | "ready" | "failed";
  error: string | null;
  progress: number;
  pageCount: number | null;
  chunkCount: number;
  sizeBytes: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatSource {
  id: number;
  documentId: string;
  documentTitle: string;
  pageNumber: number;
  quotes: string[];
}

export interface Calculation {
  tool: string;
  input: unknown;
  output: unknown;
  error: string | null;
}

export interface Search {
  query: string;
  pages: number[];
  error: string | null;
}

export interface ChatResult {
  answer: string;
  found: boolean;
  sources: ChatSource[];
  calculations: Calculation[];
  searches: Search[];
  model: string | null;
  stopReason: string | null;
  costUsd: number | null;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadInputTokens: number;
    cacheCreationInputTokens: number;
    embeddingTokens: number;
  };
  latencyMs: number;
  timings: { retrievalMs: number; generationMs: number };
}

export type ChatProgress =
  | { stage: "retrieving" }
  | { stage: "generating"; round: number }
  | { stage: "searching"; query: string }
  | { stage: "calculating"; tool: string };

export interface Metrics {
  budget: { capUsd: number; spentTodayUsd: number; remainingUsd: number; resetsAt: string };
  days: number;
  requests: number;
  outcomes: Record<"answered" | "not_found" | "refused" | "rate_limited" | "error", number>;
  costUsd: { total: number; perRequest: number | null; unpriced: number };
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number; embedding: number };
  generationMs: { p50: number | null; p95: number | null };
  latencyMs: { p50: number | null; p95: number | null };
  daily: Array<{ date: string; requests: number; costUsd: number }>;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

async function toApiError(response: Response): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as { error?: string; message?: string } | null;
  return new ApiError(body?.message ?? `Request failed (${response.status})`, response.status, body?.error ?? "http_error");
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) throw await toApiError(response);
  return (response.status === 204 ? null : await response.json()) as T;
}

export const listDocuments = () => request<{ documents: DocumentInfo[] }>("/api/documents").then((r) => r.documents);

export function uploadDocument(file: File, title: string): Promise<DocumentInfo> {
  const form = new FormData();
  form.append("file", file);
  if (title.trim()) form.append("title", title.trim());
  return request<DocumentInfo>("/api/documents", { method: "POST", body: form });
}

export const deleteDocument = (id: string) => request<null>(`/api/documents/${id}`, { method: "DELETE" });

export const documentPageUrl = (documentId: string, page: number) => `/api/documents/${documentId}/file#page=${page}`;

export const getMetrics = (days: number) => request<Metrics>(`/api/metrics?days=${days}`);

/**
 * Asks a question over POST /api/chat/stream, reporting progress events until the
 * result arrives. Errors before the stream starts (budget cap, validation, rate
 * limit) and `error` events both reject with an ApiError.
 */
export async function askQuestion(
  question: string,
  documentIds: string[],
  onProgress: (progress: ChatProgress) => void,
): Promise<ChatResult> {
  const response = await fetch("/api/chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ question, ...(documentIds.length > 0 && { documentIds }) }),
  });
  if (!response.ok || !response.body) throw await toApiError(response);

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let boundary: number;
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
        // Lines starting with ":" are keepalive comments.
      }
      if (data.length === 0) continue;
      const payload: unknown = JSON.parse(data.join("\n"));
      if (event === "progress") onProgress(payload as ChatProgress);
      else if (event === "result") return payload as ChatResult;
      else if (event === "error") {
        const { error, message } = payload as { error: string; message: string };
        throw new ApiError(message, 200, error);
      }
    }
  }
  throw new ApiError("The connection closed before an answer arrived", 0, "stream_closed");
}
