import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PasskeySettings from "../../../../template-scripts/src/auth/PasskeySettings.vue";
import { refreshSession } from "../../../../template-scripts/src/auth/tokenRotation";
import { getUserInfoUrl, passkeysUrl, passwordLoginUrl } from "@/router/urls";
import { useAuthStore } from "@/stores/auth";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  verify: vi.fn(),
  register: vi.fn(),
  rotatedRequest: vi.fn(),
}));

vi.mock("@/axiosClient", () => ({ default: mocks }));
vi.mock("@/stores/appInits", () => ({
  useApplicationInitStore: () => ({
    appInitData: { passkeyEnabled: true, passkeyOrigin: location.origin },
  }),
}));
vi.mock(import("../../../../template-scripts/src/auth/passkey"), async (importOriginal) => ({
  ...(await importOriginal()),
  canUsePasskey: () => true,
  authenticatePasskey: mocks.verify,
  registerPasskey: mocks.register,
}));

enableAutoUnmount(afterEach);
const headerClose = "header button.close-button";
const proof = { flow_id: "flow", credential: { id: "key" } };
let auth: ReturnType<typeof useAuthStore>;
beforeEach(() => {
  setActivePinia(createPinia());
  auth = useAuthStore();
  vi.spyOn(auth, "beginTokenRotation");
  vi.spyOn(auth, "endTokenRotation");
  mocks.verify.mockResolvedValue(proof);
  mocks.register.mockResolvedValue(proof);
  const send = async (url: string) => {
    if (auth.isTokenRotationPending) mocks.rotatedRequest(url);
    return { data: { flow_id: "flow", options: {} } };
  };
  mocks.post.mockImplementation(send);
  mocks.put.mockImplementation(send);
});

async function settings(allowed: boolean, count: number) {
  const items = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    label: "端末" + i,
    created_at: "2026-12-13T01:02:03Z",
    last_used_at: null,
  }));
  const info = {
    password_login_allowed: allowed,
    password_login_revision: 7,
    is_totp_enabled: true,
  };
  mocks.get.mockImplementation(async (url: string) => ({
    data: url === getUserInfoUrl ? info : { items, max_count: 5 },
  }));
  const wrapper = mount(PasskeySettings);
  await flushPromises();
  return wrapper;
}

function expectOnlyCompactClose(wrapper: VueWrapper) {
  expect(wrapper.get(headerClose).classes()).toContain("compact-modal-close");
  expect(wrapper.findAll(".compact-modal-close")).toHaveLength(1);
}

async function submitRegistration() {
  const wrapper = await settings(true, 1);
  await wrapper.get(".add-button").trigger("click");
  await wrapper.get('input[maxlength="64"]').setValue("通勤用");
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  return wrapper;
}

describe("共通のパスキー設定", () => {
  it("PC版の一覧では見出しの「閉じる」だけを小さくし、親のユーザー設定に戻る", async () => {
    const wrapper = await settings(true, 1);
    await wrapper.setProps({ compactClose: true });
    const close = wrapper.get(headerClose);
    expect(close.text()).toBe("閉じる");
    expectOnlyCompactClose(wrapper);
    expect(wrapper.find(".buttons").exists()).toBe(false);
    await close.trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("モバイルでも一覧と本人確認の「閉じる」だけを小さくする", async () => {
    const wrapper = await settings(true, 1);
    await wrapper.setProps({ mobile: true, compactClose: true });
    expectOnlyCompactClose(wrapper);
    await wrapper.get(".add-button").trigger("click");
    expectOnlyCompactClose(wrapper);
  });

  it.each([
    { action: "パスキーの追加", selector: ".add-button", allowed: true },
    { action: "パスキーの削除", selector: "li button", allowed: true },
    { action: "パスワードログインの禁止", selector: '[role="switch"]', allowed: true },
    { action: "パスワードログインの許可", selector: '[role="switch"]', allowed: false },
  ])("$action を「閉じる」と変更せずに一覧に戻る", async ({ selector, allowed }) => {
    const wrapper = await settings(allowed, 1);
    await wrapper.setProps({ compactClose: true });
    await wrapper.get(selector).trigger("click");
    const close = wrapper.get(headerClose);
    expect(close.text()).toBe("閉じる");
    expectOnlyCompactClose(wrapper);
    expect(wrapper.find("form .close-button").exists()).toBe(false);
    await close.trigger("click");
    expect(wrapper.find("form").exists()).toBe(false);
    expectOnlyCompactClose(wrapper);
    expect(wrapper.get("li").text()).toContain("端末0");
    expect(wrapper.get('[role="switch"]').attributes("aria-checked")).toBe(String(allowed));
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(wrapper.emitted("message")).toBeUndefined();
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("登録上限に達すると一覧の「追加」を無効にする", async () => {
    const wrapper = await settings(true, 5);
    const add = wrapper.get(".add-button");
    expect(add.text()).toBe("追加");
    expect(add.attributes("disabled")).toBeDefined();
    await add.trigger("click");
    expect(wrapper.find("form").exists()).toBe(false);
  });

  it("最初の登録では現在のパスワードと有効な形式の確認コードを求める", async () => {
    const wrapper = await settings(true, 0);
    expect(wrapper.get('[role="switch"]').attributes("disabled")).toBeDefined();
    await wrapper.get(".row button").trigger("click");
    await wrapper.get('input[type="text"][maxlength="64"]').setValue(" 通勤用 ");
    await wrapper.get('input[type="password"]').setValue("test-password");
    await wrapper.get("form").trigger("submit");
    expect(mocks.post).not.toHaveBeenCalled();
    expect(wrapper.get('[role="alert"]').text()).toContain("確認コードを入力してください");
    expect(wrapper.emitted("message")).toBeUndefined();
    await wrapper.get('[autocomplete="one-time-code"]').setValue("000123");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(mocks.post).toHaveBeenNthCalledWith(
      1,
      passkeysUrl + "/register/start",
      {
        label: "通勤用",
        reauth: { current_password: "test-password", totp_token: "000123" },
      },
      expect.anything(),
    );
    expect(mocks.post).toHaveBeenNthCalledWith(
      2,
      passkeysUrl + "/register/finish",
      proof,
      expect.anything(),
    );
    expect(auth.beginTokenRotation).toHaveBeenCalledAfter(mocks.register);
    expect(mocks.rotatedRequest).toHaveBeenCalledExactlyOnceWith(passkeysUrl + "/register/finish");
    expect(auth.endTokenRotation).toHaveBeenCalledOnce();
    expect(auth.isTokenRotationPending).toBe(false);
    expect(wrapper.emitted("message")).toEqual([["パスキーを追加しました。"]]);
    expect(wrapper.text()).not.toContain("パスキーを追加しました。");
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });

  describe.each(["作成前", "作成中"])("鍵の%sに認証更新が始まった場合", (timing) => {
    it.each(["成功", "失敗", "時間切れ", "閉じる", "利用者変更", "画面終了"])(
      "先行更新を待ち、作成と登録確定を区別する (%s)",
      async (outcome) => {
        auth.setAccount("first");
        const refresh = Promise.withResolvers<void>();
        const credential = Promise.withResolvers<typeof proof>();
        const startRefresh = () =>
          refreshSession(auth, () => refresh.promise).then(
            () => true,
            () => false,
          );
        const before = timing === "作成前";
        if (!before) mocks.register.mockReturnValueOnce(credential.promise);
        if (outcome === "時間切れ") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        let pending: Promise<boolean> | undefined;
        try {
          if (before) pending = startRefresh();
          const wrapper = await submitRegistration();
          expect(auth.isTokenRotationPending).toBe(false);
          expect(mocks.post.mock.calls.map(([url]) => url)).toEqual([
            passkeysUrl + "/reauth/start",
            passkeysUrl + "/register/start",
          ]);
          expect(mocks.register).toHaveBeenCalledTimes(before ? 0 : 1);
          if (!before) {
            pending = startRefresh();
            credential.resolve(proof);
            await flushPromises();
            expect(auth.isTokenRotationPending).toBe(true);
          }
          expect(wrapper.text()).toContain("認証更新中");
          await wrapper.get("form").trigger("submit");
          if (outcome === "閉じる") await wrapper.get(headerClose).trigger("click");
          if (outcome === "利用者変更") auth.setAccount("second");
          if (outcome === "画面終了") wrapper.unmount();
          if (outcome === "時間切れ") await vi.advanceTimersByTimeAsync(10_000);
          if (outcome === "失敗") refresh.reject({ response: { status: 401 } });
          else refresh.resolve();
          const resumed = await pending;
          await flushPromises();
          const success = outcome === "成功";
          expect(resumed).toBe(before && outcome !== "失敗" && outcome !== "利用者変更");
          expect(auth.isTokenRotationPending).toBe(false);
          expect(mocks.register).toHaveBeenCalledTimes(before && !success ? 0 : 1);
          expect(mocks.post).toHaveBeenCalledTimes(success ? 3 : 2);
          if (success) {
            expect(mocks.rotatedRequest).toHaveBeenCalledExactlyOnceWith(
              passkeysUrl + "/register/finish",
            );
            expect(wrapper.emitted("message")).toEqual([["パスキーを追加しました。"]]);
          } else if (
            ["利用者変更", "画面終了"].includes(outcome) ||
            (before && outcome === "閉じる")
          ) {
            expect(wrapper.emitted("message")).toBeUndefined();
          } else {
            const notice = "このサービスへの登録は完了していません";
            expect(wrapper.emitted("message")).toEqual([
              [before ? expect.not.stringContaining(notice) : expect.stringContaining(notice)],
            ]);
          }
        } finally {
          credential.resolve(proof);
          refresh.resolve();
          await pending;
          vi.useRealTimers();
        }
      },
    );
  });

  it("閉じた操作の登録開始応答が後から届いても、新しい操作で鍵を作成しない", async () => {
    const start = Promise.withResolvers<{ data: unknown }>();
    mocks.post.mockResolvedValueOnce({ data: {} }).mockReturnValueOnce(start.promise);
    const wrapper = await submitRegistration();
    await wrapper.get(headerClose).trigger("click");
    await wrapper.get(".add-button").trigger("click");
    start.resolve({ data: {} });
    await flushPromises();
    expect(mocks.register).not.toHaveBeenCalled();
    expect(wrapper.get('button[type="submit"]').attributes("disabled")).toBeUndefined();
    expect(wrapper.emitted("message")).toBeUndefined();
  });

  it("登録確定の応答が途絶えた場合は未登録と断定せず一覧を再取得する", async () => {
    const finish = Promise.withResolvers<void>();
    mocks.post
      .mockResolvedValueOnce({ data: {} })
      .mockResolvedValueOnce({ data: {} })
      .mockReturnValueOnce(finish.promise);
    const wrapper = await submitRegistration();
    await wrapper.setProps({ compactClose: true });
    expectOnlyCompactClose(wrapper);
    expect(wrapper.get(headerClose).attributes("disabled")).toBeDefined();
    await wrapper.get("form").trigger("submit");
    finish.reject(new Error("offline"));
    await flushPromises();
    expect(mocks.register).toHaveBeenCalledOnce();
    expect(mocks.post).toHaveBeenCalledTimes(3);
    expect(mocks.post).toHaveBeenLastCalledWith(
      passkeysUrl + "/register/finish",
      proof,
      expect.anything(),
    );
    expect(mocks.get).toHaveBeenCalledTimes(4);
    expect(wrapper.emitted("message")).toEqual([
      ["操作の結果を確認できませんでした。最新の登録状況を確認してください。"],
    ]);
  });

  it.each([
    { allowed: false, from: "禁止", to: "許可" },
    { allowed: true, from: "許可", to: "禁止" },
  ])("再認証と保存後にトグルを「$from」から「$to」に切り替える", async ({ allowed, from, to }) => {
    const wrapper = await settings(allowed, 1);
    const toggle = () => wrapper.get('[role="switch"]');
    expect(toggle().text()).toBe(from);
    expect(toggle().attributes("aria-checked")).toBe(String(allowed));
    expect(wrapper.get("li button").element.hasAttribute("disabled")).toBe(!allowed);
    await toggle().trigger("click");
    expect(wrapper.get("h2").text()).toBe("パスワードログインを" + to);
    expect(wrapper.find('input[type="password"]').exists()).toBe(false);
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
    expect(wrapper.emitted("policy")).toEqual([[allowed]]);
    mocks.get.mockResolvedValueOnce({
      data: { password_login_allowed: !allowed, password_login_revision: 8, is_totp_enabled: true },
    });
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(mocks.verify).toHaveBeenCalledOnce();
    expect(mocks.post).toHaveBeenCalledWith(
      passkeysUrl + "/reauth/start",
      {
        action: "password_login",
        allowed: !allowed,
        expected_revision: 7,
      },
      expect.anything(),
    );
    expect(mocks.put).toHaveBeenCalledWith(
      passwordLoginUrl,
      {
        allowed: !allowed,
        expected_revision: 7,
        reauth: proof,
      },
      expect.anything(),
    );
    expect(auth.beginTokenRotation).toHaveBeenCalledAfter(mocks.verify);
    expect(mocks.rotatedRequest).toHaveBeenCalledExactlyOnceWith(passwordLoginUrl);
    expect(auth.beginTokenRotation).toHaveBeenCalledOnce();
    expect(auth.endTokenRotation).toHaveBeenCalledOnce();
    expect(auth.isTokenRotationPending).toBe(false);
    expect(toggle().text()).toBe(to);
    expect(toggle().attributes("aria-checked")).toBe(String(!allowed));
    expect(wrapper.emitted("policy")).toEqual([[allowed], [undefined], [!allowed]]);
    expect(wrapper.emitted("message")).toEqual([[`パスワードログインを${to}しました。`]]);
  });

  it("許可設定の変更後に再取得できなければ、親画面には変更前の許可を残さない", async () => {
    const wrapper = await settings(true, 1);
    await wrapper.get('[role="switch"]').trigger("click");
    mocks.get.mockRejectedValueOnce(new Error("offline"));
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(mocks.put).toHaveBeenCalledOnce();
    expect(wrapper.emitted("policy")).toEqual([[true], [undefined]]);
    expect(wrapper.get(".buttons button").text()).toBe("再読み込み");
  });

  it("認証をキャンセルした場合は変更もパスワード送信も行わない", async () => {
    mocks.verify.mockRejectedValueOnce(new DOMException("cancelled", "NotAllowedError"));
    const wrapper = await settings(true, 1);
    await wrapper.get('[role="switch"]').trigger("click");
    expect(wrapper.text()).toContain("ShareCli");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(mocks.post).toHaveBeenCalledOnce();
    expect(mocks.put).not.toHaveBeenCalled();
    expect(auth.beginTokenRotation).not.toHaveBeenCalled();
    expect(wrapper.emitted("message")).toEqual([
      [expect.stringContaining("認証が完了しませんでした")],
    ]);
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    await wrapper.get(headerClose).trigger("click");
    expect(wrapper.get('[role="switch"]').attributes("aria-checked")).toBe("true");
    expect(wrapper.get('[role="switch"]').text()).toBe("許可");
  });

  it.each(["成功", "失敗", "時間切れ", "利用者変更", "画面終了", "閉じる"])(
    "本人確認後に先行する更新を待ち、成功時だけ一度保存する (%s)",
    async (outcome) => {
      auth.setAccount("first");
      const wrapper = await settings(true, 1);
      const refresh = Promise.withResolvers<void>();
      const pending = refreshSession(auth, () => refresh.promise).catch(() => {});
      await wrapper.get('[role="switch"]').trigger("click");
      if (outcome === "時間切れ") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        await wrapper.get("form").trigger("submit");
        await flushPromises();
        await wrapper.get("form").trigger("submit");
        expect(mocks.verify).toHaveBeenCalledOnce();
        expect(auth.isTokenRotationPending).toBe(true);
        expect(mocks.put).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain("認証更新中");
        if (outcome === "閉じる") {
          await wrapper.get(headerClose).trigger("click");
          await flushPromises();
          expect(wrapper.find("form").exists()).toBe(false);
          expect(auth.isTokenRotationPending).toBe(false);
        }
        if (outcome === "利用者変更") {
          auth.setAccount("second");
          auth.beginTokenRotation();
        }
        if (outcome === "画面終了") wrapper.unmount();
        if (outcome === "時間切れ") await vi.advanceTimersByTimeAsync(10_000);
        if (outcome === "失敗") refresh.reject({ response: { status: 401 } });
        else refresh.resolve();
        await pending;
        await flushPromises();
        expect(auth.isTokenRotationPending).toBe(outcome === "利用者変更");
        if (outcome === "成功") {
          expect(mocks.put).toHaveBeenCalledOnce();
          expect(mocks.put.mock.calls[0][2].timeout).toBeGreaterThan(0);
          expect(mocks.get).toHaveBeenCalledTimes(4);
        } else {
          expect(mocks.put).not.toHaveBeenCalled();
          expect(mocks.get).toHaveBeenCalledTimes(2);
          if (outcome === "失敗" || outcome === "時間切れ") {
            expect(wrapper.emitted("message")).toEqual([[expect.stringContaining("送信")]]);
          } else expect(wrapper.emitted("message")).toBeUndefined();
        }
      } finally {
        refresh.resolve();
        await pending;
        vi.useRealTimers();
      }
    },
  );

  it("禁止中に別の鍵で再認証して指定した鍵を削除する", async () => {
    const wrapper = await settings(false, 2);
    await wrapper.get("li button").trigger("click");
    expect(wrapper.text()).toContain("残すパスキー");
    expect(wrapper.find('input[type="password"]').exists()).toBe(false);
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(mocks.post).toHaveBeenNthCalledWith(
      1,
      passkeysUrl + "/reauth/start",
      { action: "remove", id: "0" },
      expect.anything(),
    );
    expect(mocks.post).toHaveBeenNthCalledWith(
      2,
      passkeysUrl + "/remove",
      { id: "0", reauth: proof },
      expect.anything(),
    );
    expect(auth.beginTokenRotation).toHaveBeenCalledAfter(mocks.verify);
    expect(mocks.rotatedRequest).toHaveBeenCalledExactlyOnceWith(passkeysUrl + "/remove");
    expect(auth.endTokenRotation).toHaveBeenCalledOnce();
    expect(auth.isTokenRotationPending).toBe(false);
    expect(wrapper.emitted("message")).toEqual([["パスキーを削除しました。"]]);
    expect(wrapper.emitted("close")).toBeUndefined();
  });

  it("登録時のパスワードとTOTPの認証失敗では次のコードを案内し、再送しない", async () => {
    const wrapper = await settings(true, 0);
    mocks.post.mockRejectedValueOnce({ response: { status: 401 } });
    await wrapper.get(".row button").trigger("click");
    await wrapper.get('input[type="text"][maxlength="64"]').setValue("通勤用");
    await wrapper.get('input[type="password"]').setValue("test-password");
    const code = wrapper.get<HTMLInputElement>('[autocomplete="one-time-code"]');
    await code.setValue("000123");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.emitted("message")).toEqual([[expect.stringContaining("次のコード")]]);
    expect(code.element.value).toBe("");
    expect(mocks.post).toHaveBeenCalledOnce();
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it.each([
    {
      error: { response: { status: 401 } },
      message: "本人確認ができませんでした。入力内容を確認し、もう一度お試しください。",
    },
    { error: { response: { status: 409 } }, message: "登録状況を確認" },
    { error: { response: { status: 429, headers: { "retry-after": "30" } } }, message: "あと30秒" },
    { error: { response: { status: 504 } }, message: "操作の結果を確認できませんでした" },
    { error: new Error("offline"), message: "操作の結果を確認できませんでした" },
  ])("保存失敗時は抑止を解除し、再送せずに一覧へ戻る ($message)", async ({ error, message }) => {
    const wrapper = await settings(true, 1);
    mocks.put.mockRejectedValueOnce(error);
    await wrapper.get('[role="switch"]').trigger("click");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(mocks.put).toHaveBeenCalledOnce();
    expect(auth.endTokenRotation).toHaveBeenCalledOnce();
    expect(auth.isTokenRotationPending).toBe(false);
    expect(wrapper.emitted("message")).toEqual([[expect.stringContaining(message)]]);
    expect(wrapper.get('[role="switch"]').attributes("aria-checked")).toBe("true");
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });

  it.each(["画面を閉じる", "アカウント変更"])(
    "保存中の中断で旧操作の結果を破棄する (%s)",
    async (action) => {
      auth.setAccount("first");
      const wrapper = await settings(true, 1);
      let finish!: () => void;
      mocks.put.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      );
      await wrapper.get('[role="switch"]').trigger("click");
      await wrapper.get("form").trigger("submit");
      await flushPromises();
      expect(auth.isTokenRotationPending).toBe(true);
      const signal: AbortSignal = mocks.put.mock.calls[0][2].signal;
      if (action === "画面を閉じる") {
        wrapper.unmount();
      } else {
        auth.setAccount("second");
        expect(auth.isTokenRotationPending).toBe(false);
        auth.beginTokenRotation();
      }
      expect(signal.aborted).toBe(true);
      finish();
      await flushPromises();
      expect(auth.isTokenRotationPending).toBe(action === "アカウント変更");
      expect(mocks.get).toHaveBeenCalledTimes(2);
      expect(wrapper.emitted("message")).toBeUndefined();
    },
  );

  it("削除後に一覧を取得できない場合は両方の結果を一度に通知し、再読み込みできる", async () => {
    const wrapper = await settings(false, 2);
    await wrapper.setProps({ compactClose: true });
    expectOnlyCompactClose(wrapper);
    mocks.get.mockRejectedValueOnce(new Error("offline"));
    await wrapper.get("li button").trigger("click");
    expectOnlyCompactClose(wrapper);
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.emitted("message")).toEqual([
      ["パスキーを削除しました。ログイン設定を取得できませんでした。再読み込みしてください。"],
    ]);
    const retry = wrapper.get(".buttons button");
    expect(retry.text()).toBe("再読み込み");
    expect(wrapper.get(headerClose).text()).toBe("閉じる");
    expectOnlyCompactClose(wrapper);
    await retry.trigger("click");
    await flushPromises();
    expectOnlyCompactClose(wrapper);
    expect(wrapper.find('[role="switch"]').exists()).toBe(true);
    expect(wrapper.emitted("message")).toHaveLength(1);
  });
});
