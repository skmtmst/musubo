#!/usr/bin/env python3
"""mainへのPRで、古い版との見比べに使う基準のcommitを決める。

既定はPRの相手のcommit。次の条件が全部そろったときだけ、検証側で合格済みの
同じ中身のcommitを基準にする。1つでも欠けるか確かめられなければ既定に戻る。

- PRの相手が main
- codex/development の先頭になったことがあるcommitが、PRの先頭そのものか直接の親
- そのcommit、PRの先頭、実際に検査するcommitの3つで、全ファイルの中身が同じ
- そのcommit自身で V8 behavior guard (post-merge) が全部合格している

基準だけを決める。検査を走らせるかどうかの判断には使わない。
"""
from __future__ import annotations

import argparse
import importlib.util
import os
from pathlib import Path
import re
import subprocess
import sys

SOURCE_REF = "origin/codex/development"
SHA_PATTERN = re.compile(r"^[0-9a-f]{40}$")


def _load_guard():
    path = Path(__file__).with_name("check-post-merge-guard.py")
    spec = importlib.util.spec_from_file_location("check_post_merge_guard", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _git(root: str, *args: str) -> str:
    return subprocess.run(
        ["git", "-C", root, *args], check=True, capture_output=True, text=True
    ).stdout.strip()


def find_identical_commit(root: str, head: str, checked_out: str = "HEAD") -> str | None:
    tree = _git(root, "rev-parse", f"{head}^{{tree}}")
    if _git(root, "rev-parse", f"{checked_out}^{{tree}}") != tree:
        return None
    released = set(_git(root, "rev-list", "--first-parent", SOURCE_REF).split())
    for commit in _git(root, "rev-list", "--parents", "-n", "1", head).split():
        if commit in released and _git(root, "rev-parse", f"{commit}^{{tree}}") == tree:
            return commit
    return None


def resolve(root: str, repo: str, base: str, head: str, base_ref: str, inspector) -> tuple[str, str]:
    if base_ref != "main" or not SHA_PATTERN.fullmatch(base) or not SHA_PATTERN.fullmatch(head):
        return base, "PRの相手のcommitと見比べます。"
    try:
        commit = find_identical_commit(root, head)
        if commit is None:
            return base, "検証側に中身が完全に同じ版がないため、PRの相手のcommitと見比べます。"
        state, detail = inspector(repo=repo, sha=commit)
    except (subprocess.CalledProcessError, OSError, ValueError, KeyError) as error:
        return base, f"同じ中身の版を確かめられないため、PRの相手のcommitと見比べます: {type(error).__name__}"
    if state != "passed":
        return base, f"同じ中身の版 {commit} は合格済みではないため、PRの相手のcommitと見比べます: {state} {detail}"
    return commit, f"中身が完全に同じで合格済みの版 {commit} と見比べます: {detail}"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=".")
    args = parser.parse_args()
    commit, message = resolve(
        args.root,
        os.environ.get("GH_REPO", ""),
        os.environ.get("BASE_SHA", ""),
        os.environ.get("HEAD_SHA", ""),
        os.environ.get("BASE_REF", ""),
        _load_guard().inspect_post_merge_behavior_job,
    )
    print(message)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        output.write(f"sha={commit}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
