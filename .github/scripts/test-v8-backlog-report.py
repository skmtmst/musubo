import copy
import importlib.util
import json
import re
import unittest
from pathlib import Path
from unittest.mock import patch
import yaml

spec = importlib.util.spec_from_file_location('v8_report', '.github/scripts/v8-backlog-report.py')
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)


class BacklogTest(unittest.TestCase):
    def test_nightly_runs_identical_guard(self):
        required = yaml.safe_load(Path('.github/workflows/required-pr-gate.yml').read_text())['jobs']['v8-screen-guard']
        nightly = yaml.safe_load(Path('.github/workflows/v8-nightly-guard.yml').read_text())['jobs']['v8-screen-guard']
        required = copy.deepcopy(required)
        required['steps'] = [s for s in required['steps'] if s.get('name') not in {'Record comparison part', 'Share comparison part evidence'}]
        required.pop('needs')
        required.pop('if')
        required.pop('strategy')
        required['name'] = 'V8 screen guard'
        for step in required['steps']:
            if step.get('uses', '').startswith('actions/upload-artifact@'):
                step['with']['name'] = step['with']['name'].replace('-${{ matrix.shard }}', '').replace('-${{ matrix.part }}', '')
            if 'if' in step:
                # PR-side targeted mode (Plan B) shares setup/upload steps without weakening full runs.
                step['if'] = (
                    step['if']
                    .replace(
                        "(steps.scope.outputs.run == 'true' || steps.scope.outputs.targeted == 'true')",
                        "steps.scope.outputs.run == 'true'",
                    )
                    .replace(
                        "steps.scope.outputs.run == 'true' || steps.scope.outputs.targeted == 'true'",
                        "steps.scope.outputs.run == 'true'",
                    )
                )
        targeted_steps = [
            step
            for step in required['steps']
            if step.get('name') in (
                'Targeted V8 layout defects on affected routes',
                'Targeted V8 screen inventory on affected routes',
            )
        ]
        self.assertEqual(len(targeted_steps), 2)
        for step in targeted_steps:
            self.assertIn("steps.scope.outputs.targeted == 'true'", step['if'])
            required['steps'].remove(step)
        extra = [step for step in nightly['steps'] if step.get('name') == 'Additional V8 browser alignment checks']
        self.assertEqual(len(extra), 1)
        for filename in (
            'friends-star-align.test.mjs',
            'customer-info-panel-align.test.mjs',
            'inherited-font-patrol.test.mjs',
            'account-edit-disclosure.test.mjs',
            'account-registration-clearance.test.mjs',
            'dashboard-token-expiry.test.mjs',
            'style-entry-hit.test.mjs',
        ):
            self.assertIn(filename, extra[0]['run'])
        self.assertIn("matrix.shard == 'general'", extra[0]['if'])
        nightly['steps'].remove(extra[0])
        specs = [step for step in nightly['steps'] if step.get('name') == 'Additional V8 settings browser specs']
        self.assertEqual(len(specs), 1)
        for filename in (
            'apps/web/src/v8/settings/features/collapsed-height.spec.mjs',
            'apps/web/src/v8/settings/sns/settings-title-alignment.spec.mjs',
        ):
            self.assertIn(filename, specs[0]['run'])
        self.assertIn("matrix.shard == 'general'", specs[0]['if'])
        nightly['steps'].remove(specs[0])
        nightly.pop('strategy')
        nightly['name'] = 'V8 screen guard'
        for step in nightly['steps']:
            if 'if' in step:
                step['if'] = re.sub(r" && matrix\.shard == '[^']+'(?=\s*(?:}})?$)", '', step['if'])
            if step.get('uses', '').startswith('actions/upload-artifact@'):
                step['with']['name'] = step['with']['name'].replace('-${{ matrix.shard }}', '').replace('-${{ matrix.part }}', '')
        scope = next(step for step in nightly['steps'] if step.get('id') == 'scope')
        self.assertIn('git rev-list -n 1 --first-parent --before="24 hours ago" HEAD', scope['run'])
        self.assertIn('compare=true', scope['run'])
        base = next(step for step in nightly['steps'] if step.get('name') == 'Build the base admin against the same mock API')
        self.assertEqual(base['env']['BASE_SHA'], '${{ steps.scope.outputs.base_sha }}')
        # The selection of the comparison base is intentionally different at night.
        nightly['steps'][1] = copy.deepcopy(required['steps'][1])
        nightly_base = next(step for step in nightly['steps'] if step.get('name') == 'Build the base admin against the same mock API')
        nightly_base['env']['BASE_SHA'] = '${{ github.event.pull_request.base.sha }}'
        original = json.loads(Path('.github/scripts/v8-guard-before-split.json').read_text())
        required['steps'] = required['steps'][:10] + original + required['steps'][-2:]
        self.assertEqual(required, nightly)

    def test_failed_steps_only_and_no_logs(self):
        run = {'id': 2}
        jobs = [{'name': 'V8 screen guard', 'conclusion': 'failure', 'steps': [
            {'name': 'broken', 'conclusion': 'failure'}, {'name': 'ok', 'conclusion': 'success'}]}]
        with patch.object(report, 'pages', return_value=jobs):
            self.assertEqual(report.failed_steps(run), ['broken'])
            jobs[0]['conclusion'] = 'success'
            self.assertEqual(report.failed_steps(run), [])

    def test_merged_final_head_only(self):
        pr = {'number': 5, 'title': 'title', 'merged_at': '2026-11-26', 'base': {'ref': 'codex/development'}, 'head': {'sha': 'abc'}}
        run = {'id': 2, 'event': 'pull_request', 'name': 'Required PR gate', 'pull_requests': [{'number': 5, 'head': {'sha': 'abc'}}]}
        with patch.object(report, 'failed_steps', return_value=['broken']), patch.object(report, 'save_entry') as save:
            report.pr_record(pr, run)
            save.assert_called_once()
            pr['merged_at'] = None
            report.pr_record(pr, run)
            self.assertEqual(save.call_count, 1)
            pr['merged_at'] = '2026-11-26'
            run['pull_requests'][0]['head']['sha'] = 'old'
            report.pr_record(pr, run)
            self.assertEqual(save.call_count, 1)

    def test_duplicate_comment_is_not_added(self):
        issue = {'number': 12, 'title': report.TITLE}
        with patch.object(report, 'pages', side_effect=[[issue], [{'body': '<!-- v8-backlog:pr-5 -->'}]]), patch.object(report, 'api') as api:
            report.save_entry('pr-5', 'PR #5 title', ['broken'], {'id': 1})
            api.assert_not_called()

    def test_failed_record_creates_issue_and_comment(self):
        with patch.object(report, 'pages', side_effect=[[], []]), patch.object(report, 'api', side_effect=[{'number': 8}, {}]) as api:
            report.save_entry('pr-5', 'PR #5 title', ['broken'], {'id': 4, 'created_at': '2026-11-26T00:00:00Z'})
            self.assertEqual(api.call_count, 2)
            body = api.call_args.args[2]['body']
            self.assertIn('<!-- v8-backlog:pr-5 -->', body)
            self.assertIn('broken', body)
            self.assertIn('/actions/runs/4', body)

    def test_night_uses_japan_date(self):
        run = {'id': 4, 'status': 'completed', 'name': 'V8 nightly guard', 'event': 'schedule', 'head_branch': 'codex/development', 'created_at': '2026-11-26T17:00:00Z'}
        with patch.object(report, 'failed_steps', return_value=['broken']), patch.object(report, 'save_entry') as save:
            report.process_run(run)
            self.assertEqual(save.call_args.args[0], 'night-2026-11-27')

    def test_post_merge_records_screen_guard_failures_only(self):
        run = {
            'id': 9,
            'status': 'completed',
            'name': 'V8 post-merge guard',
            'event': 'push',
            'head_branch': 'codex/development',
            'head_sha': 'abcdef1234567890',
        }
        jobs = [
            {
                'name': 'V8 behavior guard (post-merge)',
                'conclusion': 'failure',
                'steps': [{'name': 'Behavior and mixed V8 browser fixtures', 'conclusion': 'failure'}],
            },
            {
                'name': 'V8 screen guard post-merge (comparison)',
                'conclusion': 'failure',
                'steps': [{'name': 'No new V8 layout or owner-rule defects', 'conclusion': 'failure'}],
            },
            {
                'name': 'V8 screen guard post-merge (inventory)',
                'conclusion': 'success',
                'steps': [{'name': 'Inventory edge insets, folder dots and page actions on all admin screens', 'conclusion': 'success'}],
            },
        ]
        with patch.object(report, 'pages', return_value=jobs):
            self.assertEqual(report.failed_steps(run), ['No new V8 layout or owner-rule defects'])
        with patch.object(report, 'failed_steps', return_value=['No new V8 layout or owner-rule defects']), patch.object(report, 'save_entry') as save:
            report.process_run(run)
            save.assert_called_once_with(
                'post-merge-abcdef1234',
                '本線後見張り abcdef1234',
                ['No new V8 layout or owner-rule defects'],
                run,
            )

    def test_success_does_not_create_issue(self):
        with patch.object(report, 'api') as api, patch.object(report, 'pages') as pages:
            report.save_entry('night-2026-11-27', 'night', [], {'id': 1})
            api.assert_not_called()
            pages.assert_not_called()


if __name__ == '__main__':
    unittest.main()
