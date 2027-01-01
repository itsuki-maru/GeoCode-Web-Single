import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTemporaryImagePreview } from "../src/map/common/temporary-image-preview";

const panzoom = vi.hoisted(() =>
  vi.fn(() => ({
    zoomWithWheel: vi.fn(),
    destroy: vi.fn(),
    getPan: vi.fn(() => ({ x: 20, y: -10 })),
    pan: vi.fn(),
  })),
);
vi.mock("@panzoom/panzoom", () => ({ default: panzoom }));

const path = "/static/images/photo.png?size=full#image";
const stopMapPan = vi.fn();
const observe = vi.fn();
const disconnect = vi.fn();
let resize: () => void;
let preview: ReturnType<typeof createTemporaryImagePreview>;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  observe.mockClear();
  disconnect.mockClear();
  // jsdom では未実装のダイアログ開閉と close イベントを再現する。
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
  panzoom.mockClear();
  stopMapPan.mockClear();
  preview = createTemporaryImagePreview(stopMapPan);
});

afterEach(() => {
  preview.dispose();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.mode;
  document.body.replaceChildren();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function show(mode = "desktop") {
  document.documentElement.dataset.mode = mode;
  preview.open(path);
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
  const stage = dialog.querySelector<HTMLElement>(".image-stage")!;
  const viewport = stage.querySelector<HTMLElement>(".zoom-viewport")!;
  const image = viewport.querySelector("img")!;
  const bounds = vi.spyOn(stage, "getBoundingClientRect");
  bounds.mockReturnValue(new DOMRect(0, 0, mode === "desktop" ? 1216 : 400, 800));
  return { dialog, stage, viewport, image, bounds };
}

function loadImage(image: HTMLImageElement) {
  Object.defineProperties(image, {
    complete: { value: true },
    naturalWidth: { value: 640 },
    naturalHeight: { value: 360 },
  });
  image.dispatchEvent(new Event("load"));
}

function wheel(image: HTMLImageElement) {
  image.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true }));
}

it("画像プレビューを小型の「閉じる」ボタンで閉じる", () => {
  const { dialog } = show();
  const button = dialog.querySelector("button")!;
  expect(button.textContent).toBe("閉じる");
  expect(button.classList.contains("compact-modal-close")).toBe(true);
  button.click();
  expect(dialog.isConnected).toBe(false);
});

it("同一オリジンの画像配信パス以外ではダイアログを開かない", () => {
  for (const url of [
    "https://untrusted.example/static/images/photo.png",
    "/images/html/photo.png",
    "/static/images/../private/photo.png",
    "/static/images/",
  ]) {
    preview.open(url);
    expect(document.querySelector("dialog")).toBeNull();
  }
});

it("画像を取得できないときはエラーを表示し、背景から閉じられる", () => {
  const { dialog, image } = show();
  image.dispatchEvent(new Event("error"));
  expect(dialog.querySelector('[role="status"]')?.textContent).toBe("画像を表示できません。");
  expect(panzoom).not.toHaveBeenCalled();
  dialog.click();
  expect(dialog.isConnected).toBe(false);
});

it("画像の表示中は地図にキー入力を渡さず、印刷ショートカットを抑止する", () => {
  const { dialog } = show();
  const onMapKey = vi.fn();
  window.addEventListener("keydown", onMapKey);
  try {
    const print = new KeyboardEvent("keydown", {
      key: "p",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    dialog.querySelector("button")!.dispatchEvent(print);
    expect(print.defaultPrevented).toBe(true);
    expect(onMapKey).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", onMapKey);
  }
});

it.each(["desktop", "mobile"])("%s で画像全体を表示し、1〜10倍で操作できる", (mode) => {
  const first = show(mode);
  expect(first.image.src).toBe(new URL(path, location.href).href);
  expect(first.image.draggable).toBe(false);
  expect(panzoom).not.toHaveBeenCalled();
  expect(first.viewport.hidden).toBe(true);
  loadImage(first.image);
  expect(first.viewport.hidden).toBe(false);
  expect(observe).toHaveBeenCalledWith(first.stage);
  const size = () => [first.viewport.style.width, first.viewport.style.height];
  expect(size()).toEqual(mode === "desktop" ? ["1216px", "684px"] : ["400px", "225px"]);
  expect(panzoom).toHaveBeenCalledExactlyOnceWith(
    first.image,
    expect.objectContaining({ contain: "outside", minScale: 1, maxScale: 10 }),
  );
  const original = panzoom.mock.results[0].value;
  wheel(first.image);
  expect(original.zoomWithWheel).toHaveBeenCalledOnce();
  first.bounds.mockReturnValue(new DOMRect(0, 0, 800, 360));
  resize();
  expect(size()).toEqual(["640px", "360px"]);
  expect(original.pan).toHaveBeenCalledWith(20, -10);
  expect(panzoom).toHaveBeenCalledOnce();

  first.dialog.querySelector("button")!.click();
  expect(first.dialog.isConnected).toBe(false);
  expect(original.destroy).toHaveBeenCalledOnce();
  expect(disconnect).toHaveBeenCalledOnce();
  const reopened = show(mode);
  expect(reopened.image).not.toBe(first.image);
  loadImage(reopened.image);
  expect(panzoom).toHaveBeenCalledTimes(2);
  wheel(reopened.image);
  expect(panzoom.mock.results[1].value.zoomWithWheel).toHaveBeenCalledOnce();
  expect(original.zoomWithWheel).toHaveBeenCalledOnce();
});

it.each(["Escape", "dispose"])("%s でダイアログと画像操作を解除する", (action) => {
  const { dialog, image } = show();
  loadImage(image);
  const instance = panzoom.mock.results[0].value;
  if (action === "dispose") preview.dispose();
  else if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
  expect(dialog.isConnected).toBe(false);
  expect(instance.destroy).toHaveBeenCalledOnce();
  wheel(image);
  window.dispatchEvent(new Event("resize"));
  expect(instance.zoomWithWheel).not.toHaveBeenCalled();
  expect(instance.pan).not.toHaveBeenCalled();
});

it("閉じた後で読み込みが完了してもズームを開始しない", () => {
  const { dialog, image } = show();
  dialog.querySelector("button")!.click();
  loadImage(image);
  expect(panzoom).not.toHaveBeenCalled();
});

it("プレビュー中の画面回転で地図の自動パンを止め、閉じた後は干渉しない", () => {
  const { dialog, image } = show();
  window.dispatchEvent(new Event("resize"));
  loadImage(image);
  window.dispatchEvent(new Event("resize"));
  expect(stopMapPan).toHaveBeenCalledTimes(2);
  dialog.close();
  window.dispatchEvent(new Event("resize"));
  expect(stopMapPan).toHaveBeenCalledTimes(2);
});

it("ほかのダイアログを開いている間はプレビューを重ねない", () => {
  const other = document.createElement("dialog");
  document.body.append(other);
  other.showModal();
  preview.open(path);
  expect([...document.querySelectorAll("dialog[open]")]).toEqual([other]);
  expect(document.querySelector("img")).toBeNull();
});
