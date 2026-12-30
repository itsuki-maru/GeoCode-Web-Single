import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import Preview from "../../../../../template-scripts/src/media/ModelPreviewModal.vue";

const baseUrl = "https://media.test";
const render = (filename: string, onClose = vi.fn(), desktop = false) =>
  mount(Preview, { attachTo: document.body, props: { filename, baseUrl, onClose, desktop } });

enableAutoUnmount(afterEach);
beforeAll(() => {
  // jsdom では dialog の表示・終了が未実装。
  for (const method of ["showModal", "close"]) {
    Object.defineProperty(HTMLDialogElement.prototype, method, {
      configurable: true,
      value: vi.fn(),
    });
  }
});
afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each(["glb", "spz"])("一覧から開く3D空間（%s）", (format) => {
  const filename = `019370ab-5054-7e40-9ba2-3c76cd38acca.${format}`;
  const ready = `${format}-viewer-ready`;
  const end = `${format}-viewer-close`;
  const other = format === "spz" ? "glb" : "spz";
  it("小型の閉じるボタンを表示し、PC版とモバイル版の表示モードを区別する", () => {
    const pc = render(filename, vi.fn(), true);
    expect(pc.attributes("data-mode")).toBe("desktop");
    expect(pc.get("button.compact-modal-close").text()).toBe("閉じる");
    expect(pc.get("iframe").attributes("src")).toBe(
      `${baseUrl}/images/${format}/${filename}#desktop`,
    );
    const mobile = render(filename);
    expect(mobile.attributes("data-mode")).toBe("mobile");
    expect(mobile.get("button.compact-modal-close").text()).toBe("閉じる");
    expect(mobile.get("iframe").attributes("src")).toBe(`${baseUrl}/images/${format}/${filename}`);
  });
  it("開いたフレーム・配信元・ファイル名が一致する起動と終了だけを受け取る", async () => {
    const close = vi.fn();
    const wrapper = render(filename, close);
    const frame = wrapper.get("iframe");
    expect(frame.attributes("src")).toBe(`${baseUrl}/images/${format}/${filename}`);
    const source = (frame.element as HTMLIFrameElement).contentWindow;
    expect(source).not.toBeNull();
    function send(type: string, overrides: MessageEventInit = {}) {
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          origin: baseUrl,
          data: { type, filename },
          ...overrides,
        }),
      );
    }
    for (const type of [ready, end]) {
      send(type, { source: window });
      send(type, { origin: "https://other.test" });
      send(type, { data: { type, filename: "other." + format } });
      send(type.replace(format, other));
    }
    await nextTick();
    expect(frame.classes()).not.toContain("ready");
    expect(wrapper.emitted("close")).toBeUndefined();
    send(ready);
    await frame.trigger("load");
    await vi.advanceTimersByTimeAsync(31_000);
    expect(frame.classes()).toContain("ready");
    expect(wrapper.find("section").exists()).toBe(false);
    send(`${other}-viewer-close`);
    expect(close).not.toHaveBeenCalled();
    send(end);
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();
    send(end);
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    "起動通知がない場合は案内を表示して一覧に戻れる (load=%s)",
    async (loaded) => {
      const wrapper = render(filename);
      if (loaded) await wrapper.get("iframe").trigger("load");
      await vi.advanceTimersByTimeAsync(loaded ? 1500 : 30_000);
      expect(wrapper.find("iframe").exists()).toBe(false);
      expect(wrapper.get('[role="status"]').text()).toContain("開けません");
      await wrapper.get("button").trigger("click");
      expect(wrapper.emitted("close")).toHaveLength(1);
    },
  );
});
