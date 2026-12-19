#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Deterministic, allow-listed release packages."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import zipfile
from package import addon_entries
import release_files

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "dist"
OUT.mkdir(exist_ok=True)
manifest = json.loads((ROOT / "addon/manifest.json").read_text())
version = manifest["version"]
xpi = OUT / f"unibird-{version}.xpi"
with zipfile.ZipFile(xpi, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for name, data in addon_entries().items():
        info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
        info.external_attr = 0o100644 << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(info, data)
    info = zipfile.ZipInfo("LICENSE", (2026, 1, 1, 0, 0, 0))
    info.external_attr = 0o100644 << 16
    archive.writestr(info, (ROOT / "LICENSE").read_bytes())
buffer = io.BytesIO()
with tarfile.open(fileobj=buffer, mode="w", format=tarfile.PAX_FORMAT) as archive:
    paths = [ROOT / "helper" / name for name in ("unibird.py", "install.py", "uninstall.py")]
    paths += [ROOT / "LICENSE", ROOT / "README.md", ROOT / "README.de.md"]
    for path in paths:
        data = path.read_bytes()
        info = tarfile.TarInfo(f"unibird-helper-{version}/{path.name}")
        info.size = len(data)
        info.mode = 0o755 if path.suffix == ".py" else 0o644
        info.mtime = 1767225600
        archive.addfile(info, io.BytesIO(data))
helper = OUT / f"unibird-helper-{version}.tar.gz"
with helper.open("wb") as stream, gzip.GzipFile(filename="", mode="wb", fileobj=stream, mtime=0) as compressed:
    compressed.write(buffer.getvalue())
sums = [hashlib.sha256(path.read_bytes()).hexdigest() for path in (xpi, helper)]
# --release, once the release holds these packages: updates.json and the packaging name them.
if sys.argv[1:] == ["--release"]:
    release_files.released(ROOT, version, sums)
    release_files.write(ROOT, manifest, *sums)
release_files.check(ROOT, manifest, *sums)
checksums = "".join(f"{value}  {path.name}\n" for value, path in zip(sums, (xpi, helper)))
(OUT / "SHA256SUMS").write_text(checksums)
print(checksums, end="")
