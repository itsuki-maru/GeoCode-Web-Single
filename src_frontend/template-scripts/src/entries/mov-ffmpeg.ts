import { FFmpeg, FFFSType } from "@ffmpeg/ffmpeg";
import type { MovConversionOptions } from "../media/mov";

const input = "/input/source.mov";
const output = "result.mp4";
const assets = new URL(".", import.meta.url);

interface Stream {
  index: number;
  codec_type: string;
  codec_name: string;
  profile?: string;
  pix_fmt?: string;
  color_transfer?: string;
  channels?: number;
  disposition?: { attached_pic?: number };
}

async function inspect(ffmpeg: FFmpeg, path: string) {
  const code = await ffmpeg.ffprobe([
    "-v",
    "error",
    "-f",
    "mov",
    "-show_entries",
    "stream=index,codec_type,codec_name,profile,pix_fmt,color_transfer,channels:stream_disposition=attached_pic:format=size",
    "-of",
    "json",
    "-o",
    "probe.json",
    path,
  ]);
  if (code !== 0) throw new Error("ffprobe failed");
  const json = await ffmpeg.readFile("probe.json", "utf8");
  if (typeof json !== "string") throw new Error("Invalid probe result");
  const data: { streams: Stream[]; format: { size: string } } = JSON.parse(json);
  const video = data.streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = data.streams.find((s) => s.codec_type === "audio");
  if (!video) throw new Error("No video");
  return { video, audio, size: Number(data.format.size) };
}

function videoOptions(video: Stream): string[] {
  const hdr = video.color_transfer === "smpte2084" || video.color_transfer === "arib-std-b67";
  if (
    !hdr &&
    video.codec_name === "h264" &&
    video.pix_fmt === "yuv420p" &&
    ["Constrained Baseline", "Baseline", "Main", "High"].includes(video.profile ?? "")
  ) {
    return ["-c:v", "copy"];
  }
  // HDRは単に8ビット化すると白飛びや色ずれが起きるため、線形光でSDRへ変換する。
  const filters = ["pad=ceil(iw/2)*2:ceil(ih/2)*2"];
  if (hdr) {
    filters.push(
      "zscale=t=linear:npl=100",
      "format=gbrpf32le",
      "zscale=p=bt709",
      "tonemap=tonemap=hable:desat=0",
      "zscale=t=bt709:m=bt709:r=tv",
      "format=yuv420p",
    );
  }
  return [
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-vf",
    filters.join(","),
    "-pix_fmt",
    "yuv420p",
  ];
}

function audioOptions(audio?: Stream): string[] {
  if (!audio) return [];
  if (audio.codec_name === "aac" && audio.profile === "LC" && (audio.channels ?? 0) <= 2) {
    return ["-c:a", "copy"];
  }
  return ["-c:a", "aac", "-b:a", "128k", "-ac", audio.channels === 1 ? "1" : "2", "-ar", "48000"];
}

export async function convert(
  file: File,
  { signal, limitMb, onProgress }: MovConversionOptions,
): Promise<File> {
  signal.throwIfAborted();
  const ffmpeg = new FFmpeg();
  const stop = () => ffmpeg.terminate();
  signal.addEventListener("abort", stop, { once: true });
  let failure =
    "動画変換機能を読み込めませんでした。通信状況とブラウザーの対応状況を確認してください。";
  try {
    await ffmpeg.load({
      classWorkerURL: new URL("mov-ffmpeg-worker-0.13.0.js", assets).href,
      coreURL: new URL("mov-ffmpeg-core-0.13.0.js", assets).href,
      wasmURL: new URL("mov-ffmpeg-core-0.13.0.wasm", assets).href,
    });
    failure = "MOVの映像を読み取れませんでした。ファイルの形式や内容を確認してください。";
    onProgress("MOVの映像と音声を確認しています。", null);
    // 端末上の原本を読み取り専用で参照し、全体のコピーや元のファイル名の解釈を避ける。
    await ffmpeg.createDir("/input");
    const mounted = await ffmpeg.mount(
      FFFSType.WORKERFS,
      { blobs: [{ name: "source.mov", data: file }] },
      "/input",
    );
    if (!mounted) throw new Error(failure);
    const { video, audio } = await inspect(ffmpeg, input);
    failure = "MP4に変換できませんでした。短い動画にするか、MP4に変換してから選択してください。";
    const message = "MOVをMP4に変換しています。";
    onProgress(message, 0);
    let last = 0;
    ffmpeg.on("progress", ({ progress }) => {
      const percent = Math.min(99, Math.floor(progress * 100));
      if (percent > last && !signal.aborted) {
        last = percent;
        onProgress(message, percent);
      }
    });
    const limit = limitMb * 1024 ** 2;
    const code = await ffmpeg.exec([
      "-xerror",
      "-abort_on",
      "empty_output_stream",
      "-f",
      "mov",
      "-i",
      input,
      "-map",
      `0:${video.index}`,
      ...(audio ? ["-map", `0:${audio.index}`] : []),
      "-map_metadata",
      "-1",
      "-map_chapters",
      "-1",
      ...videoOptions(video),
      ...audioOptions(audio),
      "-movflags",
      "+faststart",
      // 上限超過時は早期に打ち切る。-fsでも終了コードが0になるため、必ず実サイズを確認する。
      "-fs",
      String(limit + 1),
      output,
    ]);
    if (code !== 0) throw new Error(failure);
    onProgress("変換したMP4を確認しています。", null);
    const result = await inspect(ffmpeg, output);
    if (result.size > limit) {
      failure = `変換後のMP4が${limitMb} MiBを超えています。短い動画でお試しください。`;
      throw new Error(failure);
    }
    if (
      !(result.size > 0) ||
      result.video.codec_name !== "h264" ||
      (audio && result.audio?.codec_name !== "aac")
    )
      throw new Error(failure);
    const bytes = await ffmpeg.readFile(output);
    if (
      typeof bytes === "string" ||
      bytes.byteLength !== result.size ||
      !(bytes.buffer instanceof ArrayBuffer)
    ) {
      throw new Error(failure);
    }
    const stem = file.name.replace(/\.[^.]*$/, "") || "video";
    return new File(
      [new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)],
      `${stem}.mp4`,
      {
        type: "video/mp4",
        lastModified: file.lastModified,
      },
    );
  } catch {
    signal.throwIfAborted();
    throw new Error(failure);
  } finally {
    signal.removeEventListener("abort", stop);
    if (!signal.aborted) stop();
  }
}
