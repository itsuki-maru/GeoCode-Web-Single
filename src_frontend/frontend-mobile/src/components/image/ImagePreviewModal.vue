<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { bindMobileImageZoom } from "../../../../template-scripts/src/media/mobile-image-zoom";
import BaseModal from "@/components/common/BaseModal.vue";
import { isMP4 } from "@/composables/useFileTypeCheck";
import { baseUrl } from "@/settingMobile";

const props = defineProps<{
  isOpen: boolean;
  imageSrc: string;
  imageId: string;
}>();

const emit = defineEmits<{
  close: [];
  deleteRequest: [id: string];
}>();

const imageUrl = computed(() =>
  props.imageSrc ? `${baseUrl}/static/images/${props.imageSrc}` : "",
);
const isVideo = computed(() => isMP4(props.imageSrc));
const image = ref<HTMLImageElement | null>(null);

watch(
  image,
  (element, _, onCleanup) => {
    if (element) onCleanup(bindMobileImageZoom(element));
  },
  { flush: "post" },
);
</script>

<template>
  <BaseModal
    class="media-preview"
    :class="{ 'still-preview': imageUrl && !isVideo }"
    :isOpen="isOpen"
    :zIndex="13"
    @close="emit('close')"
  >
    <header class="mobile-modal-header">
      <button class="compact-modal-close" type="button" @click="emit('close')">閉じる</button>
    </header>
    <div class="content-image-view">
      <video v-if="imageUrl && isVideo" controls :src="imageUrl" width="90%" height="90%"></video>
      <div v-else-if="isOpen && imageUrl" :key="imageUrl" class="image-stage">
        <div class="zoom-viewport">
          <img ref="image" :src="imageUrl" alt="プレビュー" draggable="false" />
        </div>
      </div>
      <div class="btn-zone">
        <button @click.prevent="emit('deleteRequest', imageId)" class="btn-delete">削除</button>
      </div>
    </div>
  </BaseModal>
</template>

<style scoped>
.media-preview :deep(.base-modal-content) {
  display: flex;
  flex-direction: column;
}

.media-preview.still-preview {
  width: 100dvw;
  height: 100dvh;
}

.media-preview.still-preview :deep(.base-modal-content) {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  max-height: 100%;
  padding: 16px;
}

.mobile-modal-header {
  flex-shrink: 0;
  text-align: right;
  margin-bottom: 12px;
}

.content-image-view {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 85%;
  overflow: auto;
  padding: 1em;
  background: #fff;
  border-radius: 10px;
  margin: auto;
}

.content-image-view video {
  min-height: 0;
  object-fit: contain;
}

.still-preview .content-image-view {
  flex: 1;
  min-height: 0;
  width: 100%;
  padding: 0;
  margin: 0;
  border-radius: 0;
  overflow: hidden;
}

/* 操作ボタンを除いた領域を固定し、拡大した画像がボタンに重ならないようにする。 */
.image-stage {
  flex: 1;
  min-height: 0;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.zoom-viewport {
  flex: none;
  max-width: 100%;
  max-height: 100%;
  overflow: hidden;
  touch-action: none;
}

.zoom-viewport img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.btn-zone {
  align-self: flex-end;
  margin-top: 20px;
}

.btn-delete {
  background-color: #961414a6;
}
</style>
