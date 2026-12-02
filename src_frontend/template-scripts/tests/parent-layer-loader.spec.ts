import { afterEach, expect, it, vi } from "vitest";
import { createParentLayerLoader } from "../src/map/common/parent-layer-loader";

const referrer = (url: string) => vi.spyOn(document, "referrer", "get").mockReturnValue(url);
function embed() {
  history.replaceState(null, "", "?parent_layers=1");
  const parent = { postMessage: vi.fn() };
  vi.stubGlobal("parent", parent);
  referrer(location.origin + "/index");
  return parent;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, "", location.pathname);
});

it("直接URLおよび許可されていない親では単独取得を選ぶ", () => {
  history.replaceState(null, "", "?parent_layers=1");
  expect(createParentLayerLoader("owner", [])).toBeUndefined();
  const parent = embed();
  referrer("https://untrusted.test/index");
  expect(createParentLayerLoader("owner", [])).toBeUndefined();
  expect(parent.postMessage).not.toHaveBeenCalled();
});

it("応答は要求専用ポートで受け取り、要求したレイヤだけを許可する", async () => {
  const parent = embed();
  const loader = createParentLayerLoader("owner", [])!;
  const pending = loader("a", new AbortController().signal);
  const [request, origin, ports] = parent.postMessage.mock.calls[0]!;
  expect(request).toEqual({ type: "readOnlyLoadLayer", accountId: "owner", layerId: "a" });
  expect(origin).toBe(location.origin);
  ports[0].postMessage({ markers: { m: { id: "m", layer_id: "other" } }, shapes: [] });
  await expect(pending).rejects.toThrow();
  ports[0].close();
});

it("同じ接続先・オリジンでのみ親の取得日時と設定を使って再表示を判定する", async () => {
  const parent = embed();
  history.replaceState(null, "", "/prefix/map-another?parent_layers=1");
  expect(createParentLayerLoader("owner", [])?.sharesCacheSettings).toBe(false);
  history.replaceState(null, "", "/map-another?parent_layers=1");
  const loader = createParentLayerLoader("owner", [])!;
  expect(loader.sharesCacheSettings).toBe(true);
  const pending = loader("a", new AbortController().signal);
  const port = parent.postMessage.mock.calls[0]![2][0] as MessagePort;
  const result = { markers: {}, shapes: [], fetchedAt: 123 };
  port.postMessage(result);
  await expect(pending).resolves.toEqual(result);
  port.close();
});

it("時間切れや画面破棄時には親側の取得も中止する", async () => {
  const parent = embed();
  const loader = createParentLayerLoader("owner", [])!;
  const controller = new AbortController();
  const pending = loader("a", controller.signal);
  const port = parent.postMessage.mock.calls[0]![2][0] as MessagePort;
  const received = new Promise((resolve) => {
    port.onmessage = ({ data }) => resolve(data);
  });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(received).resolves.toBe("cancel");
  port.close();
});
