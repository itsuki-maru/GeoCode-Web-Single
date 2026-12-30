import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { build } from "esbuild";

// PC とモバイルで同じファイルを遅延ロードする。Worker のファイル名はサーバーの CSP と揃える。
export const version = "0.13.0";

export async function buildMovAssets(root: string) {
  const ffmpeg = resolve(root, "node_modules/@ffmpeg");
  for (const name of ["ffmpeg", "core"]) {
    const manifest = JSON.parse(readFileSync(resolve(ffmpeg, name, "package.json"), "utf8"));
    if (manifest.version !== version) throw Error(`Expected @ffmpeg/${name} ${version}`);
  }

  // Worker を独立した ES モジュールにし、親画面や他の Worker との共有 chunk を作らない。
  const result = await build({
    absWorkingDir: root,
    entryPoints: {
      [`mov-ffmpeg-${version}`]: "src/entries/mov-ffmpeg.ts",
      [`mov-ffmpeg-worker-${version}`]: "@ffmpeg/ffmpeg/worker",
    },
    outdir: "dist",
    platform: "browser",
    format: "esm",
    target: "es2022",
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
  });
  const assets = result.outputFiles.map(({ path, contents }) => ({
    fileName: basename(path),
    source: contents,
  }));
  // シングルスレッド版の ESM だけを同梱する。JSPI 版やマルチスレッド版は不要。
  for (const extension of ["js", "wasm"]) {
    assets.push({
      fileName: `mov-ffmpeg-core-${version}.${extension}`,
      source: readFileSync(resolve(ffmpeg, `core/dist/esm/ffmpeg-core.${extension}`)),
    });
  }
  const moduleIds = Object.keys(result.metafile.inputs).map((id) => resolve(root, id));
  // npm の core/LICENSE はラッパーの MIT 表記。FFmpeg 本体の GPL 全文も別途付ける。
  const notice = [
    `@ffmpeg/core ${version}`,
    "FFmpeg with libx264 (single-threaded WebAssembly build): GPL-2.0-or-later",
    "FFmpeg copyright (c) the FFmpeg developers. This distribution comes without warranty.",
    `Corresponding source, including library sources, patches and build scripts: /assets/mov-ffmpeg-sources-${version}.zip`,
    "GeoCode-Web frontend and MOV integration: /assets/geocode-frontend-sources.zip",
    `Source and build scripts: https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v${version}`,
    `FFmpeg and library source revisions: https://github.com/ffmpegwasm/ffmpeg.wasm/blob/v${version}/Dockerfile`,
    "FFmpeg: https://github.com/FFmpeg/FFmpeg/tree/946fcce07b6dcd0331c8cc609192aeff5e1924f8",
    "x264: https://code.videolan.org/videolan/x264/-/tree/b35605ace3ddf7c1a5d67a2eb553f034aef41d55",
    readFileSync(resolve(root, "licenses/COPYING.GPLv2.txt"), "utf8"),
    "ffmpeg.wasm JavaScript wrapper",
    readFileSync(resolve(ffmpeg, "core/LICENSE"), "utf8"),
    readFileSync(resolve(root, "licenses/FFmpeg-NOTICES.txt"), "utf8"),
  ].join("\n");
  return { assets, moduleIds, notice };
}
