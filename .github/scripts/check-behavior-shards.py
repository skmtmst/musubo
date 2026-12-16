#!/usr/bin/env python3
"""Fail closed unless preparation and all eight explicit shard dependencies succeeded."""
import json
import os
import sys

REQUIRED = ('v8-behavior-prepare', *(f'v8-behavior-shard-{i}' for i in range(1, 9)))


def all_shards_passed(needs):
    return isinstance(needs, dict) and all(
        isinstance(needs.get(name), dict) and needs[name].get('result') == 'success'
        for name in REQUIRED
    ) and all(isinstance(job, dict) and job.get('result') == 'success' for job in needs.values())


if __name__ == '__main__':
    try:
        passed = all_shards_passed(json.loads(os.environ['NEEDS_JSON']))
    except (KeyError, ValueError, TypeError):
        passed = False
    print('All behavior shards passed' if passed else '::error::Behavior shard missing, skipped, failed, or cancelled')
    sys.exit(0 if passed else 1)
