import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { makeSpz } from "./tests/fixture.mjs";

// PCでは file: からでも動作し、LAN配信時も同じ1ファイルで完結する。
const bundle = await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "esm",
  target: ["es2022", "safari16.4"],
  minify: true,
  write: false,
  loader: { ".html": "text" },
  define: { SAMPLE_SPZ: JSON.stringify(makeSpz().toString("base64")) },
});
const read = (path) => readFile(path, "utf8");
const licenses = await Promise.all(
  ["three", "@sparkjsdev/spark"].map((name) => read(`../../node_modules/${name}/LICENSE`)),
);
const html = (await read("index.html"))
  .replace("/* styles */", (await read("src/controls.css")) + (await read("src/style.css")))
  .replace("/* viewer */", () => `/*!\n${licenses.join("\n")}\n*/\n${bundle.outputFiles[0].text}`);
await mkdir("dist", { recursive: true });
await writeFile("dist/index.html", html);
console.log("ビルド完了  dist/index.html");
