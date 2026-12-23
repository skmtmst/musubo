#!/usr/bin/env python3
"""合格済みの同じ中身の版だけを、見比べの基準に選ぶことを確かめる。"""
import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("resolver", ROOT / ".github/scripts/resolve-comparison-base.py")
resolver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resolver)

RESOLVED = "${{ steps.comparison_base.outputs.sha }}"
SHARED = "${{ needs.changes.outputs.comparison_base }}"
PR_BASE = "${{ github.event.pull_request.base.sha }}"


class ResolveComparisonBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "ci-local@example.invalid")
        self.git("config", "user.name", "CI Local")
        self.commit("a.txt", "start")
        self.git("checkout", "-qb", "development")
        self.older = self.commit("a.txt", "older release")
        self.release = self.commit("a.txt", "release")
        self.git("update-ref", "refs/remotes/origin/codex/development", self.release)
        self.git("checkout", "-q", "main")
        self.base = self.commit("b.txt", "main only")

    def git(self, *args):
        return subprocess.run(["git", "-C", self.tmp.name, *args], check=True,
                              capture_output=True, text=True).stdout.strip()

    def commit(self, name, text):
        Path(self.tmp.name, name).write_text(text + "\n")
        self.git("add", ".")
        self.git("commit", "-qm", text)
        return self.git("rev-parse", "HEAD")

    def align(self, source):
        head = self.git("commit-tree", f"{source}^{{tree}}", "-p", self.base, "-p", source, "-m", "align")
        self.git("checkout", "-q", "--detach", head)
        return head

    def resolve(self, head, state="passed", base_ref="main", inspector=None):
        self.asked = []

        def inspect(*, repo, sha):
            self.asked.append(sha)
            return state, "detail"

        return resolver.resolve(self.tmp.name, "o/r", self.base, head, base_ref, inspector or inspect)[0]

    def test_uses_the_identical_passed_commit(self):
        self.assertEqual(self.resolve(self.align(self.release)), self.release)
        self.assertEqual(self.asked, [self.release])

    def test_checks_the_guard_of_the_commit_that_is_really_identical(self):
        self.assertEqual(self.resolve(self.align(self.older)), self.older)
        self.assertEqual(self.asked, [self.older])

    def test_one_changed_character_keeps_the_pr_base(self):
        self.align(self.release)
        head = self.commit("a.txt", "releasE")
        self.assertEqual(self.resolve(head), self.base)
        merged = self.git("commit-tree", f"{head}^{{tree}}", "-p", self.base, "-p", self.release, "-m", "edited")
        self.git("checkout", "-q", "--detach", merged)
        self.assertEqual(self.resolve(merged), self.base)
        self.assertEqual(self.asked, [])

    def test_keeps_the_pr_base_when_the_checked_out_content_differs(self):
        head = self.align(self.release)
        self.commit("c.txt", "main moved after the PR was made")
        self.assertEqual(self.resolve(head), self.base)

    def test_keeps_the_pr_base_unless_the_guard_passed(self):
        head = self.align(self.release)
        for state in ("in_progress", "failed", "skipped", "missing"):
            self.assertEqual(self.resolve(head, state), self.base, state)

    def test_keeps_the_pr_base_when_the_guard_cannot_be_read(self):
        def broken(**_):
            raise subprocess.CalledProcessError(1, "gh")
        self.assertEqual(self.resolve(self.align(self.release), inspector=broken), self.base)

    def test_ignores_commits_that_never_led_development(self):
        self.git("checkout", "-q", "-b", "other", self.older)
        other = self.commit("a.txt", "unmerged work")
        self.assertEqual(self.resolve(self.align(other)), self.base)

    def test_other_pull_requests_keep_their_base(self):
        head = self.align(self.release)
        self.assertEqual(self.resolve(head, base_ref="codex/development"), self.base)
        self.assertEqual(self.asked, [])


class WorkflowWiring(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.jobs = yaml.safe_load((ROOT / ".github/workflows/required-pr-gate.yml").read_text())["jobs"]

    def step(self, job, name):
        return next(s for s in self.jobs[job]["steps"] if s.get("name") == name)

    def test_only_the_approved_checks_use_the_resolved_base(self):
        used = {(job, step.get("name")) for job, body in self.jobs.items() for step in body.get("steps", [])
                if {RESOLVED, SHARED} & set((step.get("env") or {}).values())}
        self.assertEqual(used, {
            ("changes", "Protect command-center owned documents"),
            ("changes", "Require a release-log entry"),
            ("repository-checks", "Guard shared pattern ownership"),
            ("repository-checks", "Guard newly added source visual contracts"),
            ("v8-behavior-prepare", "Build the base admin against the same mock API"),
        })

    def test_the_test_scope_is_still_chosen_from_the_pull_request(self):
        for job, name in [("changes", "Select the required test scope"), ("changes", "Classify heavy V8 guard scope"),
                          ("changes", "Reject whitespace errors in the PR diff"),
                          ("v8-behavior-prepare", "Decide whether to run the screen guard")]:
            self.assertEqual(self.step(job, name)["env"]["BASE_SHA"], PR_BASE, name)


if __name__ == "__main__":
    unittest.main()
