import { describe, expect, it, vi } from "vitest";

import {
  createMapXssOptions,
  installMapMarkdownRenderer,
} from "../src/map/common/markdown-renderer";

describe("map common Markdown renderer", () => {
  it.each(["direct-preview", "html-preview"] as const)(
    "keeps camera URLs inert in %s mode",
    (imageMode) => {
      const { renderer } = installRenderer({ imageMode });
      const html = renderer.image({
        href: "https://camera.test/stream?quality=60",
        text: "camera",
      });
      expect(html).toContain('data-camera-src="https://camera.test/stream?quality=60"');
      expect(html).not.toContain("<img");
      expect(html).not.toContain("thumb=true");
      expect(html).not.toContain("data-preview-src");
    },
  );
  it("renders direct preview images with thumbnail URLs", () => {
    const { renderer } = installRenderer();

    expect(renderer.image({ href: "/static/images/photo.png" })).toBe(
      '<img src="/static/images/photo.png?thumb=true" class="marker-preview-image" data-preview-src="/static/images/photo.png">',
    );
    expect(renderer.image({ href: "/photo.png?size=small" })).toContain(
      "/photo.png?size=small&thumb=true",
    );
  });

  it("maps supported mobile images to the HTML preview endpoint", () => {
    const { renderer } = installRenderer({ imageMode: "html-preview" });

    expect(renderer.image({ href: "/static/images/photo.png" })).toContain(
      'data-preview-src="/images/html/photo.png"',
    );
    expect(renderer.image({ href: "/external/photo.png" })).toBe('<img src="/external/photo.png">');
  });

  it("renders PDF downloads only in an enabled PWA", () => {
    const { renderer } = installRenderer({
      enablePwaDownloads: true,
      isRunningAsPwa: () => true,
    });

    expect(renderer.link({ href: "/guide.pdf" })).toContain('class="markdown-download-link"');
    expect(renderer.link({ href: "https://external.test/guide.pdf" })).toContain(
      'title="外部リンク"',
    );
  });

  it("opens ordinary PDF and external links in a separate tab", () => {
    const { renderer } = installRenderer();

    expect(renderer.link({ href: "/guide.pdf" })).toContain('title="PDFリンク"');
    expect(renderer.link({ href: "https://external.test/page" })).toContain(
      'rel="noopener noreferrer"',
    );
    expect(renderer.link({ href: "/internal" })).toBe('<a href="/internal">link</a>');
  });

  it.each(["spz", "glb"])(
    "%s は通常リンクを残し、同じパスの外部URLには専用操作を付けない",
    (format) => {
      const { renderer } = installRenderer();
      const path = `/images/${format}/0193e3d2-f100-7203-b850-aa219080a1c2.${format}`;
      const html = renderer.link({ href: path });
      expect(html).toContain(`class="markdown-${format}-link"`);
      expect(html).toContain(`href="${path}"`);
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).not.toContain("<iframe");
      expect(renderer.link({ href: "https://other.test" + path })).not.toContain(
        `markdown-${format}-link`,
      );
    },
  );

  it("provides the established XSS allowlist", () => {
    const options = createMapXssOptions();

    expect(options.whiteList.a).toContain("data-download-href");
    expect(options.whiteList.img).toContain("data-preview-src");
    expect(options.whiteList["app-youtube"]).toEqual(["video-id", "data-src"]);
    expect(options.whiteList["app-camera"]).toEqual(["data-camera-src"]);
    expect(options.onTag("iframe", "<iframe>")).toBe("Not Allow iframe ");
    expect(options.stripIgnoreTagBody).toEqual(["script"]);
  });
});

function installRenderer({
  enablePwaDownloads = false,
  imageMode = "direct-preview" as const,
  isRunningAsPwa = () => false,
}: {
  enablePwaDownloads?: boolean;
  imageMode?: "direct-preview" | "html-preview";
  isRunningAsPwa?: () => boolean;
} = {}) {
  const renderer = {
    image: vi.fn(() => ""),
    link: vi.fn((token: { href?: string | null }) =>
      token.href ? `<a href="${token.href}">link</a>` : "<a>link</a>",
    ),
  };
  const setOptions = vi.fn();
  installMapMarkdownRenderer({
    enablePwaDownloads,
    imageMode,
    isLocalhost: (url) => url.startsWith("https://example.test"),
    isPdf: (url) => /\.pdf$/i.test(url),
    isRunningAsPwa,
    marked: {
      Renderer: class {
        image = renderer.image;
        link = renderer.link;
      },
      setOptions,
    },
  });
  const configuredRenderer = setOptions.mock.calls[0]?.[0].renderer;
  return { renderer: configuredRenderer };
}
