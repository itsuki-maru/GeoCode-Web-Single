<script setup lang="ts">
import { nextTick, ref, shallowRef, computed, watch, onMounted, onUnmounted } from "vue";
import { AxiosError } from "axios";
import { useRouter } from "vue-router";
import type {
  MapObjectData,
  LayersData,
  ImageData,
  QueryForm,
  UploadProgressState,
  ShapeData,
  MapObjectUpdatePayload,
} from "@/interface";
import { useMapAnalysisSearch } from "@/composables/useMapAnalysisSearch";
import { useAiAssistant } from "@/composables/useAiAssistant";
import { useMapObjectStore } from "@/stores/mapobjects";
import type { RecordOwnership } from "@/stores/map-record-cache";
import { useShapeStore } from "@/stores/shapes";
import { useAuthStore } from "@/stores/auth";
import { isTokenRotationError } from "../../../template-scripts/src/auth/authErrors";
import { mapPersistence, verifiedMapSession } from "@/stores/map-persistence";
import {
  MapScopeSnapshot,
  consumeBrowserReload,
} from "../../../template-scripts/src/map/common/map-scope-snapshot";
import { useMapObjectWriter } from "@/composables/useMapObjectWriter";
import { useLayersStore } from "@/stores/layers";
import { useImageStore } from "@/stores/images";
import { authCheckUrl, getMasterLayerIdUrl, exportJsonUrl, disableTokenUrl } from "@/router/urls";
import { baseUrl, assetsUrl } from "@/setting";
import apiClient from "@/axiosClient";
import { useApplicationInitStore } from "@/stores/appInits";
import { isPDF, modelFormat, savedModelFormat } from "@/composables/useFileTypeCheck";
import type { ModelFormat } from "../../../template-scripts/src/media/model";
import ModelPreviewModal from "../../../template-scripts/src/media/ModelPreviewModal.vue";
import { getShapeCenter } from "@/composables/useShapeCenter";
import { useMapObjectTableVisibility } from "@/composables/useMapObjectTableVisibility";
import {
  getLastActiveLayerId,
  resolveInitialLayerId,
  saveLastActiveLayerId,
} from "@/composables/useLastActiveLayer";

// コンポーネント
import UserPrivacySetting from "@/components/UserPrivacySetting.vue";
import ProgressSpinner from "@/components/common/ProgressSpinner.vue";
import UploadProgressModal from "@/components/common/UploadProgressModal.vue";
import MessageModal from "@/components/common/MessageModal.vue";
import ConfirmModal from "@/components/common/ConfirmModal.vue";
import MapToolbar from "@/components/map/MapToolbar.vue";
import MapIframe from "@/components/map/MapIframe.vue";
import LiveLocationSharing from "@/components/location/LiveLocationSharing.vue";
import FullScreenMapModal from "@/components/map/FullScreenMapModal.vue";
import PrintMapModal from "@/components/map/PrintMapModal.vue";
import MapObjectTable from "@/components/map-object/MapObjectTable.vue";
import MapObjectEditModal from "@/components/map-object/MapObjectEditModal.vue";
import LayerCreateModal from "@/components/layer/LayerCreateModal.vue";
import LayerListModal from "@/components/layer/LayerListModal.vue";
import LayerRenameModal from "@/components/layer/LayerRenameModal.vue";
import ImageUploadModal from "@/components/image/ImageUploadModal.vue";
import ImageListModal from "@/components/image/ImageListModal.vue";
import ImagePreviewModal from "@/components/image/ImagePreviewModal.vue";
import QRCodeGeneratorModal from "@/components/qrcode/QRCodeGeneratorModal.vue";
import {
  canUpdateSharedUrl,
  type SharedUrlSummary,
} from "../../../template-scripts/src/map/common/share-url";
import OnetimeListModal from "@/components/share/OnetimeListModal.vue";
import OnetimeSettingModal from "@/components/share/OnetimeSettingModal.vue";
import OnetimeUrlModal from "@/components/share/OnetimeUrlModal.vue";
import JsonImportModal from "@/components/json/JsonImportModal.vue";
import { fetchJsonExport } from "@/utils/json-transfer";
import type { ShareMapSnapshot } from "../../../template-scripts/src/map/common/share-snapshot";

// --- アプリケーションの初期化 ---
const appInitStore = useApplicationInitStore();
const allowedOriginsRef = ref(appInitStore.appInitData.allowOrigins);
const router = useRouter();

// --- 通信プロトコルの判定 ---
const isHttpsProtocol = ref(false);
const currentUrl = window.location.href;
const url = new URL(currentUrl);
if (url.protocol === "https:" || url.hostname === "localhost") {
  isHttpsProtocol.value = true;
}

// --- ストア ---
const authStore = useAuthStore();
let disposed = false;
const startupEpoch = authStore.identityEpoch;
const startupCurrent = () =>
  !disposed && authStore.isAuthenticated && authStore.identityEpoch === startupEpoch;
const imageStore = useImageStore();
imageStore.initList();
const imageList = computed((): Map<string, ImageData> => imageStore.imageList);

const layersStore = useLayersStore();
const layersInitialization = layersStore.initList({ isCurrent: startupCurrent });
const layerList = computed((): Map<string, LayersData> => layersStore.layersList);
const layerInputPolicies = computed(() =>
  Object.fromEntries([...layerList.value].map(([id, value]) => [id, !!value.restrict_free_text])),
);

const mapobjStore = useMapObjectStore();
const shapeStore = useShapeStore();
mapobjStore.clearMapObject();
shapeStore.clearShapeList();

const { isMapObjectTableOpen, toggleMapObjectTable } = useMapObjectTableVisibility();

// --- 選択中レイヤの管理 ---
const activeLayer = ref("");
const masterLayerId = ref("");
const jsonImportAccountId = computed(
  () => layersStore.layersList.get(masterLayerId.value)?.user_id ?? "",
);
const srcUrl = ref("");
const pendingLayerMapUrl = ref<string | null>(null);
const isMapFrameLoading = ref(false);
const showProgressModal = ref(true);
const uploadProgressState = ref<UploadProgressState>({
  isOpen: false,
  phase: "preparing",
  percent: null,
  fileName: "",
  message: "",
});
const isReload = ref(true);

const isMasterLayer = computed((): boolean => activeLayer.value === masterLayerId.value);

let mapReloadSequence = 0;
let analysisScopeRevision = 0;
let mapReloadController: AbortController | null = null;
let mapDataRevision = 0;
let initializedAccountId = "";
let displayedLayerId = "";
let displayedMapUrl = "";
const displayedFetchedAt = ref<number | null>(null);
const fetchTimeFormat = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
let displayedQuery: QueryForm = { query1: "", query2: "" };
let mapInstanceRevision = 0;
let mapSearchSequence = 0;
const receivedMutations = new Set<string>();
const diskSnapshot = new MapScopeSnapshot(
  mapPersistence,
  verifiedMapSession,
  mapobjStore,
  shapeStore,
);
let firstScopeLoad = true;
let retrySnapshotSequence = 0;
watch(
  () => authStore.accountId,
  (accountId, previousAccountId) => {
    if (!previousAccountId || accountId === previousAccountId) return;
    modelPreviewName.value = "";
    isOpenFullScreenMapModal.value = false;
    initializedAccountId = "";
    displayedLayerId = "";
    displayedMapUrl = "";
    displayedFetchedAt.value = null;
    mapObjectQueryFormData.value = { query1: "", query2: "" };
    displayedQuery = { query1: "", query2: "" };
    receivedMutations.clear();
    srcUrl.value = "";
    isMapFrameLoading.value = false;
    if (!accountId) showProgressModal.value = false;
  },
  { flush: "sync" },
);

const parentMapUrl = (value: string): string => {
  const target = new URL(value, window.location.origin);
  target.searchParams.set("data_source", "parent");
  return target.toString();
};

onUnmounted(() => {
  disposed = true;
  ++mapReloadSequence;
  mapReloadController?.abort();
  mapobjStore.clearMapObject();
  shapeStore.clearShapeList();
});

const getMasterLayerId = async (): Promise<void> => {
  try {
    const [response, layersLoaded] = await Promise.all([
      apiClient.get(getMasterLayerIdUrl),
      layersInitialization,
    ]);
    if (!startupCurrent()) return;
    if (!layersLoaded || !response.data.id) throw new Error("Failed to load initial layers");
    masterLayerId.value = response.data.id;
    activeLayer.value = resolveInitialLayerId(
      getLastActiveLayerId(),
      masterLayerId.value,
      new Set(layersStore.layersList.keys()),
    );
  } catch (error) {
    if (!startupCurrent()) return;
    console.error(error);
    if (
      apiClient.isAxiosError(error) &&
      error.response?.status === 401 &&
      !isTokenRotationError(error)
    ) {
      await loginRedirect();
    } else {
      showMessage("地図の初期情報を取得できませんでした。再読み込みしてください。");
    }
  } finally {
    if (!disposed && !activeLayer.value) showProgressModal.value = false;
  }
};

let suppressNextActiveLayerReload = false;
watch(activeLayer, async (): Promise<void> => {
  if (!activeLayer.value) return;
  if (suppressNextActiveLayerReload) {
    suppressNextActiveLayerReload = false;
    return;
  }
  const selectedLayerId = activeLayer.value;
  const isMaster = selectedLayerId === masterLayerId.value;
  const mapUrl =
    pendingLayerMapUrl.value ?? `${baseUrl}/map?layer=${selectedLayerId}&is_master=${isMaster}`;
  pendingLayerMapUrl.value = null;
  let synchronized = false;
  let requestSequence = 0;
  try {
    const request = reloadMap(mapUrl, true);
    requestSequence = mapReloadSequence;
    synchronized = await request;
    if (
      !synchronized &&
      retrySnapshotSequence === requestSequence &&
      mapReloadSequence === requestSequence &&
      !disposed
    ) {
      // 保存分を地図に適用できなかったときだけ、同じレイヤをサーバーから一度取り直す。
      const retry = reloadMap(mapUrl, true, true, true);
      requestSequence = mapReloadSequence;
      synchronized = await retry;
    }
  } catch (error) {
    console.error(error);
  }

  if (
    disposed ||
    !authStore.isAuthenticated ||
    requestSequence !== mapReloadSequence ||
    activeLayer.value !== selectedLayerId
  )
    return;
  if (synchronized) {
    saveLastActiveLayerId(selectedLayerId);
  } else if (displayedLayerId && layersStore.layersList.has(displayedLayerId)) {
    suppressNextActiveLayerReload = true;
    activeLayer.value = displayedLayerId;
    if (srcUrl.value !== displayedMapUrl) await reloadMap(displayedMapUrl);
    showMessage(
      "地図データを更新できませんでした。現在の表示を保持しています。再読み込みしてください。",
    );
  } else if (selectedLayerId !== masterLayerId.value) {
    activeLayer.value = masterLayerId.value;
  } else {
    showMessage("地図データを取得できませんでした。再読み込みしてください。");
  }
});

// 一覧と地図は同じ取得済み原本を使い、古い範囲の応答は現在の画面へ反映しない。
const reloadMap = async (
  mapUrl: string,
  absolute: boolean = false,
  forceIframeReload: boolean = false,
  forceDataReload: boolean = false,
  refreshLayers: boolean = false,
): Promise<boolean> => {
  const selectedLayerId = activeLayer.value;
  if (!selectedLayerId || disposed) return false;
  cancelAiRequest();
  const isMaster = selectedLayerId === masterLayerId.value;
  const sequence = ++mapReloadSequence;
  const initialScope = absolute && firstScopeLoad;
  if (absolute) firstScopeLoad = false;
  if (initialScope && consumeBrowserReload()) forceDataReload = true;
  let identityEpoch = authStore.identityEpoch;
  mapReloadController?.abort();
  const controller = new AbortController();
  mapReloadController = controller;
  const isCurrent = () =>
    !disposed &&
    !controller.signal.aborted &&
    authStore.isAuthenticated &&
    identityEpoch === authStore.identityEpoch &&
    sequence === mapReloadSequence &&
    activeLayer.value === selectedLayerId;
  const previousDisplay = {
    accountId: authStore.accountId,
    search: displayedQuery.query1 || displayedQuery.query2 ? mapobjStore.search : null,
    analysis: getAnalysisState(),
    recalledAnalysis: getRecalledAnalysisState(),
    markerGeneration: mapobjStore.recordCache.generation,
    shapeGeneration: shapeStore.recordCache.generation,
    attributeSearch: mapobjStore.attributeSearch,
    attributeMarkerIds: mapobjStore.attributeMarkerIds,
    attributeShapeIds: mapobjStore.attributeShapeIds,
    query: { ...displayedQuery },
    markerLayer: displayedLayerId || mapobjStore.activeLayerId,
    markerMaster: displayedLayerId
      ? displayedLayerId === masterLayerId.value
      : mapobjStore.activeIsMaster,
    shapeLayer: displayedLayerId || shapeStore.activeLayerId,
    shapeMaster: displayedLayerId
      ? displayedLayerId === masterLayerId.value
      : shapeStore.activeIsMaster,
  };
  const releaseMarkers = mapobjStore.recordCache.retainScope(
    previousDisplay.markerLayer,
    previousDisplay.markerMaster,
  );
  const releaseShapes = shapeStore.recordCache.retainScope(
    previousDisplay.shapeLayer,
    previousDisplay.shapeMaster,
  );
  const restoreDisplay = async () => {
    if (
      !isCurrent() ||
      previousDisplay.accountId !== authStore.accountId ||
      previousDisplay.markerGeneration !== mapobjStore.recordCache.generation ||
      previousDisplay.shapeGeneration !== shapeStore.recordCache.generation
    )
      return;
    mapobjStore.attributeSearch = previousDisplay.attributeSearch;
    mapobjStore.attributeMarkerIds = previousDisplay.attributeMarkerIds;
    mapobjStore.attributeShapeIds = previousDisplay.attributeShapeIds;
    ++mapobjStore.attributeRevision;
    shapeStore.activateScope(previousDisplay.shapeLayer, previousDisplay.shapeMaster);
    mapobjStore.activateScope(
      previousDisplay.markerLayer,
      previousDisplay.markerMaster,
      previousDisplay.search,
    );
    mapObjectQueryFormData.value = previousDisplay.query;
    filterMapObjects();
    await restoreAnalysisState(previousDisplay.analysis);
    if (!isCurrent()) return;
    await restoreRecalledAnalysisState(previousDisplay.recalledAnalysis, controller.signal);
    if (!isCurrent()) return;
    refreshAttributeSearch();
  };
  if (absolute) showProgressModal.value = true;
  try {
    const auth = await apiClient.get(authCheckUrl, { signal: controller.signal });
    if (!isCurrent()) return false;
    const accountId: unknown = auth.data?.id;
    if (authStore.accountId !== previousDisplay.accountId && authStore.accountId !== accountId)
      return false;
    if (typeof accountId !== "string" || !accountId) {
      authStore.logout();
      showProgressModal.value = false;
      showMessage("ログイン中のアカウントを確認できませんでした。再度ログインしてください。");
      return false;
    }
    authStore.setAccount(accountId);
    identityEpoch = authStore.identityEpoch;
    const metadataMatches =
      layersStore.layersList.get(masterLayerId.value)?.is_master &&
      [...layersStore.layersList.values()].every((layer) => layer.user_id === accountId);
    const refreshOwnedLayers = async () => {
      const loaded = await layersStore.initList({
        accountId,
        isCurrent,
        signal: controller.signal,
      });
      if (!loaded || !isCurrent()) return false;
      const master = [...layersStore.layersList.values()].find((layer) => layer.is_master);
      if (!master) return false;
      masterLayerId.value = master.id;
      if (
        !layersStore.layersList.has(selectedLayerId) ||
        isMaster !== (selectedLayerId === master.id)
      ) {
        mapobjStore.invalidateCache();
        shapeStore.invalidateCache();
        activeLayer.value = master.id;
        return false;
      }
      return true;
    };
    const selectionMissing = !layersStore.layersList.has(selectedLayerId);
    const metadataRefreshed = !metadataMatches || refreshLayers || selectionMissing;
    if (metadataRefreshed) {
      // 別タブでログイン先が変わった場合は、旧アカウントのレイヤ一覧を破棄する。
      if (!metadataMatches) layersStore.clearLayers();
      if (!(await refreshOwnedLayers())) return false;
    }
    if (!layersStore.layersList.has(selectedLayerId)) return false;
    // メモリに全件がないときは、master の保存範囲を現在の所有レイヤと照合する。
    if (
      absolute &&
      isMaster &&
      !initialScope &&
      !metadataRefreshed &&
      !forceDataReload &&
      !diskSnapshot.hasFreshScope(accountId, selectedLayerId, true) &&
      !(await refreshOwnedLayers())
    )
      return false;
    const ownedLayers = [...layersStore.layersList.keys()];
    const key = { accountId, layer: selectedLayerId, master: isMaster, ownedLayers };
    const ownership: RecordOwnership = { accountId, layerIds: new Set(ownedLayers) };
    const prepared = absolute ? await diskSnapshot.prepare(key, !forceDataReload, isCurrent) : null;
    if (!isCurrent()) return false;
    const serverRead =
      absolute &&
      (forceDataReload ||
        !!prepared?.forceFetch ||
        !diskSnapshot.hasFreshScope(accountId, selectedLayerId, isMaster));
    if (absolute) {
      if (isMaster && serverRead) {
        const refreshMasterScope = async () => {
          if (!(await refreshOwnedLayers()) || !isCurrent()) return null;
          key.ownedLayers = [...layersStore.layersList.keys()];
          ownership.layerIds = new Set(key.ownedLayers);
          return ownership.layerIds;
        };
        let recheck: Promise<ReadonlySet<string> | null> | undefined;
        // メタデータと地物のリクエストの間にも追加できる。サーバー応答本体は再利用する。
        ownership.refreshLayerIds = () => (recheck ??= refreshMasterScope());
      }
      forceDataReload ||= !!prepared?.forceFetch;
      if (forceDataReload) {
        mapobjStore.invalidateCache();
        shapeStore.invalidateCache();
      }
      if (serverRead)
        diskSnapshot.coordinateRead(
          selectedLayerId,
          isMaster,
          ownership,
          forceDataReload,
          controller.signal,
        );
      const [markersLoaded, shapesLoaded] = await Promise.all([
        mapobjStore.queryMapObject(
          selectedLayerId,
          isMaster,
          controller.signal,
          forceDataReload,
          ownership,
        ),
        shapeStore.queryShapes(
          selectedLayerId,
          isMaster,
          controller.signal,
          forceDataReload,
          ownership,
        ),
      ]);
      if (!isCurrent()) return false;
      if (!markersLoaded || !shapesLoaded) {
        if (forceDataReload) {
          mapobjStore.invalidateCache();
          shapeStore.invalidateCache();
        }
        await restoreDisplay();
        isMapFrameLoading.value = false;
        return false;
      }
      resetAnalysis();
      isReload.value = true;
      mapObjectQueryFormData.value = { query1: "", query2: "" };
      mapobjStore.refreshSearchResults();
      mapIframeRef.value?.filterMapObjects(null, null);
    }
    const destination = parentMapUrl(mapUrl);
    const shouldForceIframeReload = forceIframeReload && srcUrl.value === destination;
    if (srcUrl.value !== destination || shouldForceIframeReload) {
      isMapFrameLoading.value = true;
      ++mapInstanceRevision;
    }
    srcUrl.value = destination;
    await nextTick();
    if (!isCurrent()) return false;
    if (shouldForceIframeReload && !mapIframeRef.value?.reloadMapFrame()) {
      await restoreDisplay();
      isMapFrameLoading.value = false;
      return false;
    }
    // 再生成や同期失敗からの復旧も、取得済み原本を送り直して行う。
    let synchronized = false;
    do {
      const revision = mapDataRevision;
      synchronized =
        (await mapIframeRef.value?.initializeMapObjects({
          markers: Object.fromEntries(
            mapobjStore
              .getScopeRecords(selectedLayerId, isMaster)
              .map((record) => [record.id, record]),
          ),
          shapes: shapeStore.getScopeRecords(selectedLayerId, isMaster),
          scopeKey: isMaster ? "all" : selectedLayerId,
          revision,
        })) ?? false;
      if (!isCurrent()) return false;
      if (!synchronized || revision === mapDataRevision) break;
    } while (isCurrent());
    if (!synchronized) {
      if (prepared?.restored) {
        mapobjStore.invalidateCache();
        shapeStore.invalidateCache();
        await diskSnapshot.invalidate(accountId);
        if (!isCurrent()) return false;
        retrySnapshotSequence = sequence;
      }
      await restoreDisplay();
      isMapFrameLoading.value = false;
    } else {
      initializedAccountId = String(accountId);
      displayedLayerId = selectedLayerId;
      displayedMapUrl = destination;
      if (absolute) {
        const fetchedAt = diskSnapshot.fetchedAt(selectedLayerId, isMaster);
        displayedFetchedAt.value = fetchedAt;
        if (serverRead && fetchedAt !== null && prepared?.ticket) {
          void diskSnapshot.save(prepared.ticket, key, fetchedAt, serverRead);
        }
        displayedQuery = { query1: "", query2: "" };
        ++analysisScopeRevision;
        clearAi();
      } else if (previousDisplay.accountId === authStore.accountId) {
        await restoreRecalledAnalysisState(previousDisplay.recalledAnalysis, controller.signal);
      }
    }
    return synchronized;
  } catch (error) {
    if (!isCurrent()) return false;
    isMapFrameLoading.value = false;
    if (
      apiClient.isAxiosError(error) &&
      error.response?.status === 401 &&
      !isTokenRotationError(error)
    ) {
      authStore.logout();
    } else {
      await restoreDisplay();
    }
    throw error;
  } finally {
    releaseMarkers();
    releaseShapes();
    if (isCurrent() && absolute) showProgressModal.value = false;
  }
};

const refreshDisplayedMap = async (
  url = `${baseUrl}/map?layer=${activeLayer.value}&is_master=${isMasterLayer.value}`,
): Promise<void> => {
  const selected = activeLayer.value;
  const epoch = authStore.identityEpoch;
  try {
    if (await reloadMap(url, true, false, true, true)) return;
  } catch (error) {
    console.error(error);
  }
  if (
    !disposed &&
    authStore.isAuthenticated &&
    epoch === authStore.identityEpoch &&
    activeLayer.value === selected
  ) {
    showMessage("地図データを再取得できませんでした。もう一度リロードしてください。");
  }
};

const onMapLoaded = (loadedUrl: string): void => {
  if (loadedUrl === srcUrl.value) isMapFrameLoading.value = false;
};

void getMasterLayerId();

const handleUploadProgressChange = (progress: UploadProgressState): void => {
  uploadProgressState.value = progress;
};

const getMarker = (id: string): void => {
  const marker = mapobjStore.getById(id);
  if (!marker) return;
  const isMaster = activeLayer.value === masterLayerId.value;
  reloadMap(
    `${baseUrl}/map?marker_id=${marker.id}&latitude=${marker.latitude}&longitude=${marker.longitude}&layer=${activeLayer.value}&is_master=${isMaster}`,
  );
};

const mapIframeRef = ref<InstanceType<typeof MapIframe> | null>(null);
const liveLocationSharingRef = ref<InstanceType<typeof LiveLocationSharing> | null>(null);

const onMapDataRequested = async (): Promise<void> => {
  if (
    disposed ||
    !initializedAccountId ||
    !srcUrl.value ||
    initializedAccountId !== authStore.accountId
  )
    return;
  ++mapInstanceRevision;
  const requestedUrl = srcUrl.value;
  const mapUrl = new URL(requestedUrl);
  const selectedLayerId = mapUrl.searchParams.get("layer") || "";
  const accountId = authStore.accountId;
  const isMaster = mapUrl.searchParams.get("is_master") === "true";
  let synchronized = false;
  do {
    const revision = mapDataRevision;
    synchronized =
      (await mapIframeRef.value?.initializeMapObjects({
        markers: Object.fromEntries(
          mapobjStore
            .getScopeRecords(selectedLayerId, isMaster)
            .map((record) => [record.id, record]),
        ),
        shapes: shapeStore.getScopeRecords(selectedLayerId, isMaster),
        scopeKey: isMaster ? "all" : selectedLayerId,
        revision,
      })) ?? false;
    if (disposed || accountId !== authStore.accountId || srcUrl.value !== requestedUrl) return;
    if (!synchronized || revision === mapDataRevision) break;
  } while (!disposed);
  if (!synchronized) showMessage("地図の同期に失敗しました。再読み込みしてください。");
};

const getMapObjectFocusPosition = (
  payload: MapObjectUpdatePayload,
): { latitude: number; longitude: number } | null => {
  if (payload.objectType === "marker") {
    return { latitude: payload.latitude, longitude: payload.longitude };
  }

  const shape = shapeStore.getById(payload.id);
  return shape ? getShapeCenter(shape) : null;
};

const getMapObjectMapUrl = (
  payload: MapObjectUpdatePayload,
  layerId: string,
  isMaster: boolean,
): string => {
  const focusPosition = getMapObjectFocusPosition(payload);
  const focusParams = focusPosition
    ? `&latitude=${focusPosition.latitude}&longitude=${focusPosition.longitude}`
    : "";
  const markerParams = payload.objectType === "marker" ? `&marker_id=${payload.id}` : "";
  return `${baseUrl}/map?layer=${layerId}&is_master=${isMaster}${markerParams}${focusParams}`;
};

const reloadMapObjectFallback = async (payload: MapObjectUpdatePayload): Promise<void> => {
  const isMaster = activeLayer.value === masterLayerId.value;
  await reloadMap(getMapObjectMapUrl(payload, activeLayer.value, isMaster));
};

const receiveAnswerUpdate = (event: Event) => {
  const object = (event as CustomEvent<MapObjectData | ShapeData>).detail;
  if (!object?.id) return;
  let payload: MapObjectUpdatePayload;
  if ("geojson" in object) {
    if (!shapeStore.getById(object.id)) return;
    shapeStore.upsertRecord(object);
    ++mapDataRevision;
    payload = {
      objectType: "shape",
      id: object.id,
      layerId: object.layer_id,
      shapeType: object.shape_type,
      name: object.name || "",
      geojson: object.geojson,
    };
  } else {
    if (!mapobjStore.getById(object.id)) return;
    mapobjStore.upsertRecord(object);
    ++mapDataRevision;
    payload = {
      objectType: "marker",
      id: object.id,
      layerId: object.layer_id,
      name: object.marker_name,
      detail: object.detail,
      latitude: object.latitude,
      longitude: object.longitude,
    };
  }
  if (!isMasterLayer.value && object.layer_id !== activeLayer.value) {
    mapobjStore.refreshSearchResults();
    filterMapObjects();
    return;
  }
  void (async () => {
    const updated = (await mapIframeRef.value?.updateMapObject(payload)) ?? false;
    if (!updated) {
      await reloadMapObjectFallback(payload);
      return;
    }
    mapobjStore.refreshSearchResults();
    filterMapObjects();
  })();
};
window.addEventListener("geocode-answer-updated", receiveAnswerUpdate);
onUnmounted(() => window.removeEventListener("geocode-answer-updated", receiveAnswerUpdate));

const handleMapObjectUpdated = async (
  payload: MapObjectUpdatePayload,
  previousLayerId: string,
): Promise<void> => {
  ++mapDataRevision;
  mapobjStore.refreshSearchResults();
  const isMaster = activeLayer.value === masterLayerId.value;
  if (payload.layerId !== previousLayerId && !isMaster && activeLayer.value === previousLayerId) {
    pendingLayerMapUrl.value = getMapObjectMapUrl(payload, payload.layerId, false);
    activeLayer.value = payload.layerId;
    return;
  }
  if (!isMaster && payload.layerId !== activeLayer.value) {
    filterMapObjects();
    return;
  }

  const updated = (await mapIframeRef.value?.updateMapObject(payload)) ?? false;
  if (!updated) {
    await reloadMapObjectFallback(payload);
    return;
  }

  mapobjStore.refreshSearchResults();
  filterMapObjects();

  const focusPosition = getMapObjectFocusPosition(payload);
  if (focusPosition) {
    mapIframeRef.value?.focusObject(
      payload.objectType,
      payload.id,
      focusPosition.latitude,
      focusPosition.longitude,
    );
  }
};

const removeMarkerFromMap = async (id: string): Promise<boolean> => {
  ++mapDataRevision;
  mapobjStore.refreshSearchResults();
  filterMapObjects();
  const removed = (await mapIframeRef.value?.deleteMapObject(id)) ?? false;
  if (removed) return true;

  const isMaster = activeLayer.value === masterLayerId.value;
  return reloadMap(`${baseUrl}/map?layer=${activeLayer.value}&is_master=${isMaster}`, false, true);
};

const handleMapObjectDeleted = async (id: string): Promise<void> => {
  try {
    const synchronized = await removeMarkerFromMap(id);
    showMessage(
      synchronized
        ? "削除しました。"
        : "マーカーは削除されましたが、地図の同期に失敗しました。再読み込みしてください。",
    );
  } catch (error) {
    console.error(error);
    showMessage("マーカーは削除されましたが、地図の同期に失敗しました。再読み込みしてください。");
  }
};

const focusObject = (type: "marker" | "shape", id: string, lat: number, lng: number): void => {
  mapIframeRef.value?.focusObject(type, id, lat, lng);
  if (isHttpsProtocol.value) {
    navigator.clipboard.writeText(`${lat},${lng}`);
  }
};

const filterMapObjects = (): void => {
  if (
    !mapobjStore.search?.query1 &&
    !mapobjStore.search?.query2 &&
    !mapobjStore.attributeSearch &&
    !mapobjStore.aiFilterTargets
  ) {
    mapIframeRef.value?.filterMapObjects(null, null);
    return;
  }
  const markerIds = [...mapobjStore.mapObjectList.keys()];
  mapIframeRef.value?.filterMapObjects(markerIds, mapobjStore.filteredShapeIds);
};

const handleMapObjectSearch = async (query: QueryForm, reset: boolean = false): Promise<void> => {
  const layerId = activeLayer.value;
  const mapSequence = mapReloadSequence;
  const searchSequence = ++mapSearchSequence;
  const isCurrent = () =>
    !disposed &&
    layerId === activeLayer.value &&
    mapSequence === mapReloadSequence &&
    searchSequence === mapSearchSequence;
  try {
    mapObjectQueryFormData.value = { ...query };
    const applied = reset ? { query1: "", query2: "" } : { ...query };
    const loaded = await mapobjStore.queryWordMapObject(applied.query1, applied.query2, layerId);
    if (!isCurrent()) return;
    if (!loaded) {
      showMessage("検索結果を取得できませんでした。再試行してください。");
      return;
    }
    displayedQuery = applied;
    filterMapObjects();
    if (
      (applied.query1 || applied.query2) &&
      [...(mapobjStore.search?.shapeMatches?.ids ?? [])].some(
        (id) => !shapeStore.recordCache.records.has(id),
      )
    ) {
      showMessage("検索結果にこの端末で未取得の図形があります。地図をリロードすると表示できます。");
    }
  } catch (error) {
    if (!isCurrent()) return;
    console.error(error);
    showMessage("検索結果を取得できませんでした。再試行してください。");
  }
};
const applyMapFilter = async () => {
  const active =
    !!mapobjStore.search?.query1 ||
    !!mapobjStore.search?.query2 ||
    !!mapobjStore.attributeSearch ||
    !!mapobjStore.aiFilterTargets;
  return (
    (await mapIframeRef.value?.filterMapObjectsAndWait(
      active ? [...mapobjStore.mapObjectList.keys()] : null,
      active ? mapobjStore.filteredShapeIds : null,
    )) ?? false
  );
};
const {
  clearAi,
  cancelAiRequest,
  getRecalledAnalysisState,
  restoreRecalledAnalysisState,
  applyManualColoring,
  applyDefinition: applyAiDefinition,
  clearDefinition: clearAiDefinition,
  replaceAppliedCondition,
  getRecalledColoring,
} = useAiAssistant(
  activeLayer,
  masterLayerId,
  {
    filter: applyMapFilter,
    color: async (value) => (await mapIframeRef.value?.setColoring(value)) ?? false,
    resetColor: async () => (await mapIframeRef.value?.discardColoring()) ?? false,
    focus: async (latitude, longitude, zoom) =>
      (await mapIframeRef.value?.setMapView(latitude, longitude, zoom)) ?? false,
    view: async () => (await mapIframeRef.value?.getMapView()) ?? null,
    identity: () => String(analysisScopeRevision),
    managesReload: true,
    evaluatePreset: (definition) => evaluatePreset(definition),
    presetContextKey: () => presetContextKey(),
    preparePresetPage: (presets, signal) => preparePresetPage(presets, signal),
    prepareManualReplacement: (kind, signal, localPreset) =>
      prepareManualReplacement(kind, signal, localPreset),
  },
  async (preset): Promise<void> => {
    await recallSavedPreset(preset);
  },
  () => {
    invalidateAdvancedSearchAccount();
  },
);
const {
  openAdvancedSearch,
  preparePresetPage,
  recallSavedPreset,
  invalidateAccount: invalidateAdvancedSearchAccount,
  closeAdvancedSearch,
  refreshAttributeSearch,
  resetAnalysis,
  coloringActive,
  getAnalysisState,
  restoreAnalysisState,
  prepareManualReplacement,
  evaluatePreset,
  presetContextKey,
} = useMapAnalysisSearch(
  activeLayer,
  masterLayerId,
  async () => {
    const success = await applyMapFilter();
    if (!success) throw Error("地図への絞り込みの反映を確認できませんでした。再試行してください。");
  },
  (text) => showMessage(text),
  applyManualColoring,
  () => applyManualColoring(null),
  applyAiDefinition,
  clearAiDefinition,
  replaceAppliedCondition,
  getRecalledColoring,
);
watch(activeLayer, () => closeAdvancedSearch());
watch(() => mapobjStore.attributeRevision, filterMapObjects);
watch(() => mapobjStore.aiFilterRevision, filterMapObjects);

// --- ログイン画面への遷移 ---
async function loginRedirect(): Promise<void> {
  authStore.logout();
  try {
    await apiClient.post(disableTokenUrl);
  } catch (error) {
    console.error(error);
  }
  router.push("/account/login");
}

// --- メッセージ表示モーダル ---
const isMessageModal = ref(false);
const messageText = ref("");
const showMessage = (message: string): void => {
  messageText.value = message;
  isMessageModal.value = true;
};
const closeMessage = (): void => {
  isMessageModal.value = false;
  messageText.value = "";
};

// --- モーダルの状態 ---
const isOpenEditModal = ref(false);
const selectedObjectId = ref("");
const selectedObjectType = ref<"marker" | "shape">("marker");
const isNewLayerModal = ref(false);
const showImageUploadModal = ref(false);
const modelMode = ref(false);
const modelPreviewName = ref("");

function openFileUpload(onlyModels = false) {
  modelMode.value = onlyModels;
  showImageUploadModal.value = true;
}

function insertFileLink(markdown: string) {
  if (!isOpenEditModal.value) return;
  showImageListModal.value = false;
  mapObjectEditRef.value?.insertUploadedMarkdown(markdown);
}
const showImageListModal = ref(false);
const showJsonUploadModal = ref(false);
const jsonImportRequestBusy = ref(false);
const jsonImportSyncBusy = ref(false);
const jsonImportSyncRequired = ref(false);
const jsonExportBusy = ref(false);
const isQRCodeGenModal = ref(false);
const shareStep = ref<"closed" | "list" | "settings" | "result">("closed");
const shareTarget = ref<SharedUrlSummary | null>(null);
const isOpenFullScreenMapModal = ref(false);
const fullScreenMapRef = ref<InstanceType<typeof FullScreenMapModal> | null>(null);
// 別画面は表示や検索を切り替えず、実際の所属レイヤの原本だけを借りる。
async function loadFullScreenLayer(layer: string, accountId: string, signal: AbortSignal) {
  const epoch = authStore.identityEpoch;
  const current = () =>
    !disposed &&
    !signal.aborted &&
    authStore.isAuthenticated &&
    authStore.identityEpoch === epoch &&
    !!accountId &&
    authStore.accountId === accountId;
  if (!current()) throw Error("アカウントを確認できませんでした。");
  if (!layersStore.layersList.has(layer))
    await layersStore.initList({ accountId, isCurrent: current, signal });
  if (!current() || layersStore.layersList.get(layer)?.user_id !== accountId)
    throw Error("表示できないレイヤです。");

  const ownedLayers = [...layersStore.layersList.keys()];
  const key = { accountId, layer, master: false, ownedLayers };
  const releaseMarkers = mapobjStore.recordCache.retainScope(layer, false);
  const releaseShapes = shapeStore.recordCache.retainScope(layer, false);
  try {
    const { ticket, forceFetch } = await diskSnapshot.prepare(key, true, current);
    if (!current()) throw Error("地図の読み込みを中止しました。");
    const serverRead = forceFetch || !diskSnapshot.hasFreshScope(accountId, layer, false);
    const ownership: RecordOwnership = { accountId, layerIds: new Set(ownedLayers) };
    if (serverRead) diskSnapshot.coordinateRead(layer, false, ownership, forceFetch, signal);
    const [markersOk, shapesOk] = await Promise.all([
      mapobjStore.loadScope(layer, false, signal, forceFetch, ownership, true),
      shapeStore.loadScope(layer, false, signal, forceFetch, ownership, true),
    ]);
    if (
      !current() ||
      !markersOk ||
      !shapesOk ||
      layersStore.layersList.get(layer)?.user_id !== accountId
    )
      throw Error("レイヤの地図データを取得できませんでした。");
    const fetchedAt = diskSnapshot.fetchedAt(layer, false);
    if (ticket && fetchedAt !== null && serverRead && mapPersistence.hours(accountId) > 0) {
      const saved = await diskSnapshot.save(ticket, key, fetchedAt, true);
      if (!saved && current()) {
        const latest = await mapPersistence.begin(ticket);
        if (
          latest &&
          (latest.memoryEpoch !== ticket.memoryEpoch ||
            latest.pendingInvalidation !== ticket.pendingInvalidation)
        ) {
          const checked = await diskSnapshot.prepare(key, true, current);
          if (checked.forceFetch || !diskSnapshot.hasFreshScope(accountId, layer, false))
            throw Error("レイヤが変更されました。再試行してください。");
        }
      }
    }
    const resultFetchedAt = diskSnapshot.fetchedAt(layer, false);
    if (!current() || resultFetchedAt === null)
      throw Error("レイヤのデータが変更されました。再試行してください。");
    return {
      ...(diskSnapshot.hasFreshScope(accountId, layer, false)
        ? { fetchedAt: resultFetchedAt }
        : {}),
      markers: Object.fromEntries(mapobjStore.getScopeRecords(layer, false).map((m) => [m.id, m])),
      shapes: shapeStore.getScopeRecords(layer, false),
    };
  } finally {
    releaseMarkers();
    releaseShapes();
  }
}
const shareSnapshot = shallowRef<ShareMapSnapshot | null>(null);
const isOpenPrintMapModal = ref(false);
const isLayerListModal = ref(false);
const isLayerRenameModal = ref(false);
const renameLayerId = ref("");
const renameLayerName = ref("");

// 画像プレビューの状態
const imagePreviewModal = ref(false);
const imagePreviewFilename = ref("");
const imagePreviewId = ref("");
const imagePreviewReadOnly = ref(false);
const mapPreviewOpen = computed(
  () =>
    !!modelPreviewName.value ||
    (isOpenFullScreenMapModal.value && imagePreviewModal.value && imagePreviewReadOnly.value),
);

// アップロード先 URL の表示モーダル（HTTP）
const isUploadedMessageModal = ref(false);
const uploadedUrl = ref("");
const uploadedUniqueFileName = ref("");

// 一時 URL の状態
const oneTimeUrl = ref("");
const oneTimeUuid = ref("");
const oneTimeExpiration = ref("");
const oneTimeBackgroundReplaced = ref(false);

// --- 地図オブジェクトの編集 ---
const mapObjectEditRef = ref<InstanceType<typeof MapObjectEditModal> | null>(null);

const openEditModal = (type: "marker" | "shape", id: string): void => {
  selectedObjectType.value = type;
  selectedObjectId.value = id;
  isOpenEditModal.value = true;
};

const closeEditModal = (): void => {
  selectedObjectId.value = "";
  isOpenEditModal.value = false;
};

// --- レイヤ操作 ---
const layerListRef = ref<InstanceType<typeof LayerListModal> | null>(null);
const openLayerList = (): void => {
  isLayerListModal.value = true;
  layerListRef.value?.initSearch();
};

const onLayerRename = (id: string, name: string): void => {
  if (masterLayerId.value === id) {
    showMessage("masterレイヤは名前を変更できません。");
    return;
  }
  renameLayerId.value = id;
  renameLayerName.value = name;
  isLayerRenameModal.value = true;
};

// レイヤの削除
const isDeleteLayerCheckModal = ref(false);
const deleteLayerId = ref("");
const deleteLayerName = ref("");

const onLayerDelete = (id: string): void => {
  if (masterLayerId.value === id) {
    showMessage("masterレイヤは削除できません。");
    return;
  }
  deleteLayerId.value = id;
  const layer = layersStore.getById(id);
  deleteLayerName.value = layer.name;
  isDeleteLayerCheckModal.value = true;
};

const confirmLayerDelete = async (): Promise<void> => {
  if (deleteLayerId.value === "") return;
  const id = deleteLayerId.value;
  const name = deleteLayerName.value;
  isDeleteLayerCheckModal.value = false;
  deleteLayerId.value = "";
  deleteLayerName.value = "";
  showProgressModal.value = true;

  const accountId = authStore.accountId;
  const epoch = authStore.identityEpoch;
  const deleted = await layersStore.deleteLayer(id);
  if (epoch !== authStore.identityEpoch || disposed) return;
  if (!deleted) {
    showProgressModal.value = false;
    showMessage(`${name} を削除できませんでした。`);
    return;
  }

  mapobjStore.invalidateCache();
  shapeStore.invalidateCache();
  await diskSnapshot.invalidate(accountId);
  if (epoch !== authStore.identityEpoch || disposed) return;
  layersStore.layersList.delete(id);
  if (activeLayer.value !== masterLayerId.value) {
    suppressNextActiveLayerReload = true;
    activeLayer.value = masterLayerId.value;
  }

  let objectsSynchronized = false;
  let layersSynchronized = false;
  try {
    objectsSynchronized = await reloadMap(
      `${baseUrl}/map?layer=${masterLayerId.value}&is_master=true`,
      true,
      true,
      true,
    );
    if (objectsSynchronized) saveLastActiveLayerId(masterLayerId.value);
    if (objectsSynchronized) {
      layersSynchronized = await layersStore.initList();
    }
  } catch (error) {
    console.error(error);
  } finally {
    showProgressModal.value = false;
    isLayerListModal.value = false;
  }

  if (objectsSynchronized && layersSynchronized) {
    showMessage(`${name} を削除しました。`);
  } else {
    showMessage(`${name} は削除されましたが、画面の同期に失敗しました。再読み込みしてください。`);
  }
};

// --- 画像操作 ---
const openImagePreview = (filename: string, id: string): void => {
  if (modelFormat(filename)) {
    if (savedModelFormat(filename)) modelPreviewName.value = filename;
    else showMessage("3D空間の保存名が正しくありません。");
    return;
  }
  if (isPDF(filename)) {
    window.open(`${baseUrl}/static/images/${filename}`, "_blank", "noopener noreferrer");
    return;
  }
  imagePreviewFilename.value = filename;
  imagePreviewId.value = id;
  imagePreviewReadOnly.value = false;
  imagePreviewModal.value = true;
};

const openMapModel = (format: ModelFormat, filename: string, fullScreen = false): void => {
  // 通常地図と全画面地図の両方が存在する場合は、前面の地図からの要求だけを処理する。
  if (
    isOpenFullScreenMapModal.value !== fullScreen ||
    modelPreviewName.value ||
    imagePreviewModal.value ||
    showImageListModal.value ||
    showImageUploadModal.value ||
    isOpenEditModal.value ||
    isOpenPrintMapModal.value ||
    shareStep.value !== "closed" ||
    isMessageModal.value ||
    savedModelFormat(filename) !== format
  )
    return;
  modelPreviewName.value = filename;
};

const openReadOnlyPreview = (filename: string): void => {
  if (modelPreviewName.value) return;
  imagePreviewFilename.value = filename;
  imagePreviewId.value = "";
  imagePreviewReadOnly.value = true;
  imagePreviewModal.value = true;
};

const onImageUploaded = (markdownLink: string, uniqueFileName?: string): void => {
  if (isOpenEditModal.value) {
    if (uniqueFileName && savedModelFormat(uniqueFileName)) showImageUploadModal.value = false;
    mapObjectEditRef.value?.insertUploadedMarkdown(markdownLink);
  }
};

const showUploadedUrlModal = (urlStr: string, uniqueFileName: string): void => {
  uploadedUrl.value = urlStr;
  uploadedUniqueFileName.value = `${uniqueFileName}-uploaded`;
  isUploadedMessageModal.value = true;
};

async function selectTextOrClipboardCopy(elementId: string) {
  const element = document.getElementById(elementId);
  if (!element?.textContent) return;
  if (isHttpsProtocol.value) {
    try {
      await navigator.clipboard.writeText(element.textContent);
      showMessage("クリップボードにコピーしました。");
      return;
    } catch {
      // クリップボードを利用できない場合は手動でコピーできるようにする。
    }
  }
  window.getSelection()?.selectAllChildren(element);
}

// --- 一時 URL ---
const openOnetimeSetting = (): void => {
  if (shareStep.value !== "closed") return;
  shareStep.value = "list";
};

const editSharedUrl = (target: SharedUrlSummary | null): void => {
  if (target && !canUpdateSharedUrl(target, shareSnapshot.value !== null)) return;
  shareTarget.value = target;
  shareStep.value = "settings";
};

const closeShareList = (): void => {
  shareStep.value = "closed";
  shareTarget.value = null;
  shareSnapshot.value = null;
};

const openCurrentMapSharing = (snapshot: ShareMapSnapshot): void => {
  if (
    !isOpenFullScreenMapModal.value ||
    mapPreviewOpen.value ||
    shareStep.value !== "closed" ||
    isMessageModal.value
  )
    return;
  // 一覧・設定・発行結果を行き来する間は、共有ボタン押下時の複製を共用する。
  shareSnapshot.value = JSON.parse(JSON.stringify(snapshot));
  shareStep.value = "list";
};

const onOnetimeGenerated = (
  generatedUrl: string,
  uuid: string,
  _updateUrl: boolean,
  expiration: string,
  backgroundReplaced = false,
): void => {
  oneTimeUrl.value = generatedUrl;
  oneTimeUuid.value = uuid;
  oneTimeExpiration.value = expiration;
  oneTimeBackgroundReplaced.value = backgroundReplaced;
  shareStep.value = "result";
};

const handleOnetimeInvalidated = (): void => {
  shareStep.value = "list";
  oneTimeUrl.value = "";
  oneTimeUuid.value = "";
  oneTimeExpiration.value = "";
  oneTimeBackgroundReplaced.value = false;
};

// --- JSON の入出力 ---
const syncJsonImportView = async (): Promise<void> => {
  if (jsonImportSyncBusy.value || disposed) return;
  jsonImportSyncBusy.value = true;
  const selectedLayerId = activeLayer.value;
  const isMaster = selectedLayerId === masterLayerId.value;
  try {
    const epoch = authStore.identityEpoch;
    mapobjStore.invalidateCache();
    shapeStore.invalidateCache();
    await diskSnapshot.invalidate(authStore.accountId);
    if (disposed || epoch !== authStore.identityEpoch) return;
    const synchronized = await reloadMap(
      `${baseUrl}/map?layer=${selectedLayerId}&is_master=${isMaster}`,
      true,
      true,
      true,
      true,
    );
    if (disposed || epoch !== authStore.identityEpoch) return;
    jsonImportSyncRequired.value = !synchronized;
    showMessage(
      synchronized
        ? "データのインポートが完了しました。"
        : "インポートは完了しましたが、画面の更新に失敗しました。再取り込みせずに表示を再更新してください。",
    );
  } finally {
    jsonImportSyncBusy.value = false;
  }
};

const handleJsonImported = (): void => {
  jsonImportSyncRequired.value = true;
  void syncJsonImportView();
};

const getLayerForId = (layer_id: string): string => {
  const layerObj = layersStore.getById(layer_id);
  return layerObj ? layerObj.name : "Layer Name Get Error";
};

const exportJsonData = async (): Promise<void> => {
  if (jsonExportBusy.value) return;
  jsonExportBusy.value = true;
  const layerId = activeLayer.value;
  const filename = `export_${getLayerForId(layerId)}_v3.json`;
  const requestUrl = `${exportJsonUrl}${layerId}`;
  try {
    const blob = await fetchJsonExport(requestUrl);
    const downloadUrl = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.setAttribute("download", filename);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => window.URL.revokeObjectURL(downloadUrl), 60000);
  } catch (error) {
    if (apiClient.isAxiosError(error) && !isTokenRotationError(error)) {
      const axiosError = error as AxiosError;
      if (axiosError.response) {
        switch (axiosError.response.status) {
          case 400:
          case 413:
            showMessage(
              (axiosError.response.data as { error?: string })?.error ??
                "JSONを出力できませんでした。",
            );
            break;
          case 401:
            loginRedirect();
            break;
          default:
            showMessage("JSONを出力できませんでした。再試行してください。");
            console.error(`An error occurred: ${axiosError.response.status}`);
        }
      }
    } else {
      showMessage("JSONを出力できませんでした。再試行してください。");
    }
  } finally {
    jsonExportBusy.value = false;
  }
};

// --- ユーザーのプライバシー設定 ---
const userSettingModalRef = ref<{
  openCloseUserSettingModal: () => void;
} | null>(null);

const userPrivacySettingFunction = () => {
  userSettingModalRef.value?.openCloseUserSettingModal();
};

defineExpose({ openUserPrivacySettings: userPrivacySettingFunction });

// --- 地図オブジェクトの検索（MapToolbar からエクスポート） ---
const mapToolbarRef = ref<InstanceType<typeof MapToolbar> | null>(null);
const mapObjectQueryFormData = ref<QueryForm>({ query1: "", query2: "" });

const openMapPrint = (): void => {
  if (mapPreviewOpen.value) return;
  if (isOpenFullScreenMapModal.value) {
    if (shareStep.value === "closed" && !isMessageModal.value) fullScreenMapRef.value?.openPrint();
    return;
  }
  isOpenPrintMapModal.value = true;
};

// --- キーボードショートカット ---
const handleKeyDown = (event: KeyboardEvent) => {
  if (mapPreviewOpen.value) {
    if ((event.ctrlKey || event.metaKey) && ["p", "6"].includes(event.key.toLowerCase())) {
      event.preventDefault();
    }
    return;
  }
  if (event.defaultPrevented || document.querySelector(".answer-map-overlay, dialog[open]")) return;
  if (shareSnapshot.value && shareStep.value !== "closed") {
    if (event.key === "Escape" && isMessageModal.value) closeMessage();
    return;
  }
  if (isOpenPrintMapModal.value) return;
  if (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    !event.isComposing &&
    event.key.toLowerCase() === "p"
  ) {
    event.preventDefault();
    if (!event.repeat) openMapPrint();
    return;
  }
  if (event.ctrlKey && event.key === "1") {
    event.preventDefault();
    isNewLayerModal.value = !isNewLayerModal.value;
  } else if (event.ctrlKey && event.key == "2") {
    event.preventDefault();
    if (uploadProgressState.value.isOpen || showImageListModal.value) return;
    if (showImageUploadModal.value) showImageUploadModal.value = false;
    else openFileUpload();
  } else if (event.ctrlKey && event.key == "3") {
    event.preventDefault();
    if (showImageUploadModal.value) return;
    showImageListModal.value = !showImageListModal.value;
  } else if (event.ctrlKey && event.key == "4") {
    event.preventDefault();
    isQRCodeGenModal.value = !isQRCodeGenModal.value;
  } else if (event.ctrlKey && event.key == "5") {
    event.preventDefault();
    openOnetimeSetting();
  } else if (event.ctrlKey && event.key == "6") {
    event.preventDefault();
    if (event.repeat) return;
    if (isOpenFullScreenMapModal.value) fullScreenMapRef.value?.requestClose();
    else isOpenFullScreenMapModal.value = true;
  } else if (event.ctrlKey && event.key == "m") {
    event.preventDefault();
    if (isOpenEditModal.value && !showImageUploadModal.value && !showImageListModal.value) {
      mapObjectEditRef.value?.updateMapObject();
    }
  } else if (event.altKey && event.key == "1") {
    event.preventDefault();
    document.getElementById("search-textbox1")?.focus();
  } else if (event.altKey && event.key == "2") {
    event.preventDefault();
    const searchTextbox2 = document.getElementById("search-textbox2");
    if (searchTextbox2 instanceof HTMLInputElement && searchTextbox2.offsetParent !== null) {
      searchTextbox2.focus();
    }
  } else if (event.altKey && event.key == "3") {
    event.preventDefault();
    mapToolbarRef.value?.onMapObjectSearch(true);
  } else if (event.altKey && event.key == "4") {
    event.preventDefault();
    openLayerList();
  } else if (event.altKey && event.key == "5") {
    event.preventDefault();
    document.getElementById("layer-select-elm")?.focus();
  } else if (event.key === "Escape") {
    event.preventDefault();
    if (isMessageModal.value) isMessageModal.value = false;
  }
};

onMounted(() => {
  window.addEventListener("keydown", handleKeyDown);
});
onUnmounted(() => {
  window.removeEventListener("keydown", handleKeyDown);
});

// 保存処理を親で継続し、保存中に地図が切り替わっても原本へ結果を反映する。
const writeMapObject = useMapObjectWriter();
const onMapObjectWriteRequested: typeof writeMapObject = async (request, reply) => {
  if (disposed || !authStore.isAuthenticated || initializedAccountId !== authStore.accountId) {
    reply?.({
      status: 409,
      data: { message: "地図のログイン状態が変更されました。再読み込みしてください。" },
    });
    return;
  }
  const sourceFrame = mapInstanceRevision;
  await writeMapObject(request, (result) => {
    if (result.change) {
      onMapObjectChanged(result.change);
      if (!disposed && sourceFrame !== mapInstanceRevision) {
        const change = result.change;
        void (async () => {
          let updated = false;
          if (change.operation === "delete" && change.id)
            updated =
              (await mapIframeRef.value?.deleteMapObject(change.id, change.objectType)) ?? false;
          else if (change.object) {
            const current =
              change.objectType === "shape"
                ? shapeStore.getById(change.object.id)
                : mapobjStore.getById(change.object.id);
            if (!current)
              updated =
                (await mapIframeRef.value?.deleteMapObject(change.object.id, change.objectType)) ??
                false;
            else if (!isMasterLayer.value && current.layer_id !== activeLayer.value) updated = true;
            else
              updated =
                (await mapIframeRef.value?.upsertMapObject(change.objectType, current)) ?? false;
          }
          if (!updated && !isMapFrameLoading.value) await onMapDataRequested();
        })();
      }
    }
    reply?.({ status: result.status, data: result.data });
  });
};

// 地図内で保存済みの差分を一覧原本へ反映し、保存リクエストの再実行なしに受領を返す。
const onMapObjectChanged = (
  change: {
    operation: "upsert" | "delete";
    objectType: "marker" | "shape";
    object?: MapObjectData | ShapeData;
    id?: string;
    previousLayerId?: string | null;
    mutationId: string;
  },
  acknowledge: (success: boolean) => void = () => {},
): void => {
  if (disposed || !authStore.isAuthenticated || initializedAccountId !== authStore.accountId) {
    acknowledge(false);
    return;
  }
  if (receivedMutations.has(change.mutationId)) {
    acknowledge(true);
    return;
  }
  try {
    if (change.operation === "upsert" && change.object?.id) {
      let adopted = false;
      if (change.objectType === "shape" && "geojson" in change.object)
        adopted = shapeStore.upsertRecord(change.object);
      else if (change.objectType === "marker" && "marker_name" in change.object)
        adopted = mapobjStore.upsertRecord(change.object);
      else {
        acknowledge(false);
        return;
      }
      if (!adopted) {
        receivedMutations.add(change.mutationId);
        if (receivedMutations.size > 1024)
          receivedMutations.delete(receivedMutations.values().next().value!);
        acknowledge(true);
        const current =
          change.objectType === "shape"
            ? shapeStore.getById(change.object.id)
            : mapobjStore.getById(change.object.id);
        if (current) void mapIframeRef.value?.upsertMapObject(change.objectType, current);
        else void mapIframeRef.value?.deleteMapObject(change.object.id, change.objectType);
        return;
      }
    } else if (change.operation === "delete" && change.id) {
      if (change.objectType === "shape") shapeStore.removeRecord(change.id);
      else mapobjStore.removeRecord(change.id);
    } else {
      acknowledge(false);
      return;
    }
    receivedMutations.add(change.mutationId);
    if (receivedMutations.size > 1024)
      receivedMutations.delete(receivedMutations.values().next().value!);
    ++mapDataRevision;
    mapobjStore.refreshSearchResults();
    filterMapObjects();
    acknowledge(true);
    const nextLayer = change.object?.layer_id;
    if (
      nextLayer &&
      change.previousLayerId &&
      nextLayer !== change.previousLayerId &&
      activeLayer.value === change.previousLayerId &&
      !isMasterLayer.value &&
      layersStore.layersList.has(nextLayer)
    )
      activeLayer.value = nextLayer;
  } catch (error) {
    console.error(error);
    acknowledge(false);
  }
};

// --- iFrame からの地図再読み込み要求 ---
const onMapReloadRequested = async (layerId?: string | null): Promise<void> => {
  if (layerId && layerId !== activeLayer.value) {
    activeLayer.value = layerId;
    return;
  }

  const isMaster = activeLayer.value === masterLayerId.value;
  await reloadMap(
    `${baseUrl}/map?layer=${activeLayer.value}&is_master=${isMaster}`,
    true,
    false,
    true,
    true,
  );
};

// --- 一覧からの画像削除 ---
const onImageDeleteRequest = (id: string): void => {
  imagePreviewId.value = id;
  imagePreviewFilename.value = "";
  imagePreviewReadOnly.value = false;
  imagePreviewModal.value = true;
};
async function syncTileOverlays(tiles: unknown[]): Promise<void> {
  const updated = await mapIframeRef.value?.updateTileOverlays(tiles);
  if (!updated) mapIframeRef.value?.reloadMapFrame();
}
</script>

<template>
  <MapToolbar
    :activeLayer="activeLayer"
    :masterLayerId="masterLayerId"
    :layerList="layerList"
    :isMasterLayer="isMasterLayer"
    :isHttpsProtocol="isHttpsProtocol"
    :mapObjectQueryFormData="mapObjectQueryFormData"
    :portableRecords="appInitStore.appInitData.portableRecords"
    :portableRecordsBlocked="
      isOpenEditModal ||
      showImageUploadModal ||
      uploadProgressState.isOpen ||
      showJsonUploadModal ||
      jsonImportRequestBusy ||
      jsonImportSyncBusy ||
      jsonExportBusy
    "
    ref="mapToolbarRef"
    @newLayer="isNewLayerModal = true"
    @imageUpload="openFileUpload()"
    @imageList="showImageListModal = true"
    @qrCode="isQRCodeGenModal = true"
    @onetimeSetting="openOnetimeSetting()"
    @fullScreenMap="isOpenFullScreenMapModal = true"
    @printMap="openMapPrint"
    @exportJson="exportJsonData"
    @importJson="showJsonUploadModal = true"
    @reloadMap="refreshDisplayedMap"
    @layerList="openLayerList()"
    @advancedSearch="openAdvancedSearch"
    :attributeSearchActive="
      !!mapobjStore.attributeSearch || !!mapobjStore.aiFilterTargets || coloringActive
    "
    @mapObjectSearch="handleMapObjectSearch"
    @update:mapObjectQueryFormData="mapObjectQueryFormData = $event"
    @update:activeLayer="activeLayer = $event"
  />
  <LiveLocationSharing ref="liveLocationSharingRef" />

  <div class="map-contents">
    <div class="map-and-info-zone" :class="{ 'map-object-table-closed': !isMapObjectTableOpen }">
      <div class="map-draw">
        <MapIframe
          ref="mapIframeRef"
          :srcUrl="srcUrl"
          :inputPolicies="layerInputPolicies"
          :allowedOrigins="allowedOriginsRef"
          @mapReloadRequested="onMapReloadRequested"
          @mapObjectChanged="onMapObjectChanged"
          @mapDataRequested="onMapDataRequested"
          @mapObjectWriteRequested="onMapObjectWriteRequested"
          @mapLoaded="onMapLoaded"
          @printMap="openMapPrint"
          @loginRedirect="loginRedirect()"
          @previewImage="openReadOnlyPreview"
          @previewSpz="openMapModel('spz', $event)"
          @previewGlb="openMapModel('glb', $event)"
          @userLocation="liveLocationSharingRef?.receivePosition($event)"
          @userLocationError="liveLocationSharingRef?.receiveError()"
        />
      </div>
      <div id="map-object-table-panel" v-show="isMapObjectTableOpen" class="info-draw">
        <MapObjectTable
          :active="isMapObjectTableOpen"
          :activeLayer="activeLayer"
          @editObject="openEditModal"
          @focusObject="focusObject"
        />
      </div>
    </div>
    <p v-if="displayedFetchedAt !== null" class="map-fetch-time">
      最終取得
      <time :datetime="new Date(displayedFetchedAt).toISOString()">{{
        fetchTimeFormat.format(displayedFetchedAt)
      }}</time>
    </p>
  </div>

  <button
    type="button"
    class="map-object-table-toggle"
    :aria-expanded="isMapObjectTableOpen"
    aria-controls="map-object-table-panel"
    @click="toggleMapObjectTable"
  >
    {{ isMapObjectTableOpen ? "テーブルを閉じる" : "テーブルを開く" }}
  </button>

  <!-- モーダル -->
  <MapObjectEditModal
    ref="mapObjectEditRef"
    :isOpen="isOpenEditModal"
    :targetType="selectedObjectType"
    :targetId="selectedObjectId"
    :layerList="layerList"
    :isHttpsProtocol="isHttpsProtocol"
    @close="closeEditModal"
    @updated="handleMapObjectUpdated"
    @deleted="handleMapObjectDeleted"
    @message="showMessage"
    @openImageUpload="openFileUpload()"
    @openModelUpload="openFileUpload(true)"
    @openImageList="showImageListModal = true"
  />

  <LayerCreateModal
    @tilesChanged="syncTileOverlays"
    :isOpen="isNewLayerModal"
    @close="isNewLayerModal = false"
    @message="showMessage"
    @loginRedirect="loginRedirect()"
  />

  <LayerListModal
    ref="layerListRef"
    :isOpen="isLayerListModal"
    @close="isLayerListModal = false"
    @changeActiveLayer="activeLayer = $event"
    @rename="onLayerRename"
    @deleteLayer="onLayerDelete"
  />

  <LayerRenameModal
    :isOpen="isLayerRenameModal"
    :layerId="renameLayerId"
    :currentName="renameLayerName"
    :masterLayerId="masterLayerId"
    @close="isLayerRenameModal = false"
    @message="showMessage"
  />

  <ConfirmModal
    :isOpen="isDeleteLayerCheckModal"
    title="削除の確認"
    :message="`本当に 『 ${deleteLayerName} 』を削除しますか？`"
    @confirm="confirmLayerDelete"
    @cancel="isDeleteLayerCheckModal = false"
  />

  <ImageUploadModal
    :isOpen="showImageUploadModal"
    :modelMode="modelMode"
    :isEditingMapObject="isOpenEditModal"
    :isHttpsProtocol="isHttpsProtocol"
    @close="showImageUploadModal = false"
    @uploaded="onImageUploaded"
    @message="showMessage"
    @showUploadedUrl="showUploadedUrlModal"
    @uploadProgressChange="handleUploadProgressChange"
  />

  <ImageListModal
    :isOpen="showImageListModal"
    :isHttps="isHttpsProtocol"
    :isEditingMapObject="isOpenEditModal"
    @insert="insertFileLink"
    @close="showImageListModal = false"
    @preview="openImagePreview"
    @deleteRequest="onImageDeleteRequest"
    @message="showMessage"
  />

  <ModelPreviewModal
    v-if="modelPreviewName"
    :key="modelPreviewName"
    :filename="modelPreviewName"
    :baseUrl="baseUrl"
    @close="modelPreviewName = ''"
  />

  <ImagePreviewModal
    :isOpen="imagePreviewModal"
    :imageFilename="imagePreviewFilename"
    :imageId="imagePreviewId"
    :readOnly="imagePreviewReadOnly"
    @close="imagePreviewModal = false"
    @message="showMessage"
    @loginRedirect="loginRedirect()"
  />

  <!-- アップロード先 URL の表示モーダル（HTTP） -->
  <div class="overlay-uploaded-message" v-show="isUploadedMessageModal">
    <div class="content-uploaded-message" @click.stop>
      <h2 class="modal-h2">メッセージ</h2>
      <div class="input-text-zone">
        <p>
          <strong>アップロード完了。次のテキストリンクをコピーして使用してください。</strong>
        </p>
        <pre><code :id="uploadedUniqueFileName" @click="selectTextOrClipboardCopy(uploadedUniqueFileName)">{{ uploadedUrl }}</code></pre>
      </div>
      <div class="btn-zone">
        <button
          @click="
            isUploadedMessageModal = false;
            uploadedUrl = '';
            uploadedUniqueFileName = '';
          "
        >
          閉じる
        </button>
      </div>
    </div>
  </div>

  <PrintMapModal
    v-if="isOpenPrintMapModal"
    :layerIds="isMasterLayer ? null : [activeLayer]"
    @close="isOpenPrintMapModal = false"
  />

  <FullScreenMapModal
    ref="fullScreenMapRef"
    :loadLayer="loadFullScreenLayer"
    :isOpen="isOpenFullScreenMapModal"
    :close-blocked="mapPreviewOpen || isMessageModal || (!!shareSnapshot && shareStep !== 'closed')"
    @close="isOpenFullScreenMapModal = false"
    @previewImage="openReadOnlyPreview"
    @previewSpz="openMapModel('spz', $event, true)"
    @previewGlb="openMapModel('glb', $event, true)"
    @share="openCurrentMapSharing"
  />

  <QRCodeGeneratorModal
    :isOpen="isQRCodeGenModal"
    @close="isQRCodeGenModal = false"
    @message="showMessage"
  />

  <OnetimeListModal
    :snapshot-mode="shareSnapshot !== null"
    :isOpen="shareStep === 'list'"
    :zIndex="shareSnapshot ? 20 : 3"
    @create="editSharedUrl(null)"
    @edit="editSharedUrl"
    @close="closeShareList"
    @message="showMessage"
  />

  <OnetimeSettingModal
    :isOpen="shareStep === 'settings'"
    :target="shareTarget"
    :layerList="layerList"
    :snapshot="shareSnapshot"
    :zIndex="shareSnapshot ? 20 : 3"
    @close="shareStep = 'list'"
    @generated="onOnetimeGenerated"
    @message="showMessage"
  />

  <OnetimeUrlModal
    :isOpen="shareStep === 'result'"
    :updated="Boolean(shareTarget)"
    :url="oneTimeUrl"
    :uuid="oneTimeUuid"
    :isHttps="isHttpsProtocol"
    :expiration="oneTimeExpiration"
    :background-replaced="oneTimeBackgroundReplaced"
    :zIndex="shareSnapshot ? 21 : 3"
    @close="shareStep = 'list'"
    @invalidated="handleOnetimeInvalidated"
    @message="showMessage"
  />

  <JsonImportModal
    :isOpen="showJsonUploadModal"
    :accountScope="jsonImportAccountId"
    :syncBusy="jsonImportSyncBusy"
    :syncFailed="jsonImportSyncRequired && !jsonImportSyncBusy"
    @close="showJsonUploadModal = false"
    @message="showMessage"
    @showProgress="jsonImportRequestBusy = $event"
    @imported="handleJsonImported"
    @retrySync="syncJsonImportView"
  />

  <UserPrivacySetting ref="userSettingModalRef" @message="showMessage" />

  <MessageModal :isOpen="isMessageModal" :message="messageText" @close="closeMessage" />

  <ProgressSpinner
    :isOpen="showProgressModal || isMapFrameLoading || jsonImportRequestBusy || jsonImportSyncBusy"
  />
  <UploadProgressModal :isOpen="uploadProgressState.isOpen" :progress="uploadProgressState" />
</template>

<style>
iframe {
  width: 100%;
}

#app:has(.map-contents) {
  display: flex;
  flex-direction: column;
  height: calc(100dvh - 16px);
}

.main-content-zone:has(> .map-contents) {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.map-contents {
  display: grid;
  grid-template-rows: minmax(0, 1fr) 1.25rem;
  flex: 1;
  min-height: 0;
  text-align: center;
  margin-top: 1%;
}

.map-fetch-time {
  align-self: end;
  margin: 0;
  color: #fff;
  font-size: 0.75rem;
  line-height: 1rem;
  text-align: left;
  white-space: nowrap;
}

.map-contents h2 {
  margin-top: 1%;
}

.map-and-info-zone {
  display: flex;
  min-height: 0;
}

.map-draw {
  width: 70%;
  transition: width 0.2s ease;
}

.info-draw {
  width: 30%;
}

.map-and-info-zone.map-object-table-closed .map-draw {
  width: 100%;
}

.info-draw {
  min-width: 0;
}

.map-object-table-toggle {
  position: fixed;
  right: 2%;
  bottom: 7%;
  z-index: 0;
  padding: 0.45em 0.8em;
  font-size: 0.85em;
}

table {
  padding: 0;
}
table tr {
  border-top: 1px solid #cccccc;
  background-color: rgb(255, 255, 255);
  margin: 0;
  padding: 0;
}
table tr:nth-child(2n) {
  background-color: rgb(238, 238, 238);
}
table tr th {
  font-weight: bold;
  border: 1px solid #cccccc;
  text-align: left;
  margin: 0;
  padding: 6px 13px;
  background-color: #a5cef7;
}
table tr td {
  border: 1px solid #cccccc;
  text-align: left;
  margin: 0;
  padding: 6px 13px;
  font-size: 12px;
}

th:nth-child(1) {
  width: 140px;
}
th:nth-child(2) {
  width: 260px;
}
th:nth-child(3) {
  width: 120px;
}

button {
  border-radius: 8px;
  border: 1px solid transparent;
  padding: 0.6em 1.2em;
  font-size: 1em;
  font-weight: 500;
  font-family: inherit;
  transition: border-color 0.25s;
  background-color: #5f5f5f;
  color: #ffffff;
  box-shadow: 0 2px 2px rgba(0, 0, 0, 0.2);
  cursor: pointer;
}

button:hover {
  border-color: #396cd8;
}

button:active {
  border-color: #396cd8;
  background-color: #e8e8e8;
}

/* アップロード先 URL の表示モーダル（HTTP） */
.overlay-uploaded-message {
  z-index: 3;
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

.content-uploaded-message {
  z-index: 4;
  width: 35%;
  padding: 1em;
  background: whitesmoke;
  border-radius: 10px;
}

.modal-h2 {
  border-bottom: solid 2px #acacac;
  text-align: center;
}

.input-text-zone {
  text-align: center;
}

.btn-zone {
  margin-top: 20px;
  display: flex;
  justify-content: space-between;
}

pre code {
  margin: 0;
  padding: 0;
  white-space: pre;
  border: none;
  background: transparent;
}

pre {
  background-color: #e6e6e6;
  color: black;
  border: 1px solid #5e5e5e;
  font-size: 13px;
  line-height: 19px;
  overflow: auto;
  padding: 6px 10px;
  border-radius: 3px;
}

pre code,
pre tt {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
  background-color: transparent;
  border: none;
}

.btn-img {
  border: none;
  box-shadow: none;
  width: 24px;
}

@media (orientation: portrait) {
  .overlay-uploaded-message {
    box-sizing: border-box;
    padding: 16px;
  }

  .content-uploaded-message {
    box-sizing: border-box;
    width: min(calc(100vw - 32px), 680px);
    max-height: calc(100dvh - 32px);
    overflow-y: auto;
    overflow-wrap: anywhere;
  }

  .content-uploaded-message .btn-zone {
    flex-wrap: wrap;
    gap: 12px;
  }
}
</style>
