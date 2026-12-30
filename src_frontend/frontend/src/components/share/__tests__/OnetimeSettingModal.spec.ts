import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import OnetimeSettingModal from "../OnetimeSettingModal.vue";
import apiClient from "@/axiosClient";
import { shareSnapshotFixture } from "./share-snapshot-fixture";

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
      const header = w.get("header.modal-header");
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

  it("発行失敗後も入力内容を保持して再試行できる", async () => {
    const w = openForm();
    await w.get("#share-label").setValue("現地");
    await w.get("#checkedLayer-layer").setValue(true);
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error("offline"));
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(w.emitted("generated")).toBeUndefined();
    expect((w.get("#share-label").element as HTMLInputElement).value).toBe("現地");
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(w.emitted("generated")).toHaveLength(1);
    w.unmount();
  });
});

describe("現在の地図のスナップショット共有", () => {
  const open = (snapshot = shareSnapshotFixture(), target: typeof existing | null = null) =>
    mount(OnetimeSettingModal, {
      props: { isOpen: true, layerList: new Map(), snapshot, target, zIndex: 20 },
    });
  it("共有先の既定背景への切り替えを発行結果に引き継ぐ", async () => {
    const w = open();
    await w.get("#share-label").setValue("全画面共有");
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: {
        id: "share",
        url: "/onetime/share",
        expiration: "2026-12-01T00:00:00",
        background_replaced: true,
      },
    });
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(w.emitted("generated")?.[0]).toEqual([
      window.location.origin + "/onetime/share",
      "share",
      false,
      "2026-12-01T00:00:00",
      true,
    ]);
    w.unmount();
  });
  it("地図の対象と表示設定を確認し、通常共有の対象選択を出さずに保存する", async () => {
    const snapshot = shareSnapshotFixture();
    const expected = JSON.parse(JSON.stringify(snapshot));
    const w = open(snapshot);
    await w.get("#share-label").setValue("全画面共有");
    expect(w.find("table").exists()).toBe(false);
    expect(w.find("#include-shapes").exists()).toBe(false);
    expect(w.find("#include-tile-overlays").exists()).toBe(false);
    expect(w.get(".snapshot-summary").text()).toContain("マーカー 1件・図形 1件");
    expect(w.get(".snapshot-summary").text()).toContain("選択グループ");
    expect(w.get(".snapshot-summary").text()).toContain("標準地図");
    expect(w.get(".snapshot-summary").text()).toContain("浸水想定");
    expect(w.get(".base-modal-overlay").attributes("style")).toContain("z-index: 20");
    await w.get("#share-password").setValue("password");
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(apiClient.post).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      minutes: 60,
      layers: ["layer-a"],
      update_url: false,
      label: "全画面共有",
      share_password: "password",
      include_shapes: true,
      include_tile_overlays: true,
      snapshot: expected,
    });
    expect(w.emitted("generated")).toHaveLength(1);
    w.unmount();
  });

  it("v2の選択中のベクタ背景とstyle URLをAPIへ送信する", async () => {
    const snapshot = shareSnapshotFixture();
    snapshot.version = 2;
    snapshot.state.tileServerId = "2";
    snapshot.tileServers["2"] = {
      ...snapshot.tileServers["1"]!,
      id: 2,
      label: "ベクタ背景",
      kind: "vector",
      style_url: "https://styles.example.test/vector.json?key=public",
    };
    const expected = JSON.parse(JSON.stringify(snapshot));
    const w = open(snapshot);
    await w.get("#share-label").setValue("全画面共有");
    expect(w.get(".snapshot-summary").text()).toContain("ベクタ背景");
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(apiClient.post).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({ snapshot: expected }),
    );
    expect(w.emitted("generated")).toHaveLength(1);
    w.unmount();
  });

  it("送信中の連打とスナップショットの差し替えで共有対象を変えない", async () => {
    let complete!: (value: any) => void;
    vi.mocked(apiClient.post).mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    const snapshot = shareSnapshotFixture();
    const w = open(snapshot, { ...existing, is_snapshot: true });
    await w.get("#share-label").setValue("全画面共有");
    await w.get(".share-submit").trigger("click");
    await w.get(".share-submit").trigger("click");
    const replacement = shareSnapshotFixture();
    replacement.state.view.latitude = 40;
    await w.setProps({ snapshot: replacement });
    expect(apiClient.post).toHaveBeenCalledTimes(1);
    expect(vi.mocked(apiClient.post).mock.calls[0]![1]).toMatchObject({
      snapshot,
      update_url: true,
      target_id: existing.id,
    });
    expect(w.get(".snapshot-summary").text()).toContain("35.500000");
    expect((w.get("#share-password").element as HTMLInputElement).disabled).toBe(true);
    const close = w.get("header button.compact-modal-close");
    expect(close.text()).toBe("閉じる");
    expect(close.attributes("disabled")).toBeDefined();
    await close.trigger("click");
    expect(w.emitted("close")).toBeUndefined();
    complete({ data: { id: "share", url: "/onetime/share", expiration: "2026-12-01T00:00:00" } });
    await flushPromises();
    expect(w.emitted("generated")).toHaveLength(1);
    expect(close.attributes("disabled")).toBeUndefined();
    w.unmount();
  });

  it("0件の地図も保存でき、不正なスナップショットは通常共有へ切り替えない", async () => {
    const snapshot = shareSnapshotFixture();
    snapshot.layers = {};
    snapshot.markers = {};
    snapshot.shapes = [];
    snapshot.state.layerIds = [];
    snapshot.state.markerIds = [];
    snapshot.state.shapeIds = [];
    delete snapshot.state.coloring;
    const w = open(snapshot);
    await w.get("#share-label").setValue("全画面共有");
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(apiClient.post).toHaveBeenCalledTimes(1);
    expect(vi.mocked(apiClient.post).mock.calls[0]![1]).toMatchObject({
      layers: [],
      include_shapes: false,
      snapshot,
    });
    w.unmount();
    vi.mocked(apiClient.post).mockClear();
    const invalid = open({} as any);
    expect(invalid.get('[role="alert"]').text()).toContain("もう一度共有");
    expect(invalid.find("table").exists()).toBe(false);
    await invalid.get(".share-submit").trigger("click");
    expect(apiClient.post).not.toHaveBeenCalled();
    invalid.unmount();
  });

  it("保存失敗を表示して再試行でき、閉じた後の応答で完了画面を開かない", async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce({
      response: { status: 400, data: { error: "共有する図形を確認してください。" } },
    });
    const w = open();
    await w.get("#share-label").setValue("全画面共有");
    await w.get(".share-submit").trigger("click");
    await flushPromises();
    expect(w.emitted("message")!.flat()).toContain("共有する図形を確認してください。");
    expect(w.emitted("generated")).toBeUndefined();
    let complete!: (value: any) => void;
    vi.mocked(apiClient.post).mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    await w.get(".share-submit").trigger("click");
    await w.setProps({ isOpen: false });
    complete({ data: { id: "share", url: "/onetime/share", expiration: "2026-12-01T00:00:00" } });
    await flushPromises();
    expect(w.emitted("generated")).toBeUndefined();
    w.unmount();
  });
});
