#!/usr/bin/env python3
"""Validate the fixed local scale benchmark before a production release."""

import argparse
from datetime import datetime, timedelta, timezone
import json
import math
from pathlib import Path
import re
import statistics
import sys

COUNTS = {
    "friends": 50_000,
    "tags": 200,
    "friend_tags": 249_033,
    "messages_log": 100_000,
    "chats": 20_000,
    "broadcasts": 500,
}
RUNS = 5
THRESHOLD_MS = 3000
MAX_FUTURE_MINUTES = 5
FULL_SHA = re.compile(r"^[0-9a-f]{40}$")
# Bounds based on the fixed 50,000-friend benchmark, with room for legitimate changes.
# Each entry is (path, min rows read, max rows read, max D1 round trips, expected rows, expected metric).
FRIENDS = "/api/friends?offset=0&limit="
FRIENDS_SUFFIX = "&lineAccountId=scale-account&includeChatStatus=true&sort=recent"
INBOX = "/api/chats?lineAccountId=scale-account&limit=200"
BUDGETS = {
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


def strict_equal(actual, expected):
    if type(actual) is not type(expected):
        return False
    if isinstance(expected, dict):
        return actual.keys() == expected.keys() and all(
            strict_equal(actual[key], expected[key]) for key in expected
        )
    if isinstance(expected, list):
        return len(actual) == len(expected) and all(
            strict_equal(left, right) for left, right in zip(actual, expected)
        )
    return actual == expected


def positive_int(value):
    return type(value) is int and value > 0


def valid_duration(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def metric_matches(value, expected_metric):
    if expected_metric is None:
        return value is None
    if isinstance(expected_metric, tuple) and len(expected_metric) == 3 and expected_metric[0] == "range":
        _, low, high = expected_metric
        return type(value) is int and low <= value <= high
    return strict_equal(value, expected_metric)


def parse_iso_timestamp(value):
    if type(value) is not str or not value.strip():
        return None
    normalized = value[:-1] + "+00:00" if value.endswith("Z") else value
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(timezone.utc)


def evaluate(report, expected_sha=None, max_age_minutes=None, now=None, require_freshness=True):
    failures = []
    warnings = []
    if not isinstance(report, dict):
        return ["計測結果がありません。"], warnings

    expected = {
        "runtime": "local Miniflare D1 (not remote staging)",
        "seed": 20261025,
        "runs": RUNS,
        "thresholdMs": THRESHOLD_MS,
        "scale": 1,
        "slowControl": False,
        "counts": COUNTS,
    }
    for key, value in expected.items():
        if not strict_equal(report.get(key), value):
            failures.append(f"計測条件 {key} が一致しません。")

    if report.get("gitDirty") is not False:
        failures.append("作業ツリーに未コミットの変更がある（または判定不能な）計測結果です。")

    commit_sha = report.get("commitSha")
    if type(commit_sha) is not str or not FULL_SHA.match(commit_sha):
        failures.append("計測時のコミット SHA（commitSha）がありません。")

    measured_at = parse_iso_timestamp(report.get("measuredAt"))
    if measured_at is None:
        failures.append("計測日時（measuredAt）がありません。")

    if require_freshness:
        if type(expected_sha) is not str or not FULL_SHA.match(expected_sha.strip().lower()):
            failures.append("--expected-sha（40桁の期待 SHA）の指定が必須です。")
        elif type(commit_sha) is str and FULL_SHA.match(commit_sha) and commit_sha != expected_sha.strip().lower():
            failures.append(
                f"計測時のコミット SHA が一致しません（計測 {commit_sha} / 期待 {expected_sha.strip().lower()}）。"
            )

        if not positive_int(max_age_minutes):
            failures.append("--max-age-minutes（正の整数）の指定が必須です。")
        elif measured_at is not None:
            current = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
            age = current - measured_at
            if age > timedelta(minutes=max_age_minutes):
                failures.append(
                    f"計測日時が古すぎます（計測 {report.get('measuredAt')} / 許容 {max_age_minutes}分以内）。"
                )
            elif age < -timedelta(minutes=MAX_FUTURE_MINUTES):
                failures.append(f"計測日時が未来になっています（計測 {report.get('measuredAt')}）。")

    results = report.get("results")
    if not isinstance(results, list) or any(not isinstance(result, dict) for result in results):
        return failures + ["口ごとの計測結果がありません。"], warnings

    keys = [result.get("key") for result in results]
    if any(type(key) is not str for key in keys) or sorted(keys) != sorted(BUDGETS):
        failures.append("9口の計測結果に欠落・重複・対象外があります。")

    for result in results:
        key = result.get("key")
        if type(key) is not str or key not in BUDGETS:
            continue
        path, min_rows_read, max_rows_read, max_trips, expected_rows, expected_metric = BUDGETS[key]
        label = f"{result.get('label', key)} ({key})"
        problems = []

        if not strict_equal(result.get("path"), path):
            problems.append("計測したURLが一致しません")

        statuses = result.get("runStatuses")
        if (
            not strict_equal(statuses, [200] * RUNS)
            or not strict_equal(result.get("warmupStatus"), 200)
            or not strict_equal(result.get("status"), 200)
            or not strict_equal(result.get("profileStatus"), 200)
        ):
            problems.append(
                f"HTTP応答が異常です（準備 {result.get('warmupStatus')}、計測 {statuses}、"
                f"最終 {result.get('status')}、行数取得 {result.get('profileStatus')}）"
            )

        if result.get("responseOk") is not True:
            problems.append("応答 JSON の内容が異常です")

        if result.get("filterValid") is not True:
            problems.append("絞り込み・応答の整合チェックに失敗しました")

        returned_rows = result.get("rows")
        run_rows = result.get("runRows")
        warmup_rows = result.get("warmupRows")
        profile_rows = result.get("profileRows")
        if expected_rows is not None:
            if (
                not strict_equal(returned_rows, expected_rows)
                or not strict_equal(run_rows, [expected_rows] * RUNS)
                or not strict_equal(warmup_rows, expected_rows)
                or not strict_equal(profile_rows, expected_rows)
            ):
                problems.append(
                    f"返却件数が一致しません（期待 {expected_rows}件 / 最終 {returned_rows}、"
                    f"準備 {warmup_rows}、各回 {run_rows}、行数取得 {profile_rows}）"
                )
        else:
            if (
                returned_rows is not None
                or not strict_equal(run_rows, [None] * RUNS)
                or warmup_rows is not None
                or profile_rows is not None
            ):
                problems.append("非一覧口の返却件数欄が異常です")

        metric = result.get("checkMetric")
        run_metrics = result.get("runCheckMetrics")
        warmup_metric = result.get("warmupCheckMetric")
        profile_metric = result.get("profileCheckMetric")
        if (
            not metric_matches(metric, expected_metric)
            or not metric_matches(warmup_metric, expected_metric)
            or not metric_matches(profile_metric, expected_metric)
            or not isinstance(run_metrics, list)
            or len(run_metrics) != RUNS
            or not all(metric_matches(entry, expected_metric) for entry in run_metrics)
        ):
            problems.append(
                f"集計・総数の確認値が一致しません（期待 {expected_metric} / 最終 {metric}、"
                f"準備 {warmup_metric}、各回 {run_metrics}、行数取得 {profile_metric}）"
            )

        times = result.get("runsMs")
        if not isinstance(times, list) or len(times) != RUNS or not all(map(valid_duration, times)):
            problems.append("時間の欠測があります")
        else:
            median_ms = statistics.median(times)
            over_values = [value for value in times if value > THRESHOLD_MS]
            over_count = len(over_values)
            expected_time_status = (
                "fail" if (median_ms > THRESHOLD_MS or over_count >= 2)
                else "warn" if over_count == 1
                else "ok"
            )
            reported_median = result.get("medianMs")
            if not valid_duration(reported_median) or abs(reported_median - median_ms) > 0.1:
                problems.append(f"中央値が欠損または不一致です（報告 {reported_median}ms / 算出 {median_ms:,.1f}ms）")
            reported_time_status = result.get("timeStatus")
            if not strict_equal(reported_time_status, expected_time_status):
                problems.append(f"時間判定が欠損または不一致です（報告 {reported_time_status} / 算出 {expected_time_status}）")

            if median_ms > THRESHOLD_MS:
                problems.append(
                    f"中央値 {median_ms:,.1f}ms / 上限 {THRESHOLD_MS:,}ms"
                    f"（3秒超 {over_count}回：最長 {max(times):,.1f}ms）"
                )
            elif over_count >= 2:
                over_list = " / ".join(f"{value:,.1f}ms" for value in over_values)
                problems.append(
                    f"3秒超 {over_count}回（上限 1回まで・超過 {over_list}・中央値 {median_ms:,.1f}ms）"
                )
            elif over_count == 1:
                warnings.append(
                    f"{label} — 3秒超 1回（超過 {over_values[0]:,.1f}ms・中央値 {median_ms:,.1f}ms）"
                )

        rows_read = result.get("rowsRead")
        trips = result.get("roundTrips")
        queries = result.get("queries")
        if (
            result.get("metricsComplete") is not True
            or not positive_int(rows_read)
            or not positive_int(trips)
            or not positive_int(queries)
            or trips > queries
        ):
            problems.append("D1の読取行数・往復数に欠測があります")
        else:
            if rows_read < min_rows_read:
                problems.append(f"読取 {rows_read:,}行 / 下限 {min_rows_read:,}行（走査不足の疑い）")
            if rows_read > max_rows_read:
                problems.append(f"読取 {rows_read:,}行 / 上限 {max_rows_read:,}行")
            if trips > max_trips:
                problems.append(f"D1往復 {trips}回 / 上限 {max_trips}回")

        if problems:
            failures.append(f"{label} — {'、'.join(problems)}")
            for statement in result.get("heaviest") or []:
                if isinstance(statement, dict):
                    failures.append(f"  SQL: {statement.get('rowsRead')}行 {statement.get('sql')}")

    return failures, warnings


def validate(report, expected_sha=None, max_age_minutes=None, now=None, require_freshness=True):
    failures, _ = evaluate(
        report,
        expected_sha=expected_sha,
        max_age_minutes=max_age_minutes,
        now=now,
        require_freshness=require_freshness,
    )
    return failures


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("--expected-sha", default=None, help="Require report.commitSha to match this 40-char Git SHA.")
    parser.add_argument("--max-age-minutes", type=int, default=None, help="Fail if report.measuredAt is older than N minutes.")
    parser.add_argument(
        "--no-freshness-check",
        action="store_true",
        help="Inspect a report without SHA/freshness verification (never outputs a pass verdict).",
    )
    args = parser.parse_args(argv)
    require_freshness = not args.no_freshness_check
    report_data = None
    try:
        report_data = json.loads(args.report.read_text(encoding="utf-8"))
        failures, warnings = evaluate(
            report_data,
            expected_sha=args.expected_sha,
            max_age_minutes=args.max_age_minutes,
            require_freshness=require_freshness,
        )
    except (OSError, ValueError) as error:
        failures = [f"計測結果を読めません。{error}"]
        warnings = []

    print("## 本番前の速度関門")
    print()
    if isinstance(report_data, dict):
        sha_text = report_data.get("commitSha") or "不明"
        measured_text = report_data.get("measuredAt") or "不明"
        print(f"対象 SHA: `{sha_text}` / 計測日時: `{measured_text}`")
        print()
    if failures:
        print("**不合格**")
        for failure in failures:
            if failure.startswith("  SQL: "):
                print(f"  - {failure.strip()}")
            else:
                print(f"- {failure}")
        if warnings:
            print()
            print("### 注意（3秒超え 1 回）")
            for warning in warnings:
                print(f"- {warning}")
        return 1

    if not require_freshness:
        print("**参考結果（未照合）**（`--no-freshness-check` により SHA・計測日時の照合を省略したため、本番前の合格判定としては使えません）")
        if warnings:
            print()
            print("### 注意（3秒超え 1 回）")
            for warning in warnings:
                print(f"- {warning}")
        return 0

    if warnings:
        print(f"**合格**（注意 {len(warnings)} 件あり：9口とも中央値3秒以下・3秒超え1回以内、返却件数・読取行数・D1往復数は上限以内）")
        print()
        print("### 注意（3秒超え 1 回）")
        for warning in warnings:
            print(f"- {warning}")
        return 0

    print("**合格**（9口とも全5回の応答が3秒以内、返却件数・読取行数・D1往復数も上限以内）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
