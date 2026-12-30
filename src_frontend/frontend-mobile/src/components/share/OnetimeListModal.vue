<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import BaseModal from "@/components/common/BaseModal.vue";
import apiClient from "@/axiosClient";
import { listOnetimeMapUrls, invalidateOntimeMapUrl } from "@/router/urls";
import {
  canUpdateSharedUrl,
  formatShareExpiration,
  shareUpdateLocation,
  type SharedUrlSummary,
} from "../../../../template-scripts/src/map/common/share-url";

const props = defineProps<{ isOpen: boolean; zIndex?: number }>();
const emit = defineEmits<{
  create: [];
  edit: [row: SharedUrlSummary];
  close: [];
  message: [text: string];
}>();

const rows = ref<SharedUrlSummary[]>([]);
const loading = ref(false);
const loadFailed = ref(false);
const stopping = ref(false);
const showManualCopyHint = ref(false);
let requestId = 0;

async function loadRows() {
  const id = ++requestId;
  loading.value = true;
  loadFailed.value = false;
  try {
    const response = await apiClient.get<SharedUrlSummary[]>(listOnetimeMapUrls);
    if (id === requestId) rows.value = response.data;
  } catch {
    if (id === requestId) loadFailed.value = true;
  } finally {
    if (id === requestId) loading.value = false;
  }
}

watch(
  () => props.isOpen,
  (open) => {
    ++requestId;
    rows.value = [];
    showManualCopyHint.value = false;
    if (open) void loadRows();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  ++requestId;
});

function absoluteUrl(path: string) {
  return new URL(path, window.location.origin).href;
}

async function copyUrl(row: SharedUrlSummary) {
  const listRequest = requestId;
  try {
    await navigator.clipboard.writeText(absoluteUrl(row.url));
  } catch {
    if (listRequest !== requestId) return;
    const link = document.getElementById("share-link-" + row.id);
    const selection = window.getSelection();
    if (link && selection) {
      const range = document.createRange();
      range.selectNodeContents(link);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    showManualCopyHint.value = true;
    return;
  }
  if (listRequest === requestId) {
    showManualCopyHint.value = false;
    emit("message", "URLをコピーしました。");
  }
}

async function stop(row: SharedUrlSummary) {
  if (stopping.value) return;
  stopping.value = true;
  try {
    await apiClient.delete(invalidateOntimeMapUrl + row.id);
    rows.value = rows.value.filter((item) => item.id !== row.id);
    emit("message", "共有を停止しました。");
  } catch {
    emit("message", "共有を停止できませんでした。一覧を再取得します。");
    await loadRows();
  } finally {
    stopping.value = false;
  }
}
</script>

<template>
  <BaseModal
    :isOpen="isOpen"
    :zIndex="zIndex ?? 10"
    :close-on-overlay-click="false"
    @close="!stopping && emit('close')"
  >
    <div class="share-list">
      <header class="list-header">
        <h2>共有マップ<wbr />一覧</h2>
        <div class="list-actions">
          <button
            class="list-create compact-modal-action"
            :disabled="stopping"
            @click="emit('create')"
          >
            新規発行
          </button>
          <button class="compact-modal-close" :disabled="stopping" @click="emit('close')">
            閉じる
          </button>
        </div>
      </header>
      <p v-if="loading" role="status">共有URLを読み込んでいます…</p>
      <p v-else-if="loadFailed" role="alert">
        共有URLを取得できませんでした。 <button @click="loadRows">再取得</button>
      </p>
      <p v-else-if="!rows.length" class="list-empty">有効な共有URLはありません。</p>
      <div v-else class="list-table">
        <table aria-label="発行済み共有URL">
          <thead>
            <tr>
              <th>ラベル・URL</th>
              <th>共有方式</th>
              <th>有効期限</th>
              <th>パスワード保護</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id">
              <td>
                <strong>{{ row.label ?? "未設定" }}</strong>
                <a
                  :id="'share-link-' + row.id"
                  :href="row.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  :title="absoluteUrl(row.url)"
                  >{{ absoluteUrl(row.url) }}</a
                >
              </td>
              <td>{{ row.is_snapshot ? "全画面地図" : "レイヤ選択" }}</td>
              <td>{{ formatShareExpiration(row.expiration) }}</td>
              <td>{{ row.is_password_protected ? "あり" : "なし" }}</td>
              <td>
                <div class="row-actions">
                  <button @click="copyUrl(row)">コピー</button>
                  <button
                    :disabled="stopping || !canUpdateSharedUrl(row, false)"
                    :aria-describedby="
                      canUpdateSharedUrl(row, false) ? undefined : 'share-update-' + row.id
                    "
                    @click="emit('edit', row)"
                  >
                    更新
                  </button>
                  <button :disabled="stopping" @click="stop(row)">失効</button>
                </div>
                <small
                  v-if="!canUpdateSharedUrl(row, false)"
                  :id="'share-update-' + row.id"
                  class="update-location"
                >
                  {{ shareUpdateLocation(row) }}
                </small>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="showManualCopyHint" role="status">URLを選択してコピーしてください。</p>
    </div>
  </BaseModal>
</template>

<style scoped>
.share-list {
  width: 100%;
  max-height: 80dvh;
  overflow: auto;
}
.list-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: start;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid #ccc;
  margin-bottom: 12px;
}
.list-header h2 {
  grid-column: 2;
  align-self: center;
  margin: 0;
}
.list-header h2,
.list-empty {
  text-align: center;
}
.list-actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}
.list-create {
  background-color: #2165bb;
  border-color: #2165bb;
  color: white;
}
.list-table {
  max-height: 48dvh;
  overflow: auto;
}
.list-table table {
  width: 100%;
  margin-top: 0;
}
.list-table th {
  position: sticky;
  top: 0;
  background: rgb(44, 52, 78);
  color: whitesmoke;
  white-space: nowrap;
}
.list-table td {
  padding: 5px 8px;
}
.list-table td:first-child {
  overflow-wrap: anywhere;
}
.list-table a {
  display: block;
  max-width: 32ch;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.row-actions {
  display: flex;
  gap: 4px;
}
.row-actions button {
  white-space: nowrap;
}
.list-header button:disabled,
.row-actions button:disabled {
  opacity: 0.5;
  cursor: default;
}
.update-location {
  display: block;
  margin-top: 4px;
}
@media (max-width: 600px) {
  .list-header {
    container-type: inline-size;
    grid-template-columns: 5.5em minmax(0, 1fr) 5.5em;
    column-gap: 0;
  }
  .list-header h2 {
    grid-column: 1 / -1;
  }
  .list-actions {
    grid-area: 1 / 1 / auto / -1;
    justify-content: space-between;
  }
  /* 左右の列は幅の広い「新規発行」に合わせ、見出しを中央に保つ。 */
  @container (min-width: 16em) {
    .list-header h2 {
      grid-area: 1 / 2;
      font-size: clamp(1rem, 5cqi, 1.5rem);
      line-height: 1.25;
      word-break: keep-all;
    }
    .list-actions {
      display: contents;
    }
    .list-actions button {
      grid-row: 1;
      justify-self: end;
    }
    .list-actions .list-create {
      justify-self: start;
    }
  }
}
</style>
