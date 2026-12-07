#!/usr/bin/env python3
"""Preserve PR checks while keeping release-only gates manual and weekly."""
from pathlib import Path
import subprocess
import os
import unittest
import yaml

ROOT = Path(__file__).resolve().parents[2]

class ReleaseReadiness(unittest.TestCase):
    def test_only_manual_and_weekly_night_triggers(self):
        workflow = yaml.safe_load((ROOT / '.github/workflows/release-readiness.yml').read_text())
        events = workflow.get('on', workflow.get(True))
        self.assertEqual(set(events), {'workflow_dispatch', 'schedule'})
        self.assertEqual(events['schedule'], [{'cron': '0 12 * * 0'}])
        self.assertTrue(events['workflow_dispatch']['inputs']['release_sha']['required'])
        jobs = workflow['jobs']
        self.assertEqual(set(jobs), {'revision', 'speed', 'layout'})
        for name in ['speed', 'layout']:
            self.assertEqual(jobs[name]['needs'], 'revision')
            checkout = next(s for s in jobs[name]['steps'] if s.get('uses', '').startswith('actions/checkout@'))
            self.assertEqual(checkout['with']['ref'], '${{ needs.revision.outputs.sha }}')
        speed = next(s for s in jobs['speed']['steps'] if s.get('env', {}).get('SCALE_RELEASE_GATE'))
        self.assertEqual(speed['env']['SCALE_RELEASE_GATE'], '1')
        self.assertEqual(speed['env']['SCALE_FACTOR'], '1')
        self.assertEqual(speed['env']['SCALE_THRESHOLD_MS'], '3000')
        self.assertIn('scale:benchmark', speed['run'])
        self.assertTrue(any('layout-overflow.mjs' in s.get('run', '') for s in jobs['layout']['steps']))
        self.assertFalse(any('next_changed' in s.get('run', '') for s in jobs['layout']['steps']))

    def test_manual_candidate_validation_rejects_non_immutable_refs(self):
        workflow = yaml.safe_load((ROOT / '.github/workflows/release-readiness.yml').read_text())
        validation = workflow['jobs']['revision']['steps'][0]['run']
        for value, expected in [('a' * 40, 0), ('', 1), ('main', 1), ('a' * 39, 1), ('a' * 41, 1), ('$(false)', 1)]:
            result = subprocess.run(['bash', '-c', validation], env={**os.environ, 'EVENT_NAME': 'workflow_dispatch', 'RELEASE_SHA': value}, capture_output=True)
            self.assertEqual(result.returncode, expected, value)
        result = subprocess.run(['bash', '-c', validation], env={**os.environ, 'EVENT_NAME': 'schedule', 'RELEASE_SHA': ''}, capture_output=True)
        self.assertEqual(result.returncode, 0)

    def test_release_only_gates_stay_out_of_pr_and_deploy(self):
        current = (ROOT / '.github/workflows/required-pr-gate.yml').read_text()
        self.assertNotIn('next-version.mjs', current)
        self.assertNotIn('SCALE_RELEASE_GATE', current)
        production = (ROOT / '.github/workflows/deploy-cloudflare-production.yml').read_text()
        self.assertNotIn('SCALE_RELEASE_GATE', production)

    def test_scale_report_enforcement_does_not_depend_on_candidate_gate_support(self):
        import copy
        import json
        import tempfile
        workflow = yaml.safe_load((ROOT / '.github/workflows/release-readiness.yml').read_text())
        script = next(step['run'] for step in workflow['jobs']['speed']['steps'] if step.get('name') == 'Validate measured release thresholds')
        report = {'counts': {'friends': 50000}, 'results': [{'key': 'dashboard' if i == 0 else str(i), 'path': '/api/dashboard/overview?period=last30', 'status': 200, 'runsMs': [20.0]} for i in range(9)]}
        cases = [(report, True)]
        for mutation in ['slow', 'http', 'empty', 'missing', 'friends', 'nan', 'old-period']:
            broken = copy.deepcopy(report)
            if mutation == 'slow': broken['results'][0]['runsMs'] = [3000.1]
            elif mutation == 'http': broken['results'][0]['status'] = 500
            elif mutation == 'empty': broken['results'][0]['runsMs'] = []
            elif mutation == 'missing': broken['results'].pop()
            elif mutation == 'friends': broken['counts']['friends'] = 2000
            elif mutation == 'old-period': broken['results'][0]['path'] = '/api/dashboard/overview?period=30d'
            elif mutation == 'nan': broken['results'][0]['runsMs'] = [float('nan')]
            cases.append((broken, False))
        with tempfile.TemporaryDirectory() as directory:
            for data, expected in cases:
                (Path(directory) / 'release-scale.json').write_text(json.dumps(data))
                result = subprocess.run(['bash', '-c', script], env={**os.environ, 'RUNNER_TEMP': directory}, capture_output=True)
                self.assertEqual(result.returncode == 0, expected, data)


if __name__ == '__main__':
    unittest.main()
