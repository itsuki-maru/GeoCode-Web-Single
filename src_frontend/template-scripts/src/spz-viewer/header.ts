// Niantic SPZ の LegacyPackedGaussiansHeader と NgspFileHeader
// https://github.com/nianticlabs/spz/blob/main/src/cc/load-spz.cc
const NGSP_MAGIC = 0x5053474e;
const NGSP_HEADER_BYTES = 32;
const GZIP_HEADER_BYTES = 16;
export const SPZ_PREFIX_BYTES = 8192;

async function readGzipHeader(file: Blob): Promise<DataView> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error(
      "このブラウザでは圧縮されたSPZを開けません。最新版のブラウザをお使いください。",
    );
  }

  // ブラウザの先読みでも本体全体を展開しないよう、圧縮入力も先頭8 KiBに制限する。
  const input = file.slice(0, SPZ_PREFIX_BYTES).stream();
  const reader = input.pipeThrough(new DecompressionStream("gzip")).getReader();
  const bytes = new Uint8Array(GZIP_HEADER_BYTES);
  try {
    let written = 0;
    while (written < bytes.length) {
      const { value, done } = await reader.read();
      if (done) throw new Error();
      const part = value.subarray(0, bytes.length - written);
      bytes.set(part, written);
      written += part.length;
    }
    return new DataView(bytes.buffer);
  } catch {
    throw new Error("SPZの圧縮ヘッダーを読み取れません。ファイルが破損している可能性があります。");
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** ヘッダーだけを検査する。属性データの展開と検査は Spark に委ねる。 */
export async function inspectSpz(
  file: Blob,
  size = file.size,
  options: { upload?: boolean } = {},
): Promise<{
  version: number;
  numSplats: number;
  shDegree: number;
}> {
  const prefix = new DataView(await file.slice(0, NGSP_HEADER_BYTES).arrayBuffer());
  const gzip = prefix.byteLength >= 2 && prefix.getUint16(0) === 0x1f8b;
  const header = gzip ? await readGzipHeader(file) : prefix;
  if (header.byteLength < 4 || header.getUint32(0, true) !== NGSP_MAGIC) {
    throw new Error(
      "SPZ形式を確認できません。ScaniverseのSplatから書き出したSPZを選んでください。",
    );
  }
  if (!gzip && header.byteLength < NGSP_HEADER_BYTES) {
    throw new Error("SPZのヘッダーが途中で切れています。");
  }
  const version = header.getUint32(4, true);
  const numSplats = header.getUint32(8, true);
  const shDegree = header.getUint8(12);
  if (options.upload) {
    // ローカル試作よりも、登録 API の対応版と上限を優先する。
    if (gzip ? version !== 2 && version !== 3 : version !== 4) {
      throw new Error("未対応のSPZ形式です。gzip版v2・v3またはNGSP版v4をご利用ください。");
    }
    if (numSplats > 5_000_000) throw new Error("SPZは500万点以下にしてください。");
  }
  if (version < (gzip ? 1 : 4) || version > 4) {
    throw new Error(`この形式のSPZバージョン（v${version}）には対応していません。`);
  }
  // 公式実装と同様に、容量に対して極端に大きな点数を宣言するデータは読み込まない。
  if (numSplats === 0 || numSplats > 0x7fffffff || numSplats * 9 > size * 1024) {
    throw new Error("SPZに記録された点数が不正です。");
  }
  if (shDegree > 4) {
    throw new Error(`SPZのSH次数（${shDegree}）には対応していません。`);
  }
  if (options.upload) {
    // src/image/spz.rs と同じ属性長。拡張や圧縮ストリームの整合性はサーバーで検証する。
    const attributes = (version === 2 ? 19 : 20) + [0, 9, 24, 45, 72][shDegree]!;
    const overhead = gzip
      ? GZIP_HEADER_BYTES
      : header.getUint32(16, true) + 16 * header.getUint8(15);
    if (numSplats * attributes + overhead > 256 * 1024 ** 2) {
      throw new Error("SPZは展開後256 MiB以下にしてください。");
    }
  }
  if (!gzip) {
    const streams = header.getUint8(15);
    const tocOffset = header.getUint32(16, true);
    // 位置・透明度・色・大きさ・向きと、SH次数が1以上ならSH係数を格納する。
    if (
      streams !== (shDegree === 0 ? 5 : 6) ||
      tocOffset < NGSP_HEADER_BYTES ||
      tocOffset + streams * 16 >= size
    ) {
      throw new Error("SPZ v4のデータ構成が不正です。");
    }
  }
  return { version, numSplats, shDegree };
}
