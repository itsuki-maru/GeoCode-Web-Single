import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  isAxiosError: vi.fn(),
}));
const routerPush = vi.hoisted(() => vi.fn());

vi.mock("@/axiosClient", () => ({ default: api }));
vi.mock("@/setting", () => ({ baseUrl: "/api", assetsUrl: "/assets/" }));
vi.mock("vue-router", () => ({
  useRouter: () => ({ push: routerPush }),
}));

import { useApplicationInitStore } from "@/stores/appInits";
import AdminUsersList from "@/views/users/AdminUsersList.vue";

const usersResponse = {
  data: {
    admin: {
      id: "2",
      username: "admin",
      create_at: "2026-08-23T10:20:30.000Z",
      is_superuser: true,
      is_locked: true,
      can_share_live_location: false,
    },
  },
};

function mockUsers(users: Record<string, typeof usersResponse.data.admin>) {
  api.get.mockImplementation(async (url: string) => ({
    data: url === "/api/admin/users" ? users : { username: "admin" },
  }));
}

beforeEach(() => {
  setActivePinia(createPinia());
  mockUsers(usersResponse.data);
  api.post.mockReset();
  api.put.mockReset();
  api.isAxiosError.mockReturnValue(false);
  routerPush.mockReset();
});

describe("管理操作の失敗と入力検証", () => {
  const click = async (wrapper: ReturnType<typeof mount>, text: string) => {
    await wrapper
      .findAll("button")
      .find((b) => b.text() === text)!
      .trigger("click");
    await flushPromises();
  };
  it.each([
    ["", "", "入力は全て必須"],
    ["valid", "short", "8文字以上"],
  ])("不完全な作成入力を送信しない: %s", async (name, password, message) => {
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    const form = await openCreateForm(wrapper);
    await form.get('input[type="text"]').setValue(name);
    await form.get('input[type="password"]').setValue(password);
    await form.trigger("submit");
    expect(wrapper.text()).toContain(message);
    expect(api.post).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it.each([
    ["", "", "入力されていません"],
    ["short", "short", "8文字以上"],
    ["password1", "password2", "一致しません"],
  ])("パスワード更新の検証エラー: %s", async (password, check, message) => {
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    await click(wrapper, "パスワード更新");
    const inputs = wrapper.findAll("#overlay-user-info input");
    await inputs[0]!.setValue(password);
    await inputs[1]!.setValue(check);
    await wrapper.get("#overlay-user-info form").trigger("submit");
    expect(wrapper.text()).toContain(message);
    expect(api.post).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it.each([true, false])("確認後のパスワード更新と結果表示: 成功=%s", async (success) => {
    if (success) api.post.mockResolvedValue({});
    else api.post.mockRejectedValue(new Error("offline"));
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    await click(wrapper, "パスワード更新");
    const inputs = wrapper.findAll("#overlay-user-info input");
    await inputs[0]!.setValue("password123");
    await inputs[1]!.setValue("password123");
    await wrapper.get("#overlay-user-info form").trigger("submit");
    const confirmation = wrapper.getComponent({ name: "ConfirmModal" });
    expect(confirmation.props("isOpen")).toBe(true);
    confirmation.vm.$emit("confirm");
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith(expect.stringContaining("/2"), {
      new_password: "password123",
    });
    expect(wrapper.text()).toContain(success ? "更新しました。" : "更新に失敗しました。");
    await click(wrapper, "閉じる");
    wrapper.unmount();
  });
  const locationSwitch = 'button[role="switch"][aria-label="adminの現在位置共有を許可"]';
  it.each([
    { allowed: false, success: true },
    { allowed: true, success: true },
    { allowed: false, success: false },
  ])(
    "位置共有の更新後は一覧を再取得してトグルに反映する（変更前=$allowed、成功=$success）",
    async ({ allowed, success }) => {
      const admin = { ...usersResponse.data.admin, can_share_live_location: allowed };
      mockUsers({ admin });
      if (success) {
        api.put.mockImplementation(async () => {
          admin.can_share_live_location = !allowed;
        });
      } else api.put.mockRejectedValue(new Error("offline"));
      const wrapper = mount(AdminUsersList);
      await flushPromises();
      const toggle = () => wrapper.get(locationSwitch);
      expect(toggle().attributes("aria-checked")).toBe(String(allowed));
      expect(toggle().text()).toBe(allowed ? "許可" : "不許可");
      await toggle().trigger("click");
      await flushPromises();
      expect(api.put).toHaveBeenCalledExactlyOnceWith(
        "/api/admin/users/2/live-location-permission",
        {
          enabled: !allowed,
        },
      );
      expect(
        api.get.mock.calls.filter(([url]) => String(url).includes("/admin/users")),
      ).toHaveLength(2);
      const updated = success ? !allowed : allowed;
      expect(toggle().attributes("aria-checked")).toBe(String(updated));
      expect(toggle().text()).toBe(updated ? "許可" : "不許可");
      expect(toggle().attributes("disabled")).toBeUndefined();
      if (!success) expect(wrapper.text()).toContain("許可を更新できません");
      wrapper.unmount();
    },
  );
  it("位置共有の保存中から一覧の再取得完了まで対象者のトグルだけを無効にする", async () => {
    const admin = usersResponse.data.admin;
    const alice = { ...admin, id: "3", username: "alice" };
    mockUsers({ admin, alice });
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    let save!: () => void;
    let refresh!: (response: typeof usersResponse) => void;
    api.put.mockReturnValueOnce(new Promise<void>((resolve) => (save = resolve)));
    api.get.mockReturnValueOnce(new Promise((resolve) => (refresh = resolve)));
    const toggle = wrapper.get(locationSwitch);
    await toggle.trigger("click");
    expect(toggle.attributes("disabled")).toBeDefined();
    expect(toggle.attributes("aria-checked")).toBe("false");
    expect(toggle.text()).toBe("不許可");
    expect(
      wrapper.get('[aria-label="aliceの現在位置共有を許可"]').attributes("disabled"),
    ).toBeUndefined();
    await toggle.trigger("click");
    expect(api.put).toHaveBeenCalledOnce();
    save();
    await flushPromises();
    expect(toggle.attributes("disabled")).toBeDefined();
    refresh({ data: { admin: { ...admin, can_share_live_location: true } } });
    await flushPromises();
    expect(wrapper.get(locationSwitch).attributes("disabled")).toBeUndefined();
    expect(wrapper.get(locationSwitch).attributes("aria-checked")).toBe("true");
    wrapper.unmount();
  });
  it.each([400, 500])("アカウント作成のエラーを表示する: %s", async (status) => {
    api.isAxiosError.mockReturnValue(true);
    api.post.mockRejectedValue({ response: { status, data: { error: "validation" } } });
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    const form = await openCreateForm(wrapper);
    await form.get('input[type="text"]').setValue("valid");
    await form.get('input[type="password"]').setValue("password123");
    await form.trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain(status === 400 ? "形式が正しくありません" : "作成に失敗");
    await wrapper.get(".btn-head-image").trigger("click");
    expect(form.get<HTMLInputElement>('input[type="text"]').element.value).toBe("");
    wrapper.unmount();
  });
  it("ロック解除失敗を通知し、ログイン情報取得失敗でログインへ移動する", async () => {
    api.post.mockRejectedValue(new Error("offline"));
    api.get.mockImplementation((url: string) =>
      url.includes("/admin/users")
        ? Promise.resolve(usersResponse)
        : Promise.reject(new Error("unauthorized")),
    );
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    await click(wrapper, "ロック解除");
    expect(wrapper.text()).toContain("解除に失敗");
    expect(routerPush).toHaveBeenCalledWith("/account/login");
    wrapper.unmount();
  });
});

const openCreateForm = async (wrapper: ReturnType<typeof mount>) => {
  await wrapper.get(".btn-head-image").trigger("click");
  return wrapper.get("#overlay-create-user form");
};

describe("管理ユーザー一覧画面", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("ID列を設けずにユーザー名を先頭に表示し、ロック解除と操作列の2つのボタンを分ける", async () => {
    const admin = { ...usersResponse.data.admin, passkey_count: 0 };
    mockUsers({ admin });
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    const headers = wrapper.findAll("thead th").map((th) => th.text());
    expect(headers[0]).toBe("ユーザー名");
    expect(headers).not.toContain("ID");
    expect(wrapper.get("tbody td:first-child.username-cell button.copy-id").text()).toBe("admin");
    expect(wrapper.text()).toContain("2026-08-23");
    expect(wrapper.get(".is-locked").element.closest("td")!.textContent).toContain("ロック解除");
    expect(
      wrapper
        .get(".row-actions")
        .findAll("button")
        .map((button) => button.text()),
    ).toEqual(["パスワード更新", "パスキーをすべて失効（0件）"]);
    wrapper.unmount();
  });

  it.each([
    { enabled: true, columns: 7 },
    { enabled: false, columns: 6 },
  ])("一覧が空の場合、案内を全 $columns 列に表示する", async ({ enabled, columns }) => {
    useApplicationInitStore().appInitData.passkeyEnabled = enabled;
    mockUsers({});
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    expect(wrapper.findAll("thead th")).toHaveLength(columns);
    expect(wrapper.get(".empty-state").attributes("colspan")).toBe(String(columns));
    wrapper.unmount();
  });

  it("同じ先頭8文字のIDでも、ユーザー名から該当するID全文を確認・コピーできる", async () => {
    const admin = { ...usersResponse.data.admin, id: "a1234567-1234-4567-8123-000000000001" };
    const alice = { ...admin, id: "a1234567-1234-4567-8123-000000000002", username: "alice" };
    mockUsers({ admin, alice });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    const button = wrapper
      .findAll(".username-cell button.copy-id")
      .find((button) => button.text() === "alice")!;
    expect(button.attributes("title")).toContain(alice.id);
    expect(button.attributes("title")).toContain("クリックでIDをコピー");
    expect(button.classes()).not.toContain("copied");
    await button.trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(alice.id);
    expect(button.classes()).toContain("copied");
    expect(wrapper.findAll(".copy-id.copied")).toHaveLength(1);
    wrapper.unmount();
  });

  it("クリップボードが使えない場合は手動でコピーできるようID全文を表示する", async () => {
    const admin = { ...usersResponse.data.admin, id: "a1234567-1234-4567-8123-000000000001" };
    mockUsers({ admin });
    vi.stubGlobal("navigator", { clipboard: undefined });
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    await wrapper.get(".username-cell button.copy-id").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain(admin.id);
    expect(wrapper.text()).toContain("手動でコピーしてください");
    expect(wrapper.find(".copy-id.copied").exists()).toBe(false);
    wrapper.unmount();
  });

  it("リクエスト送信前にアカウント作成入力を検証する", async () => {
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    const form = await openCreateForm(wrapper);
    await form.get('input[type="text"]').setValue("bad name");
    await form.get('input[type="password"]').setValue("password123");
    await form.trigger("submit");
    expect(api.post).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("ユーザー名は3文字以上");
  });

  it("有効なアカウントを作成してユーザーを再取得しフォームをクリアする", async () => {
    api.post.mockResolvedValue({ data: {} });
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    const form = await openCreateForm(wrapper);
    const username = form.get<HTMLInputElement>('input[type="text"]');
    const password = form.get<HTMLInputElement>('input[type="password"]');
    await username.setValue("new.user");
    await password.setValue("password123");

    await form.trigger("submit");
    await flushPromises();

    expect(api.post).toHaveBeenCalledWith("/api/admin/user/create", {
      username: "new.user",
      password: "password123",
    });
    expect(wrapper.text()).toContain("ユーザーの作成に成功しました。");
    expect(username.element.value).toBe("");
    expect(password.element.value).toBe("");
    expect(api.get.mock.calls.filter(([url]) => String(url).includes("/admin/users"))).toHaveLength(
      2,
    );
  });

  it("使用済みユーザー名には競合専用メッセージを表示する", async () => {
    api.isAxiosError.mockReturnValue(true);
    api.post.mockRejectedValue({ response: { status: 409, data: { error: "conflict" } } });
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    const form = await openCreateForm(wrapper);
    await form.get('input[type="text"]').setValue("existing");
    await form.get('input[type="password"]').setValue("password123");

    await form.trigger("submit");
    await flushPromises();

    expect(wrapper.text()).toContain("既に使用されているユーザー名です。");
  });

  it("ロック中のユーザーを解除して一覧を再取得する", async () => {
    api.post.mockResolvedValue({ data: {} });
    const wrapper = mount(AdminUsersList);
    await flushPromises();
    const unlock = wrapper.findAll("button").find((button) => button.text() === "ロック解除");

    await unlock?.trigger("click");
    await flushPromises();

    expect(api.post).toHaveBeenCalledWith("/api/admin/user/unlock/2");
    expect(wrapper.text()).toContain("アカウントロックを解除しました。");
  });
});
