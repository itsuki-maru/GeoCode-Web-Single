// @vitest-environment node
import { gzipSync } from "node:zlib";
import { afterEach, expect, test, vi } from "vitest";
import { fetchSpz } from "../src/spz-viewer/source";
import { SPZ_PREFIX_BYTES } from "../src/spz-viewer/header";

const filename = "0193e3d2-f100-7203-b850-aa219080a1c2.spz";
afterEach(() => vi.unstubAllGlobals());

test("取得先を保存名に限定し、URL・階層・別形式・クエリを拒否する", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const name of [
    "",
    "model.spz",
    "../" + filename,
    "https://example.com/" + filename,
    filename.toUpperCase(),
    filename + "?thumb=true",
    filename.replace(".spz", ".png"),
  ]) {
    await expect(fetchSpz(name, new AbortController().signal)).rejects.toThrow("ファイル名");
  }
  expect(fetch).not.toHaveBeenCalled();
});

test("応答を分割受信し、読み取り済みの先頭と残りのデータを順に渡す", async () => {
  const { signal } = new AbortController();
  const bytes = new Uint8Array(SPZ_PREFIX_BYTES * 3);
  bytes.set([0x4e, 0x47, 0x53, 0x50, 4, 0, 0, 0, 21, 0, 0, 0, 0, 12, 0, 5, 32]);
  bytes.fill(23, SPZ_PREFIX_BYTES);
  bytes.fill(89, SPZ_PREFIX_BYTES * 2);
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      writer = controller;
      controller.enqueue(bytes.slice(0, 3));
      controller.enqueue(bytes.slice(3, SPZ_PREFIX_BYTES + 17));
    },
  });
  const fetch = vi.fn(
    async () => new Response(body, { headers: { "Content-Length": String(bytes.length) } }),
  );
  vi.stubGlobal("fetch", fetch);
  // 末尾を送る前に点数を確認できること。先頭検査用の分岐の終了待ちで停止させない。
  const source = await fetchSpz(filename, signal);
  expect(source).toMatchObject({ version: 4, numSplats: 21, size: bytes.length });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(`/static/images/${filename}`, {
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal,
  });
  writer.enqueue(bytes.slice(SPZ_PREFIX_BYTES + 17));
  writer.close();
  expect(new Uint8Array(await new Response(source.stream).arrayBuffer())).toEqual(bytes);
});

test("Content-Length がない小さな gzip 応答でも読み取れる", async () => {
  const bytes = new Uint8Array(
    gzipSync(new Uint8Array([78, 71, 83, 80, 2, 0, 0, 0, 7, 0, 0, 0, 0, 12, 0, 0])),
  );
  vi.stubGlobal("fetch", async () => new Response(bytes));
  const source = await fetchSpz(filename, new AbortController().signal);
  expect(source).toMatchObject({ version: 2, numSplats: 7, size: 0 });
  expect(new Uint8Array(await new Response(source.stream).arrayBuffer())).toEqual(bytes);
});

test("形式が不正な応答は未読部分をキャンセルする", async () => {
  const cancel = vi.fn();
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(SPZ_PREFIX_BYTES));
          },
          cancel,
        }),
      ),
  );
  await expect(fetchSpz(filename, new AbortController().signal)).rejects.toThrow("SPZ形式");
  expect(cancel).toHaveBeenCalledTimes(1);
});

test("中止後は通信せず、閲覧不可の応答内容は利用者に表示しない", async () => {
  const fetch = vi.fn(async () => new Response("private", { status: 404 }));
  vi.stubGlobal("fetch", fetch);
  await expect(fetchSpz(filename, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(fetch).not.toHaveBeenCalled();
  await expect(fetchSpz(filename, new AbortController().signal)).rejects.toThrow("閲覧権限");
});
