import { authRateLimitMessage } from "./authErrors";

// PC・モバイル・管理画面で共通のブラウザ側WebAuthn処理。
// 有効なオリジンや署名、本人確認フラグの最終判定はサーバーで行う。
export function canUsePasskey(
  enabled: boolean | undefined,
  origin: string | null | undefined,
): boolean {
  return (
    enabled === true &&
    window.isSecureContext === true &&
    origin === window.location.origin &&
    typeof PublicKeyCredential !== "undefined" &&
    typeof navigator.credentials?.create === "function" &&
    typeof navigator.credentials?.get === "function" &&
    typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function" &&
    typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function" &&
    typeof PublicKeyCredential.prototype.toJSON === "function"
  );
}

interface Start<T> {
  flow_id: string;
  options: T;
}

function result(flowId: string, key: Credential | null) {
  if (!(key instanceof PublicKeyCredential)) {
    throw new DOMException("WebAuthn did not return a public key credential", "NotAllowedError");
  }
  return { flow_id: flowId, credential: key.toJSON() };
}

export async function authenticatePasskey(
  start: Start<PublicKeyCredentialRequestOptionsJSON>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(start.options);
  const key = await navigator.credentials.get({ publicKey, signal });
  signal?.throwIfAborted();
  return result(start.flow_id, key);
}

export async function registerPasskey(
  start: Start<PublicKeyCredentialCreationOptionsJSON>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(start.options);
  const key = await navigator.credentials.create({ publicKey, signal });
  signal?.throwIfAborted();
  return result(start.flow_id, key);
}

export function passkeyErrorMessage(
  error: unknown,
  fallback = "認証が完了しませんでした。再試行するか、利用可能な別の方法でログインしてください。",
): string {
  const failure = error as { response?: { status?: number }; name?: string } | null;
  const limited = authRateLimitMessage(error);
  if (limited) return limited;
  switch (failure?.response?.status) {
    case 409:
      return "登録状況を確認し、もう一度お試しください。";
    case 403:
      return "この操作は許可されていません。接続先と権限を確認してください。";
  }
  switch (failure?.name) {
    case "InvalidStateError":
      return "このパスキーはすでに登録されています。";
    case "NotSupportedError":
    case "SecurityError":
      return "この環境ではパスキーを利用できません。接続先とブラウザを確認してください。";
    default:
      return fallback;
  }
}
