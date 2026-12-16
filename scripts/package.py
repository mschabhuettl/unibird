# SPDX-License-Identifier: MPL-2.0
"""Assemble readable Experiment code without privileged runtime script loading."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def addon_entries():
    root = ROOT / "addon"
    entries = {path.relative_to(root).as_posix(): path.read_bytes()
               for path in sorted(root.rglob("*")) if path.is_file()}
    entries["experiment/api.js"] = (entries["university.js"] + b"\n" + entries["policy.js"] + b"\n" + entries["experiment/api.js"])
    return entries
