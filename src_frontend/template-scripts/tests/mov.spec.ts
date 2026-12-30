// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { convert } from "../src/entries/mov-ffmpeg";
import { isMovFile } from "../src/media/mov";

const ffmpeg = vi.hoisted(() => ({
  load: vi.fn(),
  createDir: vi.fn(),
  mount: vi.fn(),
  ffprobe: vi.fn(),
  readFile: vi.fn(),
  on: vi.fn(),
  exec: vi.fn(),
  terminate: vi.fn(),
}));
vi.mock("@ffmpeg/ffmpeg", () => ({
  FFmpeg: class {
    constructor() {
      return ffmpeg;
    }
  },
  FFFSType: { WORKERFS: "WORKERFS" },
}));

const video = {
  index: 1,
  codec_type: "video",
  codec_name: "h264",
  profile: "High",
  pix_fmt: "yuv420p",
};
const audio = { index: 3, codec_type: "audio", codec_name: "aac", profile: "LC", channels: 2 };
const original = new File(["original"], "撮影.冬.MOV", { lastModified: 123 });
const settings = () => ({
  limitMb: 100,
  signal: new AbortController().signal,
  onProgress: vi.fn(),
});
function probe(streams: object[], size = 3) {
  ffmpeg.readFile.mockResolvedValueOnce(
    JSON.stringify({ streams, format: { size: String(size) } }),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  ffmpeg.mount.mockResolvedValue(true);
  ffmpeg.ffprobe.mockResolvedValue(0);
  ffmpeg.exec.mockResolvedValue(0);
});

describe("MOV変換", () => {
  it("拡張子またはQuickTimeのMIMEで識別する", () => {
    expect(isMovFile(original)).toBe(true);
    expect(isMovFile(new File([], "clip", { type: "video/quicktime" }))).toBe(true);
    expect(isMovFile(new File([], "clip.mov.mp4", { type: "video/mp4" }))).toBe(false);
  });

  it("カバー画像を除外し、互換性のある映像と音声は再エンコードしない", async () => {
    probe([{ ...video, index: 0, disposition: { attached_pic: 1 } }, video, audio]);
    probe([video, audio]);
    ffmpeg.readFile.mockResolvedValueOnce(new Uint8Array([0, 1, 2, 3, 4]).subarray(1, 4));
    const result = await convert(original, settings());
    expect(result).toMatchObject({ name: "撮影.冬.mp4", type: "video/mp4", lastModified: 123 });
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    const args = ffmpeg.exec.mock.calls[0][0].join(" ");
    expect(args).toContain("-map 0:1 -map 0:3");
    expect(args).toContain("-c:v copy -c:a copy");
    expect(args).not.toContain(original.name);
    expect(ffmpeg.terminate).toHaveBeenCalledOnce();
  });

  it("上限で打ち切った動画は正常終了でも読み出さない", async () => {
    probe([
      { ...video, codec_name: "hevc" },
      { ...audio, codec_name: "pcm_s16le" },
    ]);
    probe([video, audio], 100 * 1024 ** 2 + 1);
    await expect(convert(original, settings())).rejects.toThrow("100 MiB");
    const args = ffmpeg.exec.mock.calls[0][0].join(" ");
    expect(args).toContain("-c:v libx264");
    expect(args).toContain("-c:a aac");
    expect(args).toContain("-fs 104857601");
    expect(ffmpeg.readFile).toHaveBeenCalledTimes(2);
    expect(ffmpeg.terminate).toHaveBeenCalledOnce();
  });

  it("音声トラックしかない場合は変換しない", async () => {
    probe([audio]);
    await expect(convert(original, settings())).rejects.toThrow("映像を読み取れません");
    expect(ffmpeg.exec).not.toHaveBeenCalled();
    expect(ffmpeg.terminate).toHaveBeenCalledOnce();
  });

  it("変換中の中止でWorkerを終了し、進捗通知と出力の読み出しを止める", async () => {
    const controller = new AbortController();
    const options = { ...settings(), signal: controller.signal };
    probe([video]);
    ffmpeg.exec.mockImplementationOnce(async () => {
      const progress = ffmpeg.on.mock.calls[0][1];
      progress({ progress: 0.42 });
      controller.abort();
      expect(ffmpeg.terminate).toHaveBeenCalledOnce();
      progress({ progress: 1 });
      throw new Error("terminated");
    });
    await expect(convert(original, options)).rejects.toMatchObject({ name: "AbortError" });
    expect(options.onProgress).toHaveBeenLastCalledWith(expect.any(String), 42);
    expect(ffmpeg.readFile).toHaveBeenCalledOnce();
    expect(ffmpeg.terminate).toHaveBeenCalledOnce();
  });
});
