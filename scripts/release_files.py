# SPDX-License-Identifier: MPL-2.0
"""Files outside the packages that name a release: the update manifest and the helper packaging.

A file naming the version being built must name the sums of the packages just built, or, for the
packaging, a placeholder until the release exists. An older version is the published one and stays.
A newer one is an error. The packages do not contain these files, so setting them changes no sum.
"""
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
PLACEHOLDER = "PLACEHOLDER"
RELEASES = "https://github.com/mschabhuettl/unibird/releases/download"


def parse(version):
    return tuple(int(part) for part in version.split("."))


def expected_update(manifest, xpi_sum):
    gecko = manifest["browser_specific_settings"]["gecko"]
    version = manifest["version"]
    return {"version": version, "update_link": f"{RELEASES}/v{version}/unibird-{version}.xpi",
            "update_hash": f"sha256:{xpi_sum}",
            "applications": {"gecko": {"strict_min_version": gecko["strict_min_version"],
                                       "strict_max_version": gecko["strict_max_version"]}}}


def packaging(root):
    return {root / "packaging/arch/PKGBUILD": (r"^pkgver=(\S+)$", r"^sha256sums=\('([^']*)'\)$"),
            root / "packaging/fedora/unibird-helper.spec": (r"^Version:\s+(\S+)$", r"^%global sha256 (\S+)$")}


def check(root, manifest, xpi_sum, helper_sum):
    version = manifest["version"]
    gecko_id = manifest["browser_specific_settings"]["gecko"]["id"]
    document = json.loads((root / "updates.json").read_text())
    if set(document) != {"addons"} or set(document["addons"]) != {gecko_id}:
        raise SystemExit("updates.json: must name exactly this add-on")
    for update in document["addons"][gecko_id]["updates"]:
        if parse(update["version"]) > parse(version):
            raise SystemExit(f"updates.json: names {update['version']}, newer than {version}")
        if update["version"] == version and update != expected_update(manifest, xpi_sum):
            raise SystemExit(f"updates.json: the entry for {version} does not match the built package")
    for path, (version_pattern, sum_pattern) in packaging(root).items():
        text = path.read_text()
        named = re.search(version_pattern, text, re.M).group(1)
        written = re.search(sum_pattern, text, re.M).group(1)
        if parse(named) > parse(version):
            raise SystemExit(f"{path.name}: names {named}, newer than {version}")
        if named == version and written not in (PLACEHOLDER, helper_sum):
            raise SystemExit(f"{path.name}: the sum for {version} does not match the built helper archive")


def released(root, version):
    """--release names the sums of this tree: only of the clean commit tagged as the release."""
    git = lambda *args: subprocess.run(["git", *args], cwd=root, capture_output=True, text=True)
    tag = git("describe", "--exact-match", "--tags", "HEAD")
    if tag.returncode or tag.stdout.strip() != f"v{version}":
        raise SystemExit(f"--release: HEAD is not the tag v{version}")
    if git("status", "--porcelain").stdout.strip():
        raise SystemExit("--release: the working tree has changes")


def write(root, manifest, xpi_sum, helper_sum):
    """After the release: point updates and packaging to the version just released."""
    version = manifest["version"]
    gecko_id = manifest["browser_specific_settings"]["gecko"]["id"]
    document = {"addons": {gecko_id: {"updates": [expected_update(manifest, xpi_sum)]}}}
    (root / "updates.json").write_text(json.dumps(document, indent=2) + "\n")
    for path, (version_pattern, sum_pattern) in packaging(root).items():
        text = path.read_text()
        for pattern, value in ((version_pattern, version), (sum_pattern, helper_sum)):
            match = re.search(pattern, text, re.M)
            text = text[:match.start(1)] + value + text[match.end(1):]
        path.write_text(text)
