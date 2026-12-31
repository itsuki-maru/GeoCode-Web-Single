// @ts-nocheck -- この統合境界では Leaflet プラグイン間の型定義に互換性がないため、型チェックを省略する。
import { evaluateMapAnalysis } from "./common/map-analysis";
import { createAiChat } from "../ai/chat";
import { createAiLauncher } from "../ai/launcher";
import {
  notifyAiSuggestionDataChanged,
  observeAiSuggestionDataChanges,
} from "../ai/suggestion-events";
import { aiFetchTransport, type AiExecutionResult } from "../ai/types";
import { intersectTargetMasks } from "../ai/map-state";
import { installAnswerColoring, type AnswerColoring } from "./answer-coloring";
import { createAdvancedMapSearchModal, attributeTransport } from "./common/advanced-map-search";
import { createOrdinaryPresetData } from "./common/ordinary-preset-data";
import { toV2PresetDraft } from "./common/answer-map-presets";
import { createTileOverlayManager } from "./common/tile-overlays";
import { createTileVisibilityStorage } from "./common/tile-visibility-storage";
import { createPopupContentRuntime } from "./common/popup-content";
import { createRouteSearch } from "./common/route-search";
import { refreshReadOnlySession } from "./common/map-refresh";
import { createLazyLayerObjects } from "./common/lazy-layer-objects";
import { getMapCacheHours, isMapCacheFresh } from "./common/map-cache-duration";
import { createParentLayerLoader } from "./common/parent-layer-loader";
import { createStandaloneLayerLoader } from "./common/standalone-layer-cache";
import { createShareMapSnapshot, resolveShareParentOrigin } from "./common/share-snapshot";
import { installReadOnlyFullscreenClose } from "./common/read-only-fullscreen-close";
import { createMapMessageDialog } from "./common/map-message-dialog";
import { createColorLegend } from "./common/color-legend";
import { openMapPrintPreview, READ_ONLY_MAP_PRINT_PATH } from "./common/map-print-host";
import type { PrintMapState } from "./common/print-state";
import { createReadOnlyPrintSnapshot } from "./print/read-only-print-snapshot";
import type { AnotherMapBootstrap, TemporaryMapBootstrap } from "./types";
import { readMapBootstrap } from "./bootstrap";
import { createAnswerVisibility } from "./answer-visibility";
import { createLayerBulkToggleControl, extractYouTubeId } from "./common/base";
import {
  createNestedTokenizer,
  isLocalhost,
  isPDF,
  isValidCoordinate,
  renderProgressiveMarkdown,
  renderIframe,
  setupDetailsLazyImages,
} from "./common/content";
import { installMapContentActions } from "./common/content-actions";
import { createMapModelPreview } from "./common/model-preview";
import { createTemporaryImagePreview } from "./common/temporary-image-preview";
import { installMjpegCameras } from "./common/mjpeg-camera";
import { createReadOnlyLayerGroupRuntime } from "./common/layer-groups";
import { installMapMarkdownExtensions } from "./common/markdown-extensions";
import { downloadMapContentFile, installMapMarkdownRenderer } from "./common/markdown-renderer";
import { sanitizeMapHtml } from "./common/markdown-sanitizer";
import { createReadOnlyMapRuntime } from "./common/map-runtime";
import { createMapUiVisibilityRuntime } from "./common/map-ui-visibility";
import { isValidMapView, loadLastMapView, observeMapView } from "./common/map-view-persistence";
import {
  enableMarkerIconFallback,
  escapeHtml,
  initializeUserLocation,
  markerOptionsForLayer,
} from "./common/marker";
import { createReadOnlyMarkerLayerControl, hydrateReadOnlyMarkers } from "./common/marker-layers";
import { installMarkerClustering } from "./common/marker-clustering";
import { installReadOnlyOverlayHandlers } from "./common/overlay-events";
import {
  addReadOnlyMapVisibilityControls,
  addReadOnlySearchControls,
} from "./common/page-controls";
import {
  createLayeredMarkerDisplayManager,
  createMapObjectSearchCoordinator,
  createMapSearchRuntime,
  filterMeasurementMarkersForBounds,
  getShapeRecords,
  matchesShapeSearch,
  matchesMarkerSearch,
  normalizeMarkerSearchText,
} from "./common/search";
import {
  createShapeRenderManager,
  getShapeGeometryInfo as getRecordGeometryInfo,
} from "./common/shape-renderer";
import { createShapeArrowRuntime } from "./common/shape-arrow";
import { createShapeLayerRuntime } from "./common/shape-layer";
import { createShapeMeasurementRuntime } from "./common/shape-measurement";
import { createMeasurementSelection } from "./common/measurement-selection";
import { makeSummaryDraggable } from "./common/draggable-summary";
import { createReadOnlyShapeMeasurementDisplayRuntime } from "./common/shape-measurement-display";
import {
  createShapeMemoRuntime,
  getShapeMemoFromGeoJson,
  normalizeShapeName,
} from "./common/shape-memo";
import { createReadOnlyShapeRestorationRuntime } from "./common/shape-restoration";
import { createShapeStyleCore } from "./common/shape-style";
import { createShapeViewportRuntime } from "./common/shape-viewport";
import { createMapStorage, loadSelectedTileServerId } from "./common/storage";
import {
  createMeasurementVisibilityControl,
  createTooltipVisibilityControl,
} from "./common/visibility-controls";

type ReadOnlyPageName =
  "map-anather" | "form-answer-map" | "temporary-map" | "temporary-map-mobile";

type DynamicRecord = Record<string, any>;

interface BrowserLibraries {
  L: DynamicRecord;
  filterXSS(html: string, options: unknown): string;
  marked: DynamicRecord;
}

const SHAPE_STYLE = {
  color: "#d94841",
  fillColor: "#d94841",
  fillOpacity: 0.16,
  weight: 5,
};
const MEASUREMENT_SEGMENT_LABEL_GROUP_SIZE = 2;

function getBrowserLibraries(): BrowserLibraries {
  const browserWindow = window as unknown as DynamicRecord;
  if (!browserWindow.L || !browserWindow.marked || !browserWindow.filterXSS) {
    throw new Error("Read-only map vendor libraries are unavailable");
  }
  return {
    L: browserWindow.L,
    filterXSS: browserWindow.filterXSS,
    marked: browserWindow.marked,
  };
}

function initializeCollapsibleLayerControl({
  L,
  layersControl,
  map,
  overlayCount,
}: DynamicRecord): void {
  if (overlayCount < 4) return;
  const container = layersControl.getContainer();
  const overlayContainer = container?.querySelector(".leaflet-control-layers-overlays");
  if (!container || !overlayContainer) return;

  const applyCollapsibleItems = (): number => {
    const items = Array.from(overlayContainer.querySelectorAll("label") as NodeListOf<HTMLElement>);
    items.forEach((item) => item.classList.remove("temporary-layer-control-collapsible-item"));
    items
      .slice(2)
      .forEach((item) => item.classList.add("temporary-layer-control-collapsible-item"));
    return items.length;
  };
  if (applyCollapsibleItems() < 4) return;

  container.classList.add("temporary-layer-control");
  const toggleButton = L.DomUtil.create(
    "button",
    "custom-control-button temporary-layer-control-toggle",
    container,
  ) as HTMLButtonElement;
  toggleButton.type = "button";
  const updateToggleState = (): void => {
    const collapsed = container.classList.contains("is-collapsed");
    toggleButton.textContent = collapsed ? "すべて表示" : "折り畳む";
    toggleButton.setAttribute("aria-expanded", String(!collapsed));
  };
  L.DomEvent.on(toggleButton, "click", (event: Event) => {
    L.DomEvent.stop(event);
    applyCollapsibleItems();
    container.classList.toggle("is-collapsed");
    updateToggleState();
  });
  map.on("overlayadd overlayremove", () => setTimeout(applyCollapsibleItems, 0));
  L.DomEvent.disableClickPropagation(container);
  L.DomEvent.disableScrollPropagation?.(container);
  updateToggleState();
}

function enableFullscreenControlScroll(map: DynamicRecord) {
  const container: HTMLElement = map.getContainer();
  const controls = container.querySelector<HTMLElement>(".leaflet-top.leaflet-left");
  if (!controls) return;
  const isScrollable = () => controls.scrollHeight > controls.clientHeight;

  // Leaflet はボタンの隙間を地図に通す。スクロールバーの上だけ操作欄でドラッグを受ける。
  const updateScrollbar = (event: PointerEvent) => {
    if (event.buttons) return;
    const { left, right, top, bottom } = controls.getBoundingClientRect();
    const onScrollbar =
      event.clientX >= left + controls.clientWidth &&
      event.clientX < right &&
      event.clientY >= top &&
      event.clientY < bottom &&
      isScrollable();
    controls.style.pointerEvents = onScrollbar ? "auto" : "";
  };
  const onWheel = (event: WheelEvent) => {
    if (isScrollable()) event.stopPropagation();
  };
  container.addEventListener("pointermove", updateScrollbar, true);
  controls.addEventListener("wheel", onWheel, { passive: true });
  map.once("unload", () => {
    container.removeEventListener("pointermove", updateScrollbar, true);
    controls.removeEventListener("wheel", onWheel);
  });
}

export function initializeReadOnlyMapPage(
  expectedPage: ReadOnlyPageName,
  printState?: PrintMapState,
  snapshotBootstrap?: AnotherMapBootstrap | TemporaryMapBootstrap,
) {
  const bootstrap = snapshotBootstrap ?? readMapBootstrap();
  if (bootstrap.page !== expectedPage) {
    throw new Error(`Unexpected map bootstrap page: ${bootstrap.page}`);
  }
  if (bootstrap.page === "map" || bootstrap.page === "map-mobile") {
    throw new Error("Editable map bootstrap is not supported");
  }

  const { L, filterXSS, marked } = getBrowserLibraries();
  const isAnother = expectedPage === "map-anather" || expectedPage === "form-answer-map";
  const isSnapshotPrint = Boolean(snapshotBootstrap);
  const isPrint = (isAnother || isSnapshotPrint) && Boolean(printState);
  const isAnswerPreview =
    expectedPage === "form-answer-map" || (isAnother && Boolean(bootstrap.answerPreview));
  // 印刷元の絞り込みは、共通フォームの登録フィルターや凡例フィルターとは独立している。
  const usesPrintTargetIds = isPrint && !isAnswerPreview;
  const printMarkerIds =
    usesPrintTargetIds && Array.isArray(printState?.markerIds)
      ? new Set(printState.markerIds)
      : null;
  const printShapeIds =
    usesPrintTargetIds && Array.isArray(printState?.shapeIds) ? new Set(printState.shapeIds) : null;
  const answerVisibility = createAnswerVisibility(() => {
    layeredMarkerDisplay.rebuildVisibleMarkers();
    layeredShapeDisplay.rebuildVisibleShapes();
    groups.syncAllShapeGroupsVisibility();
    map.fire("answerfilterchange");
    refreshColorLegend?.();
  });
  const persistSettings = isAnother && !isPrint && !isAnswerPreview;
  const isMobileAnswerMap =
    expectedPage === "form-answer-map" &&
    !isPrint &&
    new URLSearchParams(window.location.search).get("map_ui") === "mobile";
  const isMobile = expectedPage === "temporary-map-mobile" || isMobileAnswerMap;
  document.documentElement.dataset.mode = isMobile ? "mobile" : "desktop";
  if (isMobileAnswerMap) document.body.classList.add("map-mobile-controls");
  const isTemporary = !isAnother;
  const temporaryBootstrap = isTemporary
    ? (bootstrap as Extract<typeof bootstrap, { page: "temporary-map" | "temporary-map-mobile" }>)
    : null;
  const sharedSnapshot = temporaryBootstrap?.shareSnapshot || null;
  const hasCapturedView = Boolean(sharedSnapshot || isSnapshotPrint);
  const initialState = printState ?? sharedSnapshot?.state;
  const tileServers = sharedSnapshot?.tileServers ?? bootstrap.tileServers;
  const { fallbackTileServerId } = bootstrap;
  const layers = bootstrap.layers;
  const markerRecords = bootstrap.markers;
  const shapeRecords = bootstrap.shapes;

  const storage = createMapStorage(tileServers, {
    fallbackTileServerId,
    getStorage:
      isAnswerPreview || hasCapturedView
        ? () => ({ getItem: () => null, setItem: () => {} }) as Storage
        : undefined,
  });
  const shapeStyle = createShapeStyleCore(() => SHAPE_STYLE);
  const shapeArrow = createShapeArrowRuntime({
    getDefaultStyle: () => SHAPE_STYLE,
    normalizeShapeArrowType: shapeStyle.normalizeShapeArrowType,
    normalizeShapeColor: shapeStyle.normalizeShapeColor,
    normalizeShapeWeight: shapeStyle.normalizeShapeWeight,
  });
  const viewport = createShapeViewportRuntime();

  installMapMarkdownExtensions({
    createNestedTokenizer: (type) =>
      createNestedTokenizer(type, {
        renderDeferredBody: (text, links) =>
          renderProgressiveMarkdown(
            text,
            (html) => renderIframe(sanitizeMapHtml(html, filterXSS, xssOptions)),
            links,
          ),
      }),
    extractYouTubeId,
    marked,
  });
  const xssOptions = installMapMarkdownRenderer({
    printing: isPrint,
    enablePwaDownloads: isAnother && !isSnapshotPrint,
    imageMode: isMobileAnswerMap ? "html-preview" : "direct-preview",
    isLocalhost,
    isPdf: isPDF,
    marked,
  });
  const renderContentMarkdown = (markdown, links) =>
    renderProgressiveMarkdown(
      markdown,
      (html) => renderIframe(sanitizeMapHtml(html, filterXSS, xssOptions)),
      links,
    );

  let registerHideableMapControl: ((control: object) => void) | undefined;
  let MapUiVisibilityToggleControl: (new () => object) | undefined;
  if (isMobile) {
    const mobileUi = createMapUiVisibilityRuntime({
      initialHidden: temporaryBootstrap?.isMapUiHidden ?? false,
      hideButtonLabel: isMobileAnswerMap ? "機能を非表示" : undefined,
      togglePosition: isMobileAnswerMap ? "topleft" : undefined,
      leaflet: L,
    });
    registerHideableMapControl = mobileUi.registerHideableMapControl;
    MapUiVisibilityToggleControl = mobileUi.MapUiVisibilityToggleControl;
  }

  const lastMapView = isAnother && !isAnswerPreview && !isSnapshotPrint ? loadLastMapView() : null;
  const answerMapView =
    isAnswerPreview && isValidMapView(bootstrap.answerPreview?.initialView)
      ? bootstrap.answerPreview.initialView
      : null;
  const initialView =
    initialState?.view ??
    answerMapView ??
    (isAnother ? (lastMapView ?? bootstrap.initialView) : temporaryBootstrap!.initialView);
  const initialTileServerId =
    initialState?.tileServerId ??
    (isAnother ? loadSelectedTileServerId(tileServers, { fallbackTileServerId }) : undefined);
  let basemapMessages: ReturnType<typeof createMapMessageDialog> | undefined;
  const mapRuntime = createReadOnlyMapRuntime({
    initialTileServerId,
    fallbackTileServerId,
    center: [initialView.latitude, initialView.longitude],
    escapeHtml,
    leaflet: L,
    onTileControlAdded: registerHideableMapControl,
    saveSelectedTileServerId: storage.saveSelectedTileServerId,
    onBasemapError: () => {
      basemapMessages ??= createMapMessageDialog({ desktop: !isMobile });
      basemapMessages.show(
        "背景地図を表示できませんでした。前の背景地図を表示しています。時間をおいて再試行してください。",
        "背景地図の読み込みエラー",
      );
    },
    tileServers,
    zoom: initialView.zoom,
  });
  const map = mapRuntime.map as DynamicRecord;
  const basemapController = mapRuntime.basemapController;
  let mapDisposed = false;
  map.once("unload", () => {
    mapDisposed = true;
    basemapMessages?.dispose();
  });
  const fullScreenMap = bootstrap.page === "map-anather" && !isAnswerPreview && !isPrint;
  const routeSearch = fullScreenMap
    ? createRouteSearch({
        map,
        leaflet: L,
        basemap: () => basemapController.getState(),
        osrmModes: bootstrap.osrmModes,
      })
    : undefined;
  const popupContent = !isSnapshotPrint
    ? createPopupContentRuntime({
        map,
        routeSearch,
        showGoogleMapLink: fullScreenMap || isTemporary,
        getMarkerRecord: (id) => markerRecords[id],
        desktopHeightLimit: fullScreenMap ? "marker" : isTemporary && !isMobile ? "all" : undefined,
        sanitizeHtml: (html) => sanitizeMapHtml(html, filterXSS, xssOptions),
        analysis: bootstrap.popupAnalysis,
        renderMarkdown: renderContentMarkdown,
        setupImages: setupDetailsLazyImages,
        snapshot: isAnswerPreview ? bootstrap.popupBodies || {} : undefined,
        answerMap: isAnswerPreview,
        loadBody: isAnother
          ? async (kind, id) => {
              let response = await fetch(`/${kind}/${id}/form/body`, {
                credentials: "same-origin",
                cache: "no-store",
              });
              if (response.status === 401 && (await refreshReadOnlySession()))
                response = await fetch(`/${kind}/${id}/form/body`, {
                  credentials: "same-origin",
                  cache: "no-store",
                });
              if (!response.ok) throw Error("Popup request failed");
              return response.json();
            }
          : undefined,
      })
    : undefined;
  if (isMobileAnswerMap) map.addControl(new MapUiVisibilityToggleControl!());
  if (!isPrint) installMjpegCameras(map);
  if (persistSettings) observeMapView(map);

  let isTooltipVisible = false;
  let isMeasurementVisible = false;
  let isMeasurementSegmentMerged = false;
  let shapeNameLabelManager: DynamicRecord | null = null;
  let shapeMeasurementManager: DynamicRecord | null = null;
  let layeredMarkerDisplay: DynamicRecord;
  const clusterGroups: DynamicRecord = {};
  const layerVisibilityGroups: DynamicRecord = {};
  const getSelectedLayerIds = () =>
    Object.keys(layerVisibilityGroups).filter((id) => map.hasLayer(layerVisibilityGroups[id]));
  const shapeGroups: DynamicRecord = {};
  const shapeLayers: DynamicRecord = {};
  let shapeRenderer: ReturnType<typeof createShapeRenderManager>;
  let shapeRenderStatus: HTMLElement | null = null;
  let shapeSearchQuery = initialState?.objectQuery || "";
  let coloringController;
  let manualMapColoring = null;
  let aiMapColoring = null;
  let aiForPresets: ReturnType<typeof createAiChat> | undefined;
  const applyManualMapColoring = (value) => {
    coloringController.apply(aiMapColoring ?? value);
    manualMapColoring = value;
  };
  let refreshColorLegend: (() => void) | undefined;
  let colorSpecification = null;
  let appliedAttributeSearch = null;
  let refreshAdvancedSearchButton = () => {};
  let analysisRevision = 0;
  let advancedSearch;
  let advancedSearchAccountInvalid = false;
  let accountMessages: ReturnType<typeof createMapMessageDialog> | undefined;
  const accountMessage = "ログイン中のアカウントが変わりました。画面を再読み込みしてください。";
  const invalidateAdvancedSearchAccount = () => {
    if (advancedSearchAccountInvalid) return;
    advancedSearchAccountInvalid = true;
    advancedSearch?.close();
    if (!mapDisposed) {
      if (!accountMessages) {
        accountMessages = createMapMessageDialog({ desktop: !isMobile });
        map.once("unload", () => accountMessages?.dispose());
      }
      accountMessages.show(accountMessage, "アカウントの変更");
    }
  };
  const accountBoundAttributeTransport = async (path, body, signal, method) => {
    if (advancedSearchAccountInvalid) throw Error(accountMessage);
    try {
      const result = await attributeTransport(
        path,
        body,
        signal,
        method,
        path.startsWith("/form-answers/map-presets")
          ? (bootstrap.tileVisibilityAccountId ?? "")
          : undefined,
      );
      if (advancedSearchAccountInvalid) throw Error(accountMessage);
      return result;
    } catch (error) {
      if (error instanceof Error && error.message === "ai_account_changed")
        invalidateAdvancedSearchAccount();
      throw error;
    }
  };
  let presetRevision = 0;
  const presetKey = () =>
    JSON.stringify([
      bootstrap.tileVisibilityAccountId,
      advancedSearchAccountInvalid,
      getSelectedLayerIds(),
      presetRevision,
    ]);
  const getPresetData = createOrdinaryPresetData(
    // 選択レイヤーが多数でも、送信する地物IDで取得範囲を厳密に限定する。
    accountBoundAttributeTransport,
    presetKey,
    () => null,
    () => {
      const layers = new Set(getSelectedLayerIds());
      return [
        ...Object.values(markerRecords)
          .filter((record) => layers.has(record.layer_id))
          .map((record) => ({
            key: `marker:${record.id}`,
            name: record.marker_name || "",
            detail: record.detail || "",
          })),
        ...getShapeRecords(shapeRecords)
          .filter((record) => layers.has(record.layer_id))
          .map((record) => ({
            key: `shape:${record.id}`,
            name: record.name || "",
            detail: getShapeMemoFromGeoJson(record.geojson),
          })),
      ];
    },
  );
  const shapeSearchMatches = new WeakMap<object, { query: string; result: boolean }>();
  const shapeCreatedListeners = new Set<(layer: any, record: any) => void>();
  const shapeEvictedListeners = new Set<(layer: any, record: any) => void>();
  const markers: DynamicRecord = {};
  const layerNames: Record<string, string> = {};
  const clusteringAllowed = hasCapturedView
    ? initialState.clusteringAllowed !== false
    : !isAnother || (bootstrap.isCluster !== false && printState?.clusteringAllowed !== false);
  const visibleMarkerGroup = clusteringAllowed ? L.markerClusterGroup() : L.featureGroup();
  if (initialState?.markersVisible ?? (isTemporary || storage.getInitialMarkerVisibility()))
    visibleMarkerGroup.addTo(map);
  const drawnShapesGroup = isAnother ? L.featureGroup() : undefined;
  const shapeVisibilityLayer = L.layerGroup();
  if (initialState?.shapesVisible ?? (isTemporary || storage.getInitialShapeLayerVisibility())) {
    shapeVisibilityLayer.addTo(map);
  }
  const shapeNameVisibilityLayer = L.layerGroup();
  if (initialState?.shapeNamesVisible ?? (isAnother && storage.getInitialShapeNameVisibility())) {
    shapeNameVisibilityLayer.addTo(map);
  }

  const measurement = createShapeMeasurementRuntime({
    escapeHtml,
    flattenShapeLatLngs: (value) => measurementDisplay.flattenShapeLatLngs(value),
    getDefaultShapeColor: () => SHAPE_STYLE.color,
    getLeaflet: () => L,
    getMap: () => map,
    getSegmentLabelGroupSize: () => MEASUREMENT_SEGMENT_LABEL_GROUP_SIZE,
    normalizeShapeColor: shapeStyle.normalizeShapeColor,
  });
  const shapeLayer = createShapeLayerRuntime({
    bindShapeArrowStyle: shapeArrow.bindShapeArrowStyle,
    getCircleRadiusFromGeoJson: measurement.getCircleRadiusFromGeoJson,
    getLeaflet: () => L,
    getMap: () => map,
    getTooltipVisible: () => isTooltipVisible,
    setTooltipVisible: (visible) => {
      isTooltipVisible = visible;
    },
  });
  const memo = createShapeMemoRuntime({
    renderPopup: popupContent
      ? (layer) =>
          popupContent.render({
            kind: "shape",
            id: layer.shapeId,
            name: layer.shapeName || "",
            body: layer.shapeMemo || "",
          })
      : undefined,
    onShapeClick: (layer, event) => selection.select(layer, event),
    escapeHtml,
    getLeaflet: () => L,
    getMap: () => map,
    renderIframe,
    renderMarkdown: renderContentMarkdown,
    sanitizeHtml: (html) => sanitizeMapHtml(html, filterXSS, xssOptions),
    setupDetailsLazyImages: (root) => setupDetailsLazyImages(root, renderContentMarkdown),
  });
  // 印刷とフォーム登録地図では通常リンクを維持し、自動起動は行わない。
  const previewModel =
    isPrint || isSnapshotPrint || isAnswerPreview
      ? undefined
      : createMapModelPreview(
          map,
          isTemporary
            ? undefined
            : () =>
                resolveShareParentOrigin(
                  document.referrer,
                  location.origin,
                  bootstrap.shareParentOrigins,
                ),
          !isMobile,
        );
  if (!isSnapshotPrint) {
    // 一時共有地図は親の Vue 画面がないため、地図と同じページで画像を開く。
    const imagePreview = isTemporary ? createTemporaryImagePreview(() => map.stop()) : undefined;
    const removeContentActions = installMapContentActions({
      previewModel,
      downloadFile: isAnother ? downloadMapContentFile : undefined,
      previewImage:
        imagePreview?.open ??
        ((path) => window.parent.postMessage({ message: path, type: "callParentFunction" }, "*")),
    });
    map.once("unload", () => {
      removeContentActions();
      imagePreview?.dispose();
    });
  }

  const groups = createReadOnlyLayerGroupRuntime({
    clusterGroups,
    drawnShapesGroup,
    getLayeredMarkerDisplay: () => layeredMarkerDisplay,
    getMeasurementVisible: () => isMeasurementVisible,
    getShapeMeasurementManager: () => shapeMeasurementManager,
    layerVisibilityGroups,
    leaflet: L,
    map,
    setMeasurementMarkerVisibility: measurement.setMeasurementMarkerVisibility,
    shapeGroups,
    shapeVisibilityLayer,
  });
  const measurementDisplay = createReadOnlyShapeMeasurementDisplayRuntime({
    ...measurement,
    ensureShapeGroup: groups.ensureShapeGroup,
    filterMeasurementMarkersForBounds,
    getMeasurementSegmentMerged: () => isMeasurementSegmentMerged,
    getMeasurementVisible: () => isMeasurementVisible,
    getShapeMeasurementManager: () => shapeMeasurementManager,
    map,
  });
  const selection = createMeasurementSelection({
    getEnabled: () => isMeasurementVisible,
    isVisible: (layer) => isShapeLogicallyVisible(layer.shapeId),
    measure: (layer) => {
      if (layer.shapeType === "polyline")
        return { area: 0, distance: measurement.measurePolyline(layer).totalDistance };
      if (layer.shapeType === "circle")
        return { area: measurement.measureCircle(layer).area, distance: 0 };
      const value = measurementDisplay.measurePolygon(layer);
      return { area: value.area, distance: value.perimeter };
    },
    formatArea: measurement.formatArea,
    formatDistance: measurement.formatDistance,
    refresh: () => {
      shapeMeasurementManager?.scheduleRefresh();
      map.fire("measurementselectionchange");
    },
    closePopup: () => map.closePopup(),
    stopEvent: (event) => {
      const original = event?.originalEvent || event;
      if (original) L.DomEvent.stop(original);
    },
  });
  const restoration = createReadOnlyShapeRestorationRuntime({
    attachShapeMemoPopup: memo.attachShapeMemoPopup,
    attachShapeMemoTooltipOpen: memo.attachShapeMemoTooltipOpen,
    bindPolylineHoverHighlight: shapeArrow.bindPolylineHoverHighlight,
    createLeafletShapeLayer: (...args) => {
      if (!isAnswerPreview) return shapeLayer.createLeafletShapeLayer(...args);
      try {
        return shapeLayer.createLeafletShapeLayer(...args);
      } catch {
        return null;
      }
    },
    escapeHtml,
    getDefaultShapeColor: () => SHAPE_STYLE.color,
    getShapeMemoFromGeoJson,
    getShapeNameLabelManager: () => shapeNameLabelManager,
    getShapeRecords,
    getShapeStyleFromGeoJson: shapeStyle.getShapeStyleFromGeoJson,
    labelAppearance: isAnother || sharedSnapshot ? "pill" : "plain",
    normalizeShapeColor: shapeStyle.normalizeShapeColor,
    normalizeShapeName,
  });
  const searchRuntime = createMapSearchRuntime({
    getMap: () => map,
    getMeasurementSegmentMerged: () => isMeasurementSegmentMerged,
    getMeasurementVisible: () => isMeasurementVisible,
    isValidCoordinate,
    refreshAllShapeMeasurementMarkers: () => measurementDisplay.refreshAllShapeMeasurementMarkers(),
    setMeasurementSegmentMerged: (value) => {
      isMeasurementSegmentMerged = value;
    },
  });

  // 地図オブジェクトの取得を待たず、メタデータから選択欄を作成する。
  if (isAnother || hasCapturedView) Object.keys(layers).forEach(groups.createMarkerGroupForLayer);
  const hydrateMarkers = (records) =>
    hydrateReadOnlyMarkers({
      previewModel,
      renderPopup: popupContent
        ? (record) =>
            popupContent.render({
              kind: "marker",
              id: String(record.id),
              name: record.marker_name || "",
              body: record.detail || "",
            })
        : undefined,
      onMarkerCreated:
        isAnother || hasCapturedView
          ? (marker, record) => {
              coloringController?.refreshTarget(`marker:${record.id}`, marker);
              marker.on("add", () => {
                if (isTooltipVisible) marker.openTooltip?.();
              });
            }
          : undefined,
      clusterGroups,
      createMarkerGroupForLayer: groups.createMarkerGroupForLayer,
      enableMarkerIconFallback: isTemporary ? enableMarkerIconFallback : undefined,
      escapeHtml,
      initialLayersVisible: isAnswerPreview || (!hasCapturedView && temporaryBootstrap?.isChecked),
      layerNames,
      layerRecords: layers,
      layerVisibilityGroups,
      leaflet: L,
      map,
      markerOptionsForLayer,
      markerRecords: records,
      markers,
      parseMarkdown: renderContentMarkdown,
      renderIframe,
      sanitizeHtml: (html) => sanitizeMapHtml(html, filterXSS, xssOptions),
      setupDetailsLazyImages: (root) => setupDetailsLazyImages(root, renderContentMarkdown),
      shapeRecords,
    });
  hydrateMarkers(markerRecords);

  if (initialState) {
    for (const [id, group] of Object.entries(layerVisibilityGroups)) {
      if (initialState.layerIds === null || initialState.layerIds.includes(id)) group.addTo(map);
    }
  }

  // 表示設定・検索・登録条件は描画済みオブジェクトの有無とは独立して判定する。
  const matchesCurrentShapeSearch = (record) => {
    if (!shapeSearchQuery) return true;
    const cached = shapeSearchMatches.get(record);
    if (cached?.query === shapeSearchQuery) return cached.result;
    const result = matchesShapeSearch(record, shapeSearchQuery);
    shapeSearchMatches.set(record, { query: shapeSearchQuery, result });
    return result;
  };
  let attributeTargetMask = null;
  let aiTargetMask = null;
  const snapshotMapAnalysis = () => ({
    attributeTargetMask,
    aiTargetMask,
    manualMapColoring,
    aiMapColoring,
    appliedAttributeSearch,
    colorSpecification,
  });
  const refreshMapAnalysisDisplay = () => {
    coloringController.apply(aiMapColoring ?? manualMapColoring);
    layeredMarkerDisplay.rebuildVisibleMarkers();
    layeredShapeDisplay.rebuildVisibleShapes();
    groups.syncAllShapeGroupsVisibility();
    shapeNameLabelManager?.scheduleRefresh();
    shapeMeasurementManager?.scheduleRefresh();
    refreshColorLegend?.();
    refreshAdvancedSearchButton();
  };
  const restoreMapAnalysis = (state) => {
    ({
      attributeTargetMask,
      aiTargetMask,
      manualMapColoring,
      aiMapColoring,
      appliedAttributeSearch,
      colorSpecification,
    } = state);
    ++analysisRevision;
    refreshMapAnalysisDisplay();
  };
  const isShapeRecordVisible = (record) =>
    map.hasLayer(shapeVisibilityLayer) &&
    layeredMarkerDisplay.isLayerVisible(record.layer_id) &&
    (!printShapeIds || printShapeIds.has(String(record.id))) &&
    answerVisibility.allows(`shape:${record.id}`) &&
    (!aiTargetMask || aiTargetMask.has(`shape:${record.id}`)) &&
    (!attributeTargetMask || attributeTargetMask.has(`shape:${record.id}`)) &&
    matchesCurrentShapeSearch(record);
  const isShapeLogicallyVisible = (id) => {
    const record = shapeRenderer?.getRecord(id);
    return Boolean(record && shapeRenderer.isRenderable(id) && isShapeRecordVisible(record));
  };
  const hasSharedShapes = getShapeRecords(shapeRecords).some((record) =>
    Boolean(getRecordGeometryInfo(record)),
  );
  const isMarkerRecordAllowed = (record) =>
    (!printMarkerIds || printMarkerIds.has(String(record.id))) &&
    matchesMarkerSearch(record, printState?.objectQuery || "") &&
    answerVisibility.allows(`marker:${record.id}`) &&
    (!aiTargetMask || aiTargetMask.has(`marker:${record.id}`)) &&
    (!attributeTargetMask || attributeTargetMask.has(`marker:${record.id}`));

  // 共有・印刷・凡例は、画面内の描画結果ではなく同じレコードの表示条件を使う。
  const getVisibleObjectKeys = (assignments?: AnswerColoring["targets"]): Set<string> => {
    const targets = new Set<string>();
    if (map.hasLayer(visibleMarkerGroup)) {
      for (const record of Object.values(markerRecords)) {
        const key = `marker:${record.id}`;
        if (
          (!assignments || Object.hasOwn(assignments, key)) &&
          layeredMarkerDisplay.isLayerVisible(record.layer_id) &&
          isMarkerRecordAllowed(record) &&
          matchesMarkerSearch(record, shapeSearchQuery)
        )
          targets.add(key);
      }
    }
    for (const record of getShapeRecords(shapeRecords)) {
      const key = `shape:${record.id}`;
      if (
        (!assignments || Object.hasOwn(assignments, key)) &&
        isShapeRecordVisible(record) &&
        shapeRenderer.getGeometryInfo(record.id)
      )
        targets.add(key);
    }
    return targets;
  };

  const markerLayerControl = createReadOnlyMarkerLayerControl({
    formatLayerName: isAnother
      ? (id, name) =>
          `<span data-layer-load-id="${escapeHtml(id)}">${name}<span class="layer-object-load-state" role="status" aria-live="polite"></span></span>`
      : undefined,
    clusterGroups,
    createLayeredMarkerDisplayManager: (options) =>
      createLayeredMarkerDisplayManager({
        ...options,
        isRecordAllowed: isMarkerRecordAllowed,
      }),
    escapeHtml,
    layerNames,
    layerVisibilityGroups,
    leaflet: L,
    map,
    markerRecords,
    markers,
    skipUnnamedLayers: isTemporary,
    visibleMarkerGroup,
  });
  layeredMarkerDisplay = markerLayerControl.layeredMarkerDisplay;
  if (isMobile) registerHideableMapControl!(markerLayerControl.layersControl);
  if (isTemporary && !hasCapturedView && hasSharedShapes) shapeNameVisibilityLayer.addTo(map);

  shapeNameLabelManager = viewport.createViewportShapeLabelManager({
    bindLabel: restoration.bindShapeNameLabelTooltip,
    enabled: map.hasLayer(shapeNameVisibilityLayer),
    getLabelLatLng: (layer) => measurementDisplay.getShapeLabelLatLng(layer),
    getLayers: () => Object.values(shapeLayers),
    map,
    shouldBind: (layer) => Boolean(normalizeShapeName(layer.shapeName)),
  });
  shapeNameLabelManager.refresh();
  shapeMeasurementManager = viewport.createViewportShapeMeasurementManager({
    isLayerVisible: (layer) => map.hasLayer(layer) && selection.includes(layer),
    attachMarkers: (layer, viewportBounds) =>
      measurementDisplay.attachShapeMeasurementMarkers(
        layer,
        (layer as DynamicRecord).layerId,
        viewportBounds,
      ),
    getLayers: () => Object.values(shapeLayers),
    map,
    removeMarkers: measurementDisplay.removeShapeMeasurementMarkers,
  });
  map.on("unload", () => {
    shapeNameLabelManager?.destroy();
    shapeMeasurementManager?.destroy();
  });
  shapeRenderer = createShapeRenderManager({
    map,
    records: getShapeRecords(shapeRecords),
    // 印刷・PDFも通常地図と同じ縮尺別のサイズ省略を使う。
    isRecordVisible: isShapeRecordVisible,
    isPinned: (_id, layer) =>
      Boolean(layer && (selection.includes(layer) || memo.isShapePopupOpen(layer))),
    createLayer: (record) =>
      restoration.restoreShape(record, {
        applyShapeStyle: isAnother || Boolean(sharedSnapshot),
        bindPolylineHover: !isMobile,
        restoreShapeStyleOnHover: isAnother || Boolean(sharedSnapshot),
        shapeLayers,
      }),
    addLayer: (layer, record) => {
      groups.addShapeLayerToManagedGroups(layer, record.layer_id);
      // 新しいグループだけを地図へ加え、追加のたびに全図形を走査しない。
      const group = groups.ensureShapeGroup(record.layer_id);
      if (group && !map.hasLayer(group) && isShapeRecordVisible(record)) group.addTo(map);
    },
    removeLayer: (layer, record) => {
      measurementDisplay.removeShapeMeasurementMarkers(layer);
      groups.removeShapeLayerFromManagedGroups(layer, record.layer_id);
    },
    disposeLayer: (layer) => {
      measurementDisplay.removeShapeMeasurementMarkers(layer);
      memo.releaseLayer(layer);
      popupContent?.release("shape", String(layer.shapeId));
      layer.unbindTooltip?.();
      layer.unbindPopup?.();
      layer.off?.();
    },
    onLayerCreated: (layer, record) => {
      shapeCreatedListeners.forEach((listener) => listener(layer, record));
    },
    onLayerEvicted: (layer, record) => {
      if (shapeLayers[`shape-${record.id}`] === layer) delete shapeLayers[`shape-${record.id}`];
      shapeEvictedListeners.forEach((listener) => listener(layer, record));
    },
    onRefresh: () => {
      shapeNameLabelManager?.scheduleRefresh();
      shapeMeasurementManager?.scheduleRefresh();
      if (shapeRenderStatus) {
        const stats = shapeRenderer.getStats();
        const message = stats.pendingCount > 0 ? "図形を表示しています…" : "";
        shapeRenderStatus.hidden = !message;
        if (shapeRenderStatus.textContent !== message) shapeRenderStatus.textContent = message;
      }
      map.fire("shaperenderchange");
      map.fire("objectloadingchange");
    },
  });
  map.on("unload", () => {
    shapeRenderer.destroy();
    shapeCreatedListeners.clear();
    shapeEvictedListeners.clear();
  });
  const layeredShapeDisplay = {
    rebuildVisibleShapes() {
      selection.prune();
      shapeRenderer.refresh();
    },
    setSearchQuery(query) {
      shapeSearchQuery = normalizeMarkerSearchText(query);
      this.rebuildVisibleShapes();
    },
    clearSearch() {
      shapeSearchQuery = "";
      this.rebuildVisibleShapes();
    },
  };
  const searchCoordinator = createMapObjectSearchCoordinator({
    markerDisplay: layeredMarkerDisplay,
    shapeDisplay: layeredShapeDisplay,
    syncShapeVisibility: () => {
      groups.syncAllShapeGroupsVisibility();
      refreshColorLegend?.();
    },
  });

  const addBulkControl = (): object => {
    const control = createLayerBulkToggleControl({
      map,
      overlayLayers: markerLayerControl.layerControlOverlayLayers,
    });
    map.addControl(control);
    return control;
  };
  groups.syncAllShapeGroupsVisibility();
  if (isAnother) {
    const bulkControl = addBulkControl();
    if (isMobileAnswerMap) registerHideableMapControl!(bulkControl);
  } else {
    const bulkControl = addBulkControl();
    if (isMobile) {
      registerHideableMapControl!(bulkControl);
      initializeCollapsibleLayerControl({
        L,
        layersControl: markerLayerControl.layersControl,
        map,
        overlayCount: markerLayerControl.layerControlOverlayLayers.length,
      });
    }
  }

  installReadOnlyOverlayHandlers({
    clearMapObjectSearch: searchCoordinator.clearMapObjectSearch,
    findLayerIdByMarkerGroup: groups.findLayerIdByMarkerGroup,
    map,
    markerDisplay: layeredMarkerDisplay,
    onMarkerVisibilityChange: persistSettings ? storage.saveMarkerVisibility : undefined,
    onShapeNameVisibilityChange: persistSettings ? storage.saveShapeNameVisibility : undefined,
    onShapeVisibilityChange: (visible) => {
      if (persistSettings) storage.saveShapeLayerVisibility(visible);
      layeredShapeDisplay.rebuildVisibleShapes();
    },
    shapeDisplay: layeredShapeDisplay,
    shapeNameLabelManager,
    shapeNameVisibilityLayer,
    shapeVisibilityLayer,
    syncAllShapeGroupsVisibility: groups.syncAllShapeGroupsVisibility,
    syncShapeGroupVisibility: groups.syncShapeGroupVisibility,
    visibleMarkerGroup: isAnother ? visibleMarkerGroup : undefined,
  });

  const toggleMeasurementLabels = (): void => {
    isMeasurementVisible = !isMeasurementVisible;
    if (!isMeasurementVisible) selection.clear();
    selection.update();
    shapeMeasurementManager?.setEnabled(isMeasurementVisible);
    searchRuntime.updateMeasurementControlState();
  };
  const tooltipControl = createTooltipVisibilityControl({
    leaflet: L,
    onToggle: shapeLayer.toggleTooltips,
    position: isAnother || isMobile ? "topleft" : "topright",
  });
  map.addControl(tooltipControl);
  if (isMobileAnswerMap) registerHideableMapControl!(tooltipControl);
  const includeMeasurementControl = isAnother || hasSharedShapes;
  if (includeMeasurementControl) {
    const SummaryControl = L.Control.extend({
      options: { position: isMobile ? "topright" : "bottomleft" },
      onAdd() {
        const element = L.DomUtil.create("div", "measurement-selection-summary");
        element.setAttribute("role", "status");
        element.setAttribute("aria-live", "polite");
        L.DomEvent.disableClickPropagation(element);
        L.DomEvent.disableScrollPropagation(element);
        selection.bindSummary(element);
        return element;
      },
    });
    const summaryControl = new SummaryControl();
    const control = createMeasurementVisibilityControl({
      onSelectionToggle: selection.toggle,
      onSelectionButton: selection.bindButton,
      leaflet: L,
      onMergeToggle: searchRuntime.toggleMeasurementSegmentMerge,
      onToggle: toggleMeasurementLabels,
      onUpdateState: searchRuntime.updateMeasurementControlState,
      position: isAnother ? "topleft" : "topright",
    });
    map.addControl(control);
    if (isMobile) registerHideableMapControl!(control);
    map.addControl(summaryControl);
    if (isAnother || isSnapshotPrint) {
      map.on(
        "unload",
        makeSummaryDraggable(summaryControl.getContainer(), map.getContainer(), () =>
          map.fire("measurementselectionchange"),
        ),
      );
    }
  }
  map.on("overlayremove overlayadd", () => selection.prune());

  if (!isPrint)
    addReadOnlySearchControls({
      clusterGroups,
      createCodeSearchControl: searchRuntime.createCodeSearchControl,
      createMarkerSearchControl: searchRuntime.createMarkerSearchControl,
      map,
      markerRecords,
      markers,
      onClear: searchCoordinator.clearMapObjectSearch,
      onCodeSearchControlAdded: isMobile ? registerHideableMapControl : undefined,
      onSearch: searchCoordinator.setMapObjectSearchQuery,
    });
  if (isAnother && !isAnswerPreview && !isPrint) {
    const control = L.control({ position: "topleft" });
    const button = document.createElement("button");
    button.type = "button";
    button.className = "custom-control-button";
    button.textContent = "詳しい検索と色分け";
    button.setAttribute("aria-pressed", "false");
    refreshAdvancedSearchButton = () => {
      const targets = attributeTargetMask ?? aiTargetMask;
      const coloring = manualMapColoring || aiMapColoring;
      button.textContent = targets
        ? `詳しい検索と色分け（適用中・${targets.size}件）`
        : coloring
          ? "詳しい検索と色分け（色分け適用中）"
          : "詳しい検索と色分け";
      button.setAttribute("aria-pressed", String(!!targets || !!coloring));
    };
    const modal = createAdvancedMapSearchModal({
      desktop: !isMobile,
      transport: accountBoundAttributeTransport,
      getPresetData,
      applyAiDefinition: async (definition, signal) => {
        if (advancedSearchAccountInvalid) throw Error(accountMessage);
        if (!aiForPresets) throw Error("AIアシスタントの準備ができていません。");
        await aiForPresets.applyDefinition(definition, signal);
      },
      clearAiDefinition: async (kind, signal) => {
        if (advancedSearchAccountInvalid) throw Error(accountMessage);
        if (!aiForPresets) throw Error("AIアシスタントの準備ができていません。");
        await aiForPresets.clearDefinition(kind, signal);
      },
      getApplied: () => appliedAttributeSearch,
      hasAppliedPresetFilter: () => aiTargetMask !== null,
      getLayerIds: () => null,
      getAiContextKey: presetKey,
      getContext: () =>
        `${bootstrap.tileVisibilityAccountId || ""}:${analysisRevision}:${advancedSearchAccountInvalid}`,
      analysis: {
        getSpecification: () => colorSpecification,
        getColoring: () => manualMapColoring ?? aiMapColoring,
        apply: async (specification, coloring) => {
          const definition = specification
            ? toV2PresetDraft({ kind: "coloring", definition: specification }).definition
            : null;
          const previous = snapshotMapAnalysis();
          try {
            aiMapColoring = null;
            manualMapColoring = coloring;
            colorSpecification = specification;
            ++analysisRevision;
            refreshMapAnalysisDisplay();
            aiForPresets?.setAppliedDefinition("color", definition);
          } catch (error) {
            restoreMapAnalysis(previous);
            throw error;
          }
        },
      },
      onApply: async (request, result, signal) => {
        const definition = request
          ? toV2PresetDraft({
              kind: "filter",
              definition: {
                common_form_id: request.common_form_id,
                conditions: request.conditions,
              },
            }).definition
          : null;
        let coloring = result?.coloring === undefined ? manualMapColoring : result.coloring;
        if (!result && colorSpecification) {
          const current = analysisRevision;
          const colors = await evaluateMapAnalysis(
            accountBoundAttributeTransport,
            null,
            colorSpecification,
            null,
            signal || new AbortController().signal,
          );
          if (signal?.aborted || current !== analysisRevision) return;
          coloring = colors.coloring;
        }
        const previous = snapshotMapAnalysis();
        try {
          manualMapColoring = coloring;
          aiTargetMask = null;
          appliedAttributeSearch = request;
          attributeTargetMask = result
            ? new Set([
                ...result.marker_ids.map((id) => `marker:${id}`),
                ...result.shape_ids.map((id) => `shape:${id}`),
              ])
            : null;
          ++analysisRevision;
          refreshMapAnalysisDisplay();
          aiForPresets?.setAppliedDefinition("filter", definition);
        } catch (error) {
          restoreMapAnalysis(previous);
          throw error;
        }
      },
    });
    advancedSearch = modal;
    button.addEventListener("click", () => {
      if (!advancedSearchAccountInvalid) void modal.open(button);
    });
    control.onAdd = () => {
      const container = L.DomUtil.create("div", "leaflet-bar leaflet-control");
      container.append(button);
      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation(container);
      return container;
    };
    control.addTo(map);
    map.on("unload", () => modal.dispose());
  }
  if (isMobile && !isMobileAnswerMap) {
    const uiToggle = new MapUiVisibilityToggleControl!();
    map.addControl(uiToggle);
  }
  const { visibilityControl } = addReadOnlyMapVisibilityControls({
    includeShapeOverlays: isAnother || hasSharedShapes,
    initialUserLocationVisible: isAnother ? storage.getInitialUserLocationVisibility() : undefined,
    initializeUserLocation: isPrint || isAnswerPreview ? () => null : initializeUserLocation,
    leaflet: L,
    map,
    onUserLocationVisibilityChange: persistSettings
      ? storage.saveUserLocationVisibility
      : undefined,
    onVisibilityControlAdded: isMobile ? registerHideableMapControl : undefined,
    shapeNameVisibilityLayer,
    shapeVisibilityLayer,
    userLocationOptions: isMobile
      ? { controlClassName: "temporary-user-location-control", position: "bottomleft" }
      : isAnother
        ? { centerOnInitialPosition: !lastMapView }
        : undefined,
    visibleMarkerGroup,
  });

  const markerClustering =
    isAnother || hasCapturedView
      ? installMarkerClustering({
          leaflet: L,
          map,
          markerGroup: visibleMarkerGroup,
          control: visibilityControl,
          allowed: clusteringAllowed,
          initialEnabled: initialState?.clusteringEnabled ?? true,
          minZoom: printState?.clusteringMinZoom ?? bootstrap.clusteringMinZoom,
        })
      : undefined;

  const tileOverlayManager = createTileOverlayManager(
    L,
    map,
    visibilityControl,
    persistSettings ? bootstrap.tileVisibilityAccountId : undefined,
    temporaryBootstrap?.isOverlayTile ?? true,
    isMobile ? { onControlAdded: registerHideableMapControl } : undefined,
  );
  const tileOverlays = sharedSnapshot?.tileOverlays ?? bootstrap.tileOverlays ?? [];
  const initialTileVisibility =
    initialState?.overlays ??
    (isAnswerPreview && !isPrint && bootstrap.tileVisibilityAccountId
      ? createTileVisibilityStorage(bootstrap.tileVisibilityAccountId).load(
          tileOverlays.map((tile) => tile.id),
        )
      : undefined);
  tileOverlayManager.sync(tileOverlays, initialTileVisibility);
  if (initialState) tileOverlayManager.setVisibility(initialState.overlays);

  let objectLoader: ReturnType<typeof createLazyLayerObjects> | undefined;
  if (isAnother && !isAnswerPreview && !isSnapshotPrint) {
    const updateLoadStatus = () => {
      markerLayerControl.layersControl
        .getContainer()
        ?.querySelectorAll<HTMLElement>("[data-layer-load-id]")
        .forEach((label) => {
          const state = objectLoader!.state(label.dataset.layerLoadId!);
          const status = label.querySelector<HTMLElement>(".layer-object-load-state");
          label.setAttribute("aria-busy", String(state === "loading"));
          if (status) {
            status.dataset.state = state;
            status.textContent =
              state === "error" ? "取得できませんでした。再チェックで再試行" : "";
          }
        });
      map.fire("objectloadingchange");
    };
    let parentLayer: ReturnType<typeof createParentLayerLoader>;
    let standaloneLayer: ReturnType<typeof createStandaloneLayerLoader> | undefined;
    if (fullScreenMap && bootstrap.page === "map-anather" && bootstrap.tileVisibilityAccountId) {
      parentLayer = createParentLayerLoader(
        bootstrap.tileVisibilityAccountId,
        bootstrap.shareParentOrigins || [],
      );
      if (!parentLayer) standaloneLayer = createStandaloneLayerLoader(bootstrap);
    }
    const replaceLayerObjects = (layerId, data, discard = false) => {
      const additions = {};
      const removeMarker = (previous) => {
        const key = `marker-${previous.id}`;
        const marker = markers[key];
        if (marker) {
          marker.closePopup?.();
          marker.closeTooltip?.();
          clusterGroups[previous.layer_id]?.removeLayer(marker);
          visibleMarkerGroup.removeLayer(marker);
          coloringController?.releaseTarget(`marker:${previous.id}`, marker);
          popupContent?.release("marker", previous.id);
          marker.off();
        }
        delete markers[key];
        delete markerRecords[previous.id];
      };
      if (discard) {
        for (const previous of Object.values(markerRecords)) {
          if (previous.layer_id === layerId) removeMarker(previous);
        }
      }
      for (const [id, next] of Object.entries(data.markers)) {
        const previous = markerRecords[id];
        if (previous?.layer_id === layerId) continue;
        if (previous) removeMarker(previous);
        additions[id] = next;
      }
      Object.assign(markerRecords, additions);
      hydrateMarkers(additions);

      // 配列は検索・印刷でも参照されているため、同じ配列上で更新・削除・所属変更を反映する。
      const incoming = new Map(data.shapes.map((shape) => [shape.id, shape]));
      let keep = 0;
      for (const previous of shapeRecords) {
        if (!discard && previous.layer_id === layerId) incoming.delete(previous.id);
        if ((discard && previous.layer_id === layerId) || incoming.has(previous.id)) {
          shapeRenderer.remove(previous.id);
          continue;
        }
        shapeRecords[keep++] = previous;
      }
      shapeRecords.length = keep;
      for (const next of incoming.values()) {
        shapeRecords.push(next);
        shapeRenderer.upsert(next);
      }
      layeredMarkerDisplay.rebuildVisibleMarkers();
      layeredShapeDisplay.rebuildVisibleShapes();
      groups.syncAllShapeGroupsVisibility();
      ++presetRevision;
      advancedSearch?.refreshPresetData();
      shapeNameLabelManager?.scheduleRefresh();
      shapeMeasurementManager?.scheduleRefresh();
      refreshColorLegend?.();
    };
    objectLoader = createLazyLayerObjects({
      layerIds: Object.keys(layers),
      loadLayer: parentLayer ?? standaloneLayer,
      canReuse:
        parentLayer || standaloneLayer
          ? (fetchedAt) =>
              parentLayer?.sharesCacheSettings !== false &&
              isMapCacheFresh(fetchedAt, getMapCacheHours("/", bootstrap.tileVisibilityAccountId))
          : undefined,
      discard: (layerId) => replaceLayerObjects(layerId, { markers: {}, shapes: [] }, true),
      getSelectedLayerIds,
      onChange: updateLoadStatus,
      apply: replaceLayerObjects,
    });
    map.on("overlayadd", ({ layer }) => {
      const id = groups.findLayerIdByMarkerGroup(layer);
      if (id) {
        advancedSearch?.refreshPresetData();
        void objectLoader!.load(id);
      }
    });
    map.on("overlayremove", ({ layer }) => {
      const id = groups.findLayerIdByMarkerGroup(layer);
      if (id) {
        objectLoader!.release(id);
        advancedSearch?.refreshPresetData();
      }
      updateLoadStatus();
    });
    const disposeLayerObjects = () => {
      window.removeEventListener("pagehide", onLayerPageHide);
      objectLoader!.dispose();
      standaloneLayer?.dispose?.();
    };
    const onLayerPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) disposeLayerObjects();
    };
    window.addEventListener("pagehide", onLayerPageHide);
    map.on("unload", disposeLayerObjects);
    getSelectedLayerIds().forEach((id) => {
      void objectLoader!.load(id);
    });
  }

  if (!isPrint) {
    const ShapeRenderStatusControl = L.Control.extend({
      options: { position: "bottomright" },
      onAdd() {
        const element = L.DomUtil.create("div", "shape-render-status");
        element.setAttribute("role", "status");
        element.setAttribute("aria-live", "polite");
        element.style.cssText =
          "background:rgba(255,255,255,.92);padding:6px 10px;border-radius:4px;font-size:12px;max-width:240px";
        element.hidden = true;
        L.DomEvent.disableClickPropagation(element);
        L.DomEvent.disableScrollPropagation(element);
        shapeRenderStatus = element;
        return element;
      },
    });
    const control = new ShapeRenderStatusControl();
    map.addControl(control);
    if (isMobile) registerHideableMapControl!(control);
  }

  // 設定・グループ・イベントの初期化後に一度だけ生成を開始する。
  shapeRenderer.refresh();

  const requireCaptureReady = (action: "共有" | "印刷") => {
    if (basemapController.isPending())
      throw Error(`背景地図の切り替え完了後に${action}してください。`);
    const load = objectLoader?.getStatus();
    if (load?.loading || load?.failed || advancedSearch?.isBusy())
      throw Error(
        `地図データの取得と絞り込み・色分けの完了後に${action}してください。取得に失敗したグループは再チェックしてください。`,
      );
  };
  const runtime = {
    getSelectedLayerIds,
    basemapController,
    setColoringController: (controller) => {
      coloringController = controller;
    },
    shapeRenderer,
    getShapeRecord: (id: string) => shapeRenderer.getRecord(id),
    getShapeGeometryInfo: (id: string) => shapeRenderer.getGeometryInfo(id),
    isShapeLogicallyVisible,
    getRenderableShapeIds: () =>
      shapeRenderer
        .getRecords()
        .filter((record) => shapeRenderer.isRenderable(record.id))
        .map((record) => String(record.id)),
    getVisibleShapeIds: () =>
      shapeRenderer
        .getRecords()
        .filter((record) => isShapeLogicallyVisible(record.id))
        .map((record) => String(record.id)),
    onShapeLayerCreated(listener: (layer: any, record: any) => void, first = false) {
      if (first) {
        const existing = [...shapeCreatedListeners];
        shapeCreatedListeners.clear();
        shapeCreatedListeners.add(listener);
        existing.forEach((previous) => shapeCreatedListeners.add(previous));
      } else shapeCreatedListeners.add(listener);
      return () => shapeCreatedListeners.delete(listener);
    },
    onShapeLayerEvicted(listener: (layer: any, record: any) => void) {
      shapeEvictedListeners.add(listener);
      return () => shapeEvictedListeners.delete(listener);
    },
    hasInheritedMapView: Boolean(answerMapView),
    popupContent,
    getPrintState: (): PrintMapState => {
      const center = map.getCenter();
      const targetMask = intersectTargetMasks(attributeTargetMask, aiTargetMask);
      return {
        view: { latitude: center.lat, longitude: center.lng, zoom: map.getZoom() },
        tileServerId: basemapController.getSelectedId(),
        overlays: tileOverlayManager.getVisibility(),
        coloring: coloringController?.getState() || undefined,
        objectQuery: shapeSearchQuery,
        markerIds: targetMask
          ? [...targetMask].filter((k) => k.startsWith("marker:")).map((k) => k.slice(7))
          : null,
        shapeIds: targetMask
          ? [...targetMask].filter((k) => k.startsWith("shape:")).map((k) => k.slice(6))
          : null,
        clusteringEnabled: markerClustering?.getEnabled() ?? true,
        clusteringAllowed,
        clusteringMinZoom: markerClustering?.minZoom,
        markersVisible: map.hasLayer(visibleMarkerGroup),
        shapesVisible: map.hasLayer(shapeVisibilityLayer),
        shapeNamesVisible: map.hasLayer(shapeNameVisibilityLayer),
        layerIds: Object.keys(layerVisibilityGroups).filter((id) =>
          map.hasLayer(layerVisibilityGroups[id]),
        ),
      };
    },
    getShareSnapshot: () => {
      requireCaptureReady("共有");
      return createShareMapSnapshot(
        {
          layers,
          markers: markerRecords,
          shapes: getShapeRecords(shapeRecords),
          tileServers,
          tileOverlays,
        },
        runtime.getPrintState(),
        getVisibleObjectKeys(),
      );
    },
    setAnswerTargets: answerVisibility.setAnswerTargets,
    setLegendHiddenTargets: answerVisibility.setLegendHiddenTargets,
    applyShapeArrowStyle: shapeArrow.applyShapeArrowStyle,
    visibleMarkerGroup,
    getObjectLoadStatus: () => {
      const objects = objectLoader?.getStatus() ?? { loading: false, failed: false };
      return { ...objects, loading: objects.loading || shapeRenderer.getStats().pendingCount > 0 };
    },
    retryObjectLoads: () => objectLoader?.retrySelected(),
    map,
    markers,
    shapeLayers,
    shapeNameLabelManager,
    tileControl: mapRuntime.tileControl,
    layerControl: markerLayerControl.layersControl,
    visibilityControl,
    printVisibilityLayers: [
      visibleMarkerGroup,
      shapeVisibilityLayer,
      shapeNameVisibilityLayer,
      ...tileOverlayManager.getLayers(),
    ],
  };
  if (!isPrint && ((isAnother && !isAnswerPreview) || sharedSnapshot)) {
    let legend: ReturnType<typeof createColorLegend> | undefined;
    let coloring: AnswerColoring | null = null;
    refreshColorLegend = () => {
      let entries: AnswerColoring["rules"] = [];
      if (coloring) {
        const used = new Set(
          [...getVisibleObjectKeys(coloring.targets)].map((key) => coloring.targets[key]),
        );
        entries = coloring.rules.filter((rule) => used.has(rule.id));
      }
      if (!legend && !entries.length) return;
      legend ??= createColorLegend({ mapElement: map.getContainer() });
      legend.setEntries(entries);
    };
    coloringController = installAnswerColoring(runtime, L, (state) => {
      coloring = state;
      refreshColorLegend?.();
    });
    if (sharedSnapshot) applyManualMapColoring(initialState.coloring || null);
    const onVisibilityChange = ({ layer }) => {
      if (
        layer === visibleMarkerGroup ||
        layer === shapeVisibilityLayer ||
        groups.findLayerIdByMarkerGroup(layer)
      )
        refreshColorLegend?.();
    };
    map.on("overlayadd overlayremove", onVisibilityChange);
    map.on("unload", () => {
      map.off("overlayadd overlayremove", onVisibilityChange);
      refreshColorLegend = undefined;
      legend?.dispose();
    });
  }
  if (!isPrint && sharedSnapshot && initialState.objectQuery) {
    searchCoordinator.setMapObjectSearchQuery(initialState.objectQuery);
    const input = document.querySelector<HTMLInputElement>(".marker-search-input");
    if (input) input.value = initialState.objectQuery;
  }
  if (expectedPage === "map-anather" && !isAnswerPreview && !isPrint) {
    let aiDisposed = false;
    let suggestionRevision = 0;
    const synchronizedAiLayers = new Set(Object.keys(layerVisibilityGroups));
    let aiChat;
    const aiLauncher = createAiLauncher({
      mode: "standalone",
      iconUrl: "/assets/ai_assistant.png",
      onActivate: (button) => aiChat?.open(button),
    });
    const applyAiDisplay = async (
      result: AiExecutionResult | { type: "clear"; kind: "filter" | "color" },
      signal: AbortSignal,
      localPreset = false,
    ) => {
      if (signal.aborted || aiDisposed) throw Error("地図の操作を中止しました。");
      if (result.type === "focus") {
        const before = map.getCenter(),
          zoom = map.getZoom();
        map.setView([result.latitude, result.longitude], result.zoom ?? zoom, { animate: false });
        return async () => {
          if (aiDisposed) throw Error("地図が閉じられました。");
          map.setView(before, zoom, { animate: false });
        };
      }
      const kind =
        result.type === "clear" ? result.kind : result.type === "reset" ? "all" : result.type;
      const revision = analysisRevision;
      let coloring = manualMapColoring;
      if (kind === "filter" && appliedAttributeSearch && colorSpecification)
        coloring = localPreset
          ? getPresetData().evaluate(
              toV2PresetDraft({
                kind: "coloring",
                definition: colorSpecification,
              }).definition,
            ).coloring
          : (
              await evaluateMapAnalysis(
                accountBoundAttributeTransport,
                null,
                colorSpecification,
                null,
                signal,
              )
            ).coloring;
      if (signal.aborted || aiDisposed || revision !== analysisRevision)
        throw Error("地図の状態が変わりました。再実行してください。");
      const before = snapshotMapAnalysis();
      const restore = async () => {
        if (aiDisposed) throw Error("地図が閉じられました。");
        restoreMapAnalysis(before);
      };
      try {
        if (kind === "filter" || kind === "all") {
          appliedAttributeSearch = null;
          attributeTargetMask = null;
          manualMapColoring = coloring;
        }
        if (kind === "color" || kind === "all") {
          colorSpecification = null;
          manualMapColoring = null;
        }
        if (result.type === "filter") aiTargetMask = new Set(result.targets);
        else if (result.type === "color") aiMapColoring = result.coloring;
        else if (result.type === "clear") {
          if (result.kind === "filter") aiTargetMask = null;
          else aiMapColoring = null;
        } else {
          aiTargetMask = null;
          aiMapColoring = null;
        }
        ++analysisRevision;
        refreshMapAnalysisDisplay();
        return restore;
      } catch (error) {
        await restore();
        throw error;
      }
    };
    aiChat = createAiChat({
      mode: "standalone",
      preparePresetPage: async (presets, signal) => {
        if (advancedSearchAccountInvalid) throw Error(accountMessage);
        if (aiDisposed || !advancedSearch) throw Error("詳しい検索の準備ができていません。");
        await advancedSearch.preparePresetPage(presets, signal);
      },
      transport: (path, body, signal) =>
        aiFetchTransport(path, body, signal, bootstrap.tileVisibilityAccountId),
      onRecallPreset: async (preset) => {
        if (advancedSearchAccountInvalid) throw Error(accountMessage);
        if (aiDisposed || !advancedSearch) throw Error("詳しい検索の準備ができていません。");
        await advancedSearch.recallPreset(preset);
      },
      getContext: () => ({ layer_ids: null }),
      getContextKey: () => `${bootstrap.tileVisibilityAccountId || ""}:${aiDisposed}`,
      getSuggestionContextKey: () =>
        `${bootstrap.tileVisibilityAccountId || ""}:${aiDisposed}:${suggestionRevision}`,
      onEnabledChange: (enabled) => {
        aiLauncher.setEnabled(enabled);
      },
      onAccountChanged: () => {
        invalidateAdvancedSearchAccount();
        aiTargetMask = null;
        aiMapColoring = null;
        refreshMapAnalysisDisplay();
      },
      onLayerCreated: async (layer, signal) => {
        if (signal.aborted || aiDisposed) throw Error("地図の操作を中止しました。");
        if (synchronizedAiLayers.has(layer.id)) return;
        layers[layer.id] = { id: layer.id, layer_name: layer.name, is_master: false };
        layerNames[layer.id] = layer.name;
        groups.createMarkerGroupForLayer(layer.id);
        const group = layerVisibilityGroups[layer.id];
        // 前回の描画途中で失敗した場合にも、同じグループを二重登録しない。
        markerLayerControl.layersControl.removeLayer?.(group);
        markerLayerControl.layersControl.addOverlay(group, escapeHtml(layer.name));
        if (!markerLayerControl.layerControlOverlayLayers.includes(group))
          markerLayerControl.layerControlOverlayLayers.push(group);
        synchronizedAiLayers.add(layer.id);
      },
      onCommonFormCreated: () =>
        notifyAiSuggestionDataChanged(bootstrap.tileVisibilityAccountId || ""),
      apply: applyAiDisplay,
      evaluatePreset: (definition) => getPresetData().evaluate(definition),
      applyPreset: (result, signal) => applyAiDisplay(result, signal, true),
      clear: (kind, signal) => applyAiDisplay({ type: "clear", kind }, signal, true),
    });
    const stopSuggestionUpdates = observeAiSuggestionDataChanges(
      () => bootstrap.tileVisibilityAccountId || "",
      () => {
        ++suggestionRevision;
        ++presetRevision;
        advancedSearch?.refreshPresetData(true);
        aiChat.invalidateSuggestions();
      },
    );
    aiForPresets = aiChat;
    map.once("unload", () => {
      aiDisposed = true;
      stopSuggestionUpdates();
      aiLauncher.dispose();
      aiChat.dispose();
    });
    enableFullscreenControlScroll(map);
    const disposeClose = installReadOnlyFullscreenClose(bootstrap.shareParentOrigins || []);
    if (disposeClose) map.once("unload", disposeClose);
    const messages = createMapMessageDialog({ desktop: !isMobile });
    const control = L.control({ position: "topleft" });
    const button = document.createElement("button");
    button.type = "button";
    button.className = "custom-control-button";
    button.textContent = "現在の地図を共有する";
    button.addEventListener("click", async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        if (basemapController.isPending()) await basemapController.whenReady();
        if (mapDisposed) return;
        const targetOrigin = resolveShareParentOrigin(
          document.referrer,
          location.origin,
          bootstrap.shareParentOrigins || [],
        );
        if (!targetOrigin) throw Error("許可されたアプリの全画面地図から共有してください。");
        const snapshot = runtime.getShareSnapshot();
        window.parent.postMessage({ type: "shareMapSnapshot", snapshot }, targetOrigin);
      } catch (error) {
        messages.show(
          error instanceof Error ? error.message : "地図を取得できませんでした。",
          "共有エラー",
        );
      } finally {
        button.disabled = false;
      }
    });
    control.onAdd = () => {
      const container = L.DomUtil.create("div", "leaflet-bar leaflet-control");
      container.append(button);
      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation(container);
      return container;
    };
    control.addTo(map);
    map.on("unload", () => messages.dispose());
  }
  if (
    !isPrint &&
    !isAnswerPreview &&
    (expectedPage === "map-anather" || expectedPage === "temporary-map")
  ) {
    let printHost: ReturnType<typeof openMapPrintPreview> | undefined;
    let printMessages: ReturnType<typeof createMapMessageDialog> | undefined;
    let preparingPrint = false;
    const openPrint = async () => {
      if (preparingPrint || printHost || document.querySelector("dialog[open]")) return;
      preparingPrint = true;
      try {
        if (basemapController.isPending()) await basemapController.whenReady();
        if (mapDisposed || document.querySelector("dialog[open]")) return;
        requireCaptureReady("印刷");
        const snapshot = createReadOnlyPrintSnapshot(
          {
            version: sharedSnapshot?.version,
            sourcePage: expectedPage,
            snapshotShare: Boolean(sharedSnapshot),
            fallbackTileServerId,
            route: routeSearch?.getPrintRoute(),
            layers,
            markers: markerRecords,
            shapes: getShapeRecords(shapeRecords),
            tileServers,
            tileOverlays,
          },
          runtime.getPrintState(),
          getVisibleObjectKeys(),
        );
        printHost = openMapPrintPreview({
          url: READ_ONLY_MAP_PRINT_PATH,
          snapshot: true,
          getState: async () => snapshot,
          close: () => {
            printHost = undefined;
          },
        });
      } catch (error) {
        printMessages ??= createMapMessageDialog({ desktop: !isMobile });
        printMessages.show(
          error instanceof Error ? error.message : "印刷用の地図を作成できませんでした。",
          "印刷エラー",
        );
      } finally {
        preparingPrint = false;
      }
    };
    const control = L.control({ position: "topleft" });
    control.onAdd = () => {
      const container = L.DomUtil.create("div", "leaflet-bar leaflet-control");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "custom-control-button";
      button.textContent = "地図を印刷";
      button.addEventListener("click", openPrint);
      container.append(button);
      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation(container);
      return container;
    };
    control.addTo(map);
    const onPrintShortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        event.key.toLowerCase() !== "p"
      )
        return;
      event.preventDefault();
      if (!event.repeat) openPrint();
    };
    const onParentPrint = (event: MessageEvent) => {
      if (
        event.data?.type !== "readOnlyPrintOpen" ||
        event.source !== window.parent ||
        window.parent === window
      )
        return;
      const origin = resolveShareParentOrigin(
        document.referrer,
        location.origin,
        bootstrap.shareParentOrigins || [],
      );
      if (origin && event.origin === origin) openPrint();
    };
    const disposePrint = () => {
      window.removeEventListener("keydown", onPrintShortcut);
      window.removeEventListener("message", onParentPrint);
      window.removeEventListener("pagehide", disposePrint);
      map.off("unload", disposePrint);
      printHost?.dispose();
      printMessages?.dispose();
    };
    window.addEventListener("keydown", onPrintShortcut);
    if (expectedPage === "map-anather") window.addEventListener("message", onParentPrint);
    window.addEventListener("pagehide", disposePrint, { once: true });
    map.once("unload", disposePrint);
  }
  return runtime;
}
