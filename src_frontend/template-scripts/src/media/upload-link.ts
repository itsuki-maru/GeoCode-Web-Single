export function canCopyUploadedLink(isHttps: boolean): boolean {
  return isHttps && typeof navigator.clipboard?.writeText === "function";
}

export async function tryCopyUploadedLink(markdown: string, isHttps: boolean): Promise<boolean> {
  if (!canCopyUploadedLink(isHttps)) return false;
  try {
    await navigator.clipboard.writeText(markdown);
    return true;
  } catch {
    // アップロード完了時は拒否されても、ボタン操作ならコピーできる場合がある。
    return false;
  }
}
