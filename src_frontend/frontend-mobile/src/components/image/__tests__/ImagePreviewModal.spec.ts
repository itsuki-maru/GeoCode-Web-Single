import { enableAutoUnmount, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
const bindZoom = vi.hoisted(() => vi.fn(() => vi.fn()));
vi.mock("@/settingMobile", () => ({ baseUrl: "https://media.test" }));
vi.mock("../../../../../template-scripts/src/media/mobile-image-zoom", () => ({
  bindMobileImageZoom: bindZoom,
}));
import Modal from "../ImagePreviewModal.vue";
enableAutoUnmount(afterEach);
describe("mobile media preview", () => {
  it("静止画の切り替え・閉じる・破棄でズームを解除し、再表示時は初期状態で開始する", async () => {
    const wrapper = mount(Modal, {
      props: { isOpen: false, imageSrc: "first.png", imageId: "one" },
    });
    expect(bindZoom).not.toHaveBeenCalled();
    await wrapper.setProps({ isOpen: true });
    const first = wrapper.get(".image-stage > .zoom-viewport > img").element;
    expect(bindZoom).toHaveBeenCalledExactlyOnceWith(first);
    await wrapper.setProps({ imageSrc: "second.jpg" });
    expect(bindZoom.mock.results[0]!.value).toHaveBeenCalledOnce();
    const second = wrapper.get("img").element;
    expect(second).not.toBe(first);
    expect(bindZoom).toHaveBeenNthCalledWith(2, second);
    await wrapper.setProps({ isOpen: false });
    expect(bindZoom.mock.results[1]!.value).toHaveBeenCalledOnce();
    expect(wrapper.find("img").exists()).toBe(false);
    await wrapper.setProps({ isOpen: true });
    expect(wrapper.get("img").element).not.toBe(second);
    expect(bindZoom).toHaveBeenCalledTimes(3);
    wrapper.unmount();
    expect(bindZoom.mock.results[2]!.value).toHaveBeenCalledOnce();
  });

  it("updates the displayed image and video when the selected file changes", async () => {
    const wrapper = mount(Modal, {
      props: { isOpen: true, imageSrc: "photo.png", imageId: "one" },
    });
    expect(wrapper.get("img").attributes("src")).toBe("https://media.test/static/images/photo.png");
    await nextTick();
    expect(bindZoom).toHaveBeenCalledOnce();
    await wrapper.setProps({ imageSrc: "clip.MP4" });
    expect(wrapper.find("img").exists()).toBe(false);
    expect(wrapper.find(".still-preview").exists()).toBe(false);
    expect(bindZoom).toHaveBeenCalledOnce();
    expect(bindZoom.mock.results[0]!.value).toHaveBeenCalledOnce();
    expect(wrapper.get("video").attributes()).toMatchObject({
      controls: "",
      width: "90%",
      height: "90%",
    });
    expect(wrapper.get("video").attributes("src")).toBe(
      "https://media.test/static/images/clip.MP4",
    );
  });
  it("renders no media request for an empty filename", () => {
    const wrapper = mount(Modal, { props: { isOpen: true, imageSrc: "", imageId: "" } });
    expect(wrapper.find("img,video").exists()).toBe(false);
  });
  it("delegates deletion with the current ID and emits closing independently", async () => {
    const wrapper = mount(Modal, {
      props: { isOpen: true, imageSrc: "photo.png", imageId: "one" },
    });
    await wrapper.setProps({ imageId: "two", imageSrc: "second.png" });
    await wrapper.get(".btn-delete").trigger("click");
    expect(wrapper.emitted("deleteRequest")).toEqual([["two"]]);
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(wrapper.get(".btn-zone").text()).toBe("削除");
    await wrapper.get(".mobile-modal-header button").trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
  });
});
