type AccountInfo = {
  is_private?: unknown;
  is_totp_enabled?: unknown;
  password_login_allowed?: unknown;
};

export function initialAccountSettings() {
  return {
    isUserPrivate: undefined as boolean | undefined,
    isTotpAuth: undefined as boolean | undefined,
    passwordLoginAllowed: undefined as boolean | undefined,
    readingInfo: false,
    savingPrivacy: false,
  };
}

function confirmed(value: unknown) {
  return typeof value === "boolean" ? value : undefined;
}

// PC・モバイルで同じ取得・保存順序を使う。アカウント変更時と画面破棄時に reset を呼ぶ。
export function accountSettings(
  state: ReturnType<typeof initialAccountSettings>,
  load: () => Promise<{ data: AccountInfo }>,
  save: (isPrivate: boolean) => Promise<unknown>,
  notify: (message: string) => void,
) {
  let identity = 0;
  let latestRead = 0;
  let policyRevision = 0;

  function reset() {
    ++identity;
    ++latestRead;
    Object.assign(state, initialAccountSettings());
  }

  // パスキー管理画面で確認した許可状態を、それ以前に開始した取得で上書きしない。
  function setPasswordPolicy(allowed: boolean | undefined) {
    ++policyRevision;
    state.passwordLoginAllowed = confirmed(allowed);
  }

  async function readAccountInfo() {
    const id = ++latestRead;
    const policy = policyRevision;
    state.readingInfo = true;
    let data: AccountInfo | undefined;
    try {
      data = (await load()).data;
    } catch {
      // 通信失敗時にも、未確認の項目を公開・許可とみなさない。
    }
    if (id !== latestRead) return;
    state.isUserPrivate = confirmed(data?.is_private);
    state.isTotpAuth = confirmed(data?.is_totp_enabled);
    if (policy === policyRevision) {
      state.passwordLoginAllowed = confirmed(data?.password_login_allowed);
    }
    state.readingInfo = false;
  }

  async function togglePrivacy() {
    if (state.isUserPrivate === undefined || state.readingInfo || state.savingPrivacy) return;
    const owner = identity;
    const next = !state.isUserPrivate;
    state.savingPrivacy = true;
    try {
      await save(next);
    } catch {
      if (owner !== identity) return;
      state.isUserPrivate = undefined;
      await readAccountInfo();
      if (owner !== identity) return;
      notify(
        state.isUserPrivate === undefined
          ? "プライバシーモードを確認できませんでした。設定画面で再確認してください。"
          : "変更の応答を確認できなかったため、最新のプライバシー設定を取得しました。",
      );
      return;
    } finally {
      if (owner === identity) state.savingPrivacy = false;
    }
    if (owner !== identity) return;
    state.isUserPrivate = next;
    notify(
      next
        ? "プライバシーモードが ON になりました。他のユーザーはあなたのデータにアクセスできません。"
        : "プライバシーモードが OFF になりました。 他のユーザーにあなたの画像などをシェアすることができます。",
    );
  }

  return { reset, readAccountInfo, setPasswordPolicy, togglePrivacy };
}
