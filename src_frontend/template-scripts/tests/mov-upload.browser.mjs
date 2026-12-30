// npm run build の後、Chrome、ffmpeg、ffprobe のある環境で node tests/mov-upload.browser.mjs
// ネイティブ版は試験用の合成動画作成と送信内容の検証だけに使用する。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "vite";

const security = await readFile("../../src/middleware/security.rs", "utf8");
const assets = await readFile("../../src/handler/assets.rs", "utf8");
const csp =
  /const PRODUCTION_CONTENT_SECURITY_POLICY: &str = "([^"]+)"/.exec(security)[1] +
  "; worker-src 'self'";
const workerCsp = /const MOV_WORKER_CONTENT_SECURITY_POLICY: &str = "([^"]+)"/.exec(security)[1];
const worker = /const MOV_WORKER: &str = "([^"]+)"/.exec(assets)[1];

function sample(video, audio, format = "mov") {
  const hevc = video === "libx265";
  return execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=320x180:r=24:d=1",
    ...(audio ? ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=1", "-c:a", audio] : []),
    "-c:v",
    video,
    ...(hevc
      ? [
          "-pix_fmt",
          "yuv420p10le",
          "-tag:v",
          "hvc1",
          "-x265-params",
          "pools=2:log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc",
        ]
      : []),
    "-movflags",
    "frag_keyframe+empty_moov",
    "-f",
    format,
    "pipe:1",
  ]);
}

// アカウント認証を省いたテスト用ページで、本物のVueコンポーネントとポスター生成を使う。
async function dialog(mobile) {
  const root = resolve(mobile ? "../frontend-mobile" : "../frontend");
  const app = resolve(root, "src/mov-test-app.js");
  const bundle = await build({
    root,
    envFile: false,
    define: { "import.meta.env.VITE_IP_ADDRESS": '""' },
    resolve: {
      alias: [{ find: "@/axiosClient", replacement: resolve(root, "node_modules/axios/index.js") }],
    },
    logLevel: "warn",
    plugins: [
      {
        name: "mov-test",
        resolveId(id) {
          if (id === app) return app;
        },
        load(id) {
          if (id !== app) return;
          return `
          import { createApp, h } from "vue";
          import { createPinia } from "pinia";
          import Modal from "./components/image/ImageUploadModal.vue";
          createApp(() => h(Modal, {
            isOpen: true, isEditingMapObject: true, isHttpsProtocol: false,
            onUploaded(markdown) { document.title = markdown; },
          })).use(createPinia()).mount("#app");
        `;
        },
      },
    ],
    build: { write: false, rollupOptions: { input: app } },
  });
  const code = bundle.output.find((item) => item.isEntry).code;
  const css = bundle.output.find((item) => item.fileName.endsWith(".css")).source;
  return `<!DOCTYPE html><meta charset="UTF-8"><meta name="viewport" content="width=device-width">
    <style>${css}</style><div id="app"></div><script type="module">${code}</script>`;
}

const mp4 = sample("libx264", "aac", "mp4");
const cases = [
  ["avc.MOV", sample("libx264", "aac")],
  ["pcm.mov", sample("libx264", "pcm_s16le")],
  ["hdr.mov", sample("libx265")],
];
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const mobile of [false, true]) {
    const html = await dialog(mobile);
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1200, height: 800 },
      isMobile: mobile,
      hasTouch: mobile,
    });
    const requests = [];
    const uploads = [];
    const errors = [];
    await context.route("**/*", async (route) => {
      const request = route.request();
      const { origin, pathname } = new URL(request.url());
      assert.equal(origin, "http://localhost");
      if (pathname === "/") {
        return route.fulfill({
          body: html,
          contentType: "text/html",
          headers: { "Content-Security-Policy": csp },
        });
      }
      if (pathname === "/images/upload") {
        uploads.push(
          await new Response(request.postDataBuffer(), { headers: request.headers() }).formData(),
        );
        return route.fulfill({ json: { uuid_filename: "saved.mp4" } });
      }
      if (pathname.startsWith("/images/eneble-images")) return route.fulfill({ json: [] });
      if (pathname === "/favicon.ico") return route.fulfill({ status: 204 });
      assert.match(pathname, /^\/assets\/mov-ffmpeg-[\w.-]+$/);
      const name = pathname.split("/").at(-1);
      requests.push(name);
      return route.fulfill({
        path: resolve("dist", name),
        contentType: name.endsWith(".wasm") ? "application/wasm" : "application/javascript",
        headers: { "Content-Security-Policy": name === worker ? workerCsp : csp },
      });
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.goto("http://localhost/");
    const picker = page.locator("input[type=file]");
    const submit = page.locator(".btn-file-upload");
    await picker.setInputFiles({ name: "native.mp4", mimeType: "video/mp4", buffer: mp4 });
    await page.locator(".selection-summary .file-name").waitFor();
    assert.deepEqual(requests, []);
    await picker.setInputFiles({
      name: "cancel.mov",
      mimeType: "video/quicktime",
      buffer: cases[2][1],
    });
    await page.getByRole("button", { name: "変換を中止" }).click();
    assert.ok(await submit.isDisabled());
    await picker.setInputFiles({
      name: "broken.mov",
      mimeType: "video/quicktime",
      buffer: Buffer.from("bad"),
    });
    await page.locator(".upload-error").waitFor();
    assert.ok(await submit.isDisabled());
    assert.equal(uploads.length, 0);
    for (const [name, buffer] of cases) {
      const expected = name.replace(/\.mov$/i, ".mp4");
      await picker.setInputFiles({ name, buffer, mimeType: mobile ? "" : "video/quicktime" });
      await page.locator(".selection-summary .meta-chip, .upload-error").first().waitFor();
      assert.ok(
        await submit.isEnabled(),
        [name, await page.locator(".selection-summary").innerText(), ...errors].join("\n"),
      );
      await submit.click();
      await page.waitForFunction(
        (filename) => document.title === "?[" + filename + "](/static/images/saved.mp4)",
        expected,
      );
      const form = uploads.shift();
      assert.equal(form.get("asset_kind"), "video");
      assert.ok(form.get("poster_file").size > 0);
      const file = form.get("upload_file");
      assert.equal(file.type, "video/mp4");
      assert.equal(file.name, expected);
      const input = Buffer.from(await file.arrayBuffer());
      assert.equal(input.toString("ascii", 4, 8), "ftyp");
      const { streams } = JSON.parse(
        execFileSync(
          "ffprobe",
          [
            "-v",
            "error",
            "-show_entries",
            "stream=codec_name,pix_fmt,color_transfer",
            "-of",
            "json",
            "pipe:0",
          ],
          { input },
        ),
      );
      assert.deepEqual(
        streams.map((s) => s.codec_name),
        name === "hdr.mov" ? ["h264"] : ["h264", "aac"],
      );
      assert.equal(streams[0].pix_fmt, "yuv420p");
      if (name === "hdr.mov") assert.equal(streams[0].color_transfer, "bt709");
      console.log(mobile ? "mobile" : "PC", name, expected, input.length);
    }
    assert.ok(requests.includes(worker));
    assert.equal(uploads.length, 0);
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await browser.close();
}
