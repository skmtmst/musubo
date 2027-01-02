import json
import re
import unittest
from pathlib import Path

import yaml


class GuardShardsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workflow = yaml.safe_load(Path('.github/workflows/required-pr-gate.yml').read_text())
        cls.job = cls.workflow['jobs']['v8-screen-guard']
        cls.original = json.loads(Path('.github/scripts/v8-guard-original-steps.json').read_text())

    def test_original_checks_run_once_with_unchanged_commands_and_conditions(self):
        names = [x['shard'] for x in self.job['strategy']['matrix']['include']]
        self.assertEqual(set(names), {'inventory', 'defects', 'comparison', 'general'})
        self.assertFalse(self.job['strategy']['fail-fast'])
        steps = self.job['steps']
        for original in self.original:
            found = [step for step in steps if step.get('name') == original['name']]
            self.assertEqual(len(found), 1, original['name'])
            actual = dict(found[0])
            condition = actual.pop('if')
            match = re.search(r" && matrix\.shard == '([^']+)'(?=\s*(?:}})?$)", condition)
            self.assertIsNotNone(match, original['name'])
            self.assertIn(match.group(1), names)
            restored = condition[:match.start()] + condition[match.end():]
            expected = dict(original)
            self.assertEqual(restored, expected.pop('if'), original['name'])
            if original['name'] == 'No new V8 layout or owner-rule defects':
                self.assertEqual(actual['name'], expected['name'])
                self.assertIn('screen-shards.py run --kind comparison', actual['run'])
                self.assertIn('--shard "$PART"', actual['run'])
            else:
                self.assertEqual(actual, expected, original['name'])
        expected_names = {s['name'] for s in self.original}
        targeted_names = {
            'Targeted V8 layout defects on affected routes',
            'Targeted V8 screen inventory on affected routes',
        }
        assigned = [s for s in steps if 'matrix.shard ==' in s.get('if', '') and s.get('name') not in {'Record comparison part', 'Share comparison part evidence'}]
        targeted = [s for s in assigned if s.get('name') in targeted_names]
        self.assertEqual({s['name'] for s in targeted}, targeted_names)
        for step in targeted:
            self.assertIn("steps.scope.outputs.targeted == 'true'", step['if'])
        full_assigned = [s for s in assigned if s.get('name') not in targeted_names]
        self.assertEqual({s['name'] for s in full_assigned}, expected_names)
        self.assertEqual(len(full_assigned), len(expected_names))
        self.assertIn('v8-behavior-guard', self.workflow['jobs']['required-pr-gate']['needs'])
        self.assertNotIn('strategy', self.workflow['jobs']['v8-behavior-guard'])

    def test_gate_can_observe_matrix_result_when_restored(self):
        gate = self.workflow['jobs']['required-pr-gate']
        self.assertNotIn('v8-screen-guard', gate['needs'])
        self.assertEqual(gate['steps'][0]['env']['V8_GUARD_REPORT_ONLY'], 'true')
        self.assertEqual(gate['steps'][0]['env']['V8_SCREEN_GUARD_RESULT'], "${{ fromJSON(toJSON(needs))['v8-screen-guard'].result }}")
        self.assertIn('"$V8_SCREEN_GUARD_RESULT"', gate['steps'][0]['run'])


if __name__ == '__main__':
    unittest.main()
