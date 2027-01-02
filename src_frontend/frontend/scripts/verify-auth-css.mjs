// 生成済みの認証画面用 CSS を配布前に検査する。管理画面は別のエントリー。
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const views = ["LoginView", "SignupView", "LoginViewMobile", "SignupViewMobile"];
const external = /(?:@import\s*|url\s*\(\s*)["']?\s*(?:https?:)?\/\//i;

function verify(root) {
  const assets = join(root, "assets");
  const entries = readdirSync(assets, { withFileTypes: true });
  const errors = [];
  for (const view of views) {
    const files = entries.filter(({ name }) => name.startsWith(view + "-") && name.endsWith(".css"));
    if (files.length !== 1) {
      errors.push(`${view}-*.css: ${files.length} 件（1 件必要） ${files.map(f => f.name).join(", ")}`);
      continue;
    }
    const file = files[0];
    if (!file.isFile()) {
      errors.push(file.name + ": 通常ファイルではありません");
      continue;
    }
    const css = readFileSync(join(assets, file.name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    if (!css.trim()) errors.push(file.name + ": CSS が空です");
    if (external.test(css)) errors.push(file.name + ": 外部の @import または url() があります");
  }
  if (errors.length) throw new Error(errors.join("\n"));
}

try {
  if (process.argv.length !== 3) throw new Error("Usage: node verify-auth-css.mjs <dist>");
  verify(process.argv[2]);
  console.log("認証画面の CSS 4件を確認しました。");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
