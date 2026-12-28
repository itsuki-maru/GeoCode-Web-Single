<script setup lang="ts">
import { nextTick, ref, computed, watch, inject, onUnmounted } from "vue";
import type { Ref } from "vue";
import { AxiosError } from "axios";
import { useRouter } from "vue-router";
import type { MapObjectUpdatePayload, QueryForm, UploadProgressState } from "@/interface";
import { useMapAnalysisSearch } from "@/composables/useMapAnalysisSearch";
import { useAiAssistant } from "@/composables/useAiAssistant";
import { useApplicationFeatures } from "@/applicationFeatures";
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
import { authCheckUrl, getMasterLayerIdUrl, imageDeleteUrl, disableTokenUrl } from "@/router/urls";
import { baseUrl, assetsUrl } from "@/settingMobile";
import apiClient, { refreshAccessToken } from "@/axiosClient";
import { watchOfflineResume } from "@/utils/offline-resume";
import { useApplicationInitStore } from "@/stores/appInits";
import { isPDF, modelFormat, savedModelFormat } from "@/composables/useFileTypeCheck";
import type { ModelFormat } from "../../../template-scripts/src/media/model";
import ModelPreviewModal from "../../../template-scripts/src/media/ModelPreviewModal.vue";
import { getShapeCenter } from "@/composables/useShapeCenter";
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
import CommonFormsModal from "@/components/map-object/CommonFormsModal.vue";
import MapToolbar from "@/components/map/MapToolbar.vue";
import type { MapObjectData, ShapeData } from "@/interface";
import MapIframe from "@/components/map/MapIframe.vue";
import LiveLocationSharing from "@/components/location/LiveLocationSharing.vue";
import FullScreenMapModal from "@/components/map/FullScreenMapModal.vue";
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

// --- 初期化 ---
const appInitStore = useApplicationInitStore();
const features = useApplicationFeatures();
const allowedOriginsRef = ref(appInitStore.appInitData.allowOrigins);

const isShowAppHeader = inject("isShowAppHeader") as Ref<boolean>;
isShowAppHeader.value = false;
const showSplashScreen = inject<Ref<boolean>>("showSplashScreen", ref(false));

const isHttpsProtocol = ref(false);
const currentUrl = window.location.href;
const url = new URL(currentUrl);
if (url.protocol === "https:" || url.hostname === "localhost") {
  isHttpsProtocol.value = true;
}

const router = useRouter();

async function loginRedirect(): Promise<void> {
  authStore.logout();
  try {
    await apiClient.post(disableTokenUrl);
  } catch (error) {
    console.error(error);
  }
  router.push("/account/login");
}

// --- ストア初期化 ---
const authStore = useAuthStore();
let disposed = false;
const startupEpoch = authStore.identityEpoch;
const startupCurrent = () =>
  !disposed && authStore.isAuthenticated && authStore.identityEpoch === startupEpoch;
const imageStore = useImageStore();
imageStore.initList();
const layersStore = useLayersStore();
const layersInitialization = layersStore.initList({ isCurrent: startupCurrent });
const mapobjStore = useMapObjectStore();
const shapeStore = useShapeStore();
mapobjStore.clearMapObject();
shapeStore.clearShapeList();

const layerList = computed(() => layersStore.layersList);
const layerInputPolicies = computed(() =>
  Object.fromEntries([...layerList.value].map(([id, value]) => [id, !!value.restrict_free_text])),
);

// --- レイヤ管理 ---
const activeLayer = ref("");
const masterLayerId = ref("");
const srcUrl = ref("");
const pendingLayerMapUrl = ref<string | null>(null);
const isMapFrameLoading = ref(false);
const showProgressModal = ref(true);
const mapObjectQueryFormData = ref<QueryForm>({ query1: "", query2: "" });

let mapReloadSequence = 0;
let analysisScopeRevision = 0;
let mapReloadController: AbortController | null = null;
let mapDataRevision = 0;
let initializedAccountId = "";
let displayedLayerId = "";
let displayedMapUrl = "";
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
    initializedAccountId = "";
    displayedLayerId = "";
    displayedMapUrl = "";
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

const isMasterLayer = computed(() => activeLayer.value === masterLayerId.value);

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

const getMarker = (id: string): void => {
  const marker = mapobjStore.getById(id);
  if (!marker) return;
  const isMaster = activeLayer.value === masterLayerId.value;
  reloadMap(
    `${baseUrl}/map?marker_id=${marker.id}&latitude=${marker.latitude}&longitude=${marker.longitude}&layer=${activeLayer.value}&is_master=${isMaster}`,
  );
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
    externalServices: features.externalServices,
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

// --- モーダル状態管理 ---
const uploadProgressState = ref<UploadProgressState>({
  isOpen: false,
  phase: "preparing",
  percent: null,
  fileName: "",
  message: "",
});
const isMessageModal = ref(false);
const messageText = ref("");
const showFunctionContent = ref(false);
const isOpenToolbar = ref(false);
const commonFormsOpen = ref(false);
const isOpenEditModal = ref(false);
const selectedObjectId = ref("");
const selectedObjectType = ref<"marker" | "shape">("marker");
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
  mapObjectEditModalRef.value?.insertUploadedMarkdown(markdown);
}
const showImageListModal = ref(false);
const imagePreviewModal = ref(false);
const imagePreviewFilename = ref("");
const previewSelectedImageId = ref("");
const showImageDeleteCheckModal = ref(false);
const isNewLayerSetUpModal = ref(false);
const showLayerListModal = ref(false);
const isLayerNameSettingModal = ref(false);
const editActiveLayerName = ref("");
const editActiveLayerId = ref("");
const isDeleteLayerCheckModal = ref(false);
const deleteLayerNameRef = ref("");
const deleteActiveLayerId = ref("");
const isQRCodeGenModal = ref(false);
const shareStep = ref<"closed" | "list" | "settings" | "result">("closed");
const shareTarget = ref<SharedUrlSummary | null>(null);
const oneTimeUrl = ref("");
const oneTimeUuid = ref("");
const oneTimeExpiration = ref("");
const showPreviewImageFromIframe = ref(false);
const previewImageFromIframeSrc = ref("");

// アップロード完了モーダル
const isUploadedMessageModal = ref(false);
const uploadedUrl = ref("");
const uploadedUniqueFileName = ref("");

// --- メッセージ表示 ---
const showMessage = (message: string): void => {
  messageText.value = message;
  isMessageModal.value = true;
};

if (features.offline) {
  onUnmounted(
    watchOfflineResume(
      () =>
        !disposed &&
        !showProgressModal.value &&
        !isMapFrameLoading.value &&
        authStore.isAuthenticated &&
        !authStore.isTokenRotationPending &&
        !authStore.isReauthenticationPending &&
        initializedAccountId === authStore.accountId
          ? initializedAccountId
          : undefined,
      () => refreshAccessToken(),
      showMessage,
    ),
  );
}

const closeMessage = (): void => {
  isMessageModal.value = false;
  messageText.value = "";
};

// --- 機能画面 ---
const onOpenCloseFunctionModal = (): void => {
  showFunctionContent.value = !showFunctionContent.value;
};

// --- 地図オブジェクト編集 ---
const mapObjectEditModalRef = ref<InstanceType<typeof MapObjectEditModal> | null>(null);

const openEditModal = (type: "marker" | "shape", id: string): void => {
  selectedObjectType.value = type;
  selectedObjectId.value = id;
  isOpenEditModal.value = true;
};

const closeEditModal = (): void => {
  selectedObjectId.value = "";
  isOpenEditModal.value = false;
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

const handleDeleteMarker = async (id: string): Promise<void> => {
  const deleted = await mapobjStore.deleteMapObject(id);
  if (!deleted) {
    showMessage("マーカーを削除できませんでした。");
    return;
  }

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

// --- 画像管理 ---
const handleImageUploaded = (markdownLink: string, uniqueFileName: string): void => {
  if (isOpenEditModal.value) {
    const model = savedModelFormat(uniqueFileName);
    if (model) showImageUploadModal.value = false;
    mapObjectEditModalRef.value?.insertUploadedMarkdown(markdownLink);
    showMessage(
      model
        ? "3D空間のリンクを挿入しました。変更を保存すると反映されます。"
        : "アップロード完了。画像を挿入しました。",
    );
  } else {
    uploadedUrl.value = markdownLink;
    uploadedUniqueFileName.value = `${uniqueFileName}-uploaded`;
    isUploadedMessageModal.value = true;
  }
};

const handleUploadProgressChange = (progress: UploadProgressState): void => {
  uploadProgressState.value = progress;
};

const handleImagePreview = (filename: string, id: string): void => {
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
  previewSelectedImageId.value = id;
  imagePreviewModal.value = true;
};

const handleImageDeleteRequest = (id: string): void => {
  previewSelectedImageId.value = id;
  showImageDeleteCheckModal.value = true;
};

const handleImageDeleteConfirm = async (): Promise<void> => {
  if (previewSelectedImageId.value === "") {
    showImageDeleteCheckModal.value = false;
    return;
  }
  try {
    await apiClient.delete(imageDeleteUrl + `/${previewSelectedImageId.value}`);
    imageStore.deleteImage(previewSelectedImageId.value);
    showMessage("削除しました。");
  } catch (error) {
    if (apiClient.isAxiosError(error)) {
      const axiosError = error as AxiosError;
      if (axiosError.response) {
        const status = axiosError.response.status;
        switch (status) {
          case 400:
            showMessage(`${axiosError.response.data}`);
            break;
          case 401:
            if (isTokenRotationError(error)) {
              showMessage("画像を削除できませんでした。再試行してください。");
            } else {
              loginRedirect();
            }
            break;
          default:
            console.error(`An error occurred: ${status}`, axiosError.response.data);
        }
      }
    }
  }
  showImageDeleteCheckModal.value = false;
  imagePreviewModal.value = false;
  previewSelectedImageId.value = "";
};

const handleImageDeleteCancel = (): void => {
  showImageDeleteCheckModal.value = false;
  previewSelectedImageId.value = "";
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

// --- レイヤ管理 ---
const layerListModalRef = ref<InstanceType<typeof LayerListModal> | null>(null);

const openLayerListModal = (): void => {
  showLayerListModal.value = true;
  layerListModalRef.value?.handleOpen();
};

const handleLayerRename = (id: string, name: string): void => {
  editActiveLayerId.value = id;
  editActiveLayerName.value = name;
  isLayerNameSettingModal.value = true;
};

const handleLayerDelete = (id: string, name: string): void => {
  deleteActiveLayerId.value = id;
  deleteLayerNameRef.value = name;
  isDeleteLayerCheckModal.value = true;
};

const handleLayerDeleteConfirm = async (): Promise<void> => {
  if (deleteActiveLayerId.value === "") {
    showMessage("レイヤが選択されていません。");
    isDeleteLayerCheckModal.value = false;
    return;
  }
  const id = deleteActiveLayerId.value;
  const name = deleteLayerNameRef.value;
  isDeleteLayerCheckModal.value = false;
  deleteActiveLayerId.value = "";
  deleteLayerNameRef.value = "";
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
    showLayerListModal.value = false;
  }

  if (objectsSynchronized && layersSynchronized) {
    showMessage(`${name} を削除しました。`);
  } else {
    showMessage(`${name} は削除されましたが、画面の同期に失敗しました。再読み込みしてください。`);
  }
};

const handleLayerDeleteCancel = (): void => {
  isDeleteLayerCheckModal.value = false;
  deleteActiveLayerId.value = "";
  deleteLayerNameRef.value = "";
};

// --- ワンタイムURL ---
const openOnetimeSetting = (): void => {
  if (!features.sharing || shareStep.value !== "closed") return;
  shareStep.value = "list";
};

const editSharedUrl = (target: SharedUrlSummary | null): void => {
  if (target && !canUpdateSharedUrl(target, false)) return;
  shareTarget.value = target;
  shareStep.value = "settings";
};

const closeShareList = (): void => {
  shareStep.value = "closed";
  shareTarget.value = null;
};

const handleOnetimeGenerated = (
  generatedUrl: string,
  uuid: string,
  _updateUrl: boolean,
  expiration: string,
): void => {
  oneTimeUrl.value = generatedUrl;
  oneTimeUuid.value = uuid;
  oneTimeExpiration.value = expiration;
  shareStep.value = "result";
};

const handleOnetimeInvalidated = (): void => {
  shareStep.value = "list";
  oneTimeUrl.value = "";
  oneTimeUuid.value = "";
  oneTimeExpiration.value = "";
};

// --- iFrameプレビュー ---
const openMapModel = (format: ModelFormat, filename: string): void => {
  if (
    modelPreviewName.value ||
    showPreviewImageFromIframe.value ||
    imagePreviewModal.value ||
    showImageListModal.value ||
    showImageUploadModal.value ||
    isOpenEditModal.value ||
    shareStep.value !== "closed" ||
    isMessageModal.value ||
    savedModelFormat(filename) !== format
  )
    return;
  modelPreviewName.value = filename;
};

const handlePreviewImageFromIframe = (imageSrc: string): void => {
  if (modelPreviewName.value) return;
  if (showPreviewImageFromIframe.value) {
    showPreviewImageFromIframe.value = false;
    previewImageFromIframeSrc.value = imageSrc;
  } else {
    showPreviewImageFromIframe.value = true;
    previewImageFromIframeSrc.value = imageSrc;
  }
};

// --- ユーザー設定 ---
const userSettingModalRef = ref<{
  openCloseUserSettingModal: () => void;
  isUserPrivate: boolean | undefined;
} | null>(null);

const userPrivacySettingFunction = () => {
  userSettingModalRef.value?.openCloseUserSettingModal();
};

const userSettingsIcon = computed(() => {
  const isPrivate = userSettingModalRef.value?.isUserPrivate;
  return isPrivate === undefined ? "tool_24.png" : isPrivate ? "lock_24.png" : "lock_open_24.png";
});
async function syncTileOverlays(tiles: unknown[]): Promise<void> {
  const updated = await mapIframeRef.value?.updateTileOverlays(tiles);
  if (!updated) mapIframeRef.value?.reloadMapFrame();
}
</script>

<template>
  <!-- ツールバー -->
  <MapToolbar
    :activeLayer="activeLayer"
    :masterLayerId="masterLayerId"
    :layerList="layerList"
    :isMasterLayer="isMasterLayer"
    :isHttpsProtocol="isHttpsProtocol"
    :attributeSearchActive="
      !!mapobjStore.attributeSearch || !!mapobjStore.aiFilterTargets || coloringActive
    "
    @update:activeLayer="activeLayer = $event"
    @openFunction="onOpenCloseFunctionModal"
    @openToolbar="isOpenToolbar = !isOpenToolbar"
    @advancedSearch="openAdvancedSearch"
  />
  <LiveLocationSharing v-if="features.live" ref="liveLocationSharingRef" />
  <CommonFormsModal :isOpen="commonFormsOpen" @close="commonFormsOpen = false" />

  <!-- ツールバーボタン群 -->
  <transition>
    <div class="toolbar-area">
      <div id="function-btn-row" v-show="isOpenToolbar">
        <button @click="openFileUpload()" class="btn-function-image" title="ファイルの追加">
          <img
            :src="`${assetsUrl}smartphone_line24.png`"
            class="function-img"
            alt="smartphone_line24.png"
          />
        </button>
        <button @click="showImageListModal = true" class="btn-function-image" title="ファイル一覧">
          <img
            :src="`${assetsUrl}documents_line24.png`"
            class="function-img"
            alt="documents_line24.png"
          />
        </button>
        <button @click="isQRCodeGenModal = true" class="btn-function-image" title="QRコード生成">
          <img
            :src="`${assetsUrl}code_reader_line24.png`"
            class="function-img"
            alt="code_reader_line24.png"
          />
        </button>
        <a
          v-if="features.offline"
          href="/device"
          class="btn-function-image device-data"
          title="端末内データ"
          >端末内データ</a
        >
        <button
          v-if="features.sharing"
          @click="openOnetimeSetting()"
          class="btn-function-image"
          title="共有マップ一覧"
        >
          <img
            :src="`${assetsUrl}family_line24.png`"
            class="function-img"
            alt="family_line24.png"
          />
        </button>
        <button
          @click="isNewLayerSetUpModal = true"
          class="btn-function-image"
          title="新規レイヤの追加"
        >
          <img
            :src="`${assetsUrl}layer_add_combined_24.png`"
            class="function-img"
            alt="layer_add_combined_24.png"
          />
        </button>
        <button @click="openLayerListModal()" class="btn-function-image" title="レイヤ一覧">
          <img :src="`${assetsUrl}layer_add_24.png`" class="function-img" alt="layer_add_24.png" />
        </button>
        <button
          type="button"
          class="btn-function-image common-form-button"
          title="共通フォーム作成・管理"
          @click="commonFormsOpen = true"
        >
          <img :src="`${assetsUrl}form_24.png`" class="function-img" alt="共通フォーム作成・管理" />
        </button>
      </div>
    </div>
  </transition>

  <!-- 機能画面 (マーカー一覧) -->
  <transition>
    <div
      id="overlay-function"
      v-show="showFunctionContent"
      @click.self="showFunctionContent = false"
    >
      <div id="content-function" @click.stop>
        <div class="function-content">
          <div id="row-search-elm">
            <select class="select-elm" id="function-select-elm" v-model="activeLayer">
              <option v-for="[id, obj] in layerList" :key="id" :value="obj.id">
                {{ obj.name }}
              </option>
            </select>
            <div id="row-search-btn">
              <button @click="refreshDisplayedMap()" class="btn-search-image" title="リロード">
                <img
                  :src="`${assetsUrl}update_fill24.png`"
                  class="function-img"
                  alt="update_fill24.png"
                />
              </button>
              <button @click="loginRedirect()" class="btn-search-image" title="ログアウト">
                <img :src="`${assetsUrl}exit_24.png`" class="function-img" alt="exit_24.png" />
              </button>
              <button
                @click="userPrivacySettingFunction()"
                class="btn-search-image"
                title="ユーザー設定"
                aria-label="ユーザー設定"
              >
                <img :src="assetsUrl + userSettingsIcon" class="function-img" alt="" />
              </button>
            </div>
          </div>

          <MapObjectTable
            :active="showFunctionContent"
            :activeLayer="activeLayer"
            :mapObjectQueryFormData="mapObjectQueryFormData"
            @editObject="openEditModal"
            @focusObject="focusObject"
            @deleteMarker="handleDeleteMarker"
            @message="showMessage"
            @advancedSearch="openAdvancedSearch"
            :attributeSearchActive="
              !!mapobjStore.attributeSearch || !!mapobjStore.aiFilterTargets || coloringActive
            "
            @mapObjectSearch="handleMapObjectSearch"
            @update:mapObjectQueryFormData="mapObjectQueryFormData = $event"
          />
        </div>
        <button id="function-close-elm" @click="onOpenCloseFunctionModal">閉じる</button>
      </div>
    </div>
  </transition>

  <!-- 地図 -->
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
    @loginRedirect="loginRedirect"
    @previewImage="handlePreviewImageFromIframe"
    @previewSpz="openMapModel('spz', $event)"
    @previewGlb="openMapModel('glb', $event)"
    @userLocation="liveLocationSharingRef?.receivePosition($event)"
    @userLocationError="liveLocationSharingRef?.receiveError()"
  />

  <!-- 地図オブジェクト編集モーダル -->
  <MapObjectEditModal
    ref="mapObjectEditModalRef"
    :isOpen="isOpenEditModal"
    :targetType="selectedObjectType"
    :targetId="selectedObjectId"
    :isHttpsProtocol="isHttpsProtocol"
    @close="closeEditModal"
    @updated="handleMapObjectUpdated"
    @openImageUpload="openFileUpload()"
    @openModelUpload="openFileUpload(true)"
    @openImageList="showImageListModal = true"
    @message="showMessage"
  />

  <!-- レイヤ作成モーダル -->
  <LayerCreateModal
    @tilesChanged="syncTileOverlays"
    :isOpen="isNewLayerSetUpModal"
    @close="isNewLayerSetUpModal = false"
    @created="() => {}"
    @message="showMessage"
    @loginRedirect="loginRedirect"
  />

  <!-- レイヤ一覧モーダル -->
  <LayerListModal
    ref="layerListModalRef"
    :isOpen="showLayerListModal"
    :masterLayerId="masterLayerId"
    @close="showLayerListModal = false"
    @changeActiveLayer="(id) => (activeLayer = id)"
    @rename="handleLayerRename"
    @delete="handleLayerDelete"
    @message="showMessage"
  />

  <!-- レイヤ名変更モーダル -->
  <LayerRenameModal
    :isOpen="isLayerNameSettingModal"
    :layerId="editActiveLayerId"
    :currentName="editActiveLayerName"
    @close="isLayerNameSettingModal = false"
    @renamed="() => {}"
    @message="showMessage"
  />

  <!-- レイヤ削除確認モーダル -->
  <ConfirmModal
    :isOpen="isDeleteLayerCheckModal"
    title="削除の確認"
    :message="`本当に 『 ${deleteLayerNameRef} 』を削除しますか？`"
    @confirm="handleLayerDeleteConfirm"
    @cancel="handleLayerDeleteCancel"
  />

  <!-- 画像アップロードモーダル -->
  <ImageUploadModal
    :isOpen="showImageUploadModal"
    :modelMode="modelMode"
    :isEditingMapObject="isOpenEditModal"
    @close="showImageUploadModal = false"
    @uploaded="handleImageUploaded"
    @message="showMessage"
    @uploadProgressChange="handleUploadProgressChange"
  />

  <!-- アップロード完了モーダル -->
  <div id="overlay-uploaded-message" v-show="isUploadedMessageModal">
    <div id="content-uploaded-message">
      <h2 class="modal-h2">メッセージ</h2>
      <div class="input-text-zone" v-if="isHttpsProtocol">
        <p><strong>アップロード完了。</strong></p>
        <pre><code :id="uploadedUniqueFileName">{{ uploadedUrl }}</code></pre>
        <button id="link-copy-btn" @click="selectTextOrClipboardCopy(`${uploadedUniqueFileName}`)">
          リンクをコピー
        </button>
      </div>
      <div class="input-text-zone" v-else>
        <p>
          <strong>アップロード完了。<br />次のテキストリンクをコピーして使用してください。</strong>
        </p>
        <pre><code :id="uploadedUniqueFileName" @click="selectTextOrClipboardCopy(`${uploadedUniqueFileName}`)">{{ uploadedUrl }}</code></pre>
      </div>
      <div class="btn-close">
        <button
          id="message-close-btn"
          @click="
            isUploadedMessageModal = false;
            uploadedUrl = '';
            uploadedUniqueFileName = '';
          "
          class="btn-standard"
        >
          閉じる
        </button>
      </div>
    </div>
  </div>

  <!-- 画像一覧モーダル -->
  <ImageListModal
    :isOpen="showImageListModal"
    :isHttps="isHttpsProtocol"
    :isEditingMapObject="isOpenEditModal"
    @insert="insertFileLink"
    @close="showImageListModal = false"
    @preview="handleImagePreview"
    @delete="handleImageDeleteRequest"
    @message="showMessage"
  />

  <!-- 画像プレビューモーダル -->
  <ModelPreviewModal
    v-if="modelPreviewName"
    :key="modelPreviewName"
    :filename="modelPreviewName"
    :baseUrl="baseUrl"
    @close="modelPreviewName = ''"
  />

  <ImagePreviewModal
    :isOpen="imagePreviewModal"
    :imageSrc="imagePreviewFilename"
    :imageId="previewSelectedImageId"
    @close="imagePreviewModal = false"
    @deleteRequest="handleImageDeleteRequest"
  />

  <!-- 画像削除確認モーダル -->
  <ConfirmModal
    :isOpen="showImageDeleteCheckModal"
    title="削除の確認"
    message="本当にこのデータを削除しますか？"
    @confirm="handleImageDeleteConfirm"
    @cancel="handleImageDeleteCancel"
  />

  <!-- QRコード生成モーダル -->
  <QRCodeGeneratorModal
    :isOpen="isQRCodeGenModal"
    @close="isQRCodeGenModal = false"
    @message="showMessage"
  />

  <!-- ワンタイムURL設定モーダル -->
  <OnetimeListModal
    v-if="features.sharing"
    :isOpen="shareStep === 'list'"
    @create="editSharedUrl(null)"
    @edit="editSharedUrl"
    @close="closeShareList"
    @message="showMessage"
  />

  <OnetimeSettingModal
    v-if="features.sharing"
    :isOpen="shareStep === 'settings'"
    :target="shareTarget"
    :layerList="layerList"
    @close="shareStep = 'list'"
    @generated="handleOnetimeGenerated"
    @message="showMessage"
  />

  <!-- ワンタイムURL表示モーダル -->
  <OnetimeUrlModal
    v-if="features.sharing"
    :isOpen="shareStep === 'result'"
    :updated="Boolean(shareTarget)"
    :url="oneTimeUrl"
    :uuid="oneTimeUuid"
    :isHttps="isHttpsProtocol"
    :expiration="oneTimeExpiration"
    @close="shareStep = 'list'"
    @invalidated="handleOnetimeInvalidated"
    @message="showMessage"
  />

  <!-- ユーザー設定変更モーダル -->
  <UserPrivacySetting ref="userSettingModalRef" @message="showMessage" />

  <!-- メッセージモーダル -->
  <MessageModal :isOpen="isMessageModal" :message="messageText" @close="closeMessage" />

  <!-- プログレスモーダル -->
  <ProgressSpinner :isOpen="!showSplashScreen && (showProgressModal || isMapFrameLoading)" />
  <UploadProgressModal :isOpen="uploadProgressState.isOpen" :progress="uploadProgressState" />

  <!-- iFrameからの画像プレビュー -->
  <FullScreenMapModal
    :isOpen="showPreviewImageFromIframe"
    :imageSrc="previewImageFromIframeSrc"
    @close="
      showPreviewImageFromIframe = false;
      previewImageFromIframeSrc = '';
    "
  />
</template>

<style>
.v-enter-active,
.v-leave-active {
  transition: all 0.3s ease-in-out;
}

.v-enter-from,
.v-leave-to {
  opacity: 0;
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

.btn-standard {
  min-width: 90px;
}

.btn-primary {
  background-color: #173e92;
}

.btn-delete {
  background-color: #961414a6;
}

.toolbar-area {
  z-index: 1;
  position: fixed;
  text-align: center;
  top: 7px;
  right: 2%;
}

#function-btn-row {
  display: flex;
  gap: clamp(8px, 4vw, 30px);
  text-align: center;
  justify-content: center;
  position: fixed;
  bottom: 14%;
  left: 50%;
  width: 93%;
  transform: translateX(-50%);
  background-color: transparent;
  padding-top: 20px;
  padding-bottom: 20px;
  border-radius: 50px;
}

.btn-function-image {
  width: 55px;
  height: 40px;
  font-size: 16px;
  background: white;
  color: #000000;
  padding: 8px 5px;
  text-decoration: none;
  border: 1px;
  border-radius: 15px;
  transition: background-color 0.3s;
  text-align: center;
  box-shadow: 0 5px 3px rgba(0, 0, 0, 0.2);
}

.device-data {
  box-sizing: border-box;
  display: grid;
  place-items: center;
  padding: 0 4px;
  font-size: 12px;
  line-height: 1.2;
}

.function-img {
  border: none;
  box-shadow: none;
  width: 24px;
}

/* 機能モーダル */
#overlay-function {
  z-index: 2;
  position: fixed;
  top: 0;
  left: 0;
  height: 100%;
  width: 100%;
  background-color: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
}

#content-function {
  z-index: 3;
  height: 100%;
  width: 100%;
  padding: 1em;
  background: #ebebeb;
  overflow-y: scroll;
}

#function-close-elm {
  position: fixed;
  bottom: 3%;
  right: 3%;
  color: #fff;
  margin: 5px 5px 10px 5px;
}

#row-search-elm {
  display: flex;
  margin-bottom: 15px;
  width: 100%;
  justify-content: flex-start;
}

/* iPad mini（縦）~ 小型タブレット縦 */
@media (min-width: 768px) {
  #content-function {
    margin-left: 40%;
  }

  #row-search-elm {
    margin-top: 60px;
  }

  #form-area {
    max-width: 500px;
  }

  #content-message {
    width: 40%;
  }
}

/* スマートフォン */
@media (max-width: 767px) {
  #content-message {
    width: 70%;
  }

  #form-area {
    max-width: 100%; /* 画面幅にフィットさせる */
    padding: 15px; /* 余白を調整 */
  }

  input,
  textarea {
    font-size: 16px; /* モバイルでの操作性向上 */
  }

  #content-function {
    margin-left: 14px;
  }

  #row-search-elm {
    margin-top: 35px;
  }
}

#row-search-btn {
  margin-top: 10px;
  margin-right: 10px;
  margin-left: 5px;
}

#function-select-elm {
  border: #000000 solid 1px;
  margin-top: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 180px;
}

.select-elm {
  width: auto;
  height: 40px;
  font-size: 16px;
  background: white;
  color: #000000;
  padding: 8px 5px;
  text-decoration: none;
  border: 1px;
  border-radius: 15px;
  transition: background-color 0.3s;
  margin-right: 10px;
  margin-left: 5px;
  text-align: center;
}

.btn-search-image {
  width: 45px;
  height: 40px;
  font-size: 16px;
  background: white;
  color: #000000;
  padding: 8px 5px;
  text-decoration: none;
  border: 1px;
  border-radius: 15px;
  transition: background-color 0.3s;
  box-shadow: 0 5px 3px rgba(0, 0, 0, 0.2);
  margin-right: 10px;
  margin-left: 5px;
  text-align: center;
}

.input-text-zone {
  text-align: center;
}

.btn-close {
  margin-top: 20px;
  text-align: center;
  align-items: center;
}

.map-message-dialog > .preset-actions > .btn-close {
  margin-top: 0;
}

.modal-h2 {
  border-bottom: solid 2px #acacac;
  text-align: center;
}

/* アップロード完了モーダル */
#overlay-uploaded-message {
  z-index: 15;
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

#content-uploaded-message {
  z-index: 16;
  width: 85%;
  padding: 1em;
  background: whitesmoke;
  border-radius: 10px;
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

#link-copy-btn {
  width: 200px;
  background: rgb(27, 168, 161);
  height: 45px;
  font-size: 16px;
  color: #fff;
  padding: 10px 7px;
  text-decoration: none;
  border: 1px;
  border-radius: 8px;
  margin: 5px 5px 10px 5px;
}

table {
  width: 100%;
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
  font-size: 14px;
}
</style>
