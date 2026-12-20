// @vitest-environment node
import { gzipSync } from "node:zlib";
import { DomUtils, parseDocument } from "htmlparser2";
import { Marked } from "marked";
import { describe, expect, test } from "vitest";
import { inspectSpz } from "../src/spz-viewer/header";
import {
  inspectSpzUpload,
  isSavedSPZ,
  isSPZ,
  spzDisplayName,
  spzMarkdown,
  spzViewerPath,
} from "../src/spz-viewer/media";

const saved = "0193e3d2-f100-7203-b850-aa219080a1c2.spz";
const path = `/images/spz/${saved}`;

describe("3D空間のファイル名とリンク", () => {
  test("選択時は拡張子の大文字・小文字を区別せず、末尾の拡張子だけを取り除く", () => {
    expect(isSPZ(" 玄関.spz.外側.SpZ")).toBe(true);
    expect(spzDisplayName(" 玄関.spz.外側.SpZ")).toBe("玄関.spz.外側");
    expect(isSPZ("scan.spz.gz")).toBe(false);
    expect(isSPZ("scanspz")).toBe(false);
    expect(isSPZ("scan.spz ")).toBe(false);
    expect(spzDisplayName(".SPZ")).toBe("");
  });

  test("リンク先には小文字のUUIDと .spz だけを許可する", () => {
    expect(isSavedSPZ(saved)).toBe(true);
    expect(spzViewerPath(saved)).toBe(path);
    for (const name of [
      "scan.spz",
      saved.slice(1),
      saved.replace("a", "g"),
      saved.replace("f", "F"),
      saved.replace(".spz", ".SPZ"),
      saved.replace(".spz", ".png"),
      `../${saved}`,
      `${saved}?download`,
      `${saved}#a`,
    ]) {
      expect(isSavedSPZ(name)).toBe(false);
      expect(() => spzMarkdown(name, "玄関")).toThrow("保存名");
    }
  });

  test("空白のみの表示名は省略し、記号や改行を含む名前も単一のリンクにする", () => {
    expect(spzMarkdown(saved, " \t\r\n ")).toBe(`[3D空間を開く](${path})`);
    const name = "入口\\[A] ![図](x) ?[動画](y) **強調** _a_ ~~b~~ `c` | <b> &amp;";
    const markdown = spzMarkdown(saved, `  東側\r\n\t${name}  `);
    const html = new Marked().parseInline(markdown, { async: false });
    const doc = parseDocument(html);
    const [link] = DomUtils.getElementsByTagName("a", doc);
    expect(doc.children).toHaveLength(1);
    expect(link.attribs.href).toBe(path);
    expect(link.children.every((child) => child.type === "text")).toBe(true);
    expect(DomUtils.textContent(link)).toBe(`3D空間を開く（東側 ${name}）`);
  });
});

// 属性本体はダミー。先頭だけを調べるクライアント側の登録前検査を対象にする。
function file({ name = "室内.SpZ", version = 4, gzip = false, count = 24, sh = 0, toc = 32 } = {}) {
  const bytes = new Uint8Array(gzip ? 16 : 512);
  bytes.set([78, 71, 83, 80]); // NGSP
  const header = new DataView(bytes.buffer);
  header.setUint32(4, version, true);
  header.setUint32(8, count, true);
  bytes[12] = sh;
  bytes[13] = 12;
  if (gzip) return new File([new Uint8Array(gzipSync(bytes))], name);
  bytes[14] = toc > 32 ? 2 : 0;
  bytes[15] = sh === 0 ? 5 : 6;
  header.setUint32(16, toc, true);
  return new File([bytes], name);
}

describe("SPZ登録前の検査", () => {
  test("拡張子込みで100文字まで許可し、制御文字と別の拡張子を拒否する", async () => {
    const stem = "🗺".repeat(96);
    await expect(inspectSpzUpload(file({ name: `${stem}.SPZ` }))).resolves.toMatchObject({
      version: 4,
    });
    for (const name of [`${stem}a.spz`, "a\tb.spz", "a\nb.spz", "a\u007fb.spz"]) {
      await expect(inspectSpzUpload(file({ name }))).rejects.toThrow("ファイル名");
    }
    await expect(inspectSpzUpload(file({ name: "scan.ply" }))).rejects.toThrow("拡張子");
  });

  test("100 MiBちょうどまで許可し、1バイト超過で拒否する", async () => {
    const input = file();
    const limit = 100 * 1024 ** 2;
    Object.defineProperty(input, "size", { value: limit, configurable: true });
    await expect(inspectSpzUpload(input)).resolves.toMatchObject({ version: 4 });
    Object.defineProperty(input, "size", { value: limit + 1 });
    await expect(inspectSpzUpload(input)).rejects.toThrow("100 MiB");
  });

  test.each([2, 3, 4])("対応版v%iの点数とSH次数を返す", async (version) => {
    const input = file({ version, gzip: version < 4, sh: 2 });
    await expect(inspectSpzUpload(input)).resolves.toEqual({
      version,
      numSplats: 24,
      shDegree: 2,
    });
  });

  test("ローカル閲覧可能なgzip v1・v4も登録では拒否する", async () => {
    for (const version of [1, 4]) {
      const input = file({ version, gzip: true });
      await expect(inspectSpz(input)).resolves.toMatchObject({ version });
      await expect(inspectSpzUpload(input)).rejects.toThrow("未対応");
    }
    await expect(inspectSpzUpload(file({ version: 3, gzip: false }))).rejects.toThrow("未対応");
  });

  // 点数に対する圧縮率制限を満たす仮のファイル長を渡し、大きな本体を確保しない。
  const inspect = (input: File) => inspectSpz(input, 64 * 1024, { upload: true });
  test("500万点は許可し、0点・500万点超過を拒否する", async () => {
    await expect(inspect(file({ count: 5_000_000 }))).resolves.toMatchObject({
      numSplats: 5_000_000,
    });
    await expect(inspect(file({ count: 0 }))).rejects.toThrow("点数");
    await expect(inspect(file({ count: 5_000_001 }))).rejects.toThrow("500万点");
  });

  test.each([
    // gzipの16バイトに加え、SH次数3ではv2が64バイト/点、v3が65バイト/点。
    [2, 4_194_303],
    [3, 4_129_776],
  ])("gzip v%iの回転属性の長さを考慮して展開後256 MiBまで許可する", async (version, count) => {
    const header = { version, gzip: true, count, sh: 3 };
    await expect(inspect(file(header))).resolves.toMatchObject({ numSplats: count });
    await expect(inspect(file({ ...header, count: count + 1 }))).rejects.toThrow("256 MiB");
  });

  test("v4では拡張領域と目次も展開サイズに加算する", async () => {
    // SH次数4で 92 × 2,917,775 点 + 60バイト + 目次16バイト × 6 = 256 MiB。
    const header = { count: 2_917_775, sh: 4 };
    await expect(inspect(file({ ...header, toc: 60 }))).resolves.toMatchObject({ version: 4 });
    await expect(inspect(file({ ...header, toc: 61 }))).rejects.toThrow("256 MiB");
  });
});
