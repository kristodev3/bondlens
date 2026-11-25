<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { documentPageUrl, type ChatResult } from "../api";
import { renderAnswer } from "../lib/answer";
import { fieldLabel, formatInt, formatMs, formatUsd, formatValue, TOOL_NAMES } from "../lib/format";

const props = defineProps<{ result: ChatResult }>();

const html = computed(() =>
  renderAnswer(props.result.answer, new Set(props.result.sources.map((s) => s.id))),
);

const activeSource = ref<number | null>(null);
const sourceEls = ref<Record<number, HTMLElement | null>>({});

async function onAnswerClick(event: MouseEvent) {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button.cite");
  if (!button) return;
  const id = Number(button.dataset.source);
  activeSource.value = id;
  await nextTick();
  sourceEls.value[id]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

const entries = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value as Record<string, unknown>) : [];

/** compareBonds returns one row per bond; show those as a table instead of a flat list. */
function bondRows(output: unknown): Array<Record<string, unknown>> | null {
  const bonds = (output as { bonds?: unknown } | null)?.bonds;
  return Array.isArray(bonds) ? (bonds as Array<Record<string, unknown>>) : null;
}

const cachedShare = computed(() => {
  const u = props.result.usage;
  const prompt = u.inputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens;
  return prompt === 0 ? 0 : Math.round((100 * u.cacheReadInputTokens) / prompt);
});
</script>

<template>
  <div class="answer">
    <!-- renderAnswer escapes all model text before adding markup. -->
    <div class="answer-text" :class="{ 'not-found': !result.found }" v-html="html" @click="onAnswerClick" />

    <section v-if="result.searches.length" class="block">
      <h3 class="block-title">Follow-up searches</h3>
      <ul class="searches">
        <li v-for="(s, i) in result.searches" :key="i">
          <span class="query">“{{ s.query }}”</span>
          <span v-if="s.error" class="subtle"> · {{ s.error }}</span>
          <span v-else class="subtle"> · {{ s.pages.length ? `pages ${s.pages.join(", ")}` : "nothing new" }}</span>
        </li>
      </ul>
    </section>

    <section v-if="result.calculations.length" class="block">
      <h3 class="block-title">Calculations <span class="subtle">· computed in code, not by the model</span></h3>
      <details v-for="(c, i) in result.calculations" :key="i" class="calc" :open="result.calculations.length === 1">
        <summary>
          <span>{{ TOOL_NAMES[c.tool] ?? c.tool }}</span>
          <span v-if="c.error" class="badge badge-bad">failed</span>
        </summary>
        <div class="calc-body">
          <div>
            <h4>Inputs</h4>
            <dl>
              <template v-for="[k, v] in entries(c.input)" :key="k">
                <template v-if="k !== 'bonds'">
                  <dt>{{ fieldLabel(k) }}</dt>
                  <dd>{{ formatValue(v) }}</dd>
                </template>
              </template>
            </dl>
          </div>
          <div v-if="c.error" class="alert">{{ c.error }}</div>
          <div v-else-if="bondRows(c.output)" class="table-wrap">
            <h4>Results</h4>
            <table>
              <thead>
                <tr>
                  <th v-for="k in Object.keys(bondRows(c.output)![0] ?? {})" :key="k">{{ fieldLabel(k) }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, r) in bondRows(c.output)" :key="r">
                  <td v-for="(v, k) in row" :key="k">{{ formatValue(v) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else>
            <h4>Results</h4>
            <dl>
              <template v-for="[k, v] in entries(c.output)" :key="k">
                <dt>{{ fieldLabel(k) }}</dt>
                <dd>{{ formatValue(v) }}</dd>
              </template>
            </dl>
          </div>
        </div>
      </details>
    </section>

    <section v-if="result.sources.length" class="block">
      <h3 class="block-title">Sources</h3>
      <ol class="sources">
        <li
          v-for="s in result.sources"
          :key="s.id"
          :ref="(el) => (sourceEls[s.id] = el as HTMLElement | null)"
          class="source"
          :class="{ active: activeSource === s.id }"
        >
          <div class="source-head">
            <span class="source-id">{{ s.id }}</span>
            <span class="source-title">{{ s.documentTitle }}</span>
            <a class="btn btn-sm" :href="documentPageUrl(s.documentId, s.pageNumber)" target="_blank" rel="noopener">
              Page {{ s.pageNumber }} ↗
            </a>
          </div>
          <blockquote v-for="(q, i) in s.quotes" :key="i">{{ q }}</blockquote>
        </li>
      </ol>
    </section>

    <p class="meta subtle">
      {{ formatUsd(result.costUsd) }} · {{ formatMs(result.latencyMs) }}
      ({{ formatMs(result.timings.retrievalMs) }} retrieval, {{ formatMs(result.timings.generationMs) }} Claude) ·
      {{ formatInt(result.usage.inputTokens + result.usage.cacheReadInputTokens + result.usage.cacheCreationInputTokens) }}
      prompt tokens, {{ cachedShare }}% from cache
    </p>
  </div>
</template>

<style scoped>
.answer-text :deep(p),
.answer-text :deep(ul),
.answer-text :deep(ol) {
  margin: 0 0 10px;
}

.answer-text :deep(ul),
.answer-text :deep(ol) {
  padding-left: 22px;
}

.answer-text :deep(h4) {
  margin: 14px 0 6px;
  font-size: 15px;
}

.answer-text :deep(code) {
  font-family: var(--mono);
  font-size: 13px;
  background: var(--surface-2);
  padding: 1px 4px;
  border-radius: 4px;
}

.answer-text.not-found {
  color: var(--text-2);
  font-style: italic;
}

.answer-text :deep(.cite) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 18px;
  padding: 0 5px;
  margin: 0 1px;
  border: 0;
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 11.5px;
  font-weight: 700;
  vertical-align: 2px;
  cursor: pointer;
}

.answer-text :deep(.cite:hover) {
  background: var(--accent);
  color: #fff;
}

.block {
  margin-top: 16px;
}

.block-title {
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-2);
  margin: 0 0 8px;
}

.block-title .subtle {
  text-transform: none;
  letter-spacing: 0;
  font-weight: 400;
}

.searches {
  margin: 0;
  padding-left: 18px;
}

.query {
  font-weight: 500;
}

.calc {
  border: 1px solid var(--border);
  border-radius: 8px;
  margin-bottom: 8px;
  background: var(--surface-2);
}

.calc summary {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 8px 12px;
  cursor: pointer;
  font-weight: 600;
}

.calc-body {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 12px 24px;
  padding: 0 12px 12px;
}

.calc-body h4 {
  margin: 4px 0 6px;
  font-size: 13px;
  color: var(--text-2);
}

dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 3px 12px;
  margin: 0;
  font-size: 14px;
}

dt {
  color: var(--text-2);
}

dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
}

.table-wrap {
  overflow-x: auto;
  grid-column: 1 / -1;
}

table {
  border-collapse: collapse;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

th,
td {
  text-align: left;
  padding: 4px 10px 4px 0;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}

th {
  color: var(--text-2);
  font-weight: 600;
}

.sources {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}

.source {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  transition: border-color 0.2s, background 0.2s;
}

.source.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.source-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.source-id {
  flex: none;
  min-width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 12px;
  font-weight: 700;
  display: grid;
  place-items: center;
}

.source-title {
  flex: 1;
  min-width: 0;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

blockquote {
  margin: 8px 0 0;
  padding-left: 10px;
  border-left: 3px solid var(--border);
  color: var(--text-2);
  font-size: 14px;
}

.meta {
  margin: 14px 0 0;
}
</style>
