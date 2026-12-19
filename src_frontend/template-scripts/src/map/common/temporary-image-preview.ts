import Panzoom from "@panzoom/panzoom";
import { resolveSameOriginContentUrl } from "./content-actions";
import css from "./temporary-image-preview.css?inline";

export function createTemporaryImagePreview(stopMapPan: () => void) {
  let closeCurrent: (() => void) | undefined;

  const open = (path: string) => {
    if (closeCurrent || document.querySelector("dialog[open]")) return;
    const url = resolveSameOriginContentUrl(path);
    if (!url || !/^\/static\/images\/[^/]+$/.test(url.pathname)) return;

    const dialog = document.createElement("dialog");
    dialog.className = "temporary-image-preview";
    dialog.setAttribute("aria-label", "画像プレビュー");
    const style = document.createElement("style");
    style.textContent = css;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "閉じる";
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.textContent = "画像を読み込んでいます…";
    const viewport = document.createElement("div");
    viewport.className = "zoom-viewport";
    viewport.hidden = true;
    const image = document.createElement("img");
    image.alt = "プレビュー";
    image.draggable = false;
    viewport.append(image);
    dialog.append(style, button, status, viewport);

    const listeners = new AbortController();
    const { signal } = listeners;
    const close = () => {
      listeners.abort();
      if (dialog.open) dialog.close();
      dialog.remove();
      closeCurrent = undefined;
    };
    closeCurrent = close;
    // 連続した画面回転で Leaflet の自動パンが重なり、マーカーが画面外扱いになるのを防ぐ。
    window.addEventListener("resize", stopMapPan, { signal });
    dialog.addEventListener("close", close, { signal });
    dialog.addEventListener(
      "click",
      (event) => {
        if (event.target === dialog || event.target === button) close();
      },
      { signal },
    );
    dialog.addEventListener(
      "keydown",
      (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") {
          event.preventDefault();
        }
        event.stopPropagation();
      },
      { signal },
    );

    image.addEventListener(
      "error",
      () => {
        status.textContent = "画像を表示できません。";
      },
      { signal },
    );
    image.addEventListener(
      "load",
      () => {
        status.remove();
        viewport.hidden = false;
        const panzoom = Panzoom(image, {
          contain: "outside",
          minScale: 1,
          maxScale: 5,
          cursor: "",
        });
        signal.addEventListener("abort", () => panzoom.destroy(), { once: true });
        viewport.addEventListener("wheel", panzoom.zoomWithWheel, { passive: false, signal });
        // 枠外でドラッグを終えても背景クリックとして扱わない。
        image.addEventListener("pointerdown", (event) => image.setPointerCapture(event.pointerId), {
          signal,
        });
        window.addEventListener(
          "resize",
          () => {
            const { x, y } = panzoom.getPan();
            panzoom.pan(x, y);
          },
          { signal },
        );
      },
      { signal, once: true },
    );

    document.body.append(dialog);
    dialog.showModal();
    image.src = url.href;
  };

  return { open, dispose: () => closeCurrent?.() };
}
