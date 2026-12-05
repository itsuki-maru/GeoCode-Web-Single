from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import frontend_report
from frontend_report import (Coverage, PACKAGES, changed_lines, collect, markdown, metric,
                             regression_warnings, source_coverage)


def span(line, column=0):
    return {"start": {"line": line, "column": column}, "end": {"line": line, "column": column + 1}}


def raw(path, hits, branches=(1, 0), key="0", column=0):
    return {"path": str(path), "s": {str(i): hit for i, (_, hit) in enumerate(hits)},
            "statementMap": {str(i): span(line) for i, (line, _) in enumerate(hits)},
            "b": {key: list(branches)}, "branchMap": {key: {"type": "if", "loc": span(1, column),
            "locations": [span(1, column), span(2)]}}}


class FrontendReportTests(unittest.TestCase):
    def test_shared_lines_and_branches_use_the_owner_denominator(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            directory = root / "reports"
            shared = root / "src_frontend/template-scripts/src/map.ts"
            for producer in (*PACKAGES, "browser"):
                folder = directory / producer
                folder.mkdir(parents=True)
                own = root / "src_frontend" / producer / "src/map.ts"
                records = {} if producer == "browser" else {str(own): raw(own, [(1, 1), (2, 0)])}
                if producer == "template-scripts":
                    records[str(shared)] = raw(shared, [(1, 0), (1, 0), (2, 0), (3, 0)])
                if producer in ("frontend", "frontend-mobile", "browser"):
                    line = {"frontend": 1, "frontend-mobile": 2, "browser": 3}[producer]
                    records[str(shared)] = raw(shared, [(line, 2), (99, 1)], (0, 1), "7")
                (folder / "coverage-final.json").write_text(json.dumps(records), encoding="utf-8")
            files, standard = collect(directory, root)
            name = shared.relative_to(root).as_posix()
            self.assertEqual(len(files), 4)
            self.assertEqual(standard[name], {"lines": metric(0, 3), "branches": metric(1, 2)})
            self.assertEqual(files[name].metrics(), {"lines": metric(3, 3), "branches": metric(2, 2)})
            self.assertEqual(files["src_frontend/frontend/src/map.ts"].metrics()["lines"], metric(1, 2))
            (directory / "browser/coverage-final.json").unlink()
            with self.assertRaises(FileNotFoundError):
                collect(directory, root)

    def test_different_or_ambiguous_branch_locations_are_not_matched(self):
        owner_raw = raw("file", [], (0, 0))
        owner = source_coverage(owner_raw, "owner")
        owner.include_hits(source_coverage(raw("file", [], (1, 1), column=4), "external"))
        self.assertEqual(owner.metrics()["branches"], metric(0, 2))
        owner_raw["branchMap"]["1"] = owner_raw["branchMap"]["0"]
        owner_raw["b"]["1"] = [1, 0]
        owner = source_coverage(owner_raw, "owner")
        owner.include_hits(source_coverage(raw("file", [], (1, 1)), "external"))
        self.assertEqual(owner.metrics()["branches"], metric(1, 4))

    def test_branch_arms_match_across_source_maps_with_different_end_columns(self):
        owner = source_coverage(raw("file", [], (0, 0)), "owner")
        browser = raw("file", [], (1, 1), key="9")
        branch = browser["branchMap"]["9"]
        branch["loc"]["end"]["column"] = None
        branch["locations"][0]["end"]["column"] = 80
        branch["locations"][1]["start"]["column"] = 12
        owner.include_hits(source_coverage(browser, "browser"))
        self.assertEqual(owner.metrics()["branches"], metric(1, 2))

    def test_changes_follow_renames_and_only_count_executable_postimage_lines(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)

            def git(*args):
                return subprocess.check_output(["git", "-c", "user.name=Test", "-c",
                    "user.email=test@example.invalid", "-c", "commit.gpgsign=false", *args], cwd=root)

            git("init", "-q")
            folder = root / "src_frontend/frontend/src"
            folder.mkdir(parents=True)
            old = folder / "旧 名.ts"
            text = "".join(f"let variable{n} = {n};\n" for n in range(10))
            old.write_text(text, encoding="utf-8")
            (folder / "deleted.ts").write_text("gone", encoding="utf-8")
            only_rename = folder / "before.ts"
            only_rename.write_text("unchanged();\n", encoding="utf-8")
            git("add", ".")
            git("commit", "-qm", "base")
            base = git("rev-parse", "HEAD").decode().strip()
            new = old.rename(folder / "新 名.ts")
            moved = only_rename.rename(folder / "after.ts")
            new.write_text(text.replace("= 4;", "= 40;") + "// comment\n", encoding="utf-8")
            (folder / "deleted.ts").unlink()
            added = folder / "added.ts"
            added.write_text("// comment\nrun();\n", encoding="utf-8")
            git("add", "-A")
            git("commit", "-qm", "change")
            renamed, created = [p.relative_to(root).as_posix() for p in (new, added)]
            files = {renamed: Coverage(dict.fromkeys(range(1, 11), False), {}),
                     created: Coverage({2: True}, {}),
                     moved.relative_to(root).as_posix(): Coverage({1: False}, {})}
            self.assertEqual(changed_lines(root, base, files),
                             {renamed: {**metric(0, 1), "missed": [5]},
                              created: {**metric(1, 1), "missed": []}})
            self.assertEqual(changed_lines(root, "HEAD", files), {})

    def test_warning_only_for_a_real_decline_and_empty_pr_is_not_full_coverage(self):
        prev = {"lines": metric(100000, 100000), "branches": metric(1, 2)}
        now = {"lines": metric(99999, 100000), "branches": metric(2, 2)}
        warnings = regression_warnings(now, prev)
        self.assertEqual(len(warnings), 1)
        self.assertIn("0.01 ポイント未満", warnings[0])
        data = {"commit": "abc", "base": "123", "combined": now, "standard": prev,
                "changed_total": metric(0, 0), "changed": {}, "warnings": warnings}
        self.assertIn("対象行なし", markdown(data, {"commit": "123", "combined": prev}))
        self.assertEqual(regression_warnings(prev, prev), [])

    def test_pr_uses_base_baseline_and_finishes_with_a_warning(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            baseline = root / "baseline.json"
            summary = root / "step.md"
            item = Coverage({1: False}, {})
            files = {"src_frontend/frontend/src/file.ts": item}
            standard = {name: file.metrics() for name, file in files.items()}
            recorded = {"commit": "123", "combined": {**item.metrics(), "lines": metric(1, 1)}}
            baseline.write_text(json.dumps(recorded), encoding="utf-8")
            subprocess.run(["git", "init", "-q"], cwd=root, check=True)
            subprocess.run(["git", "add", "baseline.json"], cwd=root, check=True)
            subprocess.run(["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                            "-c", "commit.gpgsign=false", "commit", "-qm", "base"], cwd=root, check=True)
            baseline.write_text(json.dumps({"commit": "new", "combined": item.metrics()}), encoding="utf-8")
            output = io.StringIO()
            with patch.multiple(frontend_report, ROOT=root, DIRECTORY=root, BASELINE=baseline), \
                 patch.object(frontend_report, "collect", return_value=(files, standard)), redirect_stdout(output):
                frontend_report.main(["--base", "HEAD", "--step-summary", str(summary)])
            self.assertIn("::warning::行カバレッジ", output.getvalue())
            self.assertIn("100.00 ポイント", summary.read_text(encoding="utf-8"))
            self.assertEqual(summary.read_bytes(), (root / "summary.md").read_bytes())
            self.assertEqual(len(json.loads((root / "summary.json").read_text(encoding="utf-8"))["warnings"]), 1)


if __name__ == "__main__":
    unittest.main()
