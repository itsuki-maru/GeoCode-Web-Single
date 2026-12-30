export interface MovConversionOptions {
  limitMb: number;
  signal: AbortSignal;
  onProgress: (message: string, percent: number | null) => void;
}

export function isMovFile(file: File): boolean {
  // iOSの「ファイル」などではMIME型が空の場合もある。
  return /\.mov$/i.test(file.name) || file.type === "video/quicktime";
}

export async function convertMovToMp4(file: File, options: MovConversionOptions): Promise<File> {
  options.signal.throwIfAborted();
  options.onProgress("動画変換の準備をしています。初回は時間がかかります。", null);
  // PC・モバイル共通の独立したビルド成果物。通常のファイル選択では取得しない。
  const url = "/assets/mov-ffmpeg-0.13.0.js";
  let converter: { convert: (file: File, options: MovConversionOptions) => Promise<File> };
  try {
    converter = await import(/* @vite-ignore */ url);
  } catch {
    throw new Error("動画変換機能を読み込めませんでした。通信状況を確認してください。");
  }
  options.signal.throwIfAborted();
  return converter.convert(file, options);
}
