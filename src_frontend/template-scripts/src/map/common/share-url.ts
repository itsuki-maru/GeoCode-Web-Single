export interface SharedUrlSummary {
  id: string;
  url: string;
  label: string | null;
  expiration: string;
  is_password_protected: boolean;
  is_snapshot: boolean;
}

export function canUpdateSharedUrl(row: SharedUrlSummary, snapshotMode: boolean): boolean {
  return row.is_snapshot === snapshotMode;
}

export function shareUpdateLocation(row: SharedUrlSummary): string {
  return row.is_snapshot ? "全画面地図から更新できます（PC版）。" : "地図トップから更新できます。";
}

export function formatShareExpiration(value?: string): string {
  if (!value) return "";
  const date = new Date(value.replace(" ", "T") + "Z");
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}

export function shareSaveErrorMessage(error: unknown, updating: boolean): string {
  const response = (error as { response?: { status?: number; data?: { error?: unknown } } })
    ?.response;
  if (updating && response?.status === 404) {
    return "この共有URLは失効または期限切れです。一覧に戻ってください。";
  }
  const detail = response?.data?.error;
  if (typeof detail === "string" && detail.length > 0 && detail.length <= 500) return detail;
  if (response?.status === 413) {
    return "共有するデータが大きすぎます。地図の対象を絞ってからもう一度実行してください。";
  }
  return "共有リンクを作成できませんでした。通信状態を確認してもう一度実行してください。";
}
