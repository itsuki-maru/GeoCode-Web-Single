import { isTokenRotationError } from "../../auth/authErrors";
import { resolveShareParentOrigin } from "./share-snapshot";

/** 親は送信元と表示中の地図を確認してから、通常通信と同じ認証更新を行う。 */
export async function replyToMapRefresh(
  port: MessagePort,
  refresh: () => Promise<void>,
  current: () => boolean,
) {
  let result: "ok" | "failed" | "interrupted";
  try {
    await refresh();
    result = "ok";
  } catch (error) {
    result = isTokenRotationError(error) ? "interrupted" : "failed";
  }
  // 要求元の文書に成否だけを返す。Cookieや元のリクエストは転送しない。
  try {
    port.postMessage(current() ? result : "interrupted");
  } finally {
    port.close();
  }
}

const interrupted = () => Error("認証の更新を中止しました。時間をおいて再試行してください。");

/** 親と連携中は、返答がなくても別の更新要求を発行しない。 */
export function refreshWithParent(
  origin: string | null,
  identity: { runtimeId: string } | { requestId: string } | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    if (!origin || window.parent === window || new URL(origin).origin !== origin)
      throw interrupted();
    const { port1, port2 } = new MessageChannel();
    const close = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      port1.close();
    };
    const abort = () => {
      close();
      reject(signal?.reason ?? interrupted());
    };
    const timer = setTimeout(abort, 30_000);
    signal?.addEventListener("abort", abort, { once: true });
    port1.onmessage = ({ data }) => {
      close();
      if (data === "ok" || data === "failed") resolve(data === "ok");
      else reject(interrupted());
    };
    try {
      window.parent.postMessage({ type: "mapSessionRefresh", ...identity }, origin, [port2]);
    } catch {
      port2.close();
      abort();
    }
  });
}

// Vue 側では描画処理を読み込まず、親との連携に必要な項目だけを参照する。
type FrameBootstrap = {
  page: string;
  answerPreview?: { parentOrigin: string; requestId: string } | false;
  shareParentOrigins?: string[] | false;
};

/** 全画面地図・回答地図の埋め込みでは親の認証更新を使う。 */
export async function refreshReadOnlySession(signal?: AbortSignal): Promise<boolean> {
  const map = (window as { __GEOCODE_MAP_BOOTSTRAP__?: FrameBootstrap }).__GEOCODE_MAP_BOOTSTRAP__;
  if (
    window.parent !== window &&
    (map?.page === "map-anather" || map?.page === "form-answer-map")
  ) {
    if (map.answerPreview) {
      const { parentOrigin, requestId } = map.answerPreview;
      return refreshWithParent(parentOrigin, { requestId }, signal);
    }
    if (new URLSearchParams(location.search).get("parent_layers") === "1") {
      const origin = resolveShareParentOrigin(
        document.referrer,
        location.origin,
        map.shareParentOrigins || [],
      );
      return refreshWithParent(origin, undefined, signal);
    }
  }
  const renewed = await fetch("/account/refresh", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return renewed.ok;
}
