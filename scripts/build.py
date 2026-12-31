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


def gzipped_tar(files):
    """files: path in the archive to (data or None for a directory, mode); owned by root, fixed time."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.GNU_FORMAT) as archive:
        for name, (data, mode) in files.items():
            info = tarfile.TarInfo(name)
            info.mode, info.mtime, info.uname, info.gname = mode, 1767225600, "root", "root"
            if data is None:
                info.type = tarfile.DIRTYPE
                archive.addfile(info)
            else:
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
    result = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=result, mtime=0) as compressed:
        compressed.write(buffer.getvalue())
    return result.getvalue()


# The helper for all users on Debian and Ubuntu, as the AUR and Copr packages install it.
host = {"name": "at.unibird.vpn", "description": "UniBird VPN-Helfer", "path": "/usr/lib/unibird/unibird.py",
        "type": "stdio", "allowed_extensions": [manifest["browser_specific_settings"]["gecko"]["id"]]}
installed = {"usr/lib/unibird/unibird.py": ((ROOT / "helper/unibird.py").read_bytes(), 0o755),
             "usr/lib/mozilla/native-messaging-hosts/at.unibird.vpn.json": (json.dumps(host, indent=2).encode() + b"\n", 0o644),
             "usr/share/doc/unibird-helper/copyright": ((ROOT / "LICENSE").read_bytes(), 0o644),
             "usr/share/doc/unibird-helper/README.md": ((ROOT / "README.md").read_bytes(), 0o644),
             "usr/share/doc/unibird-helper/README.de.md": ((ROOT / "README.de.md").read_bytes(), 0o644)}
directories = sorted({str(parent) for name in installed for parent in Path(name).parents if str(parent) != "."})
data = gzipped_tar({"./": (None, 0o755), **{f"./{name}/": (None, 0o755) for name in directories},
                    **{f"./{name}": entry for name, entry in installed.items()}})
control = (f"Package: unibird-helper\nVersion: {version}\nArchitecture: all\n"
           "Maintainer: Matthias Schabhüttl <63157170+mschabhuettl@users.noreply.github.com>\n"
           f"Installed-Size: {(sum(len(entry[0]) for entry in installed.values()) + 1023) // 1024}\n"
           "Depends: python3 (>= 3.9), openconnect, ocproxy\nSection: net\nPriority: optional\n"
           "Homepage: https://github.com/mschabhuettl/unibird\n"
           "Description: native messaging helper of the UniBird Thunderbird add-on\n"
           " Connects to uniVPN through openconnect and ocproxy for the UniBird add-on in Thunderbird.\n")
md5sums = "".join(f"{hashlib.md5(entry[0]).hexdigest()}  {name}\n" for name, entry in installed.items())
control_tar = gzipped_tar({"./": (None, 0o755), "./control": (control.encode(), 0o644), "./md5sums": (md5sums.encode(), 0o644)})
deb = OUT / f"unibird-helper_{version}_all.deb"
with deb.open("wb") as stream:
    stream.write(b"!<arch>\n")
    for name, member in (("debian-binary", b"2.0\n"), ("control.tar.gz", control_tar), ("data.tar.gz", data)):
        stream.write(f"{name:<16}{0:<12}{0:<6}{0:<6}{100644:<8}{len(member):<10}`\n".encode())
        stream.write(member + b"\n" * (len(member) % 2))
sums = [hashlib.sha256(path.read_bytes()).hexdigest() for path in (xpi, helper)]
# --release, once the release holds these packages: updates.json and the packaging name them.
if sys.argv[1:] == ["--release"]:
    release_files.released(ROOT, version, sums)
    release_files.write(ROOT, manifest, *sums)
release_files.check(ROOT, manifest, *sums)
checksums = "".join(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n" for path in (xpi, helper, deb))
(OUT / "SHA256SUMS").write_text(checksums)
print(checksums, end="")
