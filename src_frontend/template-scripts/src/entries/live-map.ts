// @ts-nocheck -- Leaflet はサーバー側テンプレートからブラウザーのグローバル変数として提供される。
import { addPublishedLayerControl } from "../live-map/published-layers";
import { CameraViewer } from "../live-map/camera";
import { createLiveMapUiVisibilityControl } from "../live-map/ui-visibility";
import { addLiveTileOverlayControl } from "../live-map/tile-overlays";
import {
  createBasemapController,
  installBasemapController,
} from "../map/common/basemap-controller";
import { createMapMessageDialog } from "../map/common/map-message-dialog";
import {
  createCollapsibleLayerControl,
  createCurrentLocationControl,
  createNameVisibilityControl,
  focusSharedLocation,
} from "../live-map/controls";

export {};
type LivePosition = {
  id: string;
  group_id?: string | null;
  display_name: string;
  marker_color: string;
  status: "live" | "stale" | "offline";
  latitude: number | null;
  longitude: number | null;
  accuracy_m: number | null;
  heading_deg: number | null;
  speed_mps: number | null;
  observed_at: string | null;
  received_at: string | null;
};

const bootstrap = window.__GEOCODE_LIVE_MAP_BOOTSTRAP__;
const isMobile = window.matchMedia("(max-width: 700px)").matches;
const map = L.map("map").setView([39.2, 138.5], 6);
const tileServers = bootstrap.tileServers as Record<string, any>;
const tileServerEntries = Object.entries(tileServers);
const japanBounds = L.latLngBounds(L.latLng(20.25, 122.56), L.latLng(45.55, 153.59));
let basemapController: ReturnType<typeof createBasemapController> | null = null;
let basemapErrorDialog: ReturnType<typeof createMapMessageDialog> | null = null;

function syncBasemapSelection(id: string): void {
  document.querySelectorAll<HTMLInputElement>(".live-tile-control .tile-radio").forEach((radio) => {
    radio.checked = radio.value === id;
  });
}

function selectTileServer(tileServerId: string): void {
  if (!basemapController) return;
  void basemapController.select(tileServerId);
  syncBasemapSelection(basemapController.getSelectedId());
}

if (tileServerEntries.length) {
  basemapController = createBasemapController({
    leaflet: L,
    map,
    tileServers,
    bounds: japanBounds,
    fallbackTileServerId: bootstrap.fallbackTileServerId,
    onCommit: syncBasemapSelection,
    onError: () => {
      basemapErrorDialog ??= createMapMessageDialog({ desktop: !isMobile });
      basemapErrorDialog.show(
        "背景地図を読み込めませんでした。現在の背景地図を維持します。",
        "背景地図の読み込みエラー",
      );
    },
  });
  installBasemapController(map, basemapController);
}

let tileServerControl: any = null;
if (tileServerEntries.length) {
  const TileControl = L.Control.extend({
    options: { position: "topright" },
    onAdd() {
      const container = L.DomUtil.create("div", "leaflet-bar leaflet-control live-tile-control");
      const form = document.createElement("form");
      form.className = "radio-zone";
      for (const [tileServerId, tileServer] of tileServerEntries) {
        const radio = document.createElement("input");
        radio.className = "tile-radio";
        radio.type = "radio";
        radio.name = "live-map-tile";
        radio.value = tileServerId;
        radio.id = `live-map-tile-${tileServerId}`;
        radio.checked = tileServerId === basemapController?.getSelectedId();
        radio.addEventListener("click", () => {
          if (basemapController?.isPending() && tileServerId === basemapController.getSelectedId())
            selectTileServer(tileServerId);
        });
        radio.addEventListener("change", () => selectTileServer(tileServerId));
        const label = document.createElement("label");
        label.className = "tile-radio-label";
        label.htmlFor = radio.id;
        label.textContent = tileServer.label;
        form.append(radio, document.createTextNode(" "), label, document.createElement("br"));
      }
      container.appendChild(form);
      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation?.(container);
      return container;
    },
  });
  tileServerControl = new TileControl();
  map.addControl(tileServerControl);
}

type LocationLayer = { name: string; layer: any };
const groupLayers = new Map<string, LocationLayer>();
const individualLayers = new Map<string, LocationLayer>();
const markers = new Map<
  string,
  { marker: any; layer: any; info: HTMLElement; camera: CameraViewer | null }
>();
const locationLayersControl = L.control
  .layers(null, null, {
    collapsed: false,
  })
  .addTo(map);
const tileOverlayControl = addLiveTileOverlayControl(
  L,
  map,
  bootstrap.tileOverlays || [],
  isMobile,
  bootstrap.isCheckOverlay === true,
);
const publishedLayerControl = addPublishedLayerControl(L, map, bootstrap.publishedLayers, isMobile);
const collapsibleLocationLayers = isMobile
  ? createCollapsibleLayerControl({
      container: locationLayersControl.getContainer(),
      leaflet: L,
      map,
    })
  : null;
let fittedOnce = false;
let timer: number | null = null;
let resizeFrame: number | null = null;
let failures = 0;
const title = document.getElementById("map-title")!;
const status = document.getElementById("connection-status")!;
const errorBox = document.getElementById("error")!;
const vehicleList = document.getElementById("vehicle-list")!;
const listRows: { item: HTMLLIElement; groupLayer?: any }[] = [];

function syncVehicleList(): void {
  vehicleList.replaceChildren(
    ...listRows
      .filter(({ groupLayer }) => !groupLayer || map.hasLayer(groupLayer))
      .map(({ item }) => item),
  );
}

map.on("overlayadd overlayremove", ({ layer }) => {
  if (listRows.some(({ groupLayer }) => groupLayer === layer)) syncVehicleList();
});

const nameVisibility = createNameVisibilityControl({
  getMarkers: () => Array.from(markers.values(), ({ marker }) => marker),
  leaflet: L,
  map,
  position: isMobile ? "topleft" : "topright",
});
map.addControl(nameVisibility.control);
map.addControl(
  createCurrentLocationControl({
    geolocation: navigator.geolocation,
    leaflet: L,
    map,
    onError: () => {
      errorBox.textContent =
        "現在位置を取得できませんでした。ブラウザの位置情報設定を確認してください。";
      errorBox.style.display = "block";
    },
    position: isMobile ? "bottomleft" : "topright",
  }),
);

map.addControl(
  createLiveMapUiVisibilityControl(L, {
    tileServer: tileServerControl,
    members: locationLayersControl,
    tileOverlays: tileOverlayControl?.control,
    publishedLayers: publishedLayerControl?.control,
  }),
);

function escapeHtml(value: string): string {
  const element = document.createElement("div");
  element.textContent = value;
  return element.innerHTML;
}

function statusLabel(value: LivePosition["status"]): string {
  return value === "live" ? "アクティブ" : value === "stale" ? "更新遅延" : "オフライン";
}

function syncLocationLayers(layers: Map<string, LocationLayer>, names: Map<string, string>): void {
  let changed = false;
  for (const [id, entry] of layers) {
    if (!names.has(id)) {
      locationLayersControl.removeLayer(entry.layer);
      map.removeLayer(entry.layer);
      layers.delete(id);
      changed = true;
    }
  }
  for (const [id, name] of names) {
    const existing = layers.get(id);
    if (existing?.name === name) continue;
    const layer = existing?.layer ?? L.layerGroup().addTo(map);
    if (existing) locationLayersControl.removeLayer(layer);
    locationLayersControl.addOverlay(layer, escapeHtml(name));
    layers.set(id, { layer, name });
    changed = true;
  }
  if (changed) collapsibleLocationLayers?.sync();
}

function removeMarker(id: string): void {
  const record = markers.get(id);
  if (!record) return;
  record.camera?.close();
  record.layer.removeLayer(record.marker);
  markers.delete(id);
}

function render(snapshot: any): void {
  title.textContent = snapshot.map.name;
  status.textContent = `最終確認 ${new Date(snapshot.server_time).toLocaleTimeString("ja-JP")}`;
  errorBox.style.display = "none";
  const memberIds = new Set<string>();
  const bounds: [number, number][] = [];
  const positions: LivePosition[] = snapshot.positions;
  syncLocationLayers(
    groupLayers,
    new Map((snapshot.groups ?? []).map(({ id, name }) => [id, name])),
  );
  const individualNames = new Map<string, string>();
  for (const position of positions) {
    if (!groupLayers.has(position.group_id))
      individualNames.set(position.id, position.display_name);
  }
  syncLocationLayers(individualLayers, individualNames);
  listRows.length = 0;

  for (const position of positions) {
    memberIds.add(position.id);
    const groupLayer = groupLayers.get(position.group_id)?.layer;
    const memberLayer = groupLayer ?? individualLayers.get(position.id)!.layer;
    const item = document.createElement("li");
    item.className = "vehicle";
    const focusButton = document.createElement("button");
    focusButton.className = "vehicle-focus";
    focusButton.type = "button";
    const received = position.received_at
      ? new Date(position.received_at).toLocaleTimeString("ja-JP")
      : "位置情報なし";
    const hasPosition = position.latitude !== null && position.longitude !== null;
    focusButton.disabled = !hasPosition;
    focusButton.setAttribute(
      "aria-label",
      hasPosition
        ? `${position.display_name}の位置へ移動`
        : `${position.display_name}（位置情報なし）`,
    );
    focusButton.innerHTML =
      `<span class="vehicle-dot" style="background:${position.marker_color}"></span>` +
      `<span class="vehicle-name">${escapeHtml(position.display_name)}</span>` +
      `<span class="status-${position.status}">${statusLabel(position.status)}</span>` +
      `<span class="vehicle-time">最終情報: ${received}</span>`;
    focusButton.addEventListener("click", () => {
      focusSharedLocation({
        map,
        marker: markers.get(position.id)?.marker,
        memberLayer,
      });
    });
    item.appendChild(focusButton);
    listRows.push({ item, groupLayer });

    if (!hasPosition) {
      removeMarker(position.id);
      continue;
    }
    if (map.hasLayer(memberLayer)) bounds.push([position.latitude, position.longitude]);
    const icon = L.divIcon({
      className: "live-location-marker",
      html: `<div class="live-location-dot ${position.status === "stale" ? "stale" : ""}" style="background:${position.marker_color}"></div>`,
      iconAnchor: [10, 10],
      iconSize: [20, 20],
    });
    const popup = `<strong>${escapeHtml(position.display_name)}</strong><br>${statusLabel(position.status)}<br>最終情報: ${received}`;
    const existing = markers.get(position.id);
    if (existing) {
      const marker = existing.marker;
      if (existing.layer !== memberLayer) {
        existing.layer.removeLayer(marker);
        memberLayer.addLayer(marker);
        existing.layer = memberLayer;
      }
      marker.setLatLng([position.latitude, position.longitude]);
      marker.setIcon(icon);
      existing.info.innerHTML = popup;
      marker.setTooltipContent(
        `<div class="custom-tooltip">${escapeHtml(position.display_name)}</div>`,
      );
      nameVisibility.syncMarker(marker);
    } else {
      const root = document.createElement("div");
      const info = document.createElement("div");
      info.innerHTML = popup;
      const camera =
        bootstrap.cameraEnabled === true
          ? new CameraViewer(bootstrap.publicId, position.id, position.display_name)
          : null;
      root.append(info);
      if (camera) root.append(camera.element);
      const marker = L.marker([position.latitude, position.longitude], { icon })
        .bindPopup(root, { className: "live-account-popup" })
        .bindTooltip(`<div class="custom-tooltip">${escapeHtml(position.display_name)}</div>`, {
          permanent: false,
          direction: "top",
          offset: [0, -10],
        })
        .addTo(memberLayer);
      markers.set(position.id, { marker, layer: memberLayer, info, camera });
      // 幅が変わったら、マーカーに対する中央位置と画面内への収まりを再計算する。
      root.addEventListener("camera-layoutchange", () => {
        const popup = marker.getPopup();
        popup
          ?.getElement()
          ?.classList.toggle(
            "has-camera-video",
            camera?.element.classList.contains("has-video") === true,
          );
        if (marker.isPopupOpen()) popup?.update();
      });
      if (camera) {
        marker.on("popupopen", () => camera.open());
        marker.on("popupclose", () => camera.close());
      }
      nameVisibility.syncMarker(marker);
    }
  }
  for (const id of markers.keys()) {
    if (!memberIds.has(id)) removeMarker(id);
  }
  syncVehicleList();
  if (!fittedOnce && bounds.length) {
    fittedOnce = true;
    bounds.length === 1 ? map.setView(bounds[0], 16) : map.fitBounds(bounds, { padding: [30, 30] });
  }
}

function schedule(delay: number): void {
  if (timer !== null) window.clearTimeout(timer);
  const jitter = Math.floor(Math.random() * 1000) - 500;
  timer = window.setTimeout(load, Math.max(1000, delay + jitter));
}

function invalidateMapSize(): void {
  if (resizeFrame !== null) window.cancelAnimationFrame(resizeFrame);
  resizeFrame = window.requestAnimationFrame(() => {
    resizeFrame = null;
    map.invalidateSize({ pan: false });
  });
}

async function load(): Promise<void> {
  try {
    const response = await fetch(`/live-api/maps/${bootstrap.publicId}/positions`, {
      cache: "no-store",
    });
    if (response.status === 401) {
      window.location.assign(
        `/live/${bootstrap.publicId}?is_check_overlay=${bootstrap.isCheckOverlay === true}`,
      );
      return;
    }
    if (!response.ok)
      throw new Error(
        response.status === 404
          ? "共有リンクは無効または期限切れです。"
          : "位置情報を取得できません。",
      );
    const snapshot = await response.json();
    failures = 0;
    render(snapshot);
    schedule(snapshot.refresh_after_ms ?? 5000);
  } catch (error) {
    failures += 1;
    errorBox.textContent = error instanceof Error ? error.message : "位置情報を取得できません。";
    errorBox.style.display = "block";
    status.textContent = "再接続しています…";
    schedule(Math.min(30000, 5000 * 2 ** Math.min(failures - 1, 3)));
  }
}

window.addEventListener("pagehide", () => {
  basemapController?.dispose();
  basemapErrorDialog?.dispose();
  for (const record of markers.values()) record.camera?.close();
  if (timer !== null) window.clearTimeout(timer);
  if (resizeFrame !== null) window.cancelAnimationFrame(resizeFrame);
});
window.addEventListener("resize", invalidateMapSize);
window.addEventListener("orientationchange", invalidateMapSize);
void load();
