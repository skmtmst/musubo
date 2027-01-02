import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = Path(os.environ.get('V8_BEHAVIOR_TEST_WORKFLOW', ROOT / '.github/workflows/required-pr-gate.yml'))


def test_files(step):
    return re.findall(r'apps/web/scripts/v8-guard/[\w.-]+\.test\.mjs', step['run'])


class BehaviorGuardPolicy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workflow = yaml.safe_load(WORKFLOW.read_text())
        cls.jobs = cls.workflow['jobs']
        cls.original = json.loads((ROOT / '.github/scripts/v8-guard-before-split.json').read_text())
        cls.classification = json.loads((ROOT / '.github/scripts/v8-guard-classification.json').read_text())

    def test_behavior_job_is_a_required_gate_dependency(self):
        self.assertIn('v8-behavior-guard', self.jobs)
        gate = self.jobs['required-pr-gate']
        self.assertIn('v8-behavior-guard', gate['needs'])
        step = gate['steps'][0]
        self.assertEqual(step['env']['V8_BEHAVIOR_GUARD_RESULT'], '${{ needs.v8-behavior-guard.result }}')
        self.assertIn('"$V8_BEHAVIOR_GUARD_RESULT"', step['run'])
        for status, expected in [('success', 0), ('skipped', 0), ('failure', 1), ('cancelled', 1)]:
            env = {**os.environ, **{key: 'success' for key in step['env'] if key.endswith('_RESULT')},
                   'V8_GUARD_REPORT_ONLY': 'true', 'V8_BEHAVIOR_GUARD_RESULT': status}
            result = subprocess.run(['bash', '-e', '-c', step['run']], env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, expected, result.stdout + result.stderr)

    def test_all_original_checks_are_assigned_without_weakening(self):
        # This frozen inventory is checked against the executable shard steps by
        # test-v8-behavior-sharding.py (commands, conditions, environment and coverage).
        behavior = json.loads((ROOT / '.github/scripts/v8-behavior-before-shards.json').read_text())
        visual = [dict(step) for step in self.jobs['v8-screen-guard']['steps']]
        for step in visual:
            if 'if' in step:
                step['if'] = re.sub(r" && matrix\.shard == '[^']+'(?=\s*(?:}})?$)", '', step['if'])
        behavior_steps = set(self.classification['behavior_steps'])
        for old in self.original:
            name = old['name']
            if name == 'Broken fixtures must fail the V8 layout guard':
                left = next(x for x in visual if x.get('name') == name)
                right = next(x for x in behavior if x.get('name') == 'Behavior and mixed V8 browser fixtures')
                self.assertEqual(left.get('if'), old.get('if'))
                self.assertEqual(right.get('if'), old.get('if'))
                self.assertEqual(left.get('env'), old.get('env'))
                self.assertEqual(right.get('env'), old.get('env'))
                original_files = test_files(old)
                self.assertEqual(len(original_files), len(set(original_files)))
                records = self.classification['fixtures']
                self.assertEqual(set(original_files), {x['path'] for x in records})
                for category, actual in [('behavior', right), ('visual', left)]:
                    self.assertEqual(test_files(actual), [x for x in original_files if next(y for y in records if y['path'] == x)['category'] == category])
                self.assertEqual(set(test_files(left)) & set(test_files(right)), set())
                continue
            target = behavior if name in behavior_steps else visual
            other = visual if target is behavior else behavior
            found = [x for x in target if x.get('name') == name]
            if name == 'No new V8 layout or owner-rule defects':
                self.assertEqual(len(found), 1)
                self.assertEqual(found[0]['if'], old['if'])
                self.assertIn('screen-shards.py run --kind comparison', found[0]['run'])
                self.assertIn('--shard "$PART"', found[0]['run'])
            else:
                self.assertEqual(found, [old], name)
            self.assertFalse(any(x.get('name') == name for x in other), name)

    def test_github_only_changes_still_run_v8_policy_tests(self):
        changes = self.jobs['changes']
        policy = next(x for x in changes['steps'] if x.get('name') == 'Verify V8 guard policy for every PR')
        self.assertNotIn('if', policy)
        for filename in ('test-v8-report-only.py', 'test-v8-backlog-report.py', 'test-v8-behavior-guard.py', 'test-guard-execution-counts.py'):
            self.assertIn('python3 .github/scripts/' + filename, policy['run'])
        scope = next(x for x in changes['steps'] if x.get('id') == 'scope')
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(['git', 'init', '-q', tmp], check=True)
            def git(*args):
                return subprocess.run(['git', '-C', tmp, *args], check=True, stdout=subprocess.PIPE, text=True).stdout.strip()
            git('config', 'user.email', 'ci-local@example.invalid')
            git('config', 'user.name', 'CI Local')
            Path(tmp, 'README.md').write_text('before\n')
            git('add', 'README.md'); git('commit', '-qm', 'base'); base = git('rev-parse', 'HEAD')
            Path(tmp, '.github').mkdir(); Path(tmp, '.github', 'policy.yml').write_text('changed\n')
            git('add', '.github'); git('commit', '-qm', 'workflow'); head = git('rev-parse', 'HEAD')
            output = Path(tmp, 'output')
            env = {**os.environ, 'BASE_SHA': base, 'HEAD_SHA': head, 'GITHUB_OUTPUT': str(output)}
            subprocess.run(['bash', '-e', '-c', scope['run']], env=env, cwd=tmp, check=True, capture_output=True)
            self.assertIn('full_suite=false', output.read_text())
            for filename in ('test-v8-report-only.py', 'test-v8-backlog-report.py'):
                subprocess.run(['python3', str(ROOT / '.github/scripts' / filename)], cwd=ROOT, check=True, capture_output=True)

    def test_guard_configuration_changes_execute_registered_guards_in_every_mode(self):
        paths = (
            '.github/workflows/required-pr-gate.yml',
            '.github/workflows/v8-post-merge-guard.yml',
            '.github/workflows/v8-nightly-guard.yml',
            '.github/scripts/v8-guard-unregistered.json',
            '.github/scripts/v8-guard-classification.json',
            '.github/scripts/v8-guard-original-steps.json',
            '.github/scripts/select-affected-v8-guards.py',
            '.github/scripts/test-v8-guard-registry.py',
        )
        for path in paths:
            for mode in ('full', 'affected', 'post-merge'):
                with self.subTest(path=path, mode=mode):
                    outputs, jobs = self.run_scope_pipeline(path, mode)
                    self.assertEqual(outputs['full_suite'], 'true')
                    self.assertEqual(outputs['heavy_guard_mode'], 'full')
                    self.assertEqual(outputs['high_risk'], 'true')
                    self.assertEqual(outputs['behavior_guard_run'], 'full')
                    self.assertEqual(jobs['v8-behavior-guard']['run'], 'true')
                    self.assertEqual(jobs['v8-behavior-guard']['targeted'], 'false')
                    self.assertEqual(jobs['v8-screen-guard']['run'], 'true')
        self.assertEqual(self.jobs['web-checks']['if'], "needs.changes.outputs.full_suite == 'true'")

    def test_unrelated_github_and_document_changes_keep_the_fast_policy_path(self):
        for path in ('.github/policy.yml', '.github/workflows/security.yml', 'docs/example.md'):
            with self.subTest(path=path):
                outputs, jobs = self.run_scope_pipeline(path, 'post-merge')
                self.assertEqual(outputs['full_suite'], 'false')
                self.assertEqual(outputs['behavior_guard_run'], 'false')
                self.assertEqual(jobs['v8-behavior-guard']['run'], 'false')

    def run_scope_pipeline(self, path, mode):
        """実際のshell判定を、変更のある一時Gitリポジトリで順につなぐ。"""
        changes = self.jobs['changes']['steps']
        scope = next(s for s in changes if s.get('id') == 'scope')
        heavy = next(s for s in changes if s.get('id') == 'heavy_scope')
        with tempfile.TemporaryDirectory() as tmp:
            def git(*args):
                return subprocess.run(['git', '-C', tmp, *args], check=True,
                                      capture_output=True, text=True).stdout.strip()
            git('init', '-q')
            git('config', 'user.email', 'ci-local@example.invalid')
            git('config', 'user.name', 'CI Local')
            Path(tmp, 'README.md').write_text('base\n')
            git('add', '.')
            git('commit', '-qm', 'base')
            base = git('rev-parse', 'HEAD')
            target = Path(tmp, path)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text('changed\n')
            git('add', '.')
            git('commit', '-qm', 'change')
            head = git('rev-parse', 'HEAD')
            selector = Path(tmp, '.github/scripts/select-affected-v8-guards.py')
            selector.parent.mkdir(parents=True, exist_ok=True)
            selector.write_text((ROOT / '.github/scripts/select-affected-v8-guards.py').read_text())
            env = {**os.environ, 'BASE_SHA': base, 'HEAD_SHA': head,
                   'V8_HEAVY_GUARD_MODE': mode, 'SHARD': 'general'}

            def execute(script, label):
                output = Path(tmp, label)
                subprocess.run(['bash', '-e', '-c', script], cwd=tmp, check=True,
                               env={**env, 'GITHUB_OUTPUT': str(output)}, capture_output=True)
                return dict(line.split('=', 1) for line in output.read_text().splitlines())

            outputs = execute(scope['run'], 'scope-output')
            env['FULL_SUITE'] = outputs['full_suite']
            outputs.update(execute(heavy['run'], 'heavy-output'))
            env['BEHAVIOR_GUARD_RUN'] = outputs['behavior_guard_run']
            env['SCREEN_GUARD_RUN'] = outputs['screen_guard_run']
            jobs = {}
            for job in ('v8-behavior-guard', 'v8-screen-guard'):
                scope_job = 'v8-behavior-prepare' if job == 'v8-behavior-guard' else job
                step = next(s for s in self.jobs[scope_job]['steps'] if s.get('id') == 'scope')
                jobs[job] = execute(step['run'], job + '-output')
            return outputs, jobs


if __name__ == '__main__':
    unittest.main()
