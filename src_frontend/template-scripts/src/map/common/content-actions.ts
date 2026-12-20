import { savedModelFormat } from "../../media/model";

export const MODEL_LINK_SELECTOR = "a.markdown-spz-link, a.markdown-glb-link";

interface MapContentActionsOptions {
  downloadFile?: (path: string) => void;
  origin?: string;
  previewImage?: (path: string) => void;
  previewModel?: (filename: string) => void;
  root?: Document;
}

// URL の正規化前に照合する。相対パスの遡り、別オリジン、クエリ・断片等は許可しない。
export function resolveModelLink(href: unknown, origin = window.location.origin) {
  if (typeof href !== "string") return null;
  const path = href.startsWith(origin + "/") ? href.slice(origin.length) : href;
  const filename = path.slice(path.lastIndexOf("/") + 1);
  const format = savedModelFormat(filename);
  return format && path === `/images/${format}/${filename}` ? { filename, format } : null;
}

// 直接起動は通常のインラインリンク1件だけ。コードブロックのインデントを残し、
// 表示名に含まれるエスケープ済みの角括弧はリンク境界として扱わない。
export function singleMarkerModel(
  markdown: string,
  origin = window.location.origin,
): string | null {
  const body = markdown.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
  const link = /^ {0,3}\[(?:\\[^\r\n]|[^\[\]\\<>\r\n])+\]\(([^()\s]+)\)$/u.exec(body);
  return link ? (resolveModelLink(link[1], origin)?.filename ?? null) : null;
}

export function openMarkerModel(
  event: {
    originalEvent?: Event;
    target?: { isPopupOpen(): boolean; openPopup(): void };
  },
  markdown: string,
  previewModel?: (filename: string) => void,
): void {
  const click = event.originalEvent;
  if (!previewModel || !click?.isTrusted || click.type !== "click" || !markdown) return;
  const filename = singleMarkerModel(markdown);
  if (!filename) return;
  // 検索移動などですでに開いていると Leaflet がクリック時に閉じる。
  // bindPopup とこのハンドラーの登録順に関係なく、終了後にリンクを再利用できるようにする。
  const marker = event.target;
  if (marker) {
    queueMicrotask(() => {
      if (!marker.isPopupOpen()) marker.openPopup();
    });
  }
  previewModel(filename);
}

// ポップアップ以外の表示先や修飾キー付きクリックでも通常のリンクとして開けるようにする。
export function renderModelLink(href: unknown, html: string): string | undefined {
  const link = resolveModelLink(href);
  if (!link) return;
  return html.replace(
    /^<a /,
    `<a class="markdown-${link.format}-link" target="_blank" rel="noopener noreferrer" title="3D空間を開く" `,
  );
}

export function resolveSameOriginContentUrl(
  rawUrl: unknown,
  origin = window.location.origin,
): URL | null {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) return null;
  try {
    const parsed = new URL(rawUrl, origin);
    return parsed.origin === origin ? parsed : null;
  } catch {
    return null;
  }
}

export function installMapContentActions({
  downloadFile,
  origin = window.location.origin,
  previewImage,
  previewModel,
  root = document,
}: MapContentActionsOptions = {}): () => void {
  // Leaflet がポップアップ内の連続タップをダブルクリックと判定すると、
  // 2件目の click は document まで伝播しない。3Dリンクだけ先に捕捉する。
  const handleModelClick = (event: MouseEvent) => {
    if (
      !previewModel ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey ||
      !(event.target instanceof Element)
    )
      return;
    const anchor = event.target.closest(MODEL_LINK_SELECTOR);
    if (!anchor) return;
    const link = resolveModelLink(anchor.getAttribute("href"), origin);
    if (!link || !anchor.classList.contains(`markdown-${link.format}-link`)) return;
    event.preventDefault();
    previewModel(link.filename);
  };

  const handleClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest(MODEL_LINK_SELECTOR)) return;

    const previewElement = target.closest("img.marker-preview-image");
    if (previewElement) {
      const parsed = resolveSameOriginContentUrl(
        previewElement.getAttribute("data-preview-src"),
        origin,
      );
      if (!parsed || !/^\/(?:static\/images|images\/html)\//.test(parsed.pathname)) {
        return;
      }
      previewImage?.(`${parsed.pathname}${parsed.search}${parsed.hash}`);
      return;
    }

    const downloadLink = target.closest("a.markdown-download-link");
    if (!downloadLink) return;

    event.preventDefault();
    const parsed = resolveSameOriginContentUrl(
      downloadLink.getAttribute("data-download-href"),
      origin,
    );
    if (!parsed) return;
    downloadFile?.(`${parsed.pathname}${parsed.search}${parsed.hash}`);
  };

  if (previewModel) root.addEventListener("click", handleModelClick, true);
  root.addEventListener("click", handleClick);
  return () => {
    root.removeEventListener("click", handleModelClick, true);
    root.removeEventListener("click", handleClick);
  };
}
