import { inspectSpz } from "../../../src/spz-viewer/header";
import { installControls, resetControls, spzDetails } from "../../../src/spz-viewer/controls";
import { drawTerrain } from "./terrain";
import type { openViewer } from "../../../src/spz-viewer/viewer";

declare const SAMPLE_SPZ: string;
const element = (id: string) => document.getElementById(id)!;
const input = element("file") as HTMLInputElement;
// iPadOS の「ファイル」で独自拡張子が選択不可になるのを避け、選択後に検証する。
if (navigator.maxTouchPoints === 0) input.accept = ".spz";
const terrain = element("terrain") as HTMLCanvasElement;
const errorBox = element("error");
const drop = element("drop");
let session: AbortController | undefined;
let view: Awaited<ReturnType<typeof openViewer>> | undefined;

installControls(() => view);
const fullscreen = element("fullscreen");
fullscreen.hidden = !document.fullscreenEnabled;
fullscreen.onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    report("このブラウザでは全画面表示に切り替えられません。");
  }
};
document.addEventListener("fullscreenchange", () => {
  const active = document.fullscreenElement !== null;
  fullscreen.title = active ? "全画面表示を終了" : "全画面表示";
  fullscreen.setAttribute("aria-label", fullscreen.title);
  fullscreen.querySelector("use")!.setAttribute("href", active ? "#shrink" : "#expand");
});
const manual = element("manual") as HTMLDialogElement;
element("guide").onclick = () => manual.showModal();
element("dismiss").onclick = () => manual.close();
manual.onkeydown = (event) => event.stopPropagation();

function report(message: string) {
  errorBox.textContent = message;
  errorBox.hidden = !message;
}
function closeFile() {
  session?.abort();
  session = undefined;
  view = undefined;
  resetControls();
  document.body.dataset.mode = "home";
  report("");
  if (terrain.width === 0) drawTerrain(terrain);
}
function showError(error: unknown) {
  closeFile();
  report(error instanceof Error ? error.message : "ファイルを開けませんでした。");
}

async function open(file: File) {
  if (!/\.spz$/i.test(file.name)) {
    report("拡張子が .spz のファイルを選んでください。");
    return;
  }
  closeFile();
  session = new AbortController();
  const { signal } = session;
  const fail = (message: string) => {
    if (!signal.aborted) showError(new Error(message));
  };
  document.body.dataset.mode = "loading";
  element("stage").textContent = "ファイルを確認中";
  element("loading-name").textContent = file.name;
  try {
    const { version, numSplats } = await inspectSpz(file);
    if (signal.aborted) return;
    if (
      numSplats > 2_000_000 &&
      !confirm(
        `${numSplats.toLocaleString()} 点の大きなデータです。端末によってはメモリ不足でページが閉じる場合があります。開きますか？`,
      )
    ) {
      closeFile();
      return;
    }
    element("stage").textContent = "3D空間を読み込み中";
    const { openViewer } = await import("../../../src/spz-viewer/viewer");
    if (signal.aborted) return;
    const current = await openViewer(
      element("viewport"),
      { stream: file.stream(), size: file.size, numSplats },
      signal,
      fail,
    );
    if (signal.aborted) return;
    view = current;
    element("filename").textContent = file.name;
    element("details").textContent = spzDetails(version, numSplats, file.size);
    document.body.dataset.mode = "view";
    terrain.width = 0;
  } catch (error) {
    if (!signal.aborted) showError(error);
  }
}

element("another").onclick = element("choose").onclick = () => input.click();
input.onchange = () => {
  const file = input.files?.[0];
  input.value = "";
  if (file) void open(file);
};
element("sample").onclick = () => {
  const data = Uint8Array.from(atob(SAMPLE_SPZ), (c) => c.charCodeAt(0));
  void open(new File([data], "Orbit.spz"));
};
element("cancel").onclick = element("close").onclick = closeFile;
window.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (!manual.open && event.dataTransfer?.types.includes("Files")) drop.hidden = false;
});
window.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) drop.hidden = true;
});
window.addEventListener("drop", (event) => {
  event.preventDefault();
  drop.hidden = true;
  if (manual.open) return;
  const files = event.dataTransfer?.files;
  if (files?.length === 1) void open(files[0]);
  else report("SPZ ファイルを1つだけドロップしてください。");
});

let resizeFrame = 0;
window.addEventListener("resize", () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    if (!view) drawTerrain(terrain);
  });
});
drawTerrain(terrain);
