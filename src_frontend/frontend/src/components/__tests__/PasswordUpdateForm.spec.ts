import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import UserPrivacySetting from "@/components/UserPrivacySetting.vue";
import { getUserInfoUrl, passkeysUrl, userPasswordUpdateUrl } from "@/router/urls";
import { useApplicationInitStore } from "@/stores/appInits";
import { useAuthStore } from "@/stores/auth";
import PasswordUpdateForm from "../../../../template-scripts/src/auth/PasswordUpdateForm.vue";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  verify: vi.fn(),
  supported: vi.fn(),
}));
vi.mock("@/axiosClient", () => ({ default: mocks }));
vi.mock("vue-router", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock(import("../../../../template-scripts/src/auth/passkey"), async (importOriginal) => ({
  ...(await importOriginal()),
  canUsePasskey: mocks.supported,
  authenticatePasskey: mocks.verify,
}));

enableAutoUnmount(afterEach);
const proof = { flow_id: "flow", credential: { id: "key" } };
const start = { flow_id: "flow", options: {} };
const accountInfo = {
  is_private: false,
  is_totp_enabled: false,
  password_login_allowed: true,
  has_verified_passkey: false,
};
beforeEach(() => {
  setActivePinia(createPinia());
  Object.assign(useApplicationInitStore().appInitData, {
    allowUserUpdatePassword: true,
    passkeyEnabled: true,
    passkeyOrigin: location.origin,
  });
  mocks.get.mockImplementation(async (url: string) => ({
    data: url === getUserInfoUrl ? accountInfo : { items: [{ id: "key", last_used_at: null }] },
  }));
  mocks.supported.mockReturnValue(true);
  mocks.verify.mockResolvedValue(proof);
  mocks.post.mockResolvedValue({ data: start });
});

async function openForm() {
  const wrapper = mount(UserPrivacySetting);
  await flushPromises();
  await wrapper.get(".setting-btn").trigger("click");
  await flushPromises();
  const form = wrapper.get("#content-update-password");
  await form.get("#new-password").setValue("new-password");
  await form.get("#check-password").setValue("new-password");
  return { wrapper, form };
}

describe("パスワード変更時の本人確認", () => {
  it("PC版では見出しの「閉じる」だけを小さくし、保存中は無効にする", async () => {
    const save = Promise.withResolvers<void>();
    mocks.post.mockResolvedValueOnce({ data: start }).mockReturnValueOnce(save.promise);
    const { form } = await openForm();
    const close = form.get<HTMLButtonElement>("header button[type=button]");
    expect(close.text()).toBe("閉じる");
    expect(close.classes()).toContain("compact-modal-close");
    expect(form.findAll(".compact-modal-close")).toHaveLength(1);
    expect(close.element.disabled).toBe(false);
    expect(form.get(".btn-zone").text()).toBe("更新");
    await form.trigger("submit");
    await flushPromises();
    expect(close.classes()).toContain("compact-modal-close");
    expect(close.element.disabled).toBe(true);
    save.resolve();
    await flushPromises();
  });

  it("モバイルでも「閉じる」だけを小さくする", async () => {
    const form = mount(PasswordUpdateForm, { props: { mobile: true, compactClose: true } });
    await flushPromises();
    expect(form.get("header button.compact-modal-close").text()).toBe("閉じる");
    expect(form.findAll(".compact-modal-close")).toHaveLength(1);
  });

  it("未使用の登録鍵でもパスキーを初期選択し、確認成功後にだけ新しいパスワードを送る", async () => {
    const { wrapper, form } = await openForm();
    expect(form.get<HTMLInputElement>('input[type="radio"]').element.checked).toBe(true);
    expect(form.find("#current-password").exists()).toBe(false);
    await form.trigger("submit");
    await flushPromises();
    expect(mocks.post).toHaveBeenCalledTimes(2);
    expect(mocks.post).toHaveBeenNthCalledWith(
      1,
      passkeysUrl + "/reauth/start",
      { action: "password_update" },
      expect.anything(),
    );
    expect(mocks.verify).toHaveBeenCalledWith(start, expect.any(AbortSignal));
    expect(mocks.post).toHaveBeenNthCalledWith(
      2,
      passkeysUrl + "/password-update",
      {
        new_password: "new-password",
        reauth: proof,
      },
      expect.objectContaining({ timeout: 30_000, signal: expect.any(AbortSignal) }),
    );
    expect(wrapper.find("#content-update-password").exists()).toBe(false);
    expect(wrapper.get(".reauthentication-content").text()).toContain("もう一度ログイン");
    expect(useAuthStore().isReauthenticationPending).toBe(true);
  });

  it("明示的にパスワードに切り替えた場合のみ従来のAPIに現在のパスワードを送る", async () => {
    const { form } = await openForm();
    const [key, password] = form.findAll('input[type="radio"]');
    await password.setValue();
    await form.get("#current-password").setValue("discard");
    await key.setValue();
    expect(form.find("#current-password").exists()).toBe(false);
    await password.setValue();
    expect(form.get<HTMLInputElement>("#current-password").element.value).toBe("");
    await form.get("#current-password").setValue("current");
    await form.trigger("submit");
    await flushPromises();
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.post).toHaveBeenCalledExactlyOnceWith(
      userPasswordUpdateUrl,
      {
        current_password: "current",
        new_password: "new-password",
      },
      expect.anything(),
    );
  });

  it("確認キャンセル時は更新せず、フォームで再試行できる", async () => {
    mocks.verify.mockRejectedValueOnce(new DOMException("cancel", "NotAllowedError"));
    const { wrapper, form } = await openForm();
    await form.trigger("submit");
    await flushPromises();
    expect(mocks.post).toHaveBeenCalledOnce();
    expect(useAuthStore().isReauthenticationPending).toBe(false);
    expect(wrapper.text()).toContain("本人確認が完了しませんでした");
    expect(form.find("#current-password").exists()).toBe(false);
    expect(form.get("button[type=submit]").attributes("disabled")).toBeUndefined();
  });

  it("新しいパスワードの確認が一致するまではパスキー認証を開始しない", async () => {
    const { wrapper, form } = await openForm();
    await form.get("#check-password").setValue("other-password");
    await form.trigger("submit");
    expect(wrapper.text()).toContain("パスワードが一致しません");
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("登録鍵の一覧取得時にセッション切れが確定したら、現在のパスワード入力に切り替えない", async () => {
    mocks.get
      .mockResolvedValueOnce({ data: { password_login_allowed: true } })
      .mockRejectedValueOnce({
        response: { status: 401, data: { error: "refresh_token_expired" } },
      });
    const wrapper = mount(UserPrivacySetting);
    await flushPromises();
    await wrapper.get(".setting-btn").trigger("click");
    await flushPromises();
    expect(wrapper.find("#content-update-password").exists()).toBe(false);
    expect(wrapper.get(".reauthentication-content").text()).toContain("再ログインが必要です");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each(["本人確認開始", "保存"])(
    "%sでセッションが切れたら自動再送せず再ログインを案内する",
    async (stage) => {
      if (stage === "保存") mocks.post.mockResolvedValueOnce({ data: start });
      mocks.post.mockRejectedValueOnce({
        response: { status: 401, data: { error: "token_expired" } },
      });
      const { wrapper, form } = await openForm();
      await form.trigger("submit");
      await flushPromises();

      expect(mocks.post).toHaveBeenCalledTimes(stage === "保存" ? 2 : 1);
      expect(mocks.verify).toHaveBeenCalledTimes(stage === "保存" ? 1 : 0);
      expect(wrapper.find("#content-update-password").exists()).toBe(false);
      const dialog = wrapper.get(".reauthentication-content");
      expect(dialog.text()).toContain("セッションの有効期限が切れました");
      expect(dialog.text()).not.toContain("再度試す");
      expect(useAuthStore().isReauthenticationPending).toBe(true);
    },
  );

  it.each([
    { code: "ERR_NETWORK" },
    { code: "ECONNABORTED" },
    { response: { status: 408 } },
    { response: { status: 502 } },
  ])("パスキーによる保存結果が不明なら失敗と断定せず、再送しない（%o）", async (error) => {
    mocks.post.mockResolvedValueOnce({ data: start }).mockRejectedValueOnce(error);
    const { wrapper, form } = await openForm();
    await form.trigger("submit");
    await flushPromises();

    expect(mocks.post).toHaveBeenCalledTimes(2);
    expect(wrapper.find("#content-update-password").exists()).toBe(false);
    const dialog = wrapper.get(".reauthentication-content");
    expect(dialog.text()).toContain("パスワードの更新結果を確認できませんでした");
    expect(dialog.text()).toContain("新しいパスワードでログイン");
    expect(dialog.text()).not.toContain("更新に失敗");
    expect(dialog.get("button").text()).toBe("ログイン画面へ");
  });

  it("本人確認開始時の通信断ならまだ保存していないので再試行できる", async () => {
    mocks.post.mockRejectedValueOnce({ code: "ERR_NETWORK" });
    const { wrapper, form } = await openForm();
    await form.trigger("submit");
    await flushPromises();
    expect(mocks.post).toHaveBeenCalledOnce();
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(wrapper.find(".reauthentication-content").exists()).toBe(false);
    expect(wrapper.text()).toContain("本人確認が完了しませんでした");
    expect(form.get("button[type=submit]").attributes("disabled")).toBeUndefined();
  });

  it("パスキーでの保存に失敗したら再ログイン待ちを解除し、自動再送しない", async () => {
    mocks.post
      .mockResolvedValueOnce({ data: start })
      .mockRejectedValueOnce({ response: { status: 429 } });
    const { wrapper, form } = await openForm();
    await form.trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("試行回数が上限に達しました");
    expect(useAuthStore().isReauthenticationPending).toBe(false);
    expect(form.find("#current-password").exists()).toBe(false);
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });

  it.each(["閉じる", "アカウント変更"])("%sの後の認証応答と二重送信を破棄する", async (action) => {
    let finish!: (result: typeof proof) => void;
    mocks.verify.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const { wrapper, form } = await openForm();
    await form.trigger("submit");
    await form.trigger("submit");
    await flushPromises();
    if (action === "閉じる") await form.get("header button[type=button]").trigger("click");
    else useAuthStore().identityEpoch++;
    finish(proof);
    await flushPromises();
    expect(wrapper.find("#content-update-password").exists()).toBe(false);
    expect(mocks.verify).toHaveBeenCalledOnce();
    expect(mocks.verify.mock.calls[0][1].aborted).toBe(true);
    expect(mocks.post).toHaveBeenCalledOnce();
    expect(useAuthStore().isReauthenticationPending).toBe(false);
  });

  it.each(["非対応", "未登録", "一覧の取得失敗"])(
    "%sなら現在のパスワードを使える",
    async (reason) => {
      if (reason === "非対応") mocks.supported.mockReturnValue(false);
      else
        mocks.get.mockImplementation(async (url: string) => {
          if (url === getUserInfoUrl) return { data: accountInfo };
          if (url === passkeysUrl && reason === "一覧の取得失敗") throw new Error("offline");
          return { data: { items: [] } };
        });
      const { form } = await openForm();
      expect(form.find('input[type="radio"]').exists()).toBe(false);
      expect(form.find("#current-password").exists()).toBe(true);
      expect(form.find('[role="alert"]').exists()).toBe(reason === "一覧の取得失敗");
      expect(mocks.post).not.toHaveBeenCalled();
    },
  );

  it("パスワードログイン禁止中は変更操作を表示しない", async () => {
    mocks.get.mockResolvedValueOnce({ data: { password_login_allowed: false } });
    const wrapper = mount(UserPrivacySetting);
    await flushPromises();
    expect(wrapper.get("#content-update-user").text()).not.toContain("パスワード変更");
  });
});
