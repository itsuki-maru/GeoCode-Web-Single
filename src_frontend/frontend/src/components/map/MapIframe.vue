<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch, toRaw } from "vue";
import { refreshForMap } from "@/axiosClient";
import { modelViewerMessageType } from "../../../../template-scripts/src/media/model";
import { replyToMapRefresh } from "../../../../template-scripts/src/map/common/map-refresh";
import type { AnswerColoring } from "../../../../template-scripts/src/map/answer-coloring";
import type { AiMapView } from "../../../../template-scripts/src/ai/types";
import type { MapObjectUpdatePayload, MapObjectData, ShapeData } from "@/interface";

type MapObjectChange = {
  operation: "upsert" | "delete";
  objectType: "marker" | "shape";
  object?: MapObjectData | ShapeData;
  id?: string;
  previousLayerId?: string | null;
  mutationId: string;
};
type MapObjectSnapshot = {
  markers: Record<string, MapObjectData>;
  shapes: ShapeData[];
  scopeKey?: string;
  revision?: number;
};

const props = defineProps<{
  srcUrl: string;
  allowedOrigins: string;
  inputPolicies?: Record<string, boolean>;
}>();

const emit = defineEmits<{
  mapReloadRequested: [layerId?: string | null];
  mapDataRequested: [];
  mapObjectWriteRequested: [
    request: { url: string; method: string; body?: unknown; requestId: string },
    reply: (result: { status: number; data: unknown }) => void,
  ];
  mapObjectChanged: [change: MapObjectChange, acknowledge: (success: boolean) => void];
  loginRedirect: [];
  mapLoaded: [url: string];
  printMap: [];
  previewImage: [filename: string];
  previewSpz: [filename: string];
  previewGlb: [filename: string];
  userLocation: [position: Record<string, number | null>];
  userLocationError: [code: number];
}>();

const filteredObjectIds = ref<{ markerIds: string[] | null; shapeIds: string[] | null }>({
  markerIds: null,
  shapeIds: null,
});
let mapObjectRequestSequence = 0;
let appliedColoring: AnswerColoring | null = null;
let coloringSequence = 0;
let runtimeId: string | null = null;
let transportLoaded = false;
let runtimeProbeId: string | null = null;
let initializationSequence = 0;
let hasInitializedData = false;
let initializationPending = false;
let disposed = false;
const runtimeWaiters = new Set<(ready: boolean) => void>();
const receivedMutations = new Set<string>();
const usesParentData = () =>
  new URL(props.srcUrl, window.location.origin).searchParams.get("data_source") === "parent";
const cancelPending = () => {
  ++coloringSequence;
  runtimeId = null;
  runtimeProbeId = null;
  transportLoaded = false;
  initializationPending = false;
  ++initializationSequence;
  receivedMutations.clear();
  runtimeWaiters.forEach((resolve) => resolve(false));
  runtimeWaiters.clear();
  pendingMapObjectRequests.forEach(({ resolve, timer }) => {
    window.clearTimeout(timer);
    resolve(false);
  });
  pendingMapObjectRequests.clear();
  pendingMapViewRequests.forEach(({ resolve, timer }) => {
    window.clearTimeout(timer);
    resolve(null);
  });
  pendingMapViewRequests.clear();
};
const pendingMapObjectRequests = new Map<
  string,
  { resolve: (updated: boolean) => void; timer: number }
>();
const pendingMapViewRequests = new Map<
  string,
  { resolve: (view: AiMapView | null) => void; timer: number }
>();

const mapIframe = ref<HTMLIFrameElement | null>(null);

const postMessageToMap = (messageData: Record<string, unknown>): boolean => {
  const iframe = mapIframe.value;
  if (!iframe?.contentWindow) return false;
  const targetOrigin = new URL(props.srcUrl, window.location.origin).origin;
  try {
    iframe.contentWindow.postMessage(messageData, targetOrigin);
    return true;
  } catch (error) {
    if (
      !error ||
      typeof error !== "object" ||
      !("name" in error) ||
      error.name !== "DataCloneError"
    )
      return false;
    try {
      iframe.contentWindow.postMessage(plainMessageValue(messageData), targetOrigin);
      return true;
    } catch {
      return false;
    }
  }
};

// レイヤの状態は親が管理し、旧来の呼び出し元ではポリシーが省略される場合がある。
const syncInputPolicies = (): boolean => {
  if (!props.inputPolicies) return false;
  return postMessageToMap({ type: "layerInputPolicies", policies: { ...props.inputPolicies } });
};
watch(() => props.inputPolicies, syncInputPolicies, { deep: true });

watch(
  () => props.srcUrl,
  () => {
    cancelPending();
    hasInitializedData = false;
  },
);

const reloadMapFrame = (): boolean => {
  const iframe = mapIframe.value;
  if (!iframe) return false;
  cancelPending();
  iframe.src = props.srcUrl;
  return true;
};

const requestMapObjectMutation = (
  type:
    | "mapObjectUpdate"
    | "mapObjectDelete"
    | "tileOverlaysUpdate"
    | "mapObjectsInitialize"
    | "mapColoringApply"
    | "mapViewApply"
    | "mapObjectFilter",
  messageData: Record<string, unknown>,
  timeoutMs = 2000,
): Promise<boolean> => {
  const requestId = `map-object-${Date.now()}-${++mapObjectRequestSequence}`;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pendingMapObjectRequests.delete(requestId);
      resolve(false);
    }, timeoutMs);
    pendingMapObjectRequests.set(requestId, { resolve, timer });
    if (!postMessageToMap({ type, requestId, runtimeId, ...messageData })) {
      window.clearTimeout(timer);
      pendingMapObjectRequests.delete(requestId);
      resolve(false);
    }
  });
};

const updateMapObject = (payload: MapObjectUpdatePayload): Promise<boolean> => {
  const cloneablePayload = payload;
  return requestMapObjectMutation("mapObjectUpdate", { payload: cloneablePayload });
};

const upsertMapObject = (
  objectType: "marker" | "shape",
  object: MapObjectData | ShapeData,
): Promise<boolean> =>
  requestMapObjectMutation("mapObjectUpdate", {
    payload: { objectType, object },
  });

const deleteMapObject = (
  id: string,
  objectType: "marker" | "shape" = "marker",
): Promise<boolean> => {
  return requestMapObjectMutation("mapObjectDelete", { id, objectType });
};

// データ全体の stringify/parse を繰り返さずに、Vue のプロキシを解除する。
function plainMessageValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  const raw = toRaw(value);
  if (Array.isArray(raw)) return raw.map(plainMessageValue);
  return Object.fromEntries(
    Object.entries(raw).map(([key, entry]) => [key, plainMessageValue(entry)]),
  );
}

const probeRuntime = (): void => {
  runtimeProbeId = `map-runtime-${Date.now()}-${++mapObjectRequestSequence}`;
  postMessageToMap({ type: "mapRuntimeProbe", requestId: runtimeProbeId });
};

const waitForRuntime = (): Promise<boolean> => {
  if (runtimeId && !runtimeProbeId) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (ready: boolean) => {
      window.clearTimeout(timer);
      runtimeWaiters.delete(finish);
      resolve(ready);
    };
    const timer = window.setTimeout(() => finish(false), 30000);
    runtimeWaiters.add(finish);
    probeRuntime();
  });
};

const initializeMapObjects = async (snapshot: MapObjectSnapshot): Promise<boolean> => {
  if (!usesParentData()) return true;
  const sequence = ++initializationSequence;
  initializationPending = true;
  if (!(await waitForRuntime()) || disposed || sequence !== initializationSequence) {
    if (sequence === initializationSequence) initializationPending = false;
    return false;
  }
  const url = props.srcUrl;
  const success = await requestMapObjectMutation(
    "mapObjectsInitialize",
    {
      snapshot,
    },
    30000,
  );
  if (sequence === initializationSequence) initializationPending = false;
  if (!success || disposed || sequence !== initializationSequence || props.srcUrl !== url)
    return false;
  hasInitializedData = true;
  completeMapLoad();
  return true;
};

const focusObject = (
  objectType: "marker" | "shape",
  id: string,
  lat: number,
  lng: number,
): void => {
  postMessageToMap({ objectType, id, lat, lng, type: "focus" });
};

const filterMapObjects = (markerIds: string[] | null, shapeIds: string[] | null): void => {
  const cloneableMarkerIds = Array.isArray(markerIds) ? [...markerIds] : null;
  const cloneableShapeIds = Array.isArray(shapeIds) ? [...shapeIds] : null;
  filteredObjectIds.value = {
    markerIds: cloneableMarkerIds,
    shapeIds: cloneableShapeIds,
  };
  postMessageToMap({
    markerIds: cloneableMarkerIds,
    shapeIds: cloneableShapeIds,
    type: "mapObjectFilter",
  });
};

const filterMapObjectsAndWait = (
  markerIds: string[] | null,
  shapeIds: string[] | null,
): Promise<boolean> => {
  const state = {
    markerIds: markerIds ? [...markerIds] : null,
    shapeIds: shapeIds ? [...shapeIds] : null,
  };
  filteredObjectIds.value = state;
  return requestMapObjectMutation("mapObjectFilter", state, 10000);
};
const setMapView = (latitude: number, longitude: number, zoom?: number): Promise<boolean> =>
  requestMapObjectMutation("mapViewApply", { latitude, longitude, zoom }, 10000);
const getMapView = (): Promise<AiMapView | null> => {
  const requestId = `map-view-${++mapObjectRequestSequence}`;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pendingMapViewRequests.delete(requestId);
      resolve(null);
    }, 2000);
    pendingMapViewRequests.set(requestId, { resolve, timer });
    if (!postMessageToMap({ type: "mapViewRequest", requestId, runtimeId })) {
      window.clearTimeout(timer);
      pendingMapViewRequests.delete(requestId);
      resolve(null);
    }
  });
};

const handleIframeLoad = (event: Event): void => {
  if (
    !(event.target instanceof HTMLIFrameElement) ||
    event.target.getAttribute("src") !== props.srcUrl
  )
    return;
  transportLoaded = true;
  if (usesParentData()) {
    probeRuntime();
    return;
  }
  completeMapLoad();
};

const setColoring = async (coloring: AnswerColoring | null): Promise<boolean> => {
  const sequence = ++coloringSequence;
  const success = await requestMapObjectMutation(
    "mapColoringApply",
    { coloring: plainMessageValue(coloring) },
    10000,
  );
  if (sequence !== coloringSequence) return false;
  if (success) appliedColoring = coloring ? JSON.parse(JSON.stringify(coloring)) : null;
  return success;
};

// レイヤ・アカウント変更時は、通信結果にかかわらず旧範囲の色を復元対象から外す。
const discardColoring = (): Promise<boolean> => {
  appliedColoring = null;
  return setColoring(null);
};
const completeMapLoad = (): void => {
  if (appliedColoring) void setColoring(appliedColoring);
  emit("mapLoaded", props.srcUrl);
  syncInputPolicies();
  if (filteredObjectIds.value.markerIds !== null || filteredObjectIds.value.shapeIds !== null) {
    filterMapObjects(filteredObjectIds.value.markerIds, filteredObjectIds.value.shapeIds);
  }
  const mapUrl = new URL(props.srcUrl, window.location.origin);
  const markerId = mapUrl.searchParams.get("marker_id");
  const latitude = Number(mapUrl.searchParams.get("latitude"));
  const longitude = Number(mapUrl.searchParams.get("longitude"));
  if (
    mapUrl.searchParams.has("latitude") &&
    mapUrl.searchParams.has("longitude") &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude)
  ) {
    if (markerId && markerId !== "0") {
      focusObject("marker", markerId, latitude, longitude);
    } else {
      focusObject("shape", "", latitude, longitude);
    }
  }
};

const handleMessage = async (event: MessageEvent): Promise<void> => {
  const allowedOriginsList: string[] = props.allowedOrigins.split(",");
  if (!allowedOriginsList.includes(event.origin)) {
    console.warn("Cross origin:", event.origin);
    return;
  }
  const iframe = mapIframe.value;
  if (!iframe?.contentWindow || event.source !== iframe.contentWindow) return;
  if (!event.data || typeof event.data !== "object") return;
  if (event.data.type === "mapRuntimeReady") {
    if (usesParentData() && !transportLoaded) return;
    if (typeof event.data.runtimeId !== "string") return;
    if (!event.data.requestId) {
      probeRuntime();
      return;
    }
    if (!runtimeProbeId || event.data.requestId !== runtimeProbeId) return;
    runtimeProbeId = null;
    const previousRuntime = runtimeId;
    runtimeId = event.data.runtimeId;
    const shouldRestore =
      previousRuntime !== runtimeId && hasInitializedData && !initializationPending;
    runtimeWaiters.forEach((resolve) => resolve(true));
    runtimeWaiters.clear();
    if (shouldRestore) emit("mapDataRequested");
    return;
  }
  if (event.data.runtimeId && event.data.runtimeId !== runtimeId) return;
  if (event.data.type === "openSpzViewer" || event.data.type === "openGlbViewer") {
    const { type, filename } = event.data;
    if (
      event.origin !== new URL(props.srcUrl, window.location.origin).origin ||
      modelViewerMessageType(filename) !== type
    )
      return;
    if (type === "openSpzViewer") emit("previewSpz", filename);
    else emit("previewGlb", filename);
    return;
  }
  if (
    [
      "mapColoringApplyResult",
      "mapObjectFilterResult",
      "mapViewApplyResult",
      "mapViewResult",
    ].includes(event.data.type) &&
    event.data.runtimeId !== runtimeId
  )
    return;
  if (event.data.type === "mapViewResult") {
    const pending = pendingMapViewRequests.get(event.data.requestId);
    const view = event.data.view;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingMapViewRequests.delete(event.data.requestId);
    pending.resolve(
      view &&
        Number.isFinite(view.latitude) &&
        Number.isFinite(view.longitude) &&
        Number.isFinite(view.zoom)
        ? view
        : null,
    );
    return;
  }
  if (event.data.type === "mapSessionRefresh") {
    const port = event.ports[0];
    if (
      !port ||
      !usesParentData() ||
      !runtimeId ||
      runtimeProbeId ||
      event.data.runtimeId !== runtimeId ||
      event.origin !== new URL(props.srcUrl, window.location.origin).origin
    )
      return;
    const receivedRuntime = runtimeId;
    void replyToMapRefresh(
      port,
      refreshForMap,
      () =>
        !disposed && !runtimeProbeId && runtimeId === receivedRuntime && mapIframe.value === iframe,
    );
    return;
  }
  if (event.data.type === "mapObjectWriteRequested") {
    if (!runtimeId || event.data.runtimeId !== runtimeId) return;
    const request = event.data.request;
    if (
      !request ||
      typeof request.requestId !== "string" ||
      typeof request.url !== "string" ||
      typeof request.method !== "string"
    )
      return;
    const receivedRuntime = runtimeId;
    emit("mapObjectWriteRequested", request, (result) => {
      if (disposed || runtimeId !== receivedRuntime) return;
      postMessageToMap({
        type: "mapObjectWriteResult",
        runtimeId,
        requestId: request.requestId,
        status: result.status,
        data: result.data,
      });
    });
    return;
  }
  if (event.data.type === "mapObjectChanged") {
    if (!runtimeId || event.data.runtimeId !== runtimeId) return;
    const change = event.data.change as MapObjectChange;
    if (
      !change ||
      typeof change.mutationId !== "string" ||
      !["marker", "shape"].includes(change.objectType) ||
      !["upsert", "delete"].includes(change.operation)
    )
      return;
    const receivedRuntime = runtimeId;
    const acknowledge = (success: boolean) => {
      if (receivedRuntime !== runtimeId || disposed) return;
      if (success) {
        receivedMutations.add(change.mutationId);
        if (receivedMutations.size > 512)
          receivedMutations.delete(receivedMutations.values().next().value!);
      }
      postMessageToMap({
        type: "mapObjectChangedResult",
        mutationId: change.mutationId,
        runtimeId,
        success,
      });
    };
    if (receivedMutations.has(change.mutationId)) acknowledge(true);
    else emit("mapObjectChanged", change, acknowledge);
    return;
  }
  if (event.data.type === "printOpen") {
    emit("printMap");
  } else if (event.data.type === "callParentFunction") {
    emit("previewImage", event.data.message);
  } else if (event.data.type === "callParentReload") {
    emit("mapReloadRequested", event.data.layerId ?? null);
  } else if (event.data.type === "callParentLoginRedirect") {
    emit("loginRedirect");
  } else if (
    event.data.type === "mapColoringApplyResult" ||
    event.data.type === "mapViewApplyResult" ||
    event.data.type === "mapObjectFilterResult" ||
    event.data.type === "mapObjectsInitializeResult" ||
    event.data.type === "tileOverlaysUpdateResult" ||
    event.data.type === "mapObjectUpdateResult" ||
    event.data.type === "mapObjectDeleteResult"
  ) {
    const request = pendingMapObjectRequests.get(event.data.requestId);
    if (!request) return;
    window.clearTimeout(request.timer);
    pendingMapObjectRequests.delete(event.data.requestId);
    request.resolve(event.data.success === true);
  } else if (event.data.type === "userLocationUpdate" && event.data.position) {
    emit("userLocation", event.data.position);
  } else if (event.data.type === "userLocationError") {
    emit("userLocationError", Number(event.data.code));
  }
};

onMounted(() => {
  window.addEventListener("message", handleMessage);
});

onUnmounted(() => {
  disposed = true;
  window.removeEventListener("message", handleMessage);
  cancelPending();
});

const updateTileOverlays = (tiles: unknown[]): Promise<boolean> =>
  requestMapObjectMutation("tileOverlaysUpdate", { tiles: JSON.parse(JSON.stringify(tiles)) });

defineExpose({
  setMapView,
  getMapView,
  setColoring,
  discardColoring,
  initializeMapObjects,
  upsertMapObject,
  updateTileOverlays,
  deleteMapObject,
  focusObject,
  filterMapObjects,
  filterMapObjectsAndWait,
  reloadMapFrame,
  updateMapObject,
});
</script>

<template>
  <div class="iframe-area">
    <iframe
      v-if="srcUrl"
      ref="mapIframe"
      :key="srcUrl"
      :src="srcUrl"
      frameborder="0"
      id="map-iframe"
      allow="geolocation"
      @load="handleIframeLoad"
    ></iframe>
  </div>
</template>

<style scoped>
.iframe-area {
  width: 100%;
  height: 100%;
  overflow: hidden;
  line-height: 0;
}

iframe {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}
</style>
