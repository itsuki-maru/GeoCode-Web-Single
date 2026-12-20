import { afterEach, describe, expect, it, vi } from "vitest";

import {
  installMapContentActions,
  openMarkerModel,
  resolveSameOriginContentUrl,
  resolveModelLink,
  singleMarkerModel,
} from "../src/map/common/content-actions";
import { modelMarkdown, modelViewer } from "../src/media/model";

const cleanupCallbacks: Array<() => void> = [];

afterEach(() => {
  cleanupCallbacks.splice(0).forEach((cleanup) => cleanup());
  document.body.innerHTML = "";
});

describe("map common content actions", () => {
  it("resolves only non-empty same-origin URLs", () => {
    const origin = "https://example.test";

    expect(resolveSameOriginContentUrl("/static/images/map.png", origin)?.pathname).toBe(
      "/static/images/map.png",
    );
    expect(
      resolveSameOriginContentUrl("https://example.test/images/html/info.html", origin)?.pathname,
    ).toBe("/images/html/info.html");
    expect(resolveSameOriginContentUrl("https://attacker.example/map.png", origin)).toBeNull();
    expect(resolveSameOriginContentUrl(42, origin)).toBeNull();
  });

  it("previews only approved same-origin image paths", () => {
    document.body.innerHTML = `
      <img id="allowed" class="marker-preview-image" data-preview-src="/static/images/photo.png?size=full#image">
      <img id="blocked-path" class="marker-preview-image" data-preview-src="/private/photo.png">
      <img id="blocked-origin" class="marker-preview-image" data-preview-src="https://attacker.example/static/images/photo.png">
    `;
    const previewImage = vi.fn();
    cleanupCallbacks.push(
      installMapContentActions({
        origin: "https://example.test",
        previewImage,
      }),
    );

    click("allowed");
    click("blocked-path");
    click("blocked-origin");

    expect(previewImage).toHaveBeenCalledExactlyOnceWith(
      "/static/images/photo.png?size=full#image",
    );
  });

  it("delegates same-origin downloads and prevents navigation", () => {
    document.body.innerHTML = `
      <a id="allowed" class="markdown-download-link" data-download-href="/static/images/document.pdf?download=1">Download</a>
      <a id="blocked" class="markdown-download-link" data-download-href="https://attacker.example/document.pdf">Blocked</a>
    `;
    const downloadFile = vi.fn();
    cleanupCallbacks.push(
      installMapContentActions({
        downloadFile,
        origin: "https://example.test",
      }),
    );

    const allowedEvent = click("allowed");
    const blockedEvent = click("blocked");

    expect(allowedEvent.defaultPrevented).toBe(true);
    expect(blockedEvent.defaultPrevented).toBe(true);
    expect(downloadFile).toHaveBeenCalledExactlyOnceWith("/static/images/document.pdf?download=1");
  });

  it("handles clicks from descendants through event delegation", () => {
    document.body.innerHTML = `
      <a class="markdown-download-link" data-download-href="/document.pdf"><span id="child">Download</span></a>
    `;
    const downloadFile = vi.fn();
    cleanupCallbacks.push(
      installMapContentActions({
        downloadFile,
        origin: "https://example.test",
      }),
    );

    click("child");
    expect(downloadFile).toHaveBeenCalledWith("/document.pdf");
  });
});

describe.each(["spz", "glb"])("3D空間を開くリンク (%s)", (format) => {
  const origin = "https://example.test";
  const other = format === "spz" ? "glb" : "spz";
  const id = "0193e3d2-f100-7203-b850-aa219080a1c2";
  const filename = `${id}.${format}`;
  const { path } = modelViewer(filename);
  const link = modelMarkdown(filename, "玄関 [南] (1) & <庭>");

  it("登録画面のリンクと同一オリジンの絶対URLを受け付ける", () => {
    expect(singleMarkerModel(link, origin)).toBe(filename);
    expect(singleMarkerModel(" \n" + modelMarkdown(filename, "") + "\r\n", origin)).toBe(filename);
    expect(singleMarkerModel(`[玄関](${origin}${path})`, origin)).toBe(filename);
  });

  it.each([
    "https://other.test" + path,
    "//example.test" + path,
    "https://example.test@other.test" + path,
    "https://other.test@example.test" + path,
    "/static/images/" + filename,
    path + "?other=1",
    path + "#frame",
    path + "/",
    "/other/.." + path,
    `/images/${other}/${filename}`,
    `${origin}/images/${other}/${filename}`,
    path.replace("/images/", "/%69mages/"),
    path.toUpperCase(),
    `/images/${format}/user.${format}`,
    `/images/${format}/../${format}/${filename}`,
    "blob:" + origin + path,
  ])("正規のリンク以外を認識しない %s", (href) => {
    expect(resolveModelLink(href, origin)).toBeNull();
    expect(singleMarkerModel(`[3D空間を開く](${href})`, origin)).toBeNull();
  });

  it.each([
    "本文\n" + link,
    link + "\n後続の説明",
    link + link,
    link + "\n" + link,
    link + "\n" + modelMarkdown(`${id}.${other}`, "別形式"),
    link + "\n![写真](/static/images/photo.jpg)",
    link + "\n[PDF](/guide.pdf)",
    "!" + link,
    "?" + link,
    "[" + link + "](/other)",
    "    " + link,
    "\t" + link,
    "`" + link + "`",
    "~~~\n" + link + "\n~~~",
    "> " + link,
    `<a href="${path}">3D</a>`,
    `[3D][x]\n\n[x]: ${path}`,
  ])("混在・複数・コードや画像は直接起動しない %s", (markdown) => {
    expect(singleMarkerModel(markdown, origin)).toBeNull();
  });

  it("ユーザーのクリック以外で直接起動しない", () => {
    const preview = vi.fn();
    openMarkerModel({}, link, preview);
    openMarkerModel({ originalEvent: new MouseEvent("click") }, link, preview);
    openMarkerModel(
      { originalEvent: { type: "mouseover", isTrusted: true } as Event },
      link,
      preview,
    );
    expect(preview).not.toHaveBeenCalled();
  });

  it("Leafletが連続タップの伝播を止めても選択したリンクを1回だけ開く", () => {
    const previewModel = vi.fn();
    document.body.innerHTML = `<div id="popup"><a class="markdown-${format}-link" href="${path}" id="link">開く</a></div>`;
    document.getElementById("popup")!.addEventListener("click", (event) => event.stopPropagation());
    cleanupCallbacks.push(installMapContentActions({ origin, previewModel }));
    expect(click("link").defaultPrevented).toBe(true);
    expect(previewModel).toHaveBeenCalledExactlyOnceWith(filename);
  });

  it("明示的に選択した1件だけを開き、外部リンクや修飾キー付きクリックを妨げない", () => {
    const previewModel = vi.fn();
    document.body.innerHTML = `
      <a class="markdown-${format}-link" href="${path}"><span id="first">3D</span></a>
      <a class="markdown-${other}-link" href="${path}" id="mismatch">形式違い</a>
      <a class="markdown-${format}-link" href="https://other.test${path}" id="external">外部</a>`;
    const remove = installMapContentActions({ origin, previewModel });
    cleanupCallbacks.push(remove);
    expect(click("first").defaultPrevented).toBe(true);
    // jsdom のページ遷移を試験中だけ抑止する。
    const navigate = vi.fn();
    const observe = (event: MouseEvent) => {
      if (!event.defaultPrevented) navigate();
      event.preventDefault();
    };
    window.addEventListener("click", observe);
    cleanupCallbacks.push(() => window.removeEventListener("click", observe));
    click("external");
    click("mismatch");
    document
      .getElementById("first")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    remove();
    click("first");
    expect(navigate).toHaveBeenCalledTimes(4);
    expect(previewModel).toHaveBeenCalledExactlyOnceWith(filename);
  });
});

function click(elementId: string): MouseEvent {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  document.getElementById(elementId)?.dispatchEvent(event);
  return event;
}
