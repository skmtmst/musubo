#!/usr/bin/env python3
"""Tests for CI fast/heavy split, Plan A (post-merge), Plan B (affected),
high-risk overrides, and target-SHA-only V8 behavior guard staging gate.
"""
from __future__ import annotations

import importlib.util
import io
import json
import os
import re
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import yaml

ROOT = Path(__file__).resolve().parents[2]


def load_module(name: str, rel_path: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


selector = load_module("select_affected_v8_guards", ".github/scripts/select-affected-v8-guards.py")
post_merge_gate = load_module("check_post_merge_guard", ".github/scripts/check-post-merge-guard.py")


def full_behavior_steps(conclusion: str = "success") -> list[dict]:
    return [
        {"name": step_name, "status": "completed", "conclusion": conclusion}
        for step_name in post_merge_gate.REQUIRED_FULL_BEHAVIOR_STEPS
    ]


def make_run(
    run_id: int,
    sha: str,
    *,
    status: str = "completed",
    conclusion: str | None = "success",
    run_attempt: int = 1,
    created_at: str = "2026-12-05T05:00:00Z",
    run_started_at: str | None = None,
    event: str = "push",
) -> dict:
    return {
        "id": run_id,
        "head_sha": sha,
        "event": event,
        "status": status,
        "conclusion": conclusion,
        "run_attempt": run_attempt,
        "created_at": created_at,
        "run_started_at": run_started_at or created_at,
        "html_url": f"https://example.invalid/runs/{run_id}/attempts/{run_attempt}",
    }


def make_behavior_job(
    job_id: int,
    *,
    name: str | None = None,
    status: str = "completed",
    conclusion: str | None = "success",
    run_attempt: int = 1,
    steps: list[dict] | None = None,
    started_at: str = "2026-12-05T05:00:10Z",
) -> dict:
    if steps is None:
        steps = full_behavior_steps("success") if conclusion == "success" and status == "completed" else []
    return {
        "id": job_id,
        "name": name or post_merge_gate.POST_MERGE_BEHAVIOR_JOB,
        "status": status,
        "conclusion": conclusion,
        "run_attempt": run_attempt,
        "started_at": started_at,
        "html_url": f"https://example.invalid/jobs/{job_id}",
        "steps": steps,
    }


def make_pr_gate_job(
    job_id: int = 900,
    *,
    status: str = "completed",
    conclusion: str | None = "success",
    run_attempt: int = 1,
) -> dict:
    return {
        "id": job_id,
        "name": post_merge_gate.PR_GATE_SUMMARY_JOB,
        "status": status,
        "conclusion": conclusion,
        "run_attempt": run_attempt,
        "started_at": "2026-12-05T05:01:00Z",
        "html_url": f"https://example.invalid/jobs/{job_id}",
        "steps": [],
    }


def make_merged_pr(
    number: int,
    *,
    merge_commit_sha: str,
    head_sha: str,
    base_ref: str = "codex/development",
    merged_at: str | None = "2026-12-05T05:10:00Z",
) -> dict:
    return {
        "number": number,
        "state": "closed",
        "merged_at": merged_at,
        "merge_commit_sha": merge_commit_sha,
        "base": {"ref": base_ref},
        "head": {"sha": head_sha},
    }


class SelectorTest(unittest.TestCase):
    def test_default_mode_is_full_and_keeps_current_behavior(self):
        for raw_mode in ("", None, "full"):
            res = selector.decide(["apps/web/src/v8/friends/list.tsx"], raw_mode, ROOT)
            self.assertEqual(res["requested_mode"], "full")
            self.assertEqual(res["effective_mode"], "full")
            self.assertEqual(res["behavior_guard_run"], "full")
            self.assertEqual(res["screen_guard_run"], "full")

    def test_invalid_mode_raises(self):
        with self.assertRaises(ValueError):
            selector.decide(["apps/web/src/v8/friends/list.tsx"], "invalid-mode", ROOT)

    def test_high_risk_paths_force_full_in_both_plan_a_and_plan_b(self):
        high_risk_samples = [
            (["apps/worker/src/routes/friends.ts", "apps/web/src/v8/friends/list.tsx"], "worker"),
            (["packages/db/migrations/999_test.sql", "apps/web/src/v8/friends/list.tsx"], "db"),
            ([".github/workflows/required-pr-gate.yml", "apps/web/src/v8/friends/list.tsx"], "github"),
            (["apps/web/src/v8/login/screen.tsx"], "auth-permission"),
            (["apps/web/src/v8/settings/staff/screen.tsx"], "auth-permission"),
            (["apps/web/src/v8/no-permission/screen.tsx"], "auth-permission"),
            (["apps/web/src/v8/ops/dashboard/screen.tsx"], "auth-permission"),
            (["apps/web/src/v8/booking-payments/screen.tsx"], "billing-money"),
            (["apps/web/src/v8/coupons/list.tsx"], "billing-money"),
            (["apps/web/src/v8/affiliates/offers.tsx"], "billing-money"),
            (["apps/web/src/v8/mileage/screen.tsx"], "billing-money"),
            (["apps/web/src/app/hq/billing/page.tsx"], "billing-money"),
        ]
        for mode in ("affected", "post-merge"):
            for files, expected_reason in high_risk_samples:
                res = selector.decide(files, mode, ROOT)
                self.assertTrue(res["high_risk"], f"{mode}: {files}")
                self.assertIn(expected_reason, res["high_risk_reasons"], f"{mode}: {files}")
                self.assertEqual(res["effective_mode"], "full", f"{mode}: {files}")
                self.assertEqual(res["behavior_guard_run"], "full", f"{mode}: {files}")
                self.assertEqual(res["screen_guard_run"], "full", f"{mode}: {files}")

    def test_worker_only_change_does_not_run_ui_guards_as_before(self):
        for mode in ("full", "affected", "post-merge"):
            res = selector.decide(["apps/worker/src/routes/friends.ts"], mode, ROOT)
            self.assertTrue(res["high_risk"])
            self.assertEqual(res["effective_mode"], "full")
            self.assertEqual(res["behavior_guard_run"], "false")
            self.assertEqual(res["screen_guard_run"], "false")

    def test_plan_a_post_merge_skips_heavy_guards_on_low_risk_ui_pr(self):
        res = selector.decide(["apps/web/src/v8/friends/list.tsx"], "post-merge", ROOT)
        self.assertFalse(res["high_risk"])
        self.assertEqual(res["effective_mode"], "post-merge")
        self.assertEqual(res["behavior_guard_run"], "false")
        self.assertEqual(res["screen_guard_run"], "false")

    def test_plan_b_affected_targets_specific_screen_routes_and_tests(self):
        res = selector.decide(["apps/web/src/v8/friends/list.tsx"], "affected", ROOT)
        self.assertFalse(res["high_risk"])
        self.assertEqual(res["effective_mode"], "affected")
        self.assertEqual(res["behavior_guard_run"], "targeted")
        self.assertEqual(res["screen_guard_run"], "targeted")
        self.assertIn("/friends", res["affected_routes"])
        self.assertIn("/friends", res["affected_defect_routes"])
        self.assertIn("apps/web/scripts/v8-guard/close-plain.test.mjs", res["affected_guard_tests"])
        self.assertIn("apps/web/scripts/v8-guard/friends-star-align.test.mjs", res["affected_guard_tests"])

    def test_plan_b_affected_maps_nested_settings_subdir_precisely(self):
        res = selector.decide(["apps/web/src/v8/settings/sns/sns.tsx"], "affected", ROOT)
        self.assertEqual(res["behavior_guard_run"], "targeted")
        self.assertEqual(res["affected_routes"], ["/settings/sns"])

    def test_plan_b_affected_falls_back_to_full_on_shared_components_or_globals(self):
        for shared_file in (
            "apps/web/src/components/shared/button.tsx",
            "apps/web/src/components/layout/sidebar.tsx",
            "apps/web/src/components/templates/list-page.tsx",
            "apps/web/src/app/globals.css",
            "packages/shared/src/index.ts",
            "apps/web/scripts/v8-guard/layout-defects.mjs",
        ):
            res = selector.decide([shared_file], "affected", ROOT)
            self.assertEqual(res["behavior_guard_run"], "full", shared_file)
            self.assertEqual(res["screen_guard_run"], "full", shared_file)


class AffectedShardRegistrationTest(unittest.TestCase):
    def test_registered_candidates_preserve_the_pre_shard_inventory(self):
        baseline = set(json.loads((ROOT / '.github/scripts/v8-affected-before-shards.json').read_text())['tests'])
        current = set(selector.load_registered_guard_tests(ROOT))
        self.assertTrue(baseline <= current, f'Lost pre-shard candidates: {sorted(baseline - current)}')
        shared = (ROOT / '.github/workflows/v8-behavior-shard.yml').read_text()
        required = set(re.findall(r'apps/web/scripts/v8-guard/[\w.-]+\.test\.mjs', shared)) - selector.EXCLUDED_TARGETED_TESTS
        self.assertTrue(required <= current, f'Lost reusable-workflow candidates: {sorted(required - current)}')
        # Simulate losing the call target. The old scanner would silently do this
        # after moving the checks: it must no longer match the frozen inventory.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / '.github/workflows').mkdir(parents=True)
            (root / 'apps/web/scripts').mkdir(parents=True)
            (root / 'apps/web/scripts/v8-guard').symlink_to(ROOT / 'apps/web/scripts/v8-guard', target_is_directory=True)
            for name in ['required-pr-gate.yml','v8-nightly-guard.yml']:
                (root / '.github/workflows' / name).write_text((ROOT / '.github/workflows' / name).read_text())
            missing = set(selector.load_registered_guard_tests(root))
            self.assertNotEqual(missing, baseline)
            self.assertIn('apps/web/scripts/v8-guard/close-plain.test.mjs', baseline - missing)
            (root / '.github/workflows/v8-behavior-shard.yml').write_text((ROOT / '.github/workflows/v8-behavior-shard.yml').read_text())
            self.assertTrue(baseline <= set(selector.load_registered_guard_tests(root)))


class StagingBehaviorGuardGateTest(unittest.TestCase):
    def test_staging_reuses_full_pr_only_for_pending_or_missing_identical_merge(self):
        sha, head = "3" * 40, "2" * 40
        def check(mode="post-merge", state="missing", diff=(), pr_attempt=1,
                  pm_attempt=1, pr_steps=None, error_at=None, history=(), failed_job=None, run_attempt=1):
            def runs(repo, workflow, target, event):
                if error_at == "runs":
                    raise ValueError("unavailable")
                if workflow == post_merge_gate.PR_GATE_WORKFLOW:
                    return [make_run(500, head, event="pull_request", run_attempt=2)]
                if state == "missing":
                    return []
                return list(history) + [make_run(600, sha, run_attempt=run_attempt,
                                 status="in_progress" if state == "in_progress" else "completed")]
            def jobs(repo, run, attempt):
                if error_at == "jobs":
                    raise ValueError("unavailable")
                if run == 500:
                    return [make_pr_gate_job(run_attempt=2), make_behavior_job(
                        502, name=post_merge_gate.PR_BEHAVIOR_JOB,
                        run_attempt=pr_attempt, steps=pr_steps)]
                return ([] if failed_job is None else [failed_job]) + [make_behavior_job(602, run_attempt=pm_attempt,
                    status="in_progress" if state == "in_progress" else "completed",
                    conclusion=None if state == "in_progress" else state)]
            def files(a, b):
                if error_at == "diff":
                    raise ValueError("unavailable")
                return None if diff is None else list(diff)
            return post_merge_gate.evaluate(
                mode_raw=mode, delivery_mode="apply", repo="example/project", sha=sha,
                runs_fetcher=runs, jobs_fetcher=jobs,
                pulls_fetcher=lambda r, s: [make_merged_pr(1, merge_commit_sha=sha, head_sha=head)],
                commit_inspector=lambda s: {"parents": ["1" * 40, head]},
                diff_files_fetcher=files)[0]
        for mode in ("post-merge", "affected"):
            for state in ("missing", "in_progress"):
                with self.subTest(mode=mode, state=state):
                    self.assertTrue(check(mode, state, pr_attempt=2, pm_attempt=1))
            for state in ("failure", "cancelled", "timed_out", "skipped", "neutral"):
                self.assertFalse(check(mode, state, pr_attempt=2, pm_attempt=1))
            self.assertTrue(check(mode, "success", pr_attempt=1, pm_attempt=1))
            for diff in (("apps/worker/src/index.ts",), ("README.md",), None):
                self.assertFalse(check(mode, diff=diff, pr_attempt=2))
            self.assertFalse(check(mode, pr_attempt=1))
            self.assertFalse(check(mode, "in_progress", pr_attempt=2, pm_attempt=2))
            self.assertFalse(check(mode, "success", pr_attempt=2, pm_attempt=2))
            self.assertFalse(check(mode, pr_attempt=2, pr_steps=[]))
            self.assertFalse(check(mode, "in_progress", pr_attempt=2, run_attempt=2, pm_attempt=2))
            self.assertFalse(check(mode, "in_progress", pr_attempt=2,
                history=[make_run(100, sha, conclusion="failure")]))
            for name in ("Prepare V8 behavior builds", "V8 behavior shard post-merge (3/8) / Run behavior checks"):
                self.assertFalse(check(mode, "in_progress", pr_attempt=2,
                    failed_job=make_behavior_job(700, name=name, conclusion="failure")))
            for error in ("runs", "jobs", "diff"):
                self.assertFalse(check(mode, pr_attempt=2, error_at=error))
        # full keeps its existing UI-only equivalence policy.
        self.assertTrue(check("full", diff=("README.md",), pr_attempt=2))

    def test_staging_rejects_unavailable_run_listing_before_using_pr_proof(self):
        for payload in (None, {}, {"workflow_runs": None}, {"workflow_runs": [], "total_count": 1}):
            with patch.object(post_merge_gate, "_gh_api_json", return_value=payload), patch.object(
                    post_merge_gate, "inspect_pr_behavior_guard_for_commit", return_value=("pr_full_passed", "synthetic")) as pr:
                ok, _ = post_merge_gate.evaluate(mode_raw="post-merge", delivery_mode="apply",
                    repo="example/project", sha="3" * 40)
                self.assertFalse(ok)
                pr.assert_not_called()
        with patch.object(post_merge_gate, "_gh_api_json", side_effect=subprocess.CalledProcessError(1, "gh")):
            self.assertFalse(post_merge_gate.evaluate(mode_raw="affected", delivery_mode="apply",
                repo="example/project", sha="3" * 40)[0])

    def test_production_cli_requires_exact_sha_post_merge_pass_without_pr_substitution(self):
        target = "3" * 40
        with patch.dict(os.environ, {"GITHUB_REPOSITORY": "example/project", "WORKER_CONFIG_REPLAY": "true"}, clear=True):
            for state in ("passed", "failed", "skipped", "missing", "in_progress"):
                with patch.object(post_merge_gate, "inspect_post_merge_behavior_job", return_value=(state, "")) as inspect, patch.object(
                        post_merge_gate, "inspect_pr_behavior_guard_for_commit") as pr, redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    self.assertEqual(post_merge_gate.main(["--require-post-merge", "--target-sha", target]), 0 if state == "passed" else 1)
                    inspect.assert_called_once_with(repo="example/project", sha=target)
                    pr.assert_not_called()
            with patch.object(post_merge_gate, "inspect_post_merge_behavior_job", side_effect=ValueError("unavailable")), redirect_stderr(io.StringIO()):
                self.assertEqual(post_merge_gate.main(["--require-post-merge", "--target-sha", target]), 1)

    def test_production_cli_inspects_latest_attempt_and_rejects_all_non_passes(self):
        target = "3" * 40
        for label in ("success", "failure", "cancelled", "timed_out", "skipped", "queued", "in_progress", "missing", "unavailable", "attempt_mismatch", "partial"):
            run = make_run(600, target, run_attempt=2,
                status=label if label in ("queued", "in_progress") else "completed")
            job = make_behavior_job(602, run_attempt=1 if label == "attempt_mismatch" else 2,
                status=label if label in ("queued", "in_progress") else "completed",
                conclusion="success" if label in ("attempt_mismatch", "partial") else label,
                steps=[] if label == "partial" else None)
            def api(path, **kwargs):
                if label == "unavailable":
                    raise subprocess.CalledProcessError(1, "gh")
                if "/workflows/" in path:
                    return {"workflow_runs": [] if label == "missing" else [make_run(100, target), run]}
                self.assertIn("/600/attempts/2/jobs", path)
                return {"jobs": [job]}
            with self.subTest(label=label), patch.dict(os.environ, {"GITHUB_REPOSITORY": "example/project"}, clear=True), patch.object(
                    post_merge_gate, "_gh_api_json", side_effect=api), redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(post_merge_gate.main(["--require-post-merge", "--target-sha", target]), 0 if label == "success" else 1)

    def test_full_mode_allows_commit_whose_pr_passed_full_behavior_guard(self):
        base_sha = "1" * 40
        pr_head_sha = "2" * 40
        ui_merge_sha = "3" * 40

        commits = {
            ui_merge_sha: {
                "sha": ui_merge_sha,
                "parents": [base_sha, pr_head_sha],
                "changed_files": ["apps/web/src/v8/friends/list.tsx"],
            },
        }
        pulls = {
            ui_merge_sha: [make_merged_pr(349, merge_commit_sha=ui_merge_sha, head_sha=pr_head_sha)],
        }

        def runs_fetcher(_repo, workflow, target_sha, event):
            # Even when the PR workflow overall conclusion is `failure` due to report-only
            # `v8-screen-guard`, passing `required-pr-gate` + full `V8 behavior guard` proves
            # the target SHA's own PR did not skip behavior guard. No post-merge runs exist at all.
            if (
                workflow == post_merge_gate.PR_GATE_WORKFLOW
                and target_sha == pr_head_sha
                and event == "pull_request"
            ):
                return [
                    make_run(
                        500,
                        pr_head_sha,
                        status="completed",
                        conclusion="failure",
                        event="pull_request",
                    )
                ]
            return []

        def jobs_fetcher(_repo, run_id, _attempt):
            self.assertEqual(run_id, 500)
            return [
                make_pr_gate_job(501, status="completed", conclusion="success"),
                make_behavior_job(
                    502,
                    name=post_merge_gate.PR_BEHAVIOR_JOB,
                    status="completed",
                    conclusion="success",
                ),
            ]

        for raw_mode in ("", None, "full"):
            ok, msg = post_merge_gate.evaluate(
                mode_raw=raw_mode,
                delivery_mode="apply",
                repo="skmtmst/musubo",
                sha=ui_merge_sha,
                runs_fetcher=runs_fetcher,
                jobs_fetcher=jobs_fetcher,
                pulls_fetcher=lambda _r, s: pulls.get(s, []),
                commit_inspector=lambda s: commits.get(s),
                diff_files_fetcher=lambda _a, _b: [],
            )
            self.assertTrue(ok, f"mode={raw_mode!r}, sha={ui_merge_sha[:8]}: {msg}")
            self.assertIn("PR #349", msg)

    def test_post_merge_or_affected_merged_pr_switched_back_to_full_requires_target_sha_post_merge_pass(self):
        base_sha = "1" * 40
        pr_head_sha = "2" * 40
        merge_sha = "3" * 40
        other_sha = "9" * 40

        commits = {
            merge_sha: {
                "sha": merge_sha,
                "parents": [base_sha, pr_head_sha],
                "changed_files": ["apps/web/src/v8/friends/list.tsx"],
            }
        }
        pulls = {
            merge_sha: [make_merged_pr(400, merge_commit_sha=merge_sha, head_sha=pr_head_sha)]
        }

        pr_skip_variants = [
            (
                "post_merge_pr_skipped",
                make_behavior_job(
                    602,
                    name=post_merge_gate.PR_BEHAVIOR_JOB,
                    status="completed",
                    conclusion="skipped",
                    steps=[],
                ),
            ),
            (
                "affected_pr_targeted_only",
                make_behavior_job(
                    603,
                    name=post_merge_gate.PR_BEHAVIOR_JOB,
                    status="completed",
                    conclusion="success",
                    steps=[
                        *full_behavior_steps("skipped"),
                        {
                            "name": "Targeted V8 behavior checks for affected screens",
                            "status": "completed",
                            "conclusion": "success",
                        },
                    ],
                ),
            ),
        ]

        for variant_name, pr_behavior_job in pr_skip_variants:
            for raw_mode in ("", None, "full"):
                # 1) Missing / skipped / failed / in_progress / other-SHA / attempt-mismatch
                #    post-merge runs MUST block even after switching variable back to `full`.
                blocked_cases = [
                    ("missing", [], {}),
                    (
                        "skipped",
                        [make_run(700, merge_sha, status="completed", conclusion="skipped")],
                        {700: [make_behavior_job(701, status="completed", conclusion="skipped", steps=[])]},
                    ),
                    (
                        "failed",
                        [make_run(700, merge_sha, status="completed", conclusion="failure")],
                        {700: [make_behavior_job(701, status="completed", conclusion="failure", steps=full_behavior_steps("failure"))]},
                    ),
                    (
                        "in_progress",
                        [make_run(700, merge_sha, status="in_progress", conclusion=None)],
                        {700: [make_behavior_job(701, status="in_progress", conclusion=None, steps=[])]},
                    ),
                    (
                        "different_sha_only",
                        [make_run(700, other_sha, status="completed", conclusion="success")],
                        {700: [make_behavior_job(701, status="completed", conclusion="success")]},
                    ),
                    (
                        "attempt_mismatch",
                        [make_run(700, merge_sha, status="in_progress", conclusion=None, run_attempt=2)],
                        {700: [make_behavior_job(701, status="completed", conclusion="success", run_attempt=1)]},
                    ),
                ]
                for case_label, pm_runs, pm_jobs in blocked_cases:
                    def runs_fetcher(_r, wf, s, ev, _pm_runs=pm_runs):
                        if wf == post_merge_gate.PR_GATE_WORKFLOW and s == pr_head_sha and ev == "pull_request":
                            return [make_run(600, pr_head_sha, status="completed", conclusion="success", event="pull_request")]
                        if wf == post_merge_gate.POST_MERGE_WORKFLOW and s == merge_sha:
                            return _pm_runs
                        return []

                    def jobs_fetcher(_r, rid, _att, _pr_job=pr_behavior_job, _pm_jobs=pm_jobs):
                        if rid == 600:
                            return [make_pr_gate_job(601), _pr_job]
                        return _pm_jobs.get(rid, [])

                    ok, msg = post_merge_gate.evaluate(
                        mode_raw=raw_mode,
                        delivery_mode="apply",
                        repo="skmtmst/musubo",
                        sha=merge_sha,
                        runs_fetcher=runs_fetcher,
                        jobs_fetcher=jobs_fetcher,
                        pulls_fetcher=lambda _r, s: pulls.get(s, []),
                        commit_inspector=lambda s: commits.get(s),
                        diff_files_fetcher=lambda _a, _b: [],
                    )
                    self.assertFalse(
                        ok,
                        f"{variant_name}/{raw_mode!r}/{case_label}: variable flip to full must NOT bypass gate ({msg})",
                    )
                    self.assertIn("post-merge", msg)

                # 2) Passing target-SHA `V8 behavior guard (post-merge)` allows deploy even in `full`
                #    (and even if `V8 screen guard post-merge` failed).
                def runs_fetcher_pass(_r, wf, s, ev):
                    if wf == post_merge_gate.PR_GATE_WORKFLOW and s == pr_head_sha and ev == "pull_request":
                        return [make_run(600, pr_head_sha, status="completed", conclusion="success", event="pull_request")]
                    if wf == post_merge_gate.POST_MERGE_WORKFLOW and s == merge_sha:
                        return [make_run(710, merge_sha, status="completed", conclusion="failure")]
                    return []

                def jobs_fetcher_pass(_r, rid, _att, _pr_job=pr_behavior_job):
                    if rid == 600:
                        return [make_pr_gate_job(601), _pr_job]
                    if rid == 710:
                        return [
                            make_behavior_job(711, status="completed", conclusion="success"),
                            {
                                "id": 712,
                                "name": "V8 screen guard post-merge (comparison)",
                                "status": "completed",
                                "conclusion": "failure",
                                "run_attempt": 1,
                            },
                        ]
                    return []

                ok_pass, msg_pass = post_merge_gate.evaluate(
                    mode_raw=raw_mode,
                    delivery_mode="apply",
                    repo="skmtmst/musubo",
                    sha=merge_sha,
                    runs_fetcher=runs_fetcher_pass,
                    jobs_fetcher=jobs_fetcher_pass,
                    pulls_fetcher=lambda _r, s: pulls.get(s, []),
                    commit_inspector=lambda s: commits.get(s),
                    diff_files_fetcher=lambda _a, _b: [],
                )
                self.assertTrue(
                    ok_pass,
                    f"{variant_name}/{raw_mode!r}: passing post-merge behavior guard on target SHA must allow ({msg_pass})",
                )
                self.assertIn("run #710", msg_pass)

    def test_docs_followup_over_post_merge_ui_commit_switched_to_full_blocks_unless_verified(self):
        base_sha = "1" * 40
        ui_pr_head = "2" * 40
        ui_merge_sha = "3" * 40
        docs_pr_head = "4" * 40
        docs_merge_sha = "5" * 40

        commits = {
            ui_merge_sha: {
                "sha": ui_merge_sha,
                "parents": [base_sha, ui_pr_head],
                "changed_files": ["apps/web/src/v8/friends/list.tsx"],
            },
            docs_merge_sha: {
                "sha": docs_merge_sha,
                "parents": [ui_merge_sha, docs_pr_head],
                "changed_files": ["docs/README.md"],
            },
        }
        pulls = {
            ui_merge_sha: [make_merged_pr(410, merge_commit_sha=ui_merge_sha, head_sha=ui_pr_head)],
            docs_merge_sha: [make_merged_pr(411, merge_commit_sha=docs_merge_sha, head_sha=docs_pr_head)],
        }

        def pr_only_runs(_r, wf, s, ev):
            if wf == post_merge_gate.PR_GATE_WORKFLOW and s == ui_pr_head and ev == "pull_request":
                return [make_run(610, ui_pr_head, status="completed", conclusion="success", event="pull_request")]
            if wf == post_merge_gate.PR_GATE_WORKFLOW and s == docs_pr_head and ev == "pull_request":
                return [make_run(615, docs_pr_head, status="completed", conclusion="success", event="pull_request")]
            return []

        def pr_skipped_jobs(_r, rid, _att):
            if rid == 610:
                return [
                    make_pr_gate_job(611),
                    make_behavior_job(
                        612,
                        name=post_merge_gate.PR_BEHAVIOR_JOB,
                        status="completed",
                        conclusion="skipped",
                        steps=[],
                    ),
                ]
            if rid == 615:
                return [
                    make_pr_gate_job(616),
                    make_behavior_job(
                        617,
                        name=post_merge_gate.PR_BEHAVIOR_JOB,
                        status="completed",
                        conclusion="skipped",
                        steps=[],
                    ),
                ]
            return []

        # Case 1: UI commit skipped PR guard AND has no passing post-merge guard;
        # merging a docs-only PR on top and flipping to `full` MUST STILL BLOCK.
        ok_bypass, msg_bypass = post_merge_gate.evaluate(
            mode_raw="full",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=docs_merge_sha,
            runs_fetcher=pr_only_runs,
            jobs_fetcher=pr_skipped_jobs,
            pulls_fetcher=lambda _r, s: pulls.get(s, []),
            commit_inspector=lambda s: commits.get(s),
            diff_files_fetcher=lambda _a, _b: [],
        )
        self.assertFalse(ok_bypass, f"docs PR over unverified post-merge UI commit must block: {msg_bypass}")

        # Case 2: Once target SHA (`docs_merge_sha`) passes post-merge behavior guard -> ALLOW.
        def target_pass_runs(_r, wf, s, ev):
            if wf == post_merge_gate.POST_MERGE_WORKFLOW and s == docs_merge_sha:
                return [make_run(720, docs_merge_sha, status="completed", conclusion="success")]
            return pr_only_runs(_r, wf, s, ev)

        def target_pass_jobs(_r, rid, att):
            if rid == 720:
                return [make_behavior_job(721, status="completed", conclusion="success")]
            return pr_skipped_jobs(_r, rid, att)

        ok_target_pass, msg_target_pass = post_merge_gate.evaluate(
            mode_raw="full",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=docs_merge_sha,
            runs_fetcher=target_pass_runs,
            jobs_fetcher=target_pass_jobs,
            pulls_fetcher=lambda _r, s: pulls.get(s, []),
            commit_inspector=lambda s: commits.get(s),
            diff_files_fetcher=lambda _a, _b: [],
        )
        self.assertTrue(ok_target_pass, msg_target_pass)

        # Case 3: Earlier UI commit (`ui_merge_sha`) passed post-merge behavior guard on its
        # own SHA, but target SHA (`docs_merge_sha`) skipped PR behavior guard and has NO
        # passing post-merge behavior guard on `docs_merge_sha` -> MUST BLOCK (no other-SHA
        # substitution even for non-UI target commits).
        def ui_pass_runs(_r, wf, s, ev):
            if wf == post_merge_gate.POST_MERGE_WORKFLOW and s == ui_merge_sha:
                return [make_run(730, ui_merge_sha, status="completed", conclusion="success")]
            return pr_only_runs(_r, wf, s, ev)

        def ui_pass_jobs(_r, rid, att):
            if rid == 730:
                return [make_behavior_job(731, status="completed", conclusion="success")]
            return pr_skipped_jobs(_r, rid, att)

        ok_ui_verified, msg_ui_verified = post_merge_gate.evaluate(
            mode_raw="full",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=docs_merge_sha,
            runs_fetcher=ui_pass_runs,
            jobs_fetcher=ui_pass_jobs,
            pulls_fetcher=lambda _r, s: pulls.get(s, []),
            commit_inspector=lambda s: commits.get(s),
            diff_files_fetcher=lambda _a, _b: [],
        )
        self.assertFalse(
            ok_ui_verified,
            f"passing post-merge on another SHA ({ui_merge_sha[:8]}) must NOT allow {docs_merge_sha[:8]}: {msg_ui_verified}",
        )
        self.assertIn(docs_merge_sha[:10], msg_ui_verified)

        # Case 4: Earlier UI commit had attempt #1 pass then attempt #2 fail -> MUST BLOCK.
        def ui_failed_latest_runs(_r, wf, s, ev):
            if wf == post_merge_gate.POST_MERGE_WORKFLOW and s == ui_merge_sha:
                return [make_run(730, ui_merge_sha, status="completed", conclusion="failure", run_attempt=2)]
            return pr_only_runs(_r, wf, s, ev)

        def ui_failed_latest_jobs(_r, rid, att):
            if rid == 730:
                return [
                    make_behavior_job(731, status="completed", conclusion="success", run_attempt=1),
                    make_behavior_job(
                        732,
                        status="completed",
                        conclusion="failure",
                        run_attempt=2,
                        steps=full_behavior_steps("failure"),
                    ),
                ]
            return pr_skipped_jobs(_r, rid, att)

        ok_ui_failed, msg_ui_failed = post_merge_gate.evaluate(
            mode_raw="full",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=docs_merge_sha,
            runs_fetcher=ui_failed_latest_runs,
            jobs_fetcher=ui_failed_latest_jobs,
            pulls_fetcher=lambda _r, s: pulls.get(s, []),
            commit_inspector=lambda s: commits.get(s),
            diff_files_fetcher=lambda _a, _b: [],
        )
        self.assertFalse(ok_ui_failed, msg_ui_failed)

    def test_full_mode_fails_closed_when_pr_provenance_cannot_be_verified(self):
        base_sha = "1" * 40
        pr_head_sha = "2" * 40
        merge_sha = "3" * 40
        other_head_sha = "4" * 40

        valid_commit = {
            "sha": merge_sha,
            "parents": [base_sha, pr_head_sha],
            "changed_files": ["apps/web/src/v8/friends/list.tsx"],
        }
        valid_pr = [make_merged_pr(420, merge_commit_sha=merge_sha, head_sha=pr_head_sha)]
        valid_pr_runs = [
            make_run(800, pr_head_sha, status="completed", conclusion="success", event="pull_request")
        ]
        valid_pr_jobs = [
            make_pr_gate_job(801),
            make_behavior_job(802, name=post_merge_gate.PR_BEHAVIOR_JOB),
        ]

        unverifiable_cases = [
            ("missing_git_history", lambda _s: None, lambda _r, _s: valid_pr, lambda _a, _b: [], valid_pr_runs, valid_pr_jobs),
            (
                "root_commit_no_parents",
                lambda _s: {"sha": merge_sha, "parents": [], "changed_files": ["apps/web/src/v8/friends/list.tsx"]},
                lambda _r, _s: valid_pr,
                lambda _a, _b: [],
                valid_pr_runs,
                valid_pr_jobs,
            ),
            (
                "octopus_merge",
                lambda _s: {"sha": merge_sha, "parents": [base_sha, pr_head_sha, other_head_sha], "changed_files": ["apps/web/src/v8/friends/list.tsx"]},
                lambda _r, _s: valid_pr,
                lambda _a, _b: [],
                valid_pr_runs,
                valid_pr_jobs,
            ),
            ("direct_push_no_pr", lambda _s: valid_commit, lambda _r, _s: [], lambda _a, _b: [], valid_pr_runs, valid_pr_jobs),
            (
                "unmerged_pr",
                lambda _s: valid_commit,
                lambda _r, _s: [make_merged_pr(420, merge_commit_sha=merge_sha, head_sha=pr_head_sha, merged_at=None)],
                lambda _a, _b: [],
                valid_pr_runs,
                valid_pr_jobs,
            ),
            (
                "wrong_base_branch",
                lambda _s: valid_commit,
                lambda _r, _s: [make_merged_pr(420, merge_commit_sha=merge_sha, head_sha=pr_head_sha, base_ref="main")],
                lambda _a, _b: [],
                valid_pr_runs,
                valid_pr_jobs,
            ),
            (
                "wrong_merge_commit_sha",
                lambda _s: valid_commit,
                lambda _r, _s: [make_merged_pr(420, merge_commit_sha=other_head_sha, head_sha=pr_head_sha)],
                lambda _a, _b: [],
                valid_pr_runs,
                valid_pr_jobs,
            ),
            (
                "ambiguous_pr_heads",
                lambda _s: valid_commit,
                lambda _r, _s: [
                    make_merged_pr(420, merge_commit_sha=merge_sha, head_sha=pr_head_sha),
                    make_merged_pr(421, merge_commit_sha=merge_sha, head_sha=other_head_sha),
                ],
                lambda _a, _b: [],
                valid_pr_runs,
                valid_pr_jobs,
            ),
            (
                "merge_parent2_mismatch",
                lambda _s: {"sha": merge_sha, "parents": [base_sha, other_head_sha], "changed_files": ["apps/web/src/v8/friends/list.tsx"]},
                lambda _r, _s: valid_pr,
                lambda _a, _b: [],
                valid_pr_runs,
                valid_pr_jobs,
            ),
            ("diff_unavailable", lambda _s: valid_commit, lambda _r, _s: valid_pr, lambda _a, _b: None, valid_pr_runs, valid_pr_jobs),
            (
                "diverged_ui_diff",
                lambda _s: valid_commit,
                lambda _r, _s: valid_pr,
                lambda _a, _b: ["apps/web/src/v8/tags/list.tsx"],
                valid_pr_runs,
                valid_pr_jobs,
            ),
            ("no_pr_gate_run", lambda _s: valid_commit, lambda _r, _s: valid_pr, lambda _a, _b: [], [], []),
            (
                "wrong_event_workflow_dispatch",
                lambda _s: valid_commit,
                lambda _r, _s: valid_pr,
                lambda _a, _b: [],
                [make_run(800, pr_head_sha, status="completed", conclusion="success", event="workflow_dispatch")],
                valid_pr_jobs,
            ),
            (
                "pr_gate_summary_failed",
                lambda _s: valid_commit,
                lambda _r, _s: valid_pr,
                lambda _a, _b: [],
                valid_pr_runs,
                [
                    make_pr_gate_job(801, status="completed", conclusion="failure"),
                    make_behavior_job(802, name=post_merge_gate.PR_BEHAVIOR_JOB),
                ],
            ),
            (
                "pr_attempt_mismatch",
                lambda _s: valid_commit,
                lambda _r, _s: valid_pr,
                lambda _a, _b: [],
                [make_run(800, pr_head_sha, status="completed", conclusion="success", run_attempt=2, event="pull_request")],
                [
                    make_pr_gate_job(801, run_attempt=2),
                    make_behavior_job(802, name=post_merge_gate.PR_BEHAVIOR_JOB, run_attempt=1),
                ],
            ),
            (
                "newer_pr_run_skipped_after_older_pass",
                lambda _s: valid_commit,
                lambda _r, _s: valid_pr,
                lambda _a, _b: [],
                [
                    make_run(800, pr_head_sha, created_at="2026-12-05T05:00:00Z", event="pull_request"),
                    make_run(810, pr_head_sha, created_at="2026-12-05T06:00:00Z", event="pull_request"),
                ],
                {
                    800: valid_pr_jobs,
                    810: [
                        make_pr_gate_job(811),
                        make_behavior_job(812, name=post_merge_gate.PR_BEHAVIOR_JOB, conclusion="skipped", steps=[]),
                    ],
                },
            ),
        ]

        for label, c_insp, p_fetch, d_fetch, pr_runs, pr_jobs in unverifiable_cases:
            def runs_f(_r, wf, s, ev, _pr_runs=pr_runs):
                if wf == post_merge_gate.PR_GATE_WORKFLOW and s == pr_head_sha and ev == "pull_request":
                    return _pr_runs
                return []

            def jobs_f(_r, rid, _att, _pr_jobs=pr_jobs):
                if isinstance(_pr_jobs, dict):
                    return _pr_jobs.get(rid, [])
                return _pr_jobs

            ok, msg = post_merge_gate.evaluate(
                mode_raw="full",
                delivery_mode="apply",
                repo="skmtmst/musubo",
                sha=merge_sha,
                runs_fetcher=runs_f,
                jobs_fetcher=jobs_f,
                pulls_fetcher=p_fetch,
                commit_inspector=c_insp,
                diff_files_fetcher=d_fetch,
            )
            self.assertFalse(ok, f"{label}: unverifiable provenance must fail closed ({msg})")

        # Contrast: non-UI diff between pr_head_sha and merge_sha (e.g. diverged docs merge)
        # does NOT invalidate full PR behavior guard proof.
        ok_docs_diff, msg_docs_diff = post_merge_gate.evaluate(
            mode_raw="full",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=merge_sha,
            runs_fetcher=lambda _r, wf, s, ev: valid_pr_runs if wf == post_merge_gate.PR_GATE_WORKFLOW and s == pr_head_sha and ev == "pull_request" else [],
            jobs_fetcher=lambda _r, _rid, _att: valid_pr_jobs,
            pulls_fetcher=lambda _r, _s: valid_pr,
            commit_inspector=lambda _s: valid_commit,
            diff_files_fetcher=lambda _a, _b: ["docs/README.md"],
        )
        self.assertTrue(ok_docs_diff, msg_docs_diff)

    def test_real_git_inspect_helpers_handle_clean_merge_and_shallow_clone(self):
        with tempfile.TemporaryDirectory() as tmp:
            origin = Path(tmp) / "origin"
            shallow = Path(tmp) / "shallow"
            origin.mkdir()

            def git(repo_dir: Path, *args: str) -> str:
                proc = subprocess.run(
                    ["git", "-C", str(repo_dir), *args],
                    check=True,
                    capture_output=True,
                    text=True,
                )
                return proc.stdout.strip()

            git(origin, "init", "-b", "codex/development")
            git(origin, "config", "user.email", "test@example.invalid")
            git(origin, "config", "user.name", "Test User")
            (origin / "README.md").write_text("base\n", encoding="utf-8")
            git(origin, "add", "README.md")
            git(origin, "commit", "-m", "base")

            git(origin, "checkout", "-b", "feature-ui")
            ui_file = origin / "apps/web/src/v8/friends/list.tsx"
            ui_file.parent.mkdir(parents=True)
            ui_file.write_text("export const x = 1;\n", encoding="utf-8")
            git(origin, "add", ".")
            git(origin, "commit", "-m", "ui change")
            pr_head = git(origin, "rev-parse", "HEAD")

            git(origin, "checkout", "codex/development")
            git(origin, "merge", "--no-ff", "feature-ui", "-m", "Merge PR #1")
            merge_sha = git(origin, "rev-parse", "HEAD")

            info = post_merge_gate.inspect_git_commit(merge_sha, git_root=origin)
            self.assertIsNotNone(info)
            self.assertEqual(len(info["parents"]), 2)
            self.assertEqual(info["parents"][1], pr_head)
            self.assertEqual(info["changed_files"], ["apps/web/src/v8/friends/list.tsx"])
            self.assertEqual(
                post_merge_gate.inspect_git_diff_files(pr_head, merge_sha, git_root=origin),
                [],
            )

            # Shallow clone (depth 1) hides parents via shallow graft -> evaluate() MUST fail closed.
            subprocess.run(
                ["git", "clone", "--depth", "1", f"file://{origin}", str(shallow)],
                check=True,
                capture_output=True,
                text=True,
            )
            shallow_info = post_merge_gate.inspect_git_commit(merge_sha, git_root=shallow)
            self.assertTrue(
                shallow_info is None
                or (not shallow_info.get("parents") and shallow_info.get("changed_files") is None),
                shallow_info,
            )
            ok_shallow, msg_shallow = post_merge_gate.evaluate(
                mode_raw="full",
                delivery_mode="apply",
                repo="skmtmst/musubo",
                sha=merge_sha,
                runs_fetcher=lambda *_a: [],
                jobs_fetcher=lambda *_a: [],
                pulls_fetcher=lambda *_a: [],
                commit_inspector=lambda s: post_merge_gate.inspect_git_commit(s, git_root=shallow),
                diff_files_fetcher=lambda a, b: post_merge_gate.inspect_git_diff_files(a, b, git_root=shallow),
            )
            self.assertFalse(ok_shallow, msg_shallow)
            self.assertIn("unverifiable", msg_shallow)

    def test_preview_mode_reports_current_and_post_merge_verdicts_without_blocking(self):
        base_sha = "1" * 40
        pr_head_sha = "2" * 40
        merge_sha = "3" * 40

        commits = {
            merge_sha: {
                "sha": merge_sha,
                "parents": [base_sha, pr_head_sha],
                "changed_files": ["apps/web/src/v8/friends/list.tsx"],
            }
        }
        pulls = {
            merge_sha: [make_merged_pr(430, merge_commit_sha=merge_sha, head_sha=pr_head_sha)]
        }

        def runs_no_pm(_r, wf, s, ev):
            if wf == post_merge_gate.PR_GATE_WORKFLOW and s == pr_head_sha and ev == "pull_request":
                return [make_run(850, pr_head_sha, event="pull_request")]
            return []

        def jobs_no_pm(_r, rid, _att):
            if rid == 850:
                return [make_pr_gate_job(851), make_behavior_job(852, name=post_merge_gate.PR_BEHAVIOR_JOB)]
            return []

        cur_ok, cur_msg, pm_ok, pm_msg = post_merge_gate.evaluate_preview(
            mode_raw="full",
            repo="skmtmst/musubo",
            sha=merge_sha,
            runs_fetcher=runs_no_pm,
            jobs_fetcher=jobs_no_pm,
            pulls_fetcher=lambda _r, s: pulls.get(s, []),
            commit_inspector=lambda s: commits.get(s),
            diff_files_fetcher=lambda _a, _b: [],
        )
        self.assertTrue(cur_ok, cur_msg)
        self.assertTrue(pm_ok, pm_msg)

        # CLI `--preview` writes summary and exits 0 even when post-merge guard is missing.
        with tempfile.TemporaryDirectory() as tmp:
            summary_file = Path(tmp) / "summary.md"
            buf = io.StringIO()
            with patch.dict(
                os.environ,
                {
                    "V8_HEAVY_GUARD_MODE": "full",
                    "GH_REPO": "skmtmst/musubo",
                    "GITHUB_SHA": merge_sha,
                    "GITHUB_STEP_SUMMARY": str(summary_file),
                },
                clear=False,
            ), patch.object(
                post_merge_gate,
                "evaluate_preview",
                return_value=(True, "ok-full", False, "missing-post-merge"),
            ), redirect_stdout(buf):
                rc = post_merge_gate.main(["--preview"])
            self.assertEqual(rc, 0)
            out = buf.getvalue()
            self.assertIn("ALLOW", out)
            self.assertIn("BLOCK", out)
            summary = summary_file.read_text(encoding="utf-8")
            self.assertIn("dry-run プレビュー", summary)
            self.assertIn(merge_sha, summary)

    def test_cli_exit_codes_for_preview_and_apply_on_target_sha_failure(self):
        fail_sha = "f" * 40
        pass_sha = "e" * 40
        fail_run_id = 9876
        pass_run_id = 9877

        def fake_subprocess_run(cmd, **_kwargs):
            path = cmd[-1]
            if f"head_sha={fail_sha}" in path and post_merge_gate.POST_MERGE_WORKFLOW in path:
                payload = {
                    "workflow_runs": [
                        make_run(
                            fail_run_id,
                            fail_sha,
                            status="completed",
                            conclusion="failure",
                            run_attempt=1,
                            event="workflow_dispatch",
                        )
                    ]
                }
            elif f"/actions/runs/{fail_run_id}/attempts/1/jobs" in path:
                payload = {
                    "jobs": [
                        make_behavior_job(
                            98761,
                            status="completed",
                            conclusion="failure",
                            run_attempt=1,
                            steps=full_behavior_steps("failure"),
                        )
                    ]
                }
            elif f"head_sha={pass_sha}" in path and post_merge_gate.POST_MERGE_WORKFLOW in path:
                payload = {
                    "workflow_runs": [
                        make_run(
                            pass_run_id,
                            pass_sha,
                            status="completed",
                            conclusion="success",
                            run_attempt=1,
                            event="workflow_dispatch",
                        )
                    ]
                }
            elif f"/actions/runs/{pass_run_id}/attempts/1/jobs" in path:
                payload = {
                    "jobs": [
                        make_behavior_job(
                            98771,
                            status="completed",
                            conclusion="success",
                            run_attempt=1,
                        )
                    ]
                }
            elif "/commits/" in path and "/pulls" in path:
                payload = []
            else:
                payload = {"workflow_runs": []}
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=0,
                stdout=json.dumps(payload),
                stderr="",
            )

        with tempfile.TemporaryDirectory() as tmp:
            summary_file = Path(tmp) / "preview-fail-summary.md"

            # 1) `--preview` stays display-only (exit 0) even when BOTH current-mode apply
            #    and post-merge verdicts are BLOCK due to a real `failure` run on target SHA.
            out_buf = io.StringIO()
            err_buf = io.StringIO()
            with patch.dict(
                os.environ,
                {
                    "V8_HEAVY_GUARD_MODE": "full",
                    "GH_REPO": "skmtmst/musubo",
                    "GITHUB_SHA": fail_sha,
                    "GITHUB_STEP_SUMMARY": str(summary_file),
                    "DELIVERY_MODE": "dry-run",
                },
                clear=False,
            ), patch.object(
                post_merge_gate.subprocess, "run", side_effect=fake_subprocess_run
            ), patch.object(
                post_merge_gate, "inspect_git_commit", return_value=None
            ), redirect_stdout(out_buf), redirect_stderr(err_buf):
                rc_preview = post_merge_gate.main(["--preview"])

            self.assertEqual(rc_preview, 0)
            self.assertEqual(err_buf.getvalue(), "")
            preview_out = out_buf.getvalue()
            self.assertIn("apply 判定 (mode=full): BLOCK", preview_out)
            self.assertIn("post-merge 必須条件", preview_out)
            self.assertIn(f"failure / run #{fail_run_id} attempt #1", preview_out)
            summary = summary_file.read_text(encoding="utf-8")
            self.assertIn(f"`{fail_sha}`", summary)
            self.assertEqual(summary.count("停止 (BLOCK)"), 2)
            self.assertIn(f"failure / run #{fail_run_id} attempt #1", summary)

            # 2) Real `apply` gate (without `--preview`) MUST exit 1 on `failure` in BOTH
            #    `post-merge` and `full` modes, citing the failed run on target SHA.
            for mode in ("post-merge", "full"):
                out_apply = io.StringIO()
                err_apply = io.StringIO()
                with patch.dict(
                    os.environ,
                    {
                        "DELIVERY_MODE": "apply",
                        "V8_HEAVY_GUARD_MODE": mode,
                        "GH_REPO": "skmtmst/musubo",
                        "GITHUB_SHA": fail_sha,
                    },
                    clear=False,
                ), patch.object(
                    post_merge_gate.subprocess, "run", side_effect=fake_subprocess_run
                ), patch.object(
                    post_merge_gate, "inspect_git_commit", return_value=None
                ), redirect_stdout(out_apply), redirect_stderr(err_apply):
                    rc_apply = post_merge_gate.main([])

                self.assertEqual(rc_apply, 1, f"mode={mode}: apply must exit 1 on failure")
                self.assertEqual(out_apply.getvalue(), "")
                err_text = err_apply.getvalue()
                self.assertIn("::error::", err_text)
                self.assertIn(fail_sha[:10], err_text)
                self.assertIn(f"failure / run #{fail_run_id} attempt #1", err_text)

            # 3) Contrast: passing target-SHA post-merge run exits 0 on `apply`.
            out_pass = io.StringIO()
            err_pass = io.StringIO()
            with patch.dict(
                os.environ,
                {
                    "DELIVERY_MODE": "apply",
                    "V8_HEAVY_GUARD_MODE": "post-merge",
                    "GH_REPO": "skmtmst/musubo",
                    "GITHUB_SHA": pass_sha,
                },
                clear=False,
            ), patch.object(
                post_merge_gate.subprocess, "run", side_effect=fake_subprocess_run
            ), redirect_stdout(out_pass), redirect_stderr(err_pass):
                rc_pass = post_merge_gate.main([])

            self.assertEqual(rc_pass, 0)
            self.assertEqual(err_pass.getvalue(), "")
            self.assertIn(f"run #{pass_run_id} attempt #1", out_pass.getvalue())

    def test_invalid_mode_blocks_deploy(self):
        ok, msg = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post_merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha="a" * 40,
            runs_fetcher=lambda *_a: [],
            jobs_fetcher=lambda *_a: [],
        )
        self.assertFalse(ok)
        self.assertIn("無効", msg)

    def test_screen_guard_failure_does_not_block_deploy_when_behavior_guard_passed(self):
        sha = "a" * 40

        def runs_fetcher(_repo, workflow, target_sha, _event):
            if workflow == post_merge_gate.POST_MERGE_WORKFLOW and target_sha == sha:
                # Workflow run overall conclusion is `failure` because screen guard failed.
                return [make_run(100, sha, status="completed", conclusion="failure")]
            return []

        def jobs_fetcher(_repo, run_id):
            self.assertEqual(run_id, 100)
            return [
                make_behavior_job(101, status="completed", conclusion="success"),
                {
                    "id": 102,
                    "name": "V8 screen guard post-merge (comparison)",
                    "status": "completed",
                    "conclusion": "failure",
                    "run_attempt": 1,
                    "html_url": "https://example.invalid/jobs/102",
                    "steps": [
                        {
                            "name": "No new V8 layout or owner-rule defects",
                            "status": "completed",
                            "conclusion": "failure",
                        }
                    ],
                },
            ]

        ok, msg = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=sha,
            runs_fetcher=runs_fetcher,
            jobs_fetcher=jobs_fetcher,
        )
        self.assertTrue(ok, msg)
        self.assertIn("報告扱い", msg)

    def test_post_merge_behavior_guard_failure_skipped_or_in_progress_blocks_deploy(self):
        sha = "a" * 40
        cases = [
            ("failure", "completed", "failure", full_behavior_steps("failure")),
            ("cancelled", "completed", "cancelled", full_behavior_steps("cancelled")),
            ("skipped", "completed", "skipped", []),
            ("in_progress", "in_progress", None, []),
            ("queued", "queued", None, []),
            ("steps_skipped", "completed", "success", full_behavior_steps("skipped")),
        ]
        for mode in ("post-merge", "affected"):
            for label, status, conclusion, steps in cases:
                ok, msg = post_merge_gate.evaluate(
                    commit_inspector=lambda _s: None,
                    mode_raw=mode,
                    delivery_mode="apply",
                    repo="skmtmst/musubo",
                    sha=sha,
                    runs_fetcher=lambda _r, wf, s, _e, st=status, c=conclusion: (
                        [make_run(200, sha, status=st, conclusion=c)]
                        if wf == post_merge_gate.POST_MERGE_WORKFLOW and s == sha
                        else []
                    ),
                    jobs_fetcher=lambda _r, _id, st=status, c=conclusion, sp=steps: [
                        make_behavior_job(201, status=st, conclusion=c, steps=sp)
                    ],
                )
                self.assertFalse(ok, f"{mode}/{label}: expected block, got pass ({msg})")

    def test_missing_or_different_sha_run_blocks_without_substituting_other_shas(self):
        target_sha = "a" * 40
        other_sha = "b" * 40

        # Case 1: no runs at all for target SHA (never falls back to PR head or older UI SHA).
        ok_missing, msg_missing = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=target_sha,
            runs_fetcher=lambda _r, _wf, _s, _e: [],
            jobs_fetcher=lambda _r, _id: [],
        )
        self.assertFalse(ok_missing, msg_missing)
        self.assertIn("実行記録がありません", msg_missing)

        # Case 2: API returns a passing run for a DIFFERENT SHA (e.g. previous UI commit / PR head).
        ok_other, msg_other = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=target_sha,
            runs_fetcher=lambda _r, _wf, _s, _e: [make_run(300, other_sha)],
            jobs_fetcher=lambda _r, _id: [make_behavior_job(301)],
        )
        self.assertFalse(ok_other, msg_other)

        # Case 3: Completed run exists for target SHA, but without the behavior guard job.
        ok_no_job, msg_no_job = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=target_sha,
            runs_fetcher=lambda _r, _wf, _s, _e: [make_run(302, target_sha)],
            jobs_fetcher=lambda _r, _id: [
                {
                    "id": 303,
                    "name": "V8 screen guard post-merge (general)",
                    "status": "completed",
                    "conclusion": "success",
                    "run_attempt": 1,
                }
            ],
        )
        self.assertFalse(ok_no_job, msg_no_job)

    def test_multiple_runs_latest_failure_or_in_progress_blocks_despite_earlier_success(self):
        sha = "a" * 40
        earlier_pass_run = make_run(
            100, sha, status="completed", conclusion="success", created_at="2026-12-05T05:00:00Z"
        )
        cases = [
            (
                "newer_failed",
                make_run(200, sha, status="completed", conclusion="failure", created_at="2026-12-05T06:00:00Z"),
                [make_behavior_job(201, status="completed", conclusion="failure", steps=full_behavior_steps("failure"))],
            ),
            (
                "newer_in_progress",
                make_run(200, sha, status="in_progress", conclusion=None, created_at="2026-12-05T06:00:00Z"),
                [make_behavior_job(201, status="in_progress", conclusion=None, steps=[])],
            ),
            (
                "newer_queued_no_jobs_yet",
                make_run(200, sha, status="queued", conclusion=None, created_at="2026-12-05T06:00:00Z"),
                [],
            ),
            (
                "newer_skipped",
                make_run(200, sha, status="completed", conclusion="skipped", created_at="2026-12-05T06:00:00Z"),
                [make_behavior_job(201, status="completed", conclusion="skipped", steps=[])],
            ),
            (
                "newer_completed_missing_behavior_job",
                make_run(200, sha, status="completed", conclusion="success", created_at="2026-12-05T06:00:00Z"),
                [],
            ),
        ]
        for label, newer_run, newer_jobs in cases:
            # Test both orderings from the API to ensure order-independence.
            for ordered_runs in ([earlier_pass_run, newer_run], [newer_run, earlier_pass_run]):
                jobs_by_run = {
                    100: [make_behavior_job(101, status="completed", conclusion="success")],
                    200: newer_jobs,
                }
                ok, msg = post_merge_gate.evaluate(
                    commit_inspector=lambda _s: None,
                    mode_raw="post-merge",
                    delivery_mode="apply",
                    repo="skmtmst/musubo",
                    sha=sha,
                    runs_fetcher=lambda _r, _wf, _s, _e, rs=ordered_runs: rs,
                    jobs_fetcher=lambda _r, rid, m=jobs_by_run: m[rid],
                )
                self.assertFalse(ok, f"{label}: older success must not override newer run ({msg})")
                self.assertIn("run #200", msg)

    def test_multiple_runs_newer_success_overrides_earlier_failure_or_skip(self):
        sha = "a" * 40
        for earlier_conclusion in ("failure", "skipped", "cancelled"):
            earlier_run = make_run(
                100,
                sha,
                status="completed",
                conclusion=earlier_conclusion,
                created_at="2026-12-05T05:00:00Z",
            )
            newer_pass_run = make_run(
                200,
                sha,
                status="completed",
                conclusion="success",
                created_at="2026-12-05T06:00:00Z",
            )
            jobs_by_run = {
                100: [make_behavior_job(101, status="completed", conclusion=earlier_conclusion)],
                200: [make_behavior_job(201, status="completed", conclusion="success")],
            }
            ok, msg = post_merge_gate.evaluate(
                commit_inspector=lambda _s: None,
                mode_raw="post-merge",
                delivery_mode="apply",
                repo="skmtmst/musubo",
                sha=sha,
                runs_fetcher=lambda _r, _wf, _s, _e, r1=earlier_run, r2=newer_pass_run: [r1, r2],
                jobs_fetcher=lambda _r, rid, m=jobs_by_run: m[rid],
            )
            self.assertTrue(ok, f"earlier={earlier_conclusion}: newer pass must allow deploy ({msg})")
            self.assertIn("run #200", msg)

    def test_multiple_run_attempts_selects_highest_attempt(self):
        sha = "a" * 40

        # Same run_id: attempt #1 passed, attempt #2 failed -> BLOCK.
        ok_fail, msg_fail = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=sha,
            runs_fetcher=lambda _r, _wf, _s, _e: [
                make_run(100, sha, status="completed", conclusion="failure", run_attempt=2)
            ],
            jobs_fetcher=lambda _r, _rid: [
                make_behavior_job(101, status="completed", conclusion="success", run_attempt=1),
                make_behavior_job(
                    102,
                    status="completed",
                    conclusion="failure",
                    run_attempt=2,
                    steps=full_behavior_steps("failure"),
                ),
            ],
        )
        self.assertFalse(ok_fail, msg_fail)
        self.assertIn("attempt #2", msg_fail)

        # Same run_id: attempt #1 passed, attempt #2 in_progress -> BLOCK.
        ok_running, msg_running = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=sha,
            runs_fetcher=lambda _r, _wf, _s, _e: [
                make_run(100, sha, status="in_progress", conclusion=None, run_attempt=2)
            ],
            jobs_fetcher=lambda _r, _rid: [
                make_behavior_job(101, status="completed", conclusion="success", run_attempt=1),
                make_behavior_job(102, status="in_progress", conclusion=None, run_attempt=2, steps=[]),
            ],
        )
        self.assertFalse(ok_running, msg_running)
        self.assertIn("attempt #2", msg_running)

        # Same run_id: attempt #1 failed, attempt #2 passed -> ALLOW.
        ok_retry_pass, msg_retry_pass = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=sha,
            runs_fetcher=lambda _r, _wf, _s, _e: [
                make_run(100, sha, status="completed", conclusion="success", run_attempt=2)
            ],
            jobs_fetcher=lambda _r, _rid: [
                make_behavior_job(
                    101,
                    status="completed",
                    conclusion="failure",
                    run_attempt=1,
                    steps=full_behavior_steps("failure"),
                ),
                make_behavior_job(102, status="completed", conclusion="success", run_attempt=2),
            ],
        )
        self.assertTrue(ok_retry_pass, msg_retry_pass)
        self.assertIn("attempt #2", msg_retry_pass)

        # Older run_id=100 was re-run later (run_attempt=2, run_started_at=06:30) and failed,
        # while run_id=200 (run_attempt=1, run_started_at=06:00) passed -> latest attempt (run #100 attempt #2) BLOCKS.
        rerun_older = make_run(
            100,
            sha,
            status="completed",
            conclusion="failure",
            run_attempt=2,
            created_at="2026-12-05T05:00:00Z",
            run_started_at="2026-12-05T06:30:00Z",
        )
        earlier_newer_id = make_run(
            200,
            sha,
            status="completed",
            conclusion="success",
            run_attempt=1,
            created_at="2026-12-05T06:00:00Z",
            run_started_at="2026-12-05T06:00:00Z",
        )
        ok_rerun_blocks, msg_rerun_blocks = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=sha,
            runs_fetcher=lambda _r, _wf, _s, _e: [earlier_newer_id, rerun_older],
            jobs_fetcher=lambda _r, rid: {
                100: [
                    make_behavior_job(
                        102,
                        status="completed",
                        conclusion="failure",
                        run_attempt=2,
                        steps=full_behavior_steps("failure"),
                    )
                ],
                200: [make_behavior_job(201, status="completed", conclusion="success", run_attempt=1)],
            }[rid],
        )
        self.assertFalse(ok_rerun_blocks, msg_rerun_blocks)
        self.assertIn("run #100 attempt #2", msg_rerun_blocks)

    def test_same_run_attempt_mismatch_or_missing_latest_attempt_job_blocks(self):
        sha = "a" * 40

        # Direct reproduction of REVIEW-352 #3 item 2:
        # Same run has attempt #2 in_progress/queued/completed, but returned jobs only have
        # attempt #1 passing -> must fail closed and report attempt #2 mismatch.
        for mode in ("post-merge", "affected"):
            for run_status, run_conclusion in (
                ("in_progress", None),
                ("queued", None),
                ("completed", "success"),
            ):
                received_attempts: list[int] = []

                def stale_jobs_fetcher(_r, _rid, attempt, *, log=received_attempts):
                    log.append(attempt)
                    return [
                        make_behavior_job(101, status="completed", conclusion="success", run_attempt=1)
                    ]

                ok, msg = post_merge_gate.evaluate(
                    commit_inspector=lambda _s: None,
                    mode_raw=mode,
                    delivery_mode="apply",
                    repo="skmtmst/musubo",
                    sha=sha,
                    runs_fetcher=lambda _r, _wf, _s, _e, st=run_status, c=run_conclusion: [
                        make_run(100, sha, status=st, conclusion=c, run_attempt=2)
                    ],
                    jobs_fetcher=stale_jobs_fetcher,
                )
                self.assertEqual(received_attempts, [2])
                self.assertFalse(
                    ok,
                    f"{mode}/{run_status}: stale attempt #1 pass must not satisfy attempt #2 ({msg})",
                )
                self.assertIn("run #100 attempt #2", msg)
                self.assertIn("attempt_mismatch", msg)

        # Latest attempt (#2) has no jobs yet (empty jobs list) -> must block.
        for run_status, run_conclusion in (("in_progress", None), ("completed", "success")):
            ok_empty, msg_empty = post_merge_gate.evaluate(
                commit_inspector=lambda _s: None,
                mode_raw="post-merge",
                delivery_mode="apply",
                repo="skmtmst/musubo",
                sha=sha,
                runs_fetcher=lambda _r, _wf, _s, _e, st=run_status, c=run_conclusion: [
                    make_run(100, sha, status=st, conclusion=c, run_attempt=2)
                ],
                jobs_fetcher=lambda _r, _rid, _att: [],
            )
            self.assertFalse(ok_empty, f"{run_status}: missing attempt #2 jobs must block ({msg_empty})")
            self.assertIn("run #100 attempt #2", msg_empty)

        # Reverse mismatch: run is attempt #1, returned job claims attempt #2 -> must block.
        ok_reverse, msg_reverse = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=sha,
            runs_fetcher=lambda _r, _wf, _s, _e: [
                make_run(100, sha, status="completed", conclusion="success", run_attempt=1)
            ],
            jobs_fetcher=lambda _r, _rid, _att: [
                make_behavior_job(102, status="completed", conclusion="success", run_attempt=2)
            ],
        )
        self.assertFalse(ok_reverse, msg_reverse)
        self.assertIn("run #100 attempt #1", msg_reverse)
        self.assertIn("attempt_mismatch", msg_reverse)

        # Missing or invalid job.run_attempt must NOT be defaulted to attempt #1.
        for bad_job_attempt in (None, 0, False, "invalid"):
            bad_job = make_behavior_job(101, status="completed", conclusion="success", run_attempt=1)
            bad_job["run_attempt"] = bad_job_attempt
            ok_bad_job, msg_bad_job = post_merge_gate.evaluate(
                commit_inspector=lambda _s: None,
                mode_raw="post-merge",
                delivery_mode="apply",
                repo="skmtmst/musubo",
                sha=sha,
                runs_fetcher=lambda _r, _wf, _s, _e: [
                    make_run(100, sha, status="completed", conclusion="success", run_attempt=1)
                ],
                jobs_fetcher=lambda _r, _rid, _att, j=bad_job: [j],
            )
            self.assertFalse(ok_bad_job, f"job.run_attempt={bad_job_attempt!r} must block ({msg_bad_job})")
            self.assertIn("attempt_mismatch", msg_bad_job)

        # Missing or invalid run.run_attempt must fail closed.
        for bad_run_attempt in (None, 0, False, "invalid"):
            bad_run = make_run(100, sha, status="completed", conclusion="success", run_attempt=1)
            bad_run["run_attempt"] = bad_run_attempt
            ok_bad_run, msg_bad_run = post_merge_gate.evaluate(
                commit_inspector=lambda _s: None,
                mode_raw="post-merge",
                delivery_mode="apply",
                repo="skmtmst/musubo",
                sha=sha,
                runs_fetcher=lambda _r, _wf, _s, _e, r=bad_run: [r],
                jobs_fetcher=lambda _r, _rid, _att=None: [
                    make_behavior_job(101, status="completed", conclusion="success", run_attempt=1)
                ],
            )
            self.assertFalse(ok_bad_run, f"run.run_attempt={bad_run_attempt!r} must block ({msg_bad_run})")
            self.assertIn("invalid_run_attempt", msg_bad_run)

        # Job carrying a different run_id must be ignored and block.
        foreign_job = make_behavior_job(101, status="completed", conclusion="success", run_attempt=2)
        foreign_job["run_id"] = 99
        ok_foreign, msg_foreign = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha=sha,
            runs_fetcher=lambda _r, _wf, _s, _e: [
                make_run(100, sha, status="completed", conclusion="success", run_attempt=2)
            ],
            jobs_fetcher=lambda _r, _rid, _att: [foreign_job],
        )
        self.assertFalse(ok_foreign, msg_foreign)

    def test_evaluate_fetches_latest_attempt_jobs_endpoint_via_default_fetcher(self):
        sha = "a" * 40
        called_paths: list[str] = []

        def fake_subprocess_run(cmd, **_kwargs):
            path = cmd[-1]
            called_paths.append(path)
            if "/actions/workflows/" in path:
                payload = {
                    "workflow_runs": [
                        make_run(100, sha, status="in_progress", conclusion=None, run_attempt=2)
                    ]
                }
            else:
                # Even if an API response somehow returned a stale attempt #1 job,
                # the gate must still block on attempt mismatch.
                payload = {
                    "jobs": [
                        make_behavior_job(101, status="completed", conclusion="success", run_attempt=1)
                    ]
                }
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=0,
                stdout=json.dumps(payload),
                stderr="",
            )

        with patch.object(post_merge_gate.subprocess, "run", side_effect=fake_subprocess_run):
            ok, msg = post_merge_gate.evaluate(
                commit_inspector=lambda _s: None,
                mode_raw="post-merge",
                delivery_mode="apply",
                repo="skmtmst/musubo",
                sha=sha,
            )

        self.assertFalse(ok, msg)
        self.assertIn("attempt_mismatch", msg)
        self.assertTrue(
            any("/actions/runs/100/attempts/2/jobs?per_page=100" in p for p in called_paths),
            f"expected /attempts/2/jobs call, got {called_paths}",
        )

    def test_dry_run_and_config_replay_remain_allowed(self):
        ok_dry, _ = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="dry-run",
            repo="skmtmst/musubo",
            sha="a" * 40,
            runs_fetcher=lambda _r, _wf, _s, _e: [],
            jobs_fetcher=lambda _r, _id: [],
        )
        self.assertTrue(ok_dry)
        ok_replay, _ = post_merge_gate.evaluate(
            commit_inspector=lambda _s: None,
            mode_raw="post-merge",
            delivery_mode="apply",
            repo="skmtmst/musubo",
            sha="a" * 40,
            worker_config_replay=True,
            runs_fetcher=lambda _r, _wf, _s, _e: [],
            jobs_fetcher=lambda _r, _id: [],
        )
        self.assertTrue(ok_replay)

    def test_fetch_workflow_runs_returns_empty_on_404_and_raises_on_500(self):
        not_found = subprocess.CompletedProcess(
            args=["gh", "api", "..."],
            returncode=1,
            stdout="",
            stderr="gh: Not Found (HTTP 404)",
        )
        with patch.object(post_merge_gate.subprocess, "run", return_value=not_found):
            self.assertEqual(
                post_merge_gate.fetch_workflow_runs("skmtmst/musubo", "v8-post-merge-guard.yml", "a" * 40),
                [],
            )

        server_err = subprocess.CompletedProcess(
            args=["gh", "api", "..."],
            returncode=1,
            stdout="",
            stderr="gh: Internal Server Error (HTTP 500)",
        )
        with patch.object(post_merge_gate.subprocess, "run", return_value=server_err):
            with self.assertRaises(subprocess.CalledProcessError):
                post_merge_gate.fetch_workflow_runs("skmtmst/musubo", "v8-post-merge-guard.yml", "a" * 40)

    def test_fetch_run_jobs_requests_attempt_endpoint_or_latest_filter(self):
        ok_proc = subprocess.CompletedProcess(
            args=["gh", "api", "..."],
            returncode=0,
            stdout='{"jobs": []}',
            stderr="",
        )
        with patch.object(post_merge_gate.subprocess, "run", return_value=ok_proc) as mocked:
            self.assertEqual(post_merge_gate.fetch_run_jobs("skmtmst/musubo", 12345, 2), [])
            called_cmd = mocked.call_args[0][0]
            self.assertEqual(
                called_cmd[-1],
                "/repos/skmtmst/musubo/actions/runs/12345/attempts/2/jobs?per_page=100",
            )

        with patch.object(post_merge_gate.subprocess, "run", return_value=ok_proc) as mocked:
            self.assertEqual(post_merge_gate.fetch_run_jobs("skmtmst/musubo", 12345), [])
            called_cmd = mocked.call_args[0][0]
            self.assertIn("filter=latest", called_cmd[-1])

        with self.assertRaises(ValueError):
            post_merge_gate.fetch_run_jobs("skmtmst/musubo", 12345, 0)

    def test_fetch_commit_pulls_returns_empty_on_404_and_raises_on_500(self):
        not_found = subprocess.CompletedProcess(
            args=["gh", "api", "..."],
            returncode=1,
            stdout="",
            stderr="gh: Not Found (HTTP 404)",
        )
        with patch.object(post_merge_gate.subprocess, "run", return_value=not_found):
            self.assertEqual(
                post_merge_gate.fetch_commit_pulls("skmtmst/musubo", "a" * 40),
                [],
            )

        server_err = subprocess.CompletedProcess(
            args=["gh", "api", "..."],
            returncode=1,
            stdout="",
            stderr="gh: Internal Server Error (HTTP 500)",
        )
        with patch.object(post_merge_gate.subprocess, "run", return_value=server_err):
            with self.assertRaises(subprocess.CalledProcessError):
                post_merge_gate.fetch_commit_pulls("skmtmst/musubo", "a" * 40)

    def test_full_mode_non_ui_commit_never_inherits_other_sha_pr_or_post_merge_pass(self):
        base_sha = "1" * 40
        ui_pr_head = "2" * 40
        ui_merge_sha = "3" * 40
        non_ui_pr_head = "4" * 40
        non_ui_merge_sha = "5" * 40
        other_sha = "9" * 40

        commits = {
            ui_merge_sha: {
                "sha": ui_merge_sha,
                "parents": [base_sha, ui_pr_head],
                "changed_files": ["apps/web/src/v8/friends/list.tsx"],
            },
            non_ui_merge_sha: {
                "sha": non_ui_merge_sha,
                "parents": [ui_merge_sha, non_ui_pr_head],
                "changed_files": ["docs/README.md", ".github/workflows/deploy-cloudflare-staging.yml"],
            },
        }
        pulls = {
            ui_merge_sha: [make_merged_pr(349, merge_commit_sha=ui_merge_sha, head_sha=ui_pr_head)],
            non_ui_merge_sha: [make_merged_pr(350, merge_commit_sha=non_ui_merge_sha, head_sha=non_ui_pr_head)],
        }

        non_ui_pr_job_variants = [
            (
                "pr_job_skipped",
                [
                    make_pr_gate_job(911),
                    make_behavior_job(
                        912,
                        name=post_merge_gate.PR_BEHAVIOR_JOB,
                        status="completed",
                        conclusion="skipped",
                        steps=[],
                    ),
                ],
            ),
            (
                "pr_required_steps_skipped",
                [
                    make_pr_gate_job(911),
                    make_behavior_job(
                        912,
                        name=post_merge_gate.PR_BEHAVIOR_JOB,
                        status="completed",
                        conclusion="success",
                        steps=full_behavior_steps("skipped"),
                    ),
                ],
            ),
            (
                "pr_behavior_job_absent",
                [make_pr_gate_job(911)],
            ),
        ]

        for variant_name, non_ui_pr_jobs in non_ui_pr_job_variants:
            for raw_mode in ("", None, "full"):
                inspected_commits: list[str] = []
                queried_pulls: list[str] = []

                def commit_insp(s, _log=inspected_commits):
                    _log.append(s)
                    return commits.get(s)

                def pulls_fetch(_r, s, _log=queried_pulls):
                    _log.append(s)
                    return pulls.get(s, [])

                # Parent `ui_merge_sha` passed BOTH full PR behavior guard AND post-merge
                # behavior guard, and another SHA also passed post-merge. Even if the
                # post-merge API query returns another SHA's passing run, `non_ui_merge_sha`
                # MUST BLOCK because its own PR skipped behavior guard and `non_ui_merge_sha`
                # itself has no passing post-merge behavior guard.
                def runs_only_other_shas(_r, wf, s, ev):
                    if wf == post_merge_gate.PR_GATE_WORKFLOW and ev == "pull_request":
                        if s == ui_pr_head:
                            return [make_run(900, ui_pr_head, event="pull_request")]
                        if s == non_ui_pr_head:
                            return [make_run(910, non_ui_pr_head, event="pull_request")]
                    if wf == post_merge_gate.POST_MERGE_WORKFLOW:
                        return [
                            make_run(920, ui_merge_sha, status="completed", conclusion="success"),
                            make_run(921, other_sha, status="completed", conclusion="success"),
                        ]
                    return []

                def jobs_only_other_shas(_r, rid, _att, _non_ui_jobs=non_ui_pr_jobs):
                    if rid == 900:
                        return [
                            make_pr_gate_job(901),
                            make_behavior_job(902, name=post_merge_gate.PR_BEHAVIOR_JOB),
                        ]
                    if rid == 910:
                        return _non_ui_jobs
                    if rid in (920, 921):
                        return [make_behavior_job(rid + 100, status="completed", conclusion="success")]
                    return []

                ok_block, msg_block = post_merge_gate.evaluate(
                    mode_raw=raw_mode,
                    delivery_mode="apply",
                    repo="skmtmst/musubo",
                    sha=non_ui_merge_sha,
                    runs_fetcher=runs_only_other_shas,
                    jobs_fetcher=jobs_only_other_shas,
                    pulls_fetcher=pulls_fetch,
                    commit_inspector=commit_insp,
                    diff_files_fetcher=lambda _a, _b: [],
                )
                self.assertFalse(
                    ok_block,
                    f"{variant_name}/{raw_mode!r}: must NOT inherit parent PR/post-merge pass ({msg_block})",
                )
                self.assertEqual(inspected_commits, [non_ui_merge_sha])
                self.assertEqual(queried_pulls, [non_ui_merge_sha])
                self.assertIn(non_ui_merge_sha[:10], msg_block)

                # Target SHA's own post-merge behavior guard failed/in_progress/skipped -> BLOCK
                for bad_label, bad_status, bad_conclusion, bad_steps in (
                    ("failed", "completed", "failure", full_behavior_steps("failure")),
                    ("cancelled", "completed", "cancelled", full_behavior_steps("cancelled")),
                    ("in_progress", "in_progress", None, []),
                    ("skipped", "completed", "skipped", []),
                ):
                    def runs_target_bad(_r, wf, s, ev, st=bad_status, c=bad_conclusion):
                        if wf == post_merge_gate.POST_MERGE_WORKFLOW and s == non_ui_merge_sha:
                            return [
                                make_run(920, ui_merge_sha, status="completed", conclusion="success"),
                                make_run(930, non_ui_merge_sha, status=st, conclusion=c),
                            ]
                        return runs_only_other_shas(_r, wf, s, ev)

                    def jobs_target_bad(_r, rid, att, st=bad_status, c=bad_conclusion, sp=bad_steps):
                        if rid == 930:
                            return [make_behavior_job(931, status=st, conclusion=c, steps=sp)]
                        return jobs_only_other_shas(_r, rid, att)

                    ok_bad, msg_bad = post_merge_gate.evaluate(
                        mode_raw=raw_mode,
                        delivery_mode="apply",
                        repo="skmtmst/musubo",
                        sha=non_ui_merge_sha,
                        runs_fetcher=runs_target_bad,
                        jobs_fetcher=jobs_target_bad,
                        pulls_fetcher=lambda _r, s: pulls.get(s, []),
                        commit_inspector=lambda s: commits.get(s),
                        diff_files_fetcher=lambda _a, _b: [],
                    )
                    self.assertFalse(
                        ok_bad,
                        f"{variant_name}/{raw_mode!r}/{bad_label}: target SHA non-pass must block ({msg_bad})",
                    )

                # Once target SHA (`non_ui_merge_sha`) ITSELF passes post-merge behavior guard -> ALLOW.
                def runs_target_pass(_r, wf, s, ev):
                    if wf == post_merge_gate.POST_MERGE_WORKFLOW and s == non_ui_merge_sha:
                        return [make_run(940, non_ui_merge_sha, status="completed", conclusion="success")]
                    return runs_only_other_shas(_r, wf, s, ev)

                def jobs_target_pass(_r, rid, att):
                    if rid == 940:
                        return [make_behavior_job(941, status="completed", conclusion="success")]
                    return jobs_only_other_shas(_r, rid, att)

                ok_allow, msg_allow = post_merge_gate.evaluate(
                    mode_raw=raw_mode,
                    delivery_mode="apply",
                    repo="skmtmst/musubo",
                    sha=non_ui_merge_sha,
                    runs_fetcher=runs_target_pass,
                    jobs_fetcher=jobs_target_pass,
                    pulls_fetcher=lambda _r, s: pulls.get(s, []),
                    commit_inspector=lambda s: commits.get(s),
                    diff_files_fetcher=lambda _a, _b: [],
                )
                self.assertTrue(
                    ok_allow,
                    f"{variant_name}/{raw_mode!r}: target SHA own post-merge pass must allow ({msg_allow})",
                )
                self.assertIn("run #940", msg_allow)


class WorkflowWiringTest(unittest.TestCase):
    def test_workflows_wire_single_variable_switch_and_target_sha_staging_gate(self):
        pr_gate = yaml.safe_load((ROOT / ".github/workflows/required-pr-gate.yml").read_text())
        post_merge = yaml.safe_load((ROOT / ".github/workflows/v8-post-merge-guard.yml").read_text())
        staging = yaml.safe_load((ROOT / ".github/workflows/deploy-cloudflare-staging.yml").read_text())
        backlog = yaml.safe_load((ROOT / ".github/workflows/v8-backlog-report.yml").read_text())

        changes = pr_gate["jobs"]["changes"]
        heavy_step = next(s for s in changes["steps"] if s.get("id") == "heavy_scope")
        self.assertEqual(heavy_step["env"]["V8_HEAVY_GUARD_MODE"], "${{ vars.V8_HEAVY_GUARD_MODE }}")
        self.assertIn("select-affected-v8-guards.py", heavy_step["run"])

        policy_step = next(s for s in changes["steps"] if s.get("name") == "Verify V8 guard policy for every PR")
        self.assertIn("test-v8-guard-registry.py", policy_step["run"])

        # Post-merge workflow runs on push when V8_HEAVY_GUARD_MODE == 'post-merge'.
        self.assertIn("codex/development", post_merge[True]["push"]["branches"])
        for job_id in ("v8-behavior-guard", "v8-screen-guard"):
            self.assertIn("vars.V8_HEAVY_GUARD_MODE == 'post-merge'", post_merge["jobs"][job_id]["if"])
        self.assertEqual(
            post_merge["jobs"]["v8-behavior-guard"]["name"],
            post_merge_gate.POST_MERGE_BEHAVIOR_JOB,
        )
        # The stable checks now aggregate eight individually observable shard jobs.
        # Legacy run proof still checks REQUIRED_FULL_BEHAVIOR_STEPS; new runs must
        # carry full coverage markers and all eight matching-attempt worker jobs.
        for wf_name, workflow in (("required-pr-gate.yml", pr_gate), ("v8-post-merge-guard.yml", post_merge)):
            job = workflow["jobs"]["v8-behavior-guard"]
            step_names = {s.get("name") for s in job["steps"]}
            self.assertIn(post_merge_gate.FULL_SHARD_STEP, step_names)
            self.assertIn("Require all behavior shards", step_names)
            for number in range(1, 9):
                self.assertIn(f"v8-behavior-shard-{number}", job["needs"])

        # Backlog reporter subscribes to V8 post-merge guard so screen guard stays report-only & recorded.
        self.assertIn("V8 post-merge guard", backlog[True]["workflow_run"]["workflows"])

        # Staging deploy wires V8_HEAVY_GUARD_MODE, fetch-depth: 0, and pull-requests: read
        # so full mode verifies PR provenance (blocking variable-flip bypasses) and dry-run previews the gate.
        self.assertEqual(staging["permissions"].get("actions"), "read")
        self.assertEqual(staging["permissions"].get("pull-requests"), "read")
        deploy_steps = staging["jobs"]["deploy"]["steps"]
        checkout_step = next(s for s in deploy_steps if str(s.get("uses", "")).startswith("actions/checkout@"))
        self.assertEqual((checkout_step.get("with") or {}).get("fetch-depth"), 0)
        gate_step = next(
            s for s in deploy_steps if s.get("name") == "Require V8 behavior guard pass before staging apply"
        )
        self.assertEqual(gate_step["env"]["V8_HEAVY_GUARD_MODE"], "${{ vars.V8_HEAVY_GUARD_MODE }}")
        self.assertIn("check-post-merge-guard.py", gate_step["run"])
        preview_step = next(
            s for s in deploy_steps if s.get("name") == "Preview V8 behavior guard gate before staging (dry-run)"
        )
        self.assertEqual(preview_step["env"]["V8_HEAVY_GUARD_MODE"], "${{ vars.V8_HEAVY_GUARD_MODE }}")
        self.assertIn("check-post-merge-guard.py --preview", preview_step["run"])
        names = [s.get("name", "") for s in deploy_steps]
        self.assertLess(
            names.index("Require V8 behavior guard pass before staging apply"),
            names.index("Acquire the shared staging lock"),
        )
        self.assertLess(
            names.index("Preview V8 behavior guard gate before staging (dry-run)"),
            names.index("Acquire the shared staging lock"),
        )


if __name__ == "__main__":
    unittest.main()
