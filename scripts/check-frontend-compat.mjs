#!/usr/bin/env node
// 通常はSQLite版内の製品番号だけを検査し、移植時は指定された両版を直接比較する。
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const scopes = ["src_frontend", "src/templates"];
const generated = new Set([
  "node_modules",
  "dist",
  "coverage",
  ".git",
  ".cache",
  ".vite",
  ".vite-temp",
  ".vitest",
  ".nyc_output",
  ".turbo",
  ".parcel-cache",
  "playwright-report",
  "test-results",
  "__pycache__",
  ".pytest_cache",
]);
const projects = [
  "frontend",
  "frontend-admin",
  "frontend-mobile",
  "template-scripts",
];
const license = "src_frontend/frontend/public/licenses.html";
const packageFiles = projects.flatMap((project) => [
  `src_frontend/${project}/package.json`,
  `src_frontend/${project}/package-lock.json`,
]);

function licenseVersion(text) {
  const matches = [...text.matchAll(/\bGeoCode-Web Version ([^\s<>]+)/g)];
  if (matches.length !== 1)
    throw Error(`ライセンスの製品版表示が一意でありません: ${license}`);
  return matches[0][1];
}

export function excluded(path) {
  const parts = path.split("/");
  const name = parts.at(-1);
  return (
    parts.some((part) => generated.has(part.toLowerCase())) ||
    (/^\.env(?:\..*)?$/.test(name) &&
      ![".env.example", ".env.sample"].includes(name)) ||
    /(?:\.(?:log|tsbuildinfo|pyc|tmp|temp)|~)$/.test(name) ||
    [".DS_Store", "Thumbs.db"].includes(name) ||
    name.startsWith(".sync-to-sqlite-")
  );
}

export function normalize(path, bytes) {
  const text = bytes.toString("utf8");
  if (packageFiles.includes(path)) {
    const json = JSON.parse(text.replace(/^\uFEFF/, ""));
    json.version = "<product-version>";
    if (path.endsWith("package-lock.json")) {
      if (!json.packages?.[""] || ![2, 3].includes(json.lockfileVersion))
        throw Error(`未対応のlockfile: ${path}`);
      json.packages[""].version = "<product-version>";
    }
    return Buffer.from(JSON.stringify(json, null, 2) + "\n");
  }
  if (path === license) {
    return Buffer.from(
      text
        .replace(
          `GeoCode-Web Version ${licenseVersion(text)}`,
          "GeoCode-Web Version <product-version>",
        )
        .replace(/\r\n/g, "\n"),
    );
  }
  // バイナリはそのまま比較し、UTF-8テキストだけ改行を正規化する。
  return !bytes.includes(0) && Buffer.from(text).equals(bytes)
    ? Buffer.from(text.replace(/\r\n/g, "\n"))
    : bytes;
}

export async function inventory(root, paths = scopes) {
  const files = new Map();
  async function walk(path) {
    if (excluded(path)) return;
    const absolute = resolve(root, path);
    const info = await lstat(absolute);
    if (info.isSymbolicLink())
      throw Error(`リンク経路は比較できません: ${path}`);
    if (info.isDirectory()) {
      for (const name of (await readdir(absolute)).sort())
        await walk(`${path}/${name}`);
    } else if (info.isFile()) files.set(path, await readFile(absolute));
    else throw Error(`通常ファイルではありません: ${path}`);
  }
  for (const path of paths) await walk(path);
  return new Map([...files].sort(([a], [b]) => a.localeCompare(b, "en")));
}

export function differences(source, target) {
  const paths = new Set([...source.keys(), ...target.keys()]);
  const diffs = [];
  for (const path of [...paths].sort()) {
    if (!source.has(path)) diffs.push({ path, kind: "余剰" });
    else if (!target.has(path)) diffs.push({ path, kind: "欠落" });
    else if (
      !normalize(path, source.get(path)).equals(
        normalize(path, target.get(path)),
      )
    )
      diffs.push({ path, kind: "内容差" });
  }
  return diffs;
}

function validateVersions(files) {
  function readText(path) {
    if (!files.has(path)) throw Error(`必須ファイルの欠落: ${path}`);
    return files
      .get(path)
      .toString("utf8")
      .replace(/^\uFEFF/, "");
  }
  for (const project of projects) {
    const path = `src_frontend/${project}`;
    const pkg = JSON.parse(readText(`${path}/package.json`));
    const lock = JSON.parse(readText(`${path}/package-lock.json`));
    if (
      !pkg.version ||
      pkg.version !== lock.version ||
      pkg.version !== lock.packages?.[""]?.version
    )
      throw Error(`製品バージョンの不整合: ${path}`);
    if (
      project === "frontend" &&
      licenseVersion(readText(license)) !== pkg.version
    )
      throw Error("ライセンスの表示版とpackage versionが一致しません。");
  }
}

async function main(args) {
  const { values } = parseArgs({
    args,
    options: {
      "source-root": { type: "string" },
      "target-root": { type: "string", default: workspace },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "使い方: node scripts/check-frontend-compat.mjs [--source-root PostgreSQL版root] [--target-root SQLite版root]\n" +
        "通常はSQLite版の製品バージョンを検査します。移植時は --source-root を指定すると両版のファイルも比較します。",
    );
    return;
  }
  const sourceRoot = values["source-root"];
  const targetRoot = values["target-root"];
  if (!targetRoot.trim() || sourceRoot?.trim() === "")
    throw Error("比較するディレクトリのパスを指定してください。");

  if (sourceRoot === undefined) {
    validateVersions(await inventory(targetRoot, [...packageFiles, license]));
    console.log("SQLite版フロントの製品バージョン: OK");
    return;
  }

  if ((await realpath(sourceRoot)) === (await realpath(targetRoot)))
    throw Error("移植元と移植先に異なるディレクトリを指定してください。");
  const source = await inventory(sourceRoot);
  const target = await inventory(targetRoot);
  const diffs = differences(source, target);
  for (const diff of diffs) console.error(`${diff.kind}: ${diff.path}`);
  if (diffs.length)
    throw Error(`共通フロントに${diffs.length}件の差分があります。`);
  validateVersions(source);
  validateVersions(target);
  console.log(
    `フロント互換性: OK (${target.size} files, PostgreSQL版と直接比較)`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`互換性検査失敗: ${error.message}`);
    process.exitCode = 1;
  });
}
