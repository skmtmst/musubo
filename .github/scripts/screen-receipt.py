#!/usr/bin/env python3
"""Record every worker and keep the four public screen checks fail-closed."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys

spec = importlib.util.spec_from_file_location('screen_shards', Path(__file__).with_name('screen-shards.py'))
screen = importlib.util.module_from_spec(spec)
spec.loader.exec_module(screen)


def check(receipts, kind, ident):
    expected = {(k, i) for k, (_, _, n) in screen.KINDS.items() for i in range(n)} | {('general', 0), ('defects', 0)}
    seen = [(r['kind'], r['shard']) for r in receipts]
    if len(seen) != len(expected) or set(seen) != expected:
        raise ValueError('Missing, duplicate or unknown screen worker receipt')
    for r in receipts:
        if r['identity'] != ident or (r['kind'] == kind and r['status'] != 'success'):
            raise ValueError('Foreign, failed or skipped screen worker')


def main():
    plan = screen.read(screen.PLAN)
    head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    ident = screen.identity(head, os.environ['BASE_SHA'], plan)
    kind = os.environ['KIND']
    if '--aggregate' not in sys.argv:
        screen.write(f"/tmp/v8-screen-shards/receipt-{kind}-{os.environ['PART']}.json",
                     {'identity': ident, 'kind': kind, 'shard': int(os.environ['PART']), 'status': os.environ['JOB_STATUS']})
        return
    needs = json.loads(os.environ['NEEDS_JSON'])
    if needs.get('v8-screen-prepare', {}).get('result') != 'success':
        raise ValueError('Screen preparation or worker failed, skipped or missing')
    directory = Path('/tmp/screen-results')
    check([screen.read(p) for p in directory.rglob('receipt-*.json')], kind, ident)
    if kind in screen.KINDS:
        screen.validate_plan(plan)
        rows, bad = screen.aggregate(kind, [screen.read(p) for p in directory.rglob(kind + '-*.json')], plan, ident)
        print(f'{kind}: {len(rows)} scopes; failed={bad}')
        if bad:
            raise ValueError('Screen verdict failed')
    print(kind + ': complete screen evidence verified')


if __name__ == '__main__':
    main()
