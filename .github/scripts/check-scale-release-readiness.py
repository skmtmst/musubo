#!/usr/bin/env python3
"""Validate the fixed local scale benchmark before a production release."""

import argparse
import json
import math
import sys
from pathlib import Path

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
# Bounds based on the 2026-12-21 measurement, with room for legitimate changes.
# Each entry is (path, maximum rows read, maximum D1 round trips).
FRIENDS = "/api/friends?offset=0&limit="
FRIENDS_SUFFIX = "&lineAccountId=scale-account&includeChatStatus=true&sort=recent"
INBOX = "/api/chats?lineAccountId=scale-account&limit=200"
BUDGETS = {
    "friends-page1": (FRIENDS + "20" + FRIENDS_SUFFIX, 65_000, 10),
    "friends-tag": (FRIENDS + "20" + FRIENDS_SUFFIX + "&tagId=t001", 85_000, 10),
    "friends-search": (FRIENDS + "100" + FRIENDS_SUFFIX + "&search=%E5%B1%B1%E7%94%B0", 130_000, 10),
    "inbox-unread-first": (INBOX, 700_000, 8),
    "inbox-latest": (INBOX + "&beforeUnread=0&beforeAt=2099-01-01T00%3A00%3A00.000Z&beforeId=zzzz", 700_000, 8),
    "inbox-counts": ("/api/chats/quick-counts?lineAccountId=scale-account&channel=line", 800_000, 5),
    "tags": ("/api/tags?withCounts=1&lineAccountId=scale-account", 650_000, 25),
    "broadcasts": ("/api/broadcasts?lineAccountId=scale-account&limit=20", 8_000, 15),
    "dashboard": ("/api/dashboard/overview?period=last30&account_id=scale-account", 800_000, 28),
}


def positive_int(value):
    return type(value) is int and value > 0


def valid_duration(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def validate(report):
    failures = []
    if not isinstance(report, dict):
        return ["計測結果がありません。"]
    expected = {"runtime": "local Miniflare D1 (not remote staging)", "seed": 20261025,
                "runs": RUNS, "thresholdMs": THRESHOLD_MS, "scale": 1,
                "slowControl": False, "counts": COUNTS}
    for key, value in expected.items():
        if report.get(key) != value:
            failures.append(f"計測条件 {key} が一致しません。")
    results = report.get("results")
    if not isinstance(results, list) or any(not isinstance(result, dict) for result in results):
        return failures + ["口ごとの計測結果がありません。"]
    keys = [result.get("key") for result in results]
    if any(not isinstance(key, str) for key in keys) or sorted(keys) != sorted(BUDGETS):
        failures.append("9口の計測結果に欠落・重複・対象外があります。")
    for result in results:
        key = result.get("key")
        if not isinstance(key, str) or key not in BUDGETS:
            continue
        path, max_rows, max_trips = BUDGETS[key]
        label = f"{result.get('label', key)} ({key})"
        problems = []
        if result.get("path") != path:
            problems.append("計測したURLが一致しません")
        statuses = result.get("runStatuses")
        if (statuses != [200] * RUNS or result.get("warmupStatus") != 200
                or result.get("status") != 200 or result.get("profileStatus") != 200):
            problems.append(f"HTTP応答が異常です（準備 {result.get('warmupStatus')}、計測 {statuses}、行数取得 {result.get('profileStatus')}）")
        times = result.get("runsMs")
        if not isinstance(times, list) or len(times) != RUNS or not all(map(valid_duration, times)):
            problems.append("時間の欠測があります")
        elif max(times) > THRESHOLD_MS:
            problems.append(f"最長 {max(times):,.1f}ms / 上限 {THRESHOLD_MS:,}ms")
        rows = result.get("rowsRead")
        trips = result.get("roundTrips")
        queries = result.get("queries")
        if (result.get("metricsComplete") is not True or not positive_int(rows)
                or not positive_int(trips) or not positive_int(queries) or trips > queries):
            problems.append("D1の読取行数・往復数に欠測があります")
        else:
            if rows > max_rows:
                problems.append(f"読取 {rows:,}行 / 上限 {max_rows:,}行")
            if trips > max_trips:
                problems.append(f"D1往復 {trips}回 / 上限 {max_trips}回")
        if problems:
            failures.append(f"{label} — {'、'.join(problems)}")
            for statement in result.get("heaviest") or []:
                if isinstance(statement, dict):
                    failures.append(f"  SQL: {statement.get('rowsRead')}行 {statement.get('sql')}")
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    try:
        failures = validate(json.loads(args.report.read_text(encoding="utf-8")))
    except (OSError, ValueError) as error:
        failures = [f"計測結果を読めません。{error}"]
    print("## 本番前の速度関門")
    print()
    if failures:
        print("**不合格**")
        for failure in failures:
            print(f"- {failure}")
        return 1
    print("**合格**（9口とも5回の応答が3秒以内、読取行数とD1往復数も上限以内）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
