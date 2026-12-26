import { Tokenizer } from "htmlparser2";

// htmlparser2 11 は --!> や </script/> でもコメントや要素を閉じる。
// 保存済みの本文で従来隠れていた内容を表示しないよう、段階表示は 10 系の扱いを保つ。
class ProgressiveHtmlTokenizer extends Tokenizer {
  private tail = "";

  override write(chunk: string): void {
    const prefix = this.tail;
    const input = prefix + chunk;
    // チャンクをまたぐ終了タグ名は短縮し、コメントの --! の判定に必要な末尾は残す。
    this.tail = /<\/[a-z][\w:.-]{2,}$/i.test(input) ? "</a" + input.slice(-2) : input.slice(-4);
    // Parser は元の入力から本文・属性を切り出す。字句解析用の文字だけを
    // 同じ長さで置き換え、原文と位置情報、開始タグの自己閉じを保つ。
    const tokens = input.replaceAll("--!", "--~").replace(/(<\/[a-z][\w:.-]*)\//gi, "$1~");
    super.write(tokens.slice(prefix.length));
  }

  override reset(): void {
    this.tail = "";
    super.reset();
  }
}

export const progressiveHtmlParserOptions = {
  decodeEntities: true,
  recognizeSelfClosing: true,
  Tokenizer: ProgressiveHtmlTokenizer,
};
