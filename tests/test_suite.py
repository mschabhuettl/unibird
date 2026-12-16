# SPDX-License-Identifier: MPL-2.0
import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
spec = importlib.util.spec_from_file_location("suite", ROOT / "tests/thunderbird.py")
suite = importlib.util.module_from_spec(spec)
spec.loader.exec_module(suite)


class WorkDirectoryTest(unittest.TestCase):
    def test_runs_share_one_parent_a_passed_run_leaves_nothing_a_failed_one_the_latest_three(self):
        with tempfile.TemporaryDirectory() as parent:
            parent = Path(parent)
            (parent / "other").mkdir()
            work = suite.work_directory(parent)
            self.assertEqual(work.parent, parent / "unibird-tests")
            (work / "profile").mkdir()
            suite.finish_work(work, passed=True)
            self.assertFalse(work.exists())
            failed = []
            for age in range(5):
                work = suite.work_directory(parent)
                os.utime(work, (1000 + age, 1000 + age))
                failed.append(work)
                suite.finish_work(work, passed=False)
            self.assertEqual(sorted(path.name for path in (parent / "unibird-tests").iterdir()), sorted(path.name for path in failed[-3:]))
            self.assertTrue((parent / "other").is_dir())

    def test_a_failed_run_never_removes_a_run_still_going(self):
        with tempfile.TemporaryDirectory() as parent:
            running = suite.work_directory(parent)
            os.utime(running, (1, 1))
            for _ in range(4):
                suite.finish_work(suite.work_directory(parent), passed=False)
            self.assertTrue(running.is_dir())


if __name__ == "__main__":
    unittest.main()
