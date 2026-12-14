import { markTokenRotationError } from "./authErrors";

interface Session {
  identityEpoch: number;
  accountId: string;
  isReauthenticationPending: boolean;
  isTokenRotationPending: boolean;
  beginTokenRotation(): void;
  endTokenRotation(): void;
}

interface Refresh {
  epoch: number;
  promise: Promise<unknown>;
  rotation: number;
}

interface Operation {
  signal?: AbortSignal;
  isCurrent?: () => boolean;
}

// PC・モバイルそれぞれのアプリで、地図からの更新とAxiosの自動更新を共用する。
let refreshing: Refresh | undefined;
export const authRequestTimeout = 30_000;

function interrupted() {
  const error = new Error("Authentication update interrupted");
  markTokenRotationError(error);
  return error;
}

export async function refreshSession(auth: Session, send: () => Promise<unknown>): Promise<void> {
  const epoch = auth.identityEpoch;
  if (auth.isTokenRotationPending || auth.isReauthenticationPending) throw interrupted();
  if (!refreshing || refreshing.epoch !== epoch) {
    refreshing = { epoch, promise: send(), rotation: 0 };
  }
  const attempt = refreshing;
  const rotation = attempt.rotation;
  const stopped = () =>
    attempt.rotation !== rotation ||
    auth.identityEpoch !== epoch ||
    auth.isTokenRotationPending ||
    auth.isReauthenticationPending;
  try {
    await attempt.promise;
  } catch (reason) {
    if (stopped()) throw interrupted();
    throw reason;
  } finally {
    if (refreshing === attempt) refreshing = undefined;
  }
  // 保存が更新を待ち始めた後は、更新自体が成功しても元の通信を再送しない。
  if (stopped()) throw interrupted();
}

export class TokenRotationBlocked extends Error {
  constructor(message = "設定を送信できませんでした。画面を開き直してお試しください。") {
    super(message);
  }
}

// 呼び出し元だけの中断や時間切れで、他の通信が共有する認証更新は中断しない。
async function waitForRefresh(attempt: Refresh, signal?: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop!: () => void;
  try {
    await Promise.race([
      attempt.promise,
      new Promise<never>((_, reject) => {
        stop = () => reject(new TokenRotationBlocked());
        timer = setTimeout(stop, 10_000);
        signal?.addEventListener("abort", stop, { once: true });
      }),
    ]);
  } catch (reason) {
    if (reason instanceof TokenRotationBlocked) throw reason;
    throw new TokenRotationBlocked(
      "認証を更新できなかったため設定を送信していません。再度ログインしてください。",
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

function operationGuard(auth: Session, { signal, isCurrent }: Operation) {
  const { identityEpoch, accountId } = auth;
  return () =>
    !signal?.aborted &&
    !auth.isReauthenticationPending &&
    auth.identityEpoch === identityEpoch &&
    auth.accountId === accountId &&
    (isCurrent?.() ?? true);
}

// 端末での鍵作成前は既に始まった更新だけを待つ。通常通信の再送は抑止しない。
export async function waitForPendingRefresh(auth: Session, options: Operation = {}): Promise<void> {
  const valid = operationGuard(auth, options);
  if (auth.isTokenRotationPending || !valid()) throw new TokenRotationBlocked();
  const attempt = refreshing;
  if (!attempt) return;
  if (attempt.epoch !== auth.identityEpoch) throw new TokenRotationBlocked();
  const rotation = attempt.rotation;
  await waitForRefresh(attempt, options.signal);
  if (attempt.rotation !== rotation || auth.isTokenRotationPending || !valid()) {
    throw new TokenRotationBlocked();
  }
}

// 応答時にブラウザーがCookieを上書きするため、直前の更新の完了を待ってから保存する。
export async function withTokenRotation<T>(
  auth: Session,
  save: (timeout: number) => Promise<T>,
  options: Operation = {},
): Promise<T> {
  const { identityEpoch } = auth;
  const valid = operationGuard(auth, options);
  if (auth.isTokenRotationPending || !valid()) throw new TokenRotationBlocked();

  auth.beginTokenRotation();
  try {
    if (refreshing) {
      if (refreshing.epoch !== identityEpoch) throw new TokenRotationBlocked();
      // それまでの参加者だけを中断する。中止後の新しい参加者は同じ更新を利用できる。
      ++refreshing.rotation;
      await waitForRefresh(refreshing, options.signal);
    }
    if (!valid()) throw new TokenRotationBlocked();
    return await save(authRequestTimeout);
  } finally {
    if (auth.identityEpoch === identityEpoch) auth.endTokenRotation();
  }
}
