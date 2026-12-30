import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const store = vi.hoisted(() => ({ imageList: new Map(), getById: vi.fn(), queryImage: vi.fn() }));
vi.mock("@/stores/images", () => ({ useImageStore: () => store }));
vi.mock("@/settingMobile", () => ({ baseUrl: "https://media.test", assetsUrl: "/assets/" }));
import Modal from "../ImageListModal.vue";
enableAutoUnmount(afterEach);
const items = [
  { id: "photo", filename: "photo.png", uuid_filename: "one.png", prefix: "!" },
  { id: "movie", filename: "movie.MP4", uuid_filename: "two.MP4", prefix: "?" },
  { id: "document", filename: "document.PDF", uuid_filename: "three.PDF", prefix: "" },
];
beforeEach(() => {
  store.imageList = new Map(items.map((item) => [item.id, item]));
  store.getById.mockImplementation((id) => store.imageList.get(id));
  store.queryImage.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
const render = (https = true, attached = false) =>
  mount(Modal, {
    props: { isOpen: true, isHttps: https, isEditingMapObject: false },
    ...(attached ? { attachTo: document.body } : {}),
  });
describe("media library actions", () => {
  it.each([true, false])(
    "モバイル版の一覧を小型のヘッダーボタンで閉じる（HTTPS %s）",
    async (https) => {
      const wrapper = render(https);
      expect(wrapper.get(".mobile-inline-header h2").text()).toBe("画像・動画・PDF・3D空間");
      expect(wrapper.find(".btn-zone").exists()).toBe(false);
      const close = wrapper.get(".modal-header button.modal-close-button");
      expect(close.classes()).toContain("compact-modal-close");
      expect(close.text()).toBe("閉じる");
      await close.trigger("click");
      expect(wrapper.emitted("close")).toHaveLength(1);
    },
  );
  it.each(items)("copies the correct $id markdown over HTTPS", async (item) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const wrapper = render();
    const row = wrapper.findAll("tbody tr")[items.indexOf(item)]!;
    await row.findAll("td")[0]!.trigger("click");
    expect(writeText).toHaveBeenCalledWith(
      `${item.prefix}[${item.filename}](https://media.test/static/images/${item.uuid_filename})`,
    );
    expect(wrapper.emitted("message")).toContainEqual(["クリップボードにコピーしました。"]);
  });
  it.each(items)("offers selectable markdown for $id over HTTP", async (item) => {
    const wrapper = render(false, true);
    const cell = wrapper.findAll("tbody tr")[items.indexOf(item)]!.findAll("td")[0]!;
    expect(cell.text()).toBe(
      `${item.prefix}[${item.filename}](https://media.test/static/images/${item.uuid_filename})`,
    );
    await cell.trigger("click");
    expect(window.getSelection()?.toString().trim()).toBe(cell.text());
    window.getSelection()?.removeAllRanges();
  });
  it.each(items)(
    "inserts the $id link only while editing, without also copying it",
    async (item) => {
      const writeText = vi.fn();
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      const wrapper = render();
      expect(wrapper.find(".insert").exists()).toBe(false);
      await wrapper.setProps({ isEditingMapObject: true });
      const row = wrapper.findAll("tbody tr")[items.indexOf(item)]!;
      expect(row.get(".file-name").text()).toBe(item.filename);
      await row.get(".insert").trigger("click");
      expect(wrapper.emitted("insert")).toEqual([
        [
          `${item.prefix}[${item.filename}](https://media.test/static/images/${item.uuid_filename})`,
        ],
      ]);
      expect(writeText).not.toHaveBeenCalled();
    },
  );
  it("searches the entered query and resets without deleting any library item", async () => {
    const wrapper = render();
    await wrapper.get("input").setValue("photo");
    await wrapper.get('[title="検索実行"]').trigger("click");
    await flushPromises();
    expect(store.queryImage).toHaveBeenLastCalledWith("photo");
    await wrapper.get('[title="検索結果をクリア"]').trigger("click");
    await flushPromises();
    expect(store.queryImage).toHaveBeenLastCalledWith("");
    expect(store.imageList.size).toBe(3);
  });
  it("keeps the library available after a failed search", async () => {
    store.queryImage.mockRejectedValueOnce(new Error("offline"));
    const wrapper = render();
    await wrapper.get('[title="検索実行"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll("tbody tr")).toHaveLength(3);
    expect(wrapper.emitted("close")).toBeUndefined();
  });
  it.each([true, false])(
    "forwards preview and deletion IDs without changing the source list (HTTPS %s)",
    async (https) => {
      const wrapper = render(https);
      for (const [index, item] of items.entries()) {
        const cells = wrapper.findAll("tbody tr")[index]!.findAll("td");
        await cells[1]!.trigger("click");
        await cells[2]!.trigger("click");
        expect(wrapper.emitted("preview")?.at(-1)).toEqual([item.uuid_filename, item.id]);
        expect(wrapper.emitted("delete")?.at(-1)).toEqual([item.id]);
      }
      expect(store.imageList.size).toBe(3);
    },
  );
  it("renders an empty library without a selectable or deletable row", () => {
    store.imageList = new Map();
    expect(render().findAll("tbody tr")).toHaveLength(0);
  });
  it("does not throw when HTTP selection has no selection object", async () => {
    vi.spyOn(window, "getSelection").mockReturnValue(null);
    const wrapper = render(false, true);
    await wrapper.findAll("tbody td")[0]!.trigger("click");
    expect(wrapper.emitted("message")).toBeUndefined();
  });
});

const savedId = "01913080-e977-7abc-8def-0123456789ab";
const spaces = [
  { kind: "spz", id: "room", filename: "室内[入り口].SpZ", uuid_filename: `${savedId}.spz` },
  { kind: "glb", id: "mesh", filename: "室内[入り口].GlB", uuid_filename: `${savedId}.glb` },
];

it("SPZとGLBの混在一覧を表示・検索しても本体を取得しない", async () => {
  const fetchFile = vi.fn();
  vi.stubGlobal("fetch", fetchFile);
  try {
    store.imageList = new Map(spaces.map((item) => [item.id, item]));
    const wrapper = render();
    expect(wrapper.findAll(".file-name").map((button) => button.text())).toEqual(
      spaces.map((space) => space.filename),
    );
    await wrapper.get("input[type=search]").setValue("室内");
    await wrapper.get('[title="検索実行"]').trigger("click");
    await flushPromises();
    expect(store.queryImage).toHaveBeenLastCalledWith("室内");
    expect(wrapper.find("[src*='/static/images/'], iframe, canvas").exists()).toBe(false);
    expect(wrapper.emitted("preview")).toBeUndefined();
    expect(fetchFile).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe.each(spaces)("3D空間の一覧（$kind）", (space) => {
  const viewerPath = `/images/${space.kind}/${space.uuid_filename}`;
  const defaultLink = `[3D空間を開く（室内\\[入り口\\]）](${viewerPath})`;
  beforeEach(() => {
    store.imageList = new Map([[space.id, space]]);
  });

  it.each([true, false])(
    "本体のURLをメディアに設定せず、明示操作でプレビューや削除を依頼する（HTTPS %s）",
    async (https) => {
      const wrapper = render(https);
      expect(wrapper.emitted("preview")).toBeUndefined();
      expect(
        wrapper
          .find("[src*='.spz'], [src*='.glb'], [src*='/static/images/'], iframe, canvas")
          .exists(),
      ).toBe(false);
      expect(wrapper.find(".insert").exists()).toBe(false);
      const preview = wrapper.get('[title="プレビュー"]');
      expect(preview.text()).toBe("");
      expect(preview.get("img").attributes("src")).toBe("/assets/3d_24.png");
      await preview.trigger("click");
      expect(wrapper.emitted("preview")).toEqual([[space.uuid_filename, space.id]]);
      await wrapper.get('[title="削除"]').trigger("click");
      expect(wrapper.emitted("delete")).toEqual([[space.id]]);
      expect(store.imageList.has(space.id)).toBe(true);
    },
  );

  it("他の形式と同じファイル名ボタンでコピーし、編集時は同じリンクを挿入する", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const wrapper = render();
    await wrapper.setProps({ isEditingMapObject: true });
    const cell = wrapper.get(".link-cell");
    expect(cell.find("input").exists()).toBe(false);
    expect(cell.findAll("button").map((button) => button.text())).toEqual([space.filename, "挿入"]);
    await cell.get(".file-name").trigger("click");
    await wrapper.get(".insert").trigger("click");
    expect(wrapper.emitted("insert")).toEqual([[defaultLink]]);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(defaultLink);
    expect(wrapper.emitted("preview")).toBeUndefined();
  });

  it("HTTPでは同じリンクを手動選択または挿入できる", async () => {
    const wrapper = render(false, true);
    await wrapper.setProps({ isEditingMapObject: true });
    expect(wrapper.get(".manual-link").text()).toBe(defaultLink);
    await wrapper.get(".manual-link").trigger("click");
    expect(window.getSelection()?.toString()).toBe(defaultLink);
    window.getSelection()?.removeAllRanges();
    await wrapper.get(".insert").trigger("click");
    expect(wrapper.emitted("insert")).toEqual([[defaultLink]]);
  });

  it("クリップボードの権限がなければ手動コピーに切り替える", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const wrapper = render(true, true);
    await wrapper.get(".file-name").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("message")).toBeUndefined();
    expect(wrapper.get(".manual-link").text()).toBe(defaultLink);
    expect(window.getSelection()?.toString()).toBe(defaultLink);
    window.getSelection()?.removeAllRanges();
  });

  it.each([
    `../invalid.${space.kind}`,
    `${space.uuid_filename}?query`,
    space.uuid_filename.toUpperCase(),
  ])("不正な保存名 %s でリンクの生成やプレビューを許可しない", async (saved) => {
    store.imageList = new Map([[space.id, { ...space, uuid_filename: saved }]]);
    const wrapper = render(false);
    await wrapper.setProps({ isEditingMapObject: true });
    expect(wrapper.find(".insert, .manual-link, [title='プレビュー']").exists()).toBe(false);
    await wrapper.findAll("td")[1]!.trigger("click");
    expect(wrapper.emitted("preview")).toBeUndefined();
    expect(wrapper.find('[title="削除"]').exists()).toBe(true);
  });
});
