import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useApplicationInitStore } from "@/stores/appInits";
import AdminUsersList from "@/views/users/AdminUsersList.vue";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  isAxiosError: (error: unknown) =>
    typeof error === "object" && error !== null && "response" in error,
}));
vi.mock("@/axiosClient", () => ({ default: api }));
vi.mock("@/setting", () => ({ baseUrl: "/api", assetsUrl: "/assets/" }));
vi.mock("vue-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const operator = { id: "2", username: "admin", is_superuser: true };
const switchButton = '[aria-label="aliceのパスワードログインを変更"]';
const dialog = "#password-login-dialog";
const targetUrl = "/api/admin/users/3/password-login";
const revokeUrl = "/api/admin/users/3/passkeys/revoke-all";
const revokeDialog = "#revoke-passkeys-dialog";
const revokeButton = '[aria-label^="aliceのパスキーをすべて失効"]';
const credential = { id: "credential" };
const getCredential = vi.fn();
const refreshCount = () => api.get.mock.calls.filter(([url]) => url === "/api/admin/users").length;

function showUsers({
  allowed = true,
  verified = true,
  operatorPassword = true,
  totp = false,
  enabled = true,
  count = 2,
} = {}) {
  Object.assign(useApplicationInitStore().appInitData, {
    passkeyEnabled: enabled,
    passkeyOrigin: enabled ? location.origin : null,
  });
  const row = {
    create_at: "2026-12-13T12:00:00Z",
    can_share_live_location: false,
    password_login_allowed: allowed,
    password_login_revision: 4,
    has_verified_passkey: verified,
    passkey_count: count,
    passkey_revision: "revision-1",
  };
  api.get.mockImplementation(async (url: string) => {
    if (url === "/api/account/auth") return { data: operator };
    if (url === "/api/account/passkeys") return { data: { items: [{ id: "operator-key" }] } };
    if (url === "/api/account/info") {
      return { data: { password_login_allowed: operatorPassword, is_totp_enabled: totp } };
    }
    if (url === "/api/admin/users")
      return {
        data: {
          admin: { ...row, ...operator, password_login_allowed: operatorPassword },
          alice: { ...row, id: "3", username: "alice" },
        },
      };
    throw new Error("Unexpected URL " + url);
  });
  api.put.mockImplementation(async (_url: string, change: { allowed: boolean }) => {
    row.password_login_allowed = change.allowed;
    row.password_login_revision++;
    row.passkey_revision = "revision-2";
    return { data: {} };
  });
  api.post.mockImplementation(async (url: string) => {
    if (url === "/api/account/passkeys/reauth/start") {
      return { data: { flow_id: "flow", options: { challenge: "challenge" } } };
    }
    if (url !== revokeUrl) throw new Error("unexpected post");
    const revoked_count = row.passkey_count;
    row.passkey_count = 0;
    row.has_verified_passkey = false;
    return { data: { revoked_count } };
  });
  return mount(AdminUsersList);
}

function expectSwitch(wrapper: ReturnType<typeof showUsers>, allowed: boolean) {
  const toggle = wrapper.get(`button[role="switch"]${switchButton}`);
  expect(toggle.attributes("aria-checked")).toBe(String(allowed));
  expect(toggle.text()).toBe(allowed ? "許可" : "禁止");
}

async function open(wrapper: ReturnType<typeof showUsers>) {
  await flushPromises();
  await wrapper.get(switchButton).trigger("click");
  await flushPromises();
  return wrapper.get(dialog);
}

function supportPasskeys() {
  class Key {
    static parseCreationOptionsFromJSON = vi.fn();
    static parseRequestOptionsFromJSON = (options: object) => options;
    toJSON() {
      return credential;
    }
  }
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PublicKeyCredential", Key);
  vi.stubGlobal("navigator", { credentials: { create: vi.fn(), get: getCredential } });
  getCredential.mockResolvedValue(new Key());
  return new Key();
}

beforeEach(() => {
  setActivePinia(createPinia());
});
afterEach(() => vi.unstubAllGlobals());

async function openRevoke(wrapper: ReturnType<typeof showUsers>) {
  await flushPromises();
  await wrapper.get(revokeButton).trigger("click");
  await flushPromises();
  return wrapper.get(revokeDialog);
}

describe("管理者によるパスキー一括失効", () => {
  it("自身と0件の失効操作は無効にする", async () => {
    const wrapper = showUsers({ count: 0 });
    await flushPromises();
    const button = wrapper.get(revokeButton);
    expect(button.text()).toContain("0件");
    expect(button.attributes("disabled")).toBeDefined();
    await button.trigger("click");
    expect(wrapper.find(revokeDialog).exists()).toBe(false);
    wrapper.unmount();

    const second = showUsers();
    await flushPromises();
    const own = second.get('[aria-label^="adminのパスキーをすべて失効"]');
    expect(own.attributes("disabled")).toBeDefined();
    expect(second.text()).toContain("別の管理者");
    await own.trigger("click");
    expect(second.find(revokeDialog).exists()).toBe(false);
    expect(api.post).not.toHaveBeenCalled();
    second.unmount();
  });

  it("禁止中は先に再許可し、停止中も別の確認コードで管理者の再認証と失効を行う", async () => {
    const wrapper = showUsers({ allowed: false, verified: false, enabled: false, totp: true });
    await flushPromises();
    expect(wrapper.get(revokeButton).attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain("先にパスワードログインを許可");
    const policy = await open(wrapper);
    await policy.get('input[type="password"]').setValue("operator-secret");
    await policy.get('input[autocomplete="one-time-code"]').setValue("123456");
    await policy.get("form").trigger("submit");
    await flushPromises();
    expect(api.put).toHaveBeenCalledOnce();
    expect(api.post).not.toHaveBeenCalled();
    await wrapper.get("#overlay-message button").trigger("click");

    const modal = await openRevoke(wrapper);
    expect(modal.text()).toContain("alice");
    expect(modal.text()).toContain("2件");
    expect(modal.text()).toContain("未使用の鍵や旧ドメイン");
    expect(modal.text()).toContain("すべての端末");
    expect(modal.text()).toContain("取り消せません");
    expect(modal.text()).toContain("次のコード");
    expect(modal.get(".button-row button").text()).toBe("閉じる");
    expect(modal.get(".button-danger").attributes("form")).toBe(modal.get("form").attributes("id"));
    const password = modal.get<HTMLInputElement>('input[type="password"]');
    const code = modal.get<HTMLInputElement>('input[autocomplete="one-time-code"]');
    expect(password.element.value).toBe("");
    expect(code.element.value).toBe("");
    await password.setValue("operator-secret");
    await modal.get("form").trigger("submit");
    expect(api.post).not.toHaveBeenCalled();
    await code.setValue("234567");
    void modal.get("form").trigger("submit");
    await modal.get("form").trigger("submit");
    await flushPromises();
    expect(api.post).toHaveBeenCalledExactlyOnceWith(
      revokeUrl,
      {
        expected_revision: "revision-2",
        reauth: { current_password: "operator-secret", totp_token: "234567" },
      },
      expect.objectContaining({ timeout: 30000 }),
    );
    expect(wrapper.text()).toContain("2件失効しました");
    expect(wrapper.get(revokeButton).text()).toContain("0件");
    expect(refreshCount()).toBe(3);
    wrapper.unmount();
  });

  it("管理者パスキーで対象者と確認時の版を指定し、未使用の鍵も失効する", async () => {
    supportPasskeys();
    const wrapper = showUsers({ verified: false });
    const modal = await openRevoke(wrapper);
    expect(modal.get<HTMLSelectElement>("select").element.value).toBe("passkey");
    await modal.get("form").trigger("submit");
    await flushPromises();
    expect(api.post).toHaveBeenNthCalledWith(
      1,
      "/api/account/passkeys/reauth/start",
      { action: "revoke_all_passkeys", target_user_id: "3", expected_revision: "revision-1" },
      expect.any(Object),
    );
    expect(api.post).toHaveBeenNthCalledWith(
      2,
      revokeUrl,
      { expected_revision: "revision-1", reauth: { flow_id: "flow", credential } },
      expect.any(Object),
    );
    expect(api.put).not.toHaveBeenCalled();
    expect(wrapper.get(revokeButton).attributes("disabled")).toBeDefined();
    expect(refreshCount()).toBe(2);
    wrapper.unmount();
  });

  it("再認証中に閉じた場合はパスキーの遅延応答を送信しない", async () => {
    const key = supportPasskeys();
    let finish!: (value: object) => void;
    getCredential.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const wrapper = showUsers({ operatorPassword: false });
    const modal = await openRevoke(wrapper);
    expect(modal.find("select").exists()).toBe(false);
    await modal.get("form").trigger("submit");
    await flushPromises();
    await modal.get(".button-row button").trigger("click");
    finish(key);
    await flushPromises();
    expect(api.post).toHaveBeenCalledOnce();
    expect(wrapper.find(revokeDialog).exists()).toBe(false);
    wrapper.unmount();
  });

  it.each([409, 408, 500, null])(
    "競合・結果不明時は再送せず一覧を再取得する（%s）",
    async (status) => {
      const wrapper = showUsers();
      api.post.mockRejectedValue(status ? { response: { status } } : new Error("offline"));
      const modal = await openRevoke(wrapper);
      await modal.get('input[type="password"]').setValue("secret");
      await modal.get("form").trigger("submit");
      await flushPromises();
      expect(api.post).toHaveBeenCalledOnce();
      expect(refreshCount()).toBe(2);
      expect(wrapper.text()).toContain("最新の一覧を確認してください");
      expect(wrapper.find(revokeDialog).exists()).toBe(false);
      wrapper.unmount();
    },
  );

  it("失効後の一覧取得に失敗したら再読み込みまで古い一覧から操作できない", async () => {
    const wrapper = showUsers();
    const modal = await openRevoke(wrapper);
    api.get.mockRejectedValueOnce(new Error("offline"));
    await modal.get('input[type="password"]').setValue("operator-secret");
    await modal.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.get(revokeButton).attributes("disabled")).toBeDefined();
    expect(wrapper.get(switchButton).attributes("disabled")).toBeDefined();
    await wrapper.get("#overlay-message button").trigger("click");
    await wrapper.get('[role="alert"] button').trigger("click");
    await flushPromises();
    expect(wrapper.get(revokeButton).text()).toContain("0件");
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(api.post).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it("失効の再認証に失敗したら認証情報を消去し、429では待機時間を表示する", async () => {
    supportPasskeys();
    const wrapper = showUsers({ totp: true });
    const modal = await openRevoke(wrapper);
    await modal.get("select").setValue("password");
    api.post.mockRejectedValue({ response: { status: 429, headers: { "retry-after": "30" } } });
    const password = modal.get<HTMLInputElement>('input[type="password"]');
    const code = modal.get<HTMLInputElement>('input[autocomplete="one-time-code"]');
    await password.setValue("secret");
    await code.setValue("123456");
    await modal.get("form").trigger("submit");
    await flushPromises();
    expect(api.post).toHaveBeenCalledOnce();
    expect(modal.get('[role="alert"]').text()).toContain("あと30秒");
    expect(password.element.value).toBe("");
    expect(code.element.value).toBe("");
    wrapper.unmount();
  });
});

describe("管理者によるパスワードログインの個別設定", () => {
  it("管理者自身のトグルは無効にして本人画面に誘導する", async () => {
    const wrapper = showUsers();
    await flushPromises();
    expect(wrapper.get('a[href="/index"]').text()).toContain("自分の設定");
    const own = wrapper.get('[aria-label="adminのパスワードログインを変更"]');
    expect(own.attributes("disabled")).toBeDefined();
    await own.trigger("click");
    expect(wrapper.find(dialog).exists()).toBe(false);
    wrapper.unmount();
  });

  it.each([
    { enabled: true, verified: false, reason: "パスキーの利用実績が必要です" },
    { enabled: false, verified: true, reason: "パスキー停止中" },
  ])(
    "禁止にできない場合はトグルを無効にして案内する（$reason）",
    async ({ enabled, verified, reason }) => {
      const wrapper = showUsers({ enabled, verified, operatorPassword: false });
      await flushPromises();
      expectSwitch(wrapper, true);
      const toggle = wrapper.get(switchButton);
      expect(toggle.attributes("disabled")).toBeDefined();
      expect(toggle.element.closest("td")!.textContent).toContain(reason);
      await toggle.trigger("click");
      expect(wrapper.find(dialog).exists()).toBe(false);
      wrapper.unmount();
    },
  );

  it.each([
    { allowed: true, change: "許可 → 禁止" },
    { allowed: false, change: "禁止 → 許可" },
  ])("再認証と一覧再取得後にトグルを切り替える（$change）", async ({ allowed, change }) => {
    const wrapper = showUsers({ totp: true, allowed });
    const modal = await open(wrapper);
    expectSwitch(wrapper, allowed);
    expect(modal.text()).toContain("alice");
    expect(modal.text()).toContain(change);
    if (allowed) expect(modal.text()).toContain("ShareCli");
    expect(modal.text()).toContain("管理者 admin");
    const form = modal.get("form");
    const password = form.get<HTMLInputElement>('input[type="password"]');
    const token = form.get<HTMLInputElement>('input[autocomplete="one-time-code"]');
    await password.setValue("operator-secret");
    await token.setValue("123");
    await form.trigger("submit");
    expect(api.put).not.toHaveBeenCalled();
    await token.setValue("123456");
    void form.trigger("submit");
    await form.trigger("submit");
    await flushPromises();
    expect(api.put).toHaveBeenCalledExactlyOnceWith(
      targetUrl,
      {
        allowed: !allowed,
        expected_revision: 4,
        reauth: { current_password: "operator-secret", totp_token: "123456" },
      },
      expect.any(Object),
    );
    expect(refreshCount()).toBe(2);
    expect(wrapper.find(dialog).exists()).toBe(false);
    expectSwitch(wrapper, !allowed);
    wrapper.unmount();
  });

  it("パスキー停止中でも他のユーザーを再許可できる", async () => {
    const wrapper = showUsers({ enabled: false, verified: false, allowed: false });
    const modal = await open(wrapper);
    expect(modal.text()).toContain("禁止 → 許可");
    expect(modal.text()).toContain("現在のパスワードが再び有効");
    await modal.get('input[type="password"]').setValue("secret");
    await modal.get("form").trigger("submit");
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith(
      targetUrl,
      {
        allowed: true,
        expected_revision: 4,
        reauth: { current_password: "secret" },
      },
      expect.any(Object),
    );
    wrapper.unmount();
  });

  it("パスワード禁止の管理者は操作に紐づくパスキーで再認証する", async () => {
    supportPasskeys();
    const wrapper = showUsers({ operatorPassword: false });
    const modal = await open(wrapper);
    expect(modal.find('input[type="password"]').exists()).toBe(false);
    await modal.get("form button").trigger("click");
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith(
      "/api/account/passkeys/reauth/start",
      {
        action: "password_login",
        target_user_id: "3",
        allowed: false,
        expected_revision: 4,
      },
      expect.any(Object),
    );
    expect(api.put).toHaveBeenCalledWith(
      targetUrl,
      {
        allowed: false,
        expected_revision: 4,
        reauth: { flow_id: "flow", credential },
      },
      expect.any(Object),
    );
    wrapper.unmount();
  });

  it("パスキーの処理中にキャンセルすると遅れて届いた応答で設定を変更しない", async () => {
    const key = supportPasskeys();
    let finish!: (key: object) => void;
    getCredential.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const wrapper = showUsers({ allowed: false });
    const modal = await open(wrapper);
    await modal.get("form button").trigger("click");
    await flushPromises();
    expect(getCredential).toHaveBeenCalledOnce();
    expectSwitch(wrapper, false);
    await modal.get(".button-row button").trigger("click");
    finish(key);
    await flushPromises();
    expect(getCredential.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(api.put).not.toHaveBeenCalled();
    expect(wrapper.find(dialog).exists()).toBe(false);
    expectSwitch(wrapper, false);
    wrapper.unmount();
  });

  it.each([409, 500, null])("競合か更新結果不明の場合は一覧を再取得する（%s）", async (status) => {
    const wrapper = showUsers();
    api.put.mockRejectedValue(status ? { response: { status } } : new Error("offline"));
    const modal = await open(wrapper);
    await modal.get('input[type="password"]').setValue("operator-secret");
    await modal.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("最新の一覧を確認してください");
    expect(refreshCount()).toBe(2);
    expect(api.put).toHaveBeenCalledOnce();
    expectSwitch(wrapper, true);
    wrapper.unmount();
  });

  it.each([
    [401, "次のコードでお試しください"],
    [429, "あと5分ほど待ってから"],
  ])("再認証失敗時は入力を消去し、取り消しても権限は変わらない（%s）", async (status, message) => {
    const wrapper = showUsers({ totp: true });
    api.put.mockRejectedValue({ response: { status, headers: { "retry-after": "300" } } });
    const modal = await open(wrapper);
    const password = modal.get<HTMLInputElement>('input[type="password"]');
    const token = modal.get<HTMLInputElement>('input[autocomplete="one-time-code"]');
    await password.setValue("operator-secret");
    await token.setValue("123456");
    await modal.get("form").trigger("submit");
    await flushPromises();
    expect(password.element.value).toBe("");
    expect(token.element.value).toBe("");
    expect(modal.get('[role="alert"]').text()).toContain(message);
    expect(api.put).toHaveBeenCalledOnce();
    await modal.get(".button-row button").trigger("click");
    expect(wrapper.find(dialog).exists()).toBe(false);
    expectSwitch(wrapper, true);
    wrapper.unmount();
  });
});
