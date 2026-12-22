#!/usr/bin/env python3
"""Run complete route groups and reject incomplete or foreign screen evidence."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import subprocess

PLAN = Path('.github/scripts/v8-screen-shard-plan.json')
SCRIPTS = 'apps/web/scripts/v8-guard/'
KINDS = {'inventory': ('presentation-audit.mjs', [1024, 1152, 1440], 4),
         'comparison': ('layout-defects.mjs', [1024, 1152, 1440, 1920], 2)}


def read(path):
    return json.loads(Path(path).read_text())


def write(path, value):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(value, indent=2, sort_keys=True) + '\n')


def routes(kind):
    return json.loads(subprocess.check_output(['node', SCRIPTS + KINDS[kind][0], '--list-routes']))


def validate_plan(plan, inventories=None):
    for kind, (_, widths, count) in KINDS.items():
        entry = plan[kind]
        expected = (inventories or {}).get(kind)
        if expected is None:
            expected = routes(kind)
        groups = entry['groups']
        flat = [r for group in groups for r in group]
        if entry['widths'] != widths or len(groups) != count or any(not g for g in groups):
            raise ValueError('Invalid screen shard dimensions')
        if Counter(flat) != Counter(expected) or len(flat) != len(set(flat)):
            raise ValueError('Screen shard coverage mismatch: ' + kind)


def identity(head, base, plan):
    return {'head': head, 'base': base, 'run': os.environ.get('GITHUB_RUN_ID', 'local'),
            'attempt': os.environ.get('GITHUB_RUN_ATTEMPT', 'local'),
            'plan': hashlib.sha256(json.dumps(plan, sort_keys=True).encode()).hexdigest()}


def rows_for(kind, data):
    if kind == 'inventory':
        if not isinstance(data, list):
            raise ValueError('Invalid inventory data')
        return {f"{r['width']} {r['route']}": r for r in data}, len(data)
    if not isinstance(data, dict):
        raise ValueError('Invalid comparison data')
    return data, len(data)


def failed(kind, rows):
    for row in rows.values():
        if kind == 'inventory':
            if not all(isinstance(row.get(k), list) for k in ('errors', 'newFindings', 'existingFindings')):
                raise ValueError('Incomplete inventory row')
            if row.get('error') or row['errors'] or row['newFindings']:
                return True
        else:
            if row.get('error'):
                return True
            if not all(isinstance(row.get(k), list) for k in ('failures', 'needsReview', 'existing', 'fixed', 'allowed')):
                raise ValueError('Incomplete comparison row')
            if row['failures'] or row['needsReview']:
                return True
    return False


def aggregate(kind, envelopes, plan, expected):
    entry = plan[kind]
    count = len(entry['groups'])
    if len(envelopes) != count or Counter(e['shard'] for e in envelopes) != Counter(range(count)):
        raise ValueError('Missing or duplicate screen shards')
    merged = {}
    any_bad = False
    for e in envelopes:
        if e['identity'] != expected or e['kind'] != kind or e['status'] not in (0, 1):
            raise ValueError('Foreign or failed screen shard')
        want = {f'{w} {r}' for r in entry['groups'][e['shard']] for w in entry['widths']}
        rows, n = rows_for(kind, e['data'])
        if not n or n != len(rows) or set(rows) != want or set(merged).intersection(rows):
            raise ValueError('Missing, empty, duplicate or misplaced screen scopes')
        any_bad = failed(kind, rows) or e['status'] != 0 or any_bad
        merged.update(rows)
    return merged, any_bad


def main():
    p = argparse.ArgumentParser()
    p.add_argument('mode', choices=['validate', 'run', 'aggregate', 'compare'])
    p.add_argument('--kind', choices=list(KINDS), default='inventory')
    p.add_argument('--shard', type=int, default=0)
    p.add_argument('--base', required=True)
    p.add_argument('--head', required=True)
    p.add_argument('--directory', default='/tmp/v8-screen-shards')
    p.add_argument('--legacy')
    a = p.parse_args()
    plan = read(PLAN)
    validate_plan(plan)
    ident = identity(a.head, a.base, plan)
    directory = Path(a.directory)
    if a.mode == 'validate':
        return
    if a.mode == 'run':
        selected = plan[a.kind]['groups'][a.shard]
        directory.mkdir(parents=True, exist_ok=True)
        route_file = directory / 'routes.json'
        write(route_file, selected)
        output = directory / ('presentation' if a.kind == 'inventory' else 'defects.json')
        command = ['node', SCRIPTS + KINDS[a.kind][0], 'http://127.0.0.1:4310', str(output),
                   '--compare-url', 'http://127.0.0.1:4311', '--routes-file', str(route_file)]
        status = subprocess.run(command).returncode
        data = read(output / 'presentation.json' if a.kind == 'inventory' else output)
        write(directory / f'{a.kind}-{a.shard}.json',
              {'identity': ident, 'kind': a.kind, 'shard': a.shard, 'status': status, 'data': data})
        raise SystemExit(status)
    envelopes = [read(path) for path in directory.glob(a.kind + '-*.json')]
    merged, bad = aggregate(a.kind, envelopes, plan, ident)
    if a.mode == 'compare':
        legacy, n = rows_for(a.kind, read(a.legacy))
        if n != len(legacy) or legacy != merged or failed(a.kind, legacy) != bad:
            raise ValueError('Legacy and split screen verdicts differ')
    summary = {'kind': a.kind, 'scopes': len(merged), 'failed': bad, 'identity': ident}
    write(directory / (a.kind + '-summary.json'), summary)
    print(json.dumps(summary))
    raise SystemExit(1 if bad else 0)


if __name__ == '__main__':
    main()
