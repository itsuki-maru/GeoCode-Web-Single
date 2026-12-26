// APIの設定名はMBだが、サーバーと同じく1 MiB = 1,048,576バイトとして扱う。
export const DEFAULT_UPLOAD_FILE_SIZE_MB = 100;
const MIB = 1024 ** 2;
const UPLOAD_OVERHEAD_MIB = 6; // 動画ポスター・multipartの付加分を含めて安全な整数に収める。

export function parseUploadFileSizeMb(value: unknown): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= DEFAULT_UPLOAD_FILE_SIZE_MB &&
    Number.isSafeInteger((value + UPLOAD_OVERHEAD_MIB) * MIB)
    ? value
    : DEFAULT_UPLOAD_FILE_SIZE_MB;
}

export function uploadSizeError(file: File, limitMb = DEFAULT_UPLOAD_FILE_SIZE_MB) {
  if (file.size > limitMb * MIB) return `ファイルは${limitMb} MiB以下にしてください。`;
}
