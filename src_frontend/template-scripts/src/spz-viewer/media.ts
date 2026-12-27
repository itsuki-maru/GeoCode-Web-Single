import { inspectSpz } from "./header";
import {
  checkModelUpload,
  modelFormat,
  modelMarkdown,
  modelViewer,
  savedModelFormat,
} from "../media/model";

export function isSPZ(filename: string): boolean {
  return modelFormat(filename) === "spz";
}

export function isSavedSPZ(filename: string): boolean {
  return savedModelFormat(filename) === "spz";
}

export function spzViewerPath(savedName: string): string {
  if (!isSavedSPZ(savedName)) throw new Error("3D空間の保存名が正しくありません。");
  return modelViewer(savedName).path;
}

export function spzDisplayName(original: string): string {
  return original.replace(/\.spz$/i, "").trim();
}

export function spzMarkdown(savedName: string, displayName: string): string {
  if (!isSavedSPZ(savedName)) throw new Error("3D空間の保存名が正しくありません。");
  return modelMarkdown(savedName, displayName);
}

export async function inspectSpzUpload(file: File, limitMb?: number) {
  checkModelUpload(file, "spz", limitMb);
  return inspectSpz(file, file.size, { upload: true });
}
