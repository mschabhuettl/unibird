# SPDX-License-Identifier: MPL-2.0
import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import unittest
import unittest.mock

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

    def test_only_directories_the_suite_made_are_removed(self):
        with tempfile.TemporaryDirectory() as parent:
            base = suite.work_directory(parent).parent
            strangers = [base / "not-a-run", base / "run-abcdefgh"]
            for stranger in strangers:
                stranger.mkdir()
                (stranger / "FAILED").write_text("")
                os.utime(stranger / "FAILED", (1, 1))
            for _ in range(5):
                suite.finish_work(suite.work_directory(parent), passed=False)
            # A link named like a run, pointing at a failed-looking directory elsewhere.
            elsewhere = Path(parent) / "elsewhere"
            elsewhere.mkdir()
            (elsewhere / suite.RUN_MARK).write_text("failed\n")
            (base / "run-linkedxx").symlink_to(elsewhere)
            for _ in range(5):
                suite.finish_work(suite.work_directory(parent), passed=False)
            for stranger in strangers:
                self.assertTrue(stranger.is_dir(), stranger.name)
            self.assertTrue(elsewhere.is_dir())

    def test_a_marked_directory_not_named_as_a_run_or_with_a_linked_marker_is_kept(self):
        with tempfile.TemporaryDirectory() as parent:
            base = suite.work_directory(parent).parent
            named = base / "not-a-run"
            named.mkdir()
            (named / suite.RUN_MARK).write_text("failed\n")
            linked = base / "run-markedxx"
            linked.mkdir()
            (Path(parent) / "mark").write_text("failed\n")
            (linked / suite.RUN_MARK).symlink_to(Path(parent) / "mark")
            for path in (named, linked / suite.RUN_MARK):
                os.utime(path, (1, 1), follow_symlinks=False)
            for _ in range(5):
                suite.finish_work(suite.work_directory(parent), passed=False)
            self.assertTrue(named.is_dir(), "a directory not named as a run was removed")
            self.assertTrue(linked.is_dir(), "a run whose marker is a link was removed")

    def test_a_run_is_marked_as_running_when_made(self):
        with tempfile.TemporaryDirectory() as parent:
            work = suite.work_directory(parent)
            self.assertEqual((work / suite.RUN_MARK).read_text(), "running\n")

    def test_a_linked_parent_is_refused(self):
        with tempfile.TemporaryDirectory() as parent:
            (Path(parent) / "elsewhere").mkdir()
            (Path(parent) / "unibird-tests").symlink_to(Path(parent) / "elsewhere")
            with self.assertRaises(SystemExit):
                suite.work_directory(parent)

    def test_a_failed_run_never_removes_a_run_still_going(self):
        with tempfile.TemporaryDirectory() as parent:
            running = suite.work_directory(parent)
            os.utime(running, (1, 1))
            for _ in range(4):
                suite.finish_work(suite.work_directory(parent), passed=False)
            self.assertTrue(running.is_dir())


class BinariesTest(unittest.TestCase):
    def install(self, parent, name):
        directory = Path(parent) / name / "thunderbird"
        directory.mkdir(parents=True)
        (directory / "application.ini").write_text("[App]\nName=Thunderbird\n")
        (directory / "thunderbird").write_text("")
        return directory / "thunderbird"

    def test_installations_come_from_the_environment_else_from_path(self):
        with tempfile.TemporaryDirectory() as parent:
            first, second = self.install(parent, "esr"), self.install(parent, "rel")
            with unittest.mock.patch.dict(os.environ, {"UNIBIRD_THUNDERBIRD": f"{first}{os.pathsep}{second}"}):
                self.assertEqual(suite.binaries(), [first.resolve(), second.resolve()])
            bin_dir = Path(parent) / "bin"
            bin_dir.mkdir()
            (bin_dir / "thunderbird").symlink_to(first)
            first.chmod(0o755)
            environment = {key: value for key, value in os.environ.items() if key != "UNIBIRD_THUNDERBIRD"}
            with unittest.mock.patch.dict(os.environ, {**environment, "PATH": str(bin_dir)}, clear=True):
                self.assertEqual(suite.binaries(), [first.resolve()])

    def test_a_binary_outside_an_unpacked_thunderbird_is_refused(self):
        with tempfile.TemporaryDirectory() as parent:
            wrapper = Path(parent) / "thunderbird"
            wrapper.write_text("#!/bin/sh\n")
            with unittest.mock.patch.dict(os.environ, {"UNIBIRD_THUNDERBIRD": str(wrapper)}):
                with self.assertRaises(SystemExit):
                    suite.binaries()
            with unittest.mock.patch.dict(os.environ, {"PATH": str(Path(parent) / "empty")}, clear=True):
                with self.assertRaises(SystemExit):
                    suite.binaries()


if __name__ == "__main__":
    unittest.main()
