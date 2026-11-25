<script setup lang="ts">
import { computed, nextTick, onActivated, onMounted, ref } from "vue";
import { ApiError, askQuestion, listDocuments, type ChatProgress, type ChatResult, type DocumentInfo } from "../api";
import AnswerCard from "../components/AnswerCard.vue";
import { TOOL_NAMES } from "../lib/format";

interface Turn {
  id: number;
  question: string;
  status: "pending" | "done" | "error";
  progress: string;
  result?: ChatResult;
  error?: string;
}

const EXAMPLES = [
  "Berapa tingkat bunga obligasi Seri A dan Seri B?",
  "Jika saya membeli obligasi Seri B pada 20 Mei 2022 dengan harga 98, berapa yield to maturity-nya?",
  "Berapa bunga berjalan obligasi Seri B dengan pokok Rp1.000.000.000 jika dibeli pada 5 Juli 2022?",
  "Apa saja jaminan obligasi ini?",
];

const documents = ref<DocumentInfo[]>([]);
const selected = ref<string[]>([]);
const loadError = ref<string | null>(null);
const question = ref("");
const turns = ref<Turn[]>([]);
const input = ref<HTMLTextAreaElement | null>(null);
let nextId = 1;

const ready = computed(() => documents.value.filter((d) => d.status === "ready"));
const busy = computed(() => turns.value.some((t) => t.status === "pending"));
const canAsk = computed(() => question.value.trim().length >= 3 && !busy.value && ready.value.length > 0);

async function loadDocuments() {
  try {
    documents.value = await listDocuments();
    loadError.value = null;
    // Drop selections of documents that were deleted meanwhile.
    selected.value = selected.value.filter((id) => ready.value.some((d) => d.id === id));
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : String(err);
  }
}
onMounted(loadDocuments);
onActivated(loadDocuments);

function describe(progress: ChatProgress): string {
  switch (progress.stage) {
    case "retrieving":
      return "Searching the prospectus…";
    case "generating":
      return progress.round === 0 ? "Reading the excerpts…" : "Writing the answer…";
    case "searching":
      return `Looking for more: “${progress.query}”…`;
    case "calculating":
      return `Running ${(TOOL_NAMES[progress.tool] ?? progress.tool).toLowerCase()}…`;
  }
}

async function ask(text = question.value) {
  const q = text.trim();
  if (q.length < 3 || busy.value) return;
  question.value = "";
  const turn: Turn = { id: nextId++, question: q, status: "pending", progress: "Sending…" };
  turns.value.unshift(turn);
  // Work on the reactive proxy so progress updates re-render.
  const live = turns.value[0]!;
  try {
    live.result = await askQuestion(q, selected.value, (p) => (live.progress = describe(p)));
    live.status = "done";
  } catch (err) {
    live.status = "error";
    live.error =
      err instanceof ApiError && err.code === "daily_budget_exceeded"
        ? `${err.message}. You can still browse the documents and metrics.`
        : err instanceof Error
          ? err.message
          : String(err);
  }
  await nextTick();
  input.value?.focus();
}

function onKeydown(event: KeyboardEvent) {
  // Enter sends; Shift+Enter adds a line. Ignore Enter while an IME is composing.
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (canAsk.value) void ask();
  }
}

function toggle(id: string) {
  selected.value = selected.value.includes(id) ? selected.value.filter((x) => x !== id) : [...selected.value, id];
}
</script>

<template>
  <section>
    <h1 class="title">Ask about a bond prospectus</h1>
    <p class="muted intro">
      Answers come only from the uploaded documents, with page citations. Yields and accrued interest are computed in
      code from the figures the documents give.
    </p>

    <div v-if="loadError" class="alert">Could not load documents: {{ loadError }}</div>
    <div v-else-if="documents.length > 0 && ready.length === 0" class="card notice">
      Documents are still being processed. Check progress on the <a href="#documents">Documents</a> tab.
    </div>
    <div v-else-if="documents.length === 0" class="card notice">
      No documents yet. <a href="#documents">Upload a prospectus PDF</a> to start asking questions.
    </div>

    <form class="card composer" @submit.prevent="ask()">
      <label for="question" class="sr-only">Question</label>
      <textarea
        id="question"
        ref="input"
        v-model="question"
        class="question"
        rows="2"
        maxlength="2000"
        placeholder="e.g. Berapa tingkat bunga obligasi Seri B?"
        @keydown="onKeydown"
      />
      <div class="composer-bar">
        <div v-if="ready.length > 1" class="doc-filter" role="group" aria-label="Search in">
          <span class="subtle">Search in:</span>
          <button
            v-for="d in ready"
            :key="d.id"
            type="button"
            class="chip"
            :aria-pressed="selected.includes(d.id)"
            @click="toggle(d.id)"
          >
            {{ d.title }}
          </button>
          <span v-if="selected.length === 0" class="subtle">all documents</span>
        </div>
        <span v-else-if="ready.length === 1" class="subtle doc-filter">Searching in {{ ready[0]!.title }}</span>
        <button class="btn btn-primary" type="submit" :disabled="!canAsk">Ask</button>
      </div>
    </form>

    <div v-if="turns.length === 0 && ready.length > 0" class="examples">
      <p class="subtle">Try one of these:</p>
      <button v-for="e in EXAMPLES" :key="e" type="button" class="example" @click="ask(e)">{{ e }}</button>
    </div>

    <article v-for="t in turns" :key="t.id" class="card turn" :aria-busy="t.status === 'pending'">
      <p class="turn-question">{{ t.question }}</p>
      <p v-if="t.status === 'pending'" class="progress" role="status">
        <svg class="spin" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="var(--border)" stroke-width="2" fill="none" />
          <path d="M8 2a6 6 0 0 1 6 6" stroke="var(--accent)" stroke-width="2" fill="none" stroke-linecap="round" />
        </svg>
        {{ t.progress }}
      </p>
      <div v-else-if="t.status === 'error'" class="alert" role="alert">{{ t.error }}</div>
      <AnswerCard v-else-if="t.result" :result="t.result" />
    </article>
  </section>
</template>

<style scoped>
.title {
  font-size: 24px;
  margin: 0 0 6px;
}

.intro {
  margin: 0 0 20px;
}

.notice {
  padding: 12px 16px;
  margin-bottom: 16px;
}

.alert {
  margin-bottom: 16px;
}

.composer {
  padding: 12px;
}

.question {
  width: 100%;
  border: 0;
  background: transparent;
  resize: vertical;
  min-height: 52px;
  padding: 4px;
  outline: none;
}

.composer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 6px;
}

.doc-filter {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.chip {
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 13px;
  cursor: pointer;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chip[aria-pressed="true"] {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent-text);
}

.examples {
  margin-top: 20px;
  display: grid;
  gap: 8px;
}

.examples p {
  margin: 0;
}

.example {
  text-align: left;
  border: 1px dashed var(--border);
  background: transparent;
  border-radius: 8px;
  padding: 8px 12px;
  cursor: pointer;
  color: var(--text-2);
}

.example:hover {
  border-color: var(--accent);
  color: var(--text);
}

.turn {
  margin-top: 16px;
  padding: 16px 18px;
}

.turn-question {
  font-weight: 600;
  margin: 0 0 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}

.progress {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-2);
  margin: 0;
}

@media (max-width: 560px) {
  .composer-bar {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
