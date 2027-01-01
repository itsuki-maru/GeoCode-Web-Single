import { flushPromises, mount, enableAutoUnmount } from "@vue/test-utils";
import { ref } from "vue";
import axios from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  post: vi.fn(),
  push: vi.fn(),
  login: vi.fn(),
  allowSignup: true,
  passkeyOrigin: "",
}));
vi.mock("@/axiosClient", () => ({
  default: { post: deps.post, isAxiosError: (e: any) => !!e?.isAxiosError },
}));
vi.mock("vue-router", () => ({ useRouter: () => ({ push: deps.push }) }));
vi.mock("@/stores/auth", () => ({ useAuthStore: () => ({ login: deps.login }) }));
vi.mock("@/stores/appInits", () => ({
  useApplicationInitStore: () => ({
    appInitData: {
      allowUserAccountCreate: deps.allowSignup,
      passkeyEnabled: !!deps.passkeyOrigin,
      passkeyOrigin: deps.passkeyOrigin,
    },
  }),
}));
import Login from "../LoginView.vue";
import Signup from "../SignupView.vue";
import { getTokenUrl, getTokenFromTotpUrl, passkeysUrl, signupUrl } from "@/router/urls";

enableAutoUnmount(afterEach);
beforeEach(() => {
  localStorage.clear();
  deps.allowSignup = true;
  deps.post.mockResolvedValue({ data: { user: "alice" } });
});
const failure = (error: string) => ({ isAxiosError: true, response: { data: { error } } });
function render(component = Login) {
  const visible = ref(true);
  const fetchExternal = vi.fn().mockResolvedValue(undefined);
  const resetExternal = vi.fn();
  const wrapper = mount(component, {
    global: {
      stubs: { RouterLink: { template: "<a><slot /></a>" } },
      provide: {
        isShowOtherFunctionButtonZone: visible,
        isShowMemoIcon: visible,
        fetchExternalSiteHref: fetchExternal,
        resetExternalSiteHref: resetExternal,
      },
    },
  });
  return { wrapper, visible, fetchExternal, resetExternal };
}
async function credentials(
  wrapper: ReturnType<typeof render>["wrapper"],
  username = "alice",
  password = "password123",
) {
  await wrapper.get("#username").setValue(username);
  await wrapper.get("#password").setValue(password);
}
async function submit(wrapper: ReturnType<typeof render>["wrapper"]) {
  await wrapper.get("form").trigger("submit");
  await flushPromises();
}
async function closeMessage(wrapper: ReturnType<typeof render>["wrapper"]) {
  const dialog = wrapper.get("#content-message");
  expect(dialog.get("header h2").text()).toBe("メッセージ");
  expect(dialog.find(".btn-close").exists()).toBe(false);
  const close = dialog.get("header button.compact-modal-close");
  expect(close.text()).toBe("閉じる");
  await close.trigger("click");
  expect(wrapper.get<HTMLElement>("#overlay-message").element.style.display).toBe("none");
}
async function challenge() {
  deps.post.mockResolvedValueOnce({ data: { totp_required: true, challenge_id: "challenge-7" } });
  const state = render();
  await credentials(state.wrapper);
  await submit(state.wrapper);
  return state;
}

describe("login and two-factor authentication", () => {
  it.each([
    ["", ""],
    ["alice", ""],
    ["", "password123"],
  ])("does not send incomplete credentials (%s, %s)", async (user, password) => {
    const { wrapper, visible } = render();
    await credentials(wrapper, user, password);
    await submit(wrapper);
    expect(deps.post).not.toHaveBeenCalled();
    expect(deps.login).not.toHaveBeenCalled();
    expect(visible.value).toBe(false);
  });
  it("restores the remembered username and opens the map only after successful authentication", async () => {
    localStorage.setItem("loginuser", "alice");
    const { wrapper, visible } = render();
    expect(wrapper.get<HTMLInputElement>("#username").element.value).toBe("alice");
    await wrapper.get("#password").setValue("password123");
    await submit(wrapper);
    expect(deps.post).toHaveBeenCalledWith(getTokenUrl, {
      username: "alice",
      password: "password123",
    });
    expect(deps.login).toHaveBeenCalledOnce();
    expect(visible.value).toBe(true);
    expect(deps.push).toHaveBeenCalledWith("/mapview");
  });
  it("hides account creation when disabled by the server", () => {
    deps.allowSignup = false;
    const { wrapper } = render();
    expect(wrapper.text()).not.toContain("アカウントを作成しますか？");
  });
  it.each([
    ["Unauthorized", "パスワードかユーザー名が間違っています。"],
    ["LockedAccount", "アカウントがロックされています。"],
    ["PleaseWait", "複数回の間違いにより、時間制限が設定されています。"],
    [
      "UnauthorizedPleaseWait",
      "複数回の間違いがあったため、時間をおいてから再度ログインしてください。",
    ],
    ["Locked", "複数回の失敗により、アカウントがロックされました。管理者に連絡してください。"],
    ["unknown", "パスワードかユーザー名が間違っています。"],
  ])("keeps authentication closed for %s and explains the failure", async (code, message) => {
    deps.post.mockRejectedValueOnce(failure(`unauthorized error: ${code}`));
    const { wrapper, visible } = render();
    await credentials(wrapper);
    await submit(wrapper);
    expect(wrapper.get("#overlay-message").isVisible()).toBe(true);
    expect(wrapper.text()).toContain(message);
    expect(deps.login).not.toHaveBeenCalled();
    expect(deps.push).not.toHaveBeenCalled();
    expect(visible.value).toBe(false);
    await closeMessage(wrapper);
  });
  it.each([new Error("offline"), { isAxiosError: true }])(
    "never authenticates after a transport failure",
    async (error) => {
      deps.post.mockRejectedValueOnce(error);
      const { wrapper, visible } = render();
      await credentials(wrapper);
      await submit(wrapper);
      expect(deps.login).not.toHaveBeenCalled();
      expect(deps.push).not.toHaveBeenCalled();
      expect(visible.value).toBe(false);
    },
  );
  it("requires a nonempty token and submits the server challenge before opening the map", async () => {
    const { wrapper, visible } = await challenge();
    expect(wrapper.find("#overlay-token-post").exists()).toBe(true);
    expect(deps.login).not.toHaveBeenCalled();
    expect(deps.push).not.toHaveBeenCalled();
    await wrapper.get("#overlay-token-post form").trigger("submit");
    expect(deps.post).toHaveBeenCalledTimes(1);
    await wrapper.get("#overlay-token-post input").setValue("123456");
    await wrapper.get("#overlay-token-post form").trigger("submit");
    await flushPromises();
    expect(deps.post).toHaveBeenLastCalledWith(getTokenFromTotpUrl, {
      totp_token: "123456",
      challenge_id: "challenge-7",
    });
    expect(deps.login).toHaveBeenCalledOnce();
    expect(visible.value).toBe(true);
    expect(deps.push).toHaveBeenCalledWith("/mapview");
  });
  it("確認コードの誤りでは同じチャレンジを維持し、次のコードの手動送信を待つ", async () => {
    const { wrapper } = await challenge();
    deps.post.mockRejectedValueOnce(failure("unauthorized error: NoAuth"));
    const form = wrapper.get("#overlay-token-post form");
    await form.get("input").setValue("123456");
    await form.trigger("submit");
    await flushPromises();
    expect(deps.post).toHaveBeenCalledTimes(2);
    await closeMessage(wrapper);
    await form.get("input").setValue("234567");
    await form.trigger("submit");
    await flushPromises();
    expect(deps.post).toHaveBeenNthCalledWith(3, getTokenFromTotpUrl, {
      totp_token: "234567",
      challenge_id: "challenge-7",
    });
    expect(deps.login).toHaveBeenCalledOnce();
  });
  it("TOTP確認の通信失敗時は再送せず、再ログインを案内する", async () => {
    const { wrapper } = await challenge();
    deps.post.mockRejectedValueOnce(new Error("offline"));
    await wrapper.get("#overlay-token-post input").setValue("123456");
    await wrapper.get("#overlay-token-post form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("認証結果を確認できませんでした");
    expect(wrapper.find("#overlay-token-post").exists()).toBe(false);
    expect(deps.post).toHaveBeenCalledTimes(2);
    expect(deps.login).not.toHaveBeenCalled();
  });
  it("TOTP発行前の回数制限でも認証情報を消去し、再送しない", async () => {
    deps.post.mockRejectedValueOnce({
      response: {
        status: 429,
        data: { code: "auth_rate_limited" },
        headers: { "retry-after": "61" },
      },
    });
    const { wrapper } = render();
    await credentials(wrapper);
    await submit(wrapper);
    expect(wrapper.text()).toContain("あと2分ほど待ってから再度ログイン");
    expect(wrapper.get<HTMLInputElement>("#password").element.value).toBe("");
    expect(wrapper.find("#overlay-token-post").exists()).toBe(false);
    expect(deps.post).toHaveBeenCalledOnce();
    expect(deps.login).not.toHaveBeenCalled();
  });
  it("TOTPの回数制限時はチャレンジを破棄し、待機時間不明なら分数を表示しない", async () => {
    const { wrapper } = await challenge();
    deps.post.mockRejectedValueOnce({
      response: { status: 429, headers: { "retry-after": "invalid" } },
    });
    await wrapper.get("#overlay-token-post input").setValue("123456");
    await wrapper.get("#overlay-token-post form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("時間をおいて再度ログイン");
    expect(wrapper.find("#overlay-token-post").exists()).toBe(false);
    expect(wrapper.get<HTMLInputElement>("#password").element.value).toBe("");
    expect(deps.post).toHaveBeenCalledTimes(2);
    expect(deps.login).not.toHaveBeenCalled();
  });
  it.each([
    ["NoAuth", "次のコードでお試しください。", true],
    ["Time Over.", "時間切れとなりました。再度ログインしてください。", false],
    ["NoBasicAuth", "不正な操作です。", false],
    ["unknown", "認証できませんでした。", true],
  ])(
    "rejects a failed second factor (%s), clears the password and keeps the user logged out",
    async (code, message, remains) => {
      const { wrapper, visible } = await challenge();
      deps.post.mockRejectedValueOnce(failure(`unauthorized error: ${code}`));
      await wrapper.get("#overlay-token-post input").setValue("123456");
      await wrapper.get("#overlay-token-post form").trigger("submit");
      await flushPromises();
      expect(wrapper.text()).toContain(message);
      expect(wrapper.find("#overlay-token-post").exists()).toBe(remains);
      if (remains) {
        expect(wrapper.get<HTMLInputElement>("#overlay-token-post input").element.value).toBe("");
      }
      expect(deps.post).toHaveBeenCalledTimes(2);
      expect(wrapper.get<HTMLInputElement>("#password").element.value).toBe("");
      expect(deps.login).not.toHaveBeenCalled();
      expect(deps.push).not.toHaveBeenCalled();
      expect(visible.value).toBe(false);
    },
  );
});

describe("パスキーログイン", () => {
  class Key {
    static parseCreationOptionsFromJSON = vi.fn();
    static parseRequestOptionsFromJSON = vi.fn((options) => options);
    toJSON() {
      return { id: "key" };
    }
  }
  const get = vi.fn();
  beforeEach(() => {
    deps.passkeyOrigin = location.origin;
    vi.stubGlobal("PublicKeyCredential", Key);
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("navigator", { credentials: { get, create: vi.fn() } });
    get.mockResolvedValue(new Key());
    deps.post.mockResolvedValueOnce({ data: { flow_id: "f", options: { challenge: "xyz" } } });
    localStorage.setItem("loginuser", "alice");
  });
  afterEach(() => {
    deps.passkeyOrigin = "";
    vi.unstubAllGlobals();
  });

  it("未対応環境や異なるオリジンでボタンを表示しない", () => {
    deps.passkeyOrigin = "https://other.example";
    expect(render().wrapper.find(".passkey-login").exists()).toBe(false);
    deps.passkeyOrigin = location.origin;
    vi.stubGlobal("isSecureContext", false);
    expect(render().wrapper.find(".passkey-login").exists()).toBe(false);
  });
  it("ユーザー名のみで開始し、本人確認完了後に一度だけ地図へ進む", async () => {
    deps.post.mockResolvedValueOnce({
      data: { user: "alice", success: true, totp_required: false },
    });
    const { wrapper, visible } = render();
    const button = wrapper.get(".passkey-login");
    expect(button.attributes("type")).toBe("button");
    void button.trigger("click");
    void button.trigger("click");
    await flushPromises();
    expect(deps.post.mock.calls.map(([url, data]) => [url, data])).toEqual([
      [passkeysUrl + "/login/start", { username: "alice" }],
      [passkeysUrl + "/login/finish", { flow_id: "f", credential: { id: "key" } }],
    ]);
    expect(get).toHaveBeenCalledOnce();
    expect(deps.login).toHaveBeenCalledOnce();
    expect(visible.value).toBe(true);
    expect(deps.push).toHaveBeenCalledWith("/mapview");
  });
  it("キャンセルした認証は完了・パスワード自動送信しない", async () => {
    get.mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
    const { wrapper } = render();
    await wrapper.get(".passkey-login").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("認証が完了しませんでした");
    expect(deps.post).toHaveBeenCalledOnce();
    expect(deps.login).not.toHaveBeenCalled();
  });
  it("処理中にユーザー名が変われば古い認証を破棄する", async () => {
    let complete!: (value: Key) => void;
    get.mockReturnValueOnce(
      new Promise<Key>((resolve) => {
        complete = resolve;
      }),
    );
    const { wrapper } = render();
    await wrapper.get(".passkey-login").trigger("click");
    await flushPromises();
    await wrapper.get("#username").setValue("bob");
    complete(new Key());
    await flushPromises();
    expect(get.mock.calls[0][0].signal.aborted).toBe(true);
    expect(deps.post).toHaveBeenCalledOnce();
    expect(deps.login).not.toHaveBeenCalled();
  });
});

describe("account creation", () => {
  it("does not create an account without both required fields", async () => {
    const post = vi.spyOn(axios, "post");
    const { wrapper } = render(Signup);
    await submit(wrapper);
    await wrapper.get("#username").setValue("alice");
    await submit(wrapper);
    expect(post).not.toHaveBeenCalled();
  });
  it("sends the registration and redirects only on success", async () => {
    const post = vi.spyOn(axios, "post").mockResolvedValue({ data: {} });
    const { wrapper } = render(Signup);
    await credentials(wrapper);
    await submit(wrapper);
    expect(post).toHaveBeenCalledWith(signupUrl, {
      username: "alice",
      password: "password123",
      secrets_question: "alice",
      secrets_q_answer: "password123",
    });
    expect(deps.push).toHaveBeenCalledWith("/account/login");
  });
  it("keeps failed registrations on the page and allows correcting the username", async () => {
    vi.spyOn(axios, "post").mockRejectedValue(new Error("conflict"));
    const { wrapper } = render(Signup);
    await credentials(wrapper);
    await submit(wrapper);
    expect(deps.push).not.toHaveBeenCalled();
    expect(wrapper.get<HTMLInputElement>("#username").element.value).toBe("");
    expect(wrapper.text()).toContain("使用できないユーザー名です。");
    await closeMessage(wrapper);
  });
});
