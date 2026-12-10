#!/usr/bin/env python3
"""Exercise the count gate with real child commands, including Node's zero-test success."""
import importlib.util
import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import yaml
import re

SCRIPT = Path(__file__).resolve().with_name('run-counted-guard.py')
SPEC = importlib.util.spec_from_file_location('guard_counts', SCRIPT)
COUNTS = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(COUNTS)


class GuardExecutionCountsTest(unittest.TestCase):
    def run_gate(self, directory, command, policy):
        root = Path(directory)
        script = root / 'step.sh'
        script.write_text(command)
        rules = root / 'policy.json'
        rules.write_text(json.dumps({'steps': {'fixture': policy}}))
        return subprocess.run(['python3', str(SCRIPT), '--policy', str(rules), '--step', 'fixture',
                               str(script)], cwd=root, text=True, capture_output=True)

    def test_name_change_makes_real_node_zero_test_success_fail_gate(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory) / 'fixture.test.mjs'
            for reporter in ['', '--test-reporter=tap']:
                with self.subTest(reporter=reporter):
                    fixture.write_text("import test from 'node:test'; test('selected case', () => {});\n")
                    command = f"node --test {reporter} --test-name-pattern='selected case' fixture.test.mjs"
                    result = self.run_gate(directory, command, {'tap': [1]})
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                    fixture.write_text("import test from 'node:test'; test('renamed case', () => {});\n")
                    raw = subprocess.run(['bash', '-c', command], cwd=directory, capture_output=True, text=True)
                    self.assertEqual(raw.returncode, 0, raw.stderr)
                    gated = self.run_gate(directory, command, {'tap': [1]})
                    self.assertNotEqual(gated.returncode, 0, gated.stdout)
                    self.assertIn('fewer passing tests', gated.stderr)

    def test_reduced_tests_and_missing_second_command_fail(self):
        with tempfile.TemporaryDirectory() as directory:
            Path(directory, 'fixture.test.mjs').write_text(
                "import test from 'node:test'; test('one', () => {}); test('two', () => {});\n")
            command = 'node --test fixture.test.mjs'
            result = self.run_gate(directory, command, {'tap': [2]})
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertNotEqual(self.run_gate(directory, command, {'tap': [3]}).returncode, 0)
            self.assertNotEqual(self.run_gate(directory, command, {'tap': [2, 1]}).returncode, 0)
            self.assertEqual(self.run_gate(directory, command + '\n' + command,
                                           {'tap': [2, 2]}).returncode, 0)

    def test_failed_command_cannot_be_hidden_by_valid_counts(self):
        with tempfile.TemporaryDirectory() as directory:
            result = self.run_gate(directory, 'echo "one"; exit 7',
                                   {'lines': [{'pattern': '^one$', 'minimum': 1}]})
            self.assertEqual(result.returncode, 7)
            pipeline = self.run_gate(directory, 'false | cat',
                                     {'lines': [{'pattern': '.', 'minimum': 1}]})
            self.assertNotEqual(pipeline.returncode, 0)

    def test_empty_output_and_nonpositive_floor_fail(self):
        for policy in ({}, {'tap': []}, {'tap': [0]},
                       {'lines': [{'pattern': '.', 'minimum': 0}]}):
            with self.subTest(policy=policy), tempfile.TemporaryDirectory() as directory:
                self.assertNotEqual(self.run_gate(directory, 'true', policy).returncode, 0)

    def test_reports_reject_empty_reduced_incomplete_missing_or_stale(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, 'results.json')
            rule = {'path': str(path), 'keys': ['results'], 'minimum': 2, 'complete': True}
            valid = {'complete': True, 'results': [{}, {}]}
            policy = {'reports': [rule]}
            path.write_text(json.dumps(valid))
            self.assertEqual(COUNTS.check_evidence('', policy)[str(path)], 2)
            with self.assertRaises(ValueError):
                COUNTS.check_evidence('', policy, path.stat().st_mtime_ns + 1)
            for value in ({'complete': False, 'results': [{}, {}]},
                          {'complete': True, 'results': []},
                          {'complete': True, 'results': [{}]},
                          {'complete': True, 'error': 'failed', 'results': [{}, {}]}):
                path.write_text(json.dumps(value))
                with self.subTest(value=value), self.assertRaises(ValueError):
                    COUNTS.check_evidence('', policy)
            path.unlink()
            with self.assertRaises(OSError):
                COUNTS.check_evidence('', policy)

    def test_each_scene_requires_baseline_sample_count(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, 'speed.json')
            rule = {'path': str(path), 'keys': ['measured'], 'minimum': 2,
                    'complete': True, 'samples': 5}
            valid = {'complete': True, 'measured': [{'samples': [{}] * 5}] * 2}
            path.write_text(json.dumps(valid))
            COUNTS.check_evidence('', {'reports': [rule]})
            valid['measured'][1] = {'samples': [{}] * 4}
            path.write_text(json.dumps(valid))
            with self.assertRaises(ValueError):
                COUNTS.check_evidence('', {'reports': [rule]})

    def test_cli_requires_reports_written_by_this_command(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, 'result.json')
            Path(directory, 'write.py').write_text(
                "from pathlib import Path; Path('result.json').write_text('[{},{}]')\n")
            rule = {'reports': [{'path': str(path), 'minimum': 2}]}
            result = self.run_gate(directory, 'python3 write.py', rule)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            stale = self.run_gate(directory, 'true', rule)
            self.assertNotEqual(stale.returncode, 0)
            self.assertIn('Stale report', stale.stderr)

    def test_failed_or_cancelled_summary_cannot_pass(self):
        for field in ['fail', 'cancelled']:
            text = '\n'.join(['# tests 3', '# pass 2', f'# fail {int(field == "fail")}',
                              f'# cancelled {int(field == "cancelled")}', '# skipped 0',
                              '# duration_ms 1'])
            with self.subTest(field=field), self.assertRaises(ValueError):
                COUNTS.check_evidence(text, {'tap': [1]})

    def assert_connected(self, workflow, policies):
        steps = [s for s in workflow['jobs']['checks']['steps']
                 if 'steps.scope.outputs.' in s.get('if', '') and 'run' in s
                 and s.get('name') != 'Full V8 behavior shard coverage']
        connected = set()
        for step in steps:
            shell = step.get('shell', '')
            prefix = 'python3 .github/scripts/run-counted-guard.py --step '
            self.assertTrue(shell.startswith(prefix) and shell.endswith(' {0}'), step['name'])
            key = shell[len(prefix):-4]
            self.assertNotIn(key, connected)
            connected.add(key)
            policy = policies['steps'][key]
            self.assertEqual(policy['name'], step['name'])
            self.assertTrue(policy.get('tap') or policy.get('reports') or policy.get('lines'))
            self.assertTrue(all(n > 0 for n in policy.get('tap', [])))
            self.assertTrue(all(r['minimum'] > 0 for r in policy.get('reports', [])))
            if 'tap' in policy:
                commands = re.findall(r'(?m)^\s*node\b[^\n]*\s--test(?:\s|$)', step['run'])
                self.assertEqual(len(policy['tap']), len(commands), step['name'])
        self.assertEqual(connected, set(policies['steps']))
        self.assertGreaterEqual(sum(sum(p.get('tap', [])) for k, p in policies['steps'].items()
                                    if k != 'targeted'), policies['baseline']['node_pass'])

    def test_every_behavior_command_is_connected_to_a_positive_policy(self):
        root = SCRIPT.parents[2]
        workflow = yaml.safe_load((root / '.github/workflows/v8-behavior-shard.yml').read_text())
        policies = json.loads(SCRIPT.with_name('v8-behavior-counts.json').read_text())
        self.assert_connected(workflow, policies)
        selected = next(i for i, s in enumerate(workflow['jobs']['checks']['steps'])
                        if 'shell' in s)
        for mutation in ['remove', 'wrong-key']:
            broken = copy.deepcopy(workflow)
            step = broken['jobs']['checks']['steps'][selected]
            if mutation == 'remove':
                del step['shell']
            else:
                step['shell'] = 'python3 .github/scripts/run-counted-guard.py --step navigation-1152 {0}'
            with self.subTest(mutation=mutation), self.assertRaises(AssertionError):
                self.assert_connected(broken, policies)

    def test_historical_successful_logs_and_reduced_pass_counts(self):
        fixtures = json.loads(SCRIPT.with_name('fixtures').joinpath('v8-behavior-counts-from-run.json').read_text())
        policies = json.loads(SCRIPT.with_name('v8-behavior-counts.json').read_text())['steps']
        self.assertEqual(len(fixtures['steps']), 17)
        for key, fixture in fixtures['steps'].items():
            with self.subTest(step=key):
                floors = fixture['minimums']
                self.assertEqual([int(n) for n in re.findall(r'(?m)^# pass (\d+)$',
                                                            fixture['output'])], floors)
                self.assertTrue(all(a >= b for a, b in zip(policies[key]['tap'], floors)))
                self.assertEqual(len(policies[key]['tap']), len(floors))
                COUNTS.check_evidence(fixture['output'], {'tap': floors})
                # Raised floors must reject the older successful run; its evidence stays immutable.
                if policies[key]['tap'] == floors:
                    COUNTS.check_evidence(fixture['output'], {'tap': policies[key]['tap']})
                else:
                    with self.assertRaisesRegex(ValueError, 'fewer passing tests'):
                        COUNTS.check_evidence(fixture['output'], {'tap': policies[key]['tap']})
                too_high = list(policies[key]['tap'])
                too_high[0] += 1
                with self.assertRaises(ValueError):
                    COUNTS.check_evidence(fixture['output'], {'tap': too_high})
                reduced = re.sub(r'(?m)^# pass (\d+)$',
                                 lambda match: '# pass ' + str(int(match[1]) - 1),
                                 fixture['output'], count=1)
                with self.assertRaises(ValueError):
                    COUNTS.check_evidence(reduced, {'tap': floors})

    def test_added_page_success_log_passes_current_policy_and_preserves_coverage(self):
        fixture = json.loads(SCRIPT.with_name('fixtures').joinpath(
            'v8-behavior-added-page-counts.json').read_text())
        policies = json.loads(SCRIPT.with_name('v8-behavior-counts.json').read_text())
        policy = policies['steps']['setup-video']
        self.assertEqual(policy['source_run'], fixture['run'])
        self.assertEqual(policy['source_job'], fixture['job'])
        self.assertEqual(policy['name'], fixture['step'])
        self.assertEqual(policy['tap'], fixture['minimums'])
        workflow = yaml.safe_load((SCRIPT.parents[2] / '.github/workflows/v8-behavior-shard.yml').read_text())
        step = next(s for s in workflow['jobs']['checks']['steps']
                    if s.get('name') == fixture['step'])
        self.assertEqual(step['run'], fixture['command'])
        COUNTS.check_evidence(fixture['output'], policy)
        too_high = dict(policy, tap=[policy['tap'][0] + 1])
        with self.assertRaises(ValueError):
            COUNTS.check_evidence(fixture['output'], too_high)
        reduced = re.sub(r'(?m)^# pass (\d+)$',
                         lambda match: '# pass ' + str(int(match[1]) - 1),
                         fixture['output'], count=1)
        with self.assertRaises(ValueError):
            COUNTS.check_evidence(reduced, policy)
        historical = json.loads(SCRIPT.with_name('fixtures').joinpath(
            'v8-behavior-counts-from-run.json').read_text())
        original_pass = sum(sum(s['minimums']) for s in historical['steps'].values())
        full_pass = sum(sum(p.get('tap', [])) for key, p in policies['steps'].items()
                        if key != 'targeted')
        self.assertGreaterEqual(full_pass, original_pass + sum(fixture['minimums']))

    def test_targeted_run_requires_at_least_one_case_per_selected_file(self):
        output = '\n'.join(['# tests 1', '# pass 1', '# fail 0', '# cancelled 0',
                            '# skipped 0', '# duration_ms 1'])
        policy = {'tap': [1], 'per_selected_file': True}
        for files in ['', 'one.test.mjs two.test.mjs']:
            with patch.dict(os.environ, {'AFFECTED_GUARD_TESTS': files}), self.assertRaises(ValueError):
                COUNTS.check_evidence(output, policy)
        with patch.dict(os.environ, {'AFFECTED_GUARD_TESTS': 'one.test.mjs'}):
            COUNTS.check_evidence(output, policy)

    def test_report_floors_preserve_historical_coverage(self):
        fixtures = json.loads(SCRIPT.with_name('fixtures').joinpath('v8-behavior-counts-from-run.json').read_text())
        policies = json.loads(SCRIPT.with_name('v8-behavior-counts.json').read_text())['steps']
        for key, historical in fixtures['report_floors'].items():
            current = policies[key]['reports']
            self.assertEqual(len(current), len(historical))
            for actual, baseline in zip(current, historical):
                with self.subTest(step=key, report=baseline['path']):
                    self.assertEqual(actual['path'], baseline['path'])
                    self.assertEqual(actual.get('keys'), baseline.get('keys'))
                    self.assertGreaterEqual(actual['minimum'], baseline['minimum'])
                    self.assertGreaterEqual(actual.get('samples', 0), baseline.get('samples', 0))
                    if baseline.get('complete'):
                        self.assertTrue(actual.get('complete'))
                    if baseline.get('fresh'):
                        self.assertTrue(actual.get('fresh'))

    def test_real_artifact_shapes_pass_current_report_policies(self):
        fixtures = json.loads(SCRIPT.with_name('fixtures').joinpath('v8-behavior-counts-from-run.json').read_text())
        policies = json.loads(SCRIPT.with_name('v8-behavior-counts.json').read_text())['steps']
        with tempfile.TemporaryDirectory() as directory:
            for key, policy in policies.items():
                if 'reports' not in policy:
                    continue
                projected = copy.deepcopy(policy['reports'])
                for rule in projected:
                    shape = fixtures['report_shapes'][rule['path']]
                    rows = ([{'samples': [{}] * n} for n in shape['sample_counts']]
                            if 'sample_counts' in shape else [{}] * shape['count'])
                    value = rows
                    for name in reversed(shape['keys']):
                        value = {name: value}
                    if isinstance(value, dict):
                        value.update(shape['flags'])
                    path = Path(directory) / Path(rule['path']).name
                    path.write_text(json.dumps(value))
                    rule['path'] = str(path)
                with self.subTest(step=key):
                    COUNTS.check_evidence('', {'reports': projected})
                    projected[0]['minimum'] += 1
                    with self.assertRaises(ValueError):
                        COUNTS.check_evidence('', {'reports': projected})


if __name__ == '__main__':
    unittest.main()
