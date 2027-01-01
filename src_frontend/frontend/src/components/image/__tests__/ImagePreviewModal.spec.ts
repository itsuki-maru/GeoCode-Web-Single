import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markTokenRotationError } from "../../../../../template-scripts/src/auth/authErrors";
const deps = vi.hoisted(() => ({ remove: vi.fn(), deleteImage: vi.fn(), panzoom: vi.fn() }));
vi.mock("@panzoom/panzoom", () => ({ default: deps.panzoom }));
vi.mock("@/axiosClient", () => ({
  default: { delete: deps.remove, isAxiosError: (e: any) => !!e?.isAxiosError },
}));
vi.mock("@/stores/images", () => ({ useImageStore: () => ({ deleteImage: deps.deleteImage }) }));
vi.mock("@/setting", () => ({ baseUrl: "https://media.test" }));
import Modal from "../ImagePreviewModal.vue";
import Confirm from "@/components/common/ConfirmModal.vue";
import { imageDeleteUrl } from "@/router/urls";
enableAutoUnmount(afterEach);
beforeEach(() => {
  deps.remove.mockResolvedValue({ data: {} });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
const render = (props = {}) =>
  mount(Modal, {
    props: { isOpen: true, imageFilename: "photo.png", imageId: "image-7", ...props },
  });
async function confirmDelete(wrapper: ReturnType<typeof render>) {
  await wrapper.get(".preview-content .btn-zone button").trigger("click");
  expect(wrapper.getComponent(Confirm).props("isOpen")).toBe(true);
  await wrapper
    .getComponent(Confirm)
    .findAll("button")
    .find((b) => b.text() === "削除")!
    .trigger("click");
  await flushPromises();
}

it("一覧からの削除はファイルを読み込まず、確認後だけ実行する", async () => {
  const wrapper = render({ imageFilename: "" });
  expect(wrapper.find("img, video").exists()).toBe(false);
  const confirm = wrapper.getComponent(Confirm);
  expect(confirm.props("isOpen")).toBe(true);
  expect(deps.remove).not.toHaveBeenCalled();
  confirm.vm.$emit("confirm");
  await flushPromises();
  expect(deps.remove).toHaveBeenCalledWith(imageDeleteUrl + "/image-7");
  expect(deps.deleteImage).toHaveBeenCalledWith("image-7");
  expect(wrapper.emitted("close")).toHaveLength(1);
});

describe("画像プレビューのパン・ズーム", () => {
  const marker = { readOnly: true, imageFilename: "/static/images/photo.png", imageId: "" };
  const previews = [
    { name: "マーカー", props: marker, video: "/static/images/clip.MP4" },
    { name: "ファイル一覧", props: {}, video: "clip.MP4" },
  ];
  async function loadImage(wrapper: ReturnType<typeof render>, width = 1920, height = 1080) {
    const image = wrapper.get("img");
    Object.defineProperties(image.element, {
      naturalWidth: { value: width },
      naturalHeight: { value: height },
    });
    const instance = {
      zoomWithWheel: vi.fn(),
      getPan: vi.fn(() => ({ x: 120, y: -50 })),
      pan: vi.fn(),
      destroy: vi.fn(),
    };
    deps.panzoom.mockReturnValueOnce(instance);
    await image.trigger("load");
    return { ...instance, image: image.element, viewport: image.element.parentElement! };
  }
  const wheel = (target: Element) =>
    target.dispatchEvent(
      new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100 }),
    );

  it.each(previews)(
    "$name の画像を1〜10倍でズームでき、再表示しても操作が重複しない",
    async ({ props }) => {
      const wrapper = render(props);
      expect(deps.panzoom).not.toHaveBeenCalled();
      const first = await loadImage(wrapper);
      expect(first.image.draggable).toBe(false);
      expect(deps.panzoom).toHaveBeenCalledExactlyOnceWith(
        first.image,
        expect.objectContaining({ contain: "outside", minScale: 1, maxScale: 10 }),
      );
      wheel(first.image);
      expect(first.zoomWithWheel).toHaveBeenCalledExactlyOnceWith(expect.any(WheelEvent));

      await wrapper.setProps({ isOpen: false });
      expect(first.destroy).toHaveBeenCalledOnce();
      wheel(first.viewport);
      expect(first.zoomWithWheel).toHaveBeenCalledOnce();

      await wrapper.setProps({ isOpen: true });
      const reopened = await loadImage(wrapper);
      expect(reopened.image).not.toBe(first.image);
      expect(deps.panzoom).toHaveBeenCalledTimes(2);
      wheel(reopened.image);
      expect(reopened.zoomWithWheel).toHaveBeenCalledOnce();
      expect(first.zoomWithWheel).toHaveBeenCalledOnce();
    },
  );

  it("枠外までドラッグでき、ウィンドウのサイズ変更時は移動範囲を再計算する", async () => {
    const wrapper = render(marker);
    const preview = await loadImage(wrapper);
    preview.image.setPointerCapture = vi.fn();
    preview.image.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 5 }));
    expect(preview.image.setPointerCapture).toHaveBeenCalledWith(5);

    window.dispatchEvent(new Event("resize"));
    expect(preview.pan).toHaveBeenCalledExactlyOnceWith(120, -50);
    await wrapper.setProps({ isOpen: false });
    window.dispatchEvent(new Event("resize"));
    expect(preview.pan).toHaveBeenCalledOnce();
  });

  it("画像を切り替えると縦横比を更新し、前の画像の操作を解除する", async () => {
    const wrapper = render(marker);
    const first = await loadImage(wrapper, 2560, 1440);
    expect(first.image.style.getPropertyValue("--image-ratio")).toBe(String(16 / 9));
    await wrapper.setProps({ imageFilename: "/static/images/next.png" });
    expect(first.destroy).toHaveBeenCalledOnce();
    const second = await loadImage(wrapper, 1440, 2560);
    expect(second.image.style.getPropertyValue("--image-ratio")).toBe(String(9 / 16));
    wheel(second.image);
    expect(first.zoomWithWheel).not.toHaveBeenCalled();
    expect(second.zoomWithWheel).toHaveBeenCalledOnce();

    wrapper.unmount();
    expect(second.destroy).toHaveBeenCalledOnce();
    wheel(second.viewport);
    expect(second.zoomWithWheel).toHaveBeenCalledOnce();
  });

  it.each(previews)(
    "$name で動画に切り替えるとズームを解除して再生コントロールを表示する",
    async ({ props, video }) => {
      const wrapper = render(props);
      expect(wrapper.get("img").attributes("src")).toBe(
        "https://media.test/static/images/photo.png",
      );
      const preview = await loadImage(wrapper);
      await wrapper.setProps({ imageFilename: video });
      expect(preview.destroy).toHaveBeenCalledOnce();
      expect(deps.panzoom).toHaveBeenCalledOnce();
      expect(wrapper.find("img").exists()).toBe(false);
      expect(wrapper.get("video").attributes("controls")).toBeDefined();
      expect(wrapper.get("video").attributes("src")).toBe(
        "https://media.test/static/images/clip.MP4",
      );
      await wrapper.setProps({ imageFilename: "" });
      expect(wrapper.find("video, img").exists()).toBe(false);
    },
  );

  it("ファイル一覧でズーム後も削除と閉じるボタンを使える", async () => {
    const wrapper = render();
    const preview = await loadImage(wrapper);
    wheel(preview.image);
    const close = wrapper.get(".preview-header button.compact-modal-close");
    expect(close.text()).toBe("閉じる");
    expect(wrapper.get(".preview-content .btn-zone").text()).toBe("削除");
    const remove = wrapper.get(".preview-content .btn-zone button");
    expect(remove.classes()).not.toContain("compact-modal-close");
    await remove.trigger("click");
    const confirm = wrapper.getComponent(Confirm);
    expect(confirm.props("isOpen")).toBe(true);
    expect(deps.remove).not.toHaveBeenCalled();
    await confirm
      .findAll("button")
      .find((b) => b.text() === "閉じる")!
      .trigger("click");
    expect(confirm.props("isOpen")).toBe(false);
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(preview.destroy).not.toHaveBeenCalled();

    await close.trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
    expect(deps.remove).not.toHaveBeenCalled();
  });
});

describe("media preview and deletion", () => {
  it("offers no destructive controls for a read-only preview", () => {
    const wrapper = render({ readOnly: true, imageFilename: "/public/photo.png" });
    expect(wrapper.get("img").attributes("src")).toBe("https://media.test/public/photo.png");
    expect(wrapper.find(".preview-header").exists()).toBe(false);
    expect(wrapper.find(".preview-content button").exists()).toBe(false);
    expect(deps.remove).not.toHaveBeenCalled();
  });
  it("removes the store entry only after the server confirms deletion", async () => {
    let resolve!: (value: any) => void;
    deps.remove.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const wrapper = render();
    await confirmDelete(wrapper);
    expect(deps.remove).toHaveBeenCalledWith(`${imageDeleteUrl}/image-7`);
    expect(deps.deleteImage).not.toHaveBeenCalled();
    resolve({ data: {} });
    await flushPromises();
    expect(deps.deleteImage).toHaveBeenCalledWith("image-7");
    expect(wrapper.emitted("message")).toContainEqual(["削除しました。"]);
    expect(wrapper.emitted("close")).toHaveLength(1);
  });
  it("Cookie更新中の401ではログアウトせず画像を保持する", async () => {
    const error = { isAxiosError: true, response: { status: 401 } };
    markTokenRotationError(error);
    deps.remove.mockRejectedValueOnce(error);
    const wrapper = render();
    await confirmDelete(wrapper);
    expect(deps.deleteImage).not.toHaveBeenCalled();
    expect(wrapper.emitted("loginRedirect")).toBeUndefined();
    expect(wrapper.emitted("message")).toEqual([
      ["画像を削除できませんでした。再試行してください。"],
    ]);
  });

  it("does not send a deletion with an empty image ID", async () => {
    const wrapper = render({ imageId: "" });
    await confirmDelete(wrapper);
    expect(deps.remove).not.toHaveBeenCalled();
    expect(wrapper.getComponent(Confirm).props("isOpen")).toBe(false);
  });
  it.each([
    [{ isAxiosError: true, response: { status: 400, data: "invalid image" } }, "message"],
    [{ isAxiosError: true, response: { status: 401, data: {} } }, "loginRedirect"],
    [{ isAxiosError: true, response: { status: 500, data: {} } }, null],
    [{ isAxiosError: true }, null],
    [new Error("offline"), null],
  ])("does not remove the local entry after a failed deletion (%j)", async (error, event) => {
    deps.remove.mockRejectedValueOnce(error);
    const wrapper = render();
    await confirmDelete(wrapper);
    expect(deps.deleteImage).not.toHaveBeenCalled();
    if (event) expect(wrapper.emitted(event)).toHaveLength(1);
    expect(wrapper.emitted("message") ?? []).not.toContainEqual(["削除しました。"]);
  });
});
