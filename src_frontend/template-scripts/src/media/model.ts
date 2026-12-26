import { inspectGlbFile } from "../glb-viewer/inspect";
import { isViewerFilename } from "../viewer/source";
import { uploadSizeError } from "./upload-limit";

export type ModelFormat = "spz" | "glb";

// 選択元の拡張子は大小文字を問わない。MIMEを送らない端末でも判定できる。
export function modelFormat(filename: string): ModelFormat | undefined {
  if (/\.spz$/i.test(filename)) return "spz";
  if (/\.glb$/i.test(filename)) return "glb";
}

// 配信・リンクには小文字の正規UUIDと拡張子からなる保存名だけを使用する。
export function savedModelFormat(filename: string): ModelFormat | undefined {
  const format = modelFormat(filename);
  return format && isViewerFilename(filename, format) ? format : undefined;
}

export function modelViewer(savedName: string) {
  const format = savedModelFormat(savedName);
  if (!format) throw new Error("3D空間の保存名が正しくありません。");
  return { format, path: `/images/${format}/${savedName}` };
}

export function modelDisplayName(original: string): string {
  return original.replace(/\.(spz|glb)$/i, "").trim();
}

// アップロード直後も一覧からの再挿入・コピーも、元のファイル名からリンクを作る。
export function modelFileMarkdown(savedName: string, originalName: string): string {
  return modelMarkdown(savedName, modelDisplayName(originalName));
}

export function modelMarkdown(savedName: string, displayName: string): string {
  // 改行や Markdown の区切りを含むファイル名でも単一のリンクとして挿入する。
  const name = displayName
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .replace(/[\\[\]()`*_~<>!|&]/g, "\\$&");
  const label = name ? `3D空間を開く（${name}）` : "3D空間を開く";
  return `[${label}](${modelViewer(savedName).path})`;
}

export function checkModelUpload(file: File, format: ModelFormat, limitMb?: number) {
  if (modelFormat(file.name) !== format)
    throw new Error(`拡張子が .${format} のファイルを選択してください。`);
  if (Array.from(file.name).length > 100 || /\p{Cc}/u.test(file.name)) {
    throw new Error("ファイル名は制御文字を含めず、拡張子を含む100文字以内にしてください。");
  }
  const sizeError = uploadSizeError(file, limitMb);
  if (sizeError) throw new Error(`${format.toUpperCase()}${sizeError}`);
}

export async function inspectGlbUpload(file: File, limitMb?: number) {
  checkModelUpload(file, "glb", limitMb);
  return inspectGlbFile(file);
}

// 地図と親画面で同じ判定を使い、通知の種類と保存名の形式を一致させる。
export function modelViewerMessageType(filename: unknown) {
  if (typeof filename !== "string") return;
  switch (savedModelFormat(filename)) {
    case "spz":
      return "openSpzViewer";
    case "glb":
      return "openGlbViewer";
  }
}
