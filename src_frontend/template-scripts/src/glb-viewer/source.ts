import { fetchViewerFile } from "../viewer/source";
import { glbByteLength } from "./inspect";

// 認可時の実サイズと GLB ヘッダーの宣言長を照合してから、一度だけ領域を確保する。
export async function fetchGlb(
  filename: string,
  fileSize: number,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  // GLB は 12 バイトのヘッダーに全長を符号なし 32 ビット整数で格納する。
  if (!Number.isSafeInteger(fileSize) || fileSize < 12 || fileSize > 0xffffffff)
    throw new Error("GLBのファイルサイズが不正です。");
  const { body, headers } = await fetchViewerFile(filename, "glb", signal);
  const reader = body.getReader();
  const prefix = new Uint8Array(12);
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  let offset = 0;
  const mismatch = "GLBのファイルサイズがヘッダーと一致しません。";
  try {
    // HTTP 圧縮時は Content-Length が圧縮後の長さなので、展開済みの本文で照合する。
    const length = headers.get("content-length");
    if (length !== null && !headers.has("content-encoding") && Number(length) !== fileSize)
      throw new Error(mismatch);
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      let rest = value;
      if (!bytes) {
        const part = value.subarray(0, prefix.length - offset);
        prefix.set(part, offset);
        offset += part.byteLength;
        if (offset < prefix.length) continue;
        if (glbByteLength(prefix) !== fileSize) throw new Error(mismatch);
        bytes = new Uint8Array(fileSize);
        bytes.set(prefix);
        rest = value.subarray(part.length);
      }
      if (rest.byteLength > bytes.length - offset) throw new Error(mismatch);
      bytes.set(rest, offset);
      offset += rest.byteLength;
    }
    if (!bytes || offset !== bytes.length) throw new Error(mismatch);
    return bytes.buffer;
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
