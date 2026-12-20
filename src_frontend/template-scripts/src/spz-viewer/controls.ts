/// <reference types="vite/client" />
import panel from "./controls.html?raw";
import type { openViewer } from "./viewer";

type View = Awaited<ReturnType<typeof openViewer>>;
const element = (id: string) => document.getElementById(id)!;

export function installControls(getView: () => View | undefined) {
  // 固定の操作パネルだけを挿入する。ファイル名やサーバーからの応答は含めない。
  element("controls").innerHTML = panel;

  element("minus").onclick = () => getView()?.zoom(false);
  element("plus").onclick = () => getView()?.zoom(true);
  element("reset").onclick = () => getView()?.reset();
  element("inside").onclick = () => getView()?.inside();
  element("background").onclick = () => getView()?.background();
  for (const action of ["rotate", "flip"] as const) {
    const button = element(action);
    button.onclick = () => {
      const active = button.getAttribute("aria-pressed") !== "true";
      button.setAttribute("aria-pressed", String(active));
      getView()?.[action](active);
    };
  }
  window.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.toLowerCase() === "r") getView()?.reset();
  });
}

export function resetControls() {
  for (const id of ["rotate", "flip"]) element(id).setAttribute("aria-pressed", "false");
}

export function spzDetails(version: number, numSplats: number, size: number) {
  const stats = `SPZ v${version}　·　${numSplats.toLocaleString("ja-JP")} 点`;
  if (!size) return stats;
  const bytes =
    size < 1024 ** 2 ? `${Math.ceil(size / 1024)} KiB` : `${(size / 1024 ** 2).toFixed(1)} MiB`;
  return `${stats}　·　${bytes}`;
}
