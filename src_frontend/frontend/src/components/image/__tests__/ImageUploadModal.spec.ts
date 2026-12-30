import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { glbFile } from "../../../../../template-scripts/tests/glb-upload-fixture";

const deps = vi.hoisted(() => ({
  post: vi.fn(),
  get: vi.fn(),
  resize: vi.fn(),
  convert: vi.fn(),
  poster: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/axiosClient", () => ({ default: { post: deps.post, get: deps.get } }));
vi.mock("@/composables/useImageResize", () => ({
  useImageResize: () => ({ resizeImageWithCanvas: deps.resize }),
}));
vi.mock("@/composables/useVideoPoster", () => ({
  useVideoPoster: () => ({ generateVideoPoster: deps.poster }),
}));
vi.mock(import("../../../../../template-scripts/src/media/mov"), async (importOriginal) => ({
  ...(await importOriginal()),
  convertMovToMp4: deps.convert,
}));
vi.mock("@/stores/images", () => ({ useImageStore: () => ({ initList: deps.refresh }) }));
vi.mock("@/setting", () => ({ baseUrl: "https://app.example.test" }));
import Modal from "../ImageUploadModal.vue";
import { imageUploadUrl, getUserInfoUrl } from "@/router/urls";
import { useApplicationInitStore } from "@/stores/appInits";

const mobile = false;
enableAutoUnmount(afterEach);
beforeEach(() => {
  setActivePinia(createPinia());
  deps.resize.mockResolvedValue(new Blob(["optimized"], { type: "image/png" }));
  deps.poster.mockResolvedValue({
    blob: new Blob(["poster"], { type: "image/jpeg" }),
    fileName: "poster.jpg",
  });
  deps.post.mockResolvedValue({ data: { uuid_filename: "saved.png" } });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
function render(editing = true, https = true) {
  return mount(Modal, {
    props: {
      isOpen: true,
      isEditingMapObject: editing,
      ...(!mobile ? { isHttpsProtocol: https } : {}),
    },
  });
}
async function select(wrapper: ReturnType<typeof render>, file?: File) {
  const input = wrapper.get<HTMLInputElement>('input[type="file"]');
  Object.defineProperty(input.element, "value", {
    value: file ? `fake/${file.name}` : "",
    writable: true,
    configurable: true,
  });
  Object.defineProperty(input.element, "files", { value: file ? [file] : [], configurable: true });
  await input.trigger("change");
  await flushPromises();
}
const file = (type = "image/png", name = "photo.png") => new File(["raw"], name, { type });
const button = (wrapper: ReturnType<typeof render>) =>
  wrapper.get<HTMLButtonElement>(".btn-file-upload");
async function upload(wrapper: ReturnType<typeof render>) {
  await button(wrapper).trigger("click");
  await flushPromises();
}

describe("asset upload validation, lifecycle and output", () => {
  it.each([false, true])("PC版の見出しから閉じる（3D専用 %s）", async (modelMode) => {
    const wrapper = render();
    await wrapper.setProps({ modelMode });
    expect(wrapper.get(".modal-header h2").text()).toBe(
      modelMode ? "3D空間の追加" : "ファイルの追加",
    );
    expect(wrapper.find(".btn-zone").exists()).toBe(false);
    const close = wrapper.get(".modal-header .modal-close-button");
    expect(close.text()).toBe("閉じる");
    await close.trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
  });
  it("keeps upload disabled until a supported file is selected", async () => {
    const wrapper = render();
    expect(button(wrapper).element.disabled).toBe(true);
    await select(wrapper);
    expect(wrapper.emitted("message")).toContainEqual(["ファイルを選択してください。"]);
    expect(deps.post).not.toHaveBeenCalled();
  });
  it.each(["application/x-msdownload", "text/html", ""])(
    'rejects unsupported MIME type "%s" before uploading',
    async (type) => {
      const wrapper = render();
      await select(wrapper, file(type, "payload.png"));
      expect(wrapper.emitted("message")).toContainEqual(["許可されていない形式のファイルです。"]);
      expect(button(wrapper).element.disabled).toBe(true);
      expect(deps.resize).not.toHaveBeenCalled();
      expect(deps.post).not.toHaveBeenCalled();
    },
  );
  it.each([100, 500])("rejects files above %i MiB before media preparation", async (limit) => {
    const wrapper = render();
    useApplicationInitStore().appInitData.maxUploadFileSizeMb = limit;
    await flushPromises();
    expect(wrapper.text()).toContain(`${limit} MiBまで`);
    const oversized = file();
    Object.defineProperty(oversized, "size", { value: limit * 1024 ** 2 + 1 });
    await select(wrapper, oversized);
    expect(wrapper.emitted("message")).toContainEqual([
      `ファイルは${limit} MiB以下にしてください。`,
    ]);
    expect(deps.resize).not.toHaveBeenCalled();
    expect(button(wrapper).element.disabled).toBe(true);
  });
  it.each([100, 500])("accepts exactly %i MiB and can clear the selection", async (limit) => {
    const wrapper = render();
    useApplicationInitStore().appInitData.maxUploadFileSizeMb = limit;
    const boundary = file("application/pdf", "large.pdf");
    Object.defineProperty(boundary, "size", { value: limit * 1024 ** 2 });
    await select(wrapper, boundary);
    expect(wrapper.text()).toContain(`${limit}.0 MiB`);
    expect(button(wrapper).element.disabled).toBe(false);
    await wrapper.get(".btn-secondary").trigger("click");
    expect(button(wrapper).element.disabled).toBe(true);
    expect(wrapper.text()).not.toContain("large.pdf");
    expect(deps.post).not.toHaveBeenCalled();
  });
  it.each([
    ["image/png", "photo.png", "saved.png", "image", "![photo.png]"],
    ["video/mp4", "clip.mp4", "saved.mp4", "video", "?[clip.mp4]"],
    ["application/pdf", "paper.pdf", "saved.pdf", "pdf", "[paper.pdf]"],
  ])(
    "uploads %s as multipart and inserts the correct media link",
    async (type, name, saved, kind, prefix) => {
      deps.post.mockResolvedValueOnce({ data: { uuid_filename: saved } });
      const wrapper = render();
      const selected = file(type, name);
      await select(wrapper, selected);
      expect(wrapper.text()).toContain(name);
      await upload(wrapper);
      const [url, body, config] = deps.post.mock.calls[0]!;
      expect(url).toBe(imageUploadUrl);
      expect(body).toBeInstanceOf(FormData);
      expect(body.get("asset_kind")).toBe(kind);
      expect(body.get("upload_file").name).toBe(name);
      expect(body.get("poster_file")?.name ?? null).toBe(kind === "video" ? "poster.jpg" : null);
      expect(config.onUploadProgress).toBeTypeOf("function");
      expect(wrapper.emitted("uploaded")?.[0]?.[0]).toBe(
        `${prefix}(https://app.example.test/static/images/${saved})`,
      );
      expect(deps.refresh).toHaveBeenCalledOnce();
      expect(button(wrapper).element.disabled).toBe(true);
      expect(wrapper.text()).not.toContain(name);
      expect(wrapper.emitted("uploadProgressChange")?.at(-1)?.[0]).toMatchObject({
        isOpen: false,
        percent: null,
      });
    },
  );
  it("does not upload if image optimization fails", async () => {
    deps.resize.mockRejectedValueOnce(new Error("decode failed"));
    const wrapper = render();
    await select(wrapper, file());
    expect(button(wrapper).element.disabled).toBe(true);
    expect(deps.post).not.toHaveBeenCalled();
    expect(wrapper.emitted("uploadProgressChange")?.at(-1)?.[0]).toMatchObject({ isOpen: false });
  });
  it("uploads a video without a poster when poster generation fails and explains the fallback", async () => {
    deps.poster.mockRejectedValueOnce(new Error("unsupported decoder"));
    deps.post.mockResolvedValueOnce({ data: { uuid_filename: "saved.mp4" } });
    const wrapper = render();
    await select(wrapper, file("video/mp4", "clip.mp4"));
    expect(wrapper.emitted("message")).toContainEqual([
      "動画のposter画像生成に失敗したため、動画のみアップロードします。",
    ]);
    await upload(wrapper);
    expect(deps.post.mock.calls[0]![1].get("poster_file")).toBeNull();
    expect(wrapper.emitted("uploaded")?.[0]?.[0]).toContain("?[clip.mp4]");
  });
  it("prevents duplicate submissions and reports known and unknown upload progress", async () => {
    let resolve!: (value: any) => void;
    deps.post.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const wrapper = render();
    await select(wrapper, file());
    await button(wrapper).trigger("click");
    expect(button(wrapper).element.disabled).toBe(true);
    const close = wrapper.get<HTMLButtonElement>(".modal-header .modal-close-button");
    expect(close.element.disabled).toBe(true);
    await close.trigger("click");
    await wrapper.get(".base-modal-overlay").trigger("click");
    expect(wrapper.emitted("close")).toBeUndefined();
    await button(wrapper).trigger("click");
    expect(deps.post).toHaveBeenCalledOnce();
    const callback = deps.post.mock.calls[0]![2].onUploadProgress;
    for (event of [{ loaded: 25, total: 100 }, { loaded: 120, total: 100 }, {}]) callback(event);
    const progress = wrapper.emitted("uploadProgressChange")!.map((args) => args[0]);
    expect(progress).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          phase: "uploading",
          percent: 25,
          loadedBytes: 25,
          totalBytes: 100,
        }),
        expect.objectContaining({ phase: "finalizing", percent: null }),
        expect.objectContaining({ phase: "uploading", percent: null, loadedBytes: 0 }),
      ]),
    );
    resolve({ data: { uuid_filename: "saved.png" } });
    await flushPromises();
    expect(wrapper.emitted("uploaded")).toHaveLength(1);
    expect(close.element.disabled).toBe(false);
  });
  it("アップロード時に上限を超えた場合はサーバーが返した上限を案内する", async () => {
    const wrapper = render();
    deps.post.mockRejectedValueOnce({
      response: {
        status: 413,
        data: { error: "payload too large: ファイルは200 MiB以下にしてください。" },
      },
    });
    await select(wrapper, file("video/mp4", "clip.mp4"));
    await upload(wrapper);
    expect(wrapper.emitted("message")?.at(-1)).toEqual(["ファイルは200 MiB以下にしてください。"]);
  });
  it("clears failed upload state and permits choosing another file for retry", async () => {
    deps.post.mockRejectedValueOnce(new Error("offline"));
    const wrapper = render();
    await select(wrapper, file());
    await upload(wrapper);
    expect(wrapper.emitted("uploaded")).toBeUndefined();
    expect(deps.refresh).not.toHaveBeenCalled();
    expect(wrapper.emitted("message")?.at(-1)?.[0]).toContain("アップロードエラー");
    expect(button(wrapper).element.disabled).toBe(true);
    await select(wrapper, file("application/pdf", "retry.pdf"));
    await upload(wrapper);
    expect(deps.post).toHaveBeenCalledTimes(2);
    expect(wrapper.emitted("uploaded")).toHaveLength(1);
  });
  if (!mobile) {
    it("copies a completed link outside the editor when HTTPS is available", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      const wrapper = render(false, true);
      await select(wrapper, file());
      await upload(wrapper);
      expect(writeText).toHaveBeenCalledWith(
        "![photo.png](https://app.example.test/static/images/saved.png)",
      );
      expect(wrapper.emitted("uploaded")).toBeUndefined();
      expect(wrapper.emitted("message")?.at(-1)?.[0]).toContain("クリップボード");
    });
    it("offers a manual link when the clipboard cannot be used over HTTP", async () => {
      const wrapper = render(false, false);
      await select(wrapper, file());
      await upload(wrapper);
      expect(wrapper.emitted("showUploadedUrl")).toEqual([
        ["![photo.png](https://app.example.test/static/images/saved.png)", "saved.png"],
      ]);
    });
  }
});

describe("MOVの選択とMP4への変換", () => {
  it.each(["video/quicktime", "", "video/mp4"])(
    "MIMEが '%s' でも変換したMP4だけをポスター生成・送信・リンクに使う",
    async (type) => {
      const wrapper = render();
      expect(wrapper.get('input[type="file"]').attributes("accept")).toContain(".mov");
      const original = file(type, "旅行.MoV");
      const converted = file("video/mp4", "旅行.mp4");
      deps.convert.mockResolvedValueOnce(converted);
      deps.post.mockResolvedValueOnce({ data: { uuid_filename: "saved.mp4" } });
      await select(wrapper, original);
      expect(deps.convert).toHaveBeenCalledWith(
        original,
        expect.objectContaining({ limitMb: 100 }),
      );
      expect(deps.poster).toHaveBeenCalledWith(converted);
      expect(deps.resize).not.toHaveBeenCalled();
      expect(deps.post).not.toHaveBeenCalled();
      expect(wrapper.text()).toContain("旅行.mp4");
      await upload(wrapper);
      const body = deps.post.mock.calls[0]![1] as FormData;
      expect(body.get("upload_file")).toBe(converted);
      expect(body.get("asset_kind")).toBe("video");
      expect(body.has("poster_file")).toBe(true);
      expect(wrapper.emitted("uploaded")?.[0]?.[0]).toContain("?[旅行.mp4]");
      expect(wrapper.emitted("message")?.at(-1)).toEqual(["動画のリンクを挿入しました。"]);
    },
  );

  it("3D専用モードと入力上限超過では変換せず、変換エラーや出力上限超過では送信しない", async () => {
    const wrapper = render();
    const original = file("video/quicktime", "clip.mov");
    await wrapper.setProps({ modelMode: true });
    expect(wrapper.get('input[type="file"]').attributes("accept")).not.toContain(".mov");
    await select(wrapper, original);
    await wrapper.setProps({ modelMode: false });
    const large = file("", "large.mov");
    Object.defineProperty(large, "size", { value: 100 * 1024 ** 2 + 1 });
    await select(wrapper, large);
    expect(deps.convert).not.toHaveBeenCalled();
    deps.convert.mockRejectedValueOnce(new Error("MOVを変換できません。"));
    await select(wrapper, original);
    expect(wrapper.get('[role="alert"]').text()).toContain("MOVを変換できません。");
    expect(button(wrapper).element.disabled).toBe(true);
    const converted = file("video/mp4", "clip.mp4");
    Object.defineProperty(converted, "size", { value: large.size });
    deps.convert.mockResolvedValueOnce(converted);
    await select(wrapper, original);
    expect(wrapper.get('[role="alert"]').text()).toContain("100 MiB");
    expect(button(wrapper).element.disabled).toBe(true);
    expect(deps.poster).not.toHaveBeenCalled();
    expect(deps.post).not.toHaveBeenCalled();
  });

  it.each(["中止", "再選択", "閉じる"])(
    "変換中の進捗を表示し、%s後は処理を中断して遅れた応答を無視する",
    async (action) => {
      const wrapper = render();
      let finish!: (value: File) => void;
      deps.convert.mockReturnValueOnce(
        new Promise<File>((resolve) => {
          finish = resolve;
        }),
      );
      await select(wrapper, file("", "clip.MOV"));
      const { signal, onProgress } = deps.convert.mock.calls[0]![1];
      expect(signal.aborted).toBe(false);
      expect(button(wrapper).element.disabled).toBe(true);
      onProgress("MP4に変換しています。", 42);
      await flushPromises();
      expect(wrapper.get('[role="status"]').text()).toContain("MP4に変換しています。");
      expect(wrapper.get("progress").element.value).toBe(42);
      if (action === "中止") await wrapper.get(".btn-secondary").trigger("click");
      if (action === "再選択") await select(wrapper, file("application/pdf", "other.pdf"));
      if (action === "閉じる") await wrapper.setProps({ isOpen: false });
      expect(signal.aborted).toBe(true);
      onProgress("変換が完了しました。", 100);
      finish(file("video/mp4", "clip.mp4"));
      await flushPromises();
      expect(wrapper.find("progress").exists()).toBe(false);
      expect(deps.poster).not.toHaveBeenCalled();
      expect(button(wrapper).element.disabled).toBe(action !== "再選択");
      if (action === "再選択") expect(wrapper.text()).toContain("other.pdf");
    },
  );
});

// ヘッダー検査だけを通るNGSP v4。ストリームの検証はサーバーが行う。
const savedSpz = "0193e3d2-f100-7203-b850-aa219080a1c2.spz";
const savedGlb = "0193e3d2-f100-7203-b850-aa219080a1c2.glb";
function spzFile(type = "", name = "室内.SpZ", points = 12_345) {
  const bytes = new Uint8Array(2048);
  bytes.set([78, 71, 83, 80, 4, 0, 0, 0, 0, 0, 0, 0, 0, 12, 0, 5, 32]);
  new DataView(bytes.buffer).setUint32(8, points, true);
  return new File([bytes], name, { type });
}

describe("3D空間の登録", () => {
  beforeEach(() => {
    deps.get.mockResolvedValue({ data: { is_private: true } });
    deps.post.mockResolvedValue({ data: { uuid_filename: savedSpz } });
  });

  it.each([
    ["spz", "", false],
    ["spz", "application/octet-stream", true],
    ["spz", "image/png", false],
    ["glb", "", true],
    ["glb", "application/octet-stream", false],
    ["glb", "model/gltf-binary", true],
    ["glb", "image/png", false],
  ] as const)(
    "%sをMIME '%s' に依存せずそのまま送信する（3D専用 %s）",
    async (kind, type, modelMode) => {
      const wrapper = render();
      await wrapper.setProps({ modelMode });
      const accept = wrapper.get('input[type="file"]').attributes("accept");
      expect(accept).toContain(".glb");
      expect(accept).toContain(".spz");
      expect(accept.includes("image/png")).toBe(!modelMode);
      const file =
        kind === "glb" ? glbFile(type, "玄関.1[東].GLB") : spzFile(type, "玄関.1[東].SpZ");
      const saved = kind === "glb" ? savedGlb : savedSpz;
      deps.post.mockImplementationOnce(async (_url, _body, { onUploadProgress }) => {
        onUploadProgress({ loaded: file.size, total: file.size });
        return { data: { uuid_filename: saved } };
      });
      await select(wrapper, file);
      expect(deps.get).toHaveBeenCalledWith(
        getUserInfoUrl,
        expect.objectContaining({ fetchOptions: { cache: "no-store" } }),
      );
      expect(wrapper.text()).toContain(file.name);
      const meta = wrapper.get(".summary-meta").text();
      if (kind === "glb") {
        expect(meta).toContain("GLB 2.0");
        expect(meta).toContain("三角形 1");
        expect(meta).toContain("テクスチャ 0");
      } else {
        expect(meta).toContain("12,345 点");
        expect(meta).toContain("SPZ v4");
        expect(meta).toContain("2 KiB");
      }
      expect(wrapper.text()).not.toContain("公開");
      expect(deps.resize).not.toHaveBeenCalled();
      expect(deps.poster).not.toHaveBeenCalled();
      expect(wrapper.text()).not.toContain("リンクの表示名");
      expect(wrapper.find('input[type="text"]').exists()).toBe(false);
      await upload(wrapper);
      const payload = deps.post.mock.calls[0]![1] as FormData;
      expect(deps.get).toHaveBeenCalledTimes(2);
      expect(payload.get("asset_kind")).toBe(kind);
      expect(payload.get("upload_file")).toBe(file);
      expect(payload.has("poster_file")).toBe(false);
      expect(wrapper.emitted("uploadProgressChange")?.at(-2)?.[0]).toMatchObject({
        phase: "finalizing",
        message: `${kind.toUpperCase()}のデータを検査して保存しています。`,
      });
      expect(wrapper.emitted("uploaded")).toEqual([
        [`[3D空間を開く（玄関.1\\[東\\]）](/images/${kind}/${saved})`, saved],
      ]);
      expect(wrapper.emitted("uploadProgressChange")?.at(-1)?.[0]).toMatchObject({ isOpen: false });
      expect(button(wrapper).element.disabled).toBe(true);
    },
  );

  it.each([
    { maxTouchPoints: 5, userAgent: "Macintosh" },
    { maxTouchPoints: 0, userAgent: "iPad" },
    { maxTouchPoints: 0, userAgent: "iPhone" },
  ])("タッチ端末・iOSでは拡張子を絞り込まない（$userAgent）", async (device) => {
    vi.stubGlobal("navigator", device);
    try {
      const wrapper = render();
      expect(wrapper.get('input[type="file"]').attributes("accept")).toBeUndefined();
      await wrapper.setProps({ modelMode: true });
      expect(wrapper.get('input[type="file"]').attributes("accept")).toBeUndefined();
      await select(wrapper, file());
      expect(button(wrapper).element.disabled).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("選択した形式と保存名が異なる場合はリンクを挿入しない", async () => {
    const wrapper = render();
    await select(wrapper, glbFile());
    await upload(wrapper);
    expect(wrapper.emitted("uploaded")).toBeUndefined();
    expect(wrapper.get('[role="alert"]').text()).toContain("保存名");
    expect(button(wrapper).element.disabled).toBe(true);
  });

  it("変更後の上限を3D空間の案内とSPZ・GLBの選択に反映する", async () => {
    const wrapper = render();
    useApplicationInitStore().appInitData.maxUploadFileSizeMb = 500;
    await wrapper.setProps({ modelMode: true });
    expect(wrapper.text()).toContain("500 MiBまで");
    const boundary = spzFile();
    Object.defineProperty(boundary, "size", { value: 500 * 1024 ** 2 });
    await select(wrapper, boundary);
    expect(button(wrapper).element.disabled).toBe(false);
    const oversized = glbFile();
    Object.defineProperty(oversized, "size", { value: 500 * 1024 ** 2 + 1 });
    await select(wrapper, oversized);
    expect(wrapper.get('[role="alert"]').text()).toContain("500 MiB");
    expect(button(wrapper).element.disabled).toBe(true);
  });

  it("3D空間の選択では他形式・不正なヘッダー・上限超過を拒否する", async () => {
    const wrapper = render();
    await wrapper.setProps({ modelMode: true });
    expect(wrapper.text()).toContain("3D空間の追加");
    await select(wrapper);
    expect(wrapper.emitted("message")).toContainEqual(["SPZまたはGLBファイルを選択してください。"]);
    await select(wrapper, file());
    expect(deps.resize).not.toHaveBeenCalled();
    await select(wrapper, file("", "broken.glb"));
    expect(wrapper.get('[role="alert"]').text()).toContain("GLB");
    const oversized = glbFile();
    Object.defineProperty(oversized, "size", { value: 100 * 1024 ** 2 + 1 });
    await select(wrapper, oversized);
    expect(wrapper.get('[role="alert"]').text()).toContain("100 MiB");
    await select(wrapper, file("", "broken.spz"));
    expect(wrapper.get('[role="alert"]').text()).toContain("SPZ形式");
    await select(wrapper, spzFile("", "big.spz", 5_000_001));
    expect(wrapper.get('[role="alert"]').text()).toContain("500万点");
    expect(deps.get).not.toHaveBeenCalled();
    expect(button(wrapper).element.disabled).toBe(true);
  });

  it.each(["spz", "glb"])("%sを公開アカウントで選んでも設定状況を表示しない", async (kind) => {
    deps.get.mockResolvedValue({ data: { is_private: false } });
    const wrapper = render();
    await select(wrapper, kind === "glb" ? glbFile() : spzFile());
    expect(button(wrapper).element.disabled).toBe(false);
    expect(wrapper.text()).not.toContain("公開");
    expect(wrapper.text()).not.toContain("マーカーを保存する前");
  });

  it.each(["spz", "glb"])(
    "%sの公開範囲の確認失敗と直前の変更では登録を保留し、確認後に再試行できる",
    async (kind) => {
      const wrapper = render();
      const saved = kind === "glb" ? savedGlb : savedSpz;
      deps.post.mockResolvedValueOnce({ data: { uuid_filename: saved } });
      deps.get.mockRejectedValueOnce(new Error("network error"));
      await select(wrapper, kind === "glb" ? glbFile() : spzFile());
      expect(button(wrapper).element.disabled).toBe(true);
      expect(wrapper.get('[role="alert"]').text()).toContain("公開範囲を確認できませんでした");
      await wrapper.get(".spz-retry").trigger("click");
      await flushPromises();
      expect(button(wrapper).element.disabled).toBe(false);
      expect(wrapper.text()).not.toContain("公開");
      deps.get.mockRejectedValueOnce(new Error("network error"));
      await upload(wrapper);
      expect(deps.post).not.toHaveBeenCalled();
      expect(button(wrapper).element.disabled).toBe(true);
      await wrapper.get(".spz-retry").trigger("click");
      await flushPromises();
      deps.get.mockResolvedValue({ data: { is_private: false } });
      await upload(wrapper);
      expect(deps.post).not.toHaveBeenCalled();
      expect(wrapper.text()).not.toContain("マーカーを保存する前");
      expect(wrapper.get('[role="alert"]').text()).toContain("公開範囲が変更");
      await upload(wrapper);
      expect(wrapper.emitted("uploaded")?.[0]?.[0]).toBe(
        `[3D空間を開く（室内）](/images/${kind}/${saved})`,
      );
    },
  );

  it("選択し直した後は前の公開範囲の応答で状態を上書きしない", async () => {
    const wrapper = render();
    let resolve!: (value: unknown) => void;
    deps.get.mockReturnValueOnce(
      new Promise((res) => {
        resolve = res;
      }),
    );
    await select(wrapper, glbFile());
    expect(button(wrapper).element.disabled).toBe(true);
    expect(button(wrapper).text()).toBe("確認中...");
    await select(wrapper, spzFile("", "別の部屋.spz"));
    resolve({ data: { is_private: false } });
    await flushPromises();
    expect(button(wrapper).element.disabled).toBe(false);
    deps.get.mockResolvedValueOnce({ data: { is_private: false } });
    await upload(wrapper);
    expect(deps.post).not.toHaveBeenCalled();
    expect(wrapper.get('[role="alert"]').text()).toContain("公開範囲が変更");
    expect(wrapper.text()).toContain("別の部屋.spz");
    await wrapper.setProps({ isOpen: false });
    expect(wrapper.text()).not.toContain("別の部屋.spz");
  });

  it("サーバー側のエラー後も同じSPZを再送して元のファイル名でリンクを作る", async () => {
    const wrapper = render();
    deps.post.mockRejectedValueOnce({
      response: { status: 429, data: { error: "too many requests: SPZを検査中です。" } },
    });
    await select(wrapper, spzFile("", "入口.spz"));
    await upload(wrapper);
    expect(wrapper.get('[role="alert"]').text()).toBe("SPZを検査中です。");
    expect(button(wrapper).element.disabled).toBe(false);
    await upload(wrapper);
    expect(deps.post).toHaveBeenCalledTimes(2);
    expect(wrapper.emitted("uploaded")?.[0]?.[0]).toBe(
      `[3D空間を開く（入口）](/images/spz/${savedSpz})`,
    );
  });

  if (!mobile) {
    it("クリップボードを拒否されたときも手動コピー用のSPZリンクを出す", async () => {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: vi.fn().mockRejectedValue(new Error("permission")) },
        configurable: true,
      });
      const wrapper = render(false);
      await select(wrapper, spzFile());
      await upload(wrapper);
      expect(wrapper.emitted("showUploadedUrl")).toEqual([
        [`[3D空間を開く（室内）](/images/spz/${savedSpz})`, savedSpz],
      ]);
      expect(deps.post).toHaveBeenCalledOnce();
    });
  }
});
