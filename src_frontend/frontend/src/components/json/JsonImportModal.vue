<script setup lang="ts">
import { computed, ref, watch } from "vue";
import BaseModal from "@/components/common/BaseModal.vue";
import ModalHeader from "../../../../template-scripts/src/common/ModalHeader.vue";
import { authCheckUrl, importJsonUrl } from "@/router/urls";
import apiClient from "@/axiosClient";
import {
  beginJsonImport,
  completeJsonImport,
  type JsonImportAttempt,
} from "@/utils/json-import-attempt";

const props = defineProps<{
  isOpen: boolean;
  accountScope: string;
  syncBusy?: boolean;
  syncFailed?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  message: [text: string];
  showProgress: [show: boolean];
  imported: [];
  retrySync: [];
}>();

const isJsonSendNow = ref(false);
const fileInputRef = ref<HTMLInputElement | null>(null);
const selectedFile = ref<File | null>(null);
const selectedFileName = ref("");
const selectedFileSize = ref<number | null>(null);
const selectedMimeType = ref("");

const isImportReady = computed(
  () =>
    selectedFile.value !== null && !!props.accountScope && !isJsonSendNow.value && !props.syncBusy,
);

const formatFileSize = (size: number | null): string => {
  if (size === null) return "-";
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
};

watch(isJsonSendNow, () => {
  emit("showProgress", isJsonSendNow.value);
});

const onJsonSelect = (): void => {
  const element = fileInputRef.value;
  if (!element || !element.files || element.files.length === 0) {
    clearJson();
    return;
  }

  const fileObj = element.files[0];
  if (fileObj) {
    selectedFile.value = fileObj;
    selectedFileName.value = fileObj.name;
    selectedFileSize.value = fileObj.size;
    selectedMimeType.value = fileObj.type;
  }
};

const importJsonData = async (): Promise<void> => {
  if (isJsonSendNow.value || props.syncBusy) return;
  const fileObj = selectedFile.value;
  if (!fileObj) {
    emit("message", "JSONファイルを選択してください。");
    return;
  }
  if (fileObj.size > 20 * 1024 * 1024) {
    emit("message", "JSONファイルは20MiB以内にしてください。");
    return;
  }
  isJsonSendNow.value = true;
  const accountScope = props.accountScope;
  const payload = new FormData();
  payload.append("upload_file", fileObj);

  let attempt: JsonImportAttempt;
  try {
    attempt = await beginJsonImport(accountScope, fileObj);
    const account = await apiClient.get<{ id: string }>(authCheckUrl);
    if (account.data.id !== accountScope || props.accountScope !== accountScope) {
      throw new Error("アカウントが変わりました。画面を再読み込みしてから取り込んでください。");
    }
    await apiClient.post(importJsonUrl, payload, {
      headers: { "Idempotency-Key": attempt.key, "X-Import-Account": accountScope },
    });
  } catch (error) {
    const message = apiClient.isAxiosError(error)
      ? (error.response?.data as { error?: string })?.error
      : error instanceof Error
        ? error.message
        : undefined;
    emit(
      "message",
      message ?? "インポート結果を確認できませんでした。同じファイルで再試行してください。",
    );
    return;
  } finally {
    isJsonSendNow.value = false;
  }
  completeJsonImport(attempt);
  clearJson();
  emit("imported");
};

const clearJson = (): void => {
  selectedFile.value = null;
  selectedFileName.value = "";
  selectedFileSize.value = null;
  selectedMimeType.value = "";
  if (!fileInputRef.value || fileInputRef.value.value === null) return;
  fileInputRef.value.value = "";
};
</script>

<template>
  <BaseModal :isOpen="isOpen" @close="emit('close')">
    <div class="json-import-content">
      <ModalHeader title="データのインポート（JSON）" @close="emit('close')" />
      <div class="json-import-body">
        <p class="upload-lead">エクスポート済みの JSON ファイルを 1 件選択してインポートします。</p>
        <p>
          version
          3は20MiB、旧形式は5MiBまでです。画像は参照のみで、取り込み後の公開は無効になります。
        </p>
        <p>
          結果を確認できない場合は同じファイルで再試行できます。成功後の再取り込みではコピーが増えます。
        </p>
        <div v-if="syncFailed" class="sync-retry" role="status">
          <p>インポートは完了しています。再取り込みせずに画面の表示だけを更新できます。</p>
          <button type="button" :disabled="syncBusy || isJsonSendNow" @click="emit('retrySync')">
            表示を再更新
          </button>
        </div>

        <div class="upload-panel">
          <label for="jsonfile" class="file-picker-card">
            <span class="file-picker-title">JSONファイルを選択</span>
            <span class="file-picker-subtitle">クリックして .json ファイルを追加</span>
          </label>
          <input
            ref="fileInputRef"
            type="file"
            accept=".json,application/json"
            id="jsonfile"
            class="file-input"
            :disabled="isJsonSendNow"
            @change="onJsonSelect"
          />

          <div class="selection-summary" :class="{ empty: !selectedFileName }">
            <template v-if="selectedFileName">
              <div class="summary-row">
                <span class="summary-label">選択中</span>
                <span class="summary-value file-name">{{ selectedFileName }}</span>
              </div>
              <div class="summary-meta">
                <span class="meta-chip">JSON</span>
                <span class="meta-chip">{{ formatFileSize(selectedFileSize) }}</span>
                <span v-if="selectedMimeType" class="meta-chip meta-chip-muted">{{
                  selectedMimeType
                }}</span>
              </div>
            </template>
            <p v-else class="empty-text">
              まだファイルは選択されていません。インポート前に内容を確認してください。
            </p>
          </div>

          <div class="action-row">
            <button
              type="submit"
              class="btn-file-upload"
              :disabled="!isImportReady"
              @click.prevent="importJsonData()"
            >
              {{ isJsonSendNow ? "インポート中..." : "インポート" }}
            </button>
            <button
              type="button"
              class="btn-secondary"
              :disabled="!selectedFileName || isJsonSendNow"
              @click.prevent="clearJson()"
            >
              選択をクリア
            </button>
          </div>
        </div>
      </div>
    </div>
  </BaseModal>
</template>

<style scoped>
.json-import-content {
  display: flex;
  flex-direction: column;
  width: min(560px, calc(100vw - 64px));
  max-height: calc(100dvh - 64px);
}

.json-import-body {
  overflow-y: auto;
}

.upload-lead {
  margin: 0;
  line-height: 1.5;
}

.upload-panel {
  margin-top: 18px;
  padding: 18px;
  border: 1px solid #d5dce8;
  border-radius: 16px;
  background: linear-gradient(180deg, #ffffff 0%, #f4f7fb 100%);
}

.file-input {
  display: none;
}

.file-picker-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 24px 18px;
  border: 2px dashed #7d96d7;
  border-radius: 14px;
  background-color: #f8fbff;
  color: #1d3776;
  text-align: center;
  cursor: pointer;
}

.file-picker-title {
  font-size: 17px;
  font-weight: 700;
}

.file-picker-subtitle {
  font-size: 13px;
  color: #49619b;
}

.selection-summary {
  margin-top: 14px;
  padding: 14px;
  border-radius: 14px;
  background-color: #ffffff;
  border: 1px solid #dbe3f0;
}

.selection-summary.empty {
  background-color: #f9fafc;
}

.summary-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.summary-label {
  font-size: 12px;
  color: #5d6b83;
}

.summary-value {
  color: #1e2430;
}

.file-name {
  font-weight: 700;
  word-break: break-all;
}

.summary-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.meta-chip {
  padding: 4px 10px;
  border-radius: 999px;
  background-color: #e8eefb;
  color: #28407d;
  font-size: 12px;
}

.meta-chip-muted {
  background-color: #eef1f6;
  color: #556173;
}

.empty-text {
  margin: 0;
  color: #66758d;
  line-height: 1.5;
}

.action-row {
  display: flex;
  gap: 12px;
  margin-top: 18px;
}

.action-row button {
  flex: 1;
}

.btn-file-upload {
  min-height: 44px;
  font-size: 14px;
  background: rgb(28, 58, 190);
  color: #fff;
}

.btn-secondary {
  min-height: 44px;
  background: #d9deea;
  color: #25304a;
}

.btn-file-upload:disabled,
.btn-secondary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

@media (max-width: 640px) {
  .action-row {
    flex-direction: column;
  }
}
</style>
