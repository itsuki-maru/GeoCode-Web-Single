import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { convert } from "ast-v8-to-istanbul";
import libCoverage from "istanbul-lib-coverage";
import { parseAstAsync } from "vite";

// 同じJSを実行した各タブの結果を、配信時に生成したソースマップで元のTSへ戻す。
export function browserCoverage(modules) {
  const map = libCoverage.createCoverageMap({});
  return {
    async collect(page) {
      for (const entry of await page.coverage.stopJSCoverage()) {
        const module = modules.get(entry.url);
        if (!module) continue;
        assert.equal(entry.source, module.code, `配信ソースの不一致: ${entry.url}`);
        map.merge(await convert({
          ast: await parseAstAsync(module.code),
          code: module.code,
          sourceMap: module.sourceMap,
          wrapperLength: 0,
          coverage: { ...entry, url: module.source.href },
        }));
      }
    },
    async write() {
      const expected = [...modules.values()].map((module) => fileURLToPath(module.source)).sort();
      assert.deepEqual(map.files().sort(), expected);
      const directory = new URL("../../../../target/coverage/frontend-pr/browser/", import.meta.url);
      await mkdir(directory, { recursive: true });
      await writeFile(new URL("coverage-final.json", directory), JSON.stringify(map));
    },
  };
}
