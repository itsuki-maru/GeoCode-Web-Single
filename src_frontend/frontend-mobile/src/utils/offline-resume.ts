import { authCheckUrl } from "@/router/urls";

// 破棄されていない編集画面でのみ確認する。通常の401インターセプターは
// ログアウト・画面遷移するため、確認には同一オリジンの fetch を使う。
export function watchOfflineResume(
  activeAccount: () => string | undefined,
  refresh: () => Promise<void>,
  notify: (message: string) => void,
) {
  let hidden = document.hidden;
  let pending: AbortController | undefined;
  const cancel = () => {
    pending?.abort();
    pending = undefined;
  };
  const check = async (account: string) => {
    const controller = new AbortController();
    pending = controller;
    const current = () => pending === controller && activeAccount() === account && !document.hidden;
    const timer = window.setTimeout(() => controller.abort(), 10_000);
    const read = () =>
      fetch(authCheckUrl, {
        mode: "same-origin",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
    const report = (reason: string) => {
      if (current()) notify(`${reason} 未保存の内容を控えてから、アプリを開き直してください。`);
    };
    try {
      let response = await read();
      if (!current()) return;
      if (
        response.status === 401 &&
        (await response.json().catch(() => null))?.error === "token_expired"
      ) {
        if (!current()) return;
        await refresh();
        if (!current()) return;
        response = await read();
      }
      if (response.status === 403) report("端末内のセッションが切れました。");
      else if (response.status === 401) report("再ログインが必要です。");
      else if (!response.ok) report("端末内のサービスに接続できません。");
      else if ((await response.json()).id !== account) report("ログイン中の利用者が変わりました。");
    } catch {
      report("端末内の接続とログイン状態を確認できませんでした。");
    } finally {
      clearTimeout(timer);
      if (pending === controller) pending = undefined;
    }
  };
  const onVisibility = () => {
    if (document.hidden) {
      hidden = true;
      cancel();
    } else if (hidden) {
      hidden = false;
      const account = activeAccount();
      if (account) void check(account);
    }
  };
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    cancel();
  };
}
