// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import { fetchGlb } from "../src/glb-viewer/source";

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
    await expect(fetchGlb(name, 20, signal)).rejects.toThrow("ファイル名");
  }
  await expect(fetchGlb(filename, 20, AbortSignal.abort())).rejects.toMatchObject({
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
  expect(new Uint8Array(await fetchGlb(filename, data.length, signal))).toEqual(data);
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/static/images/" + filename, {
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal,
  });
  expect(body.locked).toBe(false);
});

test("HTTP圧縮時は圧縮後のContent-Lengthと展開済みの本文の長さを区別する", async () => {
  const data = payload();
  const headers = { "content-encoding": "gzip", "content-length": "32" };
  vi.stubGlobal("fetch", async () => new Response(data, { headers }));
  const file = await fetchGlb(filename, data.length, new AbortController().signal);
  expect(new Uint8Array(file)).toEqual(data);
});

test("保存済みの100 MiBを超えるGLBは現在のアップロード上限に依存せず取得する", async () => {
  const block = new Uint8Array(1024 ** 2);
  const size = 100 * block.length + 20;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(payload(size));
      for (let i = 0; i < 100; i++) controller.enqueue(block);
      controller.close();
    },
  });
  vi.stubGlobal(
    "fetch",
    async () => new Response(body, { headers: { "content-length": String(size) } }),
  );
  const data = await fetchGlb(filename, size, new AbortController().signal);
  expect(data.byteLength).toBe(size);
});

test("保存サイズが欠落またはGLBで表現できない場合は通信しない", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const size of [NaN, 0, 11, 12.5, 2 ** 32]) {
    await expect(fetchGlb(filename, size, new AbortController().signal)).rejects.toThrow("サイズ");
  }
  expect(fetch).not.toHaveBeenCalled();
});

test.each([0, 11, 12, 19, 21])("宣言長 %i と保存サイズの不一致を拒否する", async (size) => {
  vi.stubGlobal("fetch", async () => new Response(payload(size)));
  await expect(fetchGlb(filename, 20, new AbortController().signal)).rejects.toThrow("サイズ");
});

test.each([19, 21])("受信バイト数 %i と保存サイズの不一致を拒否する", async (size) => {
  vi.stubGlobal("fetch", async () => new Response(payload(size)));
  await expect(fetchGlb(filename, size, new AbortController().signal)).rejects.toThrow("サイズ");
});

test.each(["http", "glb"])("%sのヘッダーが保存サイズと異なれば受信を中断する", async (source) => {
  const cancel = vi.fn();
  const body = new ReadableStream({
    start(controller) {
      if (source === "glb") controller.enqueue(payload(0xffffffff));
    },
    cancel,
  });
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(body, {
        headers: source === "http" ? { "content-length": "21" } : {},
      }),
  );
  await expect(fetchGlb(filename, 20, new AbortController().signal)).rejects.toThrow("サイズ");
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});
