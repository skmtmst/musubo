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
FRIENDS = "/api/friends?offset=0&limit="
FRIENDS_SUFFIX = "&lineAccountId=scale-account&includeChatStatus=true&sort=recent"
INBOX = "/api/chats?lineAccountId=scale-account&limit=200"

# 試験側で独立に期待値と上限を持つ（判定表の改変を必ず検知する）。
EXPECTED_SPEC = {
    "friends-page1": (FRIENDS + "20" + FRIENDS_SUFFIX, 1, 65_000, 10, 20, 50_000),
    "friends-tag": (FRIENDS + "20" + FRIENDS_SUFFIX + "&tagId=t001", 1, 85_000, 10, 20, ("range", 1, 49_999)),
    "friends-search": (FRIENDS + "100" + FRIENDS_SUFFIX + "&search=%E5%B1%B1%E7%94%B0", 1, 130_000, 10, 100, 1_000),
    "inbox-unread-first": (INBOX, 1, 700_000, 8, 200, None),
    "inbox-latest": (INBOX + "&beforeUnread=0&beforeAt=2099-01-01T00%3A00%3A00.000Z&beforeId=zzzz", 1, 700_000, 8, 200, None),
    "inbox-counts": ("/api/chats/quick-counts?lineAccountId=scale-account&channel=line", 300_000, 800_000, 5, None, 20_000),
    "tags": ("/api/tags?withCounts=1&lineAccountId=scale-account", 1, 650_000, 25, 200, None),
    "broadcasts": ("/api/broadcasts?lineAccountId=scale-account&limit=20", 1, 8_000, 15, 20, None),
    "dashboard": ("/api/dashboard/overview?period=last30&account_id=scale-account", 250_000, 800_000, 28, None, 50_000),
}
EXPECTED_COUNTS = {
    "friends": 50_000,
    "tags": 200,
    "friend_tags": 249_033,
    "messages_log": 100_000,
    "chats": 20_000,
    "broadcasts": 500,
}


def sample_metric(expected_metric):
    if isinstance(expected_metric, tuple) and expected_metric[0] == "range":
        return 3_500
    return expected_metric


def report_fixture(measured_at=None, commit_sha=FIXTURE_SHA, git_dirty=False):
    timestamp = measured_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return {
        "runtime": "local Miniflare D1 (not remote staging)",
        "commitSha": commit_sha,
        "gitDirty": git_dirty,
        "measuredAt": timestamp,
        "seed": 20261025,
        "runs": 5,
        "thresholdMs": 3000,
        "scale": 1,
        "slowControl": False,
        "counts": dict(EXPECTED_COUNTS),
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
                "checkMetric": sample_metric(expected_metric),
                "warmupCheckMetric": sample_metric(expected_metric),
                "runCheckMetrics": [sample_metric(expected_metric)] * 5,
                "profileCheckMetric": sample_metric(expected_metric),
                "filterValid": True,
                "responseOk": True,
                "queries": trips,
                "roundTrips": trips,
                "rowsRead": max_rows_read,
                "metricsComplete": True,
                "heaviest": [{"sql": "SELECT * FROM friends", "rowsRead": max_rows_read}],
            }
            for key, (path, _min_rows_read, max_rows_read, trips, expected_rows, expected_metric) in EXPECTED_SPEC.items()
        ],
    }


class ReleaseGateTest(unittest.TestCase):
    def cli(self, report, extra_args=None, with_default_freshness=True):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "report.json"
            if isinstance(report, str):
                path.write_text(report, encoding="utf-8")
            elif report is not None:
                path.write_text(json.dumps(report), encoding="utf-8")
            args = list(extra_args) if extra_args is not None else []
            if with_default_freshness and extra_args is None:
                args = ["--expected-sha", FIXTURE_SHA, "--max-age-minutes", "60"]
            cmd = [sys.executable, str(SCRIPT), str(path), *args]
            return subprocess.run(cmd, capture_output=True, text=True, check=False)

    def validate_fresh(self, report, now=None):
        return gate.validate(
            report,
            expected_sha=FIXTURE_SHA,
            max_age_minutes=60,
            now=now or datetime.now(timezone.utc),
        )

    def test_budgets_match_independent_expected_spec(self):
        self.assertEqual(gate.BUDGETS, EXPECTED_SPEC)
        self.assertEqual(gate.COUNTS, EXPECTED_COUNTS)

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

    def test_read_and_round_trip_limits_and_floors(self):
        for key, (_path, min_rows_read, max_rows_read, max_trips, _rows, _metric) in EXPECTED_SPEC.items():
            with self.subTest(key=key):
                report = report_fixture()
                item = next(result for result in report["results"] if result["key"] == key)
                item["rowsRead"] = max_rows_read + 1
                self.assertIn("読取", "\n".join(self.validate_fresh(report)))

                item["rowsRead"] = max_rows_read
                item["roundTrips"] = max_trips + 1
                item["queries"] = max_trips + 1
                self.assertIn("D1往復", "\n".join(self.validate_fresh(report)))

                if min_rows_read > 1:
                    item["roundTrips"] = max_trips
                    item["queries"] = max_trips
                    item["rowsRead"] = min_rows_read - 1
                    self.assertIn("下限", "\n".join(self.validate_fresh(report)))

        # roundTrips が上限内でも queries を上回るのは計測矛盾として不合格。
        report = report_fixture()
        first = report["results"][0]
        first["queries"] = 2
        first["roundTrips"] = 3
        self.assertIn("欠測", "\n".join(self.validate_fresh(report)))

    def test_returned_row_counts_and_metrics_for_all_nine_endpoints(self):
        # 一覧 7 口すべてで 0・欠損・不一致・型違いが不合格になることを確かめる。
        for key, (_path, _min_r, _max_r, _trips, expected_rows, _metric) in EXPECTED_SPEC.items():
            if expected_rows is None:
                continue
            for field, value in [
                ("rows", 0),
                ("rows", None),
                ("rows", expected_rows - 1),
                ("rows", True),
                ("rows", float(expected_rows)),
                ("runRows", [expected_rows, expected_rows, 0, expected_rows, expected_rows]),
                ("warmupRows", 0),
                ("profileRows", 0),
                ("responseOk", False),
            ]:
                with self.subTest(key=key, field=field, value=value):
                    report = report_fixture()
                    item = next(result for result in report["results"] if result["key"] == key)
                    item[field] = value
                    self.assertTrue(self.validate_fresh(report))

        # 非一覧 2 口（inbox-counts・dashboard）の中身・総数・読取下限を確かめる。
        for key in ("inbox-counts", "dashboard"):
            for field, value in [
                ("rows", 0),
                ("responseOk", False),
                ("checkMetric", None),
                ("checkMetric", 0),
                ("runCheckMetrics", [1, 1, 1, 1, 1]),
                ("rowsRead", 1),
            ]:
                with self.subTest(non_list=key, field=field, value=value):
                    report = report_fixture()
                    item = next(result for result in report["results"] if result["key"] == key)
                    item[field] = value
                    self.assertTrue(self.validate_fresh(report))

        # 絞り込み 2 口（friends-tag・friends-search）の絞り込み無効化を検知する。
        for key, bad_metric in [("friends-tag", 50_000), ("friends-search", 50_000)]:
            report = report_fixture()
            item = next(result for result in report["results"] if result["key"] == key)
            item["checkMetric"] = bad_metric
            item["runCheckMetrics"] = [bad_metric] * 5
            self.assertTrue(self.validate_fresh(report))

            report = report_fixture()
            item = next(result for result in report["results"] if result["key"] == key)
            item["filterValid"] = False
            self.assertTrue(self.validate_fresh(report))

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
            ("medianMs", None),
            ("medianMs", 10),
            ("timeStatus", None),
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
                self.assertTrue(self.validate_fresh(report))

    def test_cli_freshness_arguments_are_required_and_enforced(self):
        fresh_report = report_fixture()

        # 引数なし・片方欠け・0分指定はすべて不合格。
        for args in [
            [],
            ["--expected-sha", FIXTURE_SHA],
            ["--max-age-minutes", "60"],
            ["--expected-sha", FIXTURE_SHA, "--max-age-minutes", "0"],
            ["--expected-sha", FIXTURE_SHA, "--max-age-minutes", "-5"],
        ]:
            with self.subTest(args=args):
                res = self.cli(fresh_report, extra_args=args, with_default_freshness=False)
                self.assertEqual(res.returncode, 1)
                self.assertIn("**不合格**", res.stdout)

        # CLI 経由で SHA 不一致と古い日時（2020年）が確実に落ちる。
        wrong_sha = self.cli(fresh_report, extra_args=["--expected-sha", "b" * 40, "--max-age-minutes", "60"])
        self.assertEqual(wrong_sha.returncode, 1)
        self.assertIn("SHA が一致しません", wrong_sha.stdout)

        old_report = report_fixture(measured_at="2020-01-01T00:00:00Z")
        stale = self.cli(old_report, extra_args=["--expected-sha", FIXTURE_SHA, "--max-age-minutes", "60"])
        self.assertEqual(stale.returncode, 1)
        self.assertIn("古すぎます", stale.stdout)

        # --no-freshness-check なら読めるが、絶対に「**合格**」とは書かない。
        unchecked = self.cli(old_report, extra_args=["--no-freshness-check"], with_default_freshness=False)
        self.assertEqual(unchecked.returncode, 0)
        self.assertIn("**参考結果（未照合）**", unchecked.stdout)
        self.assertNotIn("**合格**", unchecked.stdout)

        # 欠損ファイル・破損 JSON も不合格。
        self.assertEqual(self.cli(None).returncode, 1)
        self.assertEqual(self.cli("{broken json").returncode, 1)

    def test_fixed_scale_types_dirty_tree_and_metadata(self):
        for field, value in [
            ("runtime", "staging"),
            ("seed", 12345),
            ("runs", 3),
            ("thresholdMs", 5000),
            ("scale", 0.1),
            ("scale", True),
            ("slowControl", True),
            ("slowControl", 0),
            ("gitDirty", True),
            ("gitDirty", None),
            ("gitDirty", 0),
            ("commitSha", None),
            ("commitSha", "short-sha"),
            ("measuredAt", None),
            ("measuredAt", "not-a-timestamp"),
        ]:
            with self.subTest(field=field, value=value):
                report = report_fixture()
                report[field] = value
                self.assertTrue(self.validate_fresh(report))

        for friends_count in (49_999, 50_000.0, True):
            report = report_fixture()
            report["counts"]["friends"] = friends_count
            self.assertTrue(self.validate_fresh(report))

        now = datetime(2026, 12, 23, 12, 0, 0, tzinfo=timezone.utc)
        fresh = report_fixture(measured_at=(now - timedelta(minutes=5)).isoformat().replace("+00:00", "Z"))
        self.assertEqual(self.validate_fresh(fresh, now=now), [])
        future = report_fixture(measured_at=(now + timedelta(minutes=10)).isoformat().replace("+00:00", "Z"))
        self.assertTrue(self.validate_fresh(future, now=now))

        report = report_fixture()
        report["results"][-1]["path"] = report["results"][-1]["path"].replace("last30", "30d")
        self.assertTrue(self.validate_fresh(report))
        report = report_fixture()
        report["results"][-1] = report["results"][0]
        self.assertTrue(self.validate_fresh(report))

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
        self.assertIn('--expected-sha "${GITHUB_SHA}"', check["run"])
        self.assertIn("--max-age-minutes 120", check["run"])
        self.assertNotIn("--no-freshness-check", check["run"])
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
