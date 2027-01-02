#!/usr/bin/env python3
import copy
import importlib.util
from pathlib import Path
import unittest
import yaml


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


pr = load('pr-comparison')
fixtures = load('test-screen-shards')


class Comparison(unittest.TestCase):
    def test_fail_closed(self):
        fixture = fixtures.ScreenShards()
        fixture.setUp()
        receipts = [dict(part=i, identity=fixture.ident, status='success', active=True) for i in range(2)]
        data = fixture.envelopes('comparison')
        expected = sum(len(group) for group in fixture.plan['comparison']['groups']) * len(fixture.plan['comparison']['widths'])
        self.assertEqual(pr.check(receipts, data, fixture.plan, fixture.ident), expected)
        for fault in ['missing', 'duplicate', 'failure', 'cancelled', 'skipped', 'foreign', 'scope', 'no-data', 'duplicate-data']:
            with self.subTest(fault=fault):
                rs, es = copy.deepcopy(receipts), copy.deepcopy(data)
                if fault == 'missing': rs.pop()
                elif fault == 'duplicate': rs.append(copy.deepcopy(rs[0]))
                elif fault in ['failure', 'cancelled', 'skipped']: rs[0]['status'] = fault
                elif fault == 'foreign': rs[0]['identity']['run'] = 'forged'
                elif fault == 'scope': rs[0]['active'] = False
                elif fault == 'no-data': es.pop()
                elif fault == 'duplicate-data': es.append(copy.deepcopy(es[0]))
                with self.assertRaises(ValueError): pr.check(rs, es, fixture.plan, fixture.ident)
        for r in receipts: r['active'] = False
        self.assertEqual(pr.check(receipts, [], fixture.plan, fixture.ident), 0)
        with self.assertRaises(ValueError): pr.check(receipts, data, fixture.plan, fixture.ident)

    def test_wiring(self):
        jobs = yaml.safe_load(Path('.github/workflows/required-pr-gate.yml').read_text())['jobs']
        matrix = jobs['v8-screen-guard']['strategy']['matrix']['include']
        self.assertEqual([x['part'] for x in matrix if x['shard'] == 'comparison'], [0, 1])
        self.assertIn('v8-screen-guard', jobs['v8-comparison-guard']['needs'])
        self.assertIn('always()', jobs['v8-comparison-guard']['if'])
        self.assertTrue({'worker-unit-checks', 'web-unit-checks', 'v8-behavior-guard'} <= set(jobs['required-pr-gate']['needs']))


if __name__ == '__main__': unittest.main()
