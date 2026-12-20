// @vitest-environment node
import assert from "node:assert/strict";
import { test } from "vitest";
import { gzipSync } from "node:zlib";
import { inspectSpz } from "../src/spz-viewer/header";

function makeHeader(version: number, count: number, sh: number) {
  const bytes = new Uint8Array(16);
  bytes.set([0x4e, 0x47, 0x53, 0x50]); // NGSP
  const view = new DataView(bytes.buffer);
  view.setUint32(4, version, true);
  view.setUint32(8, count, true);
  bytes[12] = sh;
  bytes[13] = 12;
  return bytes;
}

function gzipFile(bytes: Uint8Array) {
  return new Blob([new Uint8Array(gzipSync(bytes))]);
}

// 本体はダミー。検査時はディレクトリやZstdの展開を行わない。
function ngspFile(sh: number, streams: number, offset: number, version = 4) {
  const bytes = new Uint8Array(500);
  bytes.set(makeHeader(version, 40, sh));
  bytes[15] = streams;
  new DataView(bytes.buffer).setUint32(16, offset, true);
  return new Blob([bytes]);
}

test("gzip版のv1〜v4は展開したヘッダーから点数とSH次数を取得する", async () => {
  for (const version of [1, 2, 3, 4]) {
    const data = new Uint8Array(4096);
    data.set(makeHeader(version, 23, 3));
    assert.deepEqual(await inspectSpz(gzipFile(data)), { version, numSplats: 23, shDegree: 3 });
  }
});

test("NGSP v4はSHなし、SHあり、拡張領域付きのヘッダーに対応する", async () => {
  for (const shDegree of [0, 2, 4]) {
    const file = ngspFile(shDegree, shDegree === 0 ? 5 : 6, shDegree === 4 ? 80 : 32);
    assert.deepEqual(await inspectSpz(file), { version: 4, numSplats: 40, shDegree });
  }
});

test("空ファイル、別形式、破損したヘッダーを拒否する", async () => {
  await assert.rejects(inspectSpz(new Blob()), /SPZ形式/);
  await assert.rejects(inspectSpz(gzipFile(new Uint8Array(64))), /SPZ形式/);
  await assert.rejects(inspectSpz(new Blob([makeHeader(4, 1, 0)])), /途中/);
  await assert.rejects(inspectSpz(gzipFile(new Uint8Array(7))), /圧縮ヘッダー/);
  await assert.rejects(inspectSpz(new Blob([new Uint8Array([31, 139, 0])])), /圧縮ヘッダー/);
});

test("不正な版・点数・SH次数・目次位置・ストリーム数を拒否する", async () => {
  await assert.rejects(inspectSpz(ngspFile(0, 5, 32, 3)), /バージョン/);
  await assert.rejects(inspectSpz(gzipFile(makeHeader(5, 1, 0))), /バージョン/);
  await assert.rejects(inspectSpz(gzipFile(makeHeader(3, 0, 0))), /点数/);
  await assert.rejects(inspectSpz(gzipFile(makeHeader(3, 10_000_000, 0))), /点数/);
  await assert.rejects(inspectSpz(ngspFile(5, 6, 32)), /SH次数/);
  await assert.rejects(inspectSpz(ngspFile(2, 6, 24)), /データ構成/);
  await assert.rejects(inspectSpz(ngspFile(2, 6, 420)), /データ構成/);
  await assert.rejects(inspectSpz(ngspFile(2, 5, 32)), /データ構成/);
});

test("大きいgzipの本体を読み切らずに検査を終える", async () => {
  const bytes = new Uint8Array(1024 * 1024);
  bytes.set(makeHeader(3, 1000, 0));
  let lastByte = 0;
  class TrackedBlob extends Blob {
    override slice(start = 0, end = this.size) {
      lastByte = Math.max(lastByte, end);
      return super.slice(start, end);
    }
  }
  const file = new TrackedBlob([new Uint8Array(gzipSync(bytes, { level: 0 }))]);
  assert.equal((await inspectSpz(file)).numSplats, 1000);
  assert.ok(lastByte < file.size);
});
