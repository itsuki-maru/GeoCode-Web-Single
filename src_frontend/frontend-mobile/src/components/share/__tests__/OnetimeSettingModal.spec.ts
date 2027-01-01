import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import OnetimeSettingModal from "../OnetimeSettingModal.vue";
import apiClient from "@/axiosClient";

vi.mock("@/axiosClient", () => ({ default: { post: vi.fn() } }));

const existing = {
  id: "existing",
  url: "/onetime/existing",
  expiration: "2099-01-01T12:00:00",
  label: null as string | null,
  is_password_protected: true,
  is_snapshot: false,
};

function openForm(target: typeof existing | null = null) {
  return mount(OnetimeSettingModal, {
    props: {
      isOpen: true,
      target,
      layerList: new Map([
        [
          "layer",
          {
            id: "layer",
            user_id: "owner",
            name: "調査レイヤ",
            is_master: false,
            marker_icon_id: null,
            marker_icon_filename: null,
          },
        ],
      ]),
    },
  });
}

beforeEach(() => {
  vi.mocked(apiClient.post).mockResolvedValue({
    data: { id: "share", url: "/onetime/share", expiration: "2099-01-01T12:00:00" },
  });
});

describe("通常共有の発行・更新", () => {
  it.each([
    ["新規発行", null],
    ["更新", existing],
  ] as const)(
    "%sの「閉じる」は見出しと同じヘッダーに置き、下部は実行ボタンだけにする",
    async (action, target) => {
      const w = openForm(target);
      const header = w.get("header.mobile-inline-header");
      expect(header.get("h2").text()).toBe(`共有マップの${action}`);
      const close = header.get("button.compact-modal-close");
      expect(close.text()).toBe("閉じる");
      expect(w.findAll(".btn-zone button")).toHaveLength(1);
      expect(w.get(".btn-zone .share-submit").text()).toBe(action);
      await w.get(".base-modal-overlay").trigger("click");
      expect(w.emitted("close")).toBeUndefined();
      await close.trigger("click");
      expect(w.emitted("close")).toHaveLength(1);
      expect(apiClient.post).not.toHaveBeenCalled();
      w.unmount();
    },
  );

  it.each(["", "   "])("ラベルが空のときは発行しない", async (value) => {
    const w = openForm();
    await w.get("#checkedLayer-layer").setValue(true);
    await w.get("#share-label").setValue(value);
    await w.get(".share-submit").trigger("click");
    expect(apiClient.post).not.toHaveBeenCalled();
    w.unmount();
  });

  it("新規発行はラベルと選択したレイヤを送り、更新先を指定しない", async () => {
    const w = openForm();
    await w.get("#share-label").setValue("  現地調査  ");
    await w.get("#checkedLayer-layer").setValue(true);
    await w.get("#share-password").setValue("password");
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(apiClient.post).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/\/onetimeurl\/generate$/),
      {
        label: "現地調査",
        minutes: 60,
        layers: ["layer"],
        share_password: "password",
        update_url: false,
        include_shapes: false,
        include_tile_overlays: false,
      },
    );
    expect(w.emitted("generated")).toHaveLength(1);
    w.unmount();
  });

  it.each([
    [null, "", null],
    [null, "旧リンク", "旧リンク"],
    ["現場A", "現場B", "現場B"],
  ])("更新は選択した共有IDとラベルを送る（%s → %s）", async (initial, input, expected) => {
    const w = openForm({ ...existing, label: initial });
    expect((w.get("#share-label").element as HTMLInputElement).value).toBe(initial ?? "");
    await w.get("#share-label").setValue(input);
    await w.get("#checkedLayer-layer").setValue(true);
    await w.get("#include-tile-overlays").setValue(true);
    await w.get("#include-shapes").setValue(true);
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(apiClient.post).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({
        label: expected,
        update_url: true,
        target_id: existing.id,
        include_tile_overlays: true,
        include_shapes: true,
      }),
    );
    w.unmount();
  });

  it.each([
    ["", "数値を入力"],
    ["5", "10分以上"],
    ["60", "レイヤが選択"],
  ])("不正な発行条件を送信しない: %s", async (value, text) => {
    const w = openForm();
    await w.get("#share-label").setValue("調査");
    await w.get("#minits").setValue(value);
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(apiClient.post).not.toHaveBeenCalled();
    expect(w.emitted("message")!.flat().join()).toContain(text);
    w.unmount();
  });

  it("一覧を開いた後に失効した行の更新では、再発行せず一覧へ案内する", async () => {
    const w = openForm(existing);
    await w.get("#checkedLayer-layer").setValue(true);
    vi.mocked(apiClient.post).mockRejectedValueOnce({ response: { status: 404 } });
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(apiClient.post).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({ target_id: existing.id, update_url: true }),
    );
    expect(w.emitted("generated")).toBeUndefined();
    expect(w.emitted("message")).toEqual([
      ["この共有URLは失効または期限切れです。一覧に戻ってください。"],
    ]);
    w.unmount();
  });

  it("発行中は閉じられず、失敗後は入力内容を保持して再試行できる", async () => {
    const w = openForm();
    await w.get("#share-label").setValue("現地");
    await w.get("#checkedLayer-layer").setValue(true);
    let fail!: (reason: Error) => void;
    vi.mocked(apiClient.post).mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    await w.get(".share-submit").trigger("click");
    const close = w.get("header button.compact-modal-close");
    expect(close.attributes("disabled")).toBeDefined();
    await close.trigger("click");
    expect(w.emitted("close")).toBeUndefined();
    fail(new Error("offline"));
    await flushPromises();
    expect(close.attributes("disabled")).toBeUndefined();
    expect(w.emitted("generated")).toBeUndefined();
    expect((w.get("#share-label").element as HTMLInputElement).value).toBe("現地");
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(w.emitted("generated")).toHaveLength(1);
    w.unmount();
  });
});
