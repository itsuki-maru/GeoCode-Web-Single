<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { mapAnatherLayerUrl } from "@/router/urls";
import { refreshForMap } from "@/axiosClient";
import { modelViewerMessageType } from "../../../../template-scripts/src/media/model";
import { resolveSameOriginContentUrl } from "../../../../template-scripts/src/map/common/content-actions";
import { replyToMapRefresh } from "../../../../template-scripts/src/map/common/map-refresh";
import type { MapObjectData, ShapeData } from "@/interface";
import {
  isShareMapSnapshot,
  type ShareMapSnapshot,
} from "../../../../template-scripts/src/map/common/share-snapshot";

const props = defineProps<{
  isOpen: boolean;
  closeBlocked?: boolean;
  loadLayer?: (
    layerId: string,
    accountId: string,
    signal: AbortSignal,
  ) => Promise<{ markers: Record<string, MapObjectData>; shapes: ShapeData[]; fetchedAt?: number }>;
}>();

const emit = defineEmits<{
  close: [];
  previewImage: [path: string];
  previewSpz: [filename: string];
  previewGlb: [filename: string];
  share: [snapshot: ShareMapSnapshot];
}>();

const mapIframe = ref<HTMLIFrameElement | null>(null);
const childModalOpen = ref(false);
const closeRequestId = ref<number | null>(null);
const closeResponseTimeoutMs = 750;
let closeBridgeReady = false;
let sessionId = 0;
let requestSequence = 0;
let closeTimer: number | undefined;
const layerReads = new Set<AbortController>();

const cancelLayerReads = () => {
  for (const controller of layerReads) controller.abort();
};

async function replyWithLayer(layerId: string, accountId: string, port: MessagePort) {
  const controller = new AbortController();
  layerReads.add(controller);
  port.onmessage = ({ data }) => {
    if (data === "cancel") controller.abort();
  };
  try {
    const data = await props.loadLayer!(layerId, accountId, controller.signal);
    if (!controller.signal.aborted) port.postMessage(data);
  } catch {
    if (!controller.signal.aborted) port.postMessage(null);
  } finally {
    port.close();
    layerReads.delete(controller);
  }
}

const sendToMap = (message: Record<string, unknown>): void => {
  const iframe = mapIframe.value;
  if (!props.isOpen || !iframe?.contentWindow) return;
  const origin = new URL(iframe.src, window.location.href).origin;
  iframe.contentWindow.postMessage(message, origin);
};

const clearCloseRequest = (): void => {
  window.clearTimeout(closeTimer);
  closeTimer = undefined;
  closeRequestId.value = null;
};

const resetCloseBridge = (): void => {
  clearCloseRequest();
  sessionId += 1;
  closeBridgeReady = false;
  childModalOpen.value = false;
};

const connectCloseBridge = (): void => {
  sendToMap({ type: "readOnlyFullscreenCloseConnect", sessionId });
};

const requestClose = (): void => {
  if (!props.isOpen || props.closeBlocked || childModalOpen.value || closeRequestId.value !== null)
    return;
  const requestId = ++requestSequence;
  closeRequestId.value = requestId;
  if (!closeBridgeReady) connectCloseBridge();
  sendToMap({ type: "readOnlyFullscreenCloseRequest", sessionId, requestId });
  closeTimer = window.setTimeout(() => {
    clearCloseRequest();
    // 読み込み失敗や認証画面への遷移時にも全画面から退出できるようにする。
    if (!closeBridgeReady && props.isOpen && !props.closeBlocked) emit("close");
  }, closeResponseTimeoutMs);
};

const onFrameLoad = (event: Event): void => {
  if (!props.isOpen || event.currentTarget !== mapIframe.value) return;
  const requestedWhileLoading = !closeBridgeReady && closeRequestId.value !== null;
  resetCloseBridge();
  if (requestedWhileLoading) requestClose();
  else connectCloseBridge();
};

const openPrint = (): void => {
  if (!props.closeBlocked) sendToMap({ type: "readOnlyPrintOpen" });
};
defineExpose({ openPrint, requestClose });

const handleMessage = (event: MessageEvent): void => {
  const iframe = mapIframe.value;
  if (!props.isOpen || !iframe?.contentWindow || event.source !== iframe.contentWindow) return;
  if (event.origin !== new URL(iframe.src, window.location.href).origin) return;
  const data = event.data;
  if (data?.type === "mapSessionRefresh" && event.ports[0] && props.loadLayer) {
    const session = sessionId;
    void replyToMapRefresh(
      event.ports[0],
      refreshForMap,
      () => props.isOpen && mapIframe.value === iframe && sessionId === session,
    );
    return;
  }
  if (data?.type === "readOnlyLoadLayer" && props.loadLayer) {
    const port = event.ports[0];
    if (port && typeof data.layerId === "string" && typeof data.accountId === "string")
      void replyWithLayer(data.layerId, data.accountId, port);
    return;
  }
  if (data?.type === "openSpzViewer" || data?.type === "openGlbViewer") {
    if (props.closeBlocked || childModalOpen.value) return;
    if (modelViewerMessageType(data.filename) !== data.type) return;
    if (data.type === "openSpzViewer") emit("previewSpz", data.filename);
    else emit("previewGlb", data.filename);
    return;
  }
  if (data?.type === "callParentFunction") {
    if (props.closeBlocked || childModalOpen.value) return;
    const url = resolveSameOriginContentUrl(data.message, event.origin);
    if (!url || !/^\/static\/images\/[^/]+$/.test(url.pathname)) return;
    // inert だけでは iframe 内にフォーカスが残り、地図側の印刷キーが反応する。
    iframe.blur();
    emit("previewImage", `${url.pathname}${url.search}${url.hash}`);
    return;
  }
  if (
    !props.closeBlocked &&
    data?.type === "shareMapSnapshot" &&
    isShareMapSnapshot(data.snapshot)
  ) {
    emit("share", data.snapshot);
    return;
  }
  if (data?.sessionId !== sessionId || typeof data.modalOpen !== "boolean") return;
  if (data.type === "readOnlyFullscreenCloseState") {
    closeBridgeReady = true;
    childModalOpen.value = data.modalOpen;
    if (data.modalOpen) clearCloseRequest();
  } else if (data.type === "readOnlyFullscreenCloseResult") {
    if (closeRequestId.value === null || data.requestId !== closeRequestId.value) return;
    clearCloseRequest();
    closeBridgeReady = true;
    childModalOpen.value = data.modalOpen;
    if (!data.modalOpen && !props.closeBlocked) emit("close");
  }
};

watch(
  () => props.isOpen,
  () => {
    cancelLayerReads();
    resetCloseBridge();
  },
  { immediate: true, flush: "sync" },
);
watch(
  () => props.closeBlocked,
  (blocked) => {
    if (blocked) clearCloseRequest();
  },
);
onMounted(() => window.addEventListener("message", handleMessage));
onUnmounted(() => {
  cancelLayerReads();
  clearCloseRequest();
  window.removeEventListener("message", handleMessage);
});
</script>

<template>
  <div class="overlay-fullscreen-map" v-if="isOpen" :inert="closeBlocked || undefined">
    <iframe
      ref="mapIframe"
      class="content-fullscreen-map"
      :src="loadLayer ? mapAnatherLayerUrl + '?parent_layers=1' : mapAnatherLayerUrl"
      title="全画面地図"
      frameborder="0"
      @load="onFrameLoad"
    ></iframe>
    <button
      v-show="!childModalOpen && !closeBlocked"
      type="button"
      class="fullscreen-close-btn"
      :disabled="closeRequestId !== null"
      @click="requestClose"
    >
      閉じる
    </button>
  </div>
</template>

<style scoped>
.overlay-fullscreen-map {
  z-index: 10;
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background-color: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
}

.content-fullscreen-map {
  z-index: 11;
  width: 100%;
  height: 95vh;
  padding: 1em;
  background: #444444;
  border-radius: 10px;
}

.fullscreen-close-btn {
  z-index: 12;
  position: fixed;
  bottom: 5%;
  left: 2%;
}
</style>
