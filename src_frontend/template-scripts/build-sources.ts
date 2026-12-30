import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { strToU8, zipSync } from "fflate";
import { version } from "./build-mov-assets";

type Source = { name: string; filename: string; url: string; sha256: string; bytes: number };
type Files = Record<string, Uint8Array>;
type Asset = { fileName: string; source: Uint8Array };
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const mtime = new Date(2000, 0, 1); // 同じ入力のZIPにビルド時刻を含めない。

export function verifySource(item: Source, bytes: Uint8Array) {
  if (bytes.length !== item.bytes || sha256(bytes) !== item.sha256) {
    throw Error("FFmpeg source size or SHA-256 mismatch: " + item.filename);
  }
  return bytes;
}

async function sourceFile(item: Source, directory: string, offline: boolean) {
  if (!/^[\w.-]+\.tar\.gz$/.test(item.filename) || !item.url.startsWith("https://")) {
    throw Error("Invalid source entry: " + item.name);
  }
  const path = resolve(directory, item.filename);
  try {
    return verifySource(item, await readFile(path));
  } catch (e) {
    // 破損・差し替えは必ず停止。明示されたディレクトリを使う場合はネットワークに出ない。
    if (offline || (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const response = await fetch(item.url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw Error(item.url + " returned HTTP " + response.status);
  const bytes = verifySource(item, new Uint8Array(await response.arrayBuffer()));
  const temp = path + "." + randomUUID();
  await writeFile(temp, bytes, { flag: "wx" });
  await rename(temp, path);
  return bytes;
}

async function ffmpegArchive(root: string, assets: Asset[], notices: string) {
  const license = (name: string) => readFileSync(resolve(root, "licenses", name));
  const manifest = license("ffmpeg-sources.json");
  const data: { version: string; sources: Source[]; coreSha256: Record<string, string> } =
    JSON.parse(manifest.toString());
  // v0.13.0 の Dockerfile にある ADD 17件と、本体・Emscripten・FreeType のサブモジュール。
  const required = [
    "ffmpeg.wasm",
    "x264",
    "x265",
    "libvpx",
    "lame",
    "ogg",
    "theora",
    "opus",
    "vorbis",
    "zlib",
    "libwebp",
    "freetype",
    "fribidi",
    "harfbuzz",
    "libass",
    "zimg",
    "dav1d",
    "FFmpeg",
    "emscripten",
    "dlg",
  ];
  if (
    data.version !== version ||
    data.sources.length !== required.length ||
    new Set(data.sources.map((s) => s.filename)).size !== required.length ||
    !required.every((name) => data.sources.some((s) => s.name === name))
  ) {
    throw Error("Check the FFmpeg source manifest against the upstream Dockerfile");
  }
  const sums = ["js", "wasm"].map((extension) => {
    const name = "mov-ffmpeg-core-" + version + "." + extension;
    const core = assets.find((asset) => asset.fileName === name);
    if (!core || sha256(core.source) !== data.coreSha256[extension]) {
      throw Error("Unexpected @ffmpeg/core binary: " + name);
    }
    return data.coreSha256[extension] + "  " + name + "\n";
  });
  const files: Files = {
    "README.md": license("FFmpeg-SOURCES.md"),
    "ffmpeg-sources.json": manifest,
    "COPYING.GPLv2.txt": license("COPYING.GPLv2.txt"),
    "template-third-party-licenses.txt": strToU8(notices),
    SHA256SUMS: strToU8(sums.join("")),
  };
  const offline = process.env.GEOCODE_FFMPEG_SOURCE_DIR;
  const directory = offline || resolve(root, "../../target/mov-sources/downloads");
  if (!offline) await mkdir(directory, { recursive: true });
  // 回線負荷を抑え、取得順が変わっても ZIP の並びを固定する。
  for (let i = 0; i < data.sources.length; i += 4) {
    const group = data.sources.slice(i, i + 4);
    const sources = await Promise.all(group.map((s) => sourceFile(s, directory, !!offline)));
    group.forEach((s, j) => {
      files["sources/" + s.filename] = sources[j]!;
    });
  }
  return zipSync(files, { level: 0, mtime });
}

// リポジトリ全体や src/ は走査しない。フロントエンドのビルド入力だけを収録する。
export function frontendArchive(root: string, notices: string) {
  const files: Files = { "template-third-party-licenses.txt": strToU8(notices) };
  function pathFor(path: string) {
    const full = resolve(root, path);
    if (lstatSync(full).isSymbolicLink()) throw Error("Source archive rejects links: " + path);
    return full;
  }
  function include(path: string) {
    files[path] = readFileSync(pathFor(path));
  }
  function includeDirectory(directory: string, allowed: RegExp, recursive = false) {
    for (const entry of readdirSync(pathFor(directory), { withFileTypes: true })) {
      if (
        entry.name.startsWith(".") ||
        ["node_modules", "dist", "__tests__", "coverage"].includes(entry.name)
      )
        continue;
      const path = directory + "/" + entry.name;
      if (entry.isSymbolicLink()) throw Error("Source archive rejects links: " + path);
      if (entry.isDirectory() && recursive) includeDirectory(path, allowed, true);
      if (entry.isFile() && allowed.test(entry.name)) include(path);
    }
  }
  pathFor("src");
  pathFor("src_frontend");
  pathFor("src_frontend/scripts");
  include("src_frontend/scripts/assemble-frontends.sh");
  includeDirectory("src/templates", /\.html$/);
  for (const project of ["frontend", "frontend-mobile", "frontend-admin", "template-scripts"]) {
    const dir = "src_frontend/" + project;
    pathFor(dir);
    for (const name of ["package.json", "package-lock.json", "tsconfig.json", "vite.config.ts"]) {
      include(dir + "/" + name);
    }
    includeDirectory(dir + "/src", /\.(vue|ts|mts|mjs|css|html|svg|png)$/, true);
    includeDirectory(dir + "/public", /^(?:manifest(?:-tab)?\.json|.+\.(js|css|ico|png|svg|html))$/, true);
    if (project === "template-scripts") {
      includeDirectory(dir, /^build-[\w-]+\.ts$/);
      includeDirectory(dir + "/licenses", /^(?:ffmpeg-sources\.json|.+\.(txt|md))$/);
      // 手元の npm トークン等を含めない。
      files[dir + "/.npmrc"] = strToU8("legacy-peer-deps=true\n");
    } else {
      for (const name of ["env.d.ts", "index.html", "tsconfig.app.json", "tsconfig.node.json"]) {
        include(dir + "/" + name);
      }
    }
  }
  pathFor("src_frontend/frontend/scripts");
  include("src_frontend/frontend/scripts/copy-vendor-assets.mjs");
  files["LICENSE"] = files["src_frontend/template-scripts/licenses/GeoCode-Frontend-MIT.txt"]!;
  files["README.md"] = files["src_frontend/template-scripts/licenses/Frontend-SOURCES.md"]!;
  return zipSync(files, { level: 6, mtime });
}

export async function buildSourceArchives(root: string, assets: Asset[], notices: string) {
  return [
    {
      fileName: "geocode-frontend-sources.zip",
      source: frontendArchive(resolve(root, "../.."), notices),
    },
    {
      fileName: "mov-ffmpeg-sources-" + version + ".zip",
      source: await ffmpegArchive(root, assets, notices),
    },
  ];
}
