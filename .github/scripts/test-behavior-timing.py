#!/usr/bin/env python3
"""Timing reporting is observational, attempt-scoped, and handles partial runs."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch
import json
import os
import io
import yaml

spec = importlib.util.spec_from_file_location('timing', Path(__file__).with_name('behavior-timing.py'))
timing = importlib.util.module_from_spec(spec)
spec.loader.exec_module(timing)


def step(name, start=0, end=5, conclusion='success'):
    return {'name': name, 'started_at': f'2026-12-07T00:00:{start:02}Z',
            'completed_at': f'2026-12-07T00:00:{end:02}Z', 'conclusion': conclusion}


class TimingTests(unittest.TestCase):
    def test_phases_failures_skips_and_unrelated_jobs(self):
        jobs = [
            {'name': 'Prepare V8 behavior builds', 'conclusion': 'success', 'steps': [
                step('Install'), step('Build the admin against the visual-qa mock API', 5, 20), step('Pack', 20, 22)]},
            {'name': 'V8 behavior shard post-merge (2/8) / Run behavior checks', 'conclusion': 'failure', 'steps': [
                step('Restore'), step('Check', 5, 15, 'failure'), step('Other check', 15, 15, 'skipped'),
                {'name': 'Unfinished', 'status': 'in_progress'}]},
            {'name': 'Worker', 'steps': [step('Install')]},
        ]
        report = timing.summary(jobs, [{'name': 'Check'}, {'name': 'Other check'}])
        self.assertIn('| success | 5.0s | 15.0s | — | 2.0s |', report)
        self.assertIn('| failure | 5.0s | — | 10.0s | — |', report)
        self.assertIn('Other check | Checks | — | skipped', report)
        self.assertIn('Unfinished | Other | — | in_progress', report)
        self.assertNotIn('Worker', report)

    def test_all_current_preparation_build_steps_are_classified(self):
        root = Path(__file__).resolve().parents[2]
        for filename in ['required-pr-gate.yml', 'v8-post-merge-guard.yml']:
            job = yaml.safe_load((root / '.github/workflows' / filename).read_text())['jobs']['v8-behavior-prepare']
            names = [entry['name'] for entry in job['steps'] if entry.get('name', '').startswith('Build ')]
            for name in names:
                report = timing.summary([{'name': job['name'], 'steps': [step(name)]}], [])
                self.assertIn(f'{name} | Build | 5.0s', report)

    def test_pr_shards_and_missing_duration(self):
        report = timing.summary([{'name': 'V8 behavior shard (8/8) / Run behavior checks', 'conclusion': 'cancelled'}], [])
        self.assertIn('| cancelled | — | — | — | — |', report)
        self.assertIsNone(timing.duration({'started_at': None, 'completed_at': None}))
        skipped = timing.summary([{'name': 'V8 behavior shard (3/8)', 'conclusion': 'skipped'}], [])
        self.assertIn('| V8 behavior shard (3/8) | skipped | — | — | — | — | — |', skipped)

    def test_total_uses_job_elapsed_time_not_sum_of_step_rounding(self):
        job = step('V8 behavior shard (1/8) / Run behavior checks', 0, 30)
        job['steps'] = [step('Install', 0, 5), step('Check', 10, 20)]
        report = timing.summary([job], [{'name': 'Check'}])
        self.assertIn('| success | 5.0s | — | 10.0s | — | 30.0s |', report)

    def test_reporting_is_optional_and_always_runs_after_shard_verdict(self):
        root = Path(__file__).resolve().parents[2]
        for filename in ['required-pr-gate.yml', 'v8-post-merge-guard.yml']:
            job = yaml.safe_load((root / '.github/workflows' / filename).read_text())['jobs']['v8-behavior-guard']
            steps = job['steps']
            report = next(entry for entry in steps if entry.get('name') == 'Summarize behavior runner timings')
            verdict = next(entry for entry in steps if entry.get('name') == 'Require all behavior shards')
            self.assertEqual(report['if'], 'always()')
            self.assertIs(report['continue-on-error'], True)
            self.assertLess(steps.index(verdict), steps.index(report))
            self.assertEqual(job['permissions']['actions'], 'read')

    def test_api_paginates_only_current_attempt(self):
        urls = []
        def fetch(request, **kwargs):
            urls.append(request.full_url)
            count = 100 if len(urls) == 1 else 1
            return io.BytesIO(json.dumps({'jobs': [{}] * count}).encode())
        env = {'GITHUB_API_URL': 'https://api.github.com', 'GITHUB_REPOSITORY': 'test/repo',
               'GITHUB_RUN_ID': '42', 'GITHUB_RUN_ATTEMPT': '3', 'GH_TOKEN': 'fixture'}
        with patch.dict(os.environ, env), patch.object(timing, 'urlopen', fetch):
            self.assertEqual(len(timing.fetch_jobs()), 101)
        self.assertTrue(all('/runs/42/attempts/3/jobs?' in url for url in urls))
        self.assertTrue(urls[1].endswith('page=2'))


if __name__ == '__main__':
    unittest.main()
