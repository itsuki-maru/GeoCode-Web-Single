import { fetchViewerFile } from "../viewer/source";
import { glbByteLength } from "./inspect";

export const MAX_GLB_BYTES = 100 * 1024 ** 2;

function checkSize(size: number) {
  if (size > MAX_GLB_BYTES) throw new Error("GLBファイルは100 MiB以下にしてください。");
}

// Content-Length のない配信でもヘッダーを先に確認する。上限確認後に
// 一度だけ領域を確保し、取得し直したり受信済みの全チャンクを保持したりしない。
export async function fetchGlb(filename: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const { body, headers } = await fetchViewerFile(filename, "glb", signal);
  const reader = body.getReader();
  const prefix = new Uint8Array(12);
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  let offset = 0;
  const mismatch = "GLBのファイルサイズがヘッダーと一致しません。";
  try {
    checkSize(Number(headers.get("content-length")));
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
        const size = glbByteLength(prefix);
        checkSize(size);
        if (size < prefix.length) throw new Error(mismatch);
        bytes = new Uint8Array(size);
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
