"""VitestとChromiumの元ソース到達率を集計し、PRで変更した実行可能行を表示する。"""

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
from html import escape
import json
from pathlib import Path
import re
import subprocess

from run_frontend import DIRECTORY, PACKAGES, ROOT
from summarize_backend import load, ranges


BASELINE = Path(__file__).with_name("frontend-baseline.json")
SHARED = "template-scripts"


def metric(covered: int, total: int) -> dict:
    return {"covered": covered, "total": total, "pct": round(100 * covered / total, 2) if total else None}


def add_metrics(items: list[dict]) -> dict:
    names = set().union(*(item.keys() for item in items))
    return {name: metric(sum(item.get(name, {}).get("covered", 0) for item in items),
                         sum(item.get(name, {}).get("total", 0) for item in items)) for name in sorted(names)}


@dataclass
class Coverage:
    lines: dict
    branches: dict

    def metrics(self):
        return {name: metric(sum(values.values()), len(values))
                for name, values in (("lines", self.lines), ("branches", self.branches))}

    def include_hits(self, other):
        # 分母は所有パッケージの標準レポート。変換器だけが生成した行・分岐は加算しない。
        for own, extra in ((self.lines, other.lines), (self.branches, other.branches)):
            for key in own.keys() & extra.keys():
                own[key] |= extra[key]


def source_coverage(raw, producer):
    lines = {}
    for key, count in raw["s"].items():
        line = raw["statementMap"][key]["start"]["line"]
        lines[line] = lines.get(line, False) or count > 0

    def start(location):
        return location["start"].get("line"), location["start"].get("column")

    # VitestとChromiumではソースマップの終端列が異なる。元TSの開始位置で分岐を識別する。
    shapes = {key: (b["type"], start(b["loc"]), b["loc"]["end"].get("line"), len(b["locations"]))
              for key, b in raw["branchMap"].items()}
    occurrences = Counter(shapes.values())
    branches = {}
    for key, counts in raw["b"].items():
        shape = shapes[key]
        # 位置だけで区別できない場合も標準の分母は維持し、別のスイートからは補完しない。
        duplicate = (producer, key) if occurrences[shape] > 1 else None
        locations = raw["branchMap"][key]["locations"]
        for arm, count in enumerate(counts):
            branches[shape, duplicate, arm, start(locations[arm])] = count > 0
    return Coverage(lines, branches)


def collect(directory=DIRECTORY, root=ROOT):
    owners = {}
    supplements = defaultdict(list)
    for producer in (*PACKAGES, "browser"):
        raw = load(directory / producer / "coverage-final.json")
        if not raw:
            raise ValueError(f"{producer}: カバレッジが空です")
        owner_count = 0
        for entry in raw.values():
            path = Path(entry["path"]).resolve().relative_to(root)
            prefix, owner, src = path.parts[:3]
            if (prefix != "src_frontend" or owner not in PACKAGES or src != "src"
                    or (producer != owner and owner != SHARED)):
                raise ValueError(f"{producer}: 計測対象外のパス {path}")
            name = path.as_posix()
            coverage = source_coverage(entry, producer)
            if producer == owner:
                owners[name] = coverage
                owner_count += 1
            else:
                supplements[name].append(coverage)
        if producer in PACKAGES and not owner_count:
            raise ValueError(f"{producer}: 所有ソースの計測結果がありません")
    standard = {name: item.metrics() for name, item in owners.items()}
    for name, extra in supplements.items():
        for item in extra:
            owners[name].include_hits(item)
    return owners, standard


def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root).decode("utf-8")


def changed_lines(root, base, files):
    # 名前はNUL区切りで扱い、リネームでは旧blobと新blobの内容を比較する。
    entries = iter(git(root, "diff", "--raw", "--no-abbrev", "-z", "--find-renames",
                       "--diff-filter=AMRT", base, "HEAD", "--", "src_frontend").split("\0")[:-1])
    result = {}
    for metadata in entries:
        _, _, before, after, status = metadata.split()
        name = next(entries)
        if status.startswith("R"):
            name = next(entries)
        if name not in files or before == after:
            continue
        executable = files[name].lines
        if status in ("A", "T"):
            changed = set(executable)
        else:
            diff = git(root, "diff", "--no-ext-diff", "--no-textconv", "--unified=0", before, after)
            changed = set()
            for first, length in re.findall(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@", diff, re.M):
                start = int(first)
                changed.update(executable.keys() & range(start, start + int(length or 1)))
        if changed:
            missed = sorted(line for line in changed if not executable[line])
            result[name] = {**metric(len(changed) - len(missed), len(changed)), "missed": missed}
    return result


def display(value):
    if not value["total"]:
        return "対象なし"
    return f'{value["pct"]:.2f}% ({value["covered"]}/{value["total"]})'


def regression_warnings(combined, baseline):
    warnings = []
    for key, label in (("lines", "行"), ("branches", "分岐")):
        now, old = combined[key], baseline[key]
        if not now["total"] or not old["total"]:
            continue
        loss = old["covered"] * now["total"] - now["covered"] * old["total"]
        if loss > 0:
            points = 100 * loss / (old["total"] * now["total"])
            amount = f"{points:.2f} ポイント" if points >= 0.01 else "0.01 ポイント未満"
            warnings.append(f"{label}カバレッジが記録基準から {amount} 低下しました。")
    return warnings


def markdown(data, baseline, *, limit=None):
    lines = ["## フロントエンドのカバレッジ", "",
             "| 集計 | 行 | 分岐 |", "|---|---:|---:|"]
    for label, totals in [("標準（4構成）", data["standard"]), ("共有・ブラウザを含む", data["combined"]),
                          (f'記録基準（統合・`{baseline["commit"][:12]}`）', baseline["combined"])]:
        lines.append(f'| {label} | {display(totals["lines"])} | {display(totals["branches"])} |')
    lines.append("")
    if data["warnings"]:
        lines.extend(f"⚠️ {message}" for message in data["warnings"])
        lines.append("")
    if not data["base"]:
        lines.append("PR比較元の指定がないため、変更行は集計対象外です。")
        return "\n".join(lines) + "\n"
    lines.extend([f'### 変更行（`{data["base"][:12]}` → `{data["commit"][:12]}`）', ""])
    if data["changed"]:
        lines.extend([f'変更された実行可能行の到達率は **{display(data["changed_total"])}** です。', "",
                      "| ファイル | 変更行の到達率 | 未到達の行番号 |", "|---|---:|---|"])
        size = sum(len(line.encode()) + 1 for line in lines)
        for name, item in sorted(data["changed"].items()):
            safe = escape(name).replace("|", "&#124;").replace("\n", "&#10;").replace("\r", "&#13;")
            row = f'| <code>{safe}</code> | {display(item)} | {ranges(item["missed"])} |'
            size += len(row.encode()) + 1
            if limit and size > limit:
                lines.append("\n全件は frontend-coverage artifact の summary.md に記録しました。")
                break
            lines.append(row)
    else:
        lines.append("対象行なし。計測対象の実行可能行に追加・修正はありません。")
    return "\n".join(lines) + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", help="テスト対象HEADと比較するPRのbase SHA")
    parser.add_argument("--step-summary", type=Path)
    parser.add_argument("--record-baseline", type=Path, help="成功した一式の計測値を基準JSONに保存")
    args = parser.parse_args(argv)
    files, standard = collect(DIRECTORY, ROOT)
    commit = git(ROOT, "rev-parse", "HEAD").strip()
    base = git(ROOT, "rev-parse", "--verify", "--end-of-options", f"{args.base}^{{commit}}").strip() if args.base else None
    combined = {name: item.metrics() for name, item in files.items()}
    data = {"commit": commit, "base": base, "standard": add_metrics(list(standard.values())),
            "combined": add_metrics(list(combined.values()))}
    if args.record_baseline:
        args.record_baseline.write_text(json.dumps({k: data[k] for k in ("commit", "standard", "combined")},
                                                  indent=2) + "\n", encoding="utf-8")
        baseline = data
    else:
        path = BASELINE.relative_to(ROOT).as_posix()
        baseline = (json.loads(git(ROOT, "show", f"{base}:{path}"))
                    if base and git(ROOT, "ls-tree", base, "--", path) else load(BASELINE))
    data["baseline"] = {"commit": baseline["commit"], "combined": baseline["combined"]}
    data["warnings"] = regression_warnings(data["combined"], baseline["combined"])
    data["changed"] = changed_lines(ROOT, base, files) if base else {}
    data["changed_total"] = metric(sum(i["covered"] for i in data["changed"].values()),
                                   sum(i["total"] for i in data["changed"].values()))
    data["files"] = {name: {"standard": standard[name], "combined": combined[name]} for name in sorted(files)}
    (DIRECTORY / "summary.json").write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (DIRECTORY / "summary.md").write_text(markdown(data, baseline), encoding="utf-8")
    if args.step_summary:
        with args.step_summary.open("a", encoding="utf-8") as stream:
            stream.write(markdown(data, baseline, limit=900_000))
        for message in data["warnings"]:
            print(f"::warning::{message}")


if __name__ == "__main__":
    main()
