import { modelViewer } from "../media/model";
import css from "./preview.css?inline";

/** ファイル一覧・埋め込み地図・一時共有地図で同じ専用画面を開く。 */
export function mountModelPreview(
  dialog: HTMLDialogElement,
  filename: string,
  baseUrl: string,
  onClose: () => void,
  desktop = false,
) {
  const { format, path } = modelViewer(filename);
  const viewer = new URL(path, baseUrl || location.origin);
  const previous = document.activeElement;
  const listeners = new AbortController();
  const { signal } = listeners;
  const style = document.createElement("style");
  style.textContent = css;
  const frame = document.createElement("iframe");
  frame.title = "3D空間ビューア";
  const notice = document.createElement("section");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "3D空間を開いています…";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "閉じる";
  button.className = "compact-modal-close";
  if (desktop) {
    // ビューアの表示モードはサーバーに送信しない。
    viewer.hash = "desktop";
  }
  notice.append(status, button);
  dialog.className = "spz-preview";
  dialog.dataset.mode = desktop ? "desktop" : "mobile";
  dialog.setAttribute("aria-label", "3D空間のプレビュー");

  let ready = false;
  let timeout: number;
  function dispose() {
    if (signal.aborted) return;
    listeners.abort();
    window.clearTimeout(timeout);
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
    if (previous instanceof HTMLElement && previous.isConnected)
      previous.focus({ preventScroll: true });
  }
  function close() {
    dispose();
    onClose();
  }

  // 認可切れ・削除後の HTML は起動通知を送らない。応答本文は表示しない。
  function fail() {
    window.clearTimeout(timeout);
    frame.remove();
    status.textContent = "3D空間を開けません。通信環境やファイルの公開設定をご確認ください。";
    button.focus();
  }
  function receive(event: MessageEvent) {
    if (
      event.origin !== viewer.origin ||
      !frame.isConnected ||
      !frame.contentWindow ||
      event.source !== frame.contentWindow ||
      event.data?.filename !== filename
    )
      return;
    if (event.data.type === `${format}-viewer-ready` && !ready) {
      ready = true;
      window.clearTimeout(timeout);
      frame.classList.add("ready");
      notice.remove();
      frame.focus();
    } else if (event.data.type === `${format}-viewer-close`) {
      close();
    }
  }

  frame.addEventListener(
    "load",
    () => {
      if (ready) return;
      window.clearTimeout(timeout);
      timeout = window.setTimeout(fail, 1500);
    },
    { signal },
  );
  window.addEventListener("message", receive, { signal });
  window.addEventListener("pagehide", close, { signal });
  button.addEventListener("click", close, { signal });
  dialog.addEventListener("close", close, { signal });
  dialog.addEventListener(
    "cancel",
    (event) => {
      event.preventDefault();
      close();
    },
    { signal },
  );
  dialog.addEventListener(
    "keydown",
    (event) => {
      event.stopPropagation();
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") {
        event.preventDefault();
      }
    },
    { signal },
  );
  timeout = window.setTimeout(fail, 30_000);
  frame.src = viewer.href;
  dialog.append(style, frame, notice);
  dialog.showModal();
  return dispose;
}
