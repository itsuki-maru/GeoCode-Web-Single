import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

const testState = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  routerReplace: vi.fn(),
}));

import UserPrivacySetting from "@/components/UserPrivacySetting.vue";
import MapToolbar from "@/components/map/MapToolbar.vue";
import { useApplicationInitStore } from "@/stores/appInits";
import { useAuthStore } from "@/stores/auth";
import { userPasswordUpdateUrl } from "@/router/urls";

vi.mock("@/axiosClient", () => ({
  default: {
    get: testState.apiGet,
    post: testState.apiPost,
    put: vi.fn().mockResolvedValue({ data: {} }),
  },
}));

vi.mock("qrcode", () => ({
  default: { toCanvas: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock("vue-router", () => ({
  useRouter: () => ({ replace: testState.routerReplace }),
}));

describe("ユーザー設定の認証境界", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    testState.apiGet.mockReset().mockResolvedValue({
      data: { is_private: false, is_totp_enabled: false, password_login_allowed: true },
    });
    testState.apiPost.mockReset().mockResolvedValue({ data: {} });
    testState.routerReplace.mockReset().mockResolvedValue(undefined);
  });

  it("2段階認証の有効化中だけトークン再発行状態にする", async () => {
    let completeVerification!: (value: { data: Record<string, never> }) => void;
    const pendingVerification = new Promise<{ data: Record<string, never> }>((resolve) => {
      completeVerification = resolve;
    });
    testState.apiPost
      .mockResolvedValueOnce({
        data: { otpauth_url: "otpauth://totp/test", secret_base32: "TESTSECRET" },
      })
      .mockReturnValueOnce(pendingVerification);
    const authStore = useAuthStore();
    const wrapper = mount(UserPrivacySetting, { attachTo: document.body });
    await flushPromises();

    await wrapper
      .get('[title="アカウントの2段階認証設定を切り替えます。"] .switch')
      .trigger("click");
    await flushPromises();
    await wrapper.get(".post-code-input").setValue("123456");
    void wrapper.get(".post-code-btn").trigger("click");

    expect(authStore.isTokenRotationPending).toBe(true);
    completeVerification({ data: {} });
    await flushPromises();

    expect(authStore.isTokenRotationPending).toBe(false);
    expect(wrapper.text()).toContain("二段階認証が有効になりました。");
    expect(wrapper.text()).toContain("2段階認証：ON");
    wrapper.unmount();
  });

  it("2段階認証の無効化中だけトークン再発行状態にする", async () => {
    testState.apiGet.mockResolvedValueOnce({
      data: { is_private: false, is_totp_enabled: true, password_login_allowed: true },
    });
    let completeDisable!: (value: { data: Record<string, never> }) => void;
    const pendingDisable = new Promise<{ data: Record<string, never> }>((resolve) => {
      completeDisable = resolve;
    });
    testState.apiPost.mockReturnValueOnce(pendingDisable);
    const authStore = useAuthStore();
    const wrapper = mount(UserPrivacySetting);
    await flushPromises();

    await wrapper
      .get('[title="アカウントの2段階認証設定を切り替えます。"] .switch')
      .trigger("click");
    await wrapper.get(".totp-disable-input").setValue("123456");
    void wrapper.get("#content-disable-totp form").trigger("submit");

    expect(authStore.isTokenRotationPending).toBe(true);
    completeDisable({ data: {} });
    await flushPromises();

    expect(authStore.isTokenRotationPending).toBe(false);
    expect(wrapper.text()).toContain("2段階認証を無効化しました。");
    expect(wrapper.text()).toContain("2段階認証：OFF");
  });

  async function submitPasswordChange() {
    useApplicationInitStore().appInitData.allowUserUpdatePassword = true;
    const wrapper = mount(UserPrivacySetting);
    await flushPromises();

    await wrapper.get(".setting-btn").trigger("click");
    await wrapper.get("#current-password").setValue("current-password");
    await wrapper.get("#new-password").setValue("new-password");
    await wrapper.get("#check-password").setValue("new-password");
    await wrapper.get("#content-update-password").trigger("submit");
    await flushPromises();
    return wrapper;
  }

  it.each([
    {
      result: "成功",
      error: undefined,
      messages: [
        "パスワードを変更しました。セキュリティ保護のため、もう一度ログインしてください。",
      ],
    },
    {
      result: "タイムアウト",
      error: { code: "ECONNABORTED" },
      messages: ["パスワードの更新結果を確認できませんでした", "新しいパスワード"],
    },
    {
      result: "セッション期限切れ",
      error: { response: { status: 401, data: { error: "token_expired" } } },
      messages: ["セッションの有効期限が切れました"],
    },
  ])(
    "パスワード変更の$resultを案内し、確認後にログイン画面へ移動する",
    async ({ error, messages }) => {
      if (error) testState.apiPost.mockRejectedValueOnce(error);
      const wrapper = await submitPasswordChange();
      const authStore = useAuthStore();
      expect(authStore.isReauthenticationPending).toBe(true);
      expect(testState.routerReplace).not.toHaveBeenCalled();
      expect(wrapper.find("#content-update-password").exists()).toBe(false);
      expect(wrapper.find('input[type="password"]').exists()).toBe(false);
      const dialog = wrapper.get(".reauthentication-content");
      for (const message of messages) expect(dialog.text()).toContain(message);
      expect(dialog.get("button").text()).toBe("ログイン画面へ");

      await dialog.get("button").trigger("click");
      expect(authStore.isAuthenticated).toBe(false);
      expect(authStore.isReauthenticationPending).toBe(false);
      expect(testState.routerReplace).toHaveBeenCalledWith("/account/login");
      expect(testState.apiPost).toHaveBeenCalledExactlyOnceWith(
        userPasswordUpdateUrl,
        { current_password: "current-password", new_password: "new-password" },
        expect.objectContaining({ timeout: 30_000 }),
      );
    },
  );

  it("パスワード変更の回数制限は待機を案内し、再ログインも再送も行わない", async () => {
    testState.apiPost.mockRejectedValueOnce({
      response: { status: 429, headers: { "retry-after": "180" } },
    });
    const wrapper = await submitPasswordChange();
    expect(wrapper.text()).toContain("あと3分ほど待ってから");
    expect(wrapper.get<HTMLInputElement>("#current-password").element.value).toBe("");
    expect(wrapper.find(".reauthentication-content").exists()).toBe(false);
    expect(useAuthStore().isReauthenticationPending).toBe(false);
    expect(testState.apiPost).toHaveBeenCalledOnce();
    expect(testState.routerReplace).not.toHaveBeenCalled();
  });

  it("現在のパスワードが誤っているときは再ログイン待ち状態を解除する", async () => {
    testState.apiPost.mockRejectedValueOnce({
      response: { status: 401, data: { error: "unauthorized error: Invalid credentials" } },
    });
    const wrapper = await submitPasswordChange();

    expect(useAuthStore().isReauthenticationPending).toBe(false);
    expect(wrapper.find(".reauthentication-content").exists()).toBe(false);
    expect(wrapper.text()).toContain("パスワードの更新に失敗しました。");
  });

  it("閉じているパスワード変更欄をDOMに残さない", async () => {
    const appInitStore = useApplicationInitStore();
    appInitStore.appInitData.allowUserUpdatePassword = true;
    const wrapper = mount(UserPrivacySetting);
    await flushPromises();

    expect(wrapper.findAll('input[type="password"]')).toHaveLength(0);

    await wrapper.get(".setting-btn").trigger("click");
    const form = wrapper.get("#content-update-password");
    expect(form.element.tagName).toBe("FORM");
    expect(form.findAll('input[type="password"]')).toHaveLength(3);
    expect(form.get("#current-password").attributes()).toMatchObject({
      name: "current-password",
      autocomplete: "current-password",
    });
    expect(form.get("#new-password").attributes()).toMatchObject({
      name: "new-password",
      autocomplete: "new-password",
    });
    expect(form.get("#check-password").attributes()).toMatchObject({
      name: "check-password",
      autocomplete: "new-password",
    });

    await form.get('button[type="button"]').trigger("click");
    expect(wrapper.findAll('input[type="password"]')).toHaveLength(0);
  });

  it("検索欄を認証情報ではなく検索用途として明示する", () => {
    const wrapper = mount(MapToolbar, {
      props: {
        activeLayer: "layer-1",
        masterLayerId: "layer-1",
        layerList: new Map(),
        isMasterLayer: true,
        isHttpsProtocol: true,
        mapObjectQueryFormData: { query1: "", query2: "" },
      },
    });

    expect(wrapper.get(".right-btn-header-zone").attributes()).toMatchObject({
      role: "search",
      "aria-label": "地図オブジェクト検索",
    });
    expect(wrapper.get("#search-textbox1").attributes()).toMatchObject({
      type: "text",
      name: "map-object-search-query-1",
      autocomplete: "off",
    });
    expect(wrapper.get("#search-textbox2").attributes()).toMatchObject({
      type: "text",
      name: "map-object-search-query-2",
      autocomplete: "off",
    });
  });
});
