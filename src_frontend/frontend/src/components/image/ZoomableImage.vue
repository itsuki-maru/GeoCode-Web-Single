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
  panzoom = Panzoom(image.value, {
    contain: "outside",
    minScale: 1,
    maxScale: 5,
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

img {
  display: block;
  box-sizing: border-box;
  width: 100%;
  cursor: grab;
}

img:active {
  cursor: grabbing;
}
</style>
