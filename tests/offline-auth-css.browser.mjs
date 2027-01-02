// node tests/offline-auth-css.browser.mjs http://127.0.0.1:3000 [--no-signup] [--channel=msedge]
// --online は外部通信を許可。閉域 LAN で別ホストの検証サーバーを使う場合は --lan を指定。
// --login は使い捨てアカウント限定。GEOCODE_TEST_USERNAME / GEOCODE_TEST_PASSWORD を指定する。
// ログアウト API でそのユーザーの全セッションが失効するため、PC・モバイルは順に試す。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  options: {
    "no-signup": { type: "boolean" },
    online: { type: "boolean" },
    lan: { type: "boolean" },
    login: { type: "boolean" },
    channel: { type: "string", default: process.platform === "win32" ? "chrome" : undefined },
  },
  allowPositionals: true,
});
assert.equal(positionals.length, 1, "検証サーバーの URL を1つ指定してください");
const url = new URL(positionals[0]);
assert.ok(["http:", "https:"].includes(url.protocol) && !url.username && !url.password);
assert.ok(["/", "/index"].includes(url.pathname) && !url.search && !url.hash);
assert.ok(values.lan || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
const { GEOCODE_TEST_USERNAME: username, GEOCODE_TEST_PASSWORD: password } = process.env;
if (values.login) assert.ok(username && password, "検証用アカウントが必要です");

const require = createRequire(new URL("../src_frontend/template-scripts/package.json", import.meta.url));
const { chromium, devices } = require("playwright");
const browser = await chromium.launch({
  channel: values.channel,
  args: ["--disable-background-networking", "--no-proxy-server"],
});

async function checkForm(page, result, name, label) {
  result.step = name;
  const form = page.locator("." + name + " form");
  await form.waitFor();
  for (const selector of ["#username", "#password"]) {
    const input = form.locator(selector);
    assert.ok(await input.isVisible() && await input.isEditable());
  }
  const button = form.locator('button[type="submit"]');
  assert.ok(await button.isVisible() && await button.isEnabled());
  assert.equal((await button.innerText()).trim(), label);
  result[name] = await form.evaluate((el) => ({
    font: getComputedStyle(el.querySelector("#username")).fontFamily,
    fits: [...el.querySelectorAll("input, button, a")].every((control) => {
      const rect = control.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth;
    }),
  }));
  assert.ok(result[name].fits);
}

async function checkSession(page, result) {
  result.step = "login-submit";
  assert.equal(new URL(page.url()).origin, url.origin);
  const form = page.locator(".login form");
  await form.locator("#username").fill(username);
  await form.locator("#password").fill(password);
  const [token] = await Promise.all([
    page.waitForResponse(url.origin + "/account/token"),
    form.locator('button[type="submit"]').click(),
  ]);
  result.token = token.status();
  assert.equal(result.token, 200);
  await page.waitForURL(/\/mapview$/);
  for (const [step, method, path, expected] of [
    ["auth", "GET", "auth", 200],
    ["refresh", "POST", "refresh", 200],
    ["afterRefresh", "GET", "auth", 200],
    ["logout", "POST", "token/disable", 200],
    ["afterLogout", "GET", "auth", 401],
  ]) {
    result.step = step;
    result[step] = await page.evaluate(async ([method, path]) =>
      (await fetch("/account/" + path, { method, redirect: "error" })).status, [method, path]);
    assert.equal(result[step], expected);
  }
}

async function run(mobile) {
  const context = await browser.newContext({
    ...(mobile ? devices["Pixel 5"] : {}),
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const result = {
    browser: browser.version(), mobile, online: !!values.online, step: "index",
    css: [], external: 0, externalStyles: [], preloadErrors: null, login: null, signup: null,
  };
  try {
    await context.route("**/*", (route) => {
      const request = route.request();
      const target = new URL(request.url());
      if (target.origin === url.origin) return route.continue();
      result.external++;
      if (["font", "stylesheet"].includes(request.resourceType()) ||
          ["fonts.googleapis.com", "fonts.gstatic.com"].includes(target.hostname)) {
        result.externalStyles.push(target.hostname);
      }
      return values.online ? route.continue() : route.abort("namenotresolved");
    });
    page.on("response", (response) => {
      const { origin, pathname } = new URL(response.url());
      if (origin === url.origin && /^\/assets\/(Login|Signup)View(Mobile)?-[^/]+\.css$/.test(pathname)) {
        result.css.push({ pathname, status: response.status(), mime: response.headers()["content-type"] });
      }
    });
    await page.addInitScript(() => {
      window.authCssPreloadErrors = 0;
      window.addEventListener("vite:preloadError", () => window.authCssPreloadErrors++);
    });
    await page.goto(url.origin + "/index", { waitUntil: "domcontentloaded" });
    await checkForm(page, result, "login", "ログイン");
    const link = page.locator('.login a[href*="/account/signup"]');
    result.step = "signup-link";
    result.signupLink = await link.isVisible();
    assert.equal(result.signupLink, !values["no-signup"]);
    if (values["no-signup"]) assert.equal(await link.count(), 0);
    if (result.signupLink) {
      await link.click();
      await checkForm(page, result, "signup", "サインアップ");
      await page.locator('.signup a[href*="/account/login"]').click();
      await page.locator(".login #username").waitFor();
    }
    result.step = "css";
    for (const view of result.signupLink ? ["Login", "Signup"] : ["Login"]) {
      const prefix = "/assets/" + view + "View" + (mobile ? "Mobile" : "") + "-";
      assert.ok(result.css.some(({ pathname }) => pathname.startsWith(prefix)));
    }
    for (const { status, mime } of result.css) {
      assert.equal(status, 200);
      assert.match(mime, /^text\/css(?:;|$)/i);
    }
    if (values.login) await checkSession(page, result);
    result.step = "external-styles";
    assert.equal(result.externalStyles.length, 0);
    result.step = "preload";
    assert.equal(await page.evaluate(() => window.authCssPreloadErrors), 0);
    result.step = "passed";
  } catch (error) {
    // 入力値や Cookie を含み得る Playwright の操作ログは出力しない。
    result.error = error.name;
    process.exitCode = 1;
  } finally {
    result.preloadErrors = await page.evaluate(() => window.authCssPreloadErrors).catch(() => null);
    console.log(JSON.stringify(result));
    await context.close();
  }
}

try {
  await run(false);
  await run(true);
} finally {
  await browser.close();
}
