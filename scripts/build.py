#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Deterministic, allow-listed release packages."""
import gzip
import hashlib
import io
from pathlib import Path
import tarfile
import zipfile
from package import addon_entries

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "dist"
OUT.mkdir(exist_ok=True)
version = "0.1.1"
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
checksums = "".join(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n" for path in (xpi, helper))
(OUT / "SHA256SUMS").write_text(checksums)
print(checksums, end="")
