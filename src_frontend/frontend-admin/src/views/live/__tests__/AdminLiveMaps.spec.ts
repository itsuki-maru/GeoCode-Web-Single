import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  delete: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}));

vi.mock("@/axiosClient", () => ({ default: api }));
vi.mock("@/setting", () => ({ baseUrl: "/api" }));

import AdminLiveMaps from "@/views/live/AdminLiveMaps.vue";
import ConfirmModal from "@/components/common/ConfirmModal.vue";

const account = {
  user_id: "user-1",
  username: "location-user",
  can_share_live_location: true,
  received_at: null,
};

function mockLoad(
  maps: unknown[],
  locationAccounts: Array<Omit<typeof account, "received_at"> & { received_at: string | null }> = [
    account,
  ],
) {
  api.get.mockImplementation((url: string) =>
    Promise.resolve({
      data: url.includes("live-locations") ? locationAccounts : maps,
    }),
  );
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T00:00:00Z"));
  api.delete.mockResolvedValue({});
  api.post.mockResolvedValue({ data: { share_url: "/live/public-map-1" } });
  api.put.mockResolvedValue({});
});

describe("現在位置共有マップ管理画面", () => {
  it("未発行時は汎用的な初期名で1件の共有マップを作成できる", async () => {
    mockLoad([]);
    const wrapper = mount(AdminLiveMaps);
    await flushPromises();

    const mapName = wrapper.get<HTMLInputElement>('.form input[maxlength="100"]');
    expect(mapName.element.value).toBe("現在位置共有マップ");
    expect(wrapper.text()).toContain("共有リンクを発行");
    expect(wrapper.text()).not.toContain("路線バス");

    await wrapper.get(".save-button").trigger("click");
    await flushPromises();
    expect(api.post).toHaveBeenCalledOnce();
    expect(api.post.mock.calls[0][1].name).toBe("現在位置共有マップ");
    expect(api.post.mock.calls[0][1].use_tile_overlays).toBe(true);
    expect(api.post.mock.calls[0][1].expires_at).toBe("2026-01-02T00:00:00.000Z");
  });

  it("発行済みの場合は同じ1件の設定を編集する", async () => {
    mockLoad([
      {
        id: "map-1",
        name: "拠点メンバー現在位置",
        expires_at: "2026-09-05T12:00:00Z",
        revoked_at: null,
        member_count: 1,
        share_url: "/live/public-map-1",
        is_password_protected: false,
        members: [
          {
            user_id: "user-1",
            display_name: "担当者A",
            marker_color: "#cf222e",
          },
        ],
      },
    ]);
    const wrapper = mount(AdminLiveMaps);
    await flushPromises();

    expect(wrapper.text()).toContain("現在の共有マップを編集");
    expect(wrapper.text()).toContain("設定を更新");
    expect(wrapper.get<HTMLInputElement>('.form input[maxlength="100"]').element.value).toBe(
      "拠点メンバー現在位置",
    );
    expect(
      wrapper.get<HTMLInputElement>('input[aria-label="現在の共有URL"]').element.value,
    ).toContain("/live/public-map-1");

    const urlField = wrapper.get<HTMLInputElement>('input[aria-label="現在の共有URL"]');
    expect(new URL(urlField.element.value).searchParams.get("is_check_overlay")).toBe("false");
    await wrapper.get(".overlay-toggle input").setValue(true);
    expect(new URL(urlField.element.value).searchParams.get("is_check_overlay")).toBe("true");
    const originalNavigator = navigator;
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      await wrapper
        .findAll("button")
        .find((button) => button.text() === "コピー")!
        .trigger("click");
      await flushPromises();
      expect(writeText).toHaveBeenCalledWith(urlField.element.value);
    } finally {
      vi.stubGlobal("navigator", originalNavigator);
    }
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "開く")!
      .trigger("click");
    expect(open).toHaveBeenCalledWith(urlField.element.value, "_blank", "noopener,noreferrer");
    open.mockRestore();
    await wrapper.get(".overlay-toggle input").setValue(false);
    expect(new URL(urlField.element.value).searchParams.get("is_check_overlay")).toBe("false");

    const update = wrapper.findAll("button").find((button) => button.text() === "設定を更新");
    await update?.trigger("click");
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith(
      "/api/admin/live-maps/map-1",
      expect.objectContaining({
        name: "拠点メンバー現在位置",
        members: [expect.objectContaining({ display_name: "担当者A" })],
        password_action: "remove",
      }),
    );
    const messageModal = wrapper.get("#overlay-message");
    expect(messageModal.attributes("style") ?? "").not.toContain("display: none");
    expect(messageModal.text()).toContain("共有マップを更新しました");

    await wrapper.get(".btn-modal-yes").trigger("click");
    expect(wrapper.get("#overlay-message").attributes("style")).toContain("display: none");
  });

  it("任意の共有パスワードを設定して作成できる", async () => {
    mockLoad([]);
    const wrapper = mount(AdminLiveMaps);
    await flushPromises();

    await wrapper.get<HTMLInputElement>(".password-toggle input").setValue(true);
    await wrapper.get<HTMLInputElement>('input[type="password"]').setValue("share-pass");
    await wrapper.get(".save-button").trigger("click");
    await flushPromises();

    expect(api.post).toHaveBeenCalledWith(
      "/api/admin/live-maps",
      expect.objectContaining({
        password_action: "set",
        share_password: "share-pass",
      }),
    );
  });

  it("共有対象は最大100件まで選択できる", async () => {
    const locationAccounts = Array.from({ length: 101 }, (_, index) => ({
      ...account,
      user_id: `user-${index + 1}`,
      username: `location-user-${index + 1}`,
    }));
    mockLoad([], locationAccounts);
    const wrapper = mount(AdminLiveMaps);
    await flushPromises();

    const checkboxes = wrapper.findAll<HTMLInputElement>(
      'input[type="checkbox"][aria-label$="を共有対象にする"]',
    );
    expect(checkboxes).toHaveLength(101);
    expect(checkboxes.filter((checkbox) => checkbox.element.checked)).toHaveLength(100);
    expect(checkboxes[100]!.element.disabled).toBe(true);
    expect(wrapper.text()).toContain("100 / 最大100件を選択");

    await checkboxes[0]!.setValue(false);
    expect(checkboxes[100]!.element.disabled).toBe(false);
  });
});

it("タイル使用設定を復元・保存し、初期表示の操作は保存済み設定に従う", async () => {
  const saved = {
    id: "map-1",
    name: "map",
    expires_at: "2099-01-01T00:00:00Z",
    revoked_at: null,
    share_url: "/live/map-1",
    is_password_protected: false,
    use_tile_overlays: false,
    member_count: 1,
    members: [{ user_id: "user-1", display_name: "user", marker_color: "#1a73e8" }],
  };
  mockLoad([saved]);
  api.put.mockImplementation(async (_url, payload) => {
    saved.use_tile_overlays = payload.use_tile_overlays;
    mockLoad([{ ...saved }]);
    return {};
  });
  const wrapper = mount(AdminLiveMaps);
  await flushPromises();
  const usage = wrapper.get<HTMLInputElement>(".tile-usage-toggle input");
  const initial = wrapper.get<HTMLInputElement>(".overlay-toggle input");
  expect(usage.element.checked).toBe(false);
  expect(initial.element.disabled).toBe(true);
  await usage.setValue(true);
  expect(initial.element.disabled).toBe(true);
  const save = () =>
    wrapper
      .findAll("button")
      .find((b) => b.text() === "設定を更新")!
      .trigger("click");
  await save();
  await flushPromises();
  expect(api.put).toHaveBeenLastCalledWith(
    expect.any(String),
    expect.objectContaining({ use_tile_overlays: true }),
  );
  expect(initial.element.disabled).toBe(false);
  await initial.setValue(true);
  await usage.setValue(false);
  await save();
  await flushPromises();
  expect(initial.element.disabled).toBe(true);
  expect(
    new URL(
      wrapper.get<HTMLInputElement>('input[aria-label="現在の共有URL"]').element.value,
    ).searchParams.get("is_check_overlay"),
  ).toBe("false");
  wrapper.unmount();
  const restored = mount(AdminLiveMaps);
  await flushPromises();
  expect(restored.get<HTMLInputElement>(".tile-usage-toggle input").element.checked).toBe(false);
  restored.unmount();
});

describe("ライブマップの所属グループ", () => {
  const second = { ...account, user_id: "user-2", username: "待機者" };
  const savedGroup = { id: "10000000-0000-4000-8000-000000000001", name: "巡回班" };
  const saved = {
    id: "map-1",
    name: "共有",
    expires_at: "2099-01-01T00:00:00Z",
    share_url: "/live/public",
    groups: [savedGroup],
    members: [
      {
        user_id: account.user_id,
        display_name: "担当者",
        marker_color: "#123456",
        group_id: savedGroup.id,
      },
    ],
  };
  async function openGroups(wrapper: ReturnType<typeof mount>) {
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "グループを管理")!
      .trigger("click");
    return wrapper.get('[aria-labelledby="live-groups-title"]');
  }

  it("グループがなければ従来の列を表示し、追加を適用して共有対象に割り当てる", async () => {
    mockLoad([], [account, second]);
    const wrapper = mount(AdminLiveMaps);
    await flushPromises();
    expect(wrapper.get(".accounts-card thead").text()).not.toContain("所属グループ");
    const dialog = await openGroups(wrapper);
    await dialog
      .findAll("button")
      .find((button) => button.text() === "グループを追加")!
      .trigger("click");
    await dialog.get("input").setValue(" 巡回班 ");
    await dialog.get("form").trigger("submit");
    expect(api.post).not.toHaveBeenCalled();
    const selects = wrapper.findAll<HTMLSelectElement>(".accounts-card select");
    expect(selects).toHaveLength(2);
    expect(selects[0]!.element.selectedOptions[0]!.text).toBe("未所属");
    const id = selects[0]!.element.options[1]!.value;
    expect(id).toMatch(/^[0-9a-f-]{14}4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await selects[0]!.setValue(id);
    await wrapper.get(".save-button").trigger("click");
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith(
      "/api/admin/live-maps",
      expect.objectContaining({
        groups: [{ id, name: "巡回班" }],
        members: [
          expect.objectContaining({ user_id: account.user_id, group_id: id }),
          expect.objectContaining({ user_id: second.user_id, group_id: null }),
        ],
      }),
    );
    wrapper.unmount();
  });

  it("改名・削除・キャンセルを下書きに反映し、削除しても同じ共有マップのメンバーに残す", async () => {
    mockLoad([saved], [account, second]);
    const wrapper = mount(AdminLiveMaps);
    await flushPromises();
    const url = wrapper.get<HTMLInputElement>('input[aria-label="現在の共有URL"]').element.value;
    expect(wrapper.findAll(".accounts-card select")).toHaveLength(1);
    expect(wrapper.get<HTMLSelectElement>(".accounts-card select").element.value).toBe(
      savedGroup.id,
    );
    let dialog = await openGroups(wrapper);
    await dialog.get("input").setValue("営業班");
    await dialog.get("form").trigger("submit");
    expect(
      wrapper.get<HTMLSelectElement>(".accounts-card select").element.selectedOptions[0]!.text,
    ).toBe("営業班");
    dialog = await openGroups(wrapper);
    await dialog.get('[aria-label="営業班を削除"]').trigger("click");
    expect(dialog.get('[role="status"]').text()).toContain("所属する1件は未所属");
    await dialog
      .findAll("button")
      .find((button) => button.text() === "キャンセル")!
      .trigger("click");
    expect(wrapper.get<HTMLSelectElement>(".accounts-card select").element.value).toBe(
      savedGroup.id,
    );
    dialog = await openGroups(wrapper);
    await dialog.get('[aria-label="営業班を削除"]').trigger("click");
    await dialog.get("form").trigger("submit");
    expect(wrapper.get(".accounts-card thead").text()).not.toContain("所属グループ");
    expect(api.put).not.toHaveBeenCalled();
    await wrapper.get(".save-button").trigger("click");
    await flushPromises();
    expect(api.put).toHaveBeenCalledWith(
      "/api/admin/live-maps/map-1",
      expect.objectContaining({
        groups: [],
        members: [expect.objectContaining({ user_id: account.user_id, group_id: null })],
      }),
    );
    expect(api.post).not.toHaveBeenCalled();
    expect(wrapper.get<HTMLInputElement>('input[aria-label="現在の共有URL"]').element.value).toBe(
      url,
    );
    wrapper.unmount();
  });

  it("空の名前、前後の空白を除いた重複名、101文字以上を適用できない", async () => {
    mockLoad([saved]);
    const wrapper = mount(AdminLiveMaps);
    await flushPromises();
    const dialog = await openGroups(wrapper);
    await dialog
      .findAll("button")
      .find((button) => button.text() === "グループを追加")!
      .trigger("click");
    const nameInput = dialog.findAll("input")[1]!;
    for (const [name, message] of [
      [" ", "1〜100文字"],
      [" 巡回班 ", "同じグループ名"],
      ["🐱".repeat(101), "1〜100文字"],
    ]) {
      await nameInput.setValue(name);
      await dialog.get("form").trigger("submit");
      expect(dialog.get('[role="alert"]').text()).toContain(message);
    }
    await nameInput.setValue("🐱".repeat(100));
    await dialog.get("form").trigger("submit");
    expect(wrapper.find('[aria-labelledby="live-groups-title"]').exists()).toBe(false);
    expect(wrapper.get(".accounts-card select").text()).toContain("🐱".repeat(100));
    wrapper.unmount();
  });
});

describe("ライブマップの公開レイヤ選択", () => {
  function setup(other = false) {
    const saved = {
      id: "map-1",
      name: "共有",
      expires_at: "2026-09-13T12:00:00Z",
      share_url: "/live/public",
      is_password_protected: false,
      use_tile_overlays: true,
      members: [{ user_id: account.user_id, display_name: "共有者", marker_color: "#123456" }],
      layer_ids: other ? [] : ["a"],
      layers_configured_by_other: other,
    };
    api.get.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.endsWith("live-map-layers")
          ? [
              { id: "a", layer_name: "自分のレイヤ" },
              { id: "b", layer_name: "追加レイヤ" },
            ]
          : url.endsWith("live-locations")
            ? [account]
            : [saved],
      }),
    );
    return mount(AdminLiveMaps);
  }
  const click = async (wrapper: ReturnType<typeof mount>, text: string) => {
    await wrapper
      .findAll("button")
      .find((button) => button.text() === text)!
      .trigger("click");
    await flushPromises();
  };
  it("他の管理者の設定は未操作・キャンセル時に維持し、適用時だけ置き換える", async () => {
    const wrapper = setup(true);
    await flushPromises();
    expect(wrapper.text()).toContain("別の管理者がレイヤを設定");
    await click(wrapper, "設定を更新");
    expect(api.put.mock.lastCall![1]).not.toHaveProperty("layer_ids");
    await click(wrapper, "レイヤ（マーカー・図形）を追加");
    expect(wrapper.get<HTMLInputElement>('input[value="a"]').element.checked).toBe(false);
    await wrapper.get('input[value="a"]').setValue(true);
    await click(wrapper, "キャンセル");
    await click(wrapper, "設定を更新");
    expect(api.put.mock.lastCall![1]).not.toHaveProperty("layer_ids");
    await click(wrapper, "レイヤ（マーカー・図形）を追加");
    expect(wrapper.get<HTMLInputElement>('input[value="a"]').element.checked).toBe(false);
    await wrapper.get('input[value="b"]').setValue(true);
    const count = api.put.mock.calls.length;
    await click(wrapper, "選択を適用");
    expect(api.put.mock.calls).toHaveLength(count);
    await click(wrapper, "設定を更新");
    expect(api.put.mock.lastCall![1].layer_ids).toEqual(["b"]);
    wrapper.unmount();
  });
  it("保存した選択を復元し、全解除を空配列で送信する", async () => {
    const wrapper = setup();
    await flushPromises();
    await click(wrapper, "レイヤ（マーカー・図形）を追加");
    expect(wrapper.get<HTMLInputElement>('input[value="a"]').element.checked).toBe(true);
    await wrapper.get('input[value="a"]').setValue(false);
    await click(wrapper, "選択を適用");
    await click(wrapper, "設定を更新");
    expect(api.put.mock.lastCall![1].layer_ids).toEqual([]);
    wrapper.unmount();
  });
  it("取得失敗時は選択を適用できない", async () => {
    const wrapper = setup();
    await flushPromises();
    api.get.mockRejectedValueOnce(new Error("network"));
    await click(wrapper, "レイヤ（マーカー・図形）を追加");
    expect(
      wrapper
        .findAll("button")
        .find((button) => button.text() === "選択を適用")!
        .attributes("disabled"),
    ).toBeDefined();
    await click(wrapper, "キャンセル");
    await click(wrapper, "設定を更新");
    expect(api.put.mock.lastCall![1]).not.toHaveProperty("layer_ids");
    wrapper.unmount();
  });
});

describe("共有リンク管理の失敗と確認操作", () => {
  it.each([
    [20, "共有中", "is-live"],
    [21, "更新遅延", "is-delayed"],
    [120, "更新遅延", "is-delayed"],
    [121, "オフライン", "is-offline"],
  ])("固定UTC時刻から受信状態の境界を判定する: %s秒", async (seconds, label, className) => {
    const fixedNow = Date.parse("2026-01-01T00:00:00Z");
    mockLoad(
      [],
      [{ ...account, received_at: new Date(fixedNow - Number(seconds) * 1000).toISOString() }],
    );
    const w = mount(AdminLiveMaps);
    await flushPromises();
    const status = w.findAll(".status-badge").find((element) => element.text() === label)!;
    expect(status).toBeDefined();
    expect(status.classes()).toContain(className);
    w.unmount();
  });
  const saved = {
    id: "map-1",
    name: "共有",
    expires_at: "2099-01-01T00:00:00Z",
    revoked_at: null,
    share_url: "/live/old",
    is_password_protected: false,
    members: [{ user_id: account.user_id, display_name: "共有者", marker_color: "#123456" }],
  };
  const click = async (w: ReturnType<typeof mount>, text: string) => {
    await w
      .findAll("button")
      .find((b) => b.text() === text)!
      .trigger("click");
    await flushPromises();
  };
  it.each(["revoke", "rotate"] as const)(
    "リンク操作は確認後だけ実行し、失敗を通知する: %s",
    async (action) => {
      mockLoad([saved]);
      const w = mount(AdminLiveMaps);
      await flushPromises();
      const label = action === "revoke" ? "共有リンクを失効" : "共有URLを再発行";
      await click(w, label);
      const confirmation = w.getComponent(ConfirmModal);
      confirmation.vm.$emit("cancel");
      await flushPromises();
      expect(api.delete).not.toHaveBeenCalled();
      expect(api.post).not.toHaveBeenCalled();
      await click(w, label);
      if (action === "revoke") api.delete.mockRejectedValueOnce(new Error("offline"));
      else api.post.mockRejectedValueOnce(new Error("offline"));
      confirmation.vm.$emit("confirm");
      await flushPromises();
      expect(w.text()).toContain(action === "revoke" ? "失効できません" : "再発行できません");
      await click(w, label);
      confirmation.vm.$emit("confirm");
      await flushPromises();
      expect(w.text()).toContain(action === "revoke" ? "失効しました" : "新しい共有リンク");
      w.unmount();
    },
  );
  it("入力不足と短い共有パスワードを送信せず、保存競合を通知する", async () => {
    mockLoad([]);
    const w = mount(AdminLiveMaps);
    await flushPromises();
    await w.get('.form input[maxlength="100"]').setValue("");
    await click(w, "共有リンクを発行");
    expect(api.post).not.toHaveBeenCalled();
    expect(w.text()).toContain("地図名、有効期限");
    await w.get('.form input[maxlength="100"]').setValue("共有");
    await w.get(".password-toggle input").setValue(true);
    await w.get('input[type="password"]').setValue("abc");
    await click(w, "共有リンクを発行");
    expect(api.post).not.toHaveBeenCalled();
    expect(w.text()).toContain("4文字以上");
    await w.get('input[type="password"]').setValue("valid");
    api.post.mockRejectedValueOnce({ response: { status: 409 } });
    await click(w, "共有リンクを発行");
    expect(w.text()).toContain("すでに発行");
    w.unmount();
  });
  it("一覧取得とURLコピーの失敗を通知する", async () => {
    api.get.mockRejectedValueOnce(new Error("offline"));
    const failed = mount(AdminLiveMaps);
    await flushPromises();
    expect(failed.text()).toContain("取得できません");
    failed.unmount();
    mockLoad([saved]);
    const w = mount(AdminLiveMaps);
    await flushPromises();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    await click(w, "コピー");
    expect(w.text()).toContain("手動でコピー");
    w.unmount();
  });
});
