type Format = "spz" | "glb";

export function isViewerFilename(filename: string, kind: Format): boolean {
  if (typeof filename !== "string") return false;
  const match = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(spz|glb)$/.exec(filename);
  return match?.[1] === kind;
}

// 取得先は配信元の保存名で構築し、HTMLに任意のURLを受け渡さない。
export async function fetchViewerFile(filename: string, kind: Format, signal: AbortSignal) {
  if (!isViewerFilename(filename, kind)) throw new Error("3D空間のファイル名が正しくありません。");
  signal.throwIfAborted();
  const response = await fetch(`/static/images/${filename}`, {
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal,
  });
  if (response.status !== 200 || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new Error(
      [400, 403, 404].includes(response.status)
        ? "ファイルが削除されたか、閲覧権限がありません。"
        : "3D空間を取得できませんでした。時間をおいて再度お試しください。",
    );
  }

  return { body: response.body, headers: response.headers };
}
