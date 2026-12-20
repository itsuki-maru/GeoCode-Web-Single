import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";

import MapIframe from "@/components/map/MapIframe.vue";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("MapIframe", () => {
  it.each([
    ["openSpzViewer", "spz", "previewSpz", "glb"],
    ["openGlbViewer", "glb", "previewGlb", "spz"],
  ])(
    "表示中の地図の%sで通知と形式が一致する保存名だけを親に渡す",
    async (type, format, preview, otherFormat) => {
      const origin = "https://map.example.test";
      const other = "https://other.example.test";
      const wrapper = mount(MapIframe, {
        attachTo: document.body,
        props: { srcUrl: origin + "/map", allowedOrigins: [origin, other].join(",") },
      });
      const frame = wrapper.get("iframe").element;
      const id = "01913080-e977-7abc-8def-0123456789ab";
      const filename = `${id}.${format}`;
      const send = (source: Window | null, from = origin, name: unknown = filename) =>
        window.dispatchEvent(
          new MessageEvent("message", {
            source,
            origin: from,
            data: { type, filename: name },
          }),
        );
      send(window);
      send(frame.contentWindow, other);
      for (const name of [
        [filename],
        null,
        "現場." + format,
        filename.toUpperCase(),
        `${id}.${otherFormat}`,
        "../" + filename,
        filename + "?x",
        `/images/${format}/${filename}`,
      ]) {
        send(frame.contentWindow, origin, name);
      }
      const stale = frame.contentWindow;
      await wrapper.setProps({ srcUrl: origin + "/map?layer=next" });
      send(stale);
      expect(wrapper.emitted("previewSpz")).toBeUndefined();
      expect(wrapper.emitted("previewGlb")).toBeUndefined();
      const current = wrapper.get("iframe").element.contentWindow;
      send(current);
      expect(wrapper.emitted(preview)).toEqual([[filename]]);
      expect(wrapper.emitted("previewImage")).toBeUndefined();
      await wrapper.setProps({ allowedOrigins: other });
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
      send(current);
      warning.mockRestore();
      expect(wrapper.emitted(preview)).toHaveLength(1);
      wrapper.unmount();
    },
  );

  it("絞り込みも対応する地図の完了通知まで待ち、古い通知では完了しない", async () => {
    const wrapper = mount(MapIframe, {
      attachTo: document.body,
      props: { srcUrl: "/map", allowedOrigins: window.location.origin },
    });
    const frame = wrapper.get("iframe").element as HTMLIFrameElement;
    const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    const pending = wrapper.vm.filterMapObjectsAndWait(["one"], []);
    const request = post.mock.calls[0]![0];
    expect(request).toMatchObject({ type: "mapObjectFilter", markerIds: ["one"], shapeIds: [] });
    let completed = false;
    void pending.then(() => {
      completed = true;
    });
    const send = (runtimeId: unknown, requestId: string) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          source: frame.contentWindow!,
          data: { type: "mapObjectFilterResult", requestId, runtimeId, success: true },
        }),
      );
    send("old", request.requestId);
    send(request.runtimeId, "old");
    await Promise.resolve();
    expect(completed).toBe(false);
    send(request.runtimeId, request.requestId);
    await expect(pending).resolves.toBe(true);
    wrapper.unmount();
  });
  it("色分けは現在の地図の対応するACKだけで完了する", async () => {
    const wrapper = mount(MapIframe, {
      attachTo: document.body,
      props: { srcUrl: "/map", allowedOrigins: window.location.origin },
    });
    const frame = wrapper.get("iframe").element as HTMLIFrameElement;
    const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    const coloring = {
      version: 1 as const,
      rules: [{ id: "r", label: "分類", color: "#ff0000" }],
      targets: { "shape:a": "r" },
    };
    const pending = wrapper.vm.setColoring(coloring);
    const message = post.mock.calls[0]![0];
    expect(message).toMatchObject({ type: "mapColoringApply", coloring });
    let completed = false;
    void pending.then(() => {
      completed = true;
    });
    const send = (source: Window, requestId: string) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          origin: window.location.origin,
          data: {
            type: "mapColoringApplyResult",
            requestId,
            runtimeId: message.runtimeId,
            success: true,
          },
        }),
      );
    send(window, message.requestId);
    send(frame.contentWindow!, "old");
    await Promise.resolve();
    expect(completed).toBe(false);
    send(frame.contentWindow!, message.requestId);
    await expect(pending).resolves.toBe(true);
    wrapper.unmount();
  });
  it("waits for a selected-layer URL before creating the frame and reports when it loads", async () => {
    const wrapper = mount(MapIframe, {
      props: { srcUrl: "", allowedOrigins: window.location.origin },
    });
    expect(wrapper.find("iframe").exists()).toBe(false);
    const srcUrl = "/map?layer=selected&is_master=false";
    await wrapper.setProps({ srcUrl });
    await wrapper.get("iframe").trigger("load");
    expect(wrapper.emitted("mapLoaded")).toEqual([[srcUrl]]);
    wrapper.unmount();
  });
  it("表示中の地図からの印刷要求だけを受け付ける", () => {
    const wrapper = mount(MapIframe, {
      attachTo: document.body,
      props: {
        srcUrl: "/map",
        allowedOrigins: window.location.origin,
      },
    });
    const frame = wrapper.get("iframe").element as HTMLIFrameElement;
    const send = (source: Window | null, origin = window.location.origin) =>
      window.dispatchEvent(
        new MessageEvent("message", { source, origin, data: { type: "printOpen" } }),
      );
    send(window);
    send(frame.contentWindow, "https://invalid.test");
    expect(wrapper.emitted("printMap")).toBeUndefined();
    send(frame.contentWindow);
    expect(wrapper.emitted("printMap")).toHaveLength(1);
    wrapper.unmount();
  });
  it("iframeに位置情報の利用を許可する", () => {
    const wrapper = mount(MapIframe, {
      props: {
        srcUrl: "/map?layer=master&is_master=true",
        allowedOrigins: window.location.origin,
      },
    });

    expect(wrapper.get("iframe").attributes("allow")).toBe("geolocation");
    wrapper.unmount();
  });

  it("図形フォーカス要求に種別と図形IDを含める", () => {
    const wrapper = mount(MapIframe, {
      attachTo: document.body,
      props: {
        srcUrl: "/map?layer=master&is_master=true",
        allowedOrigins: window.location.origin,
      },
    });
    const iframe = wrapper.get("iframe").element as HTMLIFrameElement;
    const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    wrapper.vm.focusObject("shape", "shape-1", 35.685, 139.765);

    expect(postMessage).toHaveBeenCalledWith(
      {
        objectType: "shape",
        id: "shape-1",
        lat: 35.685,
        lng: 139.765,
        type: "focus",
      },
      window.location.origin,
    );

    wrapper.unmount();
  });

  it("同じ地図URLでもiframeを明示的に再読み込みできる", () => {
    const srcUrl = "/map?layer=master&is_master=true";
    const wrapper = mount(MapIframe, {
      attachTo: document.body,
      props: {
        srcUrl,
        allowedOrigins: window.location.origin,
      },
    });
    const iframe = wrapper.get("iframe").element as HTMLIFrameElement;
    iframe.src = "about:blank";

    expect(wrapper.vm.reloadMapFrame()).toBe(true);
    expect(iframe.src).toBe(new URL(srcUrl, window.location.origin).href);

    wrapper.unmount();
  });

  it("マーカー削除要求をiframeへ送り、結果を待つ", async () => {
    const wrapper = mount(MapIframe, {
      attachTo: document.body,
      props: {
        srcUrl: "/map?layer=master&is_master=true",
        allowedOrigins: window.location.origin,
      },
    });
    const iframe = wrapper.get("iframe").element as HTMLIFrameElement;
    const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const deletion = wrapper.vm.deleteMapObject("marker-1");
    const message = postMessage.mock.calls[0][0] as {
      id: string;
      requestId: string;
      type: string;
    };
    expect(message).toMatchObject({ id: "marker-1", type: "mapObjectDelete" });

    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "mapObjectDeleteResult",
          requestId: message.requestId,
          success: true,
        },
        origin: window.location.origin,
        source: iframe.contentWindow,
      }),
    );
    expect(await deletion).toBe(true);

    wrapper.unmount();
  });

  it("既存のマーカー更新要求もiframeの結果を待つ", async () => {
    const wrapper = mount(MapIframe, {
      attachTo: document.body,
      props: {
        srcUrl: "/map?layer=master&is_master=true",
        allowedOrigins: window.location.origin,
      },
    });
    const iframe = wrapper.get("iframe").element as HTMLIFrameElement;
    const postMessage = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const update = wrapper.vm.updateMapObject({
      objectType: "marker",
      id: "marker-1",
      layerId: "layer-1",
      name: "updated",
      detail: "detail",
      latitude: 35,
      longitude: 139,
    });
    const message = postMessage.mock.calls[0][0] as { requestId: string; type: string };
    expect(message.type).toBe("mapObjectUpdate");

    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "mapObjectUpdateResult",
          requestId: message.requestId,
          success: true,
        },
        origin: window.location.origin,
        source: iframe.contentWindow,
      }),
    );
    expect(await update).toBe(true);

    wrapper.unmount();
  });

  it("iframeから受け取った現在位置を親画面へ通知する", async () => {
    const wrapper = mount(MapIframe, {
      attachTo: document.body,
      props: {
        srcUrl: "/map?layer=master&is_master=true",
        allowedOrigins: window.location.origin,
      },
    });
    const iframe = wrapper.get("iframe").element as HTMLIFrameElement;
    const position = { latitude: 35.0, longitude: 139.0, accuracy: 5, timestamp: 1 };
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "userLocationUpdate", position },
        origin: window.location.origin,
        source: iframe.contentWindow,
      }),
    );
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted("userLocation")?.[0]).toEqual([position]);
    wrapper.unmount();
  });

  it("Piniaなしで制限設定を受け取り、読み込み・変更・再読み込み時に地図へ通知する", async () => {
    const wrapper = mount(MapIframe, {
      attachTo: document.body,
      props: {
        srcUrl: "/map?layer=selected&is_master=false",
        allowedOrigins: window.location.origin,
        inputPolicies: { selected: true, other: false },
      },
    });
    const frame = wrapper.get("iframe").element as HTMLIFrameElement;
    const postMessage = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    await wrapper.get("iframe").trigger("load");
    expect(postMessage).toHaveBeenLastCalledWith(
      { type: "layerInputPolicies", policies: { selected: true, other: false } },
      window.location.origin,
    );
    await wrapper.setProps({ inputPolicies: { selected: false, other: true } });
    expect(postMessage).toHaveBeenLastCalledWith(
      { type: "layerInputPolicies", policies: { selected: false, other: true } },
      window.location.origin,
    );
    postMessage.mockClear();
    await wrapper.get("iframe").trigger("load");
    expect(postMessage).toHaveBeenCalledWith(
      { type: "layerInputPolicies", policies: { selected: false, other: true } },
      window.location.origin,
    );
    wrapper.unmount();
  });

  it("制限設定を省略した既存の呼び出しでは設定を送信しない", async () => {
    const wrapper = mount(MapIframe, {
      attachTo: document.body,
      props: { srcUrl: "/map", allowedOrigins: window.location.origin },
    });
    const frame = wrapper.get("iframe").element as HTMLIFrameElement;
    const postMessage = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    await wrapper.get("iframe").trigger("load");
    expect(postMessage).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

describe("地図フレーム通信の失敗と再送", () => {
  const open = (suffix = "") => {
    const wrapper = mount(MapIframe, {
      attachTo: document.body,
      props: { srcUrl: "/map" + suffix, allowedOrigins: window.location.origin },
    });
    const frame = wrapper.get("iframe").element as HTMLIFrameElement;
    const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    const send = (data: unknown) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          source: frame.contentWindow,
          data,
        }),
      );
    return { wrapper, frame, post, send };
  };
  it.each(["error", "clone"])("メッセージ転送の%s失敗は待機を残さずfalseを返す", async (kind) => {
    const { wrapper, post } = open();
    post.mockImplementation(() => {
      throw kind === "clone"
        ? new DOMException("cannot clone", "DataCloneError")
        : new Error("closed");
    });
    expect(await wrapper.vm.updateMapObject({ id: "m", objectType: "marker" } as any)).toBe(false);
    expect(post).toHaveBeenCalledTimes(kind === "clone" ? 2 : 1);
    wrapper.unmount();
  });
  it("応答期限切れとフレーム切替で保存待機を解除する", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const { wrapper } = open();
    try {
      const first = wrapper.vm.updateMapObject({ id: "m", objectType: "marker" } as any);
      await vi.advanceTimersByTimeAsync(2000);
      expect(await first).toBe(false);
      const second = wrapper.vm.deleteMapObject("m", "marker");
      await wrapper.setProps({ srcUrl: "/map?layer=next" });
      expect(await second).toBe(false);
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  });
  it.each(["42", "0"])("読込後にフィルターと初期フォーカスを再送する: marker_id=%s", async (id) => {
    const { wrapper, post } = open(`?marker_id=${id}&latitude=35&longitude=139`);
    wrapper.vm.filterMapObjects(["m"], ["s"]);
    await wrapper.get("iframe").trigger("load");
    expect(post).toHaveBeenCalledWith(
      { type: "mapObjectFilter", markerIds: ["m"], shapeIds: ["s"] },
      window.location.origin,
    );
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "focus",
        objectType: id === "0" ? "shape" : "marker",
        id: id === "0" ? "" : id,
        lat: 35,
        lng: 139,
      }),
      window.location.origin,
    );
    wrapper.unmount();
  });
  it("アップサートとタイル更新は応答で完了し、プレビュー・再読込・位置エラーを通知する", async () => {
    const { wrapper, post, send } = open();
    const updates = [
      wrapper.vm.upsertMapObject("marker", { id: "m" } as any),
      wrapper.vm.updateTileOverlays([{ id: "rain" }]),
    ];
    for (const [message] of post.mock.calls) {
      send({
        type:
          message.type === "tileOverlaysUpdate"
            ? "tileOverlaysUpdateResult"
            : "mapObjectUpdateResult",
        requestId: message.requestId,
        success: true,
      });
    }
    expect(await Promise.all(updates)).toEqual([true, true]);
    send({ type: "callParentFunction", message: "photo.png" });
    send({ type: "callParentReload", layerId: "next" });
    send({ type: "callParentLoginRedirect" });
    send({ type: "userLocationError", code: "2" });
    expect(wrapper.emitted("previewImage")).toEqual([["photo.png"]]);
    expect(wrapper.emitted("mapReloadRequested")).toEqual([["next"]]);
    expect(wrapper.emitted("loginRedirect")).toEqual([[]]);
    expect(wrapper.emitted("userLocationError")).toEqual([[2]]);
    wrapper.unmount();
  });
});
