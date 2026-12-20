import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error Leafletのブラウザー実装には型定義が同梱されていない。
import L from "leaflet";
import { openMarkerModel } from "../src/map/common/content-actions";
import { modelMarkdown } from "../src/media/model";

const source = readFileSync("src/map/editor/map-editor-final.ts", "utf8").split(
  "// 埋め込み表示の PC 版",
)[0]!;
function setup(referrer = "https://example.test/app") {
  const postMessage = vi.fn();
  const records: Record<string, unknown> = {};
  const context = createContext({
    window: {
      __GEOCODE_MAP_BOOTSTRAP__: { dataSource: "parent" },
      parent: { postMessage },
      location: {
        origin: "https://example.test",
        href: "https://example.test/map?data_source=parent",
      },
    },
    document: { referrer },
    URL,
    setTimeout,
    clearTimeout,
    setDrawStatus: vi.fn(),
    fetchWithAuth: vi.fn(),
    clearShapeGeometryEditing: vi.fn(),
    closeShapeNameEditor: vi.fn(),
    markersClusterGroup: { clearLayers: vi.fn() },
    markers: {},
    markersFromAxum: records,
    shapesFromAxum: [],
    editorShapeRecords: new Map(),
    deletedShapeIds: new Set(),
    shapeRenderManager: { replaceRecords: vi.fn() },
    renderVisibleShapes: vi.fn(),
    editorEntryProfile: { isMobile: false },
    map: {},
    L: {},
    editorColorShapeLayers: {},
    installAnswerColoring: () => ({ refreshTarget: vi.fn(), releaseTarget: vi.fn() }),
  });
  runInContext(source, context);
  return { context, postMessage, records };
}
afterEach(() => vi.useRealTimers());

describe("editor data bridge lifecycle", () => {
  it.each(["map-editor-base.ts", "map-editor-mobile-base.ts"])(
    "%s の初期マーカーと差分のマーカーはクリックごとに最新の本文を1回だけ判定する",
    (filename) => {
      const { context, records } = setup();
      const previewModel = vi.fn();
      Object.assign(context, {
        L,
        markersClusterGroup: L.featureGroup(),
        layersFromAxum: {},
        markerOptionsForLayer: () => ({}),
        syncMarkerInputRestriction: vi.fn(),
        popupContent: { render: ({ body }: { body: string }) => body },
        escapeHtml: String,
        renderMapMarkdown: String,
        setupDetailsLazyImages: vi.fn(),
        markerId: "0",
        openMarkerModel,
        previewModel,
      });
      const spz = "019370ab-5054-7e40-9ba2-3c76cd38acca.spz";
      const glb = "019370ab-5054-7e40-9ba2-3c76cd38accb.glb";
      const initial = { id: "a", latitude: 35, longitude: 139, detail: modelMarkdown(spz, "入口") };
      records.a = initial;
      const editor = readFileSync(`src/map/editor/${filename}`, "utf8");
      runInContext(
        editor.slice(
          editor.indexOf("for (const key in markersFromAxum)"),
          editor.indexOf("// クラスターをレイヤーに追加"),
        ),
        context,
      );
      context.applyMarkerUpdateFromParent({
        object: { ...initial, id: "b", detail: modelMarkdown(glb, "入口") },
      });
      for (const [id, saved, other] of [
        ["a", spz, glb],
        ["b", glb, spz],
      ]) {
        const marker = context.markers["marker-" + id];
        const event = { originalEvent: { type: "click", isTrusted: true } };
        marker.fire("popupopen");
        marker.fire("click");
        marker.fire("click", { originalEvent: new MouseEvent("click") });
        expect(previewModel).not.toHaveBeenCalled();
        marker.fire("click", event);
        expect(previewModel).toHaveBeenCalledExactlyOnceWith(saved);
        previewModel.mockClear();
        const updated = modelMarkdown(other, "差し替え");
        context.applyMarkerUpdateFromParent({ object: { ...initial, id, detail: updated } });
        expect(marker.getPopup().getContent()).toBe(updated);
        expect(previewModel).not.toHaveBeenCalled();
        marker.fire("click", event);
        expect(previewModel).toHaveBeenCalledExactlyOnceWith(other);
        previewModel.mockClear();
        context.applyMarkerUpdateFromParent({
          object: { ...initial, id, detail: "本文\n" + updated },
        });
        marker.fire("click", event);
        expect(previewModel).not.toHaveBeenCalled();
      }
    },
  );

  it("retries only the same delta when ACK is lost, without repeating server writes", () => {
    vi.useFakeTimers();
    const { context, postMessage } = setup();
    const object = { id: "saved", name: "canonical", updated_at: "server-time" };
    context.notifyParentMapObjectChange({ operation: "upsert", objectType: "shape", object });
    vi.advanceTimersByTime(9000);
    expect(postMessage).toHaveBeenCalledTimes(3);
    const messages = postMessage.mock.calls.map(([message]) => message);
    expect(new Set(messages.map((message) => message.change.mutationId)).size).toBe(1);
    expect(messages.every((message) => message.change.object === object)).toBe(true);
    expect(context.fetchWithAuth).not.toHaveBeenCalled();
    expect(context.setDrawStatus).toHaveBeenCalledWith(
      expect.stringContaining("保存しましたが"),
      true,
    );
  });

  it("does not disclose saved records to an untrusted embedding origin", () => {
    const { context, postMessage } = setup("https://untrusted.test/embed");
    context.notifyParentMapObjectChange({
      operation: "upsert",
      objectType: "marker",
      object: { id: "private" },
    });
    context.announceEditorRuntime();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("proxies only supported object writes to the authenticated parent", () => {
    const { context } = setup();
    for (const [url, method] of [
      ["/marker?layer_id=a", "POST"],
      ["/shape", "POST"],
      ["/shape/s/geometry", "PUT"],
      ["/marker/update/m", "PUT"],
      ["/marker/update-marker-latlng?marker_id=m", "PUT"],
      ["/shape/s", "DELETE"],
    ])
      expect(context.isParentMapObjectWrite(url, method)).toBe(true);
    for (const [url, method] of [
      ["https://external.test/shape", "POST"],
      ["/account/logout", "POST"],
      ["/shapes", "GET"],
      ["/shape/s/form", "PUT"],
    ])
      expect(context.isParentMapObjectWrite(url, method)).toBe(false);
  });

  it("cancels an older chunked snapshot before it can republish stale records", async () => {
    vi.useFakeTimers();
    const { context, records } = setup();
    context.applyMarkerUpdateFromParent = ({ object }: { object: { id: string } }) => {
      records[object.id] = object;
      return true;
    };
    const oldMarkers = Object.fromEntries(
      Array.from({ length: 1000 }, (_, i) => [
        "old-" + i,
        { id: "old-" + i, latitude: 35, longitude: 139 },
      ]),
    );
    const oldSnapshot = context.applyEditorMapSnapshot({ markers: oldMarkers, shapes: [] });
    expect(Object.keys(records)).toHaveLength(500);
    const newest = context.applyEditorMapSnapshot({
      markers: { latest: { id: "latest", latitude: 35, longitude: 139 } },
      shapes: [{ id: "latest-shape", geojson: {} }],
    });
    expect(await newest).toBe(true);
    await vi.runAllTimersAsync();
    expect(await oldSnapshot).toBe(false);
    expect(Object.keys(records)).toEqual(["latest"]);
    expect([...context.editorShapeRecords.keys()]).toEqual(["latest-shape"]);
    expect(context.shapeRenderManager.replaceRecords).toHaveBeenCalledTimes(1);
  });
});
