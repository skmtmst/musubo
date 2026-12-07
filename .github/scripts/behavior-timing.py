#!/usr/bin/env python3
"""Report per-step runner timings without changing behavior guard decisions."""
from datetime import datetime
import json
import os
from pathlib import Path
import re
from urllib.request import Request, urlopen

BUILD_NAMES = {
    'Build the right-panel fixtures with the conversation AI entry',
    'Build the admin against the visual-qa mock API',
    'Build the PR admin against the visual-qa mock API',
    'Build the base admin against the same mock API',
}


def duration(item):
    if item.get('conclusion') == 'skipped':
        return None
    if not isinstance(item.get('started_at'), str) or not isinstance(item.get('completed_at'), str):
        return None
    try:
        start = datetime.fromisoformat(item['started_at'].replace('Z', '+00:00'))
        end = datetime.fromisoformat(item['completed_at'].replace('Z', '+00:00'))
        return max(0, (end - start).total_seconds())
    except (KeyError, TypeError, ValueError):
        return None


def summary(jobs, assignments):
    checks = {entry['name'] for entry in assignments}
    lines = ['## V8 behavior timings', '',
             'Runner seconds; queue time excluded. Shared builds run once. Missing timings are shown as —.', '',
             '| Job | Result | Preparation | Build | Checks | Other | Total |',
             '| --- | --- | ---: | ---: | ---: | ---: | ---: |']
    details = []
    for job in sorted(jobs, key=lambda entry: entry.get('name', '')):
        name = job.get('name', '')
        if name != 'Prepare V8 behavior builds' and not re.fullmatch(r'V8 behavior shard(?: post-merge)? \([1-8]/8\)(?: / Run behavior checks)?', name):
            continue
        buckets = {key: [] for key in ['Preparation', 'Build', 'Checks', 'Other']}
        preparing = True
        for step in job.get('steps', []):
            step_name = step.get('name', '')
            if step_name in checks:
                phase = 'Checks'
                preparing = False
            elif step_name in BUILD_NAMES:
                phase = 'Build'
                preparing = False
            elif preparing:
                phase = 'Preparation'
            else:
                phase = 'Other'
            seconds = duration(step)
            if seconds is not None:
                buckets[phase].append(seconds)
            shown = '—' if seconds is None else f'{seconds:.1f}s'
            details.append(f'| {name} | {step_name.replace("|", "/")} | {phase} | {shown} | {step.get("conclusion") or step.get("status", "unknown")} |')
        totals = ['—' if not values else f'{sum(values):.1f}s' for values in buckets.values()]
        elapsed = duration(job)
        totals.append('—' if elapsed is None else f'{elapsed:.1f}s')
        lines.append(f'| {name} | {job.get("conclusion") or job.get("status", "unknown")} | ' + ' | '.join(totals) + ' |')
    lines.extend(['', '<details><summary>Step breakdown</summary>', '',
                  '| Job | Step | Phase | Duration | Result |',
                  '| --- | --- | --- | ---: | --- |', *details, '', '</details>', ''])
    return '\n'.join(lines)


def fetch_jobs():
    root = os.environ['GITHUB_API_URL']
    repo = os.environ['GITHUB_REPOSITORY']
    run = os.environ['GITHUB_RUN_ID']
    attempt = os.environ['GITHUB_RUN_ATTEMPT']
    jobs = []
    page = 1
    while True:
        request = Request(f'{root}/repos/{repo}/actions/runs/{run}/attempts/{attempt}/jobs?per_page=100&page={page}',
                          headers={'Authorization': 'Bearer ' + os.environ['GH_TOKEN'], 'Accept': 'application/vnd.github+json'})
        with urlopen(request, timeout=30) as response:
            batch = json.load(response)['jobs']
        jobs.extend(batch)
        if len(batch) < 100:
            return jobs
        page += 1


if __name__ == '__main__':
    plan = json.loads(Path(__file__).with_name('v8-behavior-shard-plan.json').read_text())
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as output:
        output.write(summary(fetch_jobs(), plan['assignments']))
