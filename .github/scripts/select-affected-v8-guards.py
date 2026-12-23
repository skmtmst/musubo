#!/usr/bin/env python3
"""Select the heavy V8 guard execution mode and affected routes/tests for a PR.

Controlled by a single repository variable `V8_HEAVY_GUARD_MODE`:
  - `full` (default, including unset/empty): keep the current full required checks.
  - `affected` (Plan B): run targeted screen/behavior checks for affected UI routes only.
  - `post-merge` (Plan A): skip heavy V8 guards on low-risk PRs and require them
    to pass after merge to `codex/development` before the next staging deploy.

PRs touching high-risk paths (Worker, DB, .github, auth/permissions, billing/money)
always fall back to `full` regardless of `V8_HEAVY_GUARD_MODE`.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

VALID_MODES = ("full", "affected", "post-merge")
MAX_TARGETED_ROUTES = 10

UI_GUARD_PATTERN = re.compile(
    r"^(apps/web/|packages/shared/|scripts/visual-qa/|pnpm-lock\.yaml$|"
    r"\.github/(workflows/(required-pr-gate|v8-[^/]+)\.yml$|scripts/))"
)

HIGH_RISK_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("worker", re.compile(r"^apps/worker/")),
    ("db", re.compile(r"^packages/db/")),
    ("github", re.compile(r"^\.github/")),
    (
        "auth-permission",
        re.compile(
            r"(^scripts/security/|"
            r"(^|[/_-])(auth|login|two-factor|password|register|permission|no-permission|"
            r"staff|role|ops|security|admin-session|csrf|turnstile)([/._-]|$))",
            re.IGNORECASE,
        ),
    ),
    (
        "billing-money",
        re.compile(
            r"(^|[/_-])(billing|payment|payments|stripe|checkout|deposit|invoice|"
            r"price|pricing|plan|quote|quotes|coupon|coupons|affiliate|affiliates|"
            r"mileage)([/._-]|$)",
            re.IGNORECASE,
        ),
    ),
)

# Changes in shared layers or build/test infrastructure must fall back to full.
CROSS_CUTTING_UI_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^packages/shared/"),
    re.compile(r"^scripts/visual-qa/"),
    re.compile(r"^pnpm-lock\.yaml$"),
    re.compile(r"^apps/web/(package\.json|next\.config\.|tsconfig|vitest\.config)"),
    re.compile(r"^apps/web/src/components/(shared|layout|templates)/"),
    re.compile(r"^apps/web/src/lib/"),
    re.compile(r"^apps/web/scripts/v8-guard/"),
    re.compile(
        r"^apps/web/src/app/(globals\.css|polish\.css|layout\.tsx|global-error\.tsx|not-found\.tsx)$"
    ),
)

# Non-v8 component directories mapped to routes when edited alone.
COMPONENT_ROUTE_PREFIXES: dict[str, tuple[str, ...]] = {
    "accounts": ("/accounts", "/hq"),
    "broadcasts": ("/broadcasts", "/hq/broadcasts"),
    "dashboard": ("/",),
    "friend-fields": ("/friends", "/tags"),
    "friends": ("/friends",),
    "rich-menus": ("/rich-menus",),
    "scenarios": ("/scenarios",),
    "tags": ("/tags",),
    "templates": ("/templates",),
    "webhooks": ("/webhooks",),
}

# Static fallback routes for v8 directories that are imported indirectly (not directly by page.tsx).
EXTRA_V8_DIR_ROUTES: dict[str, tuple[str, ...]] = {
    "booking": ("/booking/bookings",),
    "booking-gap": ("/booking/bookings",),
    "broadcast-ab": ("/broadcasts",),
    "dashboard": ("/",),
    "duplicates": ("/duplicates",),
    "ec-auto-line": ("/ec-commerce",),
    "inbox-search": ("/chats",),
    "restaurant-reservations": ("/restaurant-test/reservations",),
    "users": ("/users",),
}

# Always include these fast baseline checks when targeted behavior checks run.
BASELINE_TARGETED_TESTS: tuple[str, ...] = (
    "apps/web/scripts/v8-guard/close-plain.test.mjs",
    "apps/web/scripts/v8-guard/menu-color.test.mjs",
)

# Guard tests that must not be selected automatically for targeted runs (unverified/slow).
EXCLUDED_TARGETED_TESTS: frozenset[str] = frozenset(
    {
        "apps/web/scripts/v8-guard/permission-flash.test.mjs",
        "apps/web/scripts/v8-guard/permission-navigation.test.mjs",
        "apps/web/scripts/v8-guard/style-choice-video-layout.test.mjs",
        "apps/web/scripts/v8-guard/setup-chip-navigation.test.mjs",
    }
)


def normalize_mode(raw: str | None) -> str:
    value = (raw or "").strip()
    if not value:
        return "full"
    if value not in VALID_MODES:
        raise ValueError(
            f"V8_HEAVY_GUARD_MODE must be one of {', '.join(VALID_MODES)} (got {value!r})"
        )
    return value


def detect_high_risk(changed_files: list[str]) -> list[str]:
    reasons: list[str] = []
    for name, pattern in HIGH_RISK_RULES:
        if any(pattern.search(path) for path in changed_files):
            reasons.append(name)
    return reasons


def load_page_v8_imports(root: Path) -> list[tuple[str, list[str]]]:
    """Return list of (route_path, [v8_import_subpaths]) by scanning apps/web/src/app/**/page.tsx."""
    app_root = root / "apps/web/src/app"
    if not app_root.is_dir():
        return []
    entries: list[tuple[str, list[str]]] = []
    for page in sorted(app_root.rglob("page.tsx")):
        rel = page.parent.relative_to(app_root)
        parts = [p for p in rel.parts if not p.startswith("(")]
        if any(p.startswith("[") for p in parts):
            continue
        route = "/" + "/".join(parts) if parts else "/"
        text = page.read_text(encoding="utf-8", errors="ignore")
        imports = sorted(set(re.findall(r"""@/v8/([A-Za-z0-9_./-]+)""", text)))
        entries.append((route, imports))
    return entries


def load_defect_routes(root: Path) -> list[str]:
    """Load the route list checked by layout-defects.mjs (browser-env ROUTES + layout-defects-routes.json)."""
    routes: list[str] = []
    env_path = root / "apps/web/scripts/v8-guard/browser-env.mjs"
    if env_path.is_file():
        text = env_path.read_text(encoding="utf-8", errors="ignore")
        block = re.search(r"export const ROUTES\s*=\s*\{(.*?)\n\}", text, re.S)
        if block:
            for match in re.finditer(r":\s*['\"](/[^'\"]*)['\"]", block.group(1)):
                routes.append(match.group(1))
    routes.extend(["/tags", "/affiliates", "/inflow-links", "/affiliates?tab=points"])
    gap_path = root / "apps/web/scripts/v8-guard/layout-defects-routes.json"
    if gap_path.is_file():
        routes.extend(json.loads(gap_path.read_text(encoding="utf-8")))
    seen: set[str] = set()
    ordered: list[str] = []
    for r in routes:
        if r not in seen:
            seen.add(r)
            ordered.append(r)
    return ordered


def load_registered_guard_tests(root: Path) -> dict[str, set[str]]:
    """Map registered v8-guard test files to the route base paths they reference."""
    req = root / ".github/workflows/required-pr-gate.yml"
    nig = root / ".github/workflows/v8-nightly-guard.yml"
    candidates: set[str] = set()
    # Follow local workflow calls too: behavior checks may live in a reusable
    # workflow while the caller still owns the required check and classification.
    pending = [req, nig]
    visited: set[Path] = set()
    while pending:
        wf = pending.pop()
        if wf in visited or not wf.is_file():
            continue
        visited.add(wf)
        text = wf.read_text(encoding="utf-8", errors="ignore")
        candidates.update(re.findall(r"apps/web/scripts/v8-guard/[\w.-]+\.test\.mjs", text))
        calls = re.findall(r"(?m)^\s*uses:\s*['\"]?(\./\.github/workflows/[\w.-]+\.ya?ml)['\"]?\s*(?:#.*)?$", text)
        pending.extend(root / path[2:] for path in calls)
    mapping: dict[str, set[str]] = {}
    for rel in sorted(candidates):
        if rel in EXCLUDED_TARGETED_TESTS:
            continue
        full = root / rel
        if not full.is_file():
            continue
        text = full.read_text(encoding="utf-8", errors="ignore")
        refs: set[str] = set()
        for m in re.finditer(r"""['"](/[a-z0-9/_-]+(?:\?[^'"]*)?)['"]""", text):
            route = m.group(1)
            if route.startswith(("/api/", "/tmp/", "/_next/", "/fixture")):
                continue
            refs.add(route.split("?", 1)[0])
        mapping[rel] = refs
    return mapping


def map_file_to_routes(
    path: str, page_imports: list[tuple[str, list[str]]]
) -> list[str] | None:
    """Map a single UI file path to candidate routes, or return None if cross-cutting/unknown."""
    if not UI_GUARD_PATTERN.search(path):
        return []
    for pattern in CROSS_CUTTING_UI_PATTERNS:
        if pattern.search(path):
            return None
    # Non-code docs/release-log files outside UI code do not force full.
    if path.startswith("apps/web/src/v8/"):
        sub = path[len("apps/web/src/v8/") :]
        parts = sub.split("/")
        if len(parts) < 2:
            # Top-level file directly under apps/web/src/v8/ (e.g. shared test)
            if path.endswith((".test.ts", ".test.tsx", ".md")):
                return []
            return None
        feature = parts[0]
        # Try deepest directory prefix match against page.tsx imports first (e.g. settings/sns -> /settings/sns).
        dir_parts = parts[:-1]
        matched: set[str] = set()
        for depth in range(len(dir_parts), 0, -1):
            prefix = "/".join(dir_parts[:depth])
            for route, imports in page_imports:
                if any(imp == prefix or imp.startswith(prefix + "/") for imp in imports):
                    matched.add(route)
            if matched:
                return sorted(matched)
        if feature in EXTRA_V8_DIR_ROUTES:
            return list(EXTRA_V8_DIR_ROUTES[feature])
        return None
    if path.startswith("apps/web/src/app/"):
        sub = path[len("apps/web/src/app/") :]
        parts = sub.split("/")
        if len(parts) < 2:
            if path.endswith((".test.ts", ".test.tsx")):
                return []
            return None
        dir_parts = [p for p in parts[:-1] if not p.startswith("(") and not p.startswith("[")]
        if not dir_parts:
            return None
        route_prefix = "/" + "/".join(dir_parts)
        exact = [
            route
            for route, _ in page_imports
            if route == route_prefix or route.startswith(route_prefix + "/")
        ]
        if exact:
            return sorted(set(exact))
        return [route_prefix]
    if path.startswith("apps/web/src/components/"):
        sub = path[len("apps/web/src/components/") :]
        parts = sub.split("/")
        if len(parts) >= 2 and parts[0] in COMPONENT_ROUTE_PREFIXES:
            return list(COMPONENT_ROUTE_PREFIXES[parts[0]])
        return None
    if path.startswith("apps/web/public/manuals/"):
        return ["/settings/manual-links"]
    return None


def route_matches(candidate_base: str, full_route: str) -> bool:
    base = full_route.split("?", 1)[0]
    if candidate_base == "/":
        return base == "/"
    return base == candidate_base or base.startswith(candidate_base + "/")


def decide(
    changed_files: list[str],
    raw_mode: str | None,
    root: Path,
    has_pr_diff: bool = True,
) -> dict[str, object]:
    requested_mode = normalize_mode(raw_mode)
    high_risk_reasons = detect_high_risk(changed_files)
    high_risk = bool(high_risk_reasons)
    ui_changed = (not has_pr_diff) or any(
        UI_GUARD_PATTERN.search(path) for path in changed_files
    )

    if not has_pr_diff:
        effective_mode = "full"
        reason = "no_pr_diff_manual_dispatch"
    elif requested_mode == "full":
        effective_mode = "full"
        reason = "default_full_mode"
    elif high_risk:
        effective_mode = "full"
        reason = f"high_risk_paths:{','.join(high_risk_reasons)}"
    else:
        effective_mode = requested_mode
        reason = f"configured_{requested_mode}"

    if not ui_changed:
        return {
            "requested_mode": requested_mode,
            "effective_mode": effective_mode,
            "high_risk": high_risk,
            "high_risk_reasons": high_risk_reasons,
            "ui_changed": False,
            "behavior_guard_run": "false",
            "screen_guard_run": "false",
            "affected_routes": [],
            "affected_defect_routes": [],
            "affected_guard_tests": [],
            "reason": "no_ui_files_changed",
        }

    if effective_mode == "full":
        return {
            "requested_mode": requested_mode,
            "effective_mode": "full",
            "high_risk": high_risk,
            "high_risk_reasons": high_risk_reasons,
            "ui_changed": True,
            "behavior_guard_run": "full",
            "screen_guard_run": "full",
            "affected_routes": [],
            "affected_defect_routes": [],
            "affected_guard_tests": [],
            "reason": reason,
        }

    if effective_mode == "post-merge":
        return {
            "requested_mode": requested_mode,
            "effective_mode": "post-merge",
            "high_risk": False,
            "high_risk_reasons": [],
            "ui_changed": True,
            "behavior_guard_run": "false",
            "screen_guard_run": "false",
            "affected_routes": [],
            "affected_defect_routes": [],
            "affected_guard_tests": [],
            "reason": "deferred_to_post_merge_before_staging",
        }

    # effective_mode == "affected" (Plan B)
    page_imports = load_page_v8_imports(root)
    defect_routes = load_defect_routes(root)
    guard_tests = load_registered_guard_tests(root)

    candidate_routes: set[str] = set()
    for path in changed_files:
        mapped = map_file_to_routes(path, page_imports)
        if mapped is None:
            return {
                "requested_mode": requested_mode,
                "effective_mode": "affected",
                "high_risk": False,
                "high_risk_reasons": [],
                "ui_changed": True,
                "behavior_guard_run": "full",
                "screen_guard_run": "full",
                "affected_routes": [],
                "affected_defect_routes": [],
                "affected_guard_tests": [],
                "reason": f"fallback_full_unmapped_or_shared:{path}",
            }
        candidate_routes.update(mapped)

    affected_routes = sorted(candidate_routes)
    if not affected_routes or len(affected_routes) > MAX_TARGETED_ROUTES:
        return {
            "requested_mode": requested_mode,
            "effective_mode": "affected",
            "high_risk": False,
            "high_risk_reasons": [],
            "ui_changed": True,
            "behavior_guard_run": "full",
            "screen_guard_run": "full",
            "affected_routes": affected_routes,
            "affected_defect_routes": [],
            "affected_guard_tests": [],
            "reason": f"fallback_full_route_count:{len(affected_routes)}",
        }

    matched_defects = [
        r for r in defect_routes if any(route_matches(c, r) for c in affected_routes)
    ]
    matched_tests: list[str] = []
    for base_test in BASELINE_TARGETED_TESTS:
        if (root / base_test).is_file():
            matched_tests.append(base_test)
    for test_path, refs in guard_tests.items():
        if test_path in matched_tests:
            continue
        if any(route_matches(c, ref) for c in affected_routes for ref in refs):
            matched_tests.append(test_path)

    return {
        "requested_mode": requested_mode,
        "effective_mode": "affected",
        "high_risk": False,
        "high_risk_reasons": [],
        "ui_changed": True,
        "behavior_guard_run": "targeted",
        "screen_guard_run": "targeted",
        "affected_routes": affected_routes,
        "affected_defect_routes": matched_defects,
        "affected_guard_tests": matched_tests,
        "reason": f"targeted_routes:{len(affected_routes)}",
    }


def git_changed_files(root: Path, base_sha: str, head_sha: str) -> list[str]:
    result = subprocess.run(
        ["git", "-C", str(root), "diff", "--name-only", f"{base_sha}...{head_sha}"],
        capture_output=True,
        text=True,
        check=True,
    )
    return [line.strip() for line in result.stdout.splitlines() if line.strip()]


def write_github_output(path: Path, decision: dict[str, object]) -> None:
    lines = [
        f"requested_mode={decision['requested_mode']}",
        f"heavy_guard_mode={decision['effective_mode']}",
        f"high_risk={'true' if decision['high_risk'] else 'false'}",
        f"high_risk_reasons={','.join(decision['high_risk_reasons'])}",
        f"behavior_guard_run={decision['behavior_guard_run']}",
        f"screen_guard_run={decision['screen_guard_run']}",
        f"affected_routes={','.join(decision['affected_routes'])}",
        f"affected_defect_routes={','.join(decision['affected_defect_routes'])}",
        f"affected_guard_tests={' '.join(decision['affected_guard_tests'])}",
        f"reason={decision['reason']}",
    ]
    with path.open("a", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=".")
    parser.add_argument("--base", default=os.environ.get("BASE_SHA", ""))
    parser.add_argument("--head", default=os.environ.get("HEAD_SHA", ""))
    parser.add_argument("--mode", default=os.environ.get("V8_HEAVY_GUARD_MODE", ""))
    parser.add_argument("--files", nargs="*")
    parser.add_argument("--github-output", default=os.environ.get("GITHUB_OUTPUT", ""))
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    root = Path(args.root).resolve()
    if args.files is not None:
        changed = [f for f in args.files if f]
        has_pr_diff = True
    elif args.base and args.head:
        changed = git_changed_files(root, args.base, args.head)
        has_pr_diff = True
    else:
        changed = []
        has_pr_diff = False

    try:
        result = decide(changed, args.mode, root, has_pr_diff=has_pr_diff)
    except ValueError as exc:
        print(f"::error::{exc}", file=sys.stderr)
        return 1

    if args.github_output:
        write_github_output(Path(args.github_output), result)

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(
            f"heavy_guard: requested={result['requested_mode']} effective={result['effective_mode']} "
            f"high_risk={result['high_risk']} behavior={result['behavior_guard_run']} "
            f"screen={result['screen_guard_run']} reason={result['reason']}"
        )
        if result["affected_routes"]:
            print(f"affected_routes: {', '.join(result['affected_routes'])}")
        if result["affected_defect_routes"]:
            print(f"affected_defect_routes: {', '.join(result['affected_defect_routes'])}")
        if result["affected_guard_tests"]:
            print(f"affected_guard_tests: {' '.join(result['affected_guard_tests'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
