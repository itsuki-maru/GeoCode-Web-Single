<script setup lang="ts">
import { computed, ref, reactive, watch, onBeforeUnmount } from "vue";
import type { UploadProgressState } from "@/interface";
import BaseModal from "@/components/common/BaseModal.vue";
import { useImageResize } from "@/composables/useImageResize";
import { useVideoPoster } from "@/composables/useVideoPoster";
import { ALLOWED_MIME_TYPES, isMP4, isPDF } from "@/composables/useFileTypeCheck";
import { modelFileMarkdown, savedModelFormat } from "./model";
import {
  initialUploadState,
  uploadSelection,
  uploadPayload,
  formatUploadSize,
  isModelSelection,
  uploadErrorMessage,
} from "./upload-ui";
import { useImageStore } from "@/stores/images";
import { useApplicationInitStore } from "@/stores/appInits";
import { imageUploadUrl, getUserInfoUrl } from "@/router/urls";
import apiClient from "@/axiosClient";

const props = defineProps<{
  isOpen: boolean;
  modelMode?: boolean;
  baseUrl: string;
  mobile?: boolean;
  isEditingMapObject: boolean;
}>();

const emit = defineEmits<{
  close: [];
  uploaded: [markdownLink: string, uniqueFileName: string];
  message: [text: string];
  uploadProgressChange: [progress: UploadProgressState];
}>();

const imageStore = useImageStore();
const appInit = useApplicationInitStore();
const uploadLimitMb = computed(() => appInit.appInitData.maxUploadFileSizeMb);
const { resizeImageWithCanvas } = useImageResize();
const { generateVideoPoster } = useVideoPoster();
const form = reactive(initialUploadState());
const fileInputRef = ref<HTMLInputElement | null>(null);
// iPadOS の「ファイル」では独自拡張子の accept 指定で選択できなくなる場合がある。
const pickerTypes = computed(() =>
  navigator.maxTouchPoints > 0 || /iPad|iPhone|iPod/.test(navigator.userAgent)
    ? undefined
    : props.modelMode
      ? ".spz,.glb"
      : [...ALLOWED_MIME_TYPES, ".mov", "video/quicktime", ".spz", ".glb"].join(","),
);
const kindLabel = { image: "画像", video: "動画", pdf: "PDF", spz: "3D空間", glb: "3D空間" };
const isUploadReady = computed(
  () =>
    form.selection !== null &&
    !form.uploading &&
    !form.checkingPrivacy &&
    (!isModelSelection(form.selection) || form.isPrivate !== undefined),
);

const preparationProgress = (fileName = "", message = ""): void => {
  emit("uploadProgressChange", {
    isOpen: Boolean(fileName),
    phase: "preparing",
    percent: null,
    fileName,
    message,
  });
};

const { select, clear, checkPrivacy } = uploadSelection(form, {
  allowedTypes: ALLOWED_MIME_TYPES,
  resize: resizeImageWithCanvas,
  poster: generateVideoPoster,
  readPrivacy: async () => {
    const { data } = await apiClient.get(getUserInfoUrl, {
      timeout: 15_000,
      adapter: "fetch",
      fetchOptions: { cache: "no-store" },
    });
    return data.is_private;
  },
  notify: (text) => emit("message", text),
  progress: preparationProgress,
});

const imageClear = () => {
  if (form.uploading) preparationProgress();
  clear();
  if (fileInputRef.value) fileInputRef.value.value = "";
};
watch(() => [props.isOpen, props.modelMode], imageClear);
onBeforeUnmount(imageClear);

const onImageSelect = async () => {
  const input = fileInputRef.value;
  const file = input?.files?.[0];
  if (!input || !file) {
    emit(
      "message",
      props.modelMode ? "SPZまたはGLBファイルを選択してください。" : "ファイルを選択してください。",
    );
    return;
  }
  input.value = ""; // 検査エラー後も同じファイルを選び直せるようにする。
  await select(file, props.modelMode === true, uploadLimitMb.value);
};

const uploadImage = async () => {
  const selection = form.selection;
  if (!selection || !isUploadReady.value) return;
  const model = isModelSelection(selection);
  const fileName = selection.file.name;
  form.uploading = true;
  try {
    if (model && !(await checkPrivacy())) return;
    if (form.selection !== selection) return;
    const report = ({ loaded = 0, total }: { loaded?: number; total?: number }) => {
      if (form.selection !== selection) return;
      const percent = total ? Math.min(100, Math.round((loaded / total) * 100)) : null;
      emit("uploadProgressChange", {
        isOpen: true,
        phase: percent === 100 ? "finalizing" : "uploading",
        percent: percent === 100 ? null : percent,
        fileName,
        message:
          percent === 100
            ? model
              ? `${selection.kind.toUpperCase()}のデータを検査して保存しています。`
              : "アップロード完了。サーバーで保存処理中です。"
            : "ファイルをアップロードしています。",
        loadedBytes: loaded,
        totalBytes: total,
      });
    };
    emit("uploadProgressChange", {
      isOpen: true,
      phase: "uploading",
      percent: 0,
      fileName,
      message: "ファイルをアップロードしています。",
      loadedBytes: 0,
    });
    const response = await apiClient.post(imageUploadUrl, uploadPayload(selection), {
      onUploadProgress: report,
    });
    // 一覧更新やクリップボードの失敗を、登録そのものの失敗として扱わない。
    void Promise.resolve(imageStore.initList()).catch(() =>
      emit("message", "登録しましたが、一覧を更新できませんでした。"),
    );
    if (form.selection !== selection) return;
    const uniqueFileName = response.data?.uuid_filename;
    if (
      typeof uniqueFileName !== "string" ||
      savedModelFormat(uniqueFileName) !== (model ? selection.kind : undefined)
    ) {
      imageClear();
      form.error = "登録したファイルの保存名を確認できませんでした。ファイル一覧をご確認ください。";
      return;
    }
    const prefix = isMP4(uniqueFileName) ? "?" : isPDF(uniqueFileName) ? "" : "!";
    const markdown = model
      ? modelFileMarkdown(uniqueFileName, fileName)
      : `${prefix}[${fileName}](${props.baseUrl}/static/images/${uniqueFileName})`;
    emit("uploaded", markdown, uniqueFileName);
    imageClear();
  } catch (error) {
    if (form.selection !== selection) return;
    const message = uploadErrorMessage(error, model);
    if (model) {
      form.error = message;
    } else {
      imageClear();
      emit("message", message);
    }
  } finally {
    if (form.selection === selection) {
      form.uploading = false;
      preparationProgress();
    }
  }
};
</script>

<template>
  <BaseModal :isOpen="isOpen" :closeOnOverlayClick="!form.uploading" @close="emit('close')">
    <div class="upload-modal-content" :class="{ mobile }">
      <h2 class="modal-h2">{{ modelMode ? "3D空間の追加" : "ファイルの追加" }}</h2>
      <p class="upload-lead" v-if="modelMode">
        Scaniverse などで書き出した SPZ（スプラット）か GLB（メッシュ）を選択してください。
      </p>
      <p class="upload-lead" v-else>画像・動画・PDF・3D空間を1件ずつ追加できます。</p>
      <p v-if="isEditingMapObject" class="upload-context">
        アップロード後、編集中の内容欄にリンクを挿入します。
      </p>

      <div class="upload-panel">
        <button
          type="button"
          class="file-picker-card"
          :disabled="form.uploading"
          @click="fileInputRef?.click()"
        >
          <span class="file-picker-title">{{
            modelMode ? "SPZ・GLBファイルを選択" : "ファイルを選択"
          }}</span>
          <span class="file-picker-subtitle">{{
            modelMode ? "SPZ v2・v3・v4 / GLB 2.0" : "JPEG, PNG, WebP, GIF, MP4, MOV, PDF, SPZ, GLB"
          }}</span>
        </button>
        <input
          ref="fileInputRef"
          type="file"
          :accept="pickerTypes"
          id="image1"
          class="file-input"
          :disabled="form.uploading"
          @change="onImageSelect"
        />

        <div class="selection-summary" :class="{ empty: !form.selection }">
          <p v-if="form.inspecting" class="empty-text" role="status">
            3D空間のデータを確認しています…
          </p>
          <div v-else-if="form.conversion" class="summary-row">
            <span class="summary-value file-name">{{ form.conversion.fileName }}</span>
            <span role="status" class="empty-text">{{ form.conversion.message }}</span>
            <div class="conversion-progress">
              <progress
                aria-label="MP4への変換"
                :value="form.conversion.percent ?? undefined"
                max="100"
              />
              <span v-if="form.conversion.percent !== null">{{ form.conversion.percent }}%</span>
            </div>
          </div>
          <template v-else-if="form.selection">
            <div class="summary-row">
              <span class="summary-label">選択中</span>
              <span class="summary-value file-name">{{ form.selection.file.name }}</span>
            </div>
            <div class="summary-meta">
              <span class="meta-chip">{{ kindLabel[form.selection.kind] }}</span>
              <span class="meta-chip">{{ formatUploadSize(form.selection.file.size) }}</span>
              <template v-if="form.selection.kind === 'spz'">
                <span class="meta-chip">SPZ v{{ form.selection.version }}</span>
                <span class="meta-chip"
                  >{{ form.selection.numSplats.toLocaleString("ja-JP") }} 点</span
                >
              </template>
              <template v-else-if="form.selection.kind === 'glb'">
                <span class="meta-chip">GLB 2.0</span>
                <span class="meta-chip"
                  >三角形 {{ form.selection.triangles.toLocaleString("ja-JP") }}</span
                >
                <span class="meta-chip"
                  >テクスチャ {{ form.selection.textures.toLocaleString("ja-JP") }}</span
                >
              </template>
              <span v-else-if="form.selection.file.type" class="meta-chip meta-chip-muted">{{
                form.selection.file.type
              }}</span>
            </div>
            <p
              v-if="
                isModelSelection(form.selection) &&
                !form.checkingPrivacy &&
                form.isPrivate === undefined
              "
              class="upload-error"
              role="alert"
            >
              公開範囲を確認できませんでした。
              <button type="button" class="spz-retry" @click="checkPrivacy()">再確認</button>
            </p>
          </template>
          <p v-else-if="!form.error" class="empty-text">
            1ファイルあたり{{ uploadLimitMb }} MiBまでアップロードできます。
            <template v-if="modelMode">
              SPZは500万点・展開後256 MiBまで、GLBは画像を含めて1ファイルにまとめてください。
            </template>
            <template v-else>MOVはこの端末でMP4に変換します。</template>
          </p>
          <p class="upload-error" v-if="form.error" role="alert">{{ form.error }}</p>
        </div>

        <div class="action-row">
          <button
            type="button"
            class="btn-file-upload"
            :disabled="!isUploadReady"
            @click="uploadImage()"
          >
            {{
              form.checkingPrivacy
                ? "確認中..."
                : form.uploading
                  ? "アップロード中..."
                  : "アップロード"
            }}
          </button>
          <button
            type="button"
            class="btn-secondary"
            :disabled="(!form.selection && !form.inspecting && !form.conversion) || form.uploading"
            @click="imageClear()"
          >
            {{ form.conversion ? "変換を中止" : "選択をクリア" }}
          </button>
        </div>
      </div>
      <div class="btn-zone">
        <button
          type="button"
          :disabled="form.uploading"
          @click="emit('close')"
          class="btn-standard"
        >
          閉じる
        </button>
      </div>
    </div>
  </BaseModal>
</template>

<style scoped>
.upload-modal-content {
  max-height: calc(100dvh - 72px);
  overflow-y: auto;
  overscroll-behavior: contain;
}

.spz-retry {
  margin-left: 4px;
  background: #2246a0;
  color: white;
  padding: 8px 12px;
  min-height: 40px;
}

.upload-error {
  margin: 8px 0 0;
  font-size: 14px;
  color: #99231f;
  line-height: 1.5;
}

.modal-h2 {
  border-bottom: solid 2px #acacac;
  text-align: center;
}

.upload-lead,
.upload-context {
  margin: 12px 0 0;
  line-height: 1.5;
}

.upload-context {
  color: #3559a9;
}

.upload-panel {
  margin-top: 16px;
  padding: 16px;
  border: 1px solid #d5dce8;
  border-radius: 16px;
  background: linear-gradient(180deg, #ffffff 0%, #f4f7fb 100%);
}

.file-input {
  display: none;
}

.file-picker-card {
  width: 100%;
  min-height: 76px;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 18px 16px;
  border: 2px dashed #7d96d7;
  border-radius: 14px;
  background-color: #f8fbff;
  color: #1d3776;
  text-align: center;
  cursor: pointer;
}

.file-picker-title {
  font-size: 16px;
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

.conversion-progress {
  display: flex;
  gap: 10px;
  align-items: center;
  color: #1d3776;
  font-variant-numeric: tabular-nums;
}

.conversion-progress progress {
  flex: 1;
  min-width: 0;
  accent-color: #1c3abe;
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
  gap: 10px;
  margin-top: 16px;
}

.action-row button {
  flex: 1;
}

.btn-file-upload {
  min-height: 44px;
  font-size: 14px;
  background: rgb(28, 58, 190);
  color: #fff;
  border-radius: 12px;
}

.btn-secondary {
  min-height: 44px;
  background: #d9deea;
  color: #25304a;
  border-radius: 12px;
}

.btn-file-upload:disabled,
.btn-secondary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.mobile .btn-zone {
  margin-top: 20px;
  display: flex;
  justify-content: flex-end;
}

.mobile .btn-standard {
  min-width: 90px;
}

.upload-modal-content:not(.mobile) {
  width: min(40vw, 560px);
}
@media (max-width: 900px) {
  .upload-modal-content:not(.mobile) {
    width: min(70vw, 560px);
  }
}
@media (max-width: 640px) {
  .upload-modal-content:not(.mobile) {
    width: min(calc(100vw - 64px), 560px);
  }
  .action-row {
    flex-direction: column;
  }
}
</style>
