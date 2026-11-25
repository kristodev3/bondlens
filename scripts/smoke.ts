// Connectivity check for Claude and Voyage. Never prints API keys.
import Anthropic from "@anthropic-ai/sdk";
import { env } from "../src/config.js";

const TIMEOUT_MS = 15_000;

async function checkClaude(): Promise<string> {
  const client = new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY,
    timeout: TIMEOUT_MS,
    maxRetries: 1,
  });
  const response = await client.messages.create({
    model: env.ANTHROPIC_MODEL,
    max_tokens: 64,
    output_config: { effort: "low" },
    messages: [{ role: "user", content: 'Reply with exactly "OK" and nothing else.' }],
  });
  const text = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
  const { input_tokens, output_tokens } = response.usage;
  return `${response.model} replied "${text}" (stop_reason=${response.stop_reason}, input_tokens=${input_tokens}, output_tokens=${output_tokens})`;
}

interface VoyageEmbeddingResponse {
  data: { embedding: number[] }[];
  usage: { total_tokens: number };
}

async function checkVoyage(): Promise<string> {
  const res = await fetch("https://api.voyageai.com/v1/embeddings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.VOYAGE_API_KEY}`,
    },
    body: JSON.stringify({
      model: env.VOYAGE_MODEL,
      input: ["Obligasi korporasi dengan kupon tetap 7,5% per tahun."],
      input_type: "document",
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    // Body is the API's error message; it does not echo the key.
    throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const json = (await res.json()) as VoyageEmbeddingResponse;
  const embedding = json.data[0]?.embedding;
  if (!embedding) throw new Error("response contained no embedding");
  return `${env.VOYAGE_MODEL} returned a ${embedding.length}-dim vector (total_tokens=${json.usage.total_tokens})`;
}

const checks = [
  { name: "Claude", run: checkClaude },
  { name: "Voyage", run: checkVoyage },
] as const;

const results = await Promise.allSettled(checks.map((c) => c.run()));

let failed = false;
results.forEach((result, i) => {
  const name = checks[i]!.name;
  if (result.status === "fulfilled") {
    console.log(`[PASS] ${name}: ${result.value}`);
  } else {
    failed = true;
    const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
    console.error(`[FAIL] ${name}: ${reason}`);
  }
});

process.exit(failed ? 1 : 0);
