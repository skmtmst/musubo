#!/usr/bin/env python3
"""Require a real passing V8 behavior guard run on the target SHA before staging apply.

Policy (independent of variable flipping from `post-merge`/`affected` back to `full`):
- `post-merge` and `affected`: staging `apply` (except config replay) first checks via
  GitHub API that `.github/workflows/v8-post-merge-guard.yml` ran on the EXACT target
  commit SHA and that the latest attempt (considering `run_started_at`/`created_at`,
  run `id`, and `run_attempt`) of the `V8 behavior guard (post-merge)` job ONLY has:
  - jobs fetched from `/actions/runs/{run_id}/attempts/{run_attempt}/jobs`
  - job `run_attempt` strictly equal to the latest run's `run_attempt` (fail closed if
    missing, invalid, or mismatched with an older attempt's job)
  - `status == 'completed'`
  - `conclusion == 'success'`
  - all required full-suite behavior steps `completed` + `success`
- While ALL post-merge runs are pending first attempts, or no run record exists, staging may instead
  accept `pr_full_passed` for the target commit ONLY if ALL files match the PR head.
  Failed/cancelled/timed-out/skipped jobs, mismatched attempts, partial PR suites,
  unavailable history/diffs/API results remain blocked. Post-merge checks keep running.
- Unset or `full` (default): does NOT blindly bypass the gate based on the current
  variable alone, and NEVER walks back to an earlier commit or substitutes another
  SHA's PR/post-merge pass. Instead, inspects ONLY `target_sha`'s own PR provenance:
  - Resolves `target_sha` directly (fail closed if git history/parents cannot be resolved).
  - Verifies whether `target_sha` itself was merged via a PR into `codex/development`
    whose UI files match the PR head commit and whose latest `required-pr-gate.yml`
    (`pull_request`) attempt completed `required-pr-gate` with `success` AND ran the FULL
    `V8 behavior guard` (all `REQUIRED_FULL_BEHAVIOR_STEPS` `completed` + `success`, with
    strict `run_attempt` matching).
  - If proven (`pr_full_passed`): preserves existing `full`-mode deploy behavior without
    requiring `v8-post-merge-guard.yml`.
  - If `target_sha`'s own PR skipped or only partially ran `V8 behavior guard` (including
    PRs merged under `post-merge`/`affected` and non-UI PRs where `V8 behavior guard` was
    skipped), OR if provenance cannot be verified (missing PR, direct push, diverged UI
    merge, missing/unverifiable PR run, attempt mismatch, shallow git history):
    REQUIRES `V8 behavior guard (post-merge)` to have passed on the EXACT `target_sha`
    (latest attempt) even while `V8_HEAVY_GUARD_MODE=full`. Another SHA's PR or post-merge
    pass is NEVER accepted as a substitute.
- Failures in `V8 screen guard post-merge (...)` remain report-only and do NOT block deploy.
- Any other mode value: fail closed.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import inspect
import json
import os
from pathlib import Path
import re
import subprocess
import sys

POST_MERGE_WORKFLOW = "v8-post-merge-guard.yml"
POST_MERGE_BEHAVIOR_JOB = "V8 behavior guard (post-merge)"
PR_GATE_WORKFLOW = "required-pr-gate.yml"
PR_BEHAVIOR_JOB = "V8 behavior guard"
PR_GATE_SUMMARY_JOB = "required-pr-gate"
TARGET_BRANCH = "codex/development"
VALID_MODES: tuple[str, ...] = ("full", "affected", "post-merge")

UI_GUARD_PATTERN = re.compile(
    r"^(apps/web/|packages/shared/|scripts/visual-qa/|pnpm-lock\.yaml$)"
)
SHA_PATTERN = re.compile(r"^[0-9a-f]{40}$")

REQUIRED_FULL_BEHAVIOR_STEPS: tuple[str, ...] = (
    "No permission copy flashes during navigation",
    "Behavior and mixed V8 browser fixtures",
    "List row rules",
)


def _gh_api_json(path: str, *, allow_not_found: bool = False):
    result = subprocess.run(
        ["gh", "api", path],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        if allow_not_found and "HTTP 404" in result.stderr:
            return None
        raise subprocess.CalledProcessError(
            result.returncode,
            result.args,
            output=result.stdout,
            stderr=result.stderr,
        )
    return json.loads(result.stdout)


def fetch_workflow_runs(
    repo: str, workflow_file: str, sha: str, event: str | None = None
) -> list[dict]:
    query = f"head_sha={sha}&per_page=100"
    if event:
        query += f"&event={event}"
    payload = _gh_api_json(
        f"/repos/{repo}/actions/workflows/{workflow_file}/runs?{query}",
        allow_not_found=True,
    )
    if not isinstance(payload, dict):
        return []
    return payload.get("workflow_runs", [])


def fetch_commit_pulls(repo: str, sha: str) -> list[dict]:
    payload = _gh_api_json(
        f"/repos/{repo}/commits/{sha}/pulls?per_page=100",
        allow_not_found=True,
    )
    if not isinstance(payload, list):
        return []
    return payload


def _parse_positive_int(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value >= 1 else None
    if isinstance(value, str) and value.strip().isdigit():
        parsed = int(value.strip())
        return parsed if parsed >= 1 else None
    return None


def _format_attempt_label(value: object) -> str:
    parsed = _parse_positive_int(value)
    return f"#{parsed}" if parsed is not None else "#unknown"


def fetch_run_jobs(
    repo: str, run_id: int, run_attempt: int | None = None
) -> list[dict]:
    parsed_run_id = _parse_positive_int(run_id)
    if parsed_run_id is None:
        raise ValueError(f"Invalid run_id: {run_id!r}")
    if run_attempt is not None:
        parsed_attempt = _parse_positive_int(run_attempt)
        if parsed_attempt is None:
            raise ValueError(f"Invalid run_attempt: {run_attempt!r}")
        path = (
            f"/repos/{repo}/actions/runs/{parsed_run_id}/attempts/"
            f"{parsed_attempt}/jobs?per_page=100"
        )
    else:
        path = f"/repos/{repo}/actions/runs/{parsed_run_id}/jobs?filter=latest&per_page=100"
    payload = _gh_api_json(path)
    if not isinstance(payload, dict):
        return []
    return payload.get("jobs", [])


def _call_jobs_fetcher(
    jobs_fetcher, repo: str, run_id: int, run_attempt: int
) -> list[dict]:
    try:
        sig = inspect.signature(jobs_fetcher)
        params = list(sig.parameters.values())
    except (TypeError, ValueError):
        return jobs_fetcher(repo, run_id, run_attempt)

    if any(
        p.name == "run_attempt"
        and p.kind
        in (
            inspect.Parameter.POSITIONAL_OR_KEYWORD,
            inspect.Parameter.KEYWORD_ONLY,
        )
        for p in params
    ):
        return jobs_fetcher(repo, run_id, run_attempt=run_attempt)

    required_positional = [
        p
        for p in params
        if p.kind
        in (
            inspect.Parameter.POSITIONAL_ONLY,
            inspect.Parameter.POSITIONAL_OR_KEYWORD,
        )
        and p.default is inspect.Parameter.empty
    ]
    if len(required_positional) >= 3:
        return jobs_fetcher(repo, run_id, run_attempt)

    return jobs_fetcher(repo, run_id)


def _git_run(git_root: str | Path, args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-C", str(git_root), *args],
        capture_output=True,
        text=True,
    )


def inspect_git_commit(sha: str, *, git_root: str | Path = ".") -> dict | None:
    """Return {'sha', 'parents', 'changed_files'} for `sha` against its first parent.

    Returns None if `sha` or its first parent cannot be resolved (e.g. shallow clone).
    """
    if not isinstance(sha, str) or not SHA_PATTERN.fullmatch(sha):
        return None
    rev = _git_run(git_root, ["rev-list", "--parents", "-n", "1", sha])
    if rev.returncode != 0:
        return None
    tokens = rev.stdout.strip().split()
    if not tokens or tokens[0] != sha:
        return None
    parents = tokens[1:]
    if not parents:
        return {"sha": sha, "parents": [], "changed_files": None}
    diff = _git_run(git_root, ["diff", "--name-only", parents[0], sha])
    if diff.returncode != 0:
        return None
    changed_files = [line.strip() for line in diff.stdout.splitlines() if line.strip()]
    return {
        "sha": sha,
        "parents": parents,
        "changed_files": changed_files,
    }


def inspect_git_diff_files(
    from_sha: str, to_sha: str, *, git_root: str | Path = "."
) -> list[str] | None:
    """Return changed file paths between two commits, or None if either is unavailable."""
    if not (
        isinstance(from_sha, str)
        and SHA_PATTERN.fullmatch(from_sha)
        and isinstance(to_sha, str)
        and SHA_PATTERN.fullmatch(to_sha)
    ):
        return None
    for commit in (from_sha, to_sha):
        exists = _git_run(git_root, ["cat-file", "-e", f"{commit}^{{commit}}"])
        if exists.returncode != 0:
            return None
    diff = _git_run(git_root, ["diff", "--name-only", from_sha, to_sha])
    if diff.returncode != 0:
        return None
    return [line.strip() for line in diff.stdout.splitlines() if line.strip()]


def _parse_timestamp(value: object) -> float:
    if not isinstance(value, str) or not value.strip():
        return 0.0
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return 0.0
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.timestamp()


def _run_sort_key(run: dict) -> tuple[float, int, int]:
    """Order workflow runs on the same SHA from oldest attempt to newest attempt."""
    ts = _parse_timestamp(run.get("run_started_at")) or _parse_timestamp(run.get("created_at"))
    return (
        ts,
        _parse_positive_int(run.get("id")) or 0,
        _parse_positive_int(run.get("run_attempt")) or 0,
    )


def _job_sort_key(job: dict) -> tuple[int, float, int]:
    """Order job attempts within a run from oldest attempt to newest attempt."""
    ts = _parse_timestamp(job.get("started_at")) or _parse_timestamp(job.get("created_at"))
    return (
        _parse_positive_int(job.get("run_attempt")) or 0,
        ts,
        _parse_positive_int(job.get("id")) or 0,
    )


FULL_SHARD_STEP = "Full V8 behavior shard coverage"


def job_ran_and_passed_full_behavior(job: dict, jobs=None, run_id=None, expected_attempt=None) -> bool:
    if job.get("status") != "completed" or job.get("conclusion") != "success":
        return False
    steps = job.get("steps")
    if not isinstance(steps, list) or not steps:
        return False
    by_name = {
        step.get("name"): step
        for step in steps
        if isinstance(step, dict) and step.get("name")
    }
    if FULL_SHARD_STEP in by_name:
        required = (FULL_SHARD_STEP, "Require all behavior shards")
        if not all(by_name.get(name, {}).get("status") == "completed"
                   and by_name[name].get("conclusion") == "success" for name in required):
            return False
        prefix = "V8 behavior shard post-merge" if job.get("name") == POST_MERGE_BEHAVIOR_JOB else "V8 behavior shard"
        if not jobs or not run_id or not expected_attempt:
            return False
        for number in range(1, 9):
            name = f"{prefix} ({number}/8) / Run behavior checks"
            matches = [candidate for candidate in _filter_run_jobs_by_name(jobs, job_name=name, run_id=run_id)
                       if _parse_positive_int(candidate.get("run_attempt")) == expected_attempt]
            if len(matches) != 1:
                return False
            shard = matches[0]
            plan = json.loads(Path(__file__).with_name("v8-behavior-shard-plan.json").read_text())
            required_names = [entry["name"] for entry in plan["assignments"]
                              if entry["shard"] == number and entry["original"] != "Targeted V8 behavior checks for affected screens"]
            for name in required_names:
                proofs = [step for step in shard.get("steps", []) if step.get("name") == name]
                if len(proofs) != 1 or proofs[0].get("status") != "completed" or proofs[0].get("conclusion") != "success":
                    return False
            if shard.get("status") != "completed" or shard.get("conclusion") != "success":
                return False
            markers = [step for step in shard.get("steps", []) if step.get("name") == FULL_SHARD_STEP]
            if len(markers) != 1 or markers[0].get("status") != "completed" or markers[0].get("conclusion") != "success":
                return False
        return True
    for required_step in REQUIRED_FULL_BEHAVIOR_STEPS:
        step = by_name.get(required_step)
        if not step:
            return False
        if step.get("status") != "completed" or step.get("conclusion") != "success":
            return False
    return True


def _attempt_detail(run: dict, job: dict | None = None) -> str:
    run_id = run.get("id")
    attempt = (
        _parse_positive_int(job.get("run_attempt")) if job else None
    ) or _parse_positive_int(run.get("run_attempt"))
    attempt_label = f"#{attempt}" if attempt is not None else "#unknown"
    url = (
        (job.get("html_url") if job else None)
        or run.get("html_url")
        or (f"run #{run_id}" if run_id is not None else "run #unknown")
    )
    if run_id is not None:
        return f"run #{run_id} attempt {attempt_label} ({url})"
    return f"attempt {attempt_label} ({url})"


def _filter_run_jobs_by_name(
    jobs: list[dict], *, job_name: str, run_id: int
) -> list[dict]:
    return [
        job
        for job in jobs
        if isinstance(job, dict)
        and job.get("name") == job_name
        and (
            job.get("run_id") is None
            or _parse_positive_int(job.get("run_id")) == run_id
        )
    ]


def inspect_post_merge_behavior_job(
    *,
    repo: str,
    sha: str,
    runs_fetcher=fetch_workflow_runs,
    jobs_fetcher=fetch_run_jobs,
) -> tuple[str, str]:
    """Inspect ONLY the latest attempt of `V8 behavior guard (post-merge)` on `sha`.

    Returns (state, detail) where state is one of:
      'passed', 'in_progress', 'failed', 'skipped', 'missing'.
    """
    runs = runs_fetcher(repo, POST_MERGE_WORKFLOW, sha, None)
    matching_runs = [
        run for run in (runs or []) if isinstance(run, dict) and run.get("head_sha") == sha
    ]
    if not matching_runs:
        return ("missing", "")

    latest_run = max(matching_runs, key=_run_sort_key)
    expected_attempt = _parse_positive_int(latest_run.get("run_attempt"))
    if expected_attempt is None:
        return ("failed", f"invalid_run_attempt / {_attempt_detail(latest_run)}")

    latest_run_id = _parse_positive_int(latest_run.get("id"))
    if latest_run_id is None:
        if latest_run.get("status") != "completed":
            return ("in_progress", _attempt_detail(latest_run))
        return ("missing", _attempt_detail(latest_run))

    jobs = _call_jobs_fetcher(jobs_fetcher, repo, latest_run_id, expected_attempt)
    behavior_jobs = _filter_run_jobs_by_name(
        jobs or [], job_name=POST_MERGE_BEHAVIOR_JOB, run_id=latest_run_id
    )
    matching_attempt_jobs = [
        job
        for job in behavior_jobs
        if _parse_positive_int(job.get("run_attempt")) == expected_attempt
    ]
    if not matching_attempt_jobs:
        detail = _attempt_detail(latest_run)
        if behavior_jobs:
            observed = sorted(
                {_format_attempt_label(job.get("run_attempt")) for job in behavior_jobs}
            )
            detail = (
                f"{detail} / attempt_mismatch "
                f"(expected #{expected_attempt}, found {', '.join(observed)})"
            )
        if latest_run.get("status") != "completed":
            return ("in_progress", detail)
        return ("missing", detail)

    latest_job = max(matching_attempt_jobs, key=_job_sort_key)
    detail = _attempt_detail(latest_run, latest_job)

    if latest_job.get("status") != "completed":
        return ("in_progress", detail)

    conclusion = latest_job.get("conclusion")
    if conclusion == "skipped":
        return ("skipped", detail)

    if job_ran_and_passed_full_behavior(latest_job, jobs, latest_run_id, expected_attempt):
        return ("passed", detail)

    label = conclusion or "incomplete"
    if conclusion == "success":
        label = "required_steps_skipped"
    return ("failed", f"{label} / {detail}")


def inspect_pr_behavior_guard_for_commit(
    *,
    repo: str,
    commit_sha: str,
    commit_info: dict,
    pulls_fetcher=fetch_commit_pulls,
    runs_fetcher=fetch_workflow_runs,
    jobs_fetcher=fetch_run_jobs,
    diff_files_fetcher=inspect_git_diff_files,
) -> tuple[str, str]:
    """Determine whether `commit_sha` was merged after passing FULL PR V8 behavior guard.

    Returns (state, detail) where state is one of:
      - 'pr_full_passed': PR targeting `codex/development` ran full V8 behavior guard and passed,
        and `commit_sha` has identical UI-guarded files to the PR head commit.
      - 'pr_behavior_skipped': PR was found, but V8 behavior guard was skipped, targeted-only,
        or did not complete+pass all required full steps.
      - 'unverifiable': PR provenance, merge integrity, or PR gate run could not be verified
        (fail-closed).
    """
    parents = commit_info.get("parents")
    if not isinstance(parents, list) or len(parents) < 1 or len(parents) > 2:
        count = len(parents) if isinstance(parents, list) else "invalid"
        return ("unverifiable", f"unsupported_parents({count}) on {commit_sha[:10]}")

    pulls = pulls_fetcher(repo, commit_sha)
    matching_prs = [
        pr
        for pr in (pulls or [])
        if isinstance(pr, dict)
        and pr.get("merge_commit_sha") == commit_sha
        and isinstance(pr.get("merged_at"), str)
        and bool(pr.get("merged_at").strip())
        and isinstance(pr.get("base"), dict)
        and pr["base"].get("ref") == TARGET_BRANCH
        and isinstance(pr.get("head"), dict)
        and isinstance(pr["head"].get("sha"), str)
        and bool(SHA_PATTERN.fullmatch(pr["head"]["sha"]))
    ]
    if not matching_prs:
        return ("unverifiable", f"merged_pr_not_found on {commit_sha[:10]}")

    head_shas = sorted({pr["head"]["sha"] for pr in matching_prs})
    if len(head_shas) != 1:
        joined = ", ".join(s[:10] for s in head_shas)
        return ("unverifiable", f"ambiguous_pr_head_sha on {commit_sha[:10]} ({joined})")

    pr_head_sha = head_shas[0]
    pr_numbers = sorted(
        {pr.get("number") for pr in matching_prs if pr.get("number") is not None}
    )
    pr_label = f"PR #{pr_numbers[0]}" if len(pr_numbers) == 1 else f"PRs {pr_numbers}"

    if len(parents) == 2 and parents[1] != pr_head_sha:
        return (
            "unverifiable",
            f"{pr_label} head {pr_head_sha[:10]} != merge parent2 {parents[1][:10]}",
        )

    tree_diff = diff_files_fetcher(pr_head_sha, commit_sha)
    if tree_diff is None:
        return (
            "unverifiable",
            f"{pr_label} head {pr_head_sha[:10]} diff unavailable against {commit_sha[:10]}",
        )
    ui_diff = [path for path in tree_diff if UI_GUARD_PATTERN.search(path)]
    if ui_diff:
        return (
            "unverifiable",
            f"{pr_label} head {pr_head_sha[:10]} differs in UI files from {commit_sha[:10]} ({ui_diff[0]})",
        )

    runs = runs_fetcher(repo, PR_GATE_WORKFLOW, pr_head_sha, "pull_request")
    matching_runs = [
        run
        for run in (runs or [])
        if isinstance(run, dict)
        and run.get("head_sha") == pr_head_sha
        and run.get("event") == "pull_request"
    ]
    if not matching_runs:
        return (
            "unverifiable",
            f"{pr_label} ({pr_head_sha[:10]}) has no pull_request {PR_GATE_WORKFLOW} run",
        )

    latest_run = max(matching_runs, key=_run_sort_key)
    expected_attempt = _parse_positive_int(latest_run.get("run_attempt"))
    if expected_attempt is None:
        return ("unverifiable", f"{pr_label} invalid_run_attempt / {_attempt_detail(latest_run)}")

    latest_run_id = _parse_positive_int(latest_run.get("id"))
    if latest_run_id is None:
        return ("unverifiable", f"{pr_label} invalid_run_id / {_attempt_detail(latest_run)}")

    jobs = _call_jobs_fetcher(jobs_fetcher, repo, latest_run_id, expected_attempt) or []

    gate_jobs = _filter_run_jobs_by_name(
        jobs, job_name=PR_GATE_SUMMARY_JOB, run_id=latest_run_id
    )
    matching_gate_jobs = [
        job
        for job in gate_jobs
        if _parse_positive_int(job.get("run_attempt")) == expected_attempt
    ]
    if not matching_gate_jobs:
        return (
            "unverifiable",
            f"{pr_label} missing {PR_GATE_SUMMARY_JOB} job for attempt #{expected_attempt} / {_attempt_detail(latest_run)}",
        )
    latest_gate_job = max(matching_gate_jobs, key=_job_sort_key)
    if (
        latest_gate_job.get("status") != "completed"
        or latest_gate_job.get("conclusion") != "success"
    ):
        return (
            "unverifiable",
            f"{pr_label} {PR_GATE_SUMMARY_JOB} not passed ({latest_gate_job.get('status')}/{latest_gate_job.get('conclusion')}) / {_attempt_detail(latest_run, latest_gate_job)}",
        )

    behavior_jobs = _filter_run_jobs_by_name(
        jobs, job_name=PR_BEHAVIOR_JOB, run_id=latest_run_id
    )
    matching_behavior_jobs = [
        job
        for job in behavior_jobs
        if _parse_positive_int(job.get("run_attempt")) == expected_attempt
    ]
    if not matching_behavior_jobs:
        detail = _attempt_detail(latest_run)
        if behavior_jobs:
            observed = sorted(
                {_format_attempt_label(job.get("run_attempt")) for job in behavior_jobs}
            )
            detail = (
                f"{detail} / attempt_mismatch "
                f"(expected #{expected_attempt}, found {', '.join(observed)})"
            )
        return ("unverifiable", f"{pr_label} missing {PR_BEHAVIOR_JOB} job / {detail}")

    latest_behavior_job = max(matching_behavior_jobs, key=_job_sort_key)
    detail = f"{pr_label} ({pr_head_sha[:10]}) / {_attempt_detail(latest_run, latest_behavior_job)}"

    if job_ran_and_passed_full_behavior(latest_behavior_job, jobs, latest_run_id, expected_attempt):
        return ("pr_full_passed", detail)

    status = latest_behavior_job.get("status")
    conclusion = latest_behavior_job.get("conclusion")
    if conclusion == "skipped":
        reason = "behavior_guard_skipped"
    elif status == "completed" and conclusion == "success":
        reason = "required_full_behavior_steps_skipped"
    else:
        reason = f"behavior_guard_{conclusion or status or 'incomplete'}"
    return ("pr_behavior_skipped", f"{reason} / {detail}")


def _format_post_merge_result(
    *, sha: str, state: str, detail: str, prefix: str = ""
) -> tuple[bool, str]:
    head = f"{prefix}" if prefix else ""
    if state == "passed":
        return (
            True,
            f"{head}V8 behavior guard (post-merge) が対象コミット ({sha[:10]}) の最新試行で合格済みです（V8 screen guard は報告扱い）: {detail}",
        )
    if state == "in_progress":
        return (
            False,
            f"{head}V8 behavior guard (post-merge) が対象コミット ({sha[:10]}) の最新試行でまだ実行中です ({detail})。完了・合格後に検証配備してください。",
        )
    if state == "failed":
        return (
            False,
            f"{head}V8 behavior guard (post-merge) が対象コミット ({sha[:10]}) の最新試行で不合格です ({detail})。修正して合格後に検証配備してください。",
        )
    if state == "skipped":
        return (
            False,
            f"{head}対象コミット ({sha[:10]}) の最新試行で V8 behavior guard (post-merge) がスキップされています ({detail})。対象 SHA で実実行・合格してから検証配備してください。",
        )
    suffix = f" ({detail})" if detail else ""
    return (
        False,
        f"{head}対象コミット ({sha[:10]}) の V8 behavior guard (post-merge) の実行記録がありません{suffix}。対象 SHA で実実行・合格してから検証配備してください。",
    )


def evaluate(
    *,
    mode_raw: str | None = None,
    delivery_mode: str,
    repo: str,
    sha: str,
    worker_config_replay: bool = False,
    pages_config_replay: bool = False,
    runs_fetcher=fetch_workflow_runs,
    jobs_fetcher=fetch_run_jobs,
    pulls_fetcher=fetch_commit_pulls,
    commit_inspector=inspect_git_commit,
    diff_files_fetcher=inspect_git_diff_files,
) -> tuple[bool, str]:
    mode = (mode_raw or "").strip() or "full"
    if mode not in VALID_MODES:
        return (
            False,
            f"V8_HEAVY_GUARD_MODE={mode!r} は無効です（full / affected / post-merge のいずれかを指定してください）。",
        )
    if worker_config_replay or pages_config_replay:
        return (
            True,
            "config replay のため、現在配備済み SHA の再適用として V8 behavior guard ゲートをスキップします。",
        )
    if delivery_mode != "apply":
        return (
            True,
            f"DELIVERY_MODE={delivery_mode}（dry-run）のため、V8 behavior guard ゲートは apply 時に適用されます。",
        )
    if not repo or not sha:
        return (
            False,
            "GH_REPO または GITHUB_SHA が未設定のため、V8 behavior guard の合格を確認できません。",
        )

    if mode in ("post-merge", "affected"):
        try:
            observed_runs = []

            def post_merge_runs(repo, workflow, target, event):
                if runs_fetcher is fetch_workflow_runs:
                    payload = _gh_api_json(
                        f"/repos/{repo}/actions/workflows/{workflow}/runs?head_sha={target}&per_page=100"
                    )
                    if not isinstance(payload, dict) or not isinstance(payload.get("workflow_runs"), list):
                        raise ValueError("invalid_runs_response")
                    runs = payload["workflow_runs"]
                    if payload.get("total_count", len(runs)) > len(runs):
                        raise ValueError("incomplete_runs_response")
                else:
                    runs = runs_fetcher(repo, workflow, target, event)
                if not isinstance(runs, list):
                    raise ValueError("invalid_runs")
                observed_runs.extend(run for run in runs
                                     if isinstance(run, dict) and run.get("head_sha") == sha)
                return runs

            def post_merge_jobs(repo, run_id, attempt):
                if jobs_fetcher is fetch_run_jobs:
                    payload = _gh_api_json(
                        f"/repos/{repo}/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100"
                    )
                    if not isinstance(payload, dict) or not isinstance(payload.get("jobs"), list):
                        raise ValueError("invalid_jobs_response")
                    jobs = payload["jobs"]
                    if payload.get("total_count", len(jobs)) > len(jobs):
                        raise ValueError("incomplete_jobs_response")
                else:
                    jobs = _call_jobs_fetcher(jobs_fetcher, repo, run_id, attempt)
                if not isinstance(jobs, list):
                    raise ValueError("invalid_jobs_response")
                return jobs

            state, detail = inspect_post_merge_behavior_job(
                repo=repo, sha=sha, runs_fetcher=post_merge_runs, jobs_fetcher=post_merge_jobs,
            )
            # Only a genuinely absent record or a verifiable pending attempt may
            # reuse the PR result. Missing jobs/attempt mismatches are not absence.
            if (state not in ("missing", "in_progress")
                    or (state == "missing" and detail)
                    or "attempt_mismatch" in detail
                    or "invalid_" in detail):
                return _format_post_merge_result(sha=sha, state=state, detail=detail)
            for run in observed_runs:
                if (_parse_positive_int(run.get("id")) is None
                        or _parse_positive_int(run.get("run_attempt")) != 1
                        or run.get("status") not in ("queued", "in_progress", "waiting", "pending", "requested")):
                    return False, f"統合後の検査に完了済み・再試行・不明な記録があるため停止します: {detail}"
                jobs = post_merge_jobs(repo, run["id"], 1)
                if not isinstance(jobs, list):
                    raise ValueError("invalid_jobs_response")
                for job in jobs:
                    if not isinstance(job, dict):
                        raise ValueError("invalid_job")
                    name = job.get("name", "")
                    if name == "Prepare V8 behavior builds" or name == POST_MERGE_BEHAVIOR_JOB or name.startswith("V8 behavior shard post-merge ("):
                        if (_parse_positive_int(job.get("run_attempt")) != 1
                                or (job.get("run_id") is not None and _parse_positive_int(job.get("run_id")) != run["id"])
                                or job.get("status") not in ("queued", "in_progress", "waiting", "pending", "requested", "completed")
                                or (job.get("status") == "completed" and job.get("conclusion") != "success")):
                            return False, f"統合後の動作検査に失敗または不明な試行があるため停止します: {detail}"
            commit_info = commit_inspector(sha)
            if not isinstance(commit_info, dict):
                return _format_post_merge_result(sha=sha, state=state, detail=detail, prefix="[PR の情報を確認できないため停止] ")

            def identical_files(from_sha: str, to_sha: str) -> list[str] | None:
                # full mode retains UI-only equivalence; this staging fallback
                # requires equivalence of every file, including Worker and docs.
                files = diff_files_fetcher(from_sha, to_sha)
                return [] if files == [] else None

            pr_state, pr_detail = inspect_pr_behavior_guard_for_commit(
                repo=repo, commit_sha=sha, commit_info=commit_info,
                pulls_fetcher=pulls_fetcher, runs_fetcher=runs_fetcher,
                jobs_fetcher=jobs_fetcher, diff_files_fetcher=identical_files,
            )
            if pr_state == "pr_full_passed":
                return True, f"統合後の検査は未完了ですが、全ファイルが同じ PR の全件検査が合格済みのため検証配備を進めます: {pr_detail}"
            return False, f"統合後の検査が未完了で、同じ全ファイルの PR 全件合格も確認できないため停止します: {pr_state}: {pr_detail}"
        except (subprocess.CalledProcessError, OSError, ValueError, TypeError, KeyError) as error:
            return False, f"検査結果を取得・確認できないため検証配備を停止します ({type(error).__name__})。"

    # mode == "full": inspect ONLY target_sha's own PR provenance. Never walk back
    # to an earlier commit or substitute another SHA's PR/post-merge pass, and never
    # allow a variable flip from `post-merge`/`affected` back to `full` to bypass
    # the target-SHA post-merge behavior gate.
    commit_info = commit_inspector(sha)
    if isinstance(commit_info, dict):
        pr_state, pr_detail = inspect_pr_behavior_guard_for_commit(
            repo=repo,
            commit_sha=sha,
            commit_info=commit_info,
            pulls_fetcher=pulls_fetcher,
            runs_fetcher=runs_fetcher,
            jobs_fetcher=jobs_fetcher,
            diff_files_fetcher=diff_files_fetcher,
        )
        if pr_state == "pr_full_passed":
            return (
                True,
                f"V8_HEAVY_GUARD_MODE=full（既定）かつ対象コミット ({sha[:10]}) の PR 必須検査で V8 behavior guard が全件合格済みのため、従来どおり配備を進めます: {pr_detail}",
            )
        provenance_reason = (
            f"対象コミット ({sha[:10]}) の PR 検査で V8 behavior guard が省略または未確認"
            f"（{pr_state}: {pr_detail}）のため"
        )
    else:
        provenance_reason = (
            f"対象コミット ({sha[:10]}) の git 情報を取得できず PR 検査の省略有無を確定できない"
            f"（unverifiable: git_history_unavailable ({sha[:10]})）のため"
        )

    # Target SHA's own PR skipped behavior guard or provenance cannot be verified ->
    # require target_sha's own post-merge pass even while V8_HEAVY_GUARD_MODE is `full`.
    pm_state, pm_detail = inspect_post_merge_behavior_job(
        repo=repo,
        sha=sha,
        runs_fetcher=runs_fetcher,
        jobs_fetcher=jobs_fetcher,
    )
    return _format_post_merge_result(
        sha=sha,
        state=pm_state,
        detail=pm_detail,
        prefix=f"[V8_HEAVY_GUARD_MODE=full / {provenance_reason}、対象 SHA の post-merge 合格を必須化] ",
    )


def evaluate_preview(
    *,
    mode_raw: str | None = None,
    repo: str,
    sha: str,
    worker_config_replay: bool = False,
    pages_config_replay: bool = False,
    runs_fetcher=fetch_workflow_runs,
    jobs_fetcher=fetch_run_jobs,
    pulls_fetcher=fetch_commit_pulls,
    commit_inspector=inspect_git_commit,
    diff_files_fetcher=inspect_git_diff_files,
) -> tuple[bool, str, bool, str]:
    """Evaluate both current-mode apply gate and post-merge-mode gate for dry-run preview."""
    current_ok, current_msg = evaluate(
        mode_raw=mode_raw,
        delivery_mode="apply",
        repo=repo,
        sha=sha,
        worker_config_replay=worker_config_replay,
        pages_config_replay=pages_config_replay,
        runs_fetcher=runs_fetcher,
        jobs_fetcher=jobs_fetcher,
        pulls_fetcher=pulls_fetcher,
        commit_inspector=commit_inspector,
        diff_files_fetcher=diff_files_fetcher,
    )
    post_merge_ok, post_merge_msg = evaluate(
        mode_raw="post-merge",
        delivery_mode="apply",
        repo=repo,
        sha=sha,
        worker_config_replay=worker_config_replay,
        pages_config_replay=pages_config_replay,
        runs_fetcher=runs_fetcher,
        jobs_fetcher=jobs_fetcher,
        pulls_fetcher=pulls_fetcher,
        commit_inspector=commit_inspector,
        diff_files_fetcher=diff_files_fetcher,
    )
    return (current_ok, current_msg, post_merge_ok, post_merge_msg)


def _write_preview_summary(
    *,
    mode_label: str,
    sha: str,
    current_ok: bool,
    current_msg: str,
    post_merge_ok: bool,
    post_merge_msg: str,
) -> None:
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
    if not summary_path:
        return
    lines = [
        "## V8 behavior guard 配備前ゲート確認（dry-run プレビュー）",
        "",
        f"- 対象 SHA: `{sha}`",
        f"- 現行 `V8_HEAVY_GUARD_MODE`: `{mode_label}`",
        f"- 現行モードで `apply` した場合の判定: **{'許可 (ALLOW)' if current_ok else '停止 (BLOCK)'}** — {current_msg}",
        f"- `post-merge` モードの条件（統合後の検査、または全ファイル同一の PR 全件合格）: **{'許可 (ALLOW)' if post_merge_ok else '停止 (BLOCK)'}** — {post_merge_msg}",
        "",
    ]
    with open(summary_path, "a", encoding="utf-8") as handle:
        handle.write("\n".join(lines))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--preview",
        action="store_true",
        help="Dry-run preview: evaluate apply gate & post-merge guard status without blocking exit code.",
    )
    parser.add_argument(
        "--git-root",
        default=os.environ.get("GITHUB_WORKSPACE", "."),
        help="Git repository root for PR-provenance commit inspection.",
    )
    parser.add_argument("--require-post-merge", action="store_true",
                        help="Production: require the exact SHA's latest full post-merge pass; never reuse PR proof.")
    parser.add_argument("--target-sha", help="Exact production release SHA.")
    args = parser.parse_args(argv)
    if args.require_post_merge:
        if args.preview or not args.target_sha or not SHA_PATTERN.fullmatch(args.target_sha):
            return 1
        repo = os.environ.get("GH_REPO", os.environ.get("GITHUB_REPOSITORY", ""))
        if not repo:
            return 1
        try:
            state, _ = inspect_post_merge_behavior_job(repo=repo, sha=args.target_sha)
        except (subprocess.CalledProcessError, OSError, ValueError, TypeError, KeyError):
            state = "unverifiable"
        if state != "passed":
            print("Production post-merge behavior guard: BLOCK", file=sys.stderr)
            return 1
        print("Production post-merge behavior guard: PASS")
        return 0

    mode_raw = os.environ.get("V8_HEAVY_GUARD_MODE", "")
    repo = os.environ.get("GH_REPO", os.environ.get("GITHUB_REPOSITORY", ""))
    sha = os.environ.get("GITHUB_SHA", "")
    worker_replay = os.environ.get("WORKER_CONFIG_REPLAY") == "true"
    pages_replay = os.environ.get("PAGES_CONFIG_REPLAY") == "true"
    git_root = args.git_root

    def _commit_inspector(target: str) -> dict | None:
        return inspect_git_commit(target, git_root=git_root)

    def _diff_fetcher(from_sha: str, to_sha: str) -> list[str] | None:
        return inspect_git_diff_files(from_sha, to_sha, git_root=git_root)

    if args.preview:
        mode_label = (mode_raw or "").strip() or "full (既定)"
        current_ok, current_msg, pm_ok, pm_msg = evaluate_preview(
            mode_raw=mode_raw,
            repo=repo,
            sha=sha,
            worker_config_replay=worker_replay,
            pages_config_replay=pages_replay,
            commit_inspector=_commit_inspector,
            diff_files_fetcher=_diff_fetcher,
        )
        print(
            f"[dry-run preview] apply 判定 (mode={mode_label}): "
            f"{'ALLOW' if current_ok else 'BLOCK'} — {current_msg}"
        )
        print(
            f"[dry-run preview] post-merge 必須条件 (統合後の検査、または全ファイル同一の PR 全件合格): "
            f"{'ALLOW' if pm_ok else 'BLOCK'} — {pm_msg}"
        )
        _write_preview_summary(
            mode_label=mode_label,
            sha=sha,
            current_ok=current_ok,
            current_msg=current_msg,
            post_merge_ok=pm_ok,
            post_merge_msg=pm_msg,
        )
        return 0

    ok, message = evaluate(
        mode_raw=mode_raw,
        delivery_mode=os.environ.get("DELIVERY_MODE", ""),
        repo=repo,
        sha=sha,
        worker_config_replay=worker_replay,
        pages_config_replay=pages_replay,
        commit_inspector=_commit_inspector,
        diff_files_fetcher=_diff_fetcher,
    )
    if ok:
        print(message)
        return 0
    print(f"::error::{message}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
