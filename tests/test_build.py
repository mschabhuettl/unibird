# SPDX-License-Identifier: MPL-2.0
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]


class BuildTests(unittest.TestCase):
    def test_reproducible_allowlisted_packages(self):
        def build():
            subprocess.run([sys.executable, ROOT / "scripts/build.py"], cwd=ROOT, check=True, capture_output=True)
            return {path.name: hashlib.sha256(path.read_bytes()).hexdigest()
                    for path in (ROOT / "dist").iterdir() if path.suffix in (".xpi", ".gz", ".deb")}
        self.assertEqual(build(), build())
        version = json.loads((ROOT / "addon/manifest.json").read_text())["version"]
        with zipfile.ZipFile(ROOT / f"dist/unibird-{version}.xpi") as archive:
            names = archive.namelist()
            self.assertIn("manifest.json", names)
            self.assertIn(b"var UNIVERSITY", archive.read("experiment/api.js"))
            self.assertIn(b"var Policy", archive.read("experiment/api.js"))
            # Written out: a stray file under addon/ must fail here, not ship.
            expected = {"manifest.json", "LICENSE", "autologin.js", "background.js", "blocked.html", "fill.js", "gateway.js",
                        "options.html", "policy.js", "popup.html", "style.css", "totp.js", "ui.js", "university.js",
                        "experiment/api.js", "experiment/schema.json", "icons/bird.svg",
                        "_locales/de/messages.json", "_locales/en/messages.json"}
            self.assertEqual(set(names), expected)
            self.assertEqual(len(names), len(set(names)))
        with tarfile.open(ROOT / f"dist/unibird-helper-{version}.tar.gz") as archive:
            self.assertEqual({Path(name).name for name in archive.getnames()},
                             {"unibird.py", "install.py", "uninstall.py", "README.md", "README.de.md", "LICENSE"})

    def test_the_debian_package_installs_the_helper_for_all_users(self):
        subprocess.run([sys.executable, ROOT / "scripts/build.py"], cwd=ROOT, check=True, capture_output=True)
        manifest = json.loads((ROOT / "addon/manifest.json").read_text())
        version = manifest["version"]
        data = (ROOT / f"dist/unibird-helper_{version}_all.deb").read_bytes()
        self.assertTrue(data.startswith(b"!<arch>\n"))
        members, offset = {}, 8
        while offset < len(data):
            header = data[offset:offset + 60]
            size = int(header[48:58])
            members[header[:16].decode().strip()] = data[offset + 60:offset + 60 + size]
            offset += 60 + size + size % 2
        self.assertEqual(list(members), ["debian-binary", "control.tar.gz", "data.tar.gz"])
        self.assertEqual(members["debian-binary"], b"2.0\n")
        with tarfile.open(fileobj=io.BytesIO(members["control.tar.gz"])) as control:
            text = control.extractfile("./control").read().decode()
        fields = dict(line.split(": ", 1) for line in text.splitlines() if not line.startswith(" "))
        self.assertEqual((fields["Package"], fields["Version"], fields["Architecture"]), ("unibird-helper", version, "all"))
        self.assertEqual(fields["Depends"], "python3 (>= 3.9), openconnect, ocproxy")
        with tarfile.open(fileobj=io.BytesIO(members["data.tar.gz"])) as files:
            entries = {member.name: member for member in files.getmembers()}
            self.assertTrue(all(member.uid == 0 and member.gid == 0 for member in entries.values()))
            self.assertEqual(entries["./usr/lib/unibird/unibird.py"].mode, 0o755)
            self.assertEqual(files.extractfile("./usr/lib/unibird/unibird.py").read(), (ROOT / "helper/unibird.py").read_bytes())
            host = json.loads(files.extractfile("./usr/lib/mozilla/native-messaging-hosts/at.unibird.vpn.json").read())
            self.assertEqual((host["name"], host["path"], host["type"]), ("at.unibird.vpn", "/usr/lib/unibird/unibird.py", "stdio"))
            self.assertEqual(host["allowed_extensions"], [manifest["browser_specific_settings"]["gecko"]["id"]])
            self.assertIn("./usr/share/doc/unibird-helper/copyright", entries)
        self.assertIn(f"  unibird-helper_{version}_all.deb\n", (ROOT / "dist/SHA256SUMS").read_text())

    def test_update_manifest_and_packaging_follow_the_built_packages(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import release_files
        manifest = json.loads((ROOT / "addon/manifest.json").read_text())
        gecko = manifest["browser_specific_settings"]["gecko"]
        self.assertEqual(gecko["update_url"], "https://raw.githubusercontent.com/mschabhuettl/unibird/main/updates.json")
        document = json.loads((ROOT / "updates.json").read_text())
        self.assertEqual(list(document["addons"]), [gecko["id"]])
        subprocess.run([sys.executable, ROOT / "scripts/build.py"], cwd=ROOT, check=True, capture_output=True)
        version = manifest["version"]
        xpi, helper = (hashlib.sha256((ROOT / "dist" / name).read_bytes()).hexdigest()
                       for name in (f"unibird-{version}.xpi", f"unibird-helper-{version}.tar.gz"))
        with tempfile.TemporaryDirectory() as work:
            work = Path(work)
            for name in ("updates.json", "packaging/arch/PKGBUILD", "packaging/fedora/unibird-helper.spec"):
                (work / name).parent.mkdir(parents=True, exist_ok=True)
                (work / name).write_text((ROOT / name).read_text())
            release_files.check(work, manifest, xpi, helper)
            # After the release: the update entry and both packages name exactly what was built.
            release_files.write(work, manifest, xpi, helper)
            release_files.check(work, manifest, xpi, helper)
            entry = json.loads((work / "updates.json").read_text())["addons"][gecko["id"]]["updates"]
            self.assertEqual(entry, [{"version": version,
                                      "update_link": f"https://github.com/mschabhuettl/unibird/releases/download/v{version}/unibird-{version}.xpi",
                                      "update_hash": f"sha256:{xpi}",
                                      "applications": {"gecko": {"strict_min_version": gecko["strict_min_version"],
                                                                 "strict_max_version": gecko["strict_max_version"]}}}])
            self.assertIn(f"sha256sums=('{helper}')", (work / "packaging/arch/PKGBUILD").read_text())
            self.assertIn(f"%global sha256 {helper}", (work / "packaging/fedora/unibird-helper.spec").read_text())
            # A package changed after that no longer matches: the build fails instead of drifting apart.
            with self.assertRaises(SystemExit):
                release_files.check(work, manifest, "0" * 64, helper)
            with self.assertRaises(SystemExit):
                release_files.check(work, manifest, xpi, "0" * 64)
            # A newer version than the one built is an error; an older one is the published release.
            older = dict(manifest, version="99.0.0")
            with self.assertRaises(SystemExit):
                release_files.check(work, dict(manifest, version="0.0.1"), xpi, helper)
            release_files.check(work, older, xpi, helper)

    def test_release_writes_only_on_the_clean_tagged_commit_and_the_build_checks_what_it_wrote(self):
        version = json.loads((ROOT / "addon/manifest.json").read_text())["version"]
        with tempfile.TemporaryDirectory() as work:
            work = Path(work)
            for name in ("addon", "helper", "scripts", "packaging"):
                shutil.copytree(ROOT / name, work / name, ignore=shutil.ignore_patterns("__pycache__"))
            for name in ("LICENSE", "README.md", "README.de.md", "updates.json"):
                shutil.copy(ROOT / name, work / name)
            (work / ".gitignore").write_text("/dist/\n__pycache__/\n")
            env = dict(os.environ, GIT_AUTHOR_NAME="Fixture", GIT_AUTHOR_EMAIL="fixture@example.test",
                       GIT_COMMITTER_NAME="Fixture", GIT_COMMITTER_EMAIL="fixture@example.test")
            git = lambda *args: subprocess.run(["git", *args], cwd=work, env=env, check=True, capture_output=True)
            build = lambda *args: subprocess.run([sys.executable, work / "scripts/build.py", *args], cwd=work, capture_output=True, text=True)
            git("init", "-q")
            git("add", ".")
            git("commit", "-q", "-m", "fixture")
            before = (work / "updates.json").read_text()
            refused = build("--release")
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn(f"HEAD is not the tag v{version}", refused.stderr)
            self.assertEqual((work / "updates.json").read_text(), before)
            git("tag", f"v{version}")
            # The tag on an earlier commit: HEAD is not the release.
            git("commit", "-q", "--allow-empty", "-m", "after the tag")
            refused = build("--release")
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn(f"HEAD is not the tag v{version}", refused.stderr)
            self.assertEqual((work / "updates.json").read_text(), before)
            git("tag", "-f", f"v{version}")
            (work / "README.md").write_text((work / "README.md").read_text() + "\nchanged\n")
            refused = build("--release")
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn("the working tree has changes", refused.stderr)
            git("checkout", "-q", "README.md")
            # A file git ignores still lands in the package: the tagged state is what counts.
            (work / "addon/__pycache__").mkdir()
            (work / "addon/__pycache__/stray.pyc").write_bytes(b"stray")
            refused = build("--release")
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn(f"the packages differ from those of the tag v{version}", refused.stderr)
            self.assertEqual((work / "updates.json").read_text(), before)
            shutil.rmtree(work / "addon/__pycache__")
            # A file outside the packages that git status would hide still counts as a change.
            git("config", "status.showUntrackedFiles", "no")
            (work / "notes.txt").write_text("notes\n")
            refused = build("--release")
            self.assertIn("the working tree has changes", refused.stderr)
            (work / "notes.txt").unlink()
            # git status failing is no clean tree.
            index = (work / ".git/index").read_bytes()
            (work / ".git/index").write_bytes(b"broken")
            refused = build("--release")
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn("git status failed", refused.stderr)
            (work / ".git/index").write_bytes(index)
            # A tag that does not build is named, with what the build said.
            (work / ".git/info/attributes").write_text("LICENSE export-ignore\n")
            refused = build("--release")
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn(f"the tag v{version} does not build", refused.stderr)
            self.assertIn("LICENSE", refused.stderr)
            self.assertEqual((work / "updates.json").read_text(), before)
            (work / ".git/info/attributes").unlink()
            # Another annotated tag on the same commit does not hide the release tag.
            git("tag", "-a", "zz-other", "-m", "other")
            done = build("--release")
            self.assertEqual(done.returncode, 0, done.stderr)
            xpi = hashlib.sha256((work / f"dist/unibird-{version}.xpi").read_bytes()).hexdigest()
            self.assertIn(f"sha256:{xpi}", (work / "updates.json").read_text())
            self.assertEqual(build().returncode, 0)
            # The build itself checks the written entry: a changed sum fails it.
            (work / "updates.json").write_text((work / "updates.json").read_text().replace(xpi, "0" * 64))
            failed = build()
            self.assertNotEqual(failed.returncode, 0)
            self.assertIn("does not match the built package", failed.stderr)

    def test_the_packages_register_the_helper_as_install_py_does(self):
        with tempfile.TemporaryDirectory() as home:
            os.chmod(home, 0o700)
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=dict(os.environ, HOME=home, LANG="C"),
                           check=True, capture_output=True)
            installed = json.loads((Path(home) / ".mozilla/native-messaging-hosts/at.unibird.vpn.json").read_text())
        installed["path"] = "/usr/lib/unibird/unibird.py"
        for name in ("packaging/arch/PKGBUILD", "packaging/fedora/unibird-helper.spec"):
            bodies = re.findall(r"<<'JSON'\n(.*?)\nJSON\n", (ROOT / name).read_text(), re.S)
            self.assertEqual(len(bodies), 1, name)
            self.assertEqual(json.loads(bodies[0]), installed, name)

    def test_every_german_document_has_an_english_one_with_as_many_headings(self):
        headings = lambda path: len(re.findall(r"^#", re.sub(r"(?ms)^```.*?^```", "", path.read_text()), re.M))
        german = sorted(ROOT / name for name in subprocess.run(["git", "ls-files", "*.de.md"], cwd=ROOT, check=True,
                                                               capture_output=True, text=True).stdout.split())
        self.assertTrue(german)
        for path in german:
            english = path.with_name(path.name.replace(".de.md", ".md"))
            self.assertTrue(english.exists(), f"{path.relative_to(ROOT)} has no English counterpart")
            self.assertEqual(headings(path), headings(english), f"{path.relative_to(ROOT)} and its English counterpart differ in headings")


FORBIDDEN_PATHS = ("test-results/", "prefs.js", "user.js", "logins.json",
                   "key4.db", "cert9.db", "cookies.sqlite", ".log", ".pem", ".key", "__pycache__", "node_modules/")
FORBIDDEN_TEXT = [b"-----BEGIN", b"/home/"]
# An internal account prefix, kept only as a hash: six bytes and a backslash.
FORBIDDEN_PREFIX = "1b68366150f160fec0d5955c73d1354fb4b9759c220051c61fc83cb7897c5eaf"


def has_forbidden_prefix(data):
    start = data.find(b"\\", 6)
    while start != -1:
        if hashlib.sha256(data[start - 6:start + 1]).hexdigest() == FORBIDDEN_PREFIX:
            return True
        start = data.find(b"\\", start + 1)
    return False


class PublicationTests(unittest.TestCase):
    def git(self, *args):
        return subprocess.run(["git", *args], cwd=ROOT, check=True, capture_output=True).stdout

    def check(self, name, data, where):
        for part in FORBIDDEN_PATHS:
            self.assertNotIn(part, name, f"{where}: forbidden path {name}")
        if name == "tests/test_build.py":
            return  # this file holds the patterns themselves
        for text in FORBIDDEN_TEXT:
            self.assertFalse(text in data, f"{where}: {text!r} in {name}")
        self.assertFalse(has_forbidden_prefix(data), f"{where}: internal account prefix in {name}")

    def test_no_tracked_file_is_ignored(self):
        # Whatever git is told to ignore, in the repository or locally, stays out of it.
        self.assertEqual(self.git("ls-files", "--cached", "--ignored", "--exclude-standard").decode(), "")

    def test_git_history_is_clean(self):
        for commit in self.git("rev-list", "--all").split():
            message = self.git("log", "-1", "--format=%an%n%ae%n%B", commit.decode())
            self.check("commit message", message, commit.decode())
            for line in self.git("ls-tree", "-r", commit.decode()).decode().splitlines():
                meta, name = line.split("\t", 1)
                blob = meta.split()[2]
                self.check(name, self.git("cat-file", "-p", blob), commit.decode())

    def test_packages_are_clean(self):
        subprocess.run([sys.executable, ROOT / "scripts/build.py"], cwd=ROOT, check=True, capture_output=True)
        version = json.loads((ROOT / "addon/manifest.json").read_text())["version"]
        with zipfile.ZipFile(ROOT / f"dist/unibird-{version}.xpi") as archive:
            for name in archive.namelist():
                self.check(name, archive.read(name), "xpi")
        with tarfile.open(ROOT / f"dist/unibird-helper-{version}.tar.gz") as archive:
            for member in archive.getmembers():
                self.check(member.name, archive.extractfile(member).read(), "helper archive")


class VersionWatchTests(unittest.TestCase):
    def test_a_thunderbird_outside_the_declared_range_is_named(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import thunderbird_versions
        gecko = {"strict_min_version": "140.0", "strict_max_version": "163.*"}
        details = {"LATEST_THUNDERBIRD_VERSION": "163.0", "LATEST_THUNDERBIRD_DEVEL_VERSION": "164.0b1",
                   "THUNDERBIRD_ESR": "153.9.0esr", "THUNDERBIRD_ESR_NEXT": "", "LATEST_THUNDERBIRD_NIGHTLY_VERSION": "165.0a1"}
        self.assertEqual(thunderbird_versions.outside(details, gecko), {"beta": "164.0b1"})
        details["THUNDERBIRD_ESR"] = "128.20.0esr"
        details["LATEST_THUNDERBIRD_DEVEL_VERSION"] = "163.0b6"
        self.assertEqual(thunderbird_versions.outside(details, gecko), {"ESR": "128.20.0esr"})

