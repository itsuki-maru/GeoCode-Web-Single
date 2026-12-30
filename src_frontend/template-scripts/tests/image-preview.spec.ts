import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const panzoom = vi.fn(() => ({
  zoomWithWheel: vi.fn(),
  getPan: () => ({ x: 15, y: 10 }),
  pan: vi.fn(),
  destroy: vi.fn(),
}));

vi.mock("@panzoom/panzoom", () => ({ default: panzoom }));

describe("image preview entry", () => {
  let resize: () => void;
  const disconnect = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    panzoom.mockClear();
    disconnect.mockClear();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const template = readFileSync("../../src/templates/image-preview.html", "utf8");
    document.body.innerHTML = new DOMParser().parseFromString(template, "text/html").body.innerHTML;
  });
  afterEach(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("読み込み中でも右上のボタンで親画面に閉じることを通知する", async () => {
    const postMessage = vi.spyOn(window, "postMessage").mockImplementation(() => undefined);
    await import("../src/entries/image-preview");

    expect(panzoom).not.toHaveBeenCalled();
    document.querySelector<HTMLElement>("#close-tab")!.click();
    expect(postMessage).toHaveBeenCalledWith({ type: "callParentImagePreview", message: "" }, "*");
  });

  it("読み込み済みの縦長画像は外枠が表示された時点で高さに合わせる", async () => {
    const image = document.querySelector<HTMLImageElement>("#preview-image")!;
    const viewport = image.parentElement!;
    Object.defineProperties(image, {
      complete: { value: true },
      naturalWidth: { value: 300 },
      naturalHeight: { value: 600 },
    });
    const bounds = vi.spyOn(viewport.parentElement!, "getBoundingClientRect");
    bounds.mockReturnValue(new DOMRect());
    await import("../src/entries/image-preview");
    expect(panzoom).not.toHaveBeenCalled();
    bounds.mockReturnValue(new DOMRect(0, 0, 1280, 960));
    resize();
    expect([viewport.style.width, viewport.style.height]).toEqual(["480px", "960px"]);
    expect(panzoom).toHaveBeenCalledOnce();
  });

  it("画像自体を1〜10倍に拡大し、画面の回転時に表示枠と移動範囲を更新する", async () => {
    const image = document.querySelector<HTMLImageElement>("#preview-image")!;
    const viewport = image.parentElement!;
    const bounds = vi.spyOn(viewport.parentElement!, "getBoundingClientRect");
    bounds.mockReturnValue(new DOMRect(0, 0, 400, 800));
    await import("../src/entries/image-preview");
    Object.defineProperties(image, {
      naturalWidth: { value: 1600 },
      naturalHeight: { value: 900 },
    });
    image.dispatchEvent(new Event("load"));
    expect(panzoom).toHaveBeenCalledExactlyOnceWith(
      image,
      expect.objectContaining({ contain: "outside", minScale: 1, maxScale: 10 }),
    );
    const zoom = panzoom.mock.results[0]!.value;
    expect([viewport.style.width, viewport.style.height]).toEqual(["400px", "225px"]);
    viewport.dispatchEvent(new WheelEvent("wheel"));
    expect(zoom.zoomWithWheel).toHaveBeenCalledOnce();

    bounds.mockReturnValue(new DOMRect(0, 0, 1024, 450));
    resize();
    expect([viewport.style.width, viewport.style.height]).toEqual(["800px", "450px"]);
    expect(zoom.pan).toHaveBeenCalledWith(15, 10);
    expect(panzoom).toHaveBeenCalledOnce();
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    expect(zoom.destroy).not.toHaveBeenCalled();
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    expect(zoom.destroy).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalled();
    viewport.dispatchEvent(new WheelEvent("wheel"));
    expect(zoom.zoomWithWheel).toHaveBeenCalledOnce();
  });
});
