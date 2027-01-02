#!/usr/bin/env python3
"""Exercise fail-closed aggregation, unchanged coverage and target-SHA deployment proof."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import unittest
from collections import Counter
import yaml

ROOT = Path(__file__).resolve().parents[2]

def load(name):
    spec = importlib.util.spec_from_file_location(name.replace('-', '_'), ROOT / '.github/scripts' / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

gate = load('check-post-merge-guard')
aggregate = load('check-behavior-shards')

def workflow(name):
    return yaml.safe_load((ROOT / '.github/workflows' / name).read_text())

class BehaviorSharding(unittest.TestCase):
    def test_aggregator_requires_every_dependency(self):
        needs = {name: {'result': 'success'} for name in aggregate.REQUIRED}
        for filename in ['required-pr-gate.yml', 'v8-post-merge-guard.yml']:
            job = workflow(filename)['jobs']['v8-behavior-guard']
            self.assertTrue(set(aggregate.REQUIRED) <= set(job['needs']))
            self.assertIn('always()', job['if'])
            step = next(s for s in job['steps'] if s.get('name') == 'Require all behavior shards')
            self.assertEqual(step['env']['NEEDS_JSON'], '${{ toJSON(needs) }}')
            for key in aggregate.REQUIRED:
                for status in ['success', 'skipped', 'failure', 'cancelled', 'in_progress', None, 'missing']:
                    fixture = copy.deepcopy(needs)
                    if status == 'missing': fixture.pop(key)
                    else: fixture[key]['result'] = status
                    p = subprocess.run(['python3', str(ROOT / '.github/scripts/check-behavior-shards.py')], env={**os.environ, 'NEEDS_JSON': json.dumps(fixture)}, capture_output=True)
                    self.assertEqual(p.returncode, 0 if status == 'success' else 1, (filename, key, status))

    def test_explicit_shards_and_runner_bound(self):
        pr = workflow('required-pr-gate.yml')['jobs']
        self.assertEqual(pr['v8-behavior-prepare']['needs'], ['changes'])
        for number in range(1, 9):
            self.assertEqual(pr[f'v8-behavior-shard-{number}']['needs'], ['changes', 'v8-behavior-prepare'])
        self.assertTrue({'worker-unit-checks', 'web-unit-checks', 'v8-behavior-guard'} <= set(pr['required-pr-gate']['needs']))
        for filename in ['required-pr-gate.yml', 'v8-post-merge-guard.yml']:
            jobs = workflow(filename)['jobs']
            for number in range(1, 9):
                job = jobs[f'v8-behavior-shard-{number}']
                self.assertEqual(job['uses'], './.github/workflows/v8-behavior-shard.yml')
                self.assertEqual(job['with']['shard'], number)
                self.assertEqual(job['with']['artifact'], '${{ needs.v8-behavior-prepare.outputs.artifact }}')
                self.assertEqual(job['with']['checkout_sha'], '${{ needs.v8-behavior-prepare.outputs.checkout_sha }}')
                self.assertIn('v8-behavior-prepare', job['needs'])
        # phase 1: 4+4 unit workers, seven other checks, four screen workers = 19.
        # phase 2: both unit matrices finished, eight behavior workers replace them = 19.
        self.assertEqual(len(pr['worker-unit-checks']['strategy']['matrix']['shard']), 4)
        self.assertEqual(len(pr['web-unit-checks']['strategy']['matrix']['shard']), 4)
        self.assertEqual(len(pr['v8-screen-guard']['strategy']['matrix']['shard']), 4)
        fixed = set(pr) - {'changes','worker-unit-checks','web-unit-checks','v8-screen-guard','v8-behavior-prepare','v8-behavior-guard','required-pr-gate'} - {f'v8-behavior-shard-{i}' for i in range(1,9)}
        self.assertEqual(len(fixed), 7)
        self.assertLessEqual(len(fixed)+4+8+1, 20)

    def test_original_commands_files_and_conditions_are_preserved(self):
        original = json.loads((ROOT / '.github/scripts/v8-behavior-before-shards.json').read_text())
        steps = workflow('v8-behavior-shard.yml')['jobs']['checks']['steps']
        plan = json.loads((ROOT / '.github/scripts/v8-behavior-shard-plan.json').read_text())['assignments']
        for old in original:
            parts = [next(s for s in steps if s.get('name') == entry['name']) for entry in plan if entry['original'] == old['name']]
            self.assertTrue(parts, old['name'])
            for part in parts:
                entry = next(e for e in plan if e['name'] == part['name'])
                self.assertIn(entry['shard'], range(1,9))
                self.assertIn(f"inputs.shard == {entry['shard']}", part['if'])
                cond = part['if'].split(' && inputs.shard == ')[0].removeprefix('${{ (').removesuffix(')')
                expected = old['if'].removeprefix('${{').removesuffix('}}').strip()
                self.assertEqual(cond, expected, old['name'])
                self.assertEqual(part.get('env'), {k:v.replace('needs.changes.outputs.affected_guard_tests', 'inputs.affected_guard_tests') if isinstance(v,str) else v for k,v in old.get('env',{}).items()} or None)
                self.assertEqual(part.get('id'), old.get('id'))
            if len(parts) == 1:
                self.assertEqual(parts[0]['run'], old['run'])
            elif old['name'] == 'No permission copy flashes during navigation':
                flash = [p for p in parts if 'permission-flash.test.mjs' in p['run']]
                nav = [p for p in parts if 'permission-navigation.test.mjs' in p['run']]
                self.assertEqual(len(flash), 1);self.assertEqual(len(nav), 2)
                self.assertEqual(sum("--test-name-pattern=' 1152 API'" in p['run'] for p in nav), 1)
                self.assertEqual(sum("--test-skip-pattern=' 1152 API'" in p['run'] for p in nav), 1)
                self.assertTrue(all('--test-concurrency=1' in p['run'] for p in parts))
            else:
                files = lambda cmd: Counter(re.findall(r'[\w/.-]+\.test\.mjs', cmd))
                self.assertEqual(sum((files(p['run']) for p in parts), Counter()), files(old['run']))
                for part in parts:
                    self.assertTrue(all(line.startswith('node apps/web/scripts/v8-guard/browser-host.mjs --test --test-concurrency=1 ') for line in part['run'].splitlines()))
        self.assertEqual(len(plan), len({entry['name'] for entry in plan}))

    def test_added_page_guards_run_in_shared_shard_before_coverage_marker(self):
        name = 'Setup chip navigation and style choice video layout'
        steps = workflow('v8-behavior-shard.yml')['jobs']['checks']['steps']
        plan = json.loads((ROOT / '.github/scripts/v8-behavior-shard-plan.json').read_text())['assignments']
        step = next(s for s in steps if s.get('name') == name)
        assignment = next(entry for entry in plan if entry['name'] == name)
        self.assertEqual(assignment['shard'], 5)
        self.assertEqual(step['if'], "${{ (steps.scope.outputs.run == 'true') && inputs.shard == 5 }}")
        self.assertEqual(step['env'], {'V8_GUARD_BASE': 'http://127.0.0.1:4310', 'V8_GUARD_DETAIL_OUT': '/tmp/detail-out'})
        files = ['apps/web/scripts/v8-guard/setup-chip-navigation.test.mjs',
                 'apps/web/scripts/v8-guard/style-choice-video-layout.test.mjs']
        self.assertEqual(step['run'], 'node apps/web/scripts/v8-guard/browser-host.mjs --test --test-concurrency=1 ' + ' '.join(files))
        for filename in files:
            self.assertEqual(sum(s.get('run', '').count(filename) for s in steps), 1)
        self.assertLess(steps.index(step), next(i for i, s in enumerate(steps) if s.get('name') == 'Full V8 behavior shard coverage'))
        scoped = {s['name'] for s in steps if 'inputs.shard ==' in s.get('if', '')}
        self.assertEqual(scoped, {entry['name'] for entry in plan})
        for filename in ['required-pr-gate.yml', 'v8-post-merge-guard.yml']:
            caller = workflow(filename)['jobs']['v8-behavior-shard-5']
            self.assertEqual(caller['uses'], './.github/workflows/v8-behavior-shard.yml')
            self.assertEqual(caller['with']['shard'], assignment['shard'])
            self.assertEqual(caller['with']['full'], '${{ needs.v8-behavior-prepare.outputs.run }}')

    def test_prepared_builds_round_trip_and_reject_corruption(self):
        import tempfile
        import tarfile
        import io
        package = load('package-behavior-builds')
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source, target, tmp_source, tmp_target = [root/name for name in ['source','target','tmp-source','tmp-target']]
            for directory in [source,target,tmp_source,tmp_target]:directory.mkdir()
            subprocess.run(['git','init','-q',str(source)],check=True)
            subprocess.run(['git','-C',str(source),'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','fixture'],check=True)
            sha=subprocess.check_output(['git','-C',str(source),'rev-parse','HEAD'],text=True).strip()
            for base, name in [(source,'apps/web/out/page.html'),(source,'packages/shared/dist/index.js'),(tmp_source,'head-out/page.html'),(tmp_source,'detail-out/page.html'),(tmp_source,'base/apps/web/out/page.html')]:
                path=base/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_text(name)
            archive=root/'builds.tar'
            package.transfer('pack',source,tmp_source,archive)
            package.transfer('unpack',target,tmp_target,archive,sha)
            self.assertEqual((target/'apps/web/out/page.html').read_text(),'apps/web/out/page.html')
            self.assertEqual((target/'packages/shared/dist/index.js').read_text(),'packages/shared/dist/index.js')
            self.assertEqual((tmp_target/'base/apps/web/out/page.html').read_text(),'base/apps/web/out/page.html')
            with self.assertRaisesRegex(ValueError,'revision mismatch'):package.transfer('unpack',target,tmp_target,archive,'b'*40)
            with tarfile.open(archive,'r') as bundle:records=[(member,bundle.extractfile(member).read()) for member in bundle.getmembers()]
            with tarfile.open(archive,'w') as bundle:
                for member,data in records:
                    if member.name.endswith('head-out/page.html'):data=b'corrupted';member.size=len(data)
                    bundle.addfile(member,io.BytesIO(data))
            with self.assertRaisesRegex(ValueError,'hash mismatch'):package.transfer('unpack',root/'corrupt-target',root/'corrupt-temp',archive,sha)
            with self.assertRaisesRegex(ValueError,'must be empty'):package.transfer('unpack',target,tmp_target,archive,sha)

    def test_deploy_blocks_each_missing_failed_or_skipped_shard(self):
        sha = 'a'*40
        run = {'id': 101, 'run_attempt': 1, 'head_sha': sha, 'status': 'completed', 'conclusion': 'success', 'created_at': '2026-12-06T00:00:00Z'}
        def step(name): return {'name':name, 'status':'completed', 'conclusion':'success'}
        agg = {'id':1,'name':gate.POST_MERGE_BEHAVIOR_JOB,'run_id':101,'run_attempt':1,'status':'completed','conclusion':'success','steps':[step('Require all behavior shards'),step(gate.FULL_SHARD_STEP)]}
        shards = [{'id':i+1,'name':f'V8 behavior shard post-merge ({i}/8) / Run behavior checks','run_id':101,'run_attempt':1,'status':'completed','conclusion':'success','steps':[step(gate.FULL_SHARD_STEP)]} for i in range(1,9)]
        plan = json.loads((ROOT / '.github/scripts/v8-behavior-shard-plan.json').read_text())
        for i, shard in enumerate(shards, 1):
            shard['steps'] += [step(e['name']) for e in plan['assignments'] if e['shard']==i and e['original']!='Targeted V8 behavior checks for affected screens']
        def inspect(jobs, target=sha):
            return gate.inspect_post_merge_behavior_job(repo='test/repo',sha=target,runs_fetcher=lambda *a:[run],jobs_fetcher=lambda *a:jobs)[0]
        self.assertEqual(inspect([agg]+shards), 'passed')
        self.assertEqual(inspect([agg]+shards, 'b'*40), 'missing')
        for i in range(8):
            for mutation in ['missing','failure','skipped','cancelled','older_attempt','marker_skipped','assigned_step_skipped','different_run']:
                jobs=copy.deepcopy(shards)
                if mutation=='missing':jobs.pop(i)
                elif mutation=='older_attempt':jobs[i]['run_attempt']=0
                elif mutation=='different_run':jobs[i]['run_id']=102
                elif mutation=='marker_skipped':jobs[i]['steps'][0]['conclusion']='skipped'
                elif mutation=='assigned_step_skipped':jobs[i]['steps'][1]['conclusion']='skipped'
                else:jobs[i]['conclusion']=mutation
                self.assertEqual(inspect([agg]+jobs),'failed',(i,mutation))
                ok,msg=gate.evaluate(mode_raw='post-merge',delivery_mode='apply',repo='test/repo',sha=sha,runs_fetcher=lambda *a:[run],jobs_fetcher=lambda *a:[agg]+jobs)
                self.assertFalse(ok);self.assertIn('不合格',msg)

if __name__ == '__main__': unittest.main()
