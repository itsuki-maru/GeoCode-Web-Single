import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error Leaflet は、型宣言を同梱していないブラウザー向けの依存ライブラリである。
import L from "leaflet";
const dependencies = vi.hoisted(() => ({
  published: vi.fn(),
  overlays: vi.fn(),
  focus: vi.fn(),
  sync: vi.fn(),
  basemap: vi.fn(),
  basemapMessage: { show: vi.fn(), dispose: vi.fn() },
  geoError: null as any,
  cameras: [] as any[],
}));
vi.mock("../src/map/common/basemap-layer", () => ({
  createBasemapLayer: dependencies.basemap,
}));
vi.mock("../src/map/common/map-message-dialog", () => ({
  createMapMessageDialog: () => dependencies.basemapMessage,
}));
vi.mock("../src/live-map/published-layers", () => ({
  addPublishedLayerControl: dependencies.published,
}));
vi.mock("../src/live-map/tile-overlays", () => ({
  addLiveTileOverlayControl: dependencies.overlays,
}));
vi.mock("../src/live-map/ui-visibility", () => ({
  createLiveMapUiVisibilityControl: (leaflet: any) => {
    const c = leaflet.control();
    c.onAdd = () => document.createElement("div");
    return c;
  },
}));
vi.mock("../src/live-map/controls", async () => ({
  focusSharedLocation: dependencies.focus,
  createCollapsibleLayerControl: () => ({ sync: dependencies.sync }),
  createNameVisibilityControl: ({ leaflet }: any) => {
    const control = leaflet.control();
    control.onAdd = () => document.createElement("div");
    return { control, syncMarker: vi.fn() };
  },
  createCurrentLocationControl: ({ leaflet, onError }: any) => {
    dependencies.geoError = onError;
    const c = leaflet.control();
    c.onAdd = () => document.createElement("div");
    return c;
  },
}));
vi.mock("../src/live-map/camera", () => ({
  CameraViewer: class {
    element = document.createElement("div");
    open = vi.fn();
    close = vi.fn();
    constructor() {
      dependencies.cameras.push(this);
    }
  },
}));
let map: any;
let handlers: [string, EventListener][];
const person = (overrides = {}) => ({
  id: "person",
  display_name: "<車両>",
  marker_color: "#008800",
  status: "live",
  latitude: 35,
  longitude: 139,
  accuracy_m: 1,
  heading_deg: null,
  speed_mps: null,
  observed_at: null,
  received_at: "2026-01-01T00:00:00Z",
  ...overrides,
});
const snapshot = (
  positions: Array<ReturnType<typeof person> & { group_id?: string | null }> = [person()],
  extra = {},
) => ({
  map: { name: "共有地図" },
  server_time: "2026-01-01T00:00:00Z",
  positions,
  refresh_after_ms: 1000,
  ...extra,
});
const response = (body: any, status = 200) => ({
  ok: status === 200,
  status,
  json: async () => body,
});
const flush = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  dependencies.cameras.length = 0;
  dependencies.basemap.mockImplementation((leaflet: any, _map: any, record: any) => ({
    layer: leaflet.tileLayer(record.url, {
      attribution: record.attribution,
      minZoom: record.min_zoom ?? 5,
      maxZoom: record.max_zoom ?? 18,
    }),
    setVisible: vi.fn(),
    dispose: vi.fn(),
  }));
  dependencies.basemapMessage.show.mockClear();
  dependencies.basemapMessage.dispose.mockClear();
  handlers = [];
  const listen = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation(((
    name: string,
    handler: EventListener,
    options: any,
  ) => {
    handlers.push([name, handler]);
    listen(name, handler, options);
  }) as any);
  const create = L.map;
  vi.spyOn(L, "map").mockImplementation(((...args: any[]) => {
    map = create(...args);
    return map;
  }) as any);
  vi.stubGlobal("L", L);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  document.body.innerHTML =
    '<div id="map"></div><h1 id="map-title"></h1><span id="connection-status"></span><div id="error"></div><ul id="vehicle-list"></ul>';
  (window as any).__GEOCODE_LIVE_MAP_BOOTSTRAP__ = {
    publicId: "public",
    publishedLayers: [],
    tileServers: {},
    cameraEnabled: true,
  };
});
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  handlers.forEach(([name, handler]) => window.removeEventListener(name, handler));
  map?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});
const start = async (fetcher: any, options = {}) => {
  Object.assign((window as any).__GEOCODE_LIVE_MAP_BOOTSTRAP__, options);
  vi.stubGlobal("fetch", fetcher);
  await import("../src/entries/live-map");
  await flush();
};
const markerLayers = () =>
  Object.values((map as any)._layers).filter((layer: any) => layer instanceof L.Marker) as any[];
const locationOptions = () =>
  Array.from(document.querySelectorAll<HTMLLabelElement>(".leaflet-control-layers-overlays label"));
const listNames = () =>
  Array.from(document.querySelectorAll(".vehicle-name"), (item) => item.textContent);

describe("live map polling and rendering", () => {
  it("toggles grouped markers and rows together and keeps the group hidden across updates and renames", async () => {
    const grouped = person({ id: "a", group_id: "crew", display_name: "車両A" });
    const second = person({ id: "b", group_id: "crew", display_name: "車両B" });
    const offline = person({
      id: "c",
      group_id: "crew",
      display_name: "車両C",
      latitude: null,
      longitude: null,
      status: "offline",
    });
    const individual = person({ id: "d", display_name: "車両D", group_id: null });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        response(
          snapshot([grouped, second, offline, individual], {
            groups: [{ id: "crew", name: "巡回班" }],
          }),
        ),
      )
      .mockResolvedValue(
        response(
          snapshot([{ ...grouped, latitude: 36 }, second, offline, individual], {
            groups: [{ id: "crew", name: "<現場班>" }],
          }),
        ),
      );
    await start(fetcher);
    expect(locationOptions().map((label) => label.textContent?.trim())).toEqual([
      "巡回班",
      "車両D",
    ]);
    expect(listNames()).toEqual(["車両A", "車両B", "車両C", "車両D"]);
    const [first, other, standalone] = markerLayers();
    first.openPopup();
    expect(dependencies.cameras[0].open).toHaveBeenCalled();
    locationOptions()[0]!.querySelector("input")!.click();
    expect(markerLayers()).toEqual([standalone]);
    expect(dependencies.cameras[0].close).toHaveBeenCalled();
    expect(listNames()).toEqual(["車両D"]);
    await vi.advanceTimersByTimeAsync(1000);
    const renamed = locationOptions().find((label) => label.textContent?.includes("<現場班>"))!;
    expect(renamed.querySelector("input")!.checked).toBe(false);
    expect(markerLayers()).toEqual([standalone]);
    expect(listNames()).toEqual(["車両D"]);
    renamed.querySelector("input")!.click();
    expect(markerLayers()).toEqual([first, other, standalone]);
    expect(first.getLatLng().lat).toBe(36);
    expect(listNames()).toEqual(["車両A", "車両B", "車両C", "車両D"]);
    const individualOption = locationOptions().find((label) =>
      label.textContent?.includes("車両D"),
    )!;
    individualOption.querySelector("input")!.click();
    expect(map.hasLayer(standalone)).toBe(false);
    expect(listNames()).toContain("車両D");
    const { focusSharedLocation } = await vi.importActual<
      typeof import("../src/live-map/controls")
    >("../src/live-map/controls");
    dependencies.focus.mockImplementationOnce(focusSharedLocation);
    document.querySelector<HTMLButtonElement>("button[aria-label='車両Dの位置へ移動']")!.click();
    expect(map.hasLayer(standalone)).toBe(true);
  });

  it("moves members into a hidden group and restores individual controls after the last group is deleted", async () => {
    const first = person({ id: "a", display_name: "車両A" });
    const second = person({ id: "b", display_name: "車両B" });
    const groups = [{ id: "crew", name: "待機班" }];
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        response(snapshot([{ ...first, group_id: "crew" }, second], { groups })),
      )
      .mockResolvedValueOnce(
        response(snapshot([first, { ...second, group_id: "crew" }], { groups })),
      )
      .mockResolvedValue(response(snapshot([first, second], { groups: [] })));
    await start(fetcher);
    const [firstMarker, secondMarker] = markerLayers();
    locationOptions()[0]!.querySelector("input")!.click();
    expect(markerLayers()).toEqual([secondMarker]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(markerLayers()).toEqual([firstMarker]);
    expect(listNames()).toEqual(["車両A"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(locationOptions().map((label) => label.textContent?.trim())).toEqual(["車両A", "車両B"]);
    expect(markerLayers()).toEqual([firstMarker, secondMarker]);
    expect(listNames()).toEqual(["車両A", "車両B"]);
  });

  it("renders escaped names, moves and renames markers, then removes missing locations and members", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(snapshot()))
      .mockResolvedValueOnce(
        response(
          snapshot([
            person({ display_name: "更新車両", latitude: 36, longitude: 140, status: "stale" }),
          ]),
        ),
      )
      .mockResolvedValueOnce(
        response(
          snapshot([
            person({ latitude: null, longitude: null, status: "offline", received_at: null }),
          ]),
        ),
      )
      .mockResolvedValue(response(snapshot([])));
    await start(fetcher);
    expect(document.getElementById("map-title")!.textContent).toBe("共有地図");
    expect(document.querySelector(".vehicle-name")!.textContent).toBe("<車両>");
    expect(document.querySelector(".vehicle-name")!.children).toHaveLength(0);
    const marker = markerLayers()[0]!;
    expect(marker.getLatLng()).toEqual(L.latLng(35, 139));
    document.querySelector<HTMLButtonElement>(".vehicle-focus")!.click();
    expect(dependencies.focus).toHaveBeenCalledWith(expect.objectContaining({ map, marker }));
    marker.fire("popupopen");
    expect(dependencies.cameras[0].open).toHaveBeenCalled();
    dependencies.cameras[0].element.classList.add("has-video");
    (marker.getPopup()!.getContent() as HTMLElement).dispatchEvent(
      new Event("camera-layoutchange"),
    );
    marker.fire("popupclose");
    expect(dependencies.cameras[0].close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(markerLayers()[0]).toBe(marker);
    expect(marker.getLatLng()).toEqual(L.latLng(36, 140));
    expect(document.querySelector(".vehicle-name")!.textContent).toBe("更新車両");
    expect(document.body.textContent).toContain("更新遅延");
    await vi.advanceTimersByTimeAsync(1000);
    expect(markerLayers()).toHaveLength(0);
    expect(document.querySelector<HTMLButtonElement>(".vehicle-focus")!.disabled).toBe(true);
    expect(document.body.textContent).toContain("位置情報なし");
    await vi.advanceTimersByTimeAsync(1000);
    expect(document.querySelectorAll(".vehicle")).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledWith("/live-api/maps/public/positions", { cache: "no-store" });
  });

  it("backs off failures with fixed jitter, recovers and stops polling on pagehide", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response({}, 404))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(response(snapshot([], { refresh_after_ms: 5000 })));
    await start(fetcher);
    expect(document.getElementById("error")!.textContent).toContain("期限切れ");
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(document.getElementById("error")!.textContent).toBe("offline");
    await vi.advanceTimersByTimeAsync(9999);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(document.getElementById("error")!.style.display).toBe("none");
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("fits multiple members, switches tile bounds and handles mobile resize and geolocation errors", async () => {
    vi.mocked(matchMedia).mockReturnValue({ matches: true } as any);
    await start(
      vi
        .fn()
        .mockResolvedValue(
          response(snapshot([person(), person({ id: "two", latitude: 36, longitude: 140 })])),
        ),
      {
        tileServers: {
          "1": { url: "https://tile.example/{z}/{x}/{y}", label: "国内" },
          "2": {
            url: "https://world.example/{z}/{x}/{y}",
            label: "世界",
            include_foreign_tiles: true,
          },
        },
      },
    );
    expect(markerLayers()).toHaveLength(2);
    expect(map.options.maxBounds).toBeTruthy();
    document
      .querySelector<HTMLInputElement>("#live-map-tile-2")!
      .dispatchEvent(new Event("change"));
    expect(map.options.maxBounds).toBeNull();
    dependencies.geoError();
    expect(document.getElementById("error")!.textContent).toContain("現在位置");
    const resize = vi.spyOn(map, "invalidateSize");
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("orientationchange"));
    vi.advanceTimersToNextFrame();
    // Leaflet も resize を監視するため、このエントリー側でまとめたリクエストだけを数える。
    expect(
      resize.mock.calls.filter(
        ([options]) => (options as { pan?: boolean } | undefined)?.pan === false,
      ),
    ).toHaveLength(1);
    expect(dependencies.sync).toHaveBeenCalled();
  });

  it("keeps the committed radio and background until a vector loads, and restores them after failure", async () => {
    let finishVector!: () => void;
    let failVector!: (error: Error) => void;
    const ready = new Promise<void>((resolve) => {
      finishVector = resolve;
    });
    const failed = new Promise<void>((_resolve, reject) => {
      failVector = reject;
    });
    const createRaster = dependencies.basemap.getMockImplementation()!;
    dependencies.basemap.mockImplementation((leaflet: any, activeMap: any, record: any) =>
      record.kind === "vector"
        ? {
            layer: leaflet.layerGroup(),
            ready: record.style_url === "/vector.json" ? ready : failed,
            setVisible: vi.fn(),
            dispose: vi.fn(),
          }
        : createRaster(leaflet, activeMap, record),
    );
    await start(vi.fn().mockResolvedValue(response(snapshot([]))), {
      tileServers: {
        "1": { url: "/tile/{z}/{x}/{y}.png", label: "ラスタ" },
        "2": {
          kind: "vector",
          style_url: "/vector.json",
          label: "ベクタ",
          include_foreign_tiles: true,
        },
        "3": { kind: "vector", style_url: "/broken.json", label: "失敗するベクタ" },
      },
    });
    const { getBasemapController } = await import("../src/map/common/basemap-controller");
    const controller = getBasemapController(map)!;
    const oldLayer = controller.getLayer();
    document.querySelector<HTMLInputElement>("#live-map-tile-2")!.click();
    expect(controller.isPending()).toBe(true);
    expect(controller.getSelectedId()).toBe("1");
    expect(document.querySelector<HTMLInputElement>(".tile-radio:checked")!.value).toBe("1");
    expect(map.hasLayer(oldLayer)).toBe(true);
    expect(map.options.maxBounds).toBeTruthy();
    finishVector();
    await flush();
    const vectorLayer = controller.getLayer();
    expect(controller.getSelectedId()).toBe("2");
    expect(document.querySelector<HTMLInputElement>(".tile-radio:checked")!.value).toBe("2");
    expect(map.hasLayer(oldLayer)).toBe(false);
    expect(map.options.maxBounds).toBeNull();

    document.querySelector<HTMLInputElement>("#live-map-tile-3")!.click();
    expect(document.querySelector<HTMLInputElement>(".tile-radio:checked")!.value).toBe("2");
    failVector(new Error("network"));
    await flush();
    expect(controller.isPending()).toBe(false);
    expect(controller.getSelectedId()).toBe("2");
    expect(controller.getLayer()).toBe(vectorLayer);
    expect(map.hasLayer(vectorLayer)).toBe(true);
    expect(document.querySelector<HTMLInputElement>(".tile-radio:checked")!.value).toBe("2");
    expect(dependencies.basemapMessage.show).toHaveBeenCalledWith(
      expect.stringContaining("背景地図を読み込めません"),
      "背景地図の読み込みエラー",
    );
    window.dispatchEvent(new Event("pagehide"));
    expect(getBasemapController(map)).toBeUndefined();
    expect(dependencies.basemapMessage.dispose).toHaveBeenCalledOnce();
  });

  it("cancels a pending vector when the already-checked raster radio is clicked again", async () => {
    let finishVector!: () => void;
    const ready = new Promise<void>((resolve) => {
      finishVector = resolve;
    });
    const createRaster = dependencies.basemap.getMockImplementation()!;
    dependencies.basemap.mockImplementation((leaflet: any, activeMap: any, record: any) =>
      record.kind === "vector"
        ? { layer: leaflet.layerGroup(), ready, setVisible: vi.fn(), dispose: vi.fn() }
        : createRaster(leaflet, activeMap, record),
    );
    await start(vi.fn().mockResolvedValue(response(snapshot([]))), {
      tileServers: {
        "1": { url: "/tile/{z}/{x}/{y}.png", label: "ラスタ" },
        "2": { kind: "vector", style_url: "/vector.json", label: "ベクタ" },
      },
    });
    const { getBasemapController } = await import("../src/map/common/basemap-controller");
    const controller = getBasemapController(map)!;
    const initialLayer = controller.getLayer();
    dependencies.basemap.mockClear();
    document.querySelector<HTMLInputElement>("#live-map-tile-2")!.click();
    expect(controller.isPending()).toBe(true);
    expect(dependencies.basemap).toHaveBeenCalledOnce();
    const waiting = controller.whenReady();
    document.querySelector<HTMLInputElement>("#live-map-tile-1")!.click();
    expect(controller.isPending()).toBe(false);
    finishVector();
    await waiting;
    expect(controller.getLayer()).toBe(initialLayer);
    expect(controller.getSelectedId()).toBe("1");
    expect(document.querySelector<HTMLInputElement>(".tile-radio:checked")!.value).toBe("1");
    expect(dependencies.basemap).toHaveBeenCalledOnce();
    expect(dependencies.basemapMessage.show).not.toHaveBeenCalled();
  });
});
