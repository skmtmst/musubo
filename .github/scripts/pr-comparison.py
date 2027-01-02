#!/usr/bin/env python3
"""Require both PR comparison parts from this exact attempt, including no-op receipts."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys

spec = importlib.util.spec_from_file_location('screen', Path(__file__).with_name('screen-shards.py'))
screen = importlib.util.module_from_spec(spec)
spec.loader.exec_module(screen)


def check(receipts, envelopes, plan, identity):
    if len(receipts) != 2 or sorted(r['part'] for r in receipts) != [0, 1]:
        raise ValueError('Missing or duplicate comparison receipt')
    for r in receipts:
        if r['identity'] != identity or r['status'] != 'success' or type(r['active']) is not bool:
            raise ValueError('Foreign, failed, cancelled or invalid comparison receipt')
    if receipts[0]['active'] != receipts[1]['active']:
        raise ValueError('Inconsistent comparison scope')
    if receipts[0]['active']:
        rows, bad = screen.aggregate('comparison', envelopes, plan, identity)
        if bad:
            raise ValueError('Comparison defects found')
        return len(rows)
    if envelopes:
        raise ValueError('Unexpected comparison evidence')
    return 0


def main():
    plan = screen.read(screen.PLAN)
    ident = screen.identity(subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip(), os.environ['BASE_SHA'], plan)
    if '--record' in sys.argv:
        part = int(os.environ['PART'])
        screen.write(f'/tmp/pr-comparison/receipt-{part}.json', {
            'identity': ident, 'part': part, 'status': os.environ['JOB_STATUS'],
            'active': os.environ['ACTIVE'] == 'true'})
        return
    if json.loads(os.environ['NEEDS_JSON'])['v8-screen-guard']['result'] != 'success':
        raise ValueError('Screen workers did not succeed')
    screen.validate_plan(plan)
    root = Path('/tmp/pr-comparison')
    count = check([screen.read(p) for p in root.rglob('receipt-*.json')],
                  [screen.read(p) for p in root.rglob('comparison-*.json')], plan, ident)
    print(f'Comparison: both parts verified; {count} scopes')


if __name__ == '__main__':
    main()
