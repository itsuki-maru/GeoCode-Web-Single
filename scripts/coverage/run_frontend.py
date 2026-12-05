"""SQLite版の4構成をVitestで計測し、共有TSの到達行も保存する。"""

import os
from pathlib import Path
import shutil
import subprocess


ROOT = Path(__file__).resolve().parents[2]
DIRECTORY = ROOT / "target" / "coverage" / "frontend-pr"
PACKAGES = ("frontend", "frontend-mobile", "frontend-admin", "template-scripts")


def frontend_pr() -> int:
    """各スイートを一度だけ実行し、所有パッケージと外部の共有TSを同じレポートに記録する。"""
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if not npm:
        raise RuntimeError("npm is required")
    # 中断したローカル再計測でも、前回のブラウザや後続スイートの結果を混ぜない。
    for producer in (*PACKAGES, "browser"):
        (DIRECTORY / producer / "coverage-final.json").unlink(missing_ok=True)
    for filename in ("summary.md", "summary.json"):
        (DIRECTORY / filename).unlink(missing_ok=True)
    for package in PACKAGES:
        directory = ROOT / "src_frontend" / package
        args = [npm, "run", "test:coverage", "--", "--coverage.reporter=json",
                "--coverage.reportOnFailure=false", f"--coverage.reportsDirectory={DIRECTORY / package}"]
        if package in ("frontend", "frontend-mobile"):
            args.extend(["--coverage.allowExternal",
                         f"--coverage.include={directory.as_posix()}/src/**/*.{{ts,vue}}",
                         "--coverage.include=**/template-scripts/src/**/*.ts"])
        result = subprocess.run(args, cwd=directory)
        if result.returncode:
            return result.returncode
    return 0


if __name__ == "__main__":
    raise SystemExit(frontend_pr())
