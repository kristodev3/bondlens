<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import ChatView from "./views/ChatView.vue";
import DocumentsView from "./views/DocumentsView.vue";
import MetricsView from "./views/MetricsView.vue";

// Hash-based tabs: three views do not need a router, and the URL stays shareable.
const TABS = [
  { id: "chat", label: "Ask" },
  { id: "documents", label: "Documents" },
  { id: "metrics", label: "Metrics" },
] as const;
type TabId = (typeof TABS)[number]["id"];

const fromHash = (): TabId => {
  const id = location.hash.slice(1);
  return TABS.some((t) => t.id === id) ? (id as TabId) : "chat";
};

const tab = ref<TabId>(fromHash());
const onHashChange = () => (tab.value = fromHash());
onMounted(() => window.addEventListener("hashchange", onHashChange));
onUnmounted(() => window.removeEventListener("hashchange", onHashChange));
</script>

<template>
  <header class="header">
    <div class="container header-inner">
      <a class="brand" href="#chat">
        <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
          <rect width="32" height="32" rx="8" fill="var(--accent)" />
          <path d="M9 22l5-6 4 3 5-8" stroke="#fff" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span>BondLens</span>
      </a>
      <nav class="tabs" aria-label="Sections">
        <a v-for="t in TABS" :key="t.id" :href="`#${t.id}`" class="tab" :aria-current="tab === t.id ? 'page' : undefined">
          {{ t.label }}
        </a>
      </nav>
    </div>
  </header>

  <main class="container main">
    <!-- KeepAlive preserves the conversation when switching tabs. -->
    <KeepAlive>
      <ChatView v-if="tab === 'chat'" />
      <DocumentsView v-else-if="tab === 'documents'" />
      <MetricsView v-else />
    </KeepAlive>
  </main>
</template>

<style scoped>
.header {
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  position: sticky;
  top: 0;
  z-index: 10;
}

.header-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 56px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  font-size: 17px;
  color: var(--text);
  text-decoration: none;
}

.tabs {
  display: flex;
  gap: 2px;
}

.tab {
  padding: 6px 12px;
  border-radius: 8px;
  color: var(--text-2);
  text-decoration: none;
  font-weight: 500;
}

.tab:hover {
  background: var(--surface-2);
}

.tab[aria-current="page"] {
  color: var(--accent-text);
  background: var(--accent-soft);
}

.main {
  padding-top: 24px;
  padding-bottom: 48px;
}

@media (max-width: 480px) {
  .brand span {
    display: none;
  }
}
</style>
