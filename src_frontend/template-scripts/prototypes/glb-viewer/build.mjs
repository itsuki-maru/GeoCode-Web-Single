import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { makeSample } from "./sample.mjs";

// PC の file: と iPad 向けの HTTP 配信で同じ HTML を使用する。
const { outputFiles } = await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "esm",
  target: ["es2022", "safari16.4"],
  minify: true,
  write: false,
  loader: { ".html": "text" },
  define: { SAMPLE_GLB: JSON.stringify((await makeSample()).toString("base64")) },
});
const [template, common, styles, license] = await Promise.all(
  ["index.html", "src/controls.css", "src/style.css", "../../node_modules/three/LICENSE"].map(
    (path) => readFile(path, "utf8"),
  ),
);
const html = template
  .replace("/* styles */", () => common + styles)
  .replace("/* viewer */", () => `/*!\n${license}\n*/\n${outputFiles[0].text}`);
await mkdir("dist", { recursive: true });
await writeFile("dist/index.html", html);
console.log("ビルド完了  dist/index.html");
