import { bindMobileImageZoom } from "../../media/mobile-image-zoom";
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
    button.className = "compact-modal-close";
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.textContent = "画像を読み込んでいます…";
    const stage = document.createElement("div");
    stage.className = "image-stage";
    const viewport = document.createElement("div");
    viewport.className = "zoom-viewport";
    viewport.hidden = true;
    const image = document.createElement("img");
    image.alt = "プレビュー";
    image.draggable = false;
    viewport.append(image);
    stage.append(viewport);
    dialog.append(style, button, status, stage);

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
        const disposeZoom = bindMobileImageZoom(image);
        signal.addEventListener("abort", disposeZoom, { once: true });
      },
      { signal, once: true },
    );

    document.body.append(dialog);
    dialog.showModal();
    image.src = url.href;
  };

  return { open, dispose: () => closeCurrent?.() };
}
