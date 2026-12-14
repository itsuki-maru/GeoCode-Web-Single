interface AuthError {
  response?: {
    status?: number;
    data?: { error?: string };
    headers?: Record<string, unknown>;
  };
}

export const nextCodeHint = "使用済みの確認コードは使えません。次のコードでお試しください。";

// 画面側の catch が実行される前に Cookie 更新が終わっても、競合した401だけを識別する。
const tokenRotationErrors = new WeakSet<object>();

export function markTokenRotationError(error: object): void {
  tokenRotationErrors.add(error);
}

export function isTokenRotationError(error: unknown): boolean {
  return typeof error === "object" && error !== null && tokenRotationErrors.has(error);
}

// 期限切れでも、認証情報の再送やチャレンジの再発行は利用者の操作を待つ。
export function isAuthSubmission(config?: { method?: string; url?: string }): boolean {
  if (config?.method === "get") return false;
  const path = config?.url?.split("?")[0] ?? "";
  return (
    /\/account\/(?:token$|totp\/|passkeys\/|password-login$|password-update$)/.test(path) ||
    /\/admin\/users\/[^/]+\/(?:password-login|passkeys\/revoke-all)$/.test(path)
  );
}

export function authRateLimitMessage(error: unknown, login = false): string | undefined {
  const response = (error as AuthError | null)?.response;
  if (response?.status !== 429) return;
  const headers = response.headers;
  const raw = headers?.["retry-after"] ?? headers?.["Retry-After"];
  const seconds = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  let wait = "時間をおいて";
  if (Number.isSafeInteger(seconds) && seconds > 0) {
    const duration = seconds < 60 ? `${seconds}秒` : `${Math.ceil(seconds / 60)}分`;
    wait = `あと${duration}ほど待ってから`;
  }
  const action = login ? "再度ログインしてください。" : "再度お試しください。";
  return `試行回数が上限に達しました。${wait}${action}`;
}

export function passwordLoginError(error: unknown): string {
  const limited = authRateLimitMessage(error, true);
  if (limited) return limited;
  const response = (error as AuthError | null)?.response;
  if (!response || (response.status && response.status >= 500)) {
    return "通信に失敗しました。接続を確認してください。";
  }
  switch (response.data?.error) {
    case "unauthorized error: LockedAccount":
      return "アカウントがロックされています。";
    case "unauthorized error: PleaseWait":
      return "複数回の間違いにより、時間制限が設定されています。";
    case "unauthorized error: UnauthorizedPleaseWait":
      return "複数回の間違いがあったため、時間をおいてから再度ログインしてください。";
    case "unauthorized error: Locked":
      return "複数回の失敗により、アカウントがロックされました。管理者に連絡してください。";
    default:
      return "パスワードかユーザー名が間違っています。";
  }
}

export function totpLoginError(error: unknown) {
  const limited = authRateLimitMessage(error, true);
  if (limited) return { message: limited, discardChallenge: true };
  const response = (error as AuthError | null)?.response;
  if (!response || (response.status && response.status >= 500)) {
    return {
      message: "認証結果を確認できませんでした。接続を確認し、再度ログインしてください。",
      discardChallenge: true,
    };
  }
  switch (response.data?.error) {
    case "unauthorized error: Time Over.":
      return {
        message: "時間切れとなりました。再度ログインしてください。",
        discardChallenge: true,
      };
    case "unauthorized error: NoBasicAuth":
      return { message: "不正な操作です。", discardChallenge: true };
    default:
      return { message: "認証できませんでした。" + nextCodeHint, discardChallenge: false };
  }
}

export function totpSettingError(error: unknown): string {
  const limited = authRateLimitMessage(error);
  if (limited) return limited;
  const response = (error as AuthError | null)?.response;
  if (response?.status === 401) {
    const code = response.data?.error;
    if (code === "token_expired" || code === "refresh_token_expired") {
      return "セッションの有効期限が切れました。再度ログインしてください。";
    }
    return "認証できませんでした。" + nextCodeHint;
  }
  return "2段階認証の設定を確認できませんでした。設定画面を開き直してご確認ください。";
}
