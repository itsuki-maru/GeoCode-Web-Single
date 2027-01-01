/// <reference types="vitest/jsdom" />
import { createPinia, setActivePinia } from "pinia";
import { shallowMount, flushPromises, type VueWrapper } from "@vue/test-utils";
import { defineComponent, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  delete: vi.fn(),
  request: vi.fn(),
  isAxiosError: vi.fn(() => false),
}));
vi.mock("@/axiosClient", () => ({ default: api }));
vi.mock("vue-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
import MapView from "@/views/MapViewMobile.vue";
import { useMapObjectStore } from "@/stores/mapobjects";
import { useLayersStore } from "@/stores/layers";
import { useShapeStore } from "@/stores/shapes";
import { useImageStore } from "@/stores/images";
import { imageDeleteUrl } from "@/router/urls";
import { useAuthStore } from "@/stores/auth";
import { markTokenRotationError } from "../../../../template-scripts/src/auth/authErrors";
import { mapPersistence } from "@/stores/map-persistence";
import { LAST_ACTIVE_LAYER_STORAGE_KEY } from "@/composables/useLastActiveLayer";
import { getLayersUrl, getMasterLayerIdUrl, getMapObjectsUrl, shapesUrl } from "@/router/urls";

function tokenRotationError() {
  const error = { response: { status: 401, data: { error: "token_expired" } } };
  markTokenRotationError(error);
  return error;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const layers = Object.fromEntries(
  ["master", "a", "b"].map((id) => [
    id,
    {
      id,
      layer_name: id,
      user_id: "user",
      is_master: id === "master",
    },
  ]),
);
const marker = (id: string) => ({
  id,
  layer_id: id,
  marker_name: id,
  latitude: 35,
  longitude: 139,
  detail: "",
  update_at: "",
});
const shape = (id: string) => ({
  id,
  layer_id: id,
  shape_type: "circle",
  name: id,
  geojson: {},
  created_at: "",
  updated_at: "",
});
let wrapper: VueWrapper | undefined;
let layerResponse: Promise<{ data: typeof layers }>;
let getMarkers: (id: string) => Promise<{ data: Record<string, ReturnType<typeof marker>> }>;
let getShapes: (id: string) => Promise<{ data: ReturnType<typeof shape>[] }>;

const initializeFrame = vi.fn();
const updateFrame = vi.fn();
const upsertFrame = vi.fn();
const deleteFrame = vi.fn();
const focusFrame = vi.fn();
const filterFrame = vi.fn();
const filterFrameAndWait = vi.fn();
const colorFrame = vi.fn();
const tileFrame = vi.fn();
const reloadFrame = vi.fn(() => true);
const frame = defineComponent({
  name: "MapIframe",
  props: ["srcUrl", "height", "allowedOrigins", "inputPolicies"],
  emits: [
    "mapLoaded",
    "previewSpz",
    "previewGlb",
    "previewImage",
    "mapObjectChanged",
    "mapReloadRequested",
    "mapDataRequested",
    "mapObjectWriteRequested",
  ],
  setup(_, { expose }) {
    expose({
      initializeMapObjects: initializeFrame,
      upsertMapObject: upsertFrame,
      deleteMapObject: deleteFrame,
      focusObject: focusFrame,
      updateTileOverlays: tileFrame,
      filterMapObjects: filterFrame,
      filterMapObjectsAndWait: filterFrameAndWait,
      setColoring: colorFrame,
      discardColoring: () => colorFrame(null),
      reloadMapFrame: reloadFrame,
      updateMapObject: updateFrame,
    });
    return () => null;
  },
});
function mountView(showSplashScreen = ref(false)) {
  wrapper = shallowMount(MapView, {
    global: {
      provide: { isShowAppHeader: ref(true), showSplashScreen },
      stubs: { MapIframe: frame },
    },
  });
  return wrapper;
}
const dataRequests = () =>
  api.get.mock.calls.filter(
    ([url]) => url.startsWith(getMapObjectsUrl) || url.startsWith(shapesUrl),
  );
const frameComponent = () => wrapper!.getComponent({ name: "MapIframe" });
const spinner = () => wrapper!.getComponent({ name: "ProgressSpinner" }).props("isOpen");
const changeLayer = async (id: string) => {
  wrapper!.getComponent({ name: "MapToolbar" }).vm.$emit("update:activeLayer", id);
  await flushPromises();
};

const clickIn = async (root: Element, text: string) => {
  [...root.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent?.trim() === text)!
    .click();
  await flushPromises();
};
async function openSavedMapPresets() {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value() {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value() {
      this.open = false;
    },
  });
  const fields = [{ id: "n", label: "年数", field_type: "number", choices: [] }];
  const preset = {
    id: "saved-colors",
    kind: "coloring",
    schema_version: 2,
    name: "年数の分類",
    definition: {
      type: "color",
      common_form_id: "form",
      rules: [
        {
          id: "r",
          label: "50年以上",
          color: "#ff0000",
          conditions: [{ field_id: "n", field_type: "number", op: "gte", value: "50" }],
        },
      ],
    },
    display: { form_label: "設備", fields },
    create_at: "2026-11-05T00:00:00Z",
  };
  const filter = {
    ...preset,
    id: "saved-filter",
    kind: "filter",
    name: "50年以上",
    definition: {
      type: "filter",
      expression: {
        op: "attribute",
        common_form_id: "form",
        conditions: preset.definition.rules[0]!.conditions,
      },
    },
  };
  const get = api.get.getMockImplementation()!;
  api.get.mockImplementation((url: string) =>
    url === "/common-forms"
      ? Promise.resolve({
          data: [
            {
              id: "form",
              version: 1,
              form_title: "設備",
              form_schema: { fields: [{ id: "n", type: "number", label: "年数" }] },
            },
          ],
        })
      : url.startsWith("/form-answers/map-presets")
        ? Promise.resolve({ data: { items: [preset, filter], total: 2 } })
        : get(url),
  );
  api.post.mockImplementation(async (url, body) => ({
    data:
      url === "/form-answers/map-presets/data"
        ? {
            as_of: "2026-11-05T00:00:00Z",
            rows: [
              {
                target: "shape:a",
                id: "answer",
                revision: 1,
                form_id: "form",
                fields: { n: { type: "number", value: "55" } },
              },
            ],
            next_cursor: null,
          }
        : {
            fields,
            forms: [{ id: "form", label: "設備" }],
            targets: ["shape:a"],
            target_count: 1,
            answer_count: 1,
            as_of: "2026-11-05T00:00:00Z",
          },
  }));
  localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
  mountView();
  await flushPromises();
  wrapper!.getComponent({ name: "MapToolbar" }).vm.$emit("advancedSearch");
  await flushPromises();
  const dialog = document.querySelector<HTMLDialogElement>(".advanced-map-search")!;
  await clickIn(dialog, "保存した検索条件");
  const list = document.querySelector<HTMLDialogElement>(".map-preset-dialog.form-settings")!;
  expect(list.textContent).not.toContain("絞り込み条件のみ");
  expect(api.post).toHaveBeenCalledWith(
    "/form-answers/map-presets/data",
    expect.objectContaining({ targets: ["marker:a", "shape:a"], forms: { form: ["n"] } }),
    expect.anything(),
  );
  api.post.mockClear();
  api.get.mockClear();
  return { dialog, list, preset, filter };
}
async function restoreSavedColoring() {
  const { dialog, list, preset } = await openSavedMapPresets();
  await clickIn(list, "呼び出し");
  await clickIn(document.querySelector('[aria-label="呼び出し完了"]')!, "閉じる");
  await clickIn(list, "閉じる");
  return { dialog, preset };
}

beforeEach(() => {
  initializeFrame.mockReset().mockResolvedValue(true);
  upsertFrame.mockReset().mockResolvedValue(true);
  api.request.mockReset();
  updateFrame.mockReset().mockResolvedValue(true);
  deleteFrame.mockReset().mockResolvedValue(true);
  focusFrame.mockReset();
  filterFrame.mockReset();
  filterFrameAndWait.mockReset().mockResolvedValue(true);
  colorFrame.mockReset().mockResolvedValue(true);
  tileFrame.mockReset().mockResolvedValue(true);
  reloadFrame.mockReset().mockReturnValue(true);
  setActivePinia(createPinia());
  localStorage.clear();
  layerResponse = Promise.resolve({ data: layers });
  getMarkers = async (id) => ({ data: { [id]: marker(id) } });
  getShapes = async (id) => ({ data: [shape(id)] });
  api.get.mockImplementation((url: string) => {
    if (url.endsWith("/account/auth")) return Promise.resolve({ data: { id: "user" } });
    if (url === getLayersUrl) return layerResponse;
    if (url === getMasterLayerIdUrl) return Promise.resolve({ data: { id: "master" } });
    if (url.startsWith(getMapObjectsUrl))
      return getMarkers(new URL(url, window.location.origin).searchParams.get("layer")!);
    if (url.startsWith(shapesUrl))
      return getShapes(new URL(url, window.location.origin).searchParams.get("layer_id")!);
    return Promise.resolve({ data: {} });
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
});

it("保存した色分けを下書きに呼び出し、地図反映の成功後に両方の検索ボタンを適用中にする", async () => {
  const { dialog } = await restoreSavedColoring();
  const toolbar = wrapper!.getComponent({ name: "MapToolbar" });
  expect(dialog.getAttribute("aria-label")).toBe("詳しい検索と色分け");
  expect(colorFrame).not.toHaveBeenCalled();
  expect(toolbar.props("attributeSearchActive")).toBe(false);
  colorFrame.mockResolvedValueOnce(false);
  await clickIn(dialog, "色分け実行");
  expect(api.post).not.toHaveBeenCalled();
  expect(api.get).not.toHaveBeenCalled();
  expect(dialog.querySelector(".color-error")?.textContent).toContain("反映を確認できません");
  expect(toolbar.props("attributeSearchActive")).toBe(false);
  await clickIn(dialog, "色分け実行");
  expect(colorFrame).toHaveBeenLastCalledWith(
    expect.objectContaining({ targets: { "shape:a": "r" } }),
  );
  expect(toolbar.props("attributeSearchActive")).toBe(true);
  expect(wrapper!.getComponent({ name: "MapObjectTable" }).props("attributeSearchActive")).toBe(
    true,
  );
  expect(useMapObjectStore().attributeSearch).toBeNull();
  await clickIn(document.querySelector('[aria-label="色分け完了"]')!, "閉じる");
  await changeLayer("b");
  expect(dialog.open).toBe(false);
  expect(colorFrame).toHaveBeenLastCalledWith(null);
  expect(toolbar.props("attributeSearchActive")).toBe(false);
});

it("一覧から色分けと絞り込みを直接適用し、反映失敗後にも再試行できる", async () => {
  const { dialog, list, preset, filter } = await openSavedMapPresets();
  const colorButton = list.querySelector<HTMLButtonElement>(
    `[data-preset-apply-id="${preset.id}"]`,
  )!;
  const filterButton = list.querySelector<HTMLButtonElement>(
    `[data-preset-apply-id="${filter.id}"]`,
  )!;
  colorFrame.mockResolvedValueOnce(false);
  colorButton.click();
  await flushPromises();
  expect(list.querySelector(".preset-error")?.textContent).toContain("反映を確認できません");
  expect(document.querySelector('[aria-label="色分け完了"][open]')).toBeNull();
  expect(document.activeElement).toBe(colorButton);

  colorButton.click();
  await flushPromises();
  const coloring = expect.objectContaining({ targets: { "shape:a": "r" } });
  expect(colorFrame).toHaveBeenLastCalledWith(coloring);
  await clickIn(document.querySelector('[aria-label="色分け完了"][open]')!, "閉じる");
  expect(list.open).toBe(true);
  expect(document.activeElement).toBe(colorButton);

  filterButton.click();
  await flushPromises();
  expect(colorFrame).toHaveBeenLastCalledWith(coloring);
  expect(useMapObjectStore().aiFilterTargets).toEqual(new Set(["shape:a"]));
  await clickIn(document.querySelector('[aria-label="絞り込み完了"][open]')!, "閉じる");
  expect(list.open).toBe(true);
  expect(document.activeElement).toBe(filterButton);
  expect(dialog.querySelector(".attribute-status")?.textContent).toContain("適用中");
  expect(dialog.querySelector(".ai-condition-editor")).toBeNull();
  expect(api.post).not.toHaveBeenCalled();
  expect(api.get).not.toHaveBeenCalled();
});

it.each([false, true])(
  "読み込み失敗で元のレイヤと色分けを復元する（レイヤ切替=%s）",
  async (switchLayer) => {
    const { dialog } = await restoreSavedColoring();
    await clickIn(dialog, "色分け実行");
    await clickIn(document.querySelector('[aria-label="色分け完了"]')!, "閉じる");
    const previous = colorFrame.mock.calls.at(-1)![0];
    api.post.mockClear();
    getShapes = async () => {
      throw Error("offline");
    };
    frameComponent().vm.$emit("mapReloadRequested", switchLayer ? "b" : undefined);
    await flushPromises();
    expect(colorFrame).toHaveBeenLastCalledWith(previous);
    expect(wrapper!.getComponent({ name: "MapToolbar" }).props("attributeSearchActive")).toBe(true);
    expect(wrapper!.getComponent({ name: "MapToolbar" }).props("activeLayer")).toBe("a");
    // 復元には適用済みの分類結果を使う。切替先で保存条件を再実行しない。
    expect(
      api.post.mock.calls.some(([path]) => path === "/form-answers/map-presets/evaluate"),
    ).toBe(false);
  },
);

it("地図トップと一覧から同じ詳しい検索を開き、適用状態を共有してレイヤ切替時に閉じる", async () => {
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
  const get = api.get.getMockImplementation()!;
  api.get.mockImplementation((url: string) =>
    url === "/common-forms"
      ? Promise.resolve({
          data: [{ id: "form", version: 1, form_title: "設備", form_schema: { fields: [] } }],
        })
      : get(url),
  );
  mountView();
  await flushPromises();
  const toolbar = wrapper!.getComponent({ name: "MapToolbar" });
  const table = wrapper!.getComponent({ name: "MapObjectTable" });
  toolbar.vm.$emit("advancedSearch");
  await flushPromises();
  const dialog = document.querySelector<HTMLDialogElement>(".advanced-map-search")!;
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain("保存した検索条件");
  useMapObjectStore().setAttributeSearch(
    { common_form_id: "form", definition_version: 1, layer_ids: null, conditions: [] },
    {
      common_form_id: "form",
      definition_version: 1,
      as_of: "2026-11-05T00:00:00Z",
      marker_ids: [],
      shape_ids: [],
      target_count: 0,
    },
  );
  await flushPromises();
  expect(toolbar.props("attributeSearchActive")).toBe(true);
  expect(table.props("attributeSearchActive")).toBe(true);
  table.vm.$emit("advancedSearch");
  await flushPromises();
  expect(document.querySelectorAll(".advanced-map-search")).toHaveLength(1);
  expect(dialog.open).toBe(true);
  await changeLayer("b");
  expect(dialog.open).toBe(false);
  expect(toolbar.props("attributeSearchActive")).toBe(false);
});

it.each([false, true])(
  "re-evaluates restored attribute results after reload failure (prior recheck completed=%s)",
  async (completed) => {
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    const markers = useMapObjectStore(),
      shapes = useShapeStore();
    const criteria = {
      common_form_id: "form",
      definition_version: 1,
      layer_ids: ["a"],
      conditions: [],
    };
    const empty = {
      common_form_id: "form",
      definition_version: 1,
      as_of: "2026-10-30T00:00:00Z",
      marker_ids: [] as string[],
      shape_ids: [] as string[],
      target_count: 0,
    };
    const matched = { ...empty, shape_ids: ["a"], target_count: 1 };
    markers.setAttributeSearch(criteria, empty);
    await flushPromises();
    const recheck = deferred<{ data: typeof empty }>();
    api.post.mockReturnValueOnce(recheck.promise).mockResolvedValue({ data: matched });
    shapes.upsertRecord({
      ...shape("a"),
      user_id: "user",
      shape_type: "circle",
      updated_at: "2026-10-30T00:00:00Z",
      geojson: {
        type: "Feature",
        properties: { radius: 10 },
        geometry: { type: "Point", coordinates: [139, 35] },
      },
    });
    await flushPromises();
    expect(api.post).toHaveBeenCalledTimes(1);
    const pendingMarkers = deferred<{ data: Record<string, ReturnType<typeof marker>> }>();
    const pendingShapes = deferred<{ data: ReturnType<typeof shape>[] }>();
    getMarkers = () => pendingMarkers.promise;
    getShapes = () => pendingShapes.promise;
    frameComponent().vm.$emit("mapReloadRequested");
    await flushPromises();
    if (completed) {
      recheck.resolve({ data: matched });
      await flushPromises();
      expect(markers.attributeShapeIds?.has("a")).toBe(true);
    }
    pendingMarkers.resolve({ data: { a: marker("a") } });
    pendingShapes.reject(Error("offline"));
    await flushPromises();
    expect(markers.attributeSearch?.common_form_id).toBe("form");
    expect(markers.attributeShapeIds?.has("a")).toBe(true);
    expect(markers.filteredShapeIds).toEqual(["a"]);
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(api.post.mock.calls[1]![1].targets).toBeUndefined();
    if (!completed) {
      recheck.resolve({ data: empty });
      await flushPromises();
      expect(markers.attributeShapeIds?.has("a")).toBe(true);
    }
  },
);

describe("selected layer startup", () => {
  it("Cookie更新中の401で初期情報を取得できなくてもログアウトしない", async () => {
    const get = api.get.getMockImplementation()!;
    api.isAxiosError.mockReturnValue(true);
    api.get.mockImplementation((url: string) =>
      url === getMasterLayerIdUrl ? Promise.reject(tokenRotationError()) : get(url),
    );
    mountView();
    await flushPromises();
    expect(useAuthStore().isAuthenticated).toBe(true);
    expect(api.post).not.toHaveBeenCalled();
    expect(operationMessage()).toContain("初期情報");
    expect(spinner()).toBe(false);
  });

  it("Cookie更新中の401を更新後に処理しても地図とログイン状態を維持する", async () => {
    await operationsReady();
    const auth = useAuthStore();
    const url = frameComponent().props("srcUrl");
    auth.beginTokenRotation();
    const error = tokenRotationError();
    auth.endTokenRotation();
    api.isAxiosError.mockReturnValue(true);
    api.get.mockRejectedValueOnce(error);
    await wrapper!.get('button[title="リロード"]').trigger("click");
    await flushPromises();
    expect(auth.isAuthenticated).toBe(true);
    expect(auth.accountId).toBe("user");
    expect(api.post).not.toHaveBeenCalled();
    expect(frameComponent().props("srcUrl")).toBe(url);
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["a"]);
    expect(operationMessage()).toContain("再取得できませんでした");
  });

  it("waits for layer metadata before fetching any marker/shape data, then requests only the saved layer", async () => {
    const pending = deferred<{ data: typeof layers }>();
    layerResponse = pending.promise;
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    expect(dataRequests()).toHaveLength(0);
    expect(spinner()).toBe(true);
    expect(frameComponent().props("srcUrl")).toBe("");
    pending.resolve({ data: layers });
    await flushPromises();
    expect(dataRequests()).toHaveLength(2);
    for (const [url] of dataRequests()) {
      expect(new URL(url, window.location.origin).searchParams.get("is_master")).toBe("false");
      expect(
        new URL(url, window.location.origin).searchParams.get("layer") ??
          new URL(url, window.location.origin).searchParams.get("layer_id"),
      ).toBe("a");
    }
    expect(api.get.mock.calls.filter(([url]) => url === getLayersUrl)).toHaveLength(1);
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["a"]);
    expect([...useShapeStore().shapeList.keys()]).toEqual(["a"]);
    expect(frameComponent().props("srcUrl")).toContain("layer=a&is_master=false");
    expect(spinner()).toBe(true);
    frameComponent().vm.$emit("mapLoaded", frameComponent().props("srcUrl"));
    await flushPromises();
    expect(spinner()).toBe(false);
  });

  it.each([null, "deleted", "master"])(
    "uses master for a missing/deleted/master selection (%s)",
    async (saved) => {
      if (saved) localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, saved);
      mountView();
      await flushPromises();
      expect(dataRequests()).toHaveLength(2);
      for (const [url] of dataRequests())
        expect(new URL(url, window.location.origin).searchParams.get("is_master")).toBe("true");
      expect(frameComponent().props("srcUrl")).toContain("layer=master&is_master=true");
      expect(localStorage.getItem(LAST_ACTIVE_LAYER_STORAGE_KEY)).toBe("master");
    },
  );

  it("does not fetch all data or keep the spinner open when metadata fails", async () => {
    layerResponse = Promise.reject(new Error("offline"));
    mountView();
    await flushPromises();
    expect(dataRequests()).toHaveLength(0);
    expect(spinner()).toBe(false);
    expect(wrapper!.getComponent({ name: "MessageModal" }).props("message")).toContain("初期情報");
    expect(localStorage.getItem(LAST_ACTIVE_LAYER_STORAGE_KEY)).toBeNull();
  });

  it("falls back after a failed saved-layer request and saves only the successful selection", async () => {
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    const failed = deferred<{ data: ReturnType<typeof shape>[] }>();
    getShapes = (id) => (id === "a" ? failed.promise : Promise.resolve({ data: [shape(id)] }));
    mountView();
    await flushPromises();
    expect(localStorage.getItem(LAST_ACTIVE_LAYER_STORAGE_KEY)).toBe("a");
    expect(frameComponent().props("srcUrl")).toBe("");
    failed.reject(new Error("failed"));
    await flushPromises();
    expect(localStorage.getItem(LAST_ACTIVE_LAYER_STORAGE_KEY)).toBe("master");
    expect([...useShapeStore().shapeList.keys()]).toEqual(["master"]);
  });

  it("shows an error and closes the spinner when master data fails", async () => {
    getShapes = async () => {
      throw new Error("offline");
    };
    mountView();
    await flushPromises();
    expect(spinner()).toBe(false);
    expect(frameComponent().props("srcUrl")).toBe("");
    expect(localStorage.getItem(LAST_ACTIVE_LAYER_STORAGE_KEY)).toBeNull();
    expect(wrapper!.getComponent({ name: "MessageModal" }).props("message")).toContain(
      "地図データ",
    );
  });

  it("スプラッシュ中も取得を進め、終了後に地図が未表示ならプログレスを表示する", async () => {
    const showSplashScreen = ref(true);
    mountView(showSplashScreen);
    expect(spinner()).toBe(false);
    await flushPromises();
    expect(dataRequests()).toHaveLength(2);
    expect(frameComponent().props("srcUrl")).not.toBe("");
    expect(spinner()).toBe(false);

    showSplashScreen.value = false;
    await flushPromises();
    expect(spinner()).toBe(true);
    frameComponent().vm.$emit("mapLoaded", frameComponent().props("srcUrl"));
    await flushPromises();
    expect(spinner()).toBe(false);

    await changeLayer("a");
    expect(spinner()).toBe(true);
    frameComponent().vm.$emit("mapLoaded", frameComponent().props("srcUrl"));
    await flushPromises();
    expect(spinner()).toBe(false);
  });

  it("スプラッシュ中に地図を読み終えた場合は終了後もプログレスを表示しない", async () => {
    const showSplashScreen = ref(true);
    mountView(showSplashScreen);
    await flushPromises();
    frameComponent().vm.$emit("mapLoaded", frameComponent().props("srcUrl"));
    await flushPromises();
    expect(spinner()).toBe(false);
    showSplashScreen.value = false;
    await flushPromises();
    expect(spinner()).toBe(false);
  });

  it("stops waiting for an old frame when the next layer and its fallback fail", async () => {
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    expect(spinner()).toBe(true);
    getShapes = async () => {
      throw new Error("offline");
    };
    await changeLayer("b");
    expect(spinner()).toBe(false);
    expect(frameComponent().props("srcUrl")).toContain("layer=a&");
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["a"]);
    expect([...useShapeStore().shapeList.keys()]).toEqual(["a"]);
    expect(localStorage.getItem(LAST_ACTIVE_LAYER_STORAGE_KEY)).toBe("a");
  });

  it("shares pending data safely across A to B and back to A", async () => {
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    const firstMarkers = deferred<{ data: Record<string, ReturnType<typeof marker>> }>();
    const firstShapes = deferred<{ data: ReturnType<typeof shape>[] }>();
    getMarkers = (id) =>
      id === "a" ? firstMarkers.promise : Promise.resolve({ data: { [id]: marker(id) } });
    getShapes = (id) => (id === "a" ? firstShapes.promise : Promise.resolve({ data: [shape(id)] }));
    mountView();
    await flushPromises();
    await changeLayer("b");
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["b"]);
    firstMarkers.resolve({ data: { a: marker("a") } });
    firstShapes.resolve({ data: [shape("a")] });
    await flushPromises();
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["b"]);
    expect([...useShapeStore().shapeList.keys()]).toEqual(["b"]);
    await changeLayer("a");
    expect(dataRequests()).toHaveLength(4);
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["a"]);
    expect([...useShapeStore().shapeList.keys()]).toEqual(["a"]);
    const latestUrl = frameComponent().props("srcUrl");
    frameComponent().vm.$emit("mapLoaded", "old-map-url");
    await flushPromises();
    expect(spinner()).toBe(true);
    frameComponent().vm.$emit("mapLoaded", latestUrl);
    await flushPromises();
    expect(spinner()).toBe(false);
  });

  it("レイヤの制限設定を地図へ渡し、変更しても地図やデータを再取得しない", async () => {
    mountView();
    await flushPromises();
    const src = frameComponent().props("srcUrl");
    const count = dataRequests().length;
    expect(frameComponent().props("inputPolicies")).toEqual({ master: false, a: false, b: false });
    useLayersStore().layersList.get("a")!.restrict_free_text = true;
    await flushPromises();
    expect(frameComponent().props("inputPolicies")).toEqual({ master: false, a: true, b: false });
    expect(frameComponent().props("srcUrl")).toBe(src);
    expect(dataRequests()).toHaveLength(count);
    useLayersStore().layersList.get("a")!.restrict_free_text = false;
    await flushPromises();
    expect(frameComponent().props("inputPolicies")).toEqual({ master: false, a: false, b: false });
  });
  it("登録編集の保存結果を表示中のオブジェクトと地図へ反映する", async () => {
    mountView();
    await flushPromises();
    const object = { ...marker("master"), detail: "修正後の本文" };
    window.dispatchEvent(new CustomEvent("geocode-answer-updated", { detail: object }));
    await flushPromises();
    expect(useMapObjectStore().mapObjectList.get("master")?.detail).toBe("修正後の本文");
    expect(updateFrame).toHaveBeenCalledWith(
      expect.objectContaining({ objectType: "marker", id: "master", detail: "修正後の本文" }),
    );
    window.dispatchEvent(
      new CustomEvent("geocode-answer-updated", {
        detail: { ...marker("hidden"), detail: "別レイヤ" },
      }),
    );
    await flushPromises();
    expect(useMapObjectStore().mapObjectList.has("hidden")).toBe(false);
  });
});

describe("cached map data and mutation synchronization", () => {
  it("supplies the same initial records to the parent-mode map and reuses a visited layer", async () => {
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    expect(new URL(frameComponent().props("srcUrl")).searchParams.get("data_source")).toBe(
      "parent",
    );
    expect(initializeFrame).toHaveBeenCalledWith(
      expect.objectContaining({
        markers: { a: marker("a") },
        shapes: [shape("a")],
        scopeKey: "a",
      }),
    );
    await changeLayer("b");
    expect(dataRequests()).toHaveLength(4);
    await changeLayer("a");
    expect(dataRequests()).toHaveLength(4);
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["a"]);
    expect([...useShapeStore().shapeList.keys()]).toEqual(["a"]);
  });

  it("applies map additions and deletions to the original records without fetching either list", async () => {
    mountView();
    await flushPromises();
    const count = dataRequests().length;
    const acknowledge = vi.fn();
    const added = { ...marker("new"), layer_id: "master" };
    frameComponent().vm.$emit(
      "mapObjectChanged",
      {
        operation: "upsert",
        objectType: "marker",
        object: added,
        mutationId: "add-1",
      },
      acknowledge,
    );
    await flushPromises();
    expect(acknowledge).toHaveBeenCalledWith(true);
    expect(useMapObjectStore().getById("new")).toEqual(added);
    frameComponent().vm.$emit(
      "mapObjectChanged",
      {
        operation: "delete",
        objectType: "shape",
        id: "master",
        mutationId: "delete-1",
      },
      acknowledge,
    );
    await flushPromises();
    expect(useShapeStore().getById("master")).toBeUndefined();
    expect(dataRequests()).toHaveLength(count);
    // 通知を再試行しても安全であり、サーバーの更新処理は繰り返さない。
    frameComponent().vm.$emit(
      "mapObjectChanged",
      {
        operation: "delete",
        objectType: "shape",
        id: "master",
        mutationId: "delete-1",
      },
      acknowledge,
    );
    await flushPromises();
    expect(dataRequests()).toHaveLength(count);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("re-supplies cached records after a map update failure without fetching the lists", async () => {
    mountView();
    await flushPromises();
    const count = dataRequests().length;
    updateFrame.mockResolvedValueOnce(false);
    const object = { ...marker("master"), detail: "保存済みの本文" };
    window.dispatchEvent(new CustomEvent("geocode-answer-updated", { detail: object }));
    await flushPromises();
    expect(initializeFrame).toHaveBeenLastCalledWith(
      expect.objectContaining({
        markers: { master: object },
      }),
    );
    expect(dataRequests()).toHaveLength(count);
  });
});

describe("map lifecycle while data changes", () => {
  it("uses the latest original records when the iframe asks to initialize again", async () => {
    mountView();
    await flushPromises();
    const requests = dataRequests().length;
    frameComponent().vm.$emit(
      "mapObjectChanged",
      {
        operation: "delete",
        objectType: "shape",
        id: "master",
        mutationId: "gone",
      },
      vi.fn(),
    );
    frameComponent().vm.$emit("mapDataRequested");
    await flushPromises();
    expect(initializeFrame).toHaveBeenLastCalledWith(expect.objectContaining({ shapes: [] }));
    expect(dataRequests()).toHaveLength(requests);
  });

  it("restores the previous cached scope and URL if the new iframe cannot apply data", async () => {
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    initializeFrame.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await changeLayer("b");
    expect(frameComponent().props("srcUrl")).toContain("layer=a&");
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["a"]);
    expect([...useShapeStore().shapeList.keys()]).toEqual(["a"]);
    expect(dataRequests()).toHaveLength(4);
    expect(localStorage.getItem(LAST_ACTIVE_LAYER_STORAGE_KEY)).toBe("a");
  });

  it("retains a saved change from the visible old map when the next scope fetch fails", async () => {
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    const pending = deferred<{ data: ReturnType<typeof shape>[] }>();
    getShapes = (id) => (id === "b" ? pending.promise : Promise.resolve({ data: [shape(id)] }));
    await changeLayer("b");
    frameComponent().vm.$emit(
      "mapObjectChanged",
      {
        operation: "upsert",
        objectType: "marker",
        object: { ...marker("added"), layer_id: "a" },
        mutationId: "during-fetch",
      },
      vi.fn(),
    );
    await flushPromises();
    pending.reject(new Error("offline"));
    await flushPromises();
    expect(frameComponent().props("srcUrl")).toContain("layer=a&");
    expect(useMapObjectStore().mapObjectList.has("added")).toBe(true);
    expect(dataRequests()).toHaveLength(4);
  });

  it("finishes a parent-owned save after its source map has been replaced", async () => {
    mountView();
    await flushPromises();
    const pending = deferred<{ status: number; data: unknown }>();
    api.request.mockReturnValue(pending.promise);
    const reply = vi.fn();
    frameComponent().vm.$emit(
      "mapObjectWriteRequested",
      {
        url: "/marker?layer_id=master&latitude=35&longitude=139",
        method: "POST",
        requestId: "write-old-frame",
      },
      reply,
    );
    await flushPromises();
    await changeLayer("a");
    const saved = { ...marker("saved"), layer_id: "master", update_at: "2026-10-27T00:00:00" };
    pending.resolve({ status: 201, data: { id: "saved", message: "Created", object: saved } });
    await flushPromises();
    expect(useMapObjectStore().getById("saved")).toEqual(saved);
    expect(useMapObjectStore().mapObjectList.has("saved")).toBe(false);
    expect(api.request).toHaveBeenCalledTimes(1);
    await changeLayer("master");
    expect(useMapObjectStore().mapObjectList.has("saved")).toBe(true);
    expect(dataRequests()).toHaveLength(2);
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ status: 201 }));
  });

  it("updates search matches locally after a map mutation", async () => {
    mountView();
    await flushPromises();
    api.get.mockResolvedValueOnce({ data: { markers: {}, shape_ids: [] } });
    await useMapObjectStore().queryWordMapObject("needle", "", "master");
    const requests = api.get.mock.calls.length;
    const added = { ...marker("matching"), layer_id: "master", marker_name: "needle" };
    frameComponent().vm.$emit(
      "mapObjectChanged",
      { operation: "upsert", objectType: "marker", object: added, mutationId: "match" },
      vi.fn(),
    );
    await flushPromises();
    expect(useMapObjectStore().mapObjectList.has("matching")).toBe(true);
    frameComponent().vm.$emit(
      "mapObjectChanged",
      {
        operation: "upsert",
        objectType: "marker",
        object: { ...added, marker_name: "other" },
        mutationId: "unmatch",
      },
      vi.fn(),
    );
    await flushPromises();
    expect(useMapObjectStore().mapObjectList.has("matching")).toBe(false);
    expect(api.get.mock.calls).toHaveLength(requests);
  });
});

describe("search responses during layer navigation", () => {
  it("restores server text matches after a failed reload without changing database case folding", async () => {
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    const record = { ...marker("a"), marker_name: "Ａ地点" };
    getMarkers = async () => ({ data: { a: record } });
    mountView();
    await flushPromises();
    api.get.mockResolvedValueOnce({ data: { markers: {}, shape_ids: [] } });
    wrapper!
      .getComponent({ name: "MapObjectTable" })
      .vm.$emit("mapObjectSearch", { query1: "ａ", query2: "" }, false);
    await flushPromises();
    const markers = useMapObjectStore();
    expect(markers.mapObjectList.size).toBe(0);
    getShapes = async () => {
      throw Error("offline");
    };
    frameComponent().vm.$emit("mapReloadRequested");
    await flushPromises();
    expect(markers.search?.query1).toBe("ａ");
    expect(markers.mapObjectList.size).toBe(0);
    markers.setAttributeSearch(
      {
        common_form_id: "form",
        definition_version: 1,
        layer_ids: ["a"],
        conditions: [],
      },
      {
        common_form_id: "form",
        definition_version: 1,
        as_of: "2026-10-30T00:00:00Z",
        marker_ids: ["a"],
        shape_ids: [],
        target_count: 1,
      },
    );
    expect(markers.mapObjectList.size).toBe(0);
    markers.setAttributeSearch(null, null);
    expect(markers.mapObjectList.size).toBe(0);
  });
  it("does not restore another layer with the previous layer's delayed query", async () => {
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    const pending = deferred<{
      data: { markers: Record<string, ReturnType<typeof marker>>; shape_ids: string[] };
    }>();
    api.get.mockReturnValueOnce(pending.promise);
    wrapper!
      .getComponent({ name: "MapObjectTable" })
      .vm.$emit("mapObjectSearch", { query1: "old query", query2: "" }, false);
    await flushPromises();
    await changeLayer("b");
    pending.resolve({ data: { markers: {}, shape_ids: [] } });
    await flushPromises();
    getShapes = async () => {
      throw new Error("offline");
    };
    await changeLayer("a");
    expect(frameComponent().props("srcUrl")).toContain("layer=a&");
    // A はキャッシュ済みのため、取得できない新しい範囲を指定し、以前の表示への復元を検証する。
    await changeLayer("b");
    useMapObjectStore().invalidateCache();
    useShapeStore().invalidateCache();
    await changeLayer("a");
    expect(frameComponent().props("srcUrl")).toContain("layer=b&");
    expect(useMapObjectStore().search).toBeNull();
    expect(useMapObjectStore().mapObjectList.has("b")).toBe(true);
  });
});

describe("persistent editor startup", () => {
  const session = { accountId: "user", generation: "first-login" };
  const ticket = { ...session, revision: 1, memoryEpoch: 1 };
  const fetchedAt = Date.UTC(2026, 11, 1, 0, 30);

  function storage() {
    vi.spyOn(Date, "now").mockReturnValue(fetchedAt + 60_000);
    vi.spyOn(mapPersistence, "session").mockResolvedValue(session);
    vi.spyOn(mapPersistence, "begin").mockResolvedValue(ticket);
    const read = vi.spyOn(mapPersistence, "read");
    const save = vi.spyOn(mapPersistence, "save").mockResolvedValue(true);
    return { read, save };
  }

  it.each(["master", "a"])(
    "起動時に期限切れの %s の端末保存を両方とも再取得する",
    async (layer) => {
      const { read, save } = storage();
      vi.mocked(Date.now).mockReturnValue(fetchedAt + 6 * 3_600_000);
      read.mockResolvedValue({ markers: [], shapes: [], fetchedAt });
      localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, layer);
      mountView();
      await flushPromises();
      expect(dataRequests().filter(([url]) => url.startsWith(getMapObjectsUrl))).toHaveLength(1);
      expect(dataRequests().filter(([url]) => url.startsWith(shapesUrl))).toHaveLength(1);
      expect(save.mock.lastCall?.[6]).toBe(Date.now());
    },
  );

  it("片側の期限境界で両方を再取得し、失敗時の取得日時と他の有効レイヤを保持する", async () => {
    const { read, save } = storage();
    vi.spyOn(mapPersistence, "hours").mockReturnValue(1);
    read.mockResolvedValue(null);
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    const objects = useMapObjectStore();
    const shapes = useShapeStore();
    const originalTime = objects.getScopeFetchedAt("a", false)!;
    vi.mocked(Date.now).mockReturnValue(originalTime + 30 * 60_000);
    await changeLayer("b");
    shapes.setScopeFetchedAt("a", false, Date.now());
    vi.mocked(Date.now).mockReturnValue(originalTime + 3_600_000);
    api.get.mockClear();
    save.mockClear();
    getShapes = async () => {
      throw Error("offline");
    };
    await changeLayer("a");
    expect(dataRequests()).toHaveLength(2);
    expect(save).not.toHaveBeenCalled();
    expect(objects.getScopeFetchedAt("a", false)).toBe(originalTime);
    expect(shapes.getScopeFetchedAt("a", false)).toBe(originalTime + 30 * 60_000);
    getShapes = async (id) => ({ data: [shape(id)] });
    await changeLayer("a");
    expect(dataRequests()).toHaveLength(4);
    expect(objects.getScopeFetchedAt("a", false)).toBe(Date.now());
    await changeLayer("b");
    expect(dataRequests()).toHaveLength(4);
  });

  it("0時間では起動・再選択ごとに両一覧を取得し、端末保存を読み書きしない", async () => {
    const { read, save } = storage();
    const hours = vi.spyOn(mapPersistence, "hours").mockReturnValue(0);
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    await changeLayer("b");
    await changeLayer("a");
    expect(dataRequests().filter(([url]) => url.startsWith(getMapObjectsUrl))).toHaveLength(3);
    expect(dataRequests().filter(([url]) => url.startsWith(shapesUrl))).toHaveLength(3);
    expect(read).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    // 別タブで0を解除した場合も、0時間の間に表示したBを保存分として使わない。
    hours.mockReturnValue(6);
    api.get.mockClear();
    await changeLayer("b");
    expect(dataRequests()).toHaveLength(2);
  });

  it.each([false, true])(
    "includes a newly created owned layer when opening master (created during GET: %s)",
    async (duringRead) => {
      const { read, save } = storage();
      read.mockResolvedValue(null);
      localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
      mountView();
      await flushPromises();
      const fresh = { ...layers.a!, id: "new-layer", layer_name: "new" };
      const updated = Promise.resolve({ data: { ...layers, [fresh.id]: fresh } });
      if (!duringRead) layerResponse = updated;
      const record = { ...marker("new-marker"), layer_id: fresh.id };
      const drawing = { ...shape("new-shape"), layer_id: fresh.id };
      getMarkers = async () => {
        if (duringRead) layerResponse = updated;
        return { data: { [record.id]: record } };
      };
      getShapes = async () => ({ data: [drawing] });
      api.get.mockClear();
      await changeLayer("master");
      expect(dataRequests()).toHaveLength(2);
      expect(api.get.mock.calls.filter(([url]) => url === getLayersUrl)).toHaveLength(
        duringRead ? 2 : 1,
      );
      expect(initializeFrame).toHaveBeenLastCalledWith(
        expect.objectContaining({
          markers: { [record.id]: record },
          shapes: [drawing],
          scopeKey: "all",
        }),
      );
      expect(useLayersStore().layersList.has(fresh.id)).toBe(true);
      expect(save.mock.lastCall?.[3]).toEqual(
        expect.arrayContaining(["master", "a", "b", fresh.id]),
      );
    },
  );

  it.each(["a", "master"])(
    "restores a full saved scope %s and refreshes both lists on explicit reload",
    async (layer) => {
      const { read, save } = storage();
      const cached = { ...marker("cached"), layer_id: layer };
      read.mockResolvedValue({ markers: [cached], shapes: [], fetchedAt });
      localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, layer);
      mountView();
      await flushPromises();

      expect(read).toHaveBeenCalledWith(
        ticket,
        layer,
        layer === "master",
        expect.arrayContaining(["a", "b", "master"]),
      );
      expect(dataRequests()).toHaveLength(0);
      expect(initializeFrame).toHaveBeenCalledWith(
        expect.objectContaining({
          markers: { cached },
          shapes: [],
        }),
      );
      expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["cached"]);
      expect(save).not.toHaveBeenCalled();
      await wrapper!.get('button[title="リロード"]').trigger("click");
      await flushPromises();

      expect(dataRequests()).toHaveLength(2);
      expect(initializeFrame).toHaveBeenLastCalledWith(
        expect.objectContaining({
          markers: { [layer]: marker(layer) },
          shapes: [shape(layer)],
        }),
      );
      expect(save).toHaveBeenCalledTimes(1);
    },
  );

  it("treats a fully saved empty scope as loaded", async () => {
    const { read, save } = storage();
    read.mockResolvedValue({ markers: [], shapes: [], fetchedAt });
    mountView();
    await flushPromises();
    expect(dataRequests()).toHaveLength(0);
    expect(initializeFrame).toHaveBeenCalledWith(
      expect.objectContaining({ markers: {}, shapes: [] }),
    );
    expect(save).not.toHaveBeenCalled();
  });

  it("retries the same layer from the network when its restored snapshot cannot initialize the map", async () => {
    const { read, save } = storage();
    read.mockResolvedValue({ markers: [], shapes: [], fetchedAt });
    const invalidate = vi.spyOn(mapPersistence, "invalidate").mockResolvedValue();
    initializeFrame.mockResolvedValueOnce(false);
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    expect(read).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(dataRequests()).toHaveLength(2);
    expect(initializeFrame).toHaveBeenLastCalledWith(
      expect.objectContaining({
        scopeKey: "a",
        markers: { a: marker("a") },
        shapes: [shape("a")],
      }),
    );
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("reuses an in-memory scope until another tab's write is observed, then fetches it before republishing", async () => {
    const { read, save } = storage();
    read.mockResolvedValue(null);
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    await changeLayer("b");
    await changeLayer("a");
    expect(dataRequests()).toHaveLength(4);
    expect(save).toHaveBeenCalledTimes(2);
    await changeLayer("b");
    vi.mocked(mapPersistence.begin).mockResolvedValue({ ...ticket, revision: 5, memoryEpoch: 2 });
    getMarkers = async () => ({ data: {} });
    getShapes = async () => ({ data: [] });
    await changeLayer("a");
    expect(dataRequests()).toHaveLength(6);
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ memoryEpoch: 2 }),
      "a",
      false,
      expect.any(Array),
      [],
      [],
      expect.any(Number),
      true,
    );
  });

  it("bypasses a saved empty snapshot on a browser reload", async () => {
    Object.defineProperty(performance, "getEntriesByType", {
      value: () => [{ type: "reload" }],
      configurable: true,
    });
    try {
      const { read, save } = storage();
      read.mockResolvedValue({ markers: [], shapes: [], fetchedAt });
      mountView();
      await flushPromises();
      expect(read).not.toHaveBeenCalled();
      expect(dataRequests()).toHaveLength(2);
      expect(save).toHaveBeenCalledTimes(1);
    } finally {
      Reflect.deleteProperty(performance, "getEntriesByType");
    }
  });

  it("retains both displayed originals and the saved generation when one side of a reload fails", async () => {
    const { read, save } = storage();
    const old = { ...marker("old"), layer_id: "master" };
    read.mockResolvedValue({ markers: [old], shapes: [], fetchedAt });
    mountView();
    await flushPromises();
    const replacement = { ...marker("replacement"), layer_id: "master" };
    getMarkers = async () => ({ data: { replacement } });
    getShapes = async () => {
      throw Error("offline");
    };
    await wrapper!.get('button[title="リロード"]').trigger("click");
    await flushPromises();

    expect(dataRequests()).toHaveLength(2);
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["old"]);
    expect(initializeFrame).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it("does not replace a committed snapshot on a failed iframe application", async () => {
    const { read, save } = storage();
    read.mockResolvedValue(null);
    initializeFrame.mockResolvedValue(false);
    mountView();
    await flushPromises();
    expect(dataRequests()).toHaveLength(2);
    expect(save).not.toHaveBeenCalled();
  });

  it("drops A's delayed disk read after logout and B's login", async () => {
    const { read, save } = storage();
    const pending = deferred<{
      markers: ReturnType<typeof marker>[];
      shapes: [];
      fetchedAt: number;
    }>();
    read.mockReturnValue(pending.promise);
    mountView();
    await flushPromises();
    expect(read).toHaveBeenCalledTimes(1);
    const auth = useAuthStore();
    auth.logout();
    auth.login();
    auth.setAccount("B");
    pending.resolve({ markers: [marker("master")], shapes: [], fetchedAt });
    await flushPromises();
    expect(auth.accountId).toBe("B");
    expect(useMapObjectStore().mapObjectList.size).toBe(0);
    expect(useShapeStore().shapeList.size).toBe(0);
    expect(frameComponent().props("srcUrl")).toBe("");
    expect(initializeFrame).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(dataRequests()).toHaveLength(0);
  });

  it("starts B from B's records after A's refresh token expires", async () => {
    const { read, save } = storage();
    vi.mocked(mapPersistence.session).mockImplementation(async (accountId) => ({
      accountId,
      generation: accountId,
    }));
    vi.mocked(mapPersistence.begin).mockImplementation(async (owner) => ({
      ...owner,
      revision: 1,
      memoryEpoch: 1,
    }));
    const aRecord = { ...marker("A-private"), layer_id: "master" };
    read.mockImplementation(async (request) =>
      request.accountId === "user" ? { markers: [aRecord], shapes: [], fetchedAt } : null,
    );
    mountView();
    await flushPromises();
    expect(useMapObjectStore().getById("A-private")).toEqual(aRecord);

    const get = api.get.getMockImplementation()!;
    api.isAxiosError.mockReturnValue(true);
    api.get.mockImplementation((url: string) =>
      url.endsWith("/account/auth")
        ? Promise.reject({ response: { status: 401, data: { error: "refresh_token_expired" } } })
        : get(url),
    );
    await wrapper!.get('button[title="リロード"]').trigger("click");
    await flushPromises();
    expect(useAuthStore().isAuthenticated).toBe(false);
    expect(frameComponent().props("srcUrl")).toBe("");
    expect(useMapObjectStore().recordCache.records.size).toBe(0);
    wrapper!.unmount();
    wrapper = undefined;
    useAuthStore().login();
    read.mockClear();
    initializeFrame.mockClear();
    api.get.mockImplementation((url: string) => {
      if (url.endsWith("/account/auth")) return Promise.resolve({ data: { id: "B" } });
      if (url === getLayersUrl)
        return Promise.resolve({ data: { master: { ...layers.master!, user_id: "B" } } });
      return get(url);
    });
    const bRecord = { ...marker("B-own"), layer_id: "master" };
    getMarkers = async () => ({ data: { [bRecord.id]: bRecord } });
    getShapes = async () => ({ data: [] });
    mountView();
    await flushPromises();
    expect(dataRequests()).toHaveLength(2);
    expect(read).not.toHaveBeenCalled();
    expect(vi.mocked(mapPersistence.begin).mock.lastCall?.[0].accountId).toBe("B");
    expect(useMapObjectStore().getById("A-private")).toBeUndefined();
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["B-own"]);
    expect(initializeFrame).toHaveBeenCalledTimes(1);
    expect(initializeFrame).toHaveBeenCalledWith(
      expect.objectContaining({ markers: { "B-own": bRecord } }),
    );
    expect(save.mock.lastCall?.[0].accountId).toBe("B");
  });

  it("does not restore the previous account when online identity is unavailable", async () => {
    const { read } = storage();
    const get = api.get.getMockImplementation()!;
    api.get.mockImplementation((url: string) =>
      url.endsWith("/account/auth") ? { data: {} } : get(url),
    );
    mountView();
    await flushPromises();
    expect(dataRequests()).toHaveLength(0);
    expect(read).not.toHaveBeenCalled();
    expect(frameComponent().props("srcUrl")).toBe("");
    expect(useAuthStore().isAuthenticated).toBe(false);
  });
});

describe("map account boundary", () => {
  it("removes the previous account's map and rejects its delayed writes after logout", async () => {
    mountView();
    await flushPromises();
    const count = dataRequests().length;
    useAuthStore().logout();
    await flushPromises();
    expect(frameComponent().props("srcUrl")).toBe("");
    expect(useMapObjectStore().getById("master")).toBeUndefined();
    const reply = vi.fn();
    frameComponent().vm.$emit(
      "mapObjectWriteRequested",
      { url: "/shape", method: "POST", body: {}, requestId: "old-user" },
      reply,
    );
    await flushPromises();
    expect(api.request).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ status: 409 }));
    expect(dataRequests()).toHaveLength(count);
  });
});

describe("delayed answer results from another scope", () => {
  it("updates the cached old record without adding its marker to the current map", async () => {
    localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
    mountView();
    await flushPromises();
    await changeLayer("b");
    const count = dataRequests().length;
    updateFrame.mockClear();
    window.dispatchEvent(
      new CustomEvent("geocode-answer-updated", {
        detail: { ...marker("a"), detail: "saved after navigation" },
      }),
    );
    await flushPromises();
    expect(useMapObjectStore().getById("a")?.detail).toBe("saved after navigation");
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["b"]);
    expect(updateFrame).not.toHaveBeenCalled();
    expect(dataRequests()).toHaveLength(count);
  });
});

describe("table visibility without reloading the map", () => {
  it("suspends/reopens the table without replacing the iframe or fetching map records", async () => {
    mountView();
    await flushPromises();
    const frameVm = frameComponent().vm;
    const source = frameComponent().props("srcUrl");
    const requests = dataRequests().length;
    const initializations = initializeFrame.mock.calls.length;
    const reloads = reloadFrame.mock.calls.length;
    const table = () => wrapper!.getComponent({ name: "MapObjectTable" });
    expect(table().props("active")).toBe(false);
    wrapper!.getComponent({ name: "MapToolbar" }).vm.$emit("openFunction");
    await flushPromises();
    expect(table().props("active")).toBe(true);
    await wrapper!.get("#content-function > #function-close-elm:first-child").trigger("click");
    expect(table().props("active")).toBe(false);
    await flushPromises();
    expect(frameComponent().vm).toBe(frameVm);
    expect(frameComponent().props("srcUrl")).toBe(source);
    expect(dataRequests()).toHaveLength(requests);
    expect(initializeFrame).toHaveBeenCalledTimes(initializations);
    expect(reloadFrame).toHaveBeenCalledTimes(reloads);
  });
});

const OPERATIONS_MOBILE = true;
const formats = ["spz", "glb"] as const;
const savedModel = (format: string) => `01913080-e977-7abc-8def-0123456789ab.${format}`;
const modelLink = (format: string) =>
  `[3D空間を開く（現場）](/images/${format}/${savedModel(format)})`;

// 実際の Pinia ストアと再現可能なテストデータを使い、親子間の取り決めを検証する。
const insertMarkdown = vi.fn();
const initializeLayerList = vi.fn();
const operationStub = (name: string, props: string[], methods: Record<string, unknown>) =>
  defineComponent({
    name,
    props,
    setup(_, { expose }) {
      expose(methods);
      return () => null;
    },
  });
const operationComponent = (name: string) => wrapper!.getComponent({ name });
const operationMessage = () => operationComponent("MessageModal").props("message");
const layerConfirmation = () => wrapper!.findAllComponents({ name: "ConfirmModal" })[0]!;
async function operationsReady(extraStubs: Record<string, unknown> = {}, attached = false) {
  localStorage.setItem(LAST_ACTIVE_LAYER_STORAGE_KEY, "a");
  wrapper = shallowMount(MapView, {
    attachTo: attached ? document.body : undefined,
    global: {
      provide: { isShowAppHeader: ref(true), showSplashScreen: ref(false) },
      stubs: {
        MapIframe: frame,
        ModalHeader: false,
        UploadedLinkContent: false,
        LayerListModal: operationStub("LayerListModal", ["isOpen"], {
          initSearch: initializeLayerList,
          handleOpen: initializeLayerList,
        }),
        MapObjectEditModal: operationStub(
          "MapObjectEditModal",
          ["isOpen", "targetType", "targetId", "layerList", "isHttpsProtocol"],
          { insertUploadedMarkdown: insertMarkdown },
        ),
        ...extraStubs,
      },
    },
  });
  await flushPromises();
  frameComponent().vm.$emit("mapLoaded", frameComponent().props("srcUrl"));
  await flushPromises();
  expect(spinner()).toBe(false);
}
async function requestLayerDeletion() {
  operationComponent("LayerListModal").vm.$emit(
    OPERATIONS_MOBILE ? "delete" : "deleteLayer",
    "a",
    "a",
  );
  await flushPromises();
  expect(layerConfirmation().props("isOpen")).toBe(true);
  expect(layerConfirmation().props("message")).toContain("a");
}

describe("地図画面のレイヤ・編集・共有操作", () => {
  it("削除の取消ではAPIも一覧も変更しない", async () => {
    await operationsReady();
    const remove = vi.spyOn(useLayersStore(), "deleteLayer");
    await requestLayerDeletion();
    layerConfirmation().vm.$emit("cancel");
    await flushPromises();
    expect(layerConfirmation().props("isOpen")).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    expect(operationComponent("MapToolbar").props("activeLayer")).toBe("a");
    expect(useLayersStore().layersList.has("a")).toBe(true);
  });

  it("削除失敗では選択・表示データを保持し、成功通知を出さない", async () => {
    await operationsReady();
    const remove = vi.spyOn(useLayersStore(), "deleteLayer").mockResolvedValue(false);
    const reload = vi.spyOn(useLayersStore(), "initList");
    const requests = dataRequests().length;
    await requestLayerDeletion();
    layerConfirmation().vm.$emit("confirm");
    await flushPromises();
    expect(remove).toHaveBeenCalledExactlyOnceWith("a");
    expect(reload).not.toHaveBeenCalled();
    expect(dataRequests()).toHaveLength(requests);
    expect(operationComponent("MapToolbar").props("activeLayer")).toBe("a");
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["a"]);
    expect(useLayersStore().layersList.has("a")).toBe(true);
    expect(operationMessage()).toBe("a を削除できませんでした。");
    expect(spinner()).toBe(false);
  });

  it("削除と再取得が完了した場合だけ成功を通知し、masterへ戻す", async () => {
    await operationsReady();
    vi.spyOn(useLayersStore(), "deleteLayer").mockResolvedValue(true);
    layerResponse = Promise.resolve({ data: { master: layers.master!, b: layers.b! } });
    await requestLayerDeletion();
    layerConfirmation().vm.$emit("confirm");
    await flushPromises();
    expect(operationMessage()).toBe("a を削除しました。");
    expect(operationComponent("MapToolbar").props("activeLayer")).toBe("master");
    expect(useLayersStore().layersList.has("a")).toBe(false);
    expect(localStorage.getItem(LAST_ACTIVE_LAYER_STORAGE_KEY)).toBe("master");
    expect([...useMapObjectStore().mapObjectList.keys()]).toEqual(["master"]);
  });

  it.each(["objects", "layers"])("削除後の同期失敗を削除失敗と区別する: %s", async (failure) => {
    await operationsReady();
    const remove = vi.spyOn(useLayersStore(), "deleteLayer").mockResolvedValue(true);
    const reload = vi.spyOn(useLayersStore(), "initList");
    if (failure === "objects")
      getShapes = async () => {
        throw new Error("offline");
      };
    else reload.mockResolvedValue(false);
    await requestLayerDeletion();
    layerConfirmation().vm.$emit("confirm");
    await flushPromises();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(operationMessage()).toBe(
      "a は削除されましたが、画面の同期に失敗しました。再読み込みしてください。",
    );
    expect(reload).toHaveBeenCalledTimes(failure === "objects" ? 0 : 1);
    expect(layerConfirmation().props("isOpen")).toBe(false);
  });

  it("削除処理中の二重確認でAPIを重複送信しない", async () => {
    await operationsReady();
    const pending = deferred<boolean>();
    const remove = vi.spyOn(useLayersStore(), "deleteLayer").mockReturnValue(pending.promise);
    await requestLayerDeletion();
    layerConfirmation().vm.$emit("confirm");
    layerConfirmation().vm.$emit("confirm");
    await flushPromises();
    expect(remove).toHaveBeenCalledTimes(1);
    pending.resolve(false);
    await flushPromises();
    expect(operationMessage()).toBe("a を削除できませんでした。");
  });

  it("名前変更の対象IDと名前を渡し、閉じる操作を反映する", async () => {
    await operationsReady();
    operationComponent("LayerListModal").vm.$emit("rename", "a", "現場レイヤ");
    await flushPromises();
    const modal = operationComponent("LayerRenameModal");
    expect(modal.props()).toMatchObject({ isOpen: true, layerId: "a", currentName: "現場レイヤ" });
    modal.vm.$emit("close");
    await flushPromises();
    expect(modal.props("isOpen")).toBe(false);
  });

  it.each(["marker", "shape"])("編集対象を渡し、終了後に対象IDを残さない: %s", async (type) => {
    await operationsReady();
    operationComponent("MapObjectTable").vm.$emit("editObject", type, "target-id");
    await flushPromises();
    const modal = operationComponent("MapObjectEditModal");
    expect(modal.props()).toMatchObject({ isOpen: true, targetType: type, targetId: "target-id" });
    modal.vm.$emit("close");
    await flushPromises();
    expect(modal.props()).toMatchObject({ isOpen: false, targetId: "" });
  });

  it("動画を登録すると編集中のオブジェクトにMP4のリンクを挿入したことを通知する", async () => {
    await operationsReady();
    operationComponent("MapObjectTable").vm.$emit("editObject", "marker", "a");
    await flushPromises();
    const link = "?[旅行.mp4](https://example.test/file.mp4)";
    operationComponent("ImageUploadModal").vm.$emit("uploaded", link, "file.mp4");
    await flushPromises();
    expect(insertMarkdown).toHaveBeenCalledExactlyOnceWith(link);
    expect(operationMessage()).toContain("動画のリンクを挿入しました。");
  });

  it("3D空間の登録を取り消した後は通常のファイル追加に戻れる", async () => {
    await operationsReady();
    operationComponent("MapObjectTable").vm.$emit("editObject", "marker", "a");
    await flushPromises();
    const editor = operationComponent("MapObjectEditModal");
    const upload = operationComponent("ImageUploadModal");
    editor.vm.$emit("openModelUpload");
    await flushPromises();
    expect(upload.props()).toMatchObject({
      isOpen: true,
      modelMode: true,
      isEditingMapObject: true,
    });
    upload.vm.$emit("close");
    await flushPromises();
    expect(upload.props("isOpen")).toBe(false);
    editor.vm.$emit("openImageUpload");
    await flushPromises();
    expect(upload.props()).toMatchObject({ isOpen: true, modelMode: false });
    expect(insertMarkdown).not.toHaveBeenCalled();
  });

  it.each(formats)(
    "編集中に%sを登録するとリンクを一度だけ挿入し登録画面を閉じる",
    async (format) => {
      await operationsReady();
      operationComponent("MapObjectTable").vm.$emit("editObject", "marker", "a");
      await flushPromises();
      operationComponent("MapObjectEditModal").vm.$emit("openModelUpload");
      await flushPromises();
      const upload = operationComponent("ImageUploadModal");
      expect(upload.props("isOpen")).toBe(true);
      upload.vm.$emit("uploaded", modelLink(format), savedModel(format));
      await flushPromises();
      expect(insertMarkdown).toHaveBeenCalledExactlyOnceWith(modelLink(format));
      expect(upload.props("isOpen")).toBe(false);
      expect(operationComponent("MapObjectEditModal").props("isOpen")).toBe(true);
    },
  );

  it.each(formats)("編集中だけファイル一覧から%sのリンクを挿入し、一覧を閉じる", async (format) => {
    await operationsReady();
    const list = operationComponent("ImageListModal");
    expect(list.props("isEditingMapObject")).toBe(false);
    list.vm.$emit("insert", modelLink(format));
    await flushPromises();
    expect(insertMarkdown).not.toHaveBeenCalled();
    operationComponent("MapObjectTable").vm.$emit("editObject", "shape", "a");
    await flushPromises();
    operationComponent("MapObjectEditModal").vm.$emit("openImageList");
    await flushPromises();
    expect(list.props()).toMatchObject({ isOpen: true, isEditingMapObject: true });
    list.vm.$emit("insert", modelLink(format));
    await flushPromises();
    expect(insertMarkdown).toHaveBeenCalledExactlyOnceWith(modelLink(format));
    expect(list.props("isOpen")).toBe(false);
  });

  it("地図の写真が前面にある間は3D空間の通知を受け付けない", async () => {
    await operationsReady();
    const map = frameComponent();
    map.vm.$emit("previewImage", "/static/images/photo.png");
    await flushPromises();
    map.vm.$emit("previewGlb", savedModel("glb"));
    map.vm.$emit("previewSpz", savedModel("spz"));
    await flushPromises();
    expect(operationComponent("FullScreenMapModal").props("isOpen")).toBe(true);
    expect(wrapper!.findComponent({ name: "ModelPreviewModal" }).exists()).toBe(false);
  });

  it.each(formats)("地図の%sを閉じると同じ地図に戻り、利用者の切替でも破棄する", async (format) => {
    const event = format === "spz" ? "previewSpz" : "previewGlb";
    const otherEvent = format === "spz" ? "previewGlb" : "previewSpz";
    const filename = savedModel(format);
    await operationsReady();
    const map = frameComponent();
    const url = map.props("srcUrl");
    const viewer = () => wrapper!.findComponent({ name: "ModelPreviewModal" });
    map.vm.$emit(event, `/images/${format}/${filename}`);
    map.vm.$emit(otherEvent, filename);
    await flushPromises();
    expect(viewer().exists()).toBe(false);
    map.vm.$emit(event, filename);
    map.vm.$emit(event, filename);
    map.vm.$emit(otherEvent, savedModel(format === "spz" ? "glb" : "spz"));
    await flushPromises();
    expect(viewer().props("filename")).toBe(filename);
    expect(wrapper!.findAllComponents({ name: "ModelPreviewModal" })).toHaveLength(1);
    expect(operationComponent("ImageListModal").props("isOpen")).toBe(false);
    map.vm.$emit("previewImage", "/static/images/photo.png");
    await flushPromises();
    expect(operationComponent("FullScreenMapModal").props("isOpen")).toBe(false);
    viewer().vm.$emit("close");
    await flushPromises();
    expect(viewer().exists()).toBe(false);
    expect(frameComponent().vm).toBe(map.vm);
    expect(frameComponent().props("srcUrl")).toBe(url);
    map.vm.$emit(event, filename);
    await flushPromises();
    expect(viewer().exists()).toBe(true);
    useAuthStore().setAccount("other-account");
    await flushPromises();
    expect(viewer().exists()).toBe(false);
  });

  it.each(formats)(
    "UUIDの保存名を持つ%sだけを3Dビューアで開き、閉じると一覧に戻る",
    async (format) => {
      const saved = savedModel(format);
      await operationsReady();
      operationComponent("MapObjectTable").vm.$emit("editObject", "marker", "a");
      await flushPromises();
      operationComponent("MapObjectEditModal").vm.$emit("openImageList");
      await flushPromises();
      const list = operationComponent("ImageListModal");
      const viewer = () => wrapper!.findComponent({ name: "ModelPreviewModal" });
      for (const name of [`現場.${format}`, `../${saved}`, saved.toUpperCase()]) {
        list.vm.$emit("preview", name, "model-id");
        await flushPromises();
        expect(viewer().exists()).toBe(false);
        expect(operationMessage()).toContain("保存名");
        expect(operationComponent("ImagePreviewModal").props("isOpen")).toBe(false);
      }
      list.vm.$emit("preview", saved, "model-id");
      await flushPromises();
      expect(viewer().props("filename")).toBe(saved);
      expect(operationComponent("ImagePreviewModal").props("isOpen")).toBe(false);
      viewer().vm.$emit("close");
      await flushPromises();
      expect(viewer().exists()).toBe(false);
      expect(list.props("isOpen")).toBe(true);
    },
  );

  it("画像一覧から正しいファイルとIDをプレビューへ渡す", async () => {
    await operationsReady();
    operationComponent("ImageListModal").vm.$emit("preview", "photo.png", "image-id");
    await flushPromises();
    const modal = operationComponent("ImagePreviewModal");
    expect(modal.props("isOpen")).toBe(true);
    expect(modal.props("imageId")).toBe("image-id");
    expect(wrapper!.findComponent({ name: "ModelPreviewModal" }).exists()).toBe(false);
    expect(modal.props(OPERATIONS_MOBILE ? "imageSrc" : "imageFilename")).toBe("photo.png");
    modal.vm.$emit("close");
    await flushPromises();
    expect(modal.props("isOpen")).toBe(false);
  });

  it("PDFは別ウィンドウで開き、画像プレビューを表示しない", async () => {
    await operationsReady();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    operationComponent("ImageListModal").vm.$emit("preview", "document.pdf", "pdf-id");
    await flushPromises();
    expect(open).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("/static/images/document.pdf"),
      "_blank",
      "noopener noreferrer",
    );
    expect(operationComponent("ImagePreviewModal").props("isOpen")).toBe(false);
  });

  it("地図トップの共有一覧から複数のレイヤ共有を続けて発行できる", async () => {
    await operationsReady({
      OnetimeListModal: false,
      OnetimeSettingModal: false,
      OnetimeUrlModal: false,
      BaseModal: false,
    });
    const shares: {
      id: string;
      label: string;
      url: string;
      expiration: string;
      is_snapshot: boolean;
      is_password_protected: boolean;
    }[] = [];
    const originalGet = api.get.getMockImplementation()!;
    api.get.mockImplementation(async (url: string, ...args: unknown[]) =>
      url.endsWith("/onetimeurl/list") ? { data: [...shares] } : originalGet(url, ...args),
    );
    api.post.mockImplementation(async (url, payload) => {
      expect(url).toMatch(/\/onetimeurl\/generate$/);
      if (payload.update_url) {
        const row = shares.find((item) => item.id === payload.target_id)!;
        row.label = payload.label;
        return { data: row };
      }
      const id = "share-" + (shares.length + 1);
      const row = {
        id,
        label: payload.label,
        url: "/onetime/" + id,
        expiration: "2099-01-01T00:00:00",
        is_snapshot: false,
        is_password_protected: false,
      };
      shares.push(row);
      return { data: row };
    });
    await wrapper!.get('button[title="共有マップ一覧"]').trigger("click");
    await flushPromises();
    const list = operationComponent("OnetimeListModal");
    const form = operationComponent("OnetimeSettingModal");
    const result = operationComponent("OnetimeUrlModal");
    list.vm.$emit("edit", {
      id: "captured",
      label: "全画面共有",
      url: "/onetime/captured",
      expiration: "2099-01-01T00:00:00",
      is_snapshot: true,
      is_password_protected: false,
    });
    await flushPromises();
    expect(list.props("isOpen")).toBe(true);
    expect(form.props("isOpen")).toBe(false);

    await clickIn(list.element, "新規発行");
    expect(form.props("isOpen")).toBe(true);
    await clickIn(form.element, "閉じる");
    expect(form.props("isOpen")).toBe(false);
    expect(list.props("isOpen")).toBe(true);
    expect(api.post).not.toHaveBeenCalled();

    for (const [layer, label] of [
      ["a", "第一区"],
      ["b", "第二区"],
    ]) {
      expect(list.props("isOpen")).toBe(true);
      await clickIn(list.element, "新規発行");
      expect(form.props("isOpen")).toBe(true);
      await form.get("#share-label").setValue(label);
      await form.get("#checkedLayer-" + layer).setValue(true);
      await form.get(".share-submit").trigger("click");
      await flushPromises();
      expect(api.post).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({ label, layers: [layer], update_url: false }),
      );
      expect(result.props()).toMatchObject({ isOpen: true, uuid: shares.at(-1)!.id });
      await clickIn(result.element, "閉じる");
    }
    expect(list.props("isOpen")).toBe(true);
    expect(list.findAll("tbody tr").map((row) => row.get("td strong").text())).toEqual([
      "第一区",
      "第二区",
    ]);

    const secondRow = list.findAll("tbody tr")[1]!;
    await clickIn(secondRow.element, "更新");
    expect((form.get("#share-label").element as HTMLInputElement).value).toBe("第二区");
    await form.get("#share-label").setValue("第二区・改訂");
    await form.get("#checkedLayer-b").setValue(true);
    await form.get(".share-submit").trigger("click");
    await flushPromises();
    expect(api.post).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        label: "第二区・改訂",
        layers: ["b"],
        update_url: true,
        target_id: "share-2",
      }),
    );
    expect(result.props()).toMatchObject({
      isOpen: true,
      uuid: "share-2",
      url: window.location.origin + "/onetime/share-2",
    });
    api.delete.mockImplementationOnce(async (url: string) => {
      const index = shares.findIndex((item) => url.endsWith("/" + item.id));
      if (index < 0) throw Error("Unknown share");
      shares.splice(index, 1);
      return { status: 204 };
    });
    await clickIn(result.element, "共有停止");
    expect(api.delete).toHaveBeenCalledWith(
      expect.stringMatching(/\/onetimeurl\/delete\/share-2$/),
    );
    expect(result.props()).toMatchObject({ isOpen: false, uuid: "", url: "", expiration: "" });
    expect(list.props("isOpen")).toBe(true);
    expect(list.findAll("tbody tr").map((row) => row.get("td strong").text())).toEqual(["第一区"]);
  });

  it.each([
    ["LayerRenameModal", "名前を更新しました。"],
    ["OnetimeListModal", "URLをコピーしました。"],
    ["UserPrivacySetting", "パスキーを追加しました。"],
  ])("%sのメッセージを表示し、閉じると内容を消す", async (source, message) => {
    await operationsReady();
    operationComponent(source).vm.$emit("message", message);
    await flushPromises();
    const modal = operationComponent("MessageModal");
    expect(modal.props()).toMatchObject({ isOpen: true, message });
    modal.vm.$emit("close");
    await flushPromises();
    expect(modal.props()).toMatchObject({ isOpen: false, message: "" });
  });
});

describe("モバイル地図の画像削除", () => {
  const confirm = () => wrapper!.findAllComponents({ name: "ConfirmModal" })[1]!;
  const seed = () =>
    useImageStore().imageList.set("image-id", {
      id: "image-id",
      filename: "画像.png",
      uuid_filename: "photo.png",
    });
  const request = async () => {
    operationComponent("ImageListModal").vm.$emit("delete", "image-id");
    await flushPromises();
    expect(confirm().props("isOpen")).toBe(true);
  };

  it("対象なしの確認ではAPIを送らず、確認を閉じる", async () => {
    await operationsReady();
    confirm().vm.$emit("confirm");
    await flushPromises();
    expect(api.delete).not.toHaveBeenCalled();
    expect(confirm().props("isOpen")).toBe(false);
  });

  it("取消で対象IDを消し、続けて確認しても削除しない", async () => {
    await operationsReady();
    seed();
    await request();
    confirm().vm.$emit("cancel");
    await flushPromises();
    expect(confirm().props("isOpen")).toBe(false);
    expect(operationComponent("ImagePreviewModal").props("imageId")).toBe("");
    confirm().vm.$emit("confirm");
    await flushPromises();
    expect(api.delete).not.toHaveBeenCalled();
    expect(useImageStore().imageList.has("image-id")).toBe(true);
  });

  it("サーバーの削除成功を待ってからローカル一覧から除去する", async () => {
    await operationsReady();
    seed();
    const pending = deferred<object>();
    api.delete.mockReturnValueOnce(pending.promise);
    await request();
    confirm().vm.$emit("confirm");
    await flushPromises();
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(`${imageDeleteUrl}/image-id`);
    expect(useImageStore().imageList.has("image-id")).toBe(true);
    pending.resolve({});
    await flushPromises();
    expect(useImageStore().imageList.has("image-id")).toBe(false);
    expect(operationMessage()).toBe("削除しました。");
    expect(confirm().props("isOpen")).toBe(false);
    expect(operationComponent("ImagePreviewModal").props()).toMatchObject({
      imageId: "",
      isOpen: false,
    });
  });

  it("Cookie更新中の401ではログアウトせずに画像削除の失敗を通知する", async () => {
    await operationsReady();
    seed();
    api.isAxiosError.mockReturnValue(true);
    api.delete.mockRejectedValueOnce(tokenRotationError());
    await request();
    confirm().vm.$emit("confirm");
    await flushPromises();
    expect(useAuthStore().isAuthenticated).toBe(true);
    expect(api.post).not.toHaveBeenCalled();
    expect(useImageStore().imageList.has("image-id")).toBe(true);
    expect(operationMessage()).toContain("画像を削除できませんでした");
    expect(confirm().props("isOpen")).toBe(false);
  });

  it.each([400, 401, 500, null])(
    "削除失敗時は成功を通知せず、認証失効時には旧アカウントの一覧を破棄する: %s",
    async (status) => {
      await operationsReady();
      seed();
      api.isAxiosError.mockReturnValue(status !== null);
      api.delete.mockRejectedValueOnce(
        status === null ? new Error("offline") : { response: { status, data: "削除できません。" } },
      );
      await request();
      confirm().vm.$emit("confirm");
      await flushPromises();
      expect(useImageStore().imageList.has("image-id")).toBe(status !== 401);
      expect(confirm().props("isOpen")).toBe(false);
      expect(operationMessage()).not.toBe("削除しました。");
      if (status === 400) expect(operationMessage()).toBe("削除できません。");
      if (status === 401) expect(useAuthStore().isAuthenticated).toBe(false);
    },
  );
});

describe("保存済みオブジェクトの地図反映と復旧", () => {
  afterEach(() => vi.unstubAllGlobals());
  const markerChange = (layerId = "a") => ({
    objectType: "marker",
    id: "a",
    layerId,
    name: "更新済み",
    detail: "保存済みの本文",
    latitude: 36,
    longitude: 140,
  });
  const shapeRecord = () => ({
    ...shape("a"),
    user_id: "user",
    updated_at: "2026-01-01T00:00:00Z",
    geojson: {
      type: "Feature",
      properties: { radius: 10 },
      geometry: { type: "Point", coordinates: [140, 36] },
    },
  });

  it("保存後のマーカーを差分反映してフォーカスし、一覧を再取得しない", async () => {
    await operationsReady();
    const requests = dataRequests().length;
    const payload = markerChange();
    operationComponent("MapObjectEditModal").vm.$emit("updated", payload, "a");
    await flushPromises();
    expect(updateFrame).toHaveBeenCalledExactlyOnceWith(payload);
    expect(focusFrame).toHaveBeenCalledExactlyOnceWith("marker", "a", 36, 140);
    expect(dataRequests()).toHaveLength(requests);
  });

  it("図形の保存後は原本から中心座標を求めてフォーカスする", async () => {
    await operationsReady();
    const record = shapeRecord();
    useShapeStore().upsertRecord(record);
    const payload = {
      objectType: "shape",
      id: "a",
      layerId: "a",
      shapeType: "circle",
      name: "円",
      geojson: record.geojson,
    };
    operationComponent("MapObjectEditModal").vm.$emit("updated", payload, "a");
    await flushPromises();
    expect(updateFrame).toHaveBeenCalledExactlyOnceWith(payload);
    expect(focusFrame).toHaveBeenCalledExactlyOnceWith("shape", "a", 36, 140);
  });

  it("原本のない図形では位置を推測してフォーカスしない", async () => {
    await operationsReady();
    operationComponent("MapObjectEditModal").vm.$emit(
      "updated",
      {
        objectType: "shape",
        id: "missing",
        layerId: "a",
        shapeType: "circle",
        name: "",
        geojson: {},
      },
      "a",
    );
    await flushPromises();
    expect(updateFrame).toHaveBeenCalledTimes(1);
    expect(focusFrame).not.toHaveBeenCalled();
  });

  it("別レイヤに移したマーカーへ切り替え、保存済み座標をURLへ引き継ぐ", async () => {
    await operationsReady();
    const payload = markerChange("b");
    operationComponent("MapObjectEditModal").vm.$emit("updated", payload, "a");
    await flushPromises();
    expect(operationComponent("MapToolbar").props("activeLayer")).toBe("b");
    const params = new URL(frameComponent().props("srcUrl"), window.location.origin).searchParams;
    expect(params.get("layer")).toBe("b");
    expect(params.get("marker_id")).toBe("a");
    expect(params.get("latitude")).toBe("36");
    expect(params.get("longitude")).toBe("140");
    expect(updateFrame).not.toHaveBeenCalled();
  });

  it("別レイヤに属する更新で現在の地図を差分更新・再取得しない", async () => {
    await operationsReady();
    const requests = dataRequests().length;
    const source = frameComponent().props("srcUrl");
    operationComponent("MapObjectEditModal").vm.$emit("updated", markerChange("b"), "b");
    await flushPromises();
    expect(updateFrame).not.toHaveBeenCalled();
    expect(focusFrame).not.toHaveBeenCalled();
    expect(frameComponent().props("srcUrl")).toBe(source);
    expect(dataRequests()).toHaveLength(requests);
  });

  it("差分描画が失敗したら保存済み原本を再送し、保存APIを再実行しない", async () => {
    await operationsReady();
    const saved = {
      ...marker("a"),
      user_id: "user",
      latitude: 36,
      longitude: 140,
      detail: "保存済みの本文",
      update_at: "2026-01-01T00:00:00Z",
    };
    useMapObjectStore().upsertRecord(saved);
    const requests = dataRequests().length;
    updateFrame.mockResolvedValueOnce(false);
    initializeFrame.mockClear();
    operationComponent("MapObjectEditModal").vm.$emit("updated", markerChange(), "a");
    await flushPromises();
    expect(initializeFrame).toHaveBeenCalledWith(
      expect.objectContaining({ markers: { a: saved } }),
    );
    expect(dataRequests()).toHaveLength(requests);
    expect(api.request).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("master表示では別レイヤへの移動後も選択を変えず更新する", async () => {
    await operationsReady();
    await changeLayer("master");
    updateFrame.mockClear();
    operationComponent("MapObjectEditModal").vm.$emit("updated", markerChange("b"), "a");
    await flushPromises();
    expect(operationComponent("MapToolbar").props("activeLayer")).toBe("master");
    expect(updateFrame).toHaveBeenCalledExactlyOnceWith(markerChange("b"));
  });

  it("一覧のフォーカス操作を地図へ送り、座標を正確にコピーする", async () => {
    await operationsReady();
    const copy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { userAgent: navigator.userAgent, clipboard: { writeText: copy } });
    operationComponent("MapObjectTable").vm.$emit("focusObject", "marker", "a", 35.5, 139.25);
    await flushPromises();
    expect(focusFrame).toHaveBeenCalledExactlyOnceWith("marker", "a", 35.5, 139.25);
    expect(copy).toHaveBeenCalledExactlyOnceWith("35.5,139.25");
  });

  it.each([true, false])("タイル設定の差分反映結果に応じて再描画する: %s", async (updated) => {
    await operationsReady();
    tileFrame.mockResolvedValueOnce(updated);
    reloadFrame.mockClear();
    const tiles = [{ id: "tile", url: "https://example.test/{z}/{x}/{y}.png" }];
    operationComponent("LayerCreateModal").vm.$emit("tilesChanged", tiles);
    await flushPromises();
    expect(tileFrame).toHaveBeenCalledExactlyOnceWith(tiles);
    expect(reloadFrame).toHaveBeenCalledTimes(updated ? 0 : 1);
  });
});

describe("削除後の描画復旧", () => {
  const removeFromView = async () => {
    if (OPERATIONS_MOBILE) operationComponent("MapObjectTable").vm.$emit("deleteMarker", "a");
    else {
      // サーバー上の削除は PC 版の編集画面が管理し、成功した後にのみイベントを発行する。
      useMapObjectStore().removeRecord("a");
      operationComponent("MapObjectEditModal").vm.$emit("deleted", "a");
    }
    await flushPromises();
  };
  beforeEach(() => {
    if (OPERATIONS_MOBILE) api.delete.mockResolvedValue({});
  });

  it("削除済みマーカーを地図から除去し、一覧を再取得しない", async () => {
    await operationsReady();
    const requests = dataRequests().length;
    await removeFromView();
    expect(deleteFrame).toHaveBeenCalledExactlyOnceWith("a");
    expect(useMapObjectStore().getById("a")).toBeUndefined();
    expect(operationMessage()).toBe("削除しました。");
    expect(dataRequests()).toHaveLength(requests);
  });

  it("差分削除が失敗したら原本を再送し、削除済みマーカーを復元しない", async () => {
    await operationsReady();
    deleteFrame.mockResolvedValueOnce(false);
    initializeFrame.mockClear();
    const requests = dataRequests().length;
    await removeFromView();
    expect(initializeFrame).toHaveBeenCalledWith(expect.objectContaining({ markers: {} }));
    expect(useMapObjectStore().getById("a")).toBeUndefined();
    expect(operationMessage()).toBe("削除しました。");
    expect(dataRequests()).toHaveLength(requests);
  });

  it.each(["false", "rejection"])(
    "復旧も失敗した場合は削除完了と同期失敗を区別する: %s",
    async (failure) => {
      await operationsReady();
      if (failure === "false") {
        deleteFrame.mockResolvedValueOnce(false);
        initializeFrame.mockResolvedValueOnce(false);
      } else deleteFrame.mockRejectedValueOnce(new Error("frame unavailable"));
      await removeFromView();
      expect(useMapObjectStore().getById("a")).toBeUndefined();
      expect(operationMessage()).toBe(
        "マーカーは削除されましたが、地図の同期に失敗しました。再読み込みしてください。",
      );
    },
  );
});

it("マーカー削除APIの失敗時に原本と地図を保持する", async () => {
  await operationsReady();
  api.delete.mockRejectedValueOnce(new Error("offline"));
  operationComponent("MapObjectTable").vm.$emit("deleteMarker", "a");
  await flushPromises();
  expect(useMapObjectStore().getById("a")).toBeDefined();
  expect(deleteFrame).not.toHaveBeenCalled();
  expect(operationMessage()).toBe("マーカーを削除できませんでした。");
});

describe("地図オブジェクトの差分通知の検証", () => {
  it.each([
    { operation: "upsert", objectType: "marker", object: { id: "bad", geojson: {} } },
    { operation: "upsert", objectType: "shape", object: { id: "bad", marker_name: "bad" } },
    { operation: "delete", objectType: "marker" },
  ])("不正な差分通知は原本を変えず受領を拒否する: $objectType/$operation", async (change) => {
    await operationsReady();
    const ack = vi.fn();
    const count = dataRequests().length;
    frameComponent().vm.$emit("mapObjectChanged", { ...change, mutationId: "invalid" }, ack);
    await flushPromises();
    expect(ack).toHaveBeenCalledExactlyOnceWith(false);
    expect(useMapObjectStore().getById("bad")).toBeUndefined();
    expect(useShapeStore().getById("bad")).toBeUndefined();
    expect(dataRequests()).toHaveLength(count);
  });
  it.each(["marker", "shape"] as const)(
    "古い%s差分を原本へ採用せず、現在の原本を地図へ戻す",
    async (kind) => {
      await operationsReady();
      const ack = vi.fn();
      const store = kind === "marker" ? useMapObjectStore() : useShapeStore();
      vi.spyOn(store, "upsertRecord").mockReturnValue(false);
      const record = kind === "marker" ? marker("a") : shape("a");
      const upsert = upsertFrame;
      upsert.mockClear();
      frameComponent().vm.$emit(
        "mapObjectChanged",
        { operation: "upsert", objectType: kind, object: record, mutationId: "old" },
        ack,
      );
      await flushPromises();
      expect(ack).toHaveBeenCalledWith(true);
      expect(upsert).toHaveBeenCalledWith(kind, expect.objectContaining({ id: "a" }));
      expect(api.post).not.toHaveBeenCalled();
    },
  );
  it("削除済み原本への遅い通知を再表示させず、例外時は受領を拒否する", async () => {
    await operationsReady();
    const store = useMapObjectStore(),
      ack = vi.fn();
    vi.spyOn(store, "upsertRecord")
      .mockReturnValueOnce(false)
      .mockImplementationOnce(() => {
        throw new Error("cache failure");
      });
    frameComponent().vm.$emit(
      "mapObjectChanged",
      { operation: "upsert", objectType: "marker", object: marker("gone"), mutationId: "old-gone" },
      ack,
    );
    await flushPromises();
    expect(deleteFrame).toHaveBeenCalledWith("gone", "marker");
    frameComponent().vm.$emit(
      "mapObjectChanged",
      { operation: "upsert", objectType: "marker", object: marker("a"), mutationId: "throws" },
      ack,
    );
    await flushPromises();
    expect(ack.mock.lastCall).toEqual([false]);
  });
  it("マーカー削除の通知で原本と検索結果を更新し、所属変更後は移動先を表示する", async () => {
    await operationsReady();
    const ack = vi.fn();
    frameComponent().vm.$emit(
      "mapObjectChanged",
      { operation: "delete", objectType: "marker", id: "a", mutationId: "delete-a" },
      ack,
    );
    await flushPromises();
    expect(useMapObjectStore().getById("a")).toBeUndefined();
    frameComponent().vm.$emit(
      "mapObjectChanged",
      {
        operation: "upsert",
        objectType: "marker",
        object: { ...marker("moved"), layer_id: "b" },
        previousLayerId: "a",
        mutationId: "move-b",
      },
      ack,
    );
    await flushPromises();
    expect(ack.mock.calls.every(([success]) => success)).toBe(true);
    expect(frameComponent().props("srcUrl")).toContain("layer=b");
  });
});

describe("ファイルのアップロード完了時のリンク", () => {
  const photoLink = "![写真](/photo.png)";
  const originalUrl = window.location.href;
  const writeText = vi.fn();
  const manualDialog = () => wrapper!.find("#overlay-uploaded-message");
  async function uploaded(link: string, filename: string) {
    operationComponent("ImageUploadModal").vm.$emit("uploaded", link, filename);
    await flushPromises();
  }

  beforeEach(() => {
    writeText.mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { userAgent: navigator.userAgent, clipboard: { writeText } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.getSelection()?.removeAllRanges();
    jsdom.reconfigure({ url: originalUrl });
  });

  it.each([
    ["photo.png", photoLink],
    ["video.mp4", "?[動画](/video.mp4)"],
    ["file.pdf", "[資料](/file.pdf)"],
    ...formats.map((format) => [savedModel(format), modelLink(format)]),
  ])("%sのリンク全体を自動コピーし、完了通知だけを表示する", async (filename, link) => {
    jsdom.reconfigure({ url: "https://example.test/" });
    await operationsReady({}, true);
    await uploaded(link, filename);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(link);
    expect(insertMarkdown).not.toHaveBeenCalled();
    expect(manualDialog().exists()).toBe(false);
    expect(operationComponent("MessageModal").props("isOpen")).toBe(true);
    expect(operationMessage()).toBe("アップロード完了。リンクをクリップボードにコピーしました。");
  });

  it.each(["marker", "shape"])("%sの編集中はコピーせず本文に挿入する", async (type) => {
    await operationsReady({}, true);
    operationComponent("MapObjectTable").vm.$emit("editObject", type, "a");
    await flushPromises();
    await uploaded(photoLink, "photo.png");
    expect(insertMarkdown).toHaveBeenCalledExactlyOnceWith(photoLink);
    expect(writeText).not.toHaveBeenCalled();
    expect(manualDialog().exists()).toBe(false);
  });

  it("クリップボード非対応でも手動コピー用にリンクを表示する", async () => {
    vi.stubGlobal("navigator", { userAgent: navigator.userAgent });
    await operationsReady({}, true);
    await uploaded(photoLink, "photo.png");
    expect(manualDialog().isVisible()).toBe(true);
    expect(manualDialog().find(".upload-copy-button").exists()).toBe(false);
    expect(manualDialog().get("code").text()).toBe(photoLink);
    expect(operationMessage()).not.toContain("コピーしました");
  });

  it("通常のHTTPではコピーを試さず、タップでリンク全体を選択する", async () => {
    jsdom.reconfigure({ url: "http://example.test/" });
    await operationsReady({}, true);
    await uploaded(photoLink, "photo.png");
    expect(manualDialog().isVisible()).toBe(true);
    expect(manualDialog().find(".upload-copy-button").exists()).toBe(false);
    await manualDialog().get("code").trigger("click");
    expect(writeText).not.toHaveBeenCalled();
    expect(window.getSelection()?.toString()).toBe(photoLink);
  });

  it.each(formats)(
    "%sの自動コピーと再試行を拒否されたら、リンク全体を手動コピー用に選択する",
    async (format) => {
      await operationsReady({}, true);
      const filename = savedModel(format);
      const link = `[3D空間を開く](/images/${format}/${filename})`;
      writeText.mockRejectedValue(new Error("denied"));
      await uploaded(link, filename);
      expect(writeText).toHaveBeenCalledExactlyOnceWith(link);
      expect(manualDialog().isVisible()).toBe(true);
      expect(manualDialog().find("code").exists()).toBe(false);
      await manualDialog().get(".upload-copy-button").trigger("click");
      await flushPromises();
      expect(writeText).toHaveBeenNthCalledWith(2, link);
      expect(manualDialog().get("code").text()).toBe(link);
      expect(window.getSelection()?.toString()).toBe(link);
      expect(operationMessage()).not.toContain("コピーしました");
      await manualDialog().get("header button").trigger("click");
      await uploaded(photoLink, "photo.png");
      expect(manualDialog().find("code").exists()).toBe(false);
      expect(manualDialog().get(".upload-copy-button").text()).toBe("リンクをコピー");
    },
  );

  it("アップロードの進捗を表示モーダルへ反映する", async () => {
    await operationsReady({}, true);
    const progress = {
      isOpen: true,
      phase: "uploading",
      percent: 42,
      fileName: "photo.png",
      message: "送信中",
    };
    operationComponent("ImageUploadModal").vm.$emit("uploadProgressChange", progress);
    await flushPromises();
    expect(operationComponent("UploadProgressModal").props()).toMatchObject({
      isOpen: true,
      progress,
    });
  });

  it.each([
    ["photo.png", photoLink],
    ["video.mp4", "?[動画](/video.mp4)"],
    ["file.pdf", "[資料](/file.pdf)"],
  ])("%sの自動コピーが拒否されたらMarkdownを見せずに再試行できる", async (file, link) => {
    jsdom.reconfigure({ url: "http://localhost/" });
    await operationsReady({}, true);
    writeText.mockRejectedValueOnce(new Error("denied"));
    await uploaded(link, file);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(link);
    expect(manualDialog().isVisible()).toBe(true);
    expect(manualDialog().text()).not.toContain(link);
    expect(manualDialog().find("pre").exists()).toBe(false);
    await manualDialog().get(".upload-copy-button").trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenNthCalledWith(2, link);
    expect(operationMessage()).toContain("コピーしました");
    const dialog = wrapper!.get("#content-uploaded-message");
    expect(dialog.get("header h2").text()).toBe("メッセージ");
    expect(dialog.get("header").classes()).toContain("mobile-inline-header");
    expect(dialog.find(".btn-close").exists()).toBe(false);
    await dialog.get("header .compact-modal-close").trigger("click");
    expect(manualDialog().exists()).toBe(false);
  });
});

describe("アカウント設定・位置情報・登録更新の連携", () => {
  it("設定を開き、再取得や利用者切替に伴う表示の変更を通知しない", async () => {
    const privateMode = ref<boolean>();
    const openSettings = vi.fn();
    await operationsReady({
      UserPrivacySetting: defineComponent({
        name: "UserPrivacySetting",
        setup(_, { expose }) {
          expose({ isUserPrivate: privateMode, openCloseUserSettingModal: openSettings });
          return () => null;
        },
      }),
    });
    const settings = wrapper!.get('button[title="ユーザー設定"]');
    expect(settings.get("img").attributes("src")).toContain("tool_24.png");
    await settings.trigger("click");
    expect(openSettings).toHaveBeenCalledTimes(1);
    privateMode.value = true;
    await flushPromises();
    expect(settings.get("img").attributes("src")).toContain("lock_24.png");
    expect(operationMessage()).not.toContain("ON になりました");
    privateMode.value = false;
    await flushPromises();
    expect(settings.get("img").attributes("src")).toContain("lock_open_24.png");
    expect(operationMessage()).not.toContain("OFF になりました");
  });
  it("地図の現在位置と取得失敗を共有コンポーネントへ渡す", async () => {
    const receive = vi.fn(),
      error = vi.fn();
    await operationsReady({
      LiveLocationSharing: operationStub("LiveLocationSharing", [], {
        receivePosition: receive,
        receiveError: error,
      }),
    });
    const position = { latitude: 35, longitude: 139, accuracy: 12 };
    frameComponent().vm.$emit("userLocation", position);
    frameComponent().vm.$emit("userLocationError", 2);
    await flushPromises();
    expect(receive).toHaveBeenCalledExactlyOnceWith(position);
    expect(error).toHaveBeenCalledTimes(1);
  });
  it("登録保存の図形差分を原本へ反映し、対象外IDの通知を無視する", async () => {
    await operationsReady();
    const record = {
      ...shape("a"),
      name: "登録反映",
      geojson: {
        type: "Feature",
        geometry: { type: "Point", coordinates: [139, 35] },
        properties: { radius: 10 },
      },
    };
    window.dispatchEvent(new CustomEvent("geocode-answer-updated", { detail: record }));
    await flushPromises();
    expect(useShapeStore().getById("a")?.name).toBe("登録反映");
    window.dispatchEvent(
      new CustomEvent("geocode-answer-updated", { detail: { ...record, id: "missing" } }),
    );
    await flushPromises();
    expect(useShapeStore().getById("missing")).toBeUndefined();
  });
});

describe("モバイルの画像削除とツールバー", () => {
  it.each(["ok", "bad-input", "unauthorized"])(
    "画像削除の%s結果を通知し、確認状態を解除する",
    async (outcome) => {
      await operationsReady();
      operationComponent("ImageListModal").vm.$emit("delete", "image-1");
      await flushPromises();
      const confirmation = wrapper!
        .findAllComponents({ name: "ConfirmModal" })
        .find((c) => c.props("isOpen"))!;
      expect(confirmation).toBeDefined();
      confirmation.vm.$emit("cancel");
      await flushPromises();
      expect(api.delete).not.toHaveBeenCalled();
      operationComponent("ImageListModal").vm.$emit("delete", "image-1");
      await flushPromises();
      if (outcome === "ok") api.delete.mockResolvedValueOnce({});
      else {
        api.isAxiosError.mockReturnValue(true);
        api.delete.mockRejectedValueOnce({
          response: { status: outcome === "bad-input" ? 400 : 401, data: "削除できない画像です" },
        });
      }
      confirmation.vm.$emit("confirm");
      await flushPromises();
      expect(api.delete).toHaveBeenCalledWith(expect.stringContaining("/image-1"));
      if (outcome === "ok") expect(operationMessage()).toBe("削除しました。");
      if (outcome === "bad-input") expect(operationMessage()).toBe("削除できない画像です");
      expect(confirmation.props("isOpen")).toBe(false);
    },
  );
  it.each([
    ["ファイルの追加", "ImageUploadModal"],
    ["ファイル一覧", "ImageListModal"],
    ["QRコード生成", "QRCodeGeneratorModal"],
    ["共有マップ一覧", "OnetimeListModal"],
    ["新規レイヤの追加", "LayerCreateModal"],
    ["レイヤ一覧", "LayerListModal"],
  ])("ツールバーの%sから表示・閉じるを操作する", async (title, name) => {
    await operationsReady();
    await wrapper!.get(`button[title="${title}"]`).trigger("click");
    await flushPromises();
    const modal = operationComponent(name);
    expect(modal.props("isOpen")).toBe(true);
    modal.vm.$emit("close");
    await flushPromises();
    expect(modal.props("isOpen")).toBe(false);
  });
});

describe("地図再生成中の保存と失敗時の再同期", () => {
  it.each(["upsert", "delete", "sync-failed"])(
    "旧フレームの保存完了を新フレームへ反映し、保存要求は再送しない: %s",
    async (outcome) => {
      await operationsReady();
      const pending = deferred<{ status: number; data: unknown }>(),
        reply = vi.fn();
      api.request.mockReturnValue(pending.promise);
      frameComponent().vm.$emit(
        "mapObjectWriteRequested",
        {
          url: outcome === "delete" ? "/marker/delete/a" : "/marker/update/a",
          method: outcome === "delete" ? "DELETE" : "PUT",
          requestId: "old-runtime-save",
          body: { detail: "更新" },
        },
        reply,
      );
      await flushPromises();
      const requests = dataRequests().length;
      frameComponent().vm.$emit("mapDataRequested");
      await flushPromises();
      const initializations = initializeFrame.mock.calls.length;
      deleteFrame.mockClear();
      upsertFrame.mockClear();
      if (outcome === "sync-failed") upsertFrame.mockResolvedValueOnce(false);
      const saved = { ...marker("a"), detail: "保存済み", update_at: "2026-01-01T00:00:00Z" };
      pending.resolve({
        status: 200,
        data: outcome === "delete" ? { message: "Deleted" } : { object: saved },
      });
      await flushPromises();
      expect(api.request).toHaveBeenCalledTimes(1);
      expect(reply).toHaveBeenCalledTimes(1);
      expect(reply.mock.lastCall![0].status).toBe(200);
      expect(dataRequests()).toHaveLength(requests);
      if (outcome === "delete") {
        expect(deleteFrame).toHaveBeenCalledWith("a", "marker");
        expect(useMapObjectStore().getById("a")).toBeUndefined();
      } else {
        expect(upsertFrame).toHaveBeenCalledWith("marker", saved);
        expect(useMapObjectStore().getById("a")).toEqual(saved);
      }
      expect(initializeFrame.mock.calls.length).toBe(
        initializations + (outcome === "sync-failed" ? 1 : 0),
      );
      if (outcome === "sync-failed")
        expect(initializeFrame.mock.lastCall![0].markers.a).toEqual(saved);
      expect(spinner()).toBe(false);
    },
  );
  it("保存待ち中にログアウトした場合は成功応答も差分通知も反映しない", async () => {
    await operationsReady();
    const pending = deferred<{ status: number; data: unknown }>(),
      reply = vi.fn();
    api.request.mockReturnValue(pending.promise);
    frameComponent().vm.$emit(
      "mapObjectWriteRequested",
      { url: "/marker/update/a", method: "PUT", requestId: "before-logout" },
      reply,
    );
    await flushPromises();
    useAuthStore().logout();
    await flushPromises();
    upsertFrame.mockClear();
    deleteFrame.mockClear();
    pending.resolve({
      status: 200,
      data: {
        object: { ...marker("a"), detail: "旧アカウントの保存", update_at: "2026-01-01T00:00:00Z" },
      },
    });
    await flushPromises();
    const ack = vi.fn();
    frameComponent().vm.$emit(
      "mapObjectChanged",
      { operation: "delete", objectType: "marker", id: "a", mutationId: "late" },
      ack,
    );
    expect(reply.mock.lastCall![0].status).toBe(409);
    expect(ack).toHaveBeenCalledWith(false);
    expect(useMapObjectStore().getById("a")).toBeUndefined();
    expect(upsertFrame).not.toHaveBeenCalled();
    expect(deleteFrame).not.toHaveBeenCalled();
    expect(api.request).toHaveBeenCalledTimes(1);
    expect(frameComponent().props("srcUrl")).toBe("");
  });
});

it("レイヤ切替の認証確認で通信失敗しても元の色分けを維持する", async () => {
  const { dialog } = await restoreSavedColoring();
  await clickIn(dialog, "色分け実行");
  await clickIn(document.querySelector('[aria-label="色分け完了"]')!, "閉じる");
  const get = api.get.getMockImplementation()!;
  api.get.mockImplementation((url: string, ...args: unknown[]) =>
    url.endsWith("/account/auth") ? Promise.reject(Error("offline auth check")) : get(url, ...args),
  );
  await changeLayer("b");
  expect(wrapper!.getComponent({ name: "MapToolbar" }).props("activeLayer")).toBe("a");
  expect(wrapper!.getComponent({ name: "MapToolbar" }).props("attributeSearchActive")).toBe(true);
});

it("検索の地図反映中にアカウントが変わっても旧アカウントの条件を復元しない", async () => {
  await restoreSavedColoring();
  const markers = useMapObjectStore();
  const criteria = {
    common_form_id: "form",
    definition_version: 1,
    layer_ids: ["a"],
    conditions: [],
    use_map_filter: true,
  };
  markers.setAttributeSearch(criteria, {
    common_form_id: "form",
    definition_version: 1,
    as_of: "2026-11-05T00:00:00Z",
    marker_ids: [],
    shape_ids: ["a"],
    target_count: 1,
  });
  wrapper!.getComponent({ name: "MapToolbar" }).vm.$emit("advancedSearch");
  await flushPromises();
  const ack = deferred<boolean>();
  filterFrameAndWait.mockReturnValueOnce(ack.promise).mockResolvedValue(true);
  await clickIn(document.querySelector(".advanced-map-search")!, "絞り込み実行");
  expect(filterFrameAndWait).toHaveBeenCalled();
  useAuthStore().setAccount("other-account");
  await flushPromises();
  expect(markers.attributeSearch).toBeNull();
  ack.reject(Error("frame removed"));
  await flushPromises();
  expect(useAuthStore().accountId).toBe("other-account");
  expect(markers.attributeSearch).toBeNull();
});

it("切替先の地図初期化に失敗しても元の地図と色分けを復元する", async () => {
  const { dialog } = await restoreSavedColoring();
  await clickIn(dialog, "色分け実行");
  await clickIn(document.querySelector('[aria-label="色分け完了"]')!, "閉じる");
  initializeFrame.mockImplementation(async (snapshot) => snapshot.scopeKey !== "b");
  colorFrame.mockImplementation(
    async (value) => value === null || !frameComponent().props("srcUrl").includes("layer=b"),
  );
  await changeLayer("b");
  expect(wrapper!.getComponent({ name: "MapToolbar" }).props("activeLayer")).toBe("a");
  expect(frameComponent().props("srcUrl")).toContain("layer=a");
  expect(wrapper!.getComponent({ name: "MapToolbar" }).props("attributeSearchActive")).toBe(true);
});
