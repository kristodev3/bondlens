<script setup lang="ts">
import { computed, onActivated, onMounted, ref, watch } from "vue";
import { getMetrics, type Metrics } from "../api";
import BarChart from "../components/BarChart.vue";
import { formatDateTime, formatInt, formatMs, formatUsd } from "../lib/format";

const RANGES = [7, 30, 90] as const;

const days = ref<(typeof RANGES)[number]>(7);
const metrics = ref<Metrics | null>(null);
const error = ref<string | null>(null);
const showTable = ref(false);

async function load() {
  try {
    metrics.value = await getMetrics(days.value);
    error.value = null;
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}
onMounted(load);
onActivated(load);
watch(days, load);

/** Every UTC day in the range, including days without requests (the API omits those). */
const series = computed(() => {
  const m = metrics.value;
  if (!m) return [];
  const byDate = new Map(m.daily.map((d) => [d.date, d]));
  const today = new Date();
  return Array.from({ length: m.days }, (_, i) => {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (m.days - 1 - i)));
    const date = d.toISOString().slice(0, 10);
    const row = byDate.get(date);
    const label = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
    return { date, label, requests: row?.requests ?? 0, costUsd: row?.costUsd ?? 0 };
  });
});

const budgetPct = computed(() => {
  const b = metrics.value?.budget;
  return b ? Math.min(100, Math.round((100 * b.spentTodayUsd) / b.capUsd)) : 0;
});

const cacheShare = computed(() => {
  const t = metrics.value?.tokens;
  if (!t) return null;
  const prompt = t.input + t.cacheRead + t.cacheCreation;
  return prompt === 0 ? null : Math.round((100 * t.cacheRead) / prompt);
});

const OUTCOMES = [
  { key: "answered", label: "Answered", cls: "badge-good" },
  { key: "not_found", label: "Not in documents", cls: "" },
  { key: "refused", label: "Refused", cls: "badge-warn" },
  { key: "rate_limited", label: "Rate limited", cls: "badge-warn" },
  { key: "error", label: "Error", cls: "badge-bad" },
] as const;

const formatCount = (v: number) => formatInt(Math.round(v));
const formatCost = (v: number) => (v === 0 ? "$0" : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`);
</script>

<template>
  <section>
    <div class="head">
      <div>
        <h1 class="title">Metrics</h1>
        <p class="muted intro">Every question is logged with its tokens, Claude cost, and latency. Days are UTC.</p>
      </div>
      <div class="range" role="group" aria-label="Time range">
        <button
          v-for="r in RANGES"
          :key="r"
          type="button"
          class="range-btn"
          :aria-pressed="days === r"
          @click="days = r"
        >
          {{ r }} days
        </button>
      </div>
    </div>

    <div v-if="error" class="alert">Could not load metrics: {{ error }}</div>

    <template v-if="metrics">
      <div class="card budget">
        <div class="budget-row">
          <span><strong>Today's budget</strong> <span class="subtle">· resets {{ formatDateTime(metrics.budget.resetsAt) }}</span></span>
          <span class="num">{{ formatUsd(metrics.budget.spentTodayUsd) }} of {{ formatUsd(metrics.budget.capUsd) }}</span>
        </div>
        <div
          class="meter"
          role="meter"
          :aria-valuenow="budgetPct"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-label="Daily budget used"
        >
          <div class="meter-fill" :class="{ high: budgetPct >= 80 }" :style="{ width: `${budgetPct}%` }" />
        </div>
      </div>

      <div class="tiles">
        <div class="card tile">
          <span class="tile-label">Questions</span>
          <span class="tile-value">{{ formatInt(metrics.requests) }}</span>
        </div>
        <div class="card tile">
          <span class="tile-label">Claude cost</span>
          <span class="tile-value">{{ formatUsd(metrics.costUsd.total) }}</span>
          <span class="subtle">{{ formatUsd(metrics.costUsd.perRequest) }} per question</span>
        </div>
        <div class="card tile">
          <span class="tile-label">Claude latency</span>
          <span class="tile-value">{{ formatMs(metrics.generationMs.p50) }}</span>
          <span class="subtle">p50 · p95 {{ formatMs(metrics.generationMs.p95) }}</span>
        </div>
        <div class="card tile">
          <span class="tile-label">End-to-end latency</span>
          <span class="tile-value">{{ formatMs(metrics.latencyMs.p50) }}</span>
          <span class="subtle">p50 · p95 {{ formatMs(metrics.latencyMs.p95) }}</span>
        </div>
        <div class="card tile">
          <span class="tile-label">Prompt from cache</span>
          <span class="tile-value">{{ cacheShare === null ? "n/a" : `${cacheShare}%` }}</span>
          <span class="subtle">{{ formatInt(metrics.tokens.cacheRead) }} cached tokens</span>
        </div>
      </div>

      <p v-if="metrics.costUsd.unpriced > 0" class="subtle">
        {{ metrics.costUsd.unpriced }} request(s) used a model without a known price and are not in the cost total.
      </p>

      <div class="card charts">
        <BarChart title="Questions per day" :points="series.map((d) => ({ label: d.label, value: d.requests }))" :format="formatCount" />
        <BarChart title="Claude cost per day (USD)" :points="series.map((d) => ({ label: d.label, value: d.costUsd }))" :format="formatCost" />
        <button type="button" class="btn btn-sm table-toggle" :aria-expanded="showTable" @click="showTable = !showTable">
          {{ showTable ? "Hide" : "Show" }} as table
        </button>
        <div v-if="showTable" class="table-wrap">
          <table>
            <thead>
              <tr><th>Date (UTC)</th><th class="num">Questions</th><th class="num">Cost</th></tr>
            </thead>
            <tbody>
              <tr v-for="d in series" :key="d.date">
                <td>{{ d.date }}</td>
                <td class="num">{{ formatInt(d.requests) }}</td>
                <td class="num">{{ formatCost(d.costUsd) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="grid-2">
        <div class="card panel">
          <h2 class="panel-title">Outcomes</h2>
          <ul class="outcomes">
            <li v-for="o in OUTCOMES" :key="o.key">
              <span class="badge" :class="o.cls">{{ o.label }}</span>
              <span class="num">{{ formatInt(metrics.outcomes[o.key]) }}</span>
            </li>
          </ul>
        </div>
        <div class="card panel">
          <h2 class="panel-title">Tokens</h2>
          <ul class="outcomes">
            <li><span>Input (uncached)</span><span class="num">{{ formatInt(metrics.tokens.input) }}</span></li>
            <li><span>Cache reads</span><span class="num">{{ formatInt(metrics.tokens.cacheRead) }}</span></li>
            <li><span>Cache writes</span><span class="num">{{ formatInt(metrics.tokens.cacheCreation) }}</span></li>
            <li><span>Output</span><span class="num">{{ formatInt(metrics.tokens.output) }}</span></li>
            <li><span>Embedding (Voyage)</span><span class="num">{{ formatInt(metrics.tokens.embedding) }}</span></li>
          </ul>
        </div>
      </div>
    </template>
    <p v-else-if="!error" class="subtle">Loading…</p>
  </section>
</template>

<style scoped>
.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}

.title {
  font-size: 24px;
  margin: 0 0 6px;
}

.intro {
  margin: 0 0 20px;
}

.range {
  display: flex;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface);
}

.range-btn {
  border: 0;
  background: transparent;
  padding: 6px 12px;
  cursor: pointer;
  font-size: 14px;
}

.range-btn + .range-btn {
  border-left: 1px solid var(--border);
}

.range-btn[aria-pressed="true"] {
  background: var(--accent-soft);
  color: var(--accent-text);
  font-weight: 600;
}

.num {
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.budget {
  padding: 14px 16px;
}

.budget-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.meter {
  height: 8px;
  border-radius: 999px;
  background: var(--surface-2);
  overflow: hidden;
}

.meter-fill {
  height: 100%;
  background: var(--accent);
  border-radius: 999px;
}

.meter-fill.high {
  background: var(--warn);
}

.tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 12px;
  margin: 12px 0;
}

.tile {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tile-label {
  font-size: 13px;
  color: var(--text-2);
}

.tile-value {
  font-size: 24px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}

.charts {
  padding: 16px;
  display: grid;
  gap: 20px;
}

.table-toggle {
  justify-self: start;
}

.table-wrap {
  overflow-x: auto;
}

table {
  border-collapse: collapse;
  width: 100%;
  font-size: 14px;
}

th,
td {
  padding: 5px 8px;
  border-bottom: 1px solid var(--border);
  text-align: left;
}

th.num,
td.num {
  text-align: right;
}

.grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
  margin-top: 12px;
}

.panel {
  padding: 14px 16px;
}

.panel-title {
  font-size: 15px;
  margin: 0 0 10px;
}

.outcomes {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
}

.outcomes li {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
</style>
