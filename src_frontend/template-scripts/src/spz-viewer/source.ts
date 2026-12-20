import { inspectSpz, SPZ_PREFIX_BYTES } from "./header";
import { fetchViewerFile } from "../viewer/source";

async function readPrefix(stream: ReadableStream<Uint8Array>) {
  const bytes = new Uint8Array(SPZ_PREFIX_BYTES);
  const reader = stream.getReader();
  let offset = 0;
  try {
    while (offset < bytes.length) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const part = chunk.value.subarray(0, bytes.length - offset);
      bytes.set(part, offset);
      offset += part.length;
    }
    return new Blob([bytes.subarray(0, offset)]);
  } finally {
    // tee の片方の cancel はもう片方の終了を待つため、ここでは待機しない。
    void reader.cancel().catch(() => {});
  }
}

export async function fetchSpz(filename: string, signal: AbortSignal) {
  const response = await fetchViewerFile(filename, "spz", signal);
  // ヘッダーを読んだ後も、同じ応答の先頭から Spark に渡す。
  const [probe, stream] = response.body.tee();
  try {
    const prefix = await readPrefix(probe);
    const size = Number(response.headers.get("content-length")) || 0;
    const header = await inspectSpz(prefix, size || Number.POSITIVE_INFINITY);
    signal.throwIfAborted();
    return { ...header, stream, size };
  } catch (error) {
    void stream.cancel().catch(() => {});
    throw error;
  }
}
