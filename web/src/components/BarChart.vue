<script setup lang="ts">
// Single-series daily bar chart: one hue (no legend; the title names the series),
// 4px rounded tops anchored to the baseline, recessive gridlines, hover tooltip.
import { computed, onMounted, onUnmounted, ref } from "vue";

const props = defineProps<{
  title: string;
  points: Array<{ label: string; value: number }>;
  format: (value: number) => string;
}>();

const HEIGHT = 180;
const PAD = { top: 12, right: 8, bottom: 24, left: 52 };

const root = ref<HTMLElement | null>(null);
const width = ref(600);
const hover = ref<number | null>(null);
let observer: ResizeObserver | undefined;

onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (entry) width.value = Math.max(240, Math.round(entry.contentRect.width));
  });
  if (root.value) observer.observe(root.value);
});
onUnmounted(() => observer?.disconnect());

/** 1, 2, 2.5 or 5 times a power of ten, so axis labels stay round. */
function niceMax(max: number): number {
  if (max <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * pow >= max)!;
  return step * pow;
}

const layout = computed(() => {
  const n = props.points.length;
  const plotW = width.value - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const max = niceMax(Math.max(0, ...props.points.map((p) => p.value)));
  const band = n === 0 ? plotW : plotW / n;
  // 2px gap between adjacent bars at minimum; bars stay thin on wide charts.
  const barW = Math.max(2, Math.min(28, band - Math.max(2, band * 0.3)));
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;

  const bars = props.points.map((p, i) => {
    const x = PAD.left + band * i + (band - barW) / 2;
    const top = y(p.value);
    const h = PAD.top + plotH - top;
    const r = Math.min(4, barW / 2, h);
    // Rounded top corners only; the bottom stays square on the baseline.
    const path =
      h <= 0
        ? ""
        : `M${x},${PAD.top + plotH}V${top + r}Q${x},${top} ${x + r},${top}H${x + barW - r}Q${x + barW},${top} ${x + barW},${top + r}V${PAD.top + plotH}Z`;
    return { x, barW, top, path, bandX: PAD.left + band * i, band };
  });

  const ticks = [0, 0.5, 1].map((f) => ({ value: max * f, y: y(max * f) }));
  // First, middle and last date labels only, so they never collide.
  const labelIdx = n <= 3 ? props.points.map((_, i) => i) : [0, Math.floor((n - 1) / 2), n - 1];
  return { bars, ticks, labelIdx, plotH };
});

const tooltip = computed(() => {
  if (hover.value === null) return null;
  const p = props.points[hover.value];
  const bar = layout.value.bars[hover.value];
  if (!p || !bar) return null;
  const left = Math.min(Math.max(bar.x + bar.barW / 2, 70), width.value - 70);
  return { label: p.label, value: props.format(p.value), left, top: Math.max(bar.top - 8, 8) };
});
</script>

<template>
  <figure ref="root" class="chart">
    <figcaption class="chart-title">{{ title }}</figcaption>
    <div class="plot">
    <svg :width="width" :height="HEIGHT" :viewBox="`0 0 ${width} ${HEIGHT}`" role="img" :aria-label="title">
      <g class="grid">
        <template v-for="t in layout.ticks" :key="t.value">
          <line :x1="PAD.left" :x2="width - PAD.right" :y1="t.y" :y2="t.y" />
          <text :x="PAD.left - 8" :y="t.y" text-anchor="end" dominant-baseline="middle">{{ format(t.value) }}</text>
        </template>
      </g>
      <path
        v-for="(b, i) in layout.bars"
        :key="i"
        :d="b.path"
        class="bar"
        :class="{ dim: hover !== null && hover !== i }"
      />
      <g class="x-labels">
        <text
          v-for="i in layout.labelIdx"
          :key="i"
          :x="layout.bars[i]!.bandX + layout.bars[i]!.band / 2"
          :y="HEIGHT - 6"
          :text-anchor="i === 0 && points.length > 3 ? 'start' : i === points.length - 1 && points.length > 3 ? 'end' : 'middle'"
        >
          {{ points[i]!.label }}
        </text>
      </g>
      <!-- Hit targets span the full column, larger than the bar itself. -->
      <rect
        v-for="(b, i) in layout.bars"
        :key="`hit-${i}`"
        :x="b.bandX"
        :y="PAD.top"
        :width="b.band"
        :height="layout.plotH"
        fill="transparent"
        @mouseenter="hover = i"
        @mouseleave="hover = null"
      />
    </svg>
    <div v-if="tooltip" class="tooltip" :style="{ left: `${tooltip.left}px`, top: `${tooltip.top}px` }">
      <span class="tt-label">{{ tooltip.label }}</span>
      <strong>{{ tooltip.value }}</strong>
    </div>
    </div>
  </figure>
</template>

<style scoped>
.plot {
  position: relative;
}

.chart {
  margin: 0;
  min-width: 0;
}

.chart-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
  margin-bottom: 6px;
}

svg {
  display: block;
  overflow: visible;
}

.grid line {
  stroke: var(--border);
  stroke-width: 1;
}

.grid text,
.x-labels text {
  fill: var(--text-3);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.bar {
  fill: var(--series-1);
  transition: opacity 0.15s;
}

.bar.dim {
  opacity: 0.45;
}

.tooltip {
  position: absolute;
  transform: translate(-50%, -100%);
  pointer-events: none;
  background: var(--text);
  color: var(--bg);
  border-radius: 6px;
  padding: 4px 8px;
  font-size: 12px;
  white-space: nowrap;
  display: flex;
  gap: 8px;
}

.tt-label {
  opacity: 0.8;
}
</style>
