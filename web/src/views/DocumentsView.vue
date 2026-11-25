<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref } from "vue";
import { deleteDocument, documentPageUrl, listDocuments, uploadDocument, type DocumentInfo } from "../api";
import { formatBytes, formatDateTime, formatInt } from "../lib/format";

const MAX_BYTES = 20 * 1024 * 1024;
const POLL_MS = 3000;

const documents = ref<DocumentInfo[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
const file = ref<File | null>(null);
const title = ref("");
const uploading = ref(false);
const uploadError = ref<string | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let active = false;

const processing = computed(() => documents.value.some((d) => d.status === "processing"));

async function refresh() {
  clearTimeout(timer);
  try {
    documents.value = await listDocuments();
    error.value = null;
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
  // Poll only while something is being ingested and this tab is visible.
  if (active && processing.value) timer = setTimeout(refresh, POLL_MS);
}

function start() {
  active = true;
  void refresh();
}
function stop() {
  active = false;
  clearTimeout(timer);
}
onMounted(start);
onActivated(start);
onDeactivated(stop);
onUnmounted(stop);

function onFileChange(event: Event) {
  uploadError.value = null;
  const picked = (event.target as HTMLInputElement).files?.[0] ?? null;
  if (picked && picked.size > MAX_BYTES) {
    uploadError.value = `The file is ${formatBytes(picked.size)}; the limit is 20 MB.`;
    file.value = null;
    return;
  }
  file.value = picked;
}

async function upload() {
  if (!file.value) return;
  uploading.value = true;
  uploadError.value = null;
  try {
    await uploadDocument(file.value, title.value);
    file.value = null;
    title.value = "";
    if (fileInput.value) fileInput.value.value = "";
    await refresh();
  } catch (err) {
    uploadError.value = err instanceof Error ? err.message : String(err);
  } finally {
    uploading.value = false;
  }
}

async function remove(doc: DocumentInfo) {
  if (!confirm(`Delete “${doc.title}” and its search index? This cannot be undone.`)) return;
  try {
    await deleteDocument(doc.id);
    await refresh();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

const STATUS = {
  processing: { label: "Processing", cls: "badge-warn" },
  ready: { label: "Ready", cls: "badge-good" },
  failed: { label: "Failed", cls: "badge-bad" },
} as const;
</script>

<template>
  <section>
    <h1 class="title">Documents</h1>
    <p class="muted intro">
      Upload a prospectus PDF (max 20 MB). It is split into pages and chunks and embedded in the background; on the
      free embedding tier a 300-page prospectus takes about 25 minutes.
    </p>

    <form class="card upload" @submit.prevent="upload">
      <div class="upload-fields">
        <label class="file-label">
          <span class="label">PDF file</span>
          <input ref="fileInput" type="file" accept="application/pdf,.pdf" class="field" @change="onFileChange" />
        </label>
        <label>
          <span class="label">Title <span class="subtle">(optional)</span></span>
          <input v-model="title" type="text" maxlength="200" class="field" placeholder="Defaults to the file name" />
        </label>
      </div>
      <div class="upload-bar">
        <div v-if="uploadError" class="alert" role="alert">{{ uploadError }}</div>
        <button class="btn btn-primary" type="submit" :disabled="!file || uploading">
          {{ uploading ? "Uploading…" : "Upload" }}
        </button>
      </div>
    </form>

    <div v-if="error" class="alert list-alert">{{ error }}</div>
    <p v-if="loading" class="subtle">Loading…</p>
    <p v-else-if="documents.length === 0" class="subtle">No documents uploaded yet.</p>

    <ul class="docs">
      <li v-for="d in documents" :key="d.id" class="card doc">
        <div class="doc-head">
          <h2 class="doc-title">{{ d.title }}</h2>
          <span class="badge" :class="STATUS[d.status].cls">{{ STATUS[d.status].label }}</span>
        </div>
        <p class="subtle doc-meta">
          {{ d.filename }} · {{ formatBytes(d.sizeBytes) }}
          <template v-if="d.pageCount !== null"> · {{ formatInt(d.pageCount) }} pages</template>
          <template v-if="d.chunkCount > 0"> · {{ formatInt(d.chunkCount) }} chunks</template>
          · uploaded {{ formatDateTime(d.createdAt) }}
        </p>
        <div v-if="d.status === 'processing'" class="progress">
          <div
            class="bar"
            role="progressbar"
            :aria-valuenow="d.progress"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-label="`Ingestion progress for ${d.title}`"
          >
            <div class="fill" :style="{ width: `${d.progress}%` }" />
          </div>
          <span class="subtle">{{ d.progress }}%</span>
        </div>
        <p v-if="d.status === 'failed' && d.error" class="alert doc-error">{{ d.error }}</p>
        <div class="doc-actions">
          <a class="btn btn-sm" :href="documentPageUrl(d.id, 1)" target="_blank" rel="noopener">Open PDF ↗</a>
          <button class="btn btn-sm btn-danger" type="button" @click="remove(d)">Delete</button>
        </div>
      </li>
    </ul>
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

.upload {
  padding: 16px;
}

.upload-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.label {
  display: block;
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 4px;
}

.upload-bar {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}

.upload-bar .alert {
  flex: 1;
}

.list-alert {
  margin-top: 16px;
}

.docs {
  list-style: none;
  padding: 0;
  margin: 20px 0 0;
  display: grid;
  gap: 12px;
}

.doc {
  padding: 14px 16px;
}

.doc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.doc-title {
  font-size: 16px;
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.doc-meta {
  margin: 4px 0 0;
}

.progress {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}

.bar {
  flex: 1;
  height: 6px;
  background: var(--surface-2);
  border-radius: 999px;
  overflow: hidden;
}

.fill {
  height: 100%;
  background: var(--accent);
  border-radius: 999px;
  transition: width 0.4s;
}

.doc-error {
  margin: 10px 0 0;
}

.doc-actions {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}

@media (max-width: 560px) {
  .upload-fields {
    grid-template-columns: 1fr;
  }
}
</style>
