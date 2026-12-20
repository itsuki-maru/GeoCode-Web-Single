import {
  installControls,
  installGestures,
  stopRotation,
  details,
  size,
} from "../../../src/glb-viewer/controls";
import { loadModel } from "../../../src/glb-viewer/model";
import { createScene } from "../../../src/glb-viewer/scene";

declare const SAMPLE_GLB: string;
const el = (id: string) => document.getElementById(id)!;
const canvas = el("view") as HTMLCanvasElement;
const input = el("file") as HTMLInputElement;
const viewer = el("viewer");
const error = el("error");
let scene: ReturnType<typeof createScene>;
let current = 0;
let reader: FileReader | undefined;

function cancelLoad() {
  current++;
  reader?.abort();
  reader = undefined;
}

function readFile(file: File) {
  const active = new FileReader();
  reader = active;
  return new Promise<ArrayBuffer>((resolve, reject) => {
    active.onload = () => resolve(active.result as ArrayBuffer);
    active.onerror = () =>
      reject(new Error("ファイルを読み取れません。端末に保存してからもう一度お試しください。"));
    active.onabort = () => reject(new DOMException("キャンセル", "AbortError"));
    active.readAsArrayBuffer(file);
  }).finally(() => {
    if (reader === active) reader = undefined;
  });
}

function status(state: "loading" | "ready" | "error") {
  viewer.dataset.state = state;
  el("loading").hidden = state !== "loading";
  error.hidden = state !== "error";
}
function fail(message: string) {
  cancelLoad();
  error.querySelector("p")!.textContent = message;
  status("error");
}
async function open(file?: File) {
  if (file && !/\.glb$/i.test(file.name)) {
    fail("拡張子が .glb のファイルを選んでください。");
    return;
  }
  if (
    file &&
    file.size > 128 * 1024 ** 2 &&
    !confirm(
      size(file.size) +
        " のGLBです。空きメモリが不足するとタブが閉じる場合があります。開きますか？",
    )
  )
    return;
  cancelLoad();
  const request = current;
  el("cancel").hidden = !file;
  status("loading");
  stopRotation(scene);
  try {
    const data = file
      ? await readFile(file)
      : Uint8Array.from(atob(SAMPLE_GLB), (c) => c.charCodeAt(0)).buffer;
    if (request !== current) return;
    const model = await loadModel(data, !file);
    // GLTFLoaderの解析中に別のファイルが選ばれた場合は、古い結果を表示せず解放する。
    if (request !== current) {
      model.dispose();
      return;
    }
    el("cancel").hidden = true;
    try {
      scene.display(model);
    } catch (e) {
      model.dispose();
      throw e;
    }
    el("wireframe").setAttribute("aria-pressed", "false");
    el("info").hidden = false;
    el("badge").hidden = !!file;
    el("sample").hidden = !file;
    el("name").textContent = file?.name ?? "CoffeeShop.glb";
    el("name").title = el("name").textContent!;
    el("stats").textContent = details(data.byteLength, model);
    requestAnimationFrame(() => {
      if (request === current && viewer.dataset.state === "loading") status("ready");
    });
  } catch (e) {
    if (request !== current) return;
    fail(
      e instanceof Error && e.constructor === Error
        ? e.message
        : "モデルを表示できません。GLBの内容と空きメモリをご確認ください。",
    );
  }
}

function setupFiles() {
  // iPadのファイル選択で未知の拡張子も選べるよう、選択後に拡張子と内容を検査。
  el("open").onclick = () => input.click();
  input.onchange = () => {
    const file = input.files?.[0];
    input.value = "";
    if (file) void open(file);
  };
  el("sample").onclick = () => void open();
  el("cancel").onclick = () => {
    cancelLoad();
    status("ready");
  };
  window.addEventListener("pagehide", (e) => {
    if (!e.persisted) {
      cancelLoad();
      scene.dispose();
    }
  });
  el("dismiss").onclick = () => status("ready");
  const drop = el("drop");
  window.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (e.dataTransfer?.types.includes("Files")) drop.hidden = false;
  });
  window.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) drop.hidden = true;
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.hidden = true;
    const files = e.dataTransfer?.files;
    if (files?.length === 1) void open(files[0]);
    else fail("GLBファイルを1件ずつドロップしてください。");
  });
}

installControls(() => scene);
const full = el("fullscreen");
if (document.fullscreenEnabled) {
  full.hidden = false;
  full.setAttribute("aria-pressed", "false");
  full.onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      full.title = "全画面表示に切り替えられませんでした。";
    }
  };
  document.addEventListener("fullscreenchange", () => {
    const active = !!document.fullscreenElement;
    full.setAttribute("aria-pressed", String(active));
    full.title = active ? "全画面表示を終了" : "全画面表示";
    full.setAttribute("aria-label", full.title);
  });
}
const help = el("help") as HTMLDialogElement;
el("guide").onclick = () => help.showModal();
help.onkeydown = (event) => event.stopPropagation();
for (const id of ["reset", "rotate", "wireframe", "grid", "theme"]) {
  const label = document.createElement("span");
  label.append(el(id).querySelector("svg")!.cloneNode(true), el(id).title);
  el("legend").append(label);
}
document.addEventListener("keydown", (e) => {
  if (
    e.key === "Escape" &&
    !document.querySelector("dialog[open]") &&
    viewer.dataset.state === "loading" &&
    !el("cancel").hidden
  )
    el("cancel").click();
});
try {
  scene = createScene(canvas, fail);
  setupFiles();
  installGestures(canvas, scene);
  void open();
} catch (e) {
  fail(e instanceof Error ? e.message : "3D表示を開始できません。");
  el("tools").hidden = el("hint").hidden = el("open").hidden = el("dismiss").hidden = true;
}
