/// <reference types="vite/client" />
import panel from "./controls.html?raw";
import type { createScene } from "./scene";
import type { Model } from "./model";

type Scene = ReturnType<typeof createScene>;
const el = (id: string) => document.getElementById(id)!;

function toggle(id: string, active = el(id).getAttribute("aria-pressed") !== "true") {
  el(id).setAttribute("aria-pressed", String(active));
  return active;
}

export function size(bytes: number) {
  return bytes < 1048576 ? Math.ceil(bytes / 1024) + " KiB" : (bytes / 1048576).toFixed(1) + " MiB";
}

export function details(bytes: number, model: Model) {
  return [
    size(bytes),
    "三角形 " + model.triangles.toLocaleString("ja-JP"),
    ...(model.textures ? ["テクスチャ " + model.textures] : []),
  ].join("　·　");
}

export function stopRotation(scene: Scene) {
  scene.rotate(toggle("rotate", false));
}

export function resetDisplay() {
  toggle("rotate", false);
  toggle("wireframe", false);
  toggle("grid", true);
  el("viewer").classList.toggle("dark", toggle("theme", false));
}

export function installControls(getScene: () => Scene | undefined) {
  // 固定の操作パネルのみ。ファイル名やサーバーの応答はHTMLとして扱わない。
  el("controls").innerHTML = panel;
  el("zoom-in").onclick = () => getScene()?.zoom(0.8);
  el("zoom-out").onclick = () => getScene()?.zoom(1.25);
  el("reset").onclick = () => {
    const scene = getScene();
    if (scene) {
      stopRotation(scene);
      scene.reset();
    }
  };
  for (const action of ["rotate", "wireframe", "grid"] as const) {
    el(action).onclick = () => getScene()?.[action](toggle(action));
  }
  el("theme").onclick = () => el("viewer").classList.toggle("dark", toggle("theme"));
  document.addEventListener("keydown", (e) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key.toLowerCase() === "r") el("reset").click();
  });
}
export function installGestures(canvas: HTMLCanvasElement, scene: Scene) {
  // マウス・ペン・タッチで共通の二連タップ判定。二本指やドラッグは除く。
  let down: PointerEvent | undefined, last: PointerEvent | undefined;
  canvas.addEventListener("pointerdown", (e) => {
    stopRotation(scene);
    down = e.isPrimary && e.button === 0 ? e : undefined;
    if (!down) last = undefined;
  });
  canvas.addEventListener("pointercancel", () => {
    down = last = undefined;
  });
  canvas.addEventListener("pointerup", (e) => {
    const near = (a: PointerEvent, r: number) =>
      Math.hypot(e.clientX - a.clientX, e.clientY - a.clientY) < r;
    if (
      !down ||
      down.pointerId !== e.pointerId ||
      !near(down, 9) ||
      e.timeStamp - down.timeStamp > 450
    ) {
      last = undefined;
    } else if (last && e.timeStamp - last.timeStamp < 380 && near(last, 26)) {
      scene.center(e.clientX, e.clientY);
      last = undefined;
    } else last = e;
    down = undefined;
  });
}
