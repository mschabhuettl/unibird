# SPDX-License-Identifier: MPL-2.0
"""Thunderbird's current release, beta and ESR against the range the manifest declares.

Exits 1 if one of them is outside it: then the integration run is due on that version, and
strict_max_version goes up only as far as it passed (see docs/release.md).
"""
import json
from pathlib import Path
import sys
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
DETAILS = "https://product-details.mozilla.org/1.0/thunderbird_versions.json"
CHANNELS = {"release": "LATEST_THUNDERBIRD_VERSION", "beta": "LATEST_THUNDERBIRD_DEVEL_VERSION",
            "ESR": "THUNDERBIRD_ESR", "next ESR": "THUNDERBIRD_ESR_NEXT"}


def major(version):
    return int(version.split(".")[0])


def outside(details, gecko):
    """The channels whose current version the declared range does not cover, with that version."""
    low, high = major(gecko["strict_min_version"]), major(gecko["strict_max_version"])
    return {name: details[key] for name, key in CHANNELS.items() if details.get(key) and not low <= major(details[key]) <= high}


def main():
    gecko = json.loads((ROOT / "addon/manifest.json").read_text())["browser_specific_settings"]["gecko"]
    with urllib.request.urlopen(DETAILS, timeout=30) as response:
        details = json.load(response)
    for name, key in CHANNELS.items():
        print(f"{name}: {details.get(key) or '-'}")
    print(f"declared: {gecko['strict_min_version']} to {gecko['strict_max_version']}")
    found = outside(details, gecko)
    for name, version in found.items():
        print(f"not covered: {name} {version}")
    sys.exit(1 if found else 0)


if __name__ == "__main__":
    main()
