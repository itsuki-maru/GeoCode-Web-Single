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
let preview: ReturnType<typeof createTemporaryImagePreview>;

beforeEach(() => {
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
  document.body.replaceChildren();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function show() {
  preview.open(path);
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
  const image = dialog.querySelector("img")!;
  return { dialog, image };
}

function wheel(image: HTMLImageElement) {
  image.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true }));
}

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

it("元画像の読み込み後に1〜5倍で操作でき、閉じて開き直すと初期状態に戻る", () => {
  const first = show();
  expect(first.image.src).toBe(new URL(path, location.href).href);
  expect(first.image.draggable).toBe(false);
  expect(panzoom).not.toHaveBeenCalled();
  first.image.dispatchEvent(new Event("load"));
  expect(panzoom).toHaveBeenCalledExactlyOnceWith(
    first.image,
    expect.objectContaining({ contain: "outside", minScale: 1, maxScale: 5 }),
  );
  const original = panzoom.mock.results[0].value;
  wheel(first.image);
  expect(original.zoomWithWheel).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("resize"));
  expect(original.pan).toHaveBeenCalledWith(20, -10);

  first.dialog.querySelector("button")!.click();
  expect(first.dialog.isConnected).toBe(false);
  expect(original.destroy).toHaveBeenCalledOnce();
  const reopened = show();
  expect(reopened.image).not.toBe(first.image);
  reopened.image.dispatchEvent(new Event("load"));
  expect(panzoom).toHaveBeenCalledTimes(2);
  wheel(reopened.image);
  expect(panzoom.mock.results[1].value.zoomWithWheel).toHaveBeenCalledOnce();
  expect(original.zoomWithWheel).toHaveBeenCalledOnce();
});

it.each(["Escape", "dispose"])("%s でダイアログと画像操作を解除する", (action) => {
  const { dialog, image } = show();
  image.dispatchEvent(new Event("load"));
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
  image.dispatchEvent(new Event("load"));
  expect(panzoom).not.toHaveBeenCalled();
});

it("プレビュー中の画面回転で地図の自動パンを止め、閉じた後は干渉しない", () => {
  const { dialog, image } = show();
  window.dispatchEvent(new Event("resize"));
  image.dispatchEvent(new Event("load"));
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
