#!/usr/bin/env python3
import copy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


screen = load('screen-shards')
receipt = load('screen-receipt')
builds = load('screen-builds')


class ScreenShards(unittest.TestCase):
    def setUp(self):
        self.plan = screen.read(screen.PLAN)
        self.ident = screen.identity('a' * 40, 'b' * 40, self.plan)

    def envelopes(self, kind):
        output = []
        for i, group in enumerate(self.plan[kind]['groups']):
            data = [] if kind == 'inventory' else {}
            for w in self.plan[kind]['widths']:
                for route in group:
                    if kind == 'inventory':
                        data.append({'width': w, 'route': route, 'errors': [], 'newFindings': [], 'existingFindings': []})
                    else:
                        data[f'{w} {route}'] = dict.fromkeys(['failures', 'needsReview', 'existing', 'fixed', 'allowed'], [])
            output.append({'identity': self.ident, 'kind': kind, 'shard': i, 'status': 0, 'data': data})
        return output

    def test_all_original_routes_and_widths_once(self):
        screen.validate_plan(self.plan)
        for kind, count in [('inventory', 831), ('comparison', 272)]:
            rows, bad = screen.aggregate(kind, self.envelopes(kind), self.plan, self.ident)
            self.assertEqual(len(rows), count)
            self.assertFalse(bad)
            broken = copy.deepcopy(self.plan)
            broken[kind]['groups'][0].pop()
            with self.assertRaises(ValueError):
                screen.validate_plan(broken)

    def test_fault_controls_fail_closed(self):
        for kind in screen.KINDS:
            for fault in ['missing', 'duplicate', 'empty', 'old_head', 'wrong_base', 'wrong_run', 'wrong_attempt', 'wrong_plan', 'swapped', 'failed', 'skipped']:
                with self.subTest(kind=kind, fault=fault):
                    data = copy.deepcopy(self.envelopes(kind))
                    if fault == 'missing': data.pop()
                    elif fault == 'duplicate': data.append(copy.deepcopy(data[0]))
                    elif fault == 'empty': data[0]['data'] = [] if kind == 'inventory' else {}
                    elif fault in ['old_head', 'wrong_base', 'wrong_run', 'wrong_attempt', 'wrong_plan']:
                        key = {'old_head':'head', 'wrong_base':'base', 'wrong_run':'run', 'wrong_attempt':'attempt', 'wrong_plan':'plan'}[fault]
                        data[0]['identity'][key] = 'foreign'
                    elif fault == 'swapped': data[0]['data'], data[1]['data'] = data[1]['data'], data[0]['data']
                    else: data[0]['status'] = 1 if fault == 'failed' else 2
                    try:
                        _, bad = screen.aggregate(kind, data, self.plan, self.ident)
                        self.assertTrue(bad)
                    except ValueError:
                        pass

    def test_preserves_existing_measurement_failure_and_detects_new_defect(self):
        data = self.envelopes('inventory')
        data[0]['data'][0]['existingError'] = 'same head/base failure'
        self.assertFalse(screen.aggregate('inventory', data, self.plan, self.ident)[1])
        data[0]['data'][0]['newFindings'] = [{'kind': 'overflow'}]
        self.assertTrue(screen.aggregate('inventory', data, self.plan, self.ident)[1])
        data = self.envelopes('comparison')
        next(iter(data[0]['data'].values()))['needsReview'] = [{'kind':'moved'}]
        self.assertTrue(screen.aggregate('comparison', data, self.plan, self.ident)[1])

    def test_all_worker_receipts_required(self):
        values = [{'identity': self.ident, 'kind': k, 'shard': i, 'status': 'success'}
                  for k, n in [('inventory',4), ('comparison',2), ('general',1), ('defects',1)] for i in range(n)]
        receipt.check(values, 'inventory', self.ident)
        for status in ['failure', 'skipped', 'cancelled']:
            broken = copy.deepcopy(values); broken[0]['status'] = status
            with self.assertRaises(ValueError): receipt.check(broken, 'inventory', self.ident)
        other_failure = copy.deepcopy(values)
        other_failure[0]['status'] = 'failure'
        receipt.check(other_failure, 'general', self.ident)
        with self.assertRaises(ValueError): receipt.check(values[:-1], 'inventory', self.ident)
        with self.assertRaises(ValueError): receipt.check(values + [values[0]], 'inventory', self.ident)

    def test_workflow_preserves_commands_and_runner_bound(self):
        import yaml
        jobs = yaml.safe_load(Path('.github/workflows/v8-post-merge-guard.yml').read_text())['jobs']
        original = screen.read('.github/scripts/v8-screen-before-split.json')
        current = jobs['v8-screen-workers']
        for kind in ['general', 'defects']:
            old = [s['run'] for s in original['steps'] if s.get('if') == "matrix.shard == '" + kind + "'"]
            new = [s['run'] for s in current['steps'] if s.get('if') == "matrix.kind == '" + kind + "'"]
            self.assertEqual(old, new)
        self.assertEqual(jobs['v8-screen-guard']['name'], original['name'])
        keys = list(jobs)
        def ancestors(name):
            needs = jobs[name].get('needs', [])
            if isinstance(needs, str): needs = [needs]
            return set(needs).union(*(ancestors(n) for n in needs))
        pairs = [(i, j) for i, name in enumerate(keys) for j, other in enumerate(keys) if other in ancestors(name)]
        weights = []
        for name in keys:
            matrix = jobs[name].get('strategy', {}).get('matrix', {})
            weights.append(len(matrix.get('include', matrix.get('shard', [0]))))
        maximum = 0
        for subset in range(1 << len(keys)):
            if any(subset & (1 << i) and subset & (1 << j) for i, j in pairs): continue
            maximum = max(maximum, sum(w for i, w in enumerate(weights) if subset & (1 << i)))
        self.assertLessEqual(maximum, 20)
        self.assertEqual(maximum, 16)  # behavior 8 + screen 8; preparation/aggregation cannot overlap these
        verification = yaml.safe_load(Path('.github/workflows/v8-screen-split-validation.yml').read_text())
        self.assertEqual(len(verification['jobs']), 1)
        self.assertLessEqual(19 + len(verification['jobs']), 20)  # existing PR guard bound plus one verifier

    def test_comparison_baseline_has_real_source_difference(self):
        baseline = load('screen-baseline')
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            def git(*args):
                return subprocess.check_output(['git', '-C', str(root), *args], text=True).strip()
            git('init', '-q')
            git('-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', 'commit', '--allow-empty', '-qm', 'initial')
            initial = git('rev-parse', 'HEAD')
            with self.assertRaises(ValueError): baseline.select(root, initial)
            path = root / 'apps/web/src/example.ts'; path.parent.mkdir(parents=True); path.write_text('product')
            git('add', '.')
            git('-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'product')
            current = git('rev-parse', 'HEAD')
            self.assertEqual(baseline.select(root, current), initial)

    def test_builds_reject_foreign_context(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); workspace = root / 'source'; workspace.mkdir()
            subprocess.run(['git','init','-q',str(workspace)],check=True)
            (workspace/'pnpm-lock.yaml').write_text('lock')
            subprocess.run(['git','-C',str(workspace),'add','.'],check=True)
            subprocess.run(['git','-C',str(workspace),'-c','user.name=Fixture','-c','user.email=f@example.invalid','commit','-qm','fixture'],check=True)
            sha = builds.git(workspace, 'rev-parse', 'HEAD')
            for variant, relative in builds.ROOTS.items():
                output = root / relative; output.mkdir(parents=True)
                (output/'friends.html').write_text('<main>Friends</main>')
                (output/builds.META).write_text(json.dumps(builds.context(workspace,variant,sha)))
            builds.validate(workspace,root,sha)
            meta = root / 'head-out' / builds.META
            original = json.loads(meta.read_text())
            for key in ['sha','lockfile','node','env','platform','run','attempt','variant']:
                broken = copy.deepcopy(original); broken[key] = 'foreign'; meta.write_text(json.dumps(broken))
                with self.assertRaises(ValueError): builds.validate(workspace,root,sha)
            meta.write_text(json.dumps(original))
            with self.assertRaises(subprocess.CalledProcessError): builds.validate(workspace,root,'b'*40)
            # A real alternate ancestor exists; reject its build when another base was requested.
            subprocess.run(['git','-C',str(workspace),'-c','user.name=Fixture','-c','user.email=f@example.invalid','commit','--allow-empty','-qm','other revision'],check=True)
            newer = builds.git(workspace, 'rev-parse', 'HEAD')
            for variant in ['head', 'detail']:
                (root / builds.ROOTS[variant] / builds.META).write_text(json.dumps(builds.context(workspace, variant, newer)))
            builds.validate(workspace, root, sha)
            with self.assertRaisesRegex(ValueError, 'base'):
                builds.validate(workspace, root, newer)
            detail = root/'detail-out'/builds.META
            bad = json.loads(detail.read_text());bad['env'].pop('NEXT_PUBLIC_CONVERSATION_AI_ENABLED')
            detail.write_text(json.dumps(bad))
            with self.assertRaises(ValueError): builds.validate(workspace,root,sha)


if __name__ == '__main__': unittest.main()
