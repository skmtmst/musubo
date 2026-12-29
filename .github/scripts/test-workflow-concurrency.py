"""画面分割の検証が同じPRの古い実行だけを取り消すことを検査する。"""
from pathlib import Path
import unittest
import yaml

ROOT = Path(__file__).resolve().parents[2]


class ConcurrencyTests(unittest.TestCase):
    def test_screen_validation_is_scoped_to_pull_request(self):
        workflow = yaml.safe_load(
            (ROOT / ".github/workflows/v8-screen-split-validation.yml").read_text()
        )
        self.assertEqual(set(workflow.get("on", workflow.get(True))), {"pull_request"})
        concurrency = workflow["concurrency"]
        self.assertIs(concurrency["cancel-in-progress"], True)
        # SHAを含めると更新前と別のグループになり、取り消せない。
        self.assertEqual(
            concurrency["group"],
            "v8-screen-split-validation-${{ github.event.pull_request.number }}",
        )
        self.assertEqual(set(workflow["jobs"]), {"screen-equivalence"})


if __name__ == "__main__":
    unittest.main()
