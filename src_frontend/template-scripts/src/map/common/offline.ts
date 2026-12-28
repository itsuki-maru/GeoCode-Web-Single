/** 親アプリと地図 iframe はそれぞれ自分の初期設定を参照する。 */
export const isOffline = (): boolean => globalThis.document?.body?.dataset?.offline === "true";

export function isLocalUrl(value: string): boolean {
  try {
    const url = new URL(value, document.baseURI);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin === window.location.origin &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
