const defaultHours = 6;
const millisecondsPerHour = 3_600_000;

function storageKey(apiUrl: string, accountId: string) {
  const endpoint = new URL(apiUrl || "/", window.location.origin).href;
  return `geocode-web:map-cache-hours:${encodeURIComponent(endpoint)}:${encodeURIComponent(accountId)}`;
}

function parseHours(input: string | number | null): number | null {
  if (
    typeof input !== "number" &&
    !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(input?.trim() ?? "")
  )
    return null;
  const hours = Number(input);
  return Number.isFinite(hours) && hours >= 0 ? hours : null;
}

export function getMapCacheHours(apiUrl: string, accountId: string): number {
  if (!accountId) return defaultHours;
  try {
    const key = storageKey(apiUrl, accountId);
    const hours = parseHours(localStorage.getItem(key));
    if (hours !== null) return hours;
    localStorage.setItem(key, String(defaultHours));
  } catch {
    // 端末ストレージを利用できない場合も、地図は既定の有効時間で動作する。
  }
  return defaultHours;
}

/** 保存に失敗したときは呼び出し元で利用者に知らせる。 */
export function setMapCacheHours(
  apiUrl: string,
  accountId: string,
  input: string | number,
): number {
  if (!accountId) throw Error("地図の利用者を確認できませんでした。");
  const hours = parseHours(input) ?? defaultHours;
  localStorage.setItem(storageKey(apiUrl, accountId), String(hours));
  return hours;
}

export function isMapCacheFresh(
  fetchedAt: number | null | undefined,
  hours: number,
  now = Date.now(),
): boolean {
  return (
    typeof fetchedAt === "number" &&
    Number.isFinite(fetchedAt) &&
    fetchedAt >= 0 &&
    Number.isFinite(now) &&
    now >= fetchedAt &&
    Number.isFinite(hours) &&
    hours > 0 &&
    (now - fetchedAt) / millisecondsPerHour < hours
  );
}
