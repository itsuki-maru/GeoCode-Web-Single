<script setup lang="ts">
import { computed, ref } from "vue";
import BaseModal from "@/components/common/BaseModal.vue";
import ConfirmModal from "@/components/common/ConfirmModal.vue";
import ZoomableImage from "./ZoomableImage.vue";
import { isMP4 } from "@/composables/useFileTypeCheck";
import { useImageStore } from "@/stores/images";
import { imageDeleteUrl } from "@/router/urls";
import { baseUrl } from "@/setting";
import apiClient from "@/axiosClient";
import { isTokenRotationError } from "../../../../template-scripts/src/auth/authErrors";
import { AxiosError } from "axios";

const props = defineProps<{
  isOpen: boolean;
  imageFilename: string;
  imageId: string;
  readOnly?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  message: [text: string];
  loginRedirect: [];
}>();

const imageStore = useImageStore();
const showDeleteConfirm = ref(false);
// 一覧の削除ボタンからはプレビューを生成せず、そのまま削除確認へ進む。
const deleteOnly = computed(
  () => props.isOpen && !props.readOnly && !!props.imageId && !props.imageFilename,
);
const imageUrl = computed(() => {
  if (!props.imageFilename) return "";
  const prefix = props.readOnly ? baseUrl : `${baseUrl}/static/images/`;
  return `${prefix}${props.imageFilename}`;
});

const onDelete = async (): Promise<void> => {
  if (!props.imageId) {
    showDeleteConfirm.value = false;
    return;
  }
  try {
    await apiClient.delete(imageDeleteUrl + `/${props.imageId}`);
    imageStore.deleteImage(props.imageId);
    emit("message", "削除しました。");
  } catch (error) {
    if (apiClient.isAxiosError(error)) {
      const axiosError = error as AxiosError;
      if (axiosError.response) {
        const status = axiosError.response.status;
        switch (status) {
          case 400:
            emit("message", `${axiosError.response.data}`);
            break;
          case 401:
            if (isTokenRotationError(error)) {
              emit("message", "画像を削除できませんでした。再試行してください。");
            } else {
              emit("loginRedirect");
            }
            break;
          default:
            console.error(`An error occurred: ${status}`, axiosError.response.data);
        }
      }
    }
  }
  showDeleteConfirm.value = false;
  emit("close");
};
</script>

<template>
  <BaseModal :isOpen="isOpen && !deleteOnly" :zIndex="readOnly ? 15 : 2" @close="emit('close')">
    <header v-if="!readOnly" class="preview-header">
      <button type="button" class="compact-modal-close" @click="emit('close')">閉じる</button>
    </header>
    <div class="preview-content">
      <div v-if="imageUrl" class="image-preview">
        <video v-if="isMP4(imageFilename)" controls :src="imageUrl" id="img-preview"></video>
        <ZoomableImage v-else-if="isOpen" :key="imageUrl" :src="imageUrl" />
      </div>
      <div class="btn-zone" v-if="!readOnly">
        <button type="button" @click="showDeleteConfirm = true">削除</button>
      </div>
    </div>
  </BaseModal>

  <ConfirmModal
    :isOpen="deleteOnly || showDeleteConfirm"
    title="削除の確認"
    message="本当にこのデータを削除しますか？"
    @confirm="onDelete"
    @cancel="deleteOnly ? emit('close') : (showDeleteConfirm = false)"
  />
</template>

<style scoped>
.preview-header {
  text-align: right;
  margin-bottom: 12px;
}

.preview-content {
  /* 外側のクリック領域とモーダル内の余白を各辺16pxずつ残す。 */
  max-width: calc(100vw - 64px);
  --preview-max-height: calc(100dvh - 64px);
  background: #fff;
  text-align: center;
}

/* 一覧では画像の上下に「閉じる」と「削除」の領域を確保する。 */
.preview-header + .preview-content {
  --preview-max-height: calc(100dvh - 12rem);
}

.btn-zone {
  margin-top: 20px;
  display: flex;
}

/* 動画は従来の表示サイズを維持する。 */
@media (orientation: landscape) {
  .preview-content:has(video) {
    max-width: 50vw;
  }

  video#img-preview {
    max-height: 70vh;
  }
}

@media (orientation: portrait) {
  video#img-preview {
    max-height: calc(100dvh - 160px);
  }
}

.preview-header + .preview-content video#img-preview {
  max-height: min(70vh, var(--preview-max-height));
}
</style>
