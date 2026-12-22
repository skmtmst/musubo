#!/usr/bin/env python3
"""PR-only, one-runner proof of full scans before/after build transfer and splitting."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import re
import subprocess


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


screen = load('screen-shards')
builds = load('screen-builds')
package = load('package-behavior-builds')
plan = screen.read(screen.PLAN)
screen.validate_plan(plan)
head = builds.git('.', 'rev-parse', 'HEAD')
base = os.environ['BASE_SHA']
original = screen.read('.github/scripts/v8-screen-before-split.json')
env = {**os.environ, 'V8_GUARD_BASE': 'http://127.0.0.1:4310', 'V8_GUARD_DETAIL_OUT': '/tmp/detail-out'}
def invoke(command):
    process = subprocess.Popen(['bash', '-eo', 'pipefail', '-c', command], env=env,
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    counts = []
    for line in process.stdout:
        print(line, end='', flush=True)
        match = re.search(r'^# (tests|pass|fail|cancelled|skipped) (\d+)', line)
        if match:
            counts.append((match[1], int(match[2])))
    return process.wait(), counts


legacy_status = {}
legacy_counts = {}
for kind in ['inventory', 'comparison', 'general', 'defects']:
    status = 0
    counts = []
    for step in original['steps']:
        if step.get('if') == "matrix.shard == '" + kind + "'":
            command = step['run'].replace('/tmp/v8-guard/', '/tmp/legacy/v8-guard/')
            code, measured = invoke(command)
            status = max(status, code)
            counts.extend(measured)
    legacy_status[kind] = status
    legacy_counts[kind] = counts
# Reconstruct all three builds from the same run's verified byte manifest.
builds.validate('.', '/tmp', base)
package.transfer('pack', '.', '/tmp', '/tmp/v8-screen-builds.tar')
package.transfer('unpack', '/tmp/verified-workspace', '/tmp/verified-builds', '/tmp/v8-screen-builds.tar', head)
builds.validate('.', '/tmp/verified-builds', base)
for variant, relative in builds.ROOTS.items():
    original_root = Path('/tmp') / relative
    original_root.rename(original_root.with_name(original_root.name + '-before-transfer'))
    shutil.move(str(Path('/tmp/verified-builds') / relative), str(original_root))
# serve-out reads from these paths for every request, so the same servers now use restored builds.
print('| kind | old scopes | split scopes | old exit | split exit | identical |', flush=True)
print('|---|---:|---:|---:|---:|---|', flush=True)
for kind in ['inventory', 'comparison', 'general', 'defects']:
    if kind in screen.KINDS:
        envelopes = []
        status = 0
        for part in range(len(plan[kind]['groups'])):
            directory = f'/tmp/split/{kind}-{part}'
            result = subprocess.run(['python3', '.github/scripts/screen-shards.py', 'run', '--kind', kind,
                                     '--shard', str(part), '--base', base, '--head', head, '--directory', directory])
            status = max(status, result.returncode)
            envelopes.append(screen.read(Path(directory) / f'{kind}-{part}.json'))
        merged, bad = screen.aggregate(kind, envelopes, plan, screen.identity(head, base, plan))
        path = '/tmp/legacy/v8-guard/presentation/presentation.json' if kind == 'inventory' else '/tmp/legacy/v8-guard/defects.json'
        old, n = screen.rows_for(kind, screen.read(path))
        if n != len(old) or old != merged or status != legacy_status[kind] or bad != screen.failed(kind, old):
            raise ValueError('Full legacy/split verdict mismatch: ' + kind)
        print(f'| {kind} | {n} | {len(merged)} | {legacy_status[kind]} | {status} | yes |', flush=True)
    else:
        status = 0
        counts = []
        for step in original['steps']:
            if step.get('if') == "matrix.shard == '" + kind + "'":
                code, measured = invoke(step['run'])
                status = max(status, code)
                counts.extend(measured)
        if status != legacy_status[kind] or counts != legacy_counts[kind]:
            raise ValueError('Legacy/shared-build verdict mismatch: ' + kind)
        if kind == 'general' and screen.read('/tmp/legacy/v8-guard/layout.json') != screen.read('/tmp/v8-guard/layout.json'):
            raise ValueError('General scope or measurement mismatch')
        tests = sum(n for k, n in counts if k == 'tests')
        if tests == 0:
            raise ValueError('General/defects executed zero tests')
        print(f'| {kind} | {tests} tests | {tests} tests | {legacy_status[kind]} | {status} | yes |', flush=True)
