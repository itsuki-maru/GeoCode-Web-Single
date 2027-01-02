#!/usr/bin/env node
// 変更前の通常ビルドで生成した tauri-codegen-assets を比較用に使う。
// node scripts/verify-tauri-assets.mjs <exe|ELF> <dist> <tauri-codegen-assets> [--expect-copies 2]
import { createHash } from "node:crypto";
import { createReadStream, openAsBlob } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { createBrotliDecompress } from "node:zlib";

const names = [
  "mov-ffmpeg-sources-0.13.0.zip",
  "mov-ffmpeg-core-0.13.0.wasm",
  "geocode-frontend-sources.zip",
];
const chunkSize = 1024 * 1024;
const prefixSize = 64;

async function sha256(path, compressed = false) {
  const hash = createHash("sha256");
  const filters = compressed ? [createBrotliDecompress()] : [];
  await pipeline(createReadStream(path), ...filters, hash);
  return hash.digest("hex");
}

async function bytes(file, offset, length) {
  return Buffer.from(await file.slice(offset, offset + length).arrayBuffer());
}

async function reference(path) {
  const file = await openAsBlob(path);
  if (!file.size) throw Error(`比較用ファイルが空です: ${path}`);
  return { file, prefix: await bytes(file, 0, prefixSize), count: 0 };
}

async function matches(binary, position, file) {
  if (position + file.size > binary.size) return false;
  for (let i = 0; i < file.size; i += chunkSize) {
    const length = Math.min(chunkSize, file.size - i);
    const expected = await bytes(file, i, length);
    if (!expected.equals(await bytes(binary, position + i, length))) return false;
  }
  return true;
}

// 本体を一括で読み込まず、境界をまたぐ先頭部分も検索し、候補位置で全バイトを照合する。
async function scan(binary, references) {
  for (let base = 0; base < binary.size; base += chunkSize) {
    const chunk = await bytes(binary, base, chunkSize + prefixSize - 1);
    for (const ref of references) {
      let at = chunk.indexOf(ref.prefix);
      while (at >= 0 && at < chunkSize) {
        if (await matches(binary, base + at, ref.file)) ref.count++;
        at = chunk.indexOf(ref.prefix, at + 1);
      }
    }
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { "expect-copies": { type: "string", default: "0" } },
  });
  const [binary, dist, baseline] = positionals;
  if (positionals.length !== 3 || !/^[012]$/.test(values["expect-copies"])) {
    throw Error("使用方法: node scripts/verify-tauri-assets.mjs <exe|ELF> <dist> <tauri-codegen-assets> [--expect-copies 0|1|2]");
  }
  const copies = Number(values["expect-copies"]);
  // Tauri が付けた名前や圧縮率に依存せず、展開した内容で原本との対応を決める。
  const compressed = new Map();
  for (const name of await readdir(baseline)) {
    if (!/\.(zip|wasm)$/.test(name)) continue;
    const path = join(baseline, name);
    const hash = await sha256(path, true);
    if (compressed.has(hash)) throw Error(`比較用の圧縮物が重複しています: ${name}`);
    compressed.set(hash, path);
  }
  const assets = [];
  for (const name of names) {
    const path = join(dist, "assets", name);
    const match = compressed.get(await sha256(path));
    if (!match) throw Error(`原本に一致する比較用の圧縮物がありません: ${name}`);
    assets.push({ name, original: await reference(path), tauri: await reference(match) });
  }
  await scan(await openAsBlob(binary), assets.flatMap(({ original, tauri }) => [original, tauri]));
  for (const { name, original, tauri } of assets) {
    console.log(`${name} 原本 ${original.count}/1、Tauri 圧縮版 ${tauri.count}/${copies}`);
    if (original.count !== 1 || tauri.count !== copies) process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
