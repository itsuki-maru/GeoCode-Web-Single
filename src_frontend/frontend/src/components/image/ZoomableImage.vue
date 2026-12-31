<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import Panzoom, { type PanzoomObject } from "@panzoom/panzoom";

defineProps<{ src: string }>();

const image = ref<HTMLImageElement | null>(null);
let panzoom: PanzoomObject | undefined;

// 枠外でドラッグを終えたときに、背景のクリックでモーダルが閉じるのを防ぐ。
const capturePointer = (event: PointerEvent) => {
  image.value?.setPointerCapture(event.pointerId);
};

const constrainPan = () => {
  if (!panzoom) return;
  const { x, y } = panzoom.getPan();
  panzoom.pan(x, y);
};

const enablePanzoom = () => {
  if (!image.value || panzoom) return;
  const { naturalWidth, naturalHeight } = image.value;
  if (naturalHeight > 0) {
    image.value.style.setProperty("--image-ratio", String(naturalWidth / naturalHeight));
  }
  panzoom = Panzoom(image.value, {
    contain: "outside",
    minScale: 1,
    maxScale: 10,
    cursor: "",
  });
  window.addEventListener("resize", constrainPan);
};

onBeforeUnmount(() => {
  window.removeEventListener("resize", constrainPan);
  panzoom?.destroy();
  panzoom = undefined;
});
</script>

<template>
  <div class="zoom-viewport" @wheel="panzoom?.zoomWithWheel($event)">
    <img
      ref="image"
      id="img-preview"
      :src="src"
      alt="プレビュー"
      draggable="false"
      @load="enablePanzoom"
      @pointerdown="capturePointer"
    />
  </div>
</template>

<style scoped>
/* contain: outside の基準になる表示枠を、初期表示の画像と同じ寸法にする。 */
.zoom-viewport {
  display: inline-block;
  max-width: 100%;
  vertical-align: top;
  overflow: hidden;
}

img#img-preview {
  display: block;
  box-sizing: border-box;
  /* 上下左右の枠線各1pxを除いた画像部分で縦横比を保つ。 */
  width: calc((var(--preview-max-height) - 2px) * var(--image-ratio) + 2px);
  max-width: 100%;
  max-height: var(--preview-max-height);
  height: auto;
  cursor: grab;
}

img#img-preview:active {
  cursor: grabbing;
}
</style>
