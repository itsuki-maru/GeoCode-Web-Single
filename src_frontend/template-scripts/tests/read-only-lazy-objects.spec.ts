import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Marked } from "marked";
import { initializeReadOnlyMapPage } from "../src/map/read-only-page";
import type { AiDefinition } from "../src/ai/types";
import { finishAnswerPreview } from "../src/map/answer-preview";
import type { AnotherMapBootstrap } from "../src/map/types";
import {
  createPrintPreview,
  createReadOnlySnapshotPrintPreview,
} from "../src/map/print/print-preview";
import type { ReadOnlyPrintSnapshot } from "../src/map/print/read-only-print-snapshot";
import { createAnswerPrintSnapshot } from "../src/map/print/answer-print-state";
import { installAnswerFilter } from "../src/map/answer-filter";
import { readMapBootstrap } from "../src/map/bootstrap";
import { setMapCacheHours } from "../src/map/common/map-cache-duration";

const temporaryImage = vi.hoisted(() => ({ open: vi.fn(), dispose: vi.fn() }));
const createTemporaryPreview = vi.hoisted(() => vi.fn(() => temporaryImage));
vi.mock("../src/map/common/temporary-image-preview", () => ({
  createTemporaryImagePreview: createTemporaryPreview,
}));

// 地図の表示経路を実行し、AI通信は行わない。
const chat = vi.hoisted(() => ({
  apply: vi.fn(),
  evaluatePreset: vi.fn(),
  preparePresetPage: vi.fn(),
  recallPreset: vi.fn(),
  setAppliedDefinition: vi.fn(),
}));
vi.mock("../src/ai/chat", () => ({
  createAiChat: (options: Parameters<typeof import("../src/ai/chat").createAiChat>[0]) => {
    chat.apply.mockImplementation(options.apply);
    chat.evaluatePreset.mockImplementation(options.evaluatePreset!);
    chat.preparePresetPage.mockImplementation(options.preparePresetPage!);
    chat.recallPreset.mockImplementation(options.onRecallPreset!);
    return {
      open: vi.fn(),
      dispose: vi.fn(),
      setAppliedDefinition: chat.setAppliedDefinition,
      applyDefinition: async (definition: AiDefinition, signal: AbortSignal) => {
        await options.applyPreset!(options.evaluatePreset!(definition), signal);
      },
    };
  },
}));

// アプリケーションと同じ Leaflet を使用し、jsdom に必要な SVG 機能を補う。
Object.assign(SVGSVGElement.prototype, { createSVGRect: () => ({}) });
const require = createRequire(import.meta.url);
const leaflet = require("leaflet");
let runtime: ReturnType<typeof initializeReadOnlyMapPage> | undefined;
let preview: ReturnType<typeof createPrintPreview> | undefined;
const flush = () => new Promise<void>((done) => setTimeout(done, 0));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
const marker = (id: string) => ({
  id: `m-${id}`,
  layer_id: id,
  marker_name: `marker ${id}`,
  latitude: 35.68,
  longitude: 139.76,
  detail: "",
  update_at: "",
});
const shape = (id: string) => ({
  id: `s-${id}`,
  layer_id: id,
  shape_type: "circle",
  name: `shape ${id}`,
  user_id: "user",
  geojson: {
    type: "Feature",
    properties: { radius: 100 },
    geometry: { type: "Point", coordinates: [139.76, 35.68] },
  },
});
let fetchData: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  vi.stubGlobal("L", leaflet);
  require("leaflet.markercluster");
  localStorage.clear();
  document.body.innerHTML = '<div id="map"></div>';
  const element = document.getElementById("map")!;
  Object.defineProperties(element, {
    clientWidth: { value: 800 },
    offsetWidth: { value: 800 },
    clientHeight: { value: 600 },
    offsetHeight: { value: 600 },
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  Object.assign(window, {
    L: leaflet,
    marked: new Marked(),
    filterXSS: (value: string) => value,
  });
  window.__GEOCODE_MAP_BOOTSTRAP__ = {
    page: "map-anather",
    isCluster: false,
    tileServers: {
      "1": {
        id: 1,
        layer_name: "base",
        label: "base",
        url: "https://example.test/{z}/{x}/{y}.png",
        attribution: "test",
        include_foreign_tiles: true,
      },
    },
    tileOverlays: [],
    initialView: { latitude: 35.68, longitude: 139.76, zoom: 14 },
    layers: Object.fromEntries(
      ["a", "b", "empty"].map((id) => [
        id,
        { id, layer_name: `group ${id}`, user_id: "user", is_master: false },
      ]),
    ),
    markers: {},
    shapes: [],
  };
  fetchData = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    const parsed = new URL(String(url), "http://localhost");
    const id = parsed.searchParams.get("layer") ?? parsed.searchParams.get("layer_id");
    return new Response(
      JSON.stringify(parsed.pathname === "/shapes" ? [shape(id!)] : { [`m-${id}`]: marker(id!) }),
    );
  });
  vi.stubGlobal("fetch", fetchData);
});
afterEach(() => {
  preview?.dispose();
  preview = undefined;
  runtime?.map.remove();
  runtime = undefined;
  document.body.replaceChildren();
  delete window.__GEOCODE_MAP_BOOTSTRAP__;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const checkbox = (id: string) =>
  document
    .querySelector(`[data-layer-load-id="${id}"]`)!
    .closest("label")!
    .querySelector<HTMLInputElement>("input")!;
const status = (id: string) =>
  document.querySelector(`[data-layer-load-id="${id}"] .layer-object-load-state`)!.textContent;
const mapLegend = () => document.querySelector<HTMLElement>(".map-color-legend-live");
const legendLabels = () =>
  [...document.querySelectorAll(".map-color-legend-live li")].map((item) => item.textContent);
const printMapButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "地図を印刷",
  );

describe("lazy groups in the actual read-only map runtime", () => {
  it("全画面地図の左上で操作欄のスクロールと地図操作を分ける", () => {
    runtime = initializeReadOnlyMapPage("map-anather");
    const container = document.getElementById("map")!;
    const controls = container.querySelector<HTMLElement>(".leaflet-top.leaflet-left")!;
    Object.defineProperties(controls, {
      clientWidth: { value: 270 },
      clientHeight: { value: 400 },
      scrollHeight: { value: 600, configurable: true },
    });
    vi.spyOn(controls, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 285, 400));
    const move = (x: number, y: number) =>
      container.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y }));
    move(277, 100);
    expect(controls.style.pointerEvents).toBe("auto");
    move(277, 420);
    expect(controls.style.pointerEvents).toBe("");
    move(140, 100);
    expect(controls.style.pointerEvents).toBe("");

    const mapWheel = vi.fn();
    container.addEventListener("wheel", mapWheel);
    controls.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    expect(mapWheel).not.toHaveBeenCalled();
    Object.defineProperty(controls, "scrollHeight", { value: 400 });
    move(277, 100);
    expect(controls.style.pointerEvents).toBe("");
    controls.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    expect(mapWheel).toHaveBeenCalledOnce();
  });

  it("期限内は再描画せず、期限境界と0時間の再選択で編集・削除・他レイヤへの移動を反映する", async () => {
    const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__ as AnotherMapBootstrap;
    bootstrap.tileVisibilityAccountId = "user";
    const key = "geocode-web:map-account:" + location.origin + "/";
    localStorage.setItem(key, "user");
    setMapCacheHours("/", "user", 1);
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    try {
      runtime = initializeReadOnlyMapPage("map-anather");
      checkbox("a").click();
      await vi.waitFor(() => expect(runtime!.markers["marker-m-a"]).toBeDefined());
      const old = runtime.markers["marker-m-a"];
      checkbox("a").click();
      clock.mockReturnValue(start + 3599999);
      checkbox("a").click();
      await flush();
      expect(fetchData).toHaveBeenCalledTimes(2);
      expect(runtime.markers["marker-m-a"]).toBe(old);

      checkbox("a").click();
      clock.mockReturnValue(start + 3600000);
      fetchData
        .mockResolvedValueOnce(Response.json({ "m-a": { ...marker("a"), latitude: 35.69 } }))
        .mockResolvedValueOnce(Response.json([]));
      checkbox("a").click();
      await vi.waitFor(() => expect(runtime!.markers["marker-m-a"]?.getLatLng().lat).toBe(35.69));
      expect(runtime.shapeRenderer.getRecord("s-a")).toBeNull();
      expect(runtime.map.hasLayer(old)).toBe(false);
      expect(fetchData).toHaveBeenCalledTimes(4);

      setMapCacheHours("/", "user", 0);
      fetchData
        .mockResolvedValueOnce(Response.json({ "m-a": { ...marker("a"), layer_id: "b" } }))
        .mockResolvedValueOnce(Response.json([{ ...shape("a"), layer_id: "b", name: "移動後" }]));
      checkbox("b").click();
      await vi.waitFor(() =>
        expect(runtime!.shapeRenderer.getRecord("s-a")).toMatchObject({ name: "移動後" }),
      );
      expect(bootstrap.markers["m-a"]!.layer_id).toBe("b");
      expect(bootstrap.shapes.map((s) => s.id)).toEqual(["s-a"]);
      checkbox("b").click();
      fetchData
        .mockResolvedValueOnce(new Response(null, { status: 500 }))
        .mockResolvedValueOnce(Response.json([]));
      checkbox("b").click();
      await vi.waitFor(() => expect(runtime!.getObjectLoadStatus().failed).toBe(true));
      expect(runtime.markers["marker-m-a"]).toBeUndefined();
      expect(runtime.shapeRenderer.getRecord("s-a")).toBeNull();
      expect(fetchData).toHaveBeenCalledTimes(8);
    } finally {
      clock.mockRestore();
      localStorage.clear();
    }
  });
  it("保存条件は選択中の読み込み済み地物だけを使い、直前に隠した地物も別条件で復元する", async () => {
    runtime = initializeReadOnlyMapPage("map-anather");
    const all = { type: "filter", expression: { op: "all" } };
    checkbox("a").click();
    await vi.waitFor(() =>
      expect(chat.evaluatePreset(all).targets).toEqual(["marker:m-a", "shape:s-a"]),
    );
    const loadLayer = fetchData.getMockImplementation()!;
    fetchData.mockImplementation((url, init) => {
      if (url === "/common-forms") return Promise.resolve(Response.json([]));
      if (url === "/form-answers/map-filter")
        return Promise.resolve(Response.json({ forms: [], fields: [] }));
      return loadLayer(url, init);
    });
    const presets = ["marker", "shape"].map((query1) => ({
      schema_version: 2,
      kind: "filter",
      id: query1,
      name: query1,
      create_at: "",
      display: { form_label: null, fields: [] },
      definition: { type: "filter", expression: { op: "text", query1 } },
    }));
    const page = new AbortController();
    await chat.preparePresetPage(presets, page.signal);
    const reads = fetchData.mock.calls.length;
    const search = document.querySelector<HTMLDialogElement>(".advanced-map-search")!;
    search.showModal = () => {
      search.open = true;
    };
    search.close = () => {
      search.open = false;
    };
    await chat.recallPreset(presets[0]);
    expect(search.open).toBe(true);
    const previous = chat.evaluatePreset(presets[0]!.definition);
    await chat.apply(previous, new AbortController().signal);
    expect(runtime!.getShareSnapshot().shapes).toEqual([]);
    await chat.recallPreset(presets[1]);
    const shapes = chat.evaluatePreset(presets[1]!.definition);
    expect(shapes.targets).toEqual(["shape:s-a"]);
    await chat.apply(shapes, new AbortController().signal);
    expect(runtime!.getShareSnapshot().shapes.map((record) => record.id)).toEqual(["s-a"]);
    expect(fetchData).toHaveBeenCalledTimes(reads);
    page.abort();

    const beforeList = fetchData.getMockImplementation()!;
    fetchData.mockImplementation((url, init) =>
      String(url).startsWith("/form-answers/map-presets?")
        ? Promise.resolve(Response.json({ items: presets, total: 2 }))
        : beforeList(url, init),
    );
    for (const dialog of document.querySelectorAll("dialog")) {
      dialog.showModal = () => {
        dialog.open = true;
      };
      dialog.close = () => {
        dialog.open = false;
      };
    }
    [...search.querySelectorAll("button")]
      .find((button) => button.textContent === "保存した検索条件")!
      .click();
    const apply = () =>
      document.querySelector<HTMLButtonElement>('[data-preset-apply-id="marker"]');
    await vi.waitFor(() => expect(apply()).not.toBeNull());
    apply()!.click();
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="絞り込み完了"][open]')).not.toBeNull(),
    );
    expect(runtime!.getShareSnapshot().shapes).toEqual([]);
    const list = document.querySelector<HTMLDialogElement>(
      '.map-preset-dialog[aria-label="保存した検索条件"][open]',
    )!;
    expect(list).not.toBeNull();
    document.querySelector<HTMLButtonElement>('[aria-label="絞り込み完了"] button')!.click();
    expect(document.activeElement).toBe(apply());
    [...list.querySelectorAll("button")].find((button) => button.textContent === "閉じる")!.click();

    checkbox("b").click();
    await vi.waitFor(() => expect(chat.evaluatePreset(all).targets).toHaveLength(4));
    checkbox("a").click();
    expect(chat.evaluatePreset(all).targets).toEqual(["marker:m-b", "shape:s-b"]);
  });
  it("共有では論理表示対象だけを複製し、画面外の未描画図形と空グループも保持する", async () => {
    const original = fetchData.getMockImplementation()!;
    fetchData.mockImplementation(async (url, init) => {
      if (String(url).startsWith("/shapes") && String(url).includes("layer_id=b")) {
        const distant = shape("b");
        distant.geojson.geometry.coordinates = [130, 32];
        return new Response(JSON.stringify([distant]));
      }
      if (String(url).includes("=empty"))
        return new Response(JSON.stringify(String(url).startsWith("/shapes") ? [] : {}));
      return original(url, init);
    });
    runtime = initializeReadOnlyMapPage("map-anather");
    for (const id of ["a", "b", "empty"]) checkbox(id).click();
    await vi.waitFor(() => expect(Object.keys(runtime!.markers)).toHaveLength(2));
    expect(mapLegend()?.hidden ?? true).toBe(true);
    runtime.setAnswerTargets(["marker:m-a", "shape:s-b"]);
    (runtime as any).answerColoring.apply({
      version: 1,
      rules: [
        { id: "marker", label: "マーカーの分類", color: "#123456" },
        { id: "excluded", label: "除外した分類", color: "#234567" },
        { id: "shape", label: "画面外の図形の分類", color: "#345678" },
      ],
      targets: { "marker:m-a": "marker", "marker:m-b": "excluded", "shape:s-b": "shape" },
    });
    const legend = mapLegend()!;
    expect(legendLabels()).toEqual(["マーカーの分類", "画面外の図形の分類"]);
    expect(legend.hidden).toBe(false);
    legend.style.width = "220px";
    const snapshot = runtime.getShareSnapshot();
    expect(Object.keys(snapshot.layers)).toEqual(["a", "b", "empty"]);
    expect(Object.keys(snapshot.markers)).toEqual(["m-a"]);
    expect(snapshot.shapes.map((s) => s.id)).toEqual(["s-b"]);
    expect(runtime.shapeLayers["shape-s-b"]).toBeUndefined();
    expect(JSON.stringify(snapshot)).not.toContain("m-b");
    expect(JSON.stringify(snapshot)).not.toContain("s-a");
    const query = document.querySelector<HTMLInputElement>(".marker-search-input")!;
    query.value = "matches nothing";
    query.dispatchEvent(new Event("input"));
    expect(runtime.getShareSnapshot().markers).toEqual({});
    expect(runtime.getShareSnapshot().shapes).toEqual([]);
    expect(legend.hidden).toBe(true);
    query.value = "";
    query.dispatchEvent(new Event("input"));
    expect(mapLegend()).toBe(legend);
    expect(legend.hidden).toBe(false);
    expect(legend.style.width).toBe("220px");
    (runtime as any).answerColoring.apply(null);
    expect(legend.hidden).toBe(true);
  });

  it.each(["temporary-map", "temporary-map-mobile", "map-anather"] as const)(
    "%s のマーカー画像は一時共有ならページ内で開き、全画面なら親に通知する",
    (page) => {
      const path = "/static/images/photo.png";
      window.__GEOCODE_MAP_BOOTSTRAP__ = {
        ...(window.__GEOCODE_MAP_BOOTSTRAP__ as AnotherMapBootstrap),
        page,
        isMaster: false,
        isChecked: true,
        isMapUiHidden: false,
        markers: { "m-a": { ...marker("a"), detail: `![写真](${path})` } },
        shapes: page === "map-anather" ? [] : {},
      };
      runtime = initializeReadOnlyMapPage(page);
      runtime.markers["marker-m-a"].getPopup().setLatLng([35.68, 139.76]).openOn(runtime.map);
      const image = document.querySelector<HTMLImageElement>(
        ".leaflet-popup img.marker-preview-image",
      )!;
      expect(image.getAttribute("src")).toBe(`${path}?thumb=true`);
      const post = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
      temporaryImage.open.mockClear();
      image.click();
      if (page === "map-anather") {
        expect(post).toHaveBeenCalledExactlyOnceWith(
          { type: "callParentFunction", message: path },
          "*",
        );
        expect(temporaryImage.open).not.toHaveBeenCalled();
      } else {
        expect(temporaryImage.open).toHaveBeenCalledExactlyOnceWith(path);
        expect(post).not.toHaveBeenCalled();
      }
    },
  );

  it.each([12, 15])("共有地図は保存された解除状態に閲覧時の下限 %i を適用する", (minZoom) => {
    const base = window.__GEOCODE_MAP_BOOTSTRAP__ as AnotherMapBootstrap;
    const state = {
      view: { latitude: 36, longitude: 140, zoom: 12 },
      tileServerId: "1",
      overlays: {},
      layerIds: [],
      markersVisible: true,
      shapesVisible: true,
      shapeNamesVisible: false,
      clusteringEnabled: false,
    };
    window.__GEOCODE_MAP_BOOTSTRAP__ = {
      ...base,
      page: "temporary-map",
      isMaster: false,
      isChecked: false,
      isMapUiHidden: false,
      layers: {},
      markers: {},
      shapes: {},
      clusteringMinZoom: minZoom,
      shareSnapshot: { version: 1, state, tileServers: base.tileServers, tileOverlays: [] },
    };
    runtime = initializeReadOnlyMapPage("temporary-map");
    const input = document.querySelector<HTMLInputElement>(".marker-clustering-control input")!;
    expect(input.checked).toBe(minZoom === 15);
    expect(input.disabled).toBe(minZoom === 15);
  });

  it.each(["temporary-map", "temporary-map-mobile"] as const)(
    "共有地図（%s）は保存した地図と色分けの凡例を復元し、追加データを取得しない",
    async (page) => {
      const base = window.__GEOCODE_MAP_BOOTSTRAP__ as AnotherMapBootstrap;
      const otherTile = {
        ...base.tileServers["1"]!,
        id: 2,
        layer_name: "saved",
        label: "保存背景",
        url: "https://example.test/saved/{z}/{x}/{y}.png",
      };
      const state = {
        view: { latitude: 36, longitude: 140, zoom: 8 },
        tileServerId: "2",
        overlays: { flood: false, hazard: true },
        layerIds: ["a", "empty"],
        markerIds: ["m-a"],
        shapeIds: ["s-a"],
        markersVisible: true,
        shapesVisible: true,
        shapeNamesVisible: false,
        clusteringAllowed: false,
        clusteringEnabled: false,
        coloring: {
          version: 1 as const,
          rules: [
            { id: "r", label: "<img src=x>保存分類", color: "#123456" },
            { id: "s", label: "図形の分類", color: "#234567" },
            { id: "unused", label: "共有に含まれない分類", color: "#345678" },
          ],
          targets: { "marker:m-a": "r", "shape:s-a": "s" },
        },
      };
      const tile = {
        id: "flood",
        name: "洪水",
        url: "https://example.test/{z}/{x}/{y}.png",
        attribution: "test",
        min_zoom: 0,
        max_zoom: 22,
        opacity: 0.4,
        sort_order: 1,
      };
      const saved = {
        version: 1,
        state,
        tileServers: { ...base.tileServers, "2": otherTile },
        tileOverlays: [
          tile,
          {
            ...tile,
            id: "hazard",
            name: "ハザード",
            sort_order: 2,
            url: "https://example.test/hazard/{z}/{x}/{y}.png",
          },
        ],
      };
      localStorage.setItem("geocode-web:marker-visible", "false");
      localStorage.setItem("geocode-web:shape-name-visible", "true");
      window.__GEOCODE_MAP_BOOTSTRAP__ = {
        ...base,
        page,
        isMaster: false,
        isChecked: false,
        isMapUiHidden: page === "temporary-map-mobile",
        markers: { "m-a": marker("a") },
        shapes: { "s-a": shape("a") },
        tileServers: saved.tileServers,
        tileOverlays: saved.tileOverlays,
        shareSnapshot: saved,
      };
      const addTile = vi.spyOn(leaflet.TileLayer.prototype, "onAdd");
      runtime = initializeReadOnlyMapPage(page);
      expect(Boolean(printMapButton())).toBe(page === "temporary-map");
      await runtime.shapeRenderer.whenIdle();
      expect(runtime.map.getCenter().lat).toBe(36);
      expect(runtime.map.getCenter().lng).toBe(140);
      expect(runtime.map.getZoom()).toBe(8);
      expect(runtime.getPrintState()).toMatchObject({
        tileServerId: "2",
        layerIds: ["a", "empty"],
        markersVisible: true,
        shapesVisible: true,
        shapeNamesVisible: false,
        clusteringAllowed: false,
        overlays: { flood: false, hazard: true },
      });
      expect(runtime.markers["marker-m-a"].options.icon.options.className).toBe(
        "answer-value-marker",
      );
      const legend = mapLegend()!;
      expect(legend.hidden).toBe(false);
      expect(legend.classList.contains("is-hidden")).toBe(false);
      expect(legendLabels()).toEqual(["<img src=x>保存分類", "図形の分類"]);
      expect(legend.querySelector("img")).toBeNull();
      expect(fetchData).not.toHaveBeenCalled();
      expect(addTile.mock.contexts.map((layer: any) => layer._url)).toEqual([
        otherTile.url,
        saved.tileOverlays[1]!.url,
      ]);
      runtime.map.setView([35.68, 139.76], 16, { animate: false });
      await runtime.shapeRenderer.whenIdle();
      expect(runtime.shapeLayers["shape-s-a"].options.color).toBe("#234567");
      const markers = [
        ...document.querySelectorAll<HTMLLabelElement>(".leaflet-control-layers label"),
      ]
        .find((label) => label.textContent.trim() === "マーカー")
        ?.querySelector<HTMLInputElement>("input");
      expect(markers?.checked).toBe(true);
      markers!.click();
      expect(legendLabels()).toEqual(["図形の分類"]);
      markers!.click();
      expect(legendLabels()).toEqual(["<img src=x>保存分類", "図形の分類"]);
      expect(document.querySelector('[data-layer-load-id="b"]')).toBeNull();
    },
  );

  it.each([
    { snapshotShare: false, version: 1 as const },
    { snapshotShare: true, version: 1 as const },
    { snapshotShare: true, version: 2 as const },
  ])(
    "共有地図の印刷（$snapshotShare、v$version）には表示条件を満たす配信済みの地物だけを使う",
    async ({ snapshotShare, version }) => {
      Object.defineProperties(HTMLDialogElement.prototype, {
        showModal: {
          configurable: true,
          value(this: HTMLDialogElement) {
            this.setAttribute("open", "");
          },
        },
        close: {
          configurable: true,
          value(this: HTMLDialogElement) {
            this.removeAttribute("open");
          },
        },
      });
      const base = window.__GEOCODE_MAP_BOOTSTRAP__ as AnotherMapBootstrap;
      const tileServers = {
        "1": { ...base.tileServers["1"]!, min_zoom: 0, max_zoom: 18 },
        ...(version === 2
          ? {
              "2": {
                ...base.tileServers["1"]!,
                id: 2,
                kind: "vector" as const,
                style_url: "/assets/vector-style.json",
                min_zoom: 0,
                max_zoom: 18,
              },
            }
          : {}),
      };
      const state = {
        view: base.initialView,
        tileServerId: "1",
        overlays: {},
        layerIds: ["a", "b"],
        markersVisible: true,
        shapesVisible: true,
        shapeNamesVisible: true,
        clusteringAllowed: false,
        coloring: {
          version: 1,
          rules: [
            { id: "included", label: "印刷対象", color: "#123456" },
            { id: "excluded", label: "除外分類", color: "#234567" },
          ],
          targets: { "marker:m-a": "included", "shape:s-b": "excluded" },
        },
      };
      window.__GEOCODE_MAP_BOOTSTRAP__ = {
        ...base,
        page: "temporary-map",
        isMaster: false,
        isChecked: true,
        isMapUiHidden: false,
        tileServers,
        markers: { "m-a": { ...marker("a"), marker_name: "残す地点" }, "m-b": marker("b") },
        shapes: { "s-a": { ...shape("a"), name: "残す図形" }, "s-b": shape("b") },
        shareSnapshot: snapshotShare ? { version, state, tileServers, tileOverlays: [] } : null,
      };
      runtime = initializeReadOnlyMapPage("temporary-map");
      const search = document.querySelector<HTMLInputElement>(".marker-search-input")!;
      search.value = "残す";
      search.dispatchEvent(new Event("input"));
      printMapButton()!.click();

      const frame = document.querySelector<HTMLIFrameElement>(".map-print-host iframe")!;
      expect(frame, document.querySelector("dialog[open]")?.textContent ?? "").not.toBeNull();
      expect(new URL(frame.src).pathname).toBe("/assets/read-only-map-print.html");
      const sent = vi.spyOn(frame.contentWindow!, "postMessage");
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          origin: location.origin,
          data: { type: "printReady", requestId: frame.name },
        }),
      );
      await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
      const snapshot: ReadOnlyPrintSnapshot = sent.mock.calls[0]![0].snapshot;
      expect(snapshot.snapshotShare).toBe(snapshotShare);
      expect(snapshot.version).toBe(version);
      expect(Object.keys(snapshot.markers)).toEqual(["m-a"]);
      expect(snapshot.shapes.map(({ id }) => id)).toEqual(["s-a"]);
      expect(snapshot.state.coloring?.rules.map(({ label }) => label) ?? []).toEqual(
        snapshotShare ? ["印刷対象"] : [],
      );
      expect(JSON.stringify(snapshot)).not.toMatch(/m-b|s-b|除外分類/);

      // 元画面のbootstrapに除外地物が残っていても、印刷側は転送済みの集合だけを描画する。
      temporaryImage.dispose.mockClear();
      runtime.map.remove();
      runtime = undefined;
      expect(temporaryImage.dispose).toHaveBeenCalledOnce();
      createTemporaryPreview.mockClear();
      preview = createReadOnlySnapshotPrintPreview(snapshot, () => {}, {
        requestId: "test-print",
        parentOrigin: location.origin,
      });
      expect(createTemporaryPreview).not.toHaveBeenCalled();
      if (snapshotShare) {
        const bootstrap = (window as any).__GEOCODE_MAP_BOOTSTRAP__;
        // 印刷側は引数のbootstrapを使用するため、元画面のsnapshotも変更しない。
        expect(bootstrap.shareSnapshot.version).toBe(version);
      }
      const bulk = document.querySelector<HTMLButtonElement>(
        "#print-layers .layer-bulk-toggle-control button",
      )!;
      bulk.click();
      bulk.click();
      const markerLabels: string[] = [];
      preview.map.eachLayer((layer: any) => {
        if (layer instanceof leaflet.Marker)
          markerLabels.push(layer.getTooltip()?.getContent() || "");
      });
      expect(markerLabels.join(" ")).toContain("残す地点");
      expect(markerLabels.join(" ")).not.toContain("marker b");
      expect(document.querySelector(".map-color-legend-live")).toBeNull();
      expect(document.querySelector(".answer-print-legend")?.textContent ?? "").toBe(
        snapshotShare ? "凡例印刷対象" : "",
      );
      expect(fetchData).not.toHaveBeenCalled();
    },
  );

  it("データ取得中や取得失敗時に共有スナップショットを作成しない", async () => {
    const pending = deferred<Response>();
    fetchData.mockReturnValueOnce(pending.promise);
    runtime = initializeReadOnlyMapPage("map-anather");
    checkbox("a").click();
    expect(() => runtime!.getShareSnapshot()).toThrow("完了後");
    pending.resolve(new Response("failure", { status: 500 }));
    await vi.waitFor(() => expect(runtime!.getObjectLoadStatus().failed).toBe(true));
    expect(() => runtime!.getShareSnapshot()).toThrow("再チェック");
  });

  it("遅延読み込みしたマーカーと図形にも色分けを適用し、未登録の対象を隠さずに印刷へ色分けを引き継ぐ", async () => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value() {
        this.setAttribute("open", "");
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value() {
        this.removeAttribute("open");
      },
    });
    const originalFetch = fetchData.getMockImplementation()!;
    fetchData.mockImplementation(async (url, init) => {
      if (String(url) === "/common-forms")
        return new Response(
          JSON.stringify([
            { id: "form", version: 1, form_title: "設備", form_schema: { fields: [] } },
          ]),
        );
      if (String(url) === "/form-answers/map-filter") {
        const body = JSON.parse(String(init?.body));
        const targets = body.options_only ? [] : ["marker:m-b", "shape:s-b"];
        return new Response(
          JSON.stringify({
            as_of: "2026-10-30T00:00:00Z",
            forms: [{ id: "form", label: "設備" }],
            fields: [{ id: "n", label: "年数", field_type: "number", choices: [] }],
            targets,
            target_count: targets.length,
            answer_count: targets.length,
          }),
        );
      }
      return originalFetch(url, init);
    });
    runtime = initializeReadOnlyMapPage("map-anather");
    checkbox("a").click();
    await vi.waitFor(() => expect(runtime!.markers["marker-m-a"]).toBeDefined());
    const open = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "詳しい検索と色分け",
    )!;
    expect(open).toBeDefined();
    open.click();
    await vi.waitFor(() =>
      expect(
        document
          .querySelector('dialog[aria-label="詳しい検索と色分け"]')!
          .getAttribute("aria-busy"),
      ).toBe("false"),
    );
    const form = document.querySelector<HTMLSelectElement>('[aria-label="色分けの共通フォーム"]')!;
    form.value = "form";
    form.dispatchEvent(new Event("change"));
    const button = (text: string) =>
      [...document.querySelectorAll<HTMLButtonElement>("dialog button")].find(
        (b) => b.textContent === text,
      )!;
    await vi.waitFor(() => expect(button("分類を追加").disabled).toBe(false));
    button("分類を追加").click();
    const input = document.querySelector<HTMLInputElement>('[aria-label="色分けの条件値"]')!;
    input.value = "50";
    input.dispatchEvent(new Event("input"));
    button("色分け実行").click();
    await vi.waitFor(() =>
      expect((runtime as any).answerColoring.getState()?.targets["marker:m-b"]).toBeDefined(),
    );
    expect(mapLegend()?.hidden ?? true).toBe(true);
    expect(runtime.map.hasLayer(runtime.markers["marker-m-a"])).toBe(true);
    checkbox("b").click();
    await vi.waitFor(() =>
      expect(runtime!.markers["marker-m-b"]?.options.icon.options.className).toBe(
        "answer-value-marker",
      ),
    );
    await runtime.shapeRenderer.whenIdle();
    expect(runtime.shapeLayers["shape-s-b"].options.color).toBe("#d73027");
    expect(mapLegend()?.hidden).toBe(false);
    expect(legendLabels()).toHaveLength(1);
    expect(runtime.getPrintState()).toMatchObject({
      markerIds: null,
      shapeIds: null,
      coloring: { targets: { "marker:m-b": "color-1", "shape:s-b": "color-1" } },
    });
    const filterForm = document.querySelector<HTMLSelectElement>(
      'dialog[aria-label="詳しい検索と色分け"] select',
    )!;
    filterForm.value = "form";
    filterForm.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(button("絞り込み実行").disabled).toBe(false));
    button("絞り込み実行").click();
    await vi.waitFor(() =>
      expect(runtime!.map.hasLayer(runtime!.markers["marker-m-a"])).toBe(false),
    );
    const undo = await chat.apply({ type: "reset" }, new AbortController().signal);
    expect(runtime.map.hasLayer(runtime.markers["marker-m-a"])).toBe(true);
    expect(runtime.getPrintState().coloring).toBeUndefined();
    await undo();
    expect(runtime.map.hasLayer(runtime.markers["marker-m-a"])).toBe(false);
    expect(runtime.getPrintState().coloring?.targets["marker:m-b"]).toBeDefined();
    button("属性条件を解除").click();
    await vi.waitFor(() =>
      expect(runtime!.map.hasLayer(runtime!.markers["marker-m-a"])).toBe(true),
    );
    expect(runtime.getPrintState().coloring?.targets["marker:m-b"]).toBeDefined();
    button("色分け解除").click();
    await vi.waitFor(() => expect((runtime as any).answerColoring.getState()).toBeNull());
    expect(mapLegend()?.hidden ?? true).toBe(true);
    expect(runtime.markers["marker-m-b"].options.icon.options.className).not.toBe(
      "answer-value-marker",
    );
  });
  it("standalone attribute search masks later loaded layers and combines with text until explicitly cleared", async () => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value() {
        this.setAttribute("open", "");
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value() {
        this.removeAttribute("open");
      },
    });
    const originalFetch = fetchData.getMockImplementation()!;
    fetchData.mockImplementation(async (url, init) => {
      if (String(url) === "/common-forms")
        return new Response(
          JSON.stringify([
            { id: "form", version: 1, form_title: "記録", form_schema: { fields: [] } },
          ]),
        );
      if (String(url) === "/form-answers/map-filter") {
        const body = JSON.parse(String(init?.body));
        expect(body.scope).toEqual({ kind: "layers", layer_ids: null });
        const targets = body.options_only ? [] : ["marker:m-b", "shape:s-b"];
        return new Response(
          JSON.stringify({
            as_of: "2026-10-30T00:00:00Z",
            forms: [{ id: "form", label: "記録" }],
            fields: [],
            targets,
            target_count: targets.length,
            answer_count: targets.length,
          }),
        );
      }
      return originalFetch(url, init);
    });
    runtime = initializeReadOnlyMapPage("map-anather");
    const open = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "詳しい検索と色分け",
    )!;
    expect(open).toBeDefined();
    const controlStyle = document.createElement("style");
    controlStyle.textContent = readFileSync(resolve("../frontend/public/map-controls.css"), "utf8");
    document.head.append(controlStyle);
    try {
      const names = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "マーカー名表示",
      )!;
      const appearance = (button: HTMLElement) => {
        const css = getComputedStyle(button);
        return [css.fontSize, css.fontWeight, css.padding, css.borderRadius, css.backgroundColor];
      };
      expect(appearance(open)).toEqual(appearance(names));
    } finally {
      controlStyle.remove();
    }
    open.click();
    await vi.waitFor(() =>
      expect(document.querySelector("dialog select option[value='form']")).not.toBeNull(),
    );
    const form = document.querySelector<HTMLSelectElement>("dialog select")!;
    form.value = "form";
    form.dispatchEvent(new Event("change"));
    await vi.waitFor(() =>
      expect(
        document
          .querySelector('dialog[aria-label="詳しい検索と色分け"]')
          ?.getAttribute("aria-busy"),
      ).toBe("false"),
    );
    [...document.querySelectorAll<HTMLButtonElement>("dialog button")]
      .find((b) => b.textContent === "絞り込み実行")!
      .click();
    await vi.waitFor(() => expect(open.getAttribute("aria-pressed")).toBe("true"));
    checkbox("a").click();
    checkbox("b").click();
    await vi.waitFor(() => expect(runtime!.getShapeRecord("s-b")).not.toBeNull());
    await runtime.shapeRenderer.whenIdle();
    expect(runtime.getVisibleShapeIds()).toEqual(["s-b"]);
    expect(runtime.map.hasLayer(runtime.markers["marker-m-a"])).toBe(false);
    expect(runtime.map.hasLayer(runtime.markers["marker-m-b"])).toBe(true);
    const input = document.getElementById("marker-search-input") as HTMLInputElement;
    input.value = "no match";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(runtime.getVisibleShapeIds()).toEqual([]);
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(runtime.getVisibleShapeIds()).toEqual(["s-b"]);
    checkbox("b").click();
    checkbox("b").click();
    expect(runtime.getVisibleShapeIds()).toEqual(["s-b"]);
    open.click();
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>("dialog button")]
      .find((b) => b.textContent === "属性条件を解除")!
      .click();
    expect(new Set(runtime.getVisibleShapeIds())).toEqual(new Set(["s-a", "s-b"]));
  });
  it.each([
    { mobile: false, references: false },
    { mobile: true, references: false },
    { mobile: false, references: true },
    { mobile: true, references: true },
  ])(
    "登録JSON blockは現在位置・全対象・Unicode本文の切替を維持する（%j）",
    async ({ mobile, references }) => {
      const previousUrl = location.href;
      try {
        document.body.classList.remove("map-mobile-controls");
        history.replaceState({}, "", mobile ? "?map_ui=mobile" : "?");
        const free = "自由漢字𠮷 e\u0301";
        const answers = "**登録🙂**";
        const body = `${free}\n\n${answers}`;
        const record = shape("a");
        const view = { latitude: 35.68, longitude: 139.76, zoom: 14 };
        const data = {
          ...(window.__GEOCODE_MAP_BOOTSTRAP__ as Record<string, unknown>),
          page: "form-answer-map",
          markers: { "m-a": { ...marker("a"), detail: body } },
          shapes: [
            {
              ...record,
              geojson: {
                ...record.geojson,
                properties: { ...record.geojson.properties, memo: body },
              },
            },
          ],
          popupBodies: Object.fromEntries(
            ["marker:m-a", "shape:s-a"].map((id) => [
              id,
              {
                free_text: references ? `${free}\n\n` : free,
                managed_markdown: answers,
                sync_required: false,
              },
            ]),
          ),
          answerPreview: {
            answerCount: 3,
            targetCount: 2,
            query: { mode: "history", as_of: "2026-10-01T00:00:00Z" },
            targets: ["marker:m-a", "shape:s-a"],
            initialView: view,
            parentOrigin: location.origin,
            requestId: "json-body-runtime",
          },
        };
        if (references) {
          const transport = data as any;
          transport.normalBodyReferences = { version: 1, markers: ["m-a"], shapes: ["s-a"] };
          delete transport.markers["m-a"].detail;
          delete transport.shapes[0].geojson.properties.memo;
        }
        delete window.__GEOCODE_MAP_BOOTSTRAP__;
        const script = document.createElement("script");
        script.id = "geocode-map-bootstrap";
        script.type = "application/json";
        script.textContent = JSON.stringify(data);
        document.body.append(script);
        const bootstrap = readMapBootstrap();
        if (bootstrap.page !== "form-answer-map") throw Error("Wrong page");
        const post = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
        runtime = initializeReadOnlyMapPage("form-answer-map");
        await runtime.shapeRenderer.whenIdle();
        finishAnswerPreview(runtime, bootstrap, leaflet);
        expect(readMapBootstrap()).toBe(bootstrap);
        expect(bootstrap).not.toHaveProperty("normalBodyReferences");
        expect(bootstrap.markers["m-a"].detail).toBe(body);
        expect(bootstrap.shapes[0].geojson.geometry).toEqual(record.geojson.geometry);
        expect((bootstrap.shapes[0].geojson.properties as any).memo).toBe(body);
        expect(bootstrap.shapes[0].name).toBe(record.name);
        expect(bootstrap.markers["m-a"].marker_name).toBe(marker("a").marker_name);
        expect(document.getElementById("geocode-map-bootstrap")).toBeNull();
        expect(runtime.getVisibleShapeIds()).toEqual(["s-a"]);
        const actualView = runtime.getPrintState().view;
        expect(actualView.zoom).toBe(view.zoom);
        // Leaflet は invalidateSize 中に、初期中心位置を地図のピクセル単位に丸める。
        expect(
          runtime.map
            .project([actualView.latitude, actualView.longitude], view.zoom)
            .distanceTo(runtime.map.project([view.latitude, view.longitude], view.zoom)),
        ).toBeLessThanOrEqual(1);
        expect(document.body.classList.contains("map-mobile-controls")).toBe(mobile);
        expect(post).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "answer-map-ready",
            targetCount: 2,
            answerCount: 3,
            displayed: 2,
            query: data.answerPreview.query,
            targets: data.answerPreview.targets,
          }),
          location.origin,
        );
        runtime.markers["marker-m-a"]
          .getPopup()
          .setLatLng([view.latitude, view.longitude])
          .openOn(runtime.map);
        const select = document.querySelector<HTMLSelectElement>(".popup-content-toolbar select")!;
        await vi.waitFor(() => expect(select.options[0].disabled).toBe(false));
        for (const mode of ["free", "answers", "normal"]) {
          select.value = mode;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          const rendered = document.querySelector<HTMLElement>(".popup-content-body")!;
          if (mode === "free") expect(rendered.textContent?.trim()).toBe(free);
          if (mode === "answers")
            expect(rendered.querySelector("strong")?.textContent).toBe("登録🙂");
          if (mode === "normal") {
            expect(rendered.textContent).toContain(free);
            expect(rendered.querySelector("strong")?.textContent).toBe("登録🙂");
          }
        }
        runtime.shapeLayers["shape-s-a"].fire("click", {
          latlng: leaflet.latLng(view.latitude, view.longitude),
        });
        await vi.waitFor(() =>
          expect(
            document.querySelector<HTMLSelectElement>(".popup-content-toolbar select")!.options[0]
              .disabled,
          ).toBe(false),
        );
        expect(document.querySelector(".popup-content-title")?.textContent).toBe(record.name);
        expect(document.querySelector(".popup-content-body")?.textContent).toContain(free);
        const snapshot = createAnswerPrintSnapshot(bootstrap, runtime, ["marker:m-a", "shape:s-a"]);
        expect(snapshot.bootstrap.markers["m-a"].detail).toBe(body);
        expect((snapshot.bootstrap.shapes[0].geojson.properties as any).memo).toBe(body);
        expect(snapshot.bootstrap).not.toHaveProperty("normalBodyReferences");
        expect(fetchData).not.toHaveBeenCalled();
      } finally {
        history.replaceState({}, "", previousUrl);
      }
    },
  );

  it("縮尺によって図形が省略されても移動・拡大の案内を表示しない", async () => {
    const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__ as any;
    bootstrap.page = "form-answer-map";
    const record = shape("a");
    record.geojson.properties.radius = 1;
    bootstrap.shapes = [record];
    bootstrap.answerPreview = {
      query: {},
      targets: ["shape:s-a"],
      parentOrigin: location.origin,
      requestId: "small-shape-status",
    };
    runtime = initializeReadOnlyMapPage("form-answer-map");
    await runtime.shapeRenderer.whenIdle();
    expect(runtime.shapeRenderer.getStats()).toMatchObject({
      eligibleCount: 1,
      renderedCount: 0,
      pendingCount: 0,
    });
    const status = document.querySelector<HTMLElement>(".shape-render-status");
    expect(status?.hidden).toBe(true);
    expect(status?.textContent).toBe("");
  });

  it("同じ検索のまま地図を移動しても原本の長いメモを再走査しない", async () => {
    const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__ as any;
    bootstrap.page = "form-answer-map";
    const record = shape("a");
    let reads = 0;
    Object.defineProperty(record.geojson.properties, "memo", {
      get() {
        reads++;
        return "needle ".repeat(1000);
      },
    });
    bootstrap.shapes = [record];
    bootstrap.answerPreview = {
      query: {},
      targets: ["shape:s-a"],
      parentOrigin: location.origin,
      requestId: "search-cache",
    };
    const local = initializeReadOnlyMapPage("form-answer-map");
    runtime = local;
    await local.shapeRenderer.whenIdle();
    reads = 0;
    const input = document.getElementById("marker-search-input") as HTMLInputElement;
    input.value = "needle";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await local.shapeRenderer.whenIdle();
    expect(reads).toBe(1);
    local.map.setView([35.681, 139.761], 14, { animate: false });
    await local.shapeRenderer.whenIdle();
    expect(reads).toBe(1);
    input.value = "absent";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await local.shapeRenderer.whenIdle();
    expect(reads).toBe(2);
    expect(local.getVisibleShapeIds()).toEqual([]);
  });

  it("登録地図は画面外の図形を生成せず、検索対象を保持して移動後に生成する", async () => {
    const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__ as any;
    bootstrap.page = "form-answer-map";
    bootstrap.shapes = Array.from({ length: 80 }, (_, index) => {
      const record = shape("a");
      const far = index >= 40;
      return {
        ...record,
        id: `lazy-${index}`,
        name: `${far ? "far" : "near"} pipe ${index}`,
        geojson: {
          ...record.geojson,
          geometry: { type: "Point", coordinates: far ? [135.5, 34.69] : [139.76, 35.68] },
        },
      };
    });
    bootstrap.answerPreview = {
      query: {},
      targets: bootstrap.shapes.map((record: any) => `shape:${record.id}`),
      parentOrigin: location.origin,
      requestId: "lazy-viewport",
    };
    runtime = initializeReadOnlyMapPage("form-answer-map");
    await runtime.shapeRenderer.whenIdle();
    expect(runtime.getRenderableShapeIds()).toHaveLength(80);
    expect(runtime.getVisibleShapeIds()).toHaveLength(80);
    expect(Object.keys(runtime.shapeLayers)).toHaveLength(40);
    expect(runtime.shapeLayers["shape-lazy-40"]).toBeUndefined();
    const search = document.getElementById("marker-search-input") as HTMLInputElement;
    search.value = "far pipe";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(runtime.getVisibleShapeIds()).toHaveLength(40);
    expect(runtime.shapeRenderer.getStats().renderedCount).toBe(0);
    runtime.map.setView([34.69, 135.5], 14, { animate: false });
    await vi.waitFor(() => expect(runtime!.shapeRenderer.getStats().renderedCount).toBe(40));
    await runtime.shapeRenderer.whenIdle();
    expect(runtime.shapeLayers["shape-lazy-40"]).toBeDefined();
    expect(runtime.getVisibleShapeIds()).toHaveLength(40);
  });

  it("画面外の図形も検索でき、同じ検索の表示再判定ではメモを再走査しない", () => {
    const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__ as any;
    bootstrap.page = "form-answer-map";
    bootstrap.initialView = { latitude: 34.69, longitude: 135.5, zoom: 14 };
    const record = shape("a");
    const readMemo = vi.fn(() => "needle in a long memo");
    Object.defineProperty(record.geojson.properties, "memo", { enumerable: true, get: readMemo });
    bootstrap.shapes = [record];
    bootstrap.answerPreview = {
      query: {},
      targets: ["shape:s-a"],
      parentOrigin: location.origin,
      requestId: "search-cache",
    };
    runtime = initializeReadOnlyMapPage("form-answer-map");
    expect(readMemo).not.toHaveBeenCalled();
    const input = document.getElementById("marker-search-input") as HTMLInputElement;
    input.value = " NeEdLe ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(runtime.getVisibleShapeIds()).toEqual(["s-a"]);
    expect(readMemo).toHaveBeenCalledOnce();
    for (let i = 0; i < 3; i++) runtime.shapeRenderer.refresh();
    expect(runtime.getVisibleShapeIds()).toEqual(["s-a"]);
    expect(readMemo).toHaveBeenCalledOnce();
    input.value = "missing";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(runtime.getVisibleShapeIds()).toEqual([]);
    expect(readMemo).toHaveBeenCalledTimes(2);
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    runtime.shapeRenderer.refresh();
    expect(runtime.getVisibleShapeIds()).toEqual(["s-a"]);
    expect(readMemo).toHaveBeenCalledTimes(2);
  });

  it("共有地図は小図形を低縮尺で生成せず、拡大後に表示する", async () => {
    const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__ as any;
    Object.assign(bootstrap, {
      page: "temporary-map",
      isChecked: true,
      isMaster: false,
      isMapUiHidden: false,
      initialView: { latitude: 35.68, longitude: 139.76, zoom: 5 },
      shapes: { a: shape("a") },
    });
    runtime = initializeReadOnlyMapPage("temporary-map");
    await runtime.shapeRenderer.whenIdle();
    expect(runtime.getVisibleShapeIds()).toEqual(["s-a"]);
    expect(runtime.shapeRenderer.getStats().createdCount).toBe(0);
    runtime.map.setView([35.68, 139.76], 14, { animate: false });
    await vi.waitFor(() => expect(runtime!.shapeRenderer.getStats().renderedCount).toBe(1));
    expect(runtime.shapeLayers["shape-s-a"]).toBeDefined();
  });

  it.each(["map-anather", "form-answer-map", "temporary-map", "temporary-map-mobile"] as const)(
    "%sは縮尺別の省略後も原本・登録対象を保持し、拡大後に同じ図形を再利用する",
    async (page) => {
      const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__ as any;
      const records = [
        ["overview", 7, 10],
        ["middle", 7, 13],
        ["tiny", 3, 14],
        ["large", 12, 10],
      ].map(([id, pixels, zoom]) => {
        const width = (Number(pixels) * 360) / (256 * 2 ** Number(zoom));
        return {
          ...shape("a"),
          id: String(id),
          name: "",
          shape_type: "polyline",
          geojson: {
            type: "Feature",
            properties: {},
            geometry: {
              type: "LineString",
              coordinates: [
                [139.76 - width / 2, 35.68],
                [139.76 + width / 2, 35.68],
              ],
            },
          },
        };
      });
      const original = JSON.stringify(records);
      const view = { latitude: 35.68, longitude: 139.76, zoom: 10 };
      Object.assign(bootstrap, {
        page,
        isChecked: true,
        isMaster: false,
        isMapUiHidden: false,
        initialView: view,
        shapes: page.startsWith("temporary-")
          ? Object.fromEntries(records.map((record) => [record.id, record]))
          : records,
      });
      if (page === "form-answer-map") {
        bootstrap.answerPreview = {
          initialView: view,
          query: {},
          targets: records.map((record) => `shape:${record.id}`),
          answerCount: 9,
          targetCount: 4,
          parentOrigin: location.origin,
          requestId: "zoom-policy",
        };
      }
      fetchData.mockImplementation(
        async (url) =>
          new Response(JSON.stringify(String(url).startsWith("/shapes") ? records : {})),
      );
      runtime = initializeReadOnlyMapPage(page);
      if (page === "map-anather" && !checkbox("a").checked) {
        checkbox("a").click();
        await flush();
      }
      await runtime.shapeRenderer.whenIdle();
      expect(runtime.shapeRenderer.getStats()).toMatchObject({
        eligibleCount: 4,
        renderedCount: 1,
      });
      expect(runtime.shapeLayers["shape-overview"]).toBeUndefined();
      expect(runtime.shapeLayers["shape-middle"]).toBeUndefined();
      const large = runtime.shapeLayers["shape-large"];
      const initialRequests = fetchData.mock.calls.length;
      const post = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
      for (const [zoom, renderedCount] of [
        [11, 2],
        [13, 2],
        [14, 3],
        [10, 1],
      ]) {
        runtime.map.setView([35.68, 139.76], zoom, { animate: false });
        await runtime.shapeRenderer.whenIdle();
        expect(runtime.shapeRenderer.getStats()).toMatchObject({
          eligibleCount: 4,
          renderedCount,
          pendingCount: 0,
        });
        expect(runtime.getRenderableShapeIds()).toEqual(records.map((record) => record.id));
        expect(runtime.getVisibleShapeIds()).toEqual(records.map((record) => record.id));
        if (page === "form-answer-map") {
          finishAnswerPreview(runtime, bootstrap, leaflet);
          expect(post).toHaveBeenLastCalledWith(
            expect.objectContaining({
              type: "answer-map-ready",
              answerCount: 9,
              targetCount: 4,
              displayed: 4,
              skipped: 0,
            }),
            location.origin,
          );
          expect(runtime.map.getZoom()).toBe(zoom);
        }
      }
      expect(runtime.shapeLayers["shape-large"]).toBe(large);
      expect(runtime.shapeRenderer.getStats().createdCount).toBe(3);
      expect(runtime.shapeLayers["shape-tiny"]).toBeUndefined();
      expect(fetchData).toHaveBeenCalledTimes(initialRequests);
      expect(JSON.stringify(records)).toBe(original);
      post.mockRestore();
    },
  );

  it.each(["map-anather", "form-answer-map", "temporary-map"] as const)(
    "%sの印刷も小図形を省略し、拡大・縮小後も原本と論理対象を保持する",
    async (page) => {
      const records = [7, 9].map((pixels, index) => {
        const width = (pixels * 360) / (256 * 2 ** 12);
        return {
          ...shape("a"),
          id: index === 0 ? "print-small" : "print-large",
          name: "",
          shape_type: "polyline",
          geojson: {
            type: "Feature",
            properties: {},
            geometry: {
              type: "LineString",
              coordinates: [
                [139.76, 35.68],
                [139.76 + width, 35.68],
              ],
            },
          },
        };
      });
      const original = JSON.stringify(records);
      const ids = records.map((record) => record.id);
      const state = {
        view: { latitude: 35.68, longitude: 139.76, zoom: 12 },
        tileServerId: "1",
        layerIds: ["a"],
        shapeIds: ids,
        markersVisible: true,
        shapesVisible: true,
        shapeNamesVisible: false,
        overlays: {},
      };
      const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__ as any;
      Object.assign(bootstrap, {
        page,
        shapes:
          page === "temporary-map"
            ? Object.fromEntries(records.map((record) => [record.id, record]))
            : records,
      });
      if (page === "form-answer-map") {
        bootstrap.answerPreview = {
          query: {},
          targets: ids.map((id) => `shape:${id}`),
          parentOrigin: location.origin,
          requestId: "lazy-print",
        };
      } else if (page === "temporary-map") {
        Object.assign(bootstrap, {
          isMaster: false,
          isChecked: false,
          isMapUiHidden: false,
          shareSnapshot: {
            version: 1,
            state,
            tileServers: bootstrap.tileServers,
            tileOverlays: [],
          },
        });
      }
      fetchData.mockImplementation(
        async (url) =>
          new Response(JSON.stringify(String(url).startsWith("/shapes") ? records : {})),
      );
      runtime = initializeReadOnlyMapPage(
        page,
        state,
        page === "temporary-map" ? bootstrap : undefined,
      );
      await vi.waitFor(() => expect(runtime!.getObjectLoadStatus().loading).toBe(false));
      expect(runtime.shapeRenderer.getStats().renderedCount).toBe(1);
      expect(runtime.shapeLayers["shape-print-small"]).toBeUndefined();
      const large = runtime.shapeLayers["shape-print-large"];
      const initialRequests = fetchData.mock.calls.length;
      for (const [zoom, renderedCount] of [
        [13, 2],
        [14, 2],
        [12, 1],
      ]) {
        runtime.map.setView([35.68, 139.76], zoom, { animate: false });
        expect(runtime.getObjectLoadStatus().loading).toBe(true);
        await runtime.shapeRenderer.whenIdle();
        expect(runtime.getObjectLoadStatus().loading).toBe(false);
        expect(runtime.shapeRenderer.getStats()).toMatchObject({
          recordCount: 2,
          eligibleCount: 2,
          renderedCount,
          pendingCount: 0,
        });
        expect(runtime.getRenderableShapeIds()).toEqual(ids);
        expect(runtime.getVisibleShapeIds()).toEqual(ids);
        expect(runtime.map.hasLayer(large)).toBe(true);
        expect(runtime.map.hasLayer(runtime.shapeLayers["shape-print-small"])).toBe(zoom !== 12);
        expect(JSON.stringify(records)).toBe(original);
      }
      expect(runtime.shapeLayers["shape-print-large"]).toBe(large);
      expect(runtime.shapeRenderer.getStats().createdCount).toBe(2);
      expect(fetchData).toHaveBeenCalledTimes(initialRequests);
      if (page === "temporary-map") expect(fetchData).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "登録地図はトップ地図の中心とズームを引き継ぎ、手動で対象全体にも移動できる（mobile=%s）",
    (mobile) => {
      const previousUrl = location.href;
      const previousClass = document.body.className;
      try {
        history.replaceState({}, "", mobile ? "?map_ui=mobile" : "?");
        const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__ as any;
        bootstrap.page = "form-answer-map";
        bootstrap.markers = { a: marker("a") };
        const view = { latitude: 34.6937, longitude: 135.5023, zoom: 12 };
        bootstrap.answerPreview = {
          initialView: view,
          query: {},
          targets: ["marker:m-a"],
          answerCount: 1,
          targetCount: 1,
          parentOrigin: location.origin,
          requestId: "inherit-view",
        };
        // 別タブなどで最後に保存された位置よりも、呼び出し元の地図位置を優先する。
        localStorage.setItem(
          "geocode-web:last-map-view",
          JSON.stringify({ latitude: 43, longitude: 141, zoom: 9 }),
        );
        const saved = JSON.stringify(localStorage);
        const post = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
        runtime = initializeReadOnlyMapPage("form-answer-map");
        const fit = vi.spyOn(runtime.map, "fitBounds");
        finishAnswerPreview(runtime, bootstrap, leaflet);
        const inherited = runtime.getPrintState().view;
        // Leafletの画面サイズ更新によるピクセル単位の丸めを許容する。
        expect(inherited.latitude).toBeCloseTo(view.latitude, 3);
        expect(inherited.longitude).toBeCloseTo(view.longitude, 3);
        expect(inherited.zoom).toBe(view.zoom);
        expect(fit).not.toHaveBeenCalled();
        expect(post).toHaveBeenCalledWith(
          expect.objectContaining({ type: "answer-map-ready", displayed: 1 }),
          location.origin,
        );
        runtime.map.setView([36, 140], 10, { animate: false });
        expect(JSON.stringify(localStorage)).toBe(saved);

        installAnswerFilter(runtime, bootstrap.answerPreview, leaflet, bootstrap);
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: location.origin,
            source: window.parent,
            data: { type: "answer-map-fit", requestId: "inherit-view" },
          }),
        );
        expect(fit).toHaveBeenCalledOnce();
        expect(JSON.stringify(localStorage)).toBe(saved);
      } finally {
        history.replaceState({}, "", previousUrl);
        document.body.className = previousClass;
      }
    },
  );

  it.each([undefined, { latitude: 91, longitude: 139, zoom: 12 }])(
    "引き継ぐ位置がないか不正な場合は登録対象全体に合わせる（view=%j）",
    (initialView) => {
      const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__ as any;
      bootstrap.page = "form-answer-map";
      bootstrap.markers = { a: marker("a") };
      bootstrap.answerPreview = {
        initialView,
        query: {},
        targets: ["marker:m-a"],
        answerCount: 1,
        targetCount: 1,
        parentOrigin: location.origin,
        requestId: "fallback-view",
      };
      vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
      runtime = initializeReadOnlyMapPage("form-answer-map");
      const fit = vi.spyOn(runtime.map, "fitBounds");
      finishAnswerPreview(runtime, bootstrap, leaflet);
      expect(fit).toHaveBeenCalledOnce();
      expect(
        (fit.mock.calls[0][0] as any).contains(runtime.markers["marker-m-a"].getLatLng()),
      ).toBe(true);
    },
  );

  it.each([false, true])(
    "登録地図の機能切替はモバイル呼び出しだけに表示する（mobile=%s）",
    (mobile) => {
      const previousUrl = location.href;
      const previousClass = document.body.className;
      const style = document.createElement("style");
      const template = readFileSync(
        resolve(process.cwd(), "../../src/templates/form-answer-map.html"),
        "utf8",
      );
      const html = new DOMParser().parseFromString(template, "text/html");
      style.textContent = Array.from(html.querySelectorAll("style"))
        .map((node) => node.textContent)
        .join("\n");
      document.head.append(style);
      try {
        history.replaceState({}, "", mobile ? "?map_ui=mobile" : "?");
        const b = window.__GEOCODE_MAP_BOOTSTRAP__ as any;
        b.page = "form-answer-map";
        b.markers = { a: marker("a") };
        b.answerPreview = {
          query: {},
          targets: ["marker:m-a"],
          parentOrigin: location.origin,
          requestId: "mobile-ui",
        };
        runtime = initializeReadOnlyMapPage("form-answer-map");
        const toggle = document.querySelector<HTMLButtonElement>(
          ".map-ui-visibility-toggle-control button",
        );
        if (!mobile) {
          expect(toggle).toBeNull();
          expect(document.querySelectorAll(".temporary-map-hideable-ui")).toHaveLength(0);
          return;
        }
        expect(toggle?.textContent).toBe("機能を非表示");
        expect(toggle?.closest(".leaflet-top.leaflet-left")).not.toBeNull();
        const address = document
          .getElementById("code-input")!
          .closest<HTMLElement>(".leaflet-control")!;
        const nameSearch = document
          .getElementById("marker-search-input")!
          .closest<HTMLElement>(".leaflet-control")!;
        const layers = document.querySelector<HTMLElement>(
          ".leaflet-control-layers-expanded.temporary-map-hideable-ui",
        )!;
        const tooltip = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
          .find((b) => b.textContent === "マーカー名表示")!
          .closest<HTMLElement>(".leaflet-control")!;
        const measurement = document.querySelector<HTMLElement>(".measurement-control")!;
        const hideable = [address, layers, tooltip, measurement];
        expect(nameSearch.classList.contains("temporary-map-hideable-ui")).toBe(false);
        toggle!.click();
        expect(toggle!.textContent).toBe("機能を表示");
        for (const node of hideable) {
          expect(node.classList.contains("is-hidden")).toBe(true);
          expect(getComputedStyle(node).display).toBe("none");
        }
        expect(getComputedStyle(nameSearch).display).not.toBe("none");
        expect(getComputedStyle(toggle!.parentElement!).display).not.toBe("none");
        toggle!.click();
        expect(toggle!.textContent).toBe("機能を非表示");
        for (const node of hideable) {
          expect(node.classList.contains("is-hidden")).toBe(false);
          expect(getComputedStyle(node).display).not.toBe("none");
        }
      } finally {
        style.remove();
        history.replaceState({}, "", previousUrl);
        document.body.className = previousClass;
      }
    },
  );
  it("登録地図の検索・表示条件を固定して印刷し、レイヤ全選択でも対象外を取得しない", async () => {
    const b = window.__GEOCODE_MAP_BOOTSTRAP__ as any;
    b.page = "form-answer-map";
    b.markers = {
      a: { ...marker("a"), marker_name: "keep facility" },
      b: marker("b"),
      nameExcluded: { ...marker("a"), id: "name-excluded", marker_name: "drop facility" },
    };
    b.shapes = [{ ...shape("a"), name: "keep pipe" }, shape("b")];
    b.answerPreview = {
      query: { as_of: "2026-10-20T00:00:00Z" },
      targets: ["marker:m-a", "marker:m-b", "shape:s-a", "shape:s-b", "marker:name-excluded"],
      parentOrigin: location.origin,
      requestId: "r",
    };
    runtime = initializeReadOnlyMapPage("form-answer-map");
    runtime.setAnswerTargets(["marker:m-a", "shape:s-a", "marker:m-b", "marker:name-excluded"]);
    checkbox("b").click();
    await flush();
    const search = document.getElementById("marker-search-input") as HTMLInputElement;
    search.value = "keep";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(runtime.map.hasLayer(runtime.markers["marker-name-excluded"])).toBe(false);
    const post = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
    installAnswerFilter(runtime, b.answerPreview, leaflet, b);
    const send = (data: any) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: location.origin,
          source: window.parent,
          data: { requestId: "r", ...data },
        }),
      );
    // プロトコルの現在の登録条件を初期化してから、表示中の部分集合を取得する。
    send({
      type: "answer-map-filter",
      updateId: "u",
      targets: ["marker:m-a", "shape:s-a", "marker:m-b", "marker:name-excluded"],
    });
    send({ type: "answer-map-print-enable", enabled: true });
    send({ type: "answer-map-print-request", printRequestId: "p", updateId: "old" });
    expect(post).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "answer-map-print-error" }),
      location.origin,
    );
    send({ type: "answer-map-print-request", printRequestId: "p", updateId: "u" });
    const snapshot = post.mock.calls.at(-1)![0].snapshot;
    expect(Object.keys(snapshot.bootstrap.markers)).toEqual(["a"]);
    expect(snapshot.bootstrap.shapes.map((s: any) => s.id)).toEqual(["s-a"]);
    expect(snapshot.state.view).toEqual(runtime.getPrintState().view);
    runtime.map.remove();
    runtime = undefined;
    document.body.innerHTML = '<div id="map"></div>';
    window.__GEOCODE_MAP_BOOTSTRAP__ = snapshot.bootstrap;
    const saved = JSON.stringify(localStorage);
    preview = createPrintPreview(snapshot.state, () => {}, "form-answer-map");
    for (const input of document.querySelectorAll<HTMLInputElement>(
      '#print-layers input[type="checkbox"]',
    )) {
      input.click();
      input.click();
    }
    await flush();
    expect(fetchData).not.toHaveBeenCalled();
    expect(Object.keys(snapshot.bootstrap.markers)).toEqual(["a"]);
    expect(Object.keys(snapshot.bootstrap.layers)).toEqual(["a"]);
    expect(JSON.stringify(localStorage)).toBe(saved);
    post.mockRestore();
  });
  it("登録地図は該当対象だけを表示し、切替でも追加取得せず、保存設定を変更しない", async () => {
    const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__ as AnotherMapBootstrap;
    (bootstrap as any).page = "form-answer-map";
    bootstrap.answerPreview = {
      query: { as_of: "2026-10-20T00:00:00Z" },
      targets: [
        "marker:m-a",
        "shape:s-a",
        "shape:line",
        "shape:polygon",
        "shape:rectangle",
        "shape:broken",
      ],
      answerCount: 8,
      targetCount: 6,
      parentOrigin: window.location.origin,
      requestId: "answer-test",
    };
    bootstrap.markers = { "m-a": marker("a") };
    bootstrap.shapes = [
      shape("a"),
      { ...shape("a"), id: "broken", geojson: { type: "Unsupported" } },
    ] as any;
    bootstrap.layers = { a: bootstrap.layers.a };
    for (const [id, type, geometry] of [
      [
        "line",
        "polyline",
        {
          type: "LineString",
          coordinates: [
            [139.76, 35.68],
            [139.77, 35.69],
          ],
        },
      ],
      [
        "polygon",
        "polygon",
        {
          type: "Polygon",
          coordinates: [
            [
              [139.76, 35.68],
              [139.77, 35.68],
              [139.77, 35.69],
              [139.76, 35.68],
            ],
          ],
        },
      ],
      [
        "rectangle",
        "rectangle",
        {
          type: "Polygon",
          coordinates: [
            [
              [139.76, 35.68],
              [139.77, 35.68],
              [139.77, 35.69],
              [139.76, 35.69],
              [139.76, 35.68],
            ],
          ],
        },
      ],
    ] as const) {
      bootstrap.shapes.push({
        ...shape("a"),
        id,
        shape_type: type,
        geojson: { type: "Feature", properties: {}, geometry },
      } as any);
    }
    localStorage.setItem("geocode-web:shape-layer-visible", "false");
    localStorage.setItem("geocode-web:marker-visible", "false");
    const saved = JSON.stringify(localStorage);
    const post = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
    runtime = initializeReadOnlyMapPage("form-answer-map");
    await runtime.shapeRenderer.whenIdle();
    expect(runtime.map.hasLayer(runtime.markers["marker-m-a"])).toBe(true);
    expect(runtime.map.hasLayer(runtime.shapeLayers["shape-s-a"])).toBe(true);
    for (const id of ["line", "polygon", "rectangle"])
      expect(runtime.map.hasLayer(runtime.shapeLayers[`shape-${id}`])).toBe(true);
    checkbox("a").click();
    await flush();
    checkbox("a").click();
    await flush();
    expect(fetchData).not.toHaveBeenCalled();
    expect(Object.keys(runtime.markers)).toEqual(["marker-m-a"]);
    await runtime.shapeRenderer.whenIdle();
    const fit = vi.spyOn(runtime.map, "fitBounds");
    finishAnswerPreview(runtime, bootstrap, leaflet);
    expect(fit).toHaveBeenCalledOnce();
    const bounds = fit.mock.calls[0][0] as any;
    expect(bounds.contains(runtime.shapeLayers["shape-s-a"].getBounds())).toBe(true);
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "answer-map-ready",
        answerCount: 8,
        targetCount: 6,
        displayed: 5,
        skipped: 1,
        requestId: "answer-test",
      }),
      window.location.origin,
    );
    expect(JSON.stringify(localStorage)).toBe(saved);
    const cachedMarker = runtime.markers["marker-m-a"];
    const cachedShape = runtime.shapeLayers["shape-s-a"];
    fit.mockClear();
    runtime.setAnswerTargets(["shape:s-a"]);
    await runtime.shapeRenderer.whenIdle();
    expect(runtime.map.hasLayer(cachedMarker)).toBe(false);
    expect(runtime.map.hasLayer(cachedShape)).toBe(true);
    expect(runtime.map.hasLayer(runtime.shapeLayers["shape-line"])).toBe(false);
    checkbox("a").click();
    await flush();
    checkbox("a").click();
    await flush();
    await runtime.shapeRenderer.whenIdle();
    expect(runtime.map.hasLayer(cachedMarker)).toBe(false);
    expect(runtime.map.hasLayer(runtime.shapeLayers["shape-line"])).toBe(false);
    runtime.setAnswerTargets([]);
    await runtime.shapeRenderer.whenIdle();
    expect(runtime.map.hasLayer(cachedShape)).toBe(false);
    runtime.setAnswerTargets(bootstrap.answerPreview.targets!);
    await runtime.shapeRenderer.whenIdle();
    expect(runtime.markers["marker-m-a"]).toBe(cachedMarker);
    expect(runtime.shapeLayers["shape-s-a"]).toBe(cachedShape);
    expect(runtime.map.hasLayer(cachedMarker)).toBe(true);
    expect(runtime.map.hasLayer(cachedShape)).toBe(true);
    expect(fit).not.toHaveBeenCalled();
    expect(fetchData).not.toHaveBeenCalled();
    expect(JSON.stringify(localStorage)).toBe(saved);
    post.mockRestore();
  });
  it.each([false, true])(
    "shows empty groups immediately and preserves marker/shape instances across check toggles (cluster=%s)",
    async (cluster) => {
      (window.__GEOCODE_MAP_BOOTSTRAP__ as { isCluster: boolean }).isCluster = cluster;
      runtime = initializeReadOnlyMapPage("map-anather");
      expect(document.querySelectorAll("[data-layer-load-id]")).toHaveLength(3);
      expect(fetchData).not.toHaveBeenCalled();
      checkbox("a").click();
      await flush();
      expect(fetchData).toHaveBeenCalledTimes(2);
      await runtime.shapeRenderer.whenIdle();
      const firstMarker = runtime.markers["marker-m-a"],
        firstShape = runtime.shapeLayers["shape-s-a"];
      expect(runtime.map.hasLayer(firstMarker)).toBe(true);
      expect(runtime.map.hasLayer(firstShape)).toBe(true);
      checkbox("a").click();
      await flush();
      await runtime.shapeRenderer.whenIdle();
      expect(runtime.map.hasLayer(firstMarker)).toBe(false);
      expect(runtime.map.hasLayer(firstShape)).toBe(false);
      checkbox("a").click();
      await flush();
      expect(fetchData).toHaveBeenCalledTimes(2);
      await runtime.shapeRenderer.whenIdle();
      expect(runtime.markers["marker-m-a"]).toBe(firstMarker);
      expect(runtime.shapeLayers["shape-s-a"]).toBe(firstShape);
      expect(runtime.map.hasLayer(firstShape)).toBe(true);
    },
  );

  it("keeps an unchecked response hidden and applies the current search and marker-name setting", async () => {
    const pendingMarkers = deferred<Response>(),
      pendingShapes = deferred<Response>();
    fetchData
      .mockReturnValueOnce(pendingMarkers.promise)
      .mockReturnValueOnce(pendingShapes.promise);
    runtime = initializeReadOnlyMapPage("map-anather");
    const nameButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "マーカー名表示",
    )!;
    nameButton.click();
    checkbox("a").click();
    expect(status("a")).toBe("");
    expect(runtime.getObjectLoadStatus().loading).toBe(true);
    checkbox("a").click();
    pendingMarkers.resolve(new Response(JSON.stringify({ "m-a": marker("a") })));
    pendingShapes.resolve(new Response(JSON.stringify([shape("a")])));
    await flush();
    expect(runtime.map.hasLayer(runtime.markers["marker-m-a"])).toBe(false);
    // チェック解除中に取得した図形はレコードだけを保持し、生成しない。
    expect(runtime.shapeLayers["shape-s-a"]).toBeUndefined();
    expect(runtime.getShapeRecord("s-a")).not.toBeNull();
    checkbox("a").click();
    await flush();
    expect(fetchData).toHaveBeenCalledTimes(2);
    expect(runtime.markers["marker-m-a"].isTooltipOpen()).toBe(true);
    const input = document.getElementById("marker-search-input") as HTMLInputElement;
    input.value = "no match";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(runtime.map.hasLayer(runtime.markers["marker-m-a"])).toBe(false);
    expect(runtime.map.hasLayer(runtime.shapeLayers["shape-s-a"])).toBe(false);
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(runtime.map.hasLayer(runtime.markers["marker-m-a"])).toBe(true);
    expect(runtime.map.hasLayer(runtime.shapeLayers["shape-s-a"])).toBe(true);
  });

  it("reports failures next to the group, retries on a new check and supports select-all", async () => {
    runtime = initializeReadOnlyMapPage("map-anather");
    fetchData.mockResolvedValueOnce(new Response("failed", { status: 500 }));
    checkbox("a").click();
    await flush();
    expect(status("a")).toContain("取得できませんでした");
    expect(runtime.getObjectLoadStatus().failed).toBe(true);
    checkbox("a").click();
    checkbox("a").click();
    await flush();
    expect(status("a")).toBe("");
    expect(runtime.getObjectLoadStatus()).toEqual({ loading: false, failed: false });
    document.querySelector<HTMLButtonElement>(".layer-bulk-toggle-control button")!.click();
    document.querySelector<HTMLButtonElement>(".layer-bulk-toggle-control button")!.click();
    await flush();
    expect(fetchData).toHaveBeenCalledTimes(8);
    expect(Object.keys(runtime.markers)).toHaveLength(3);
    await runtime.shapeRenderer.whenIdle();
    const measurement = document.querySelector<HTMLButtonElement>(".measurement-control button")!;
    measurement.click();
    await flush();
    expect(document.querySelectorAll(".shape-measure-label")).toHaveLength(0);
    runtime.shapeLayers["shape-s-a"].fire("click", { originalEvent: new MouseEvent("click") });
    await vi.waitFor(() =>
      expect(document.querySelectorAll(".shape-measure-label").length).toBeGreaterThan(0),
    );
  });

  it.each(["map-anather", "temporary-map", "temporary-map-mobile"] as const)(
    "measures clicked shapes only and keeps individual labels when totals toggle in %s",
    async (page) => {
      const bootstrap = window.__GEOCODE_MAP_BOOTSTRAP__!;
      Object.assign(bootstrap, {
        page,
        isChecked: true,
        isMaster: false,
        isMapUiHidden: false,
        shapes: page === "map-anather" ? [] : { a: shape("a"), b: shape("b") },
      });
      runtime = initializeReadOnlyMapPage(page);
      if (page === "map-anather") {
        checkbox("a").click();
        checkbox("b").click();
        await flush();
      }
      await runtime.shapeRenderer.whenIdle();
      const a = runtime.shapeLayers["shape-s-a"],
        b = runtime.shapeLayers["shape-s-b"];
      const [measureButton, , totalsButton] = document.querySelectorAll<HTMLButtonElement>(
        ".measurement-control button",
      );
      const summary = document.querySelector<HTMLElement>(".measurement-selection-summary")!;
      expect(totalsButton.textContent).toBe("複数計測");
      expect(measureButton.classList.contains("is-active")).toBe(false);
      measureButton.click();
      expect(measureButton.classList.contains("is-active")).toBe(true);
      expect(measureButton.getAttribute("aria-pressed")).toBe("true");
      await flush();
      expect(document.querySelectorAll(".shape-measure-label")).toHaveLength(0);
      a.fire("click", { originalEvent: new MouseEvent("click") });
      await vi.waitFor(() =>
        expect(document.querySelectorAll(".shape-measure-label")).toHaveLength(1),
      );
      b.fire("click", { originalEvent: new MouseEvent("click") });
      await vi.waitFor(() =>
        expect(document.querySelectorAll(".shape-measure-label")).toHaveLength(2),
      );
      expect(document.querySelector(".is-measurement-selected")).toBeNull();
      expect(summary.hidden).toBe(true);
      totalsButton.click();
      expect(summary.hidden).toBe(false);
      expect(summary.textContent).toContain("円 2件");
      totalsButton.click();
      await flush();
      expect(summary.hidden).toBe(true);
      expect(document.querySelectorAll(".shape-measure-label")).toHaveLength(2);
      totalsButton.click();
      a.fire("click", { originalEvent: new MouseEvent("click") });
      expect(summary.textContent).toContain("円 1件");
      await vi.waitFor(() =>
        expect(document.querySelectorAll(".shape-measure-label")).toHaveLength(1),
      );
      // Leaflet のホイール操作と同様に、マウス位置を中心に拡大・縮小する。
      const measuredMarker = () =>
        b.measurementMarkers.find((marker: any) => !marker.isMeasurementVertex);
      const originalAnchor = measuredMarker().getLatLng();
      runtime.map.setZoomAround(leaflet.point(120, 80), runtime.map.getZoom() + 1, {
        animate: false,
      });
      await flush();
      expect(measuredMarker().getLatLng()).toEqual(originalAnchor);
      expect(leaflet.DomUtil.getPosition(measuredMarker().getElement())).toEqual(
        runtime.map.latLngToLayerPoint(originalAnchor),
      );
      const panel = measuredMarker().getElement().querySelector(".shape-measure-label");
      panel.setPointerCapture = vi.fn();
      panel.hasPointerCapture = () => true;
      panel.releasePointerCapture = vi.fn();
      for (const [type, x, y] of [
        ["pointerdown", 100, 100],
        ["pointermove", 180, 120],
        ["pointerup", 180, 120],
      ] as const) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, { pointerId: 1, button: 0, clientX: x, clientY: y });
        panel.dispatchEvent(event);
      }
      const movedAnchor = measuredMarker().getLatLng();
      expect(movedAnchor).not.toEqual(originalAnchor);
      runtime.map.setZoomAround(leaflet.point(500, 400), runtime.map.getZoom() - 1, {
        animate: false,
      });
      await flush();
      expect(measuredMarker().getLatLng()).toEqual(movedAnchor);
      expect(leaflet.DomUtil.getPosition(measuredMarker().getElement())).toEqual(
        runtime.map.latLngToLayerPoint(movedAnchor),
      );
      // 地図を移動しても計測状態を維持し、ラベルを保持した緯度・経度に追従させる。
      runtime.map.panBy([100, 0], { animate: false });
      await flush();
      expect(measuredMarker().getLatLng()).toEqual(movedAnchor);
      expect(summary.textContent).toContain("円 1件");
      expect(document.querySelectorAll(".shape-measure-label")).toHaveLength(1);
      if (page === "map-anather") {
        checkbox("b").click();
        expect(summary.textContent).toContain("選択してください");
        checkbox("b").click();
        // ラベルの削除は次の描画フレームで行われるため、削除完了を待つ。
        await vi.waitFor(() =>
          expect(document.querySelectorAll(".shape-measure-label")).toHaveLength(0),
        );
      }
      measureButton.click();
      expect(summary.hidden).toBe(true);
      expect(measureButton.classList.contains("is-active")).toBe(false);
      expect(measureButton.getAttribute("aria-pressed")).toBe("false");
      expect(document.querySelectorAll(".shape-measure-label")).toHaveLength(0);
      measureButton.click();
      await flush();
      expect(document.querySelectorAll(".shape-measure-label")).toHaveLength(0);
    },
  );

  it("only loads initially selected print groups and includes pending objects in print readiness", async () => {
    const pending = deferred<Response>();
    fetchData.mockReturnValueOnce(pending.promise);
    runtime = initializeReadOnlyMapPage("map-anather", {
      view: { latitude: 35.68, longitude: 139.76, zoom: 14 },
      tileServerId: "1",
      layerIds: ["b"],
      markersVisible: true,
      shapesVisible: true,
      shapeNamesVisible: true,
      overlays: {},
    });
    expect(checkbox("b").checked).toBe(true);
    expect(checkbox("a").checked).toBe(false);
    expect(runtime.getObjectLoadStatus().loading).toBe(true);
    expect(fetchData).toHaveBeenCalledTimes(2);
    pending.resolve(new Response(JSON.stringify({ "m-b": marker("b") })));
    await flush();
    expect(runtime.getObjectLoadStatus()).toEqual({ loading: false, failed: false });
    expect(Object.keys(runtime.markers)).toEqual(["marker-m-b"]);
  });

  it("blocks print/PDF on pending or failed object loads, including after the tile timeout, and retries", async () => {
    vi.useFakeTimers();
    const pending = deferred<Response>();
    fetchData.mockReturnValueOnce(pending.promise);
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    preview = createPrintPreview(
      {
        view: { latitude: 35.68, longitude: 139.76, zoom: 14 },
        tileServerId: "1",
        layerIds: ["a"],
        markersVisible: true,
        shapesVisible: true,
        shapeNamesVisible: true,
        overlays: {},
      },
      () => {},
    );
    const submit = document.getElementById("print-submit") as HTMLButtonElement;
    const pdf = document.getElementById("pdf-export") as HTMLButtonElement;
    await vi.advanceTimersByTimeAsync(31000);
    expect(submit.disabled).toBe(true);
    expect(pdf.disabled).toBe(true);
    pending.resolve(new Response("{}"));
    await vi.advanceTimersByTimeAsync(400);
    expect(document.getElementById("print-status")!.textContent).toContain(
      "グループのデータを取得できませんでした",
    );
    expect(submit.disabled).toBe(true);
    submit.click();
    expect(print).not.toHaveBeenCalled();
    document.getElementById("print-retry")!.click();
    await vi.advanceTimersByTimeAsync(100);
    preview.map.eachLayer((layer: any) => {
      if (layer instanceof leaflet.TileLayer) preview!.map.removeLayer(layer);
    });
    document.querySelectorAll("#map img").forEach((img) =>
      Object.defineProperties(img, {
        complete: { value: true, configurable: true },
        naturalWidth: { value: 24, configurable: true },
      }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(submit.disabled).toBe(false);
    expect(pdf.disabled).toBe(false);
    expect(fetchData).toHaveBeenCalledTimes(4);
    submit.click();
    expect(print).toHaveBeenCalledOnce();
    print.mockRestore();
  });
});
