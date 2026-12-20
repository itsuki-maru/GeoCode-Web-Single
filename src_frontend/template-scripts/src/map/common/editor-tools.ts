import spzIcon from "./spz-icon.svg";

export type EditorTool = {
  label: string;
  title: string;
  icon: string;
} & ({ action: "upload" | "model" | "files" } | { markdown: string });

/** PC とモバイルの本文・メモで共通の書式とファイル操作。 */
export function createEditorTools(assetsUrl: string, editable: boolean): EditorTool[] {
  const tools: EditorTool[] = [
    {
      label: "ファイル追加",
      title: "ファイルの追加",
      icon: `${assetsUrl}smartphone_line24.png`,
      action: "upload",
    },
    { label: "3D空間", title: "3D空間を追加", icon: spzIcon, action: "model" },
    {
      label: "ファイル一覧",
      title: "ファイル一覧",
      icon: `${assetsUrl}documents_line24.png`,
      action: "files",
    },
    { label: "見出し", title: "## を挿入", icon: `${assetsUrl}format_h2_24.png`, markdown: "## " },
    {
      label: "小見出し",
      title: "### を挿入",
      icon: `${assetsUrl}format_h3_24.png`,
      markdown: "### ",
    },
    {
      label: "箇条書き",
      title: "- を挿入",
      icon: `${assetsUrl}format_list_bulleted_24.png`,
      markdown: "- ",
    },
    {
      label: "番号付き",
      title: "1. を挿入",
      icon: `${assetsUrl}format_list_numbered_24.png`,
      markdown: "1. ",
    },
    { label: "太字", title: "** を挿入", icon: `${assetsUrl}format_bold_24.png`, markdown: "**" },
    {
      label: "リンク",
      title: "[ Title ]( URL )を挿入",
      icon: `${assetsUrl}link_24.png`,
      markdown: "[ Title ]( URL )",
    },
    {
      label: "折りたたみ",
      title: ":::details を挿入",
      icon: `${assetsUrl}more_24.png`,
      markdown: ":::details タイトル\n非表示にする内容\n:::",
    },
    {
      label: "補足",
      title: ":::note を挿入",
      icon: `${assetsUrl}info_24.png`,
      markdown: ":::note タイトル\n内容\n:::",
    },
    {
      label: "注意",
      title: ":::warning を挿入",
      icon: `${assetsUrl}warning_24.png`,
      markdown: ":::warning タイトル\n内容\n:::",
    },
  ];
  return editable ? tools : tools.filter((tool) => !("action" in tool && tool.action === "model"));
}
