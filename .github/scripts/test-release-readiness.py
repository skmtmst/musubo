#!/usr/bin/env python3
"""Exercise the manual release gate without seeding the large database."""

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github/scripts/check-scale-release-readiness.py"
spec = importlib.util.spec_from_file_location("scale_gate", SCRIPT)
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


def report_fixture():
    return {
        "runtime": "local Miniflare D1 (not remote staging)",
        "seed": 20261025, "runs": 5, "thresholdMs": 3000, "scale": 1,
        "slowControl": False, "counts": dict(gate.COUNTS),
        "results": [
            {
                "key": key, "label": key, "path": path, "status": 200,
                "warmupStatus": 200, "profileStatus": 200,
                "runStatuses": [200] * 5, "runsMs": [40, 50, 60, 70, 80],
                "queries": trips, "roundTrips": trips, "rowsRead": rows,
                "metricsComplete": True,
                "heaviest": [{"sql": "SELECT * FROM friends", "rowsRead": rows}],
            }
            for key, (path, rows, trips) in gate.BUDGETS.items()
        ],
    }


class ReleaseGateTest(unittest.TestCase):
    def cli(self, report):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "report.json"
            path.write_text(json.dumps(report), encoding="utf-8")
            return subprocess.run([sys.executable, str(SCRIPT), str(path)],
                                  capture_output=True, text=True, check=False)

    def test_slow_response_fails_and_repaired_response_passes(self):
        # Even a single slow response fails, although the median is below 3 seconds.
        report = report_fixture()
        tags = next(result for result in report["results"] if result["key"] == "tags")
        tags["runsMs"][0] = 3000.1
        failed = self.cli(report)
        self.assertEqual(failed.returncode, 1)
        self.assertIn("tags", failed.stdout)
        self.assertIn("3,000.1ms", failed.stdout)
        self.assertIn("SELECT * FROM friends", failed.stdout)
        tags["runsMs"][0] = 3000
        passed = self.cli(report)
        self.assertEqual(passed.returncode, 0)
        self.assertIn("**合格**", passed.stdout)

    def test_read_and_round_trip_limits_are_independent_of_time(self):
        report = report_fixture()
        first = report["results"][0]
        first["rowsRead"] += 1
        self.assertIn("読取", "\n".join(gate.validate(report)))
        first["rowsRead"] -= 1
        first["roundTrips"] += 1
        first["queries"] += 1
        self.assertIn("D1往復", "\n".join(gate.validate(report)))

    def test_missing_or_failed_measurement_cannot_pass(self):
        for field, value in [
            ("runStatuses", [200, 503, 200, 200, 200]),
            ("warmupStatus", 401), ("profileStatus", 400),
            ("runsMs", [1] * 4), ("runsMs", [1, 2, 3, 4, float("nan")]),
            ("metricsComplete", False), ("roundTrips", None), ("rowsRead", 0),
            ("path", "/api/friends"),
        ]:
            with self.subTest(field=field, value=value):
                report = report_fixture()
                report["results"][0][field] = value
                self.assertTrue(gate.validate(report))

    def test_fixed_scale_and_all_nine_paths_are_required(self):
        report = report_fixture()
        report["counts"]["friends"] = 49_999
        self.assertTrue(gate.validate(report))
        report = report_fixture()
        report["results"][-1]["path"] = report["results"][-1]["path"].replace("last30", "30d")
        self.assertTrue(gate.validate(report))
        report = report_fixture()
        report["results"][-1] = report["results"][0]
        self.assertTrue(gate.validate(report))

    def test_manual_workflow_is_standalone_and_records_failure(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/release-readiness.yml").read_text())
        # PyYAML treats the YAML 1.1 key "on" as True.
        self.assertEqual(set((workflow.get("on") or workflow[True]).keys()), {"workflow_dispatch"})
        self.assertEqual(workflow["permissions"], {"contents": "read"})
        self.assertEqual(len(workflow["jobs"]), 1)
        steps = workflow["jobs"]["scale-readiness"]["steps"]
        self.assertEqual(steps[0]["with"], {"ref": "${{ github.sha }}", "persist-credentials": False})
        measurement = next(step for step in steps if step.get("name") == "Measure fixed large data")
        self.assertEqual(measurement["run"], "pnpm --filter worker scale:benchmark")
        for name, value in {"SCALE_FACTOR": "1", "SCALE_RUNS": "5", "SCALE_SEED": "20261025",
                            "SCALE_THRESHOLD_MS": "3000", "SCALE_SLOW_CONTROL": "0"}.items():
            self.assertEqual(measurement["env"][name], value)
        check = next(step for step in steps if step.get("name") == "Check release limits")
        self.assertIn(SCRIPT.name, check["run"])
        self.assertEqual(check["if"], "always()")
        self.assertNotIn("continue-on-error", check)
        self.assertEqual(steps[-1]["if"], "always()")
        required = (ROOT / ".github/workflows/required-pr-gate.yml").read_text()
        self.assertNotIn("release-readiness", required)


if __name__ == "__main__":
    unittest.main()
