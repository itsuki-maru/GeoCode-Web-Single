// 公開マニュアルから索引を更新する。--check は保存済み索引との照合のみ。
// フロントエンドの開発依存をインストール後、node scripts/update-user-guide-index.mjs で実行。
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../src_frontend/frontend/package.json', import.meta.url));
const { JSDOM } = require('jsdom');
const guideUrl = 'https://project.geocode-web.com/user-guide.html';
const indexFile = new URL('../docs/ai-user-guide-index.json', import.meta.url);

function excerpt(parts) {
  const text = parts.join('').replace(/\s+/gu, ' ').trim();
  const characters = Array.from(text);
  if (characters.length <= 600) return text;
  const prefix = characters.slice(0, 599).join('');
  const lastSentence = prefix.lastIndexOf('。');
  return (lastSentence >= 400 ? prefix.slice(0, lastSentence + 1) : prefix.trimEnd()) + '…';
}

export function buildGuideIndex(html) {
  const document = new JSDOM(html).window.document;
  const main = document.querySelector('main#main-content');
  if (!main) throw new Error('公開マニュアルの本文が見つかりません。');

  const headings = [...main.querySelectorAll('h2, h3, h4, h5, h6')].filter(
    heading => /^\d+(?:\.|\s)/u.test(heading.textContent.trim()),
  );
  const chapters = [];
  const entries = new Map();
  let chapter;
  for (const heading of headings) {
    const title = heading.textContent.replace(/\s+/gu, ' ').trim();
    const number = title.match(/^\d+(?:\.\d+)*/u)[0];
    const isChapter = heading.tagName === 'H2';
    const id = isChapter ? `guide-chapter-${number}` : `guide-section-${number.replaceAll('.', '-')}`;
    // 現在のHTMLでは英数字のIDは見出し直前のspanにあり、別名のspanが続く場合もある。
    let anchor = heading;
    while (anchor && anchor.id !== id) {
      anchor = anchor.previousElementSibling;
      if (anchor?.tagName !== 'SPAN') break;
    }
    if (anchor?.id !== id || document.getElementById(id) !== anchor) {
      throw new Error(`見出し「${title}」のアンカー ${id} を特定できません。`);
    }
    const entry = { id, title, url: `${guideUrl}#${id}`, excerpt: '' };
    entries.set(heading, entry);
    if (isChapter) {
      chapter = entry;
      chapter.sections = [];
      chapters.push(chapter);
    } else {
      if (chapter?.id !== `guide-chapter-${number.split('.')[0]}`) {
        throw new Error(`節「${title}」の親章を特定できません。`);
      }
      chapter.sections.push(entry);
    }
  }
  const anchors = [...document.querySelectorAll('[id^="guide-chapter-"], [id^="guide-section-"]')];
  const indexedIds = new Set([...entries.values()].map(entry => entry.id));
  if (!chapters.length || !chapters.some(item => item.sections.length) ||
      indexedIds.size !== headings.length || anchors.length !== indexedIds.size ||
      anchors.some(anchor => !indexedIds.has(anchor.id))) {
    throw new Error('公開マニュアルの章・節のアンカーと索引が一致しません。');
  }

  // 本文を掲載順に読み、次の見出し以降の手順が混ざらないようにする。
  let current;
  let parts = [];
  function collect(node) {
    if (entries.has(node)) {
      if (current) current.excerpt = excerpt(parts);
      current = entries.get(node);
      parts = [];
    } else if (node.nodeType === 3) {
      if (current) parts.push(node.data);
    } else if (node.nodeType === 1 && !node.matches('script, style, template, [hidden], [aria-hidden="true"]')) {
      for (const child of node.childNodes) collect(child);
      if (node.matches('p, li, th, td, pre, br, div, blockquote')) parts.push(' ');
    }
  }
  collect(main);
  current.excerpt = excerpt(parts);
  return { source_url: guideUrl, chapters };
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.length === 1 && args[0] === '--check';
  if (args.length && !check) throw new Error('使い方: node scripts/update-user-guide-index.mjs [--check]');
  const response = await fetch(guideUrl, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`マニュアルの取得に失敗しました (HTTP ${response.status})。`);
  const index = buildGuideIndex(await response.text());
  const json = JSON.stringify(index, null, 2) + '\n';
  if (check) {
    if (json !== await readFile(indexFile, 'utf8')) throw new Error('公開マニュアルと索引に差分があります。');
  } else {
    await writeFile(indexFile, json, 'utf8');
  }
  const sections = index.chapters.reduce((count, chapter) => count + chapter.sections.length, 0);
  console.log(`${check ? '照合' : '更新'}完了: ${index.chapters.length}章・${sections}節`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
