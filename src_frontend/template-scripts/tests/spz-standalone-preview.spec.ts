import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMapModelPreview } from "../src/map/common/model-preview";
import { createStandaloneModelPreview } from "../src/viewer/standalone-preview";

// VitestではインラインCSSが空になるため、起動前の操作位置の検証に実際のスタイルを使う。
vi.mock("../src/viewer/preview.css?inline", () => ({
  default: readFileSync("src/viewer/preview.css", "utf8"),
}));

const first = "019370ab-5054-7e40-9ba2-3c76cd38acca.spz";
const second = "019370ab-5054-7e40-9ba2-3c76cd38accb.glb";
const stopMapPan = vi.fn();
let preview: ReturnType<typeof createStandaloneModelPreview>;
const dialog = () => document.querySelector<HTMLDialogElement>("dialog.spz-preview[open]")!;
const frame = () => dialog().querySelector("iframe")!;

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom では未実装の dialog の開閉を再現する。
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
    this.querySelector("button")?.focus();
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
  stopMapPan.mockClear();
  preview = createStandaloneModelPreview(stopMapPan);
});

afterEach(() => {
  preview.dispose();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.useRealTimers();
});

function send(
  type: string,
  filename = first,
  source = frame().contentWindow,
  origin = location.origin,
) {
  window.dispatchEvent(
    new MessageEvent("message", {
      origin,
      source,
      data: { type, filename },
    }),
  );
}

it("埋め込み地図からは確認済みの親に保存名の形式に合う起動通知だけを送る", () => {
  const postMessage = vi.fn();
  vi.stubGlobal("parent", { postMessage });
  const map = { stop: vi.fn(), once: vi.fn() };
  let origin: string | null = null;
  const open = createMapModelPreview(map, () => origin);
  open(second);
  origin = "*";
  open(first);
  origin = "https://parent.test";
  open("../" + second);
  open("photo.jpg");
  open(first);
  open(second);
  expect(postMessage.mock.calls).toEqual([
    [{ type: "openSpzViewer", filename: first }, origin],
    [{ type: "openGlbViewer", filename: second }, origin],
  ]);
  expect(dialog()).toBeNull();
});

it("単独表示のPC地図は起動待ちと失敗時も右上に小型の閉じるボタンを置く", () => {
  const map = { stop: vi.fn(), once: vi.fn() };
  const open = createMapModelPreview(map, undefined, true);
  open(second);
  expect(dialog().dataset.mode).toBe("desktop");
  const close = dialog().querySelector<HTMLButtonElement>("button.compact-modal-close")!;
  expect(close.textContent).toBe("閉じる");
  expect(getComputedStyle(close).gridRow).toBe("1");
  expect(getComputedStyle(close).justifySelf).toBe("end");
  expect(frame().src).toBe(location.origin + "/images/glb/" + second + "#desktop");
  frame().dispatchEvent(new Event("load"));
  vi.advanceTimersByTime(1500);
  expect(dialog().querySelector('[role="status"]')?.textContent).toContain("開けません");
  expect(document.activeElement).toBe(close);
  close.click();
  expect(dialog()).toBeNull();
});

it("正規の保存名だけを受け付け、他のモーダルの上には重ねない", () => {
  for (const name of ["../" + first, first + "?x", "https://other.test/" + first, "photo.jpg"]) {
    preview.open(name);
    expect(dialog()).toBeNull();
  }
  const image = document.createElement("dialog");
  document.body.append(image);
  image.showModal();
  preview.open(first);
  expect(dialog()).toBeNull();
  expect(image.open).toBe(true);
  expect(document.querySelector("iframe")).toBeNull();
});

it("同じファイルは1回だけ開き、切替前や別オリジンからの通知を無視する", () => {
  preview.open(first);
  const original = frame();
  const source = original.contentWindow;
  expect(original.src).toBe(location.origin + "/images/spz/" + first);
  preview.open(first);
  expect(frame()).toBe(original);
  preview.open(second);
  expect(original.isConnected).toBe(false);
  expect(document.querySelectorAll("iframe")).toHaveLength(1);
  expect(frame().src).toBe(location.origin + "/images/glb/" + second);
  for (const type of ["glb-viewer-close", "glb-viewer-ready"]) {
    send(type.replace("glb", "spz"), second);
    send(type, second, source);
    send(type, first);
    send(type, second, frame().contentWindow, "https://other.test");
  }
  expect(frame().classList.contains("ready")).toBe(false);
  send("glb-viewer-ready", second);
  frame().dispatchEvent(new Event("load"));
  vi.advanceTimersByTime(31_000);
  expect(frame().classList.contains("ready")).toBe(true);
  expect(dialog().querySelector("section")).toBeNull();
  send("glb-viewer-close", second);
  expect(dialog()).toBeNull();
});

it("起動通知が届かない応答を隠し、閉じる操作で地図上のフォーカスを復元する", () => {
  const link = document.createElement("button");
  document.body.append(link);
  link.focus();
  preview.open(first);
  expect(dialog().dataset.mode).toBe("mobile");
  const close = dialog().querySelector("button")!;
  expect(close.classList.contains("compact-modal-close")).toBe(true);
  const source = frame().contentWindow;
  frame().dispatchEvent(new Event("load"));
  vi.advanceTimersByTime(1500);
  expect(frame()).toBeNull();
  send("spz-viewer-ready", first, source);
  expect(dialog().querySelector('[role="status"]')?.textContent).toContain("開けません");
  expect(document.activeElement).toBe(close);
  close.click();
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(link);
});

it("読み込み中の印刷を抑止し、Esc・ページ離脱・地図破棄で後始末する", () => {
  preview.open(first);
  window.dispatchEvent(new Event("resize"));
  expect(stopMapPan).toHaveBeenCalledOnce();
  const key = new KeyboardEvent("keydown", {
    key: "p",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  dialog().querySelector("button")!.dispatchEvent(key);
  expect(key.defaultPrevented).toBe(true);
  dialog().dispatchEvent(new Event("cancel", { cancelable: true }));
  expect(dialog()).toBeNull();
  preview.open(second);
  window.dispatchEvent(new Event("pagehide"));
  expect(dialog()).toBeNull();
  preview.open(first);
  preview.dispose();
  preview.dispose();
  expect(document.querySelector("dialog, iframe")).toBeNull();
  window.dispatchEvent(new Event("resize"));
  expect(stopMapPan).toHaveBeenCalledOnce();
  // jsdom による iframe 破棄のイベントを消化してから、起動待ちタイマーの残留を確認する。
  vi.advanceTimersByTime(0);
  expect(vi.getTimerCount()).toBe(0);
});
