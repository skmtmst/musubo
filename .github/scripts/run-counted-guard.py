#!/usr/bin/env python3
"""Run an unchanged Actions bash script and reject missing or reduced test evidence."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time


def check_evidence(output, policy, started_ns=0):
    """Return observed counts; every configured floor must be positive and satisfied."""
    observed = {}
    if 'tap' in policy:
        plain = re.sub(r'\x1b\[[0-9;]*m', '', output)
        summaries = {key: [int(n) for n in re.findall(r'^(?:# |ℹ )' + key + r' (\d+)\s*$', plain, re.M)]
                     for key in ('tests', 'pass', 'fail', 'cancelled', 'skipped')}
        floors = list(policy['tap'])
        if not floors or any(type(n) is not int or n <= 0 for n in floors):
            raise ValueError('TAP minimums must be positive')
        if policy.get('per_selected_file'):
            selected = os.environ.get('AFFECTED_GUARD_TESTS', '').split()
            if len(floors) != 1 or not selected:
                raise ValueError('Selected test files missing')
            floors[0] = max(floors[0], len(selected))
        if any(len(v) != len(floors) for v in summaries.values()):
            raise ValueError('TAP summary missing or command count changed')
        blocks = [block for block in re.split(r'(?m)^(?:# |ℹ )duration_ms [^\n]*(?:\n|$)', plain)
                  if re.search(r'(?m)^(?:# |ℹ )tests \d+', block)]
        if len(blocks) != len(floors):
            raise ValueError('TAP command boundaries missing')
        for index, minimum in enumerate(floors):
            # Node can report an empty filtered file as one passing file wrapper.
            # That wrapper is not an executed test case and cannot satisfy the floor.
            wrappers = len(re.findall(
                r'^(?:ok \d+ - |✔ )(?:[^\n]*[/\\])?[^/\\\s]+\.test\.(?:[cm]?js|tsx?)'
                r'(?: \([^\n]*\))?\s*$', blocks[index], re.M))
            if summaries['pass'][index] - wrappers < minimum:
                raise ValueError(f'TAP command {index + 1}: fewer passing tests than {minimum}')
            if summaries['tests'][index] < summaries['pass'][index]:
                raise ValueError('Invalid TAP totals')
            if summaries['fail'][index] or summaries['cancelled'][index]:
                raise ValueError('Failed or cancelled TAP tests')
        observed['tap'] = summaries
    for rule in policy.get('lines', []):
        count = len(re.findall(rule['pattern'], output, re.M))
        if type(rule['minimum']) is not int or rule['minimum'] <= 0 or count < rule['minimum']:
            raise ValueError(f"Missing output checks: {rule['pattern']}: {count}")
        observed[rule['pattern']] = count
    for rule in policy.get('reports', []):
        path = Path(rule['path'])
        if rule.get('fresh', True) and path.stat().st_mtime_ns < started_ns:
            raise ValueError(f'Stale report: {path}')
        report = json.loads(path.read_text())
        if rule.get('complete') and (not isinstance(report, dict) or report.get('complete') is not True
                                     or report.get('error') or report.get('fatal')):
            raise ValueError(f'Incomplete report: {path}')
        rows = report
        for key in rule.get('keys', []):
            rows = rows[key]
        if not isinstance(rows, list) or type(rule['minimum']) is not int or rule['minimum'] <= 0:
            raise ValueError(f'Invalid report count rule: {path}')
        if len(rows) < rule['minimum']:
            raise ValueError(f'Reduced report count: {path}: {len(rows)} < {rule["minimum"]}')
        if rule.get('samples'):
            minimum = rule['samples']
            if type(minimum) is not int or minimum <= 0 or any(
                not isinstance(row, dict) or not isinstance(row.get('samples'), list)
                or len(row['samples']) < minimum for row in rows
            ):
                raise ValueError(f'Missing measurement samples: {path}')
        observed[str(path)] = len(rows)
    if not observed:
        raise ValueError('No evidence rules configured')
    return observed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--policy', type=Path, default=Path(__file__).with_name('v8-behavior-counts.json'))
    parser.add_argument('--step', required=True)
    parser.add_argument('script', type=Path)
    args = parser.parse_args()
    # Unknown steps and invalid policies fail before running an uncounted command.
    policy = json.loads(args.policy.read_text())['steps'][args.step]
    started_ns = time.time_ns()
    output = []
    with subprocess.Popen(['bash', '--noprofile', '--norc', '-eo', 'pipefail', str(args.script)],
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                          encoding='utf-8', errors='replace', bufsize=1) as process:
        for line in process.stdout:
            print(line, end='', flush=True)
            output.append(line)
        code = process.wait()
    if code:
        return code if code > 0 else 128 - code
    try:
        observed = check_evidence(''.join(output), policy, started_ns)
    except (ValueError, KeyError, TypeError, OSError) as error:
        print(f'::error::Guard execution count: {error}', file=sys.stderr)
        return 1
    print('Guard execution counts: ' + json.dumps(observed, ensure_ascii=True))
    return 0


if __name__ == '__main__':
    sys.exit(main())
