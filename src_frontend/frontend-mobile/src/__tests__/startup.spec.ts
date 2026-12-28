import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({
  init: vi.fn(),
  mount: vi.fn(),
  provide: vi.fn(),
  appInitData: {} as { capabilities?: { offline: boolean } },
  use: vi.fn(),
  pinia: {},
  router: {},
}));
vi.mock("vue", () => ({
  createApp: () => ({ use: api.use, mount: api.mount, provide: api.provide }),
}));
vi.mock("../stores/auth", () => ({ useAuthStore: vi.fn() }));
vi.mock("pinia", () => ({ createPinia: () => api.pinia }));
vi.mock("../AppMobile.vue", () => ({ default: {} }));
vi.mock("../router", () => ({ default: api.router }));
vi.mock("../stores/appInits", () => ({ useApplicationInitStore: () => api }));
let listeners: Array<[string, EventListener]>;
beforeEach(() => {
  vi.resetModules();
  listeners = [];
  api.init.mockReset().mockResolvedValue(true);
  api.appInitData = {};
  api.provide.mockClear();
  api.mount.mockClear();
  api.use.mockClear();
  const listen = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation(((
    name: string,
    listener: EventListener,
    options: any,
  ) => {
    listeners.push([name, listener]);
    listen(name, listener, options);
  }) as any);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  document.body.replaceChildren();
  delete document.body.dataset.offline;
  listeners.forEach(([name, fn]) => window.removeEventListener(name, fn));
  vi.unstubAllGlobals();
});
it.each([true, false])(
  "初期情報を待って描画し、ServiceWorker登録の成功・失敗を処理する: %s",
  async (success) => {
    let complete!: () => void;
    api.init.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          complete = () => resolve(true);
        }),
    );
    const register = vi.fn();
    if (success) register.mockResolvedValue({ scope: "/" });
    else register.mockRejectedValue(new Error("unsupported"));
    vi.stubGlobal("navigator", { serviceWorker: { register } });
    await import("../mainMobile");
    expect(api.use.mock.calls).toEqual([[api.pinia]]);
    expect(api.mount).not.toHaveBeenCalled();
    complete();
    await Promise.resolve();
    await Promise.resolve();
    expect(api.mount).toHaveBeenCalledExactlyOnceWith("#app");
    expect(api.use.mock.calls).toEqual([[api.pinia], [api.router]]);
    expect(api.init).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("load"));
    await Promise.resolve();
    await Promise.resolve();
    expect(register).toHaveBeenCalledWith(expect.stringContaining("service-worker.js"));
    expect(console.log).toHaveBeenCalledWith(
      success ? "Service Worker registered: " : "Service Worker registration failed:",
      expect.anything(),
    );
  },
);

it("初期化失敗時は描画を保留し、再試行後にオフライン機能だけを有効にする", async () => {
  document.body.innerHTML = '<div id="app"></div>';
  const register = vi.fn();
  vi.stubGlobal("navigator", { serviceWorker: { register } });
  api.init.mockResolvedValueOnce(false);
  api.appInitData.capabilities = { offline: true };
  await import("../mainMobile");
  expect(api.mount).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("初期設定");
  const retry = document.querySelector("button")!;
  retry.click();
  retry.click();
  await Promise.resolve();
  window.dispatchEvent(new Event("load"));
  expect(api.init).toHaveBeenCalledTimes(2);
  expect(api.mount).toHaveBeenCalledExactlyOnceWith("#app");
  expect(register).not.toHaveBeenCalled();
  expect(document.body.dataset.offline).toBe("true");
  expect(api.provide).toHaveBeenCalledWith("applicationFeatures", {
    offline: true,
    sharing: false,
    publicForms: false,
    live: false,
    externalServices: false,
  });
});
