// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import { fetchGlb, MAX_GLB_BYTES } from "../src/glb-viewer/source";

const filename = "0193e3d2-f100-7203-b850-aa219080a1c2.glb";
afterEach(() => vi.unstubAllGlobals());

function payload(declared = 20) {
  const data = new Uint8Array(20);
  const view = new DataView(data.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, declared, true);
  data.fill(42, 12);
  return data;
}

test("拡張子・保存名の不一致、任意の取得先、開始前の中断では通信しない", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();
  for (const name of [
    "",
    "sample.glb",
    "../" + filename,
    filename.toUpperCase(),
    filename.replace(".glb", ".spz"),
    filename + "?thumb=true",
    filename + "#preview",
    "https://example.invalid/" + filename,
  ]) {
    await expect(fetchGlb(name, signal)).rejects.toThrow("ファイル名");
  }
  await expect(fetchGlb(filename, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(fetch).not.toHaveBeenCalled();
});

test("Content-Lengthがなくヘッダーが分割された場合も1回の取得で全体を復元する", async () => {
  const data = payload();
  const { signal } = new AbortController();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of [data.slice(0, 2), data.slice(2, 11), data.slice(11, 16), data.slice(16)])
        controller.enqueue(chunk);
      controller.close();
    },
  });
  const fetch = vi.fn(async () => new Response(body));
  vi.stubGlobal("fetch", fetch);
  expect(new Uint8Array(await fetchGlb(filename, signal))).toEqual(data);
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/static/images/" + filename, {
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal,
  });
  expect(body.locked).toBe(false);
});

test.each([0, 11, 12, 19, 21])("宣言長 %i と実際の長さの不一致を拒否する", async (size) => {
  vi.stubGlobal("fetch", async () => new Response(payload(size)));
  await expect(fetchGlb(filename, new AbortController().signal)).rejects.toThrow("サイズ");
});

test.each(["http", "glb"])("%sのヘッダーが容量超過なら残りを受信せず中断する", async (source) => {
  const cancel = vi.fn();
  const body = new ReadableStream({
    start(controller) {
      if (source === "glb") controller.enqueue(payload(MAX_GLB_BYTES + 1));
    },
    cancel,
  });
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(body, {
        headers: source === "http" ? { "content-length": String(MAX_GLB_BYTES + 1) } : {},
      }),
  );
  await expect(fetchGlb(filename, new AbortController().signal)).rejects.toThrow("100 MiB");
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});
