#!/usr/bin/env python3
"""Bind shared screen builds to their exact source, runtime and build settings."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import platform
import subprocess
import hashlib

ROOTS = {'head': 'head-out', 'detail': 'detail-out', 'base': 'base/apps/web/out'}
META = '.screen-build-context.json'


def build_env():
    names = {'GITHUB_SHA', 'APP_COMMIT_SHA', 'APP_BUILD_TIME', 'CF_PAGES_COMMIT_SHA', 'NODE_OPTIONS', 'NODE_ENV', 'TZ'}
    return {k: v for k, v in os.environ.items() if k.startswith('NEXT_PUBLIC_') or k in names}


def git(workspace, *args):
    return subprocess.check_output(['git', *args], cwd=workspace).decode().strip()


def context(workspace, variant, sha):
    env = build_env()
    if variant == 'detail':
        env['NEXT_PUBLIC_CONVERSATION_AI_ENABLED'] = 'true'
    return {
        'variant': variant, 'sha': sha,
        'lockfile': hashlib.sha256(subprocess.check_output(
            ['git', 'show', sha + ':pnpm-lock.yaml'], cwd=workspace)).hexdigest(),
        'node': subprocess.check_output(['node', '--version']).decode().strip(),
        'platform': [platform.system(), platform.machine()], 'env': env,
        'run': os.environ.get('GITHUB_RUN_ID', 'local'),
        'attempt': os.environ.get('GITHUB_RUN_ATTEMPT', 'local'),
    }


def validate(workspace, temp_root, base_sha, heads_only=False):
    head = git(workspace, 'rev-parse', 'HEAD')
    for variant, relative in ROOTS.items():
        if variant == 'base' and heads_only:
            continue
        root = Path(temp_root) / relative
        expected = context(workspace, variant, base_sha if variant == 'base' else head)
        if json.loads((root / META).read_text()) != expected:
            raise ValueError('Screen build context mismatch: ' + variant)
        if not (root / 'friends.html').is_file() and not (root / 'friends/index.html').is_file():
            raise ValueError('Screen build output missing: ' + variant)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('mode', choices=['record', 'validate', 'pack', 'unpack'])
    p.add_argument('--variant', choices=list(ROOTS))
    p.add_argument('--workspace', default='.')
    p.add_argument('--temp-root', default='/tmp')
    p.add_argument('--base-sha', required=True)
    p.add_argument('--heads-only', action='store_true')
    p.add_argument('--archive', default='/tmp/v8-screen-builds.tar')
    a = p.parse_args()
    workspace = Path(a.workspace).resolve()
    if a.mode == 'record':
        source = Path(a.temp_root) / 'base' if a.variant == 'base' else workspace
        sha = git(source, 'rev-parse', 'HEAD')
        expected_sha = a.base_sha if a.variant == 'base' else git(workspace, 'rev-parse', 'HEAD')
        if sha != expected_sha:
            raise ValueError('Source revision mismatch')
        # Record the actual environment at build time, including the AI flag.
        value = context(source, a.variant, sha)
        value['env'] = build_env()
        value['lockfile'] = hashlib.sha256((source / 'pnpm-lock.yaml').read_bytes()).hexdigest()
        (Path(a.temp_root) / ROOTS[a.variant] / META).write_text(json.dumps(value, sort_keys=True))
        return
    spec = importlib.util.spec_from_file_location('behavior_builds', workspace / '.github/scripts/package-behavior-builds.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    if a.mode == 'unpack':
        module.transfer('unpack', workspace, a.temp_root, a.archive, git(workspace, 'rev-parse', 'HEAD'))
    validate(workspace, a.temp_root, a.base_sha, a.heads_only)
    if a.mode == 'pack':
        module.transfer('pack', workspace, a.temp_root, a.archive)


if __name__ == '__main__':
    main()
