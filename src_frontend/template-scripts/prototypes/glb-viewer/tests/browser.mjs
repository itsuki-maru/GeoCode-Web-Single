import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { test } from "node:test";
import { chromium, webkit } from "playwright";
import { makeGlb, pixels, checkTexture, moveCamera } from "../../../tests/glb-viewer-fixture.mjs";
import { createViewerServer } from "../serve.mjs";

test("PC の単一 HTML と iPad 相当の LAN 配信で GLB を表示する", async (t) => {
  await mkdir("dist/checks", { recursive: true });
  const server = createViewerServer().listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/`;
  assert.equal((await fetch(url + "package.json")).status, 404);
  assert.equal((await fetch(url, { method: "POST" })).status, 405);
  const useWebkit = process.env.GLB_WEBKIT === "1";
  const browser = useWebkit
    ? await webkit.launch()
    : await chromium.launch({ channel: "chrome", args: ["--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());

  for (const touch of [false, true]) {
    const name = (useWebkit ? "webkit-" : "chrome-") + (touch ? "ipad" : "pc");
    const viewport = touch ? { width: 834, height: 1194 } : { width: 1360, height: 840 };
    const page = await browser.newPage({ viewport, isMobile: touch, hasTouch: touch });
    const screenshot = (tag) => page.screenshot({ path: `dist/checks/${name}-${tag}.png` });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      window.blocked = [];
      document.addEventListener("securitypolicyviolation", (e) =>
        window.blocked.push(e.blockedURI),
      );
    });
    await page.route(/^https?:/, (route) => {
      const req = route.request();
      if (touch && req.isNavigationRequest() && req.method() === "GET" && req.url() === url)
        return route.continue();
      errors.push(`想定外の通信: ${req.url()}`);
      return route.abort();
    });
    page.setDefaultTimeout(15000);
    await page.goto(touch ? url : new URL("../dist/index.html", import.meta.url).href);
    const ready = page.locator('#viewer[data-state="ready"]');
    await ready.waitFor();
    await screenshot("sample");
    const before = await pixels(page);
    await moveCamera(page, touch, useWebkit);
    const after = await pixels(page);
    assert.ok(after.filter((v, i) => Math.abs(v - before[i]) > 15).length > 150, "視点が変わる");
    if (touch) await page.tap("#reset");
    else await page.click("#reset");

    const file = { name: "検証用.GLB", mimeType: "model/gltf-binary", buffer: await makeGlb(page) };
    await page.setInputFiles("#file", file);
    await page.locator("#name").filter({ hasText: file.name }).waitFor();
    await ready.waitFor();
    await screenshot("mesh");
    await checkTexture(page);
    await page.click("#guide");
    await page.locator("#help[open]").waitFor();
    await page.click("#help button");
    await page.click("#wireframe");
    assert.equal(await page.getAttribute("#wireframe", "aria-pressed"), "true");
    const wire = await pixels(page);
    assert.ok(wire.filter((v, i) => i % 4 === 1 && v < 100).length < 600, "面を網目に切替");
    await page.click("#wireframe");
    await page.click("#grid");
    await page.click("#theme");
    await checkTexture(page);
    await page.click("#grid");
    await page.click("#theme");
    if (touch) {
      await page.setViewportSize({ width: viewport.height, height: viewport.width });
      await page.waitForFunction(() => {
        const canvas = document.querySelector("#view");
        return canvas.width > canvas.height;
      });
      await screenshot("landscape");
      await checkTexture(page);
    }
    await page.setInputFiles("#file", { ...file, name: "broken.glb", buffer: Buffer.from("bad") });
    await page.locator("#error").waitFor();
    await screenshot("error");
    await page.click("#dismiss");
    await checkTexture(page);
    if (!touch) {
      // 読み込み直後の中断と、完了を待たずに次のGLBをドロップする場合を検証。
      await page.evaluate(
        (bytes) => {
          const drop = (name) => {
            const transfer = new DataTransfer();
            transfer.items.add(new File([new Uint8Array(bytes)], name));
            window.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer }));
          };
          drop("cancel.glb");
          document.querySelector("#cancel").click();
          window.dropAnother = drop;
        },
        [...file.buffer],
      );
      await ready.waitFor();
      assert.equal(await page.textContent("#name"), file.name);
      await page.evaluate(() => {
        window.dropAnother("first.glb");
        window.dropAnother("last.glb");
      });
      await page.locator("#name").filter({ hasText: "last.glb" }).waitFor();
      await ready.waitFor();
      await checkTexture(page);
    }
    await page.click("#sample");
    await page.locator("#badge").waitFor();
    await ready.waitFor();
    assert.equal(await page.locator("#error").isVisible(), false);
    assert.equal(await page.locator("canvas#view").count(), 1);
    assert.deepEqual(await page.evaluate(() => window.blocked), []);
    await page.close();
    assert.deepEqual(errors, []);
  }
});
