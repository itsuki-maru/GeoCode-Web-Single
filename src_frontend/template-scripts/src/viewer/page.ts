import appIcon from "../../../frontend/public/icon-192x192.png?inline";

type OpenViewer = (session: {
  filename: string;
  signal: AbortSignal;
  fail: (message: string) => void;
  close: () => void;
}) => Promise<void>;

const element = (id: string) => document.getElementById(id)!;

// 専用iframeの開閉とページ復元を両形式で統一する。描画ライブラリには依存しない。
export function installViewerPage(kind: "glb" | "spz", filename: string, open: OpenViewer) {
  // GLB画面の画像取得制限を維持するため、アプリのアイコンをビルド時に埋め込む。
  document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.href = appIcon;
  const state = document.body.dataset;
  let session: AbortController | undefined;
  function notifyParent(action: "ready" | "close") {
    if (window.parent === window) return;
    // 開発サーバーの許可先は専用画面の frame-ancestors と一致させる。
    const origin = document.referrer.startsWith("http://localhost:5173/")
      ? "http://localhost:5173"
      : location.origin;
    window.parent.postMessage({ type: `${kind}-viewer-${action}`, filename }, origin);
  }
  function dispose() {
    session?.abort();
    session = undefined;
  }
  function stop(message = "") {
    dispose();
    if (!message) notifyParent("close");
    state.mode = message ? "error" : "closed";
    element("notice-title").textContent = message
      ? "3D空間を開けませんでした"
      : "ビューアを閉じました";
    element("error").textContent = message;
    element("retry").textContent = message ? "再読み込み" : "もう一度開く";
    element("retry").focus();
  }
  async function start() {
    dispose();
    session = new AbortController();
    const { signal } = session;
    const fail = (message: string) => {
      if (!signal.aborted) stop(message);
    };
    state.mode = "loading";
    element("stage").textContent = "ファイルを確認中";
    try {
      await open({
        filename,
        signal,
        fail,
        close: () => {
          if (!signal.aborted) stop();
        },
      });
      if (!signal.aborted) state.mode = "view";
    } catch (error) {
      fail(
        error instanceof Error && error.constructor === Error
          ? error.message
          : "3D空間を読み込めません。通信環境やファイルの内容を確認してください。",
      );
    }
  }
  if (window.parent !== window) {
    document.documentElement.dataset.mode = location.hash === "#desktop" ? "desktop" : "mobile";
    element("close").classList.add("compact-modal-close");
  }
  element("close").onclick = () => stop();
  element("retry").onclick = start;
  window.addEventListener("keydown", (event) => {
    if (
      window.parent !== window &&
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === "p"
    ) {
      event.preventDefault();
    }
    if (
      event.key === "Escape" &&
      state.mode !== "closed" &&
      !event.defaultPrevented &&
      !document.querySelector("dialog[open]")
    ) {
      event.preventDefault();
      stop();
    }
  });
  window.addEventListener("pagehide", dispose);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && (state.mode === "view" || state.mode === "loading")) void start();
  });
  // 親画面は読込完了通知を待つため、大きなモデルの取得や解析より先に知らせる。
  notifyParent("ready");
  void start();
}
