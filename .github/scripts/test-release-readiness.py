#!/usr/bin/env python3
"""Exercise the manual release gate without seeding the large database."""

from datetime import datetime, timedelta, timezone
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github/scripts/check-scale-release-readiness.py"
spec = importlib.util.spec_from_file_location("scale_gate", SCRIPT)
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

FIXTURE_SHA = "a" * 40


def report_fixture(measured_at=None, commit_sha=FIXTURE_SHA):
    timestamp = measured_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return {
        "runtime": "local Miniflare D1 (not remote staging)",
        "commitSha": commit_sha,
        "measuredAt": timestamp,
        "seed": 20261025,
        "runs": 5,
        "thresholdMs": 3000,
        "scale": 1,
        "slowControl": False,
        "counts": dict(gate.COUNTS),
        "results": [
            {
                "key": key,
                "label": key,
                "path": path,
                "status": 200,
                "warmupStatus": 200,
                "profileStatus": 200,
                "runStatuses": [200] * 5,
                "runsMs": [40, 50, 60, 70, 80],
                "medianMs": 60,
                "timeStatus": "ok",
                "rows": expected_rows,
                "warmupRows": expected_rows,
                "runRows": [expected_rows] * 5,
                "profileRows": expected_rows,
                "responseOk": True,
                "queries": trips,
                "roundTrips": trips,
                "rowsRead": rows,
                "metricsComplete": True,
                "heaviest": [{"sql": "SELECT * FROM friends", "rowsRead": rows}],
            }
            for key, (path, rows, trips, expected_rows) in gate.BUDGETS.items()
        ],
    }


class ReleaseGateTest(unittest.TestCase):
    def cli(self, report, extra_args=None):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "report.json"
            if isinstance(report, str):
                path.write_text(report, encoding="utf-8")
            elif report is not None:
                path.write_text(json.dumps(report), encoding="utf-8")
            cmd = [sys.executable, str(SCRIPT), str(path), *(extra_args or [])]
            return subprocess.run(cmd, capture_output=True, text=True, check=False)

    def test_timing_rule_warns_on_one_spike_and_fails_on_two_or_median(self):
        # 1 回だけの 3 秒超えは合格だが「注意」と値を必ず出力する。
        report = report_fixture()
        tags = next(result for result in report["results"] if result["key"] == "tags")
        tags["runsMs"] = [40, 50, 60, 70, 3000.1]
        tags["medianMs"] = 60
        tags["timeStatus"] = "warn"
        warned = self.cli(report)
        self.assertEqual(warned.returncode, 0)
        self.assertIn("**合格**", warned.stdout)
        self.assertIn("注意", warned.stdout)
        self.assertIn("tags", warned.stdout)
        self.assertIn("3,000.1ms", warned.stdout)

        # 中央値が 3 秒以下でも、3 秒超えが 2 回以上なら不合格。
        tags["runsMs"] = [40, 50, 60, 3000.1, 3000.2]
        tags["medianMs"] = 60
        tags["timeStatus"] = "fail"
        two_spikes = self.cli(report)
        self.assertEqual(two_spikes.returncode, 1)
        self.assertIn("**不合格**", two_spikes.stdout)
        self.assertIn("3秒超 2回", two_spikes.stdout)
        self.assertIn("3,000.1ms", two_spikes.stdout)
        self.assertIn("3,000.2ms", two_spikes.stdout)
        self.assertIn("\n  - SQL: ", two_spikes.stdout)
        self.assertNotIn("\n-   SQL: ", two_spikes.stdout)

        # 中央値が 3 秒を超えたら不合格。
        tags["runsMs"] = [40, 50, 3000.1, 3000.2, 3000.3]
        tags["medianMs"] = 3000.1
        tags["timeStatus"] = "fail"
        slow_median = self.cli(report)
        self.assertEqual(slow_median.returncode, 1)
        self.assertIn("中央値 3,000.1ms", slow_median.stdout)

        # すべて 3,000ms 以下に戻れば注意なしの合格。
        tags["runsMs"] = [40, 50, 60, 70, 3000]
        tags["medianMs"] = 60
        tags["timeStatus"] = "ok"
        passed = self.cli(report)
        self.assertEqual(passed.returncode, 0)
        self.assertIn("**合格**", passed.stdout)
        self.assertNotIn("注意", passed.stdout)

    def test_read_and_round_trip_limits_and_query_consistency(self):
        report = report_fixture()
        first = report["results"][0]
        first["rowsRead"] += 1
        self.assertIn("読取", "\n".join(gate.validate(report)))
        first["rowsRead"] -= 1
        first["roundTrips"] += 1
        first["queries"] += 1
        self.assertIn("D1往復", "\n".join(gate.validate(report)))

        # roundTrips が上限内でも queries を上回るのは計測矛盾として不合格。
        report = report_fixture()
        first = report["results"][0]
        first["queries"] = 2
        first["roundTrips"] = 3
        self.assertIn("欠測", "\n".join(gate.validate(report)))

    def test_returned_row_counts_are_enforced_strictly(self):
        # 一覧 7 口の返却件数が 0・欠損・不一致・型違いならすべて不合格。
        list_index = 0
        for field, value in [
            ("rows", 0),
            ("rows", None),
            ("rows", 19),
            ("rows", True),
            ("rows", 20.0),
            ("runRows", [20, 20, 0, 20, 20]),
            ("runRows", None),
            ("warmupRows", 0),
            ("profileRows", 0),
            ("responseOk", False),
            ("responseOk", 1),
        ]:
            with self.subTest(field=field, value=value):
                report = report_fixture()
                report["results"][list_index][field] = value
                self.assertTrue(gate.validate(report))

        # 非一覧口に件数が入っていたら異常として不合格。
        report = report_fixture()
        dashboard = next(result for result in report["results"] if result["key"] == "dashboard")
        dashboard["rows"] = 0
        self.assertTrue(gate.validate(report))

    def test_missing_or_failed_measurement_cannot_pass(self):
        for field, value in [
            ("status", 500),
            ("status", 401),
            ("status", True),
            ("runStatuses", [200, 503, 200, 200, 200]),
            ("warmupStatus", 401),
            ("profileStatus", 400),
            ("runsMs", [1] * 4),
            ("runsMs", [1, 2, 3, 4, float("nan")]),
            ("medianMs", 10),
            ("timeStatus", "warn"),
            ("metricsComplete", False),
            ("metricsComplete", 1),
            ("roundTrips", None),
            ("rowsRead", 0),
            ("path", "/api/friends"),
        ]:
            with self.subTest(field=field, value=value):
                report = report_fixture()
                report["results"][0][field] = value
                self.assertTrue(gate.validate(report))

    def test_missing_or_corrupt_report_file_fails_cli(self):
        missing = self.cli(None)
        self.assertEqual(missing.returncode, 1)
        self.assertIn("**不合格**", missing.stdout)

        corrupt = self.cli("{broken json")
        self.assertEqual(corrupt.returncode, 1)
        self.assertIn("**不合格**", corrupt.stdout)

    def test_fixed_scale_types_and_metadata_freshness(self):
        # 条件の不一致だけでなく bool/int/float の型違いも必ず不合格。
        for field, value in [
            ("runtime", "staging"),
            ("seed", 12345),
            ("runs", 3),
            ("thresholdMs", 5000),
            ("scale", 0.1),
            ("scale", True),
            ("slowControl", True),
            ("slowControl", 0),
            ("commitSha", None),
            ("commitSha", "short-sha"),
            ("measuredAt", None),
            ("measuredAt", "not-a-timestamp"),
        ]:
            with self.subTest(field=field, value=value):
                report = report_fixture()
                report[field] = value
                self.assertTrue(gate.validate(report))

        # counts の数値違い・float 化も不合格。
        for friends_count in (49_999, 50_000.0, True):
            report = report_fixture()
            report["counts"]["friends"] = friends_count
            self.assertTrue(gate.validate(report))

        # SHA 不一致と古い計測日時を弾く。
        now = datetime(2026, 12, 23, 12, 0, 0, tzinfo=timezone.utc)
        fresh = report_fixture(measured_at=(now - timedelta(minutes=5)).isoformat().replace("+00:00", "Z"))
        self.assertEqual(gate.validate(fresh, expected_sha=FIXTURE_SHA, max_age_minutes=60, now=now), [])
        self.assertTrue(gate.validate(fresh, expected_sha="b" * 40, max_age_minutes=60, now=now))
        stale = report_fixture(measured_at=(now - timedelta(minutes=61)).isoformat().replace("+00:00", "Z"))
        self.assertTrue(gate.validate(stale, expected_sha=FIXTURE_SHA, max_age_minutes=60, now=now))
        future = report_fixture(measured_at=(now + timedelta(minutes=10)).isoformat().replace("+00:00", "Z"))
        self.assertTrue(gate.validate(future, expected_sha=FIXTURE_SHA, max_age_minutes=60, now=now))

        # 9口の URL 不一致・重複も不合格。
        report = report_fixture()
        report["results"][-1]["path"] = report["results"][-1]["path"].replace("last30", "30d")
        self.assertTrue(gate.validate(report))
        report = report_fixture()
        report["results"][-1] = report["results"][0]
        self.assertTrue(gate.validate(report))

    def test_manual_workflow_and_pr_gate_boundaries(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/release-readiness.yml").read_text())
        # PyYAML treats the YAML 1.1 key "on" as True.
        self.assertEqual(set((workflow.get("on") or workflow[True]).keys()), {"workflow_dispatch"})
        self.assertEqual(workflow["permissions"], {"contents": "read"})
        self.assertEqual(len(workflow["jobs"]), 1)
        steps = workflow["jobs"]["scale-readiness"]["steps"]
        self.assertEqual(steps[0]["with"], {"ref": "${{ github.sha }}", "persist-credentials": False})
        measurement = next(step for step in steps if step.get("name") == "Measure fixed large data")
        self.assertEqual(measurement["run"], "pnpm --filter worker scale:benchmark")
        for name, value in {
            "SCALE_FACTOR": "1",
            "SCALE_RUNS": "5",
            "SCALE_SEED": "20261025",
            "SCALE_THRESHOLD_MS": "3000",
            "SCALE_SLOW_CONTROL": "0",
            "SCALE_COMMIT_SHA": "${{ github.sha }}",
        }.items():
            self.assertEqual(measurement["env"][name], value)
        check = next(step for step in steps if step.get("name") == "Check release limits")
        self.assertIn(SCRIPT.name, check["run"])
        self.assertIn("--expected-sha", check["run"])
        self.assertIn("--max-age-minutes", check["run"])
        self.assertEqual(check["if"], "always()")
        self.assertNotIn("continue-on-error", check)
        upload = steps[-1]
        self.assertEqual(upload["if"], "always()")
        self.assertIn("${{ github.run_attempt }}", upload["with"]["name"])

        # required-pr-gate には軽量な単体試験だけを入れ、重い計測本体は絶対に入れない。
        required_text = (ROOT / ".github/workflows/required-pr-gate.yml").read_text()
        required = yaml.safe_load(required_text)
        for forbidden in (
            "release-readiness.yml",
            "scale:benchmark",
            "vitest.scale.config",
            "check-scale-release-readiness.py",
        ):
            self.assertNotIn(forbidden, required_text)
        policy_step = next(
            step for step in required["jobs"]["changes"]["steps"]
            if step.get("name") == "Verify V8 guard policy for every PR"
        )
        self.assertIn("test-release-readiness.py", policy_step["run"])


if __name__ == "__main__":
    unittest.main()
