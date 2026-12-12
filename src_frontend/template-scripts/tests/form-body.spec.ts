import { describe, expect, it } from "vitest";
import { mergeFreeText, type FormBody } from "../src/marker-form/form-body";

const firstAnswer = {
  type: "answer",
  id: "first",
  markdown: "## 登録1\r\n\r\n- 一行目  \r\n",
} as const;
const secondAnswer = { type: "answer", id: "second", markdown: "## 登録2\n\n二行目\n" } as const;
const document: FormBody = {
  body: firstAnswer.markdown + "途中\n" + secondAnswer.markdown + "末尾\n",
  free_text: "途中\n末尾\n",
  body_token: "token",
  sync_required: false,
  managed_markdown: firstAnswer.markdown + secondAnswer.markdown,
  parts: [
    firstAnswer,
    { type: "text", text: "途中\n" },
    secondAnswer,
    { type: "text", text: "末尾\n" },
  ],
};

describe("編集本文の結合", () => {
  it("自由記述が同じときは、登録の間や後ろにある記述も元の位置に残す", () => {
    expect(mergeFreeText(document, document.free_text)).toBe(document.body);
  });

  it("最初の自由記述の位置に編集内容を一度だけ入れ、各登録の改行と順序を保つ", () => {
    const edited = "\n書き換え\n\n末尾も改行\n";
    expect(mergeFreeText(document, edited)).toBe(
      firstAnswer.markdown + edited + secondAnswer.markdown,
    );
  });

  it("自由記述を空にすると各登録のMarkdownだけが残る", () => {
    expect(mergeFreeText(document, "")).toBe(firstAnswer.markdown + secondAnswer.markdown);
  });

  it("本文に登録部分しかないときは、追加した自由記述を先頭に入れる", () => {
    const answersOnly: FormBody = {
      ...document,
      body: document.managed_markdown,
      free_text: "",
      parts: [firstAnswer, secondAnswer],
    };
    expect(mergeFreeText(answersOnly, "追加\n")).toBe(
      "追加\n" + firstAnswer.markdown + secondAnswer.markdown,
    );
  });
});
