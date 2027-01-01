import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import FullScreenMapModal from "../FullScreenMapModal.vue";
import modalSource from "../FullScreenMapModal.vue?raw";
import { refreshForMap } from "@/axiosClient";
import { shareSnapshotFixture } from "../../share/__tests__/share-snapshot-fixture";

vi.mock("@/router/urls", () => ({ mapAnatherLayerUrl: "http://localhost:3000/map-another" }));
vi.mock("@/axiosClient", () => ({ refreshForMap: vi.fn() }));
const mapOrigin = "http://localhost:3000";
let wrapper: ReturnType<typeof mount> | undefined;
afterEach(() => {
  wrapper?.unmount();
  document.body.replaceChildren();
  vi.useRealTimers();
});
const sendMessage = (source: Window | null, origin: string, data: unknown) =>
  window.dispatchEvent(new MessageEvent("message", { source, origin, data }));
const send = (source: Window | null, origin: string, snapshot: unknown) =>
  sendMessage(source, origin, { type: "shareMapSnapshot", snapshot });
const previewRequest = {
  type: "callParentFunction",
  message: "/static/images/photo.png?size=full#image",
};

const spzRequest = { type: "openSpzViewer", filename: "01913080-e977-7abc-8def-0123456789ab.spz" };
const glbRequest = { type: "openGlbViewer", filename: "01913080-e977-7abc-8def-0123456789ab.glb" };

it("地図は表示領域全体を使い、小型の「閉じる」は地図の左下に残す", () => {
  const style = document.createElement("style");
  style.textContent = modalSource.match(/<style scoped>([\s\S]*?)<\/style>/)![1];
  document.head.append(style);
  try {
    wrapper = mount(FullScreenMapModal, { props: { isOpen: true }, attachTo: document.body });
    const overlay = wrapper.get(".overlay-fullscreen-map");
    expect(getComputedStyle(overlay.element).height).toBe("100dvh");
    const frame = getComputedStyle(overlay.get('iframe[title="全画面地図"]').element);
    expect(frame.width).toBe("100%");
    expect(frame.height).toBe("100%");
    const close = overlay.get("button.compact-modal-close");
    expect(close.text()).toBe("閉じる");
    const button = getComputedStyle(close.element);
    expect(button.position).toBe("fixed");
    expect(button.left).toBe("2%");
    expect(button.bottom).toBe("5%");
  } finally {
    style.remove();
  }
});

it.each([
  [spzRequest, "previewSpz", glbRequest.filename],
  [glbRequest, "previewGlb", spzRequest.filename],
] as const)(
  "全画面地図で%sの保存名を検証し、閉じる前の地図からの通知を破棄する",
  async (request, preview, otherFilename) => {
    wrapper = mount(FullScreenMapModal, { props: { isOpen: true }, attachTo: document.body });
    const source = wrapper.get("iframe").element.contentWindow;
    sendMessage(window, mapOrigin, request);
    sendMessage(source, "https://other.test", request);
    for (const filename of [
      [request.filename],
      null,
      "現場." + request.filename.slice(-3),
      otherFilename,
      request.filename.toUpperCase(),
      "../" + request.filename,
      request.filename + "#fragment",
    ]) {
      sendMessage(source, mapOrigin, { ...request, filename });
    }
    await wrapper.setProps({ isOpen: false });
    sendMessage(source, mapOrigin, request);
    await wrapper.setProps({ isOpen: true });
    sendMessage(source, mapOrigin, request);
    expect(wrapper.emitted("previewSpz")).toBeUndefined();
    expect(wrapper.emitted("previewGlb")).toBeUndefined();
    sendMessage(wrapper.get("iframe").element.contentWindow, mapOrigin, request);
    expect(wrapper.emitted(preview)).toEqual([[request.filename]]);
    expect(wrapper.emitted("previewImage")).toBeUndefined();
    expect(wrapper.emitted("close")).toBeUndefined();
  },
);

it("表示中の全画面地図から届いた画像パスだけをクエリとフラグメント付きで親へ渡す", () => {
  wrapper = mount(FullScreenMapModal, { props: { isOpen: true }, attachTo: document.body });
  const frame = wrapper.get("iframe").element;
  frame.focus();
  sendMessage(window, mapOrigin, previewRequest);
  sendMessage(frame.contentWindow, "https://untrusted.test", previewRequest);
  for (const message of [
    [previewRequest.message],
    "/private/photo.png",
    "/static/images/../private/photo.png",
    "/static/images/",
    "/images/html/photo.png",
    "https://untrusted.test/static/images/photo.png",
  ]) {
    sendMessage(frame.contentWindow, mapOrigin, { ...previewRequest, message });
  }
  expect(wrapper.emitted("previewImage")).toBeUndefined();
  expect(document.activeElement).toBe(frame);

  sendMessage(frame.contentWindow, mapOrigin, previewRequest);
  expect(wrapper.emitted("previewImage")).toEqual([[previewRequest.message]]);
  expect(document.activeElement).not.toBe(frame);
  expect(wrapper.emitted("close")).toBeUndefined();
});

it("全画面地図を閉じた後や再表示前のiframeから届いた画像プレビュー要求を無視する", async () => {
  wrapper = mount(FullScreenMapModal, { props: { isOpen: true }, attachTo: document.body });
  const oldSource = wrapper.get("iframe").element.contentWindow;
  await wrapper.setProps({ isOpen: false });
  sendMessage(oldSource, mapOrigin, previewRequest);
  await wrapper.setProps({ isOpen: true });
  sendMessage(oldSource, mapOrigin, previewRequest);
  expect(wrapper.emitted("previewImage")).toBeUndefined();
  sendMessage(wrapper.get("iframe").element.contentWindow, mapOrigin, previewRequest);
  expect(wrapper.emitted("previewImage")).toEqual([[previewRequest.message]]);
});

it("表示中の全画面地図の認証更新だけを親で処理する", async () => {
  wrapper = mount(FullScreenMapModal, {
    props: { isOpen: true, loadLayer: vi.fn() },
    attachTo: document.body,
  });
  const frame = wrapper.get("iframe").element as HTMLIFrameElement;
  const port = { postMessage: vi.fn(), close: vi.fn() };
  const request = (origin: string) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        origin,
        data: { type: "mapSessionRefresh" },
        ports: [port as unknown as MessagePort],
      }),
    );
  request("https://another.test");
  expect(refreshForMap).not.toHaveBeenCalled();
  request(mapOrigin);
  await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledExactlyOnceWith("ok"));
  expect(refreshForMap).toHaveBeenCalledOnce();
});

it("表示中の地図からのレイヤ要求だけを処理し、閉じた後に原本を返さない", async () => {
  const records = { markers: {}, shapes: [] };
  const loadLayer = vi.fn(
    async (_layer: string, _account: string, _signal: AbortSignal) => records,
  );
  wrapper = mount(FullScreenMapModal, {
    props: { isOpen: true, loadLayer },
    attachTo: document.body,
  });
  const frame = wrapper.get("iframe").element as HTMLIFrameElement;
  expect(new URL(frame.src).searchParams.get("parent_layers")).toBe("1");
  const port = { postMessage: vi.fn(), close: vi.fn() };
  const request = (source: Window | null, origin: string) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source,
        origin,
        data: { type: "readOnlyLoadLayer", layerId: "master", accountId: "owner" },
        ports: [port as unknown as MessagePort],
      }),
    );
  request(window, mapOrigin);
  request(frame.contentWindow, "https://another.test");
  expect(loadLayer).not.toHaveBeenCalled();
  request(frame.contentWindow, mapOrigin);
  await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(records));
  expect(loadLayer).toHaveBeenCalledWith("master", "owner", expect.any(AbortSignal));

  let finish!: (value: typeof records) => void;
  loadLayer.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  request(frame.contentWindow, mapOrigin);
  const signal = loadLayer.mock.lastCall![2];
  await wrapper.setProps({ isOpen: false });
  expect(signal.aborted).toBe(true);
  finish(records);
  await vi.waitFor(() => expect(port.close).toHaveBeenCalledTimes(2));
  expect(port.postMessage).toHaveBeenCalledTimes(1);
});

describe("全画面地図の共有要求", () => {
  it("表示中のiframeの同一originの正しいスナップショットだけを親へ渡す", async () => {
    wrapper = mount(FullScreenMapModal, { props: { isOpen: true }, attachTo: document.body });
    const frame = wrapper.get("iframe").element as HTMLIFrameElement;
    const snapshot = shareSnapshotFixture();
    send(window, "http://localhost:3000", snapshot);
    send(frame.contentWindow, "https://untrusted.test", snapshot);
    send(frame.contentWindow, "http://localhost:3000", {});
    expect(wrapper.emitted("share")).toBeUndefined();
    send(frame.contentWindow, "http://localhost:3000", snapshot);
    expect(wrapper.emitted("share")).toEqual([[snapshot]]);
    expect(wrapper.get("iframe").element).toBe(frame);
  });

  it("ベクタ背景を含むv2をメタデータごと親へ渡し、v1への偽装を拒否する", () => {
    wrapper = mount(FullScreenMapModal, { props: { isOpen: true }, attachTo: document.body });
    const frame = wrapper.get("iframe").element as HTMLIFrameElement;
    const snapshot = shareSnapshotFixture();
    snapshot.version = 2;
    snapshot.state.tileServerId = "2";
    snapshot.tileServers["2"] = {
      ...snapshot.tileServers["1"]!,
      id: 2,
      kind: "vector",
      style_url: "/assets/styles/vector.json",
    };
    send(frame.contentWindow, mapOrigin, { ...snapshot, version: 1 });
    expect(wrapper.emitted("share")).toBeUndefined();
    send(frame.contentWindow, mapOrigin, snapshot);
    expect(wrapper.emitted("share")).toEqual([[snapshot]]);
    expect((wrapper.emitted("share")![0]![0] as typeof snapshot).tileServers["2"]).toMatchObject({
      kind: "vector",
      style_url: "/assets/styles/vector.json",
    });
  });

  it("閉じた画面と再表示前のiframeから遅れて届く応答を破棄する", async () => {
    wrapper = mount(FullScreenMapModal, { props: { isOpen: true }, attachTo: document.body });
    const oldSource = (wrapper.get("iframe").element as HTMLIFrameElement).contentWindow;
    await wrapper.setProps({ isOpen: false });
    send(oldSource, "http://localhost:3000", shareSnapshotFixture());
    expect(wrapper.emitted("share")).toBeUndefined();
    await wrapper.setProps({ isOpen: true });
    send(oldSource, "http://localhost:3000", shareSnapshotFixture());
    expect(wrapper.emitted("share")).toBeUndefined();
    const source = (wrapper.get("iframe").element as HTMLIFrameElement).contentWindow;
    send(source, "http://localhost:3000", shareSnapshotFixture());
    expect(wrapper.emitted("share")).toHaveLength(1);
  });
});

describe("全画面地図の終了操作", () => {
  const setup = async () => {
    vi.useFakeTimers();
    const modal = mount(FullScreenMapModal, { props: { isOpen: true }, attachTo: document.body });
    wrapper = modal;
    const iframe = modal.get("iframe");
    const source = iframe.element.contentWindow!;
    const post = vi.spyOn(source, "postMessage").mockImplementation(() => {});
    await iframe.trigger("load");
    const { sessionId } = post.mock.lastCall![0];
    expect(post).toHaveBeenLastCalledWith(
      { type: "readOnlyFullscreenCloseConnect", sessionId },
      mapOrigin,
    );
    return { modal, iframe, source, post, sessionId, button: modal.get("button") };
  };

  it("親または地図内のモーダルが開いている間は画像や3D空間を重ねない", async () => {
    const { modal, source, sessionId } = await setup();
    const overlay = modal.get(".overlay-fullscreen-map");
    await modal.setProps({ closeBlocked: true });
    expect(overlay.attributes("inert")).toBeDefined();
    sendMessage(source, mapOrigin, previewRequest);
    sendMessage(source, mapOrigin, spzRequest);
    sendMessage(source, mapOrigin, glbRequest);
    send(source, mapOrigin, shareSnapshotFixture());
    expect(modal.emitted("share")).toBeUndefined();
    await modal.setProps({ closeBlocked: false });
    expect(overlay.attributes("inert")).toBeUndefined();
    const state = { type: "readOnlyFullscreenCloseState", sessionId };
    sendMessage(source, mapOrigin, { ...state, modalOpen: true });
    sendMessage(source, mapOrigin, previewRequest);
    sendMessage(source, mapOrigin, spzRequest);
    sendMessage(source, mapOrigin, glbRequest);
    expect(modal.emitted("previewSpz")).toBeUndefined();
    expect(modal.emitted("previewGlb")).toBeUndefined();
    expect(modal.emitted("previewImage")).toBeUndefined();

    sendMessage(source, mapOrigin, { ...state, modalOpen: false });
    sendMessage(source, mapOrigin, previewRequest);
    expect(modal.emitted("previewImage")).toEqual([[previewRequest.message]]);
    sendMessage(source, mapOrigin, spzRequest);
    expect(modal.emitted("previewSpz")).toEqual([[spzRequest.filename]]);
    sendMessage(source, mapOrigin, glbRequest);
    expect(modal.emitted("previewGlb")).toEqual([[glbRequest.filename]]);
  });

  it("現在の地図からの通知で終了ボタンを隠し、終了要求を止める", async () => {
    const { modal, source, post, sessionId, button } = await setup();
    const state = { type: "readOnlyFullscreenCloseState", sessionId, modalOpen: true };
    sendMessage(window, mapOrigin, state);
    sendMessage(source, "https://untrusted.test", state);
    sendMessage(source, mapOrigin, { ...state, sessionId: sessionId - 1 });
    sendMessage(source, mapOrigin, { ...state, modalOpen: "true" });
    await nextTick();
    expect(button.isVisible()).toBe(true);

    sendMessage(source, mapOrigin, state);
    await nextTick();
    expect(button.isVisible()).toBe(false);
    await button.trigger("click");
    modal.vm.requestClose();
    expect(post).toHaveBeenCalledTimes(1);
    expect(modal.emitted("close")).toBeUndefined();

    sendMessage(source, mapOrigin, { ...state, modalOpen: false });
    await nextTick();
    expect(button.isVisible()).toBe(true);
    await button.trigger("click");
    const { requestId } = post.mock.lastCall![0];
    expect(post).toHaveBeenLastCalledWith(
      { type: "readOnlyFullscreenCloseRequest", sessionId, requestId },
      mapOrigin,
    );
    const result = {
      type: "readOnlyFullscreenCloseResult",
      sessionId,
      requestId,
      modalOpen: false,
    };
    sendMessage(source, mapOrigin, { ...result, requestId: requestId + 1 });
    expect(modal.emitted("close")).toBeUndefined();
    sendMessage(source, mapOrigin, result);
    expect(modal.emitted("close")).toHaveLength(1);
    sendMessage(source, mapOrigin, result);
    expect(modal.emitted("close")).toHaveLength(1);
  });

  it("開いた直後のモーダルを終了結果で検知し、古いiframe文書の通知を捨てる", async () => {
    const { modal, iframe, source, post, sessionId, button } = await setup();
    const state = { type: "readOnlyFullscreenCloseState", sessionId, modalOpen: false };
    sendMessage(source, mapOrigin, state);
    modal.vm.requestClose();
    const { requestId } = post.mock.lastCall![0];
    const result = { type: "readOnlyFullscreenCloseResult", sessionId, requestId, modalOpen: true };
    sendMessage(source, mapOrigin, result);
    await nextTick();
    expect(button.isVisible()).toBe(false);
    expect(modal.emitted("close")).toBeUndefined();

    await iframe.trigger("load");
    expect(button.isVisible()).toBe(true);
    sendMessage(source, mapOrigin, { ...state, modalOpen: true });
    sendMessage(source, mapOrigin, { ...result, modalOpen: false });
    await nextTick();
    expect(button.isVisible()).toBe(true);
    expect(modal.emitted("close")).toBeUndefined();
  });

  it("応答のない読み込み失敗時は退出でき、準備済みの地図では応答を待つ", async () => {
    const { modal, iframe, source, sessionId, button } = await setup();
    sendMessage(source, mapOrigin, {
      type: "readOnlyFullscreenCloseState",
      sessionId,
      modalOpen: false,
    });
    await button.trigger("click");
    expect(button.attributes("disabled")).toBeDefined();
    await vi.runOnlyPendingTimersAsync();
    expect(modal.emitted("close")).toBeUndefined();
    expect(button.attributes("disabled")).toBeUndefined();

    await iframe.trigger("load");
    await button.trigger("click");
    await iframe.trigger("load");
    expect(modal.emitted("close")).toBeUndefined();
    await vi.runOnlyPendingTimersAsync();
    expect(modal.emitted("close")).toHaveLength(1);
  });

  it("親側の共有モーダルが開いた場合は保留中の終了要求も取り消す", async () => {
    const { modal, source, post, sessionId, button } = await setup();
    modal.vm.requestClose();
    const { requestId } = post.mock.lastCall![0];
    await modal.setProps({ closeBlocked: true });
    expect(button.isVisible()).toBe(false);
    sendMessage(source, mapOrigin, {
      type: "readOnlyFullscreenCloseResult",
      sessionId,
      requestId,
      modalOpen: false,
    });
    await vi.runOnlyPendingTimersAsync();
    expect(modal.emitted("close")).toBeUndefined();
    await modal.setProps({ closeBlocked: false });
    expect(button.isVisible()).toBe(true);
  });
});

it("表示中の地図iframeだけに印刷開始を要求する", async () => {
  const modal = mount(FullScreenMapModal, { props: { isOpen: true }, attachTo: document.body });
  wrapper = modal;
  const source = (modal.get("iframe").element as HTMLIFrameElement).contentWindow!;
  const post = vi.spyOn(source, "postMessage").mockImplementation(() => {});
  modal.vm.openPrint();
  expect(post).toHaveBeenCalledExactlyOnceWith(
    { type: "readOnlyPrintOpen" },
    "http://localhost:3000",
  );
  await modal.setProps({ closeBlocked: true });
  modal.vm.openPrint();
  expect(post).toHaveBeenCalledTimes(1);
  await modal.setProps({ isOpen: false, closeBlocked: false });
  modal.vm.openPrint();
  expect(post).toHaveBeenCalledTimes(1);
});
