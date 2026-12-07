#!/usr/bin/env python3
"""Ensure every `apps/web/scripts/v8-guard/*.test.mjs` is either executed by a real
test-runner command in a CI workflow or explicitly listed with a reason in
`.github/scripts/v8-guard-unregistered.json`.

Workflow scanning parses YAML steps and shell commands (ignoring YAML comments, shell
comments, non-test commands such as `echo`, and disabled `if: false` steps/jobs) so
that leaving a filename only in a comment fails the check.
"""
from __future__ import annotations

import json
import re
import shlex
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
GUARD_DIR = ROOT / "apps/web/scripts/v8-guard"
UNREGISTERED_MANIFEST = ROOT / ".github/scripts/v8-guard-unregistered.json"
GUARD_WORKFLOWS = (
    ROOT / ".github/workflows/required-pr-gate.yml",
    ROOT / ".github/workflows/v8-nightly-guard.yml",
    ROOT / ".github/workflows/v8-post-merge-guard.yml",
)
VALID_STATUSES = {
    "deferred-timeout",
    "deferred-failing",
    "unverified-esbuild-fixture",
    "unverified-server-guard",
    "unverified-standalone-browser",
    "unverified-unit",
}

GUARD_TEST_PATH_RE = re.compile(r"^apps/web/scripts/v8-guard/[\w.-]+\.test\.mjs$")
ENV_ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
HEREDOC_START_RE = re.compile(r"<<-?\s*['\"]?([A-Za-z_][A-Za-z0-9_]*)['\"]?")
BROWSER_HOST_SCRIPTS = {
    "apps/web/scripts/v8-guard/browser-host.mjs",
}
COMMAND_SEPARATORS = {";", "&&", "||", "|", "&", "\n"}


def discover_guard_tests(root: Path = ROOT) -> set[str]:
    guard_dir = root / "apps/web/scripts/v8-guard"
    return {
        f"apps/web/scripts/v8-guard/{path.name}"
        for path in sorted(guard_dir.glob("*.test.mjs"))
    }


def _is_explicitly_disabled(condition: object) -> bool:
    if condition is False:
        return True
    if isinstance(condition, str):
        normalized = re.sub(r"\s+", " ", condition.strip()).lower()
        return normalized in {"false", "${{ false }}"}
    return False


def _strip_heredoc_bodies(script: str) -> str:
    """Remove heredoc body lines so embedded Python/JS does not confuse shell tokenization."""
    out: list[str] = []
    pending_delimiters: list[str] = []
    for raw_line in script.splitlines():
        if pending_delimiters:
            if raw_line.strip() == pending_delimiters[0]:
                pending_delimiters.pop(0)
            continue
        out.append(raw_line)
        # Skip comment-only lines when scanning for heredoc openers.
        if raw_line.lstrip().startswith("#"):
            continue
        for match in HEREDOC_START_RE.finditer(raw_line):
            pending_delimiters.append(match.group(1))
    return "\n".join(out)


def _split_shell_commands(script: str) -> list[list[str]]:
    """Tokenize a shell script into simple commands while discarding `#` comments."""
    cleaned = _strip_heredoc_bodies(script)
    # Join shell backslash line continuations before tokenizing.
    cleaned = re.sub(r"\\\r?\n", " ", cleaned)

    lexer = shlex.shlex(cleaned, posix=True, punctuation_chars=";&|\n")
    lexer.whitespace_split = True
    lexer.whitespace = " \t\r"
    lexer.commenters = "#"

    commands: list[list[str]] = []
    current: list[str] = []

    def flush() -> None:
        if current:
            commands.append(list(current))
            current.clear()

    try:
        for token in lexer:
            if token in COMMAND_SEPARATORS or (token and set(token) <= {"\n", ";", "&", "|"}):
                flush()
                continue
            current.append(token)
    except ValueError:
        # Fallback to per-line tokenization if an unrelated inline snippet has
        # non-POSIX quoting (e.g. complex awk/jq/node -e one-liners).
        commands.clear()
        current.clear()
        for line in cleaned.splitlines():
            stripped = line.lstrip()
            if not stripped or stripped.startswith("#"):
                continue
            try:
                line_lexer = shlex.shlex(line, posix=True, punctuation_chars=";&|")
                line_lexer.whitespace_split = True
                line_lexer.commenters = "#"
                for token in line_lexer:
                    if token in COMMAND_SEPARATORS or (token and set(token) <= {";", "&", "|"}):
                        flush()
                    else:
                        current.append(token)
                flush()
            except ValueError:
                current.clear()
                continue
    flush()
    return commands


def _extract_tests_from_command(tokens: list[str]) -> set[str]:
    """Return v8-guard test paths executed by a single simple shell command.

    Recognizes real test runner invocations such as:
      - `node --test [flags...] apps/web/scripts/v8-guard/<file>.test.mjs ...`
      - `node apps/web/scripts/v8-guard/browser-host.mjs --test [flags...] <file>.test.mjs ...`
    Ignores comments, `echo`, `node -e`, and any non-test commands.
    """
    idx = 0
    while idx < len(tokens) and ENV_ASSIGN_RE.match(tokens[idx]):
        idx += 1
    if idx < len(tokens) and tokens[idx] == "env":
        idx += 1
        while idx < len(tokens) and (tokens[idx].startswith("-") or ENV_ASSIGN_RE.match(tokens[idx])):
            idx += 1
    if idx >= len(tokens):
        return set()

    exe = Path(tokens[idx]).name
    if exe != "node":
        return set()
    args = tokens[idx + 1 :]
    if not args:
        return set()

    # Walk arguments up to `--test`; reject `-e`/`--eval`/`-p`/`--print` or
    # arbitrary non-browser-host scripts before `--test`.
    test_flag_index: int | None = None
    for i, arg in enumerate(args):
        if arg == "--test":
            test_flag_index = i
            break
        if arg in {"-e", "--eval", "-p", "--print"}:
            return set()
        if arg.startswith("-"):
            continue
        normalized_script = arg.removeprefix("./")
        if normalized_script in BROWSER_HOST_SCRIPTS:
            continue
        return set()

    if test_flag_index is None:
        return set()

    found: set[str] = set()
    for arg in args[test_flag_index + 1 :]:
        if arg.startswith("-"):
            continue
        normalized = arg.removeprefix("./")
        if GUARD_TEST_PATH_RE.match(normalized):
            found.add(normalized)
    return found


def extract_executed_tests_from_workflow_text(text: str) -> set[str]:
    """Parse a workflow YAML document and collect v8-guard tests executed in `run:` steps."""
    document = yaml.safe_load(text)
    if not isinstance(document, dict):
        return set()
    jobs = document.get("jobs")
    if not isinstance(jobs, dict):
        return set()

    found: set[str] = set()
    for job in jobs.values():
        if not isinstance(job, dict) or _is_explicitly_disabled(job.get("if")):
            continue
        steps = job.get("steps")
        if not isinstance(steps, list):
            continue
        for step in steps:
            if not isinstance(step, dict) or _is_explicitly_disabled(step.get("if")):
                continue
            run_script = step.get("run")
            if not isinstance(run_script, str) or not run_script.strip():
                continue
            for cmd in _split_shell_commands(run_script):
                found.update(_extract_tests_from_command(cmd))
    return found


def collect_registered_tests(workflows: tuple[Path, ...] = GUARD_WORKFLOWS) -> set[str]:
    found: set[str] = set()
    pending = list(workflows)
    visited: set[Path] = set()
    while pending:
        workflow = pending.pop()
        if workflow in visited:
            continue
        visited.add(workflow)
        text = workflow.read_text(encoding="utf-8")
        found.update(extract_executed_tests_from_workflow_text(text))
        # Follow executable local reusable-workflow calls, never a filename in a
        # comment or a disabled caller. The callee is part of this same revision.
        jobs = (yaml.safe_load(text) or {}).get("jobs", {})
        for job in jobs.values():
            if not isinstance(job, dict) or _is_explicitly_disabled(job.get("if")):
                continue
            callee = job.get("uses", "")
            if isinstance(callee, str) and callee.startswith("./.github/workflows/"):
                base = workflow.parent.parent.parent.resolve()
                target = (base / callee[2:]).resolve()
                if target.is_relative_to(base / ".github/workflows") and target.is_file():
                    pending.append(target)
    return found


def load_unregistered_entries(manifest_path: Path = UNREGISTERED_MANIFEST) -> list[dict]:
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    entries = data.get("entries")
    if not isinstance(entries, list):
        raise ValueError("v8-guard-unregistered.json must contain an 'entries' list")
    return entries


def validate_registry(
    *,
    disk_tests: set[str],
    registered_tests: set[str],
    unregistered_entries: list[dict],
) -> list[str]:
    errors: list[str] = []

    seen_unregistered: set[str] = set()
    for entry in unregistered_entries:
        path = entry.get("path")
        status = entry.get("status")
        disposition = (entry.get("disposition") or "").strip()
        reason = (entry.get("reason") or "").strip()
        if not isinstance(path, str) or not path.startswith("apps/web/scripts/v8-guard/"):
            errors.append(f"invalid unregistered entry path: {path!r}")
            continue
        if path in seen_unregistered:
            errors.append(f"duplicate unregistered entry: {path}")
        seen_unregistered.add(path)
        if status not in VALID_STATUSES:
            errors.append(f"{path}: invalid status {status!r}")
        if not disposition:
            errors.append(f"{path}: missing disposition")
        if not reason:
            errors.append(f"{path}: missing reason")

    untracked = sorted(disk_tests - (registered_tests | seen_unregistered))
    if untracked:
        errors.append(
            "newly added or untracked v8-guard tests missing from both CI workflows and "
            f"v8-guard-unregistered.json: {', '.join(untracked)}"
        )

    overlap = sorted(registered_tests & seen_unregistered)
    if overlap:
        errors.append(
            "tests registered in CI workflows must be removed from v8-guard-unregistered.json: "
            f"{', '.join(overlap)}"
        )

    stale_unregistered = sorted(seen_unregistered - disk_tests)
    if stale_unregistered:
        errors.append(
            "v8-guard-unregistered.json lists non-existent files: "
            f"{', '.join(stale_unregistered)}"
        )

    stale_registered = sorted(registered_tests - disk_tests)
    if stale_registered:
        errors.append(
            "CI workflows reference non-existent v8-guard tests: "
            f"{', '.join(stale_registered)}"
        )

    return errors


class V8GuardRegistryTest(unittest.TestCase):
    def test_only_reachable_enabled_reusable_workflows_register_tests(self):
        import tempfile
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            folder = root / '.github/workflows'
            folder.mkdir(parents=True)
            callee = folder / 'callee.yml'
            callee.write_text("jobs:\n  check:\n    steps:\n      - run: node --test apps/web/scripts/v8-guard/example.test.mjs\n")
            caller = folder / 'caller.yml'
            for condition, expected in [('', {'apps/web/scripts/v8-guard/example.test.mjs'}), ('    if: false\n', set())]:
                caller.write_text("jobs:\n  call:\n"+condition+"    uses: ./.github/workflows/callee.yml\n")
                self.assertEqual(collect_registered_tests((caller,)), expected)
            caller.write_text("jobs:\n  unused:\n    steps:\n      - run: echo 'callee.yml'\n")
            self.assertEqual(collect_registered_tests((caller,)), set())

    def test_all_v8_guard_tests_are_accounted_for_in_ci_or_reasoned_manifest(self):
        disk_tests = discover_guard_tests(ROOT)
        registered = collect_registered_tests(GUARD_WORKFLOWS)
        entries = load_unregistered_entries(UNREGISTERED_MANIFEST)
        errors = validate_registry(
            disk_tests=disk_tests,
            registered_tests=registered,
            unregistered_entries=entries,
        )
        self.assertEqual(errors, [], "\n".join(errors))
        self.assertGreaterEqual(len(disk_tests), 107)

    def test_deferred_two_tests_have_explicit_handling_until_registered(self):
        registered = collect_registered_tests(GUARD_WORKFLOWS)
        entries = {e["path"]: e for e in load_unregistered_entries(UNREGISTERED_MANIFEST)}
        for rel_path, expected_status in (
            ("apps/web/scripts/v8-guard/style-choice-video-layout.test.mjs", "deferred-timeout"),
            ("apps/web/scripts/v8-guard/setup-chip-navigation.test.mjs", "deferred-failing"),
        ):
            if rel_path in registered:
                continue
            self.assertIn(rel_path, entries, rel_path)
            self.assertEqual(entries[rel_path]["status"], expected_status)
            self.assertIn("保留", entries[rel_path]["disposition"])

    def test_untracked_new_test_is_detected_immediately(self):
        disk_tests = discover_guard_tests(ROOT) | {
            "apps/web/scripts/v8-guard/untracked-new-guard.test.mjs"
        }
        registered = collect_registered_tests(GUARD_WORKFLOWS)
        entries = load_unregistered_entries(UNREGISTERED_MANIFEST)
        errors = validate_registry(
            disk_tests=disk_tests,
            registered_tests=registered,
            unregistered_entries=entries,
        )
        self.assertTrue(
            any("untracked-new-guard.test.mjs" in err for err in errors),
            f"expected untracked test to be caught, got: {errors}",
        )

    def test_double_listing_registered_test_in_unregistered_manifest_is_rejected(self):
        disk_tests = discover_guard_tests(ROOT)
        registered = collect_registered_tests(GUARD_WORKFLOWS)
        sample_registered = sorted(registered)[0]
        entries = load_unregistered_entries(UNREGISTERED_MANIFEST) + [
            {
                "path": sample_registered,
                "status": "unverified-unit",
                "disposition": "test",
                "reason": "duplicate entry should fail",
            }
        ]
        errors = validate_registry(
            disk_tests=disk_tests,
            registered_tests=registered,
            unregistered_entries=entries,
        )
        self.assertTrue(any(sample_registered in err for err in errors), errors)

    def test_comment_only_or_non_executing_reference_fails_registry_check(self):
        synthetic_workflow = """
name: Synthetic guard
# apps/web/scripts/v8-guard/yaml-comment-only.test.mjs
on: workflow_dispatch
jobs:
  guard:
    runs-on: ubuntu-latest
    steps:
      - name: apps/web/scripts/v8-guard/step-name-only.test.mjs
        run: |
          # node apps/web/scripts/v8-guard/browser-host.mjs --test --test-concurrency=1 apps/web/scripts/v8-guard/shell-comment-only.test.mjs
          echo apps/web/scripts/v8-guard/echo-only.test.mjs
          node -e "console.log('apps/web/scripts/v8-guard/eval-only.test.mjs')"
          node --test apps/web/scripts/v8-guard/actually-run.test.mjs # apps/web/scripts/v8-guard/inline-comment-only.test.mjs

          V8_GUARD_BASE=http://127.0.0.1:4310 node apps/web/scripts/v8-guard/browser-host.mjs --test --test-concurrency=1 \\
            apps/web/scripts/v8-guard/multiline-run.test.mjs
      - name: Disabled step
        if: false
        run: node --test apps/web/scripts/v8-guard/disabled-step.test.mjs
"""
        extracted = extract_executed_tests_from_workflow_text(synthetic_workflow)
        self.assertEqual(
            extracted,
            {
                "apps/web/scripts/v8-guard/actually-run.test.mjs",
                "apps/web/scripts/v8-guard/multiline-run.test.mjs",
            },
        )

        # Replacing a real test execution line with a comment must fail validate_registry.
        disk_tests = {
            "apps/web/scripts/v8-guard/actually-run.test.mjs",
            "apps/web/scripts/v8-guard/multiline-run.test.mjs",
            "apps/web/scripts/v8-guard/shell-comment-only.test.mjs",
        }
        errors = validate_registry(
            disk_tests=disk_tests,
            registered_tests=extracted,
            unregistered_entries=[],
        )
        self.assertTrue(
            any("shell-comment-only.test.mjs" in err for err in errors),
            f"comment-only test must fail registry validation, got: {errors}",
        )

    def test_commenting_out_existing_nightly_test_causes_registry_failure(self):
        target = "apps/web/scripts/v8-guard/account-edit-disclosure.test.mjs"
        registered_without_target: set[str] = set()
        for workflow in GUARD_WORKFLOWS:
            text = workflow.read_text(encoding="utf-8")
            # Remove the test from the real invocation and leave it only as a comment.
            mutated = text.replace(f" {target}", f"\n          # {target}")
            registered_without_target.update(extract_executed_tests_from_workflow_text(mutated))
        self.assertNotIn(target, registered_without_target)
        errors = validate_registry(
            disk_tests=discover_guard_tests(ROOT),
            registered_tests=registered_without_target,
            unregistered_entries=load_unregistered_entries(UNREGISTERED_MANIFEST),
        )
        self.assertTrue(
            any(target in err for err in errors),
            f"commenting out {target} must fail validation, got: {errors}",
        )


if __name__ == "__main__":
    unittest.main()
