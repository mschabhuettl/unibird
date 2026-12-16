#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Reference table for the address parsing in Policy.bypassedBy, from the real NSPR.

Usage: nspr-reference.py LIBNSPR4 [LIBNSPR4 ...] > tests/nspr-addresses.json

Calls PR_StringToNetAddr of each given libnspr4.so on a fixed list of strings, once with IPv6
present (strings with "%" go to numeric getaddrinfo) and once with IPv6 absent (a preloaded
socket() refuses AF_INET6, so everything goes to pr_inet_aton, then StringToV6Addr). All
libraries must agree; the table holds both backends' results. Needs a C compiler for the shim.
"""
import ctypes
import json
import os
from pathlib import Path
import random
import socket
import subprocess
import sys
import tempfile

SHIM = r"""
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <sys/socket.h>
int socket(int domain, int type, int protocol) {
  static int (*real)(int, int, int);
  if (domain == AF_INET6) { errno = EAFNOSUPPORT; return -1; }
  if (!real) real = (int (*)(int, int, int))dlsym(RTLD_NEXT, "socket");
  return real(domain, type, protocol);
}
"""
AF_INET, PR_AF_INET6 = 2, 10  # NSPR on Linux
# Strings each backend alone accepts: a check that the backend was really the one asked for.
SENTINELS = {"getaddrinfo": "fe80::1%1", "fallback": "192.0.2.2\n%bad"}


def cases():
    four = ["127.0.0.1", "192.0.2.2", "0.0.0.0", "255.255.255.255", "256.0.0.1", "1.2.3.256", "1.256.3.4",
            "127.1", "127.0.1", "127.65535", "127.65536", "127.0.65535", "127.0.65536", "127.0.256", "127.16777215",
            "127.16777216", "1", "0", "2130706433", "4294967295", "4294967296", "4294967423.0.0.2", "4294967423",
            "0x7f.1", "0x7f.0.0.1", "0X7F.0.0.1", "0x7F000001", "0xffffffff", "0x100000000", "0x", "0x.1", "0x.0x.1", "1.0x.2", "1.0x", "0x.", "0x.1.2.3", "0xg",
            "0x7f.0x0.0x0.0x1", "0177.0.0.1", "0177.1", "017777777777", "08.0.0.1", "09", "0128.1", "1.08", "00",
            "000.000.000.000", "01.02.03.04", "0.0.0.0377", "0.0.0.0400", "1.2.3.4.5", "1..2", ".1.2.3",
            "1.2.3.", "1.2.3.4.", "1.2.3.4x", "1.2.3.4:993", "-1", "+1", " 1.2.3.4", "1.2.3.4\n\n", "a.b.c.d",
            "1.2.3.4\nfe80::1%1", "192.0.2.2\n%bad", "127.1\n%1", "0x7f.1\n%", "2130706433\n%x", "1.2.3.4%", "1.2.3.4%1",
            "1.2.3.4%lo", "%1.2.3.4", "1.2%.3.4", "1.2.3%\n4", "%", "%%", "%1", "%lo", "%\n1.2.3.4"]
    for space in " \t\n\r\v\f":
        four += [f"1.2.3.4{space}", f"1.2.3.4{space}x", f"127.1{space}garbage", f"1.2.3.4{space}%",
                 f"1.2.3.4{space}%bad", f"1.2.3.4{space}x%1", f"1.2.3.4%{space}"]
    six = ["::", "::1", "1::", "1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7::", "::2:3:4:5:6:7:8", "1::8", "2001:db8::",
           "2001:DB8::AbCd", "fe80::1", "FE80::1", "0:0:0:0:0:0:0:1", "0000:0000:0000:0000:0000:0000:0000:0001",
           "00000::1", "12345::1", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7", "1::2::3", ":::", ":1::", "1:::2", "::1:",
           "1:", ":1", "1:2:3:4:5:6:7:8::", "::1:2:3:4:5:6:7:8", "g::1", "1::x", "::ffff:1.2.3.4", "::FFFF:1.2.3.4",
           "::1.2.3.4", "1:2:3:4:5:6:1.2.3.4", "1:2:3:4:5:6:7:1.2.3.4", "::ffff:1.2.3", "::ffff:1.2.3.4.5",
           "::ffff:256.1.1.1", "::ffff:01.2.3.4", "::ffff:001.2.3.4", "::ffff:1.2.3.04", "::ffff:0x1.2.3.4",
           "::1.2.3.4:5", "1.2.3.4::", "::ffff:255.255.255.255", "::ffff:7f00:1", "[::1]", "::1\n", "::1 "]
    scoped = [text + scope for text in six for scope in ("%1", "%lo")]
    scoped += ["fe80::1" + scope for scope in ("%eth0", "%bad", "%", "%0", "%4294967295", "%99999", "%1%2",
                                               "%1\n", "%01", "%-1", "%0x1", "%LO")]
    alphabet = "0123456789abcdefx.:%\n"
    rng = random.Random(20261216)
    noise = ["".join(rng.choice(alphabet) for _ in range(rng.randint(1, 16))) for _ in range(80)]
    result = []
    for text in four + six + scoped + noise:
        if text not in result:
            result.append(text)
    return result


def probe(library):
    nspr = ctypes.CDLL(library)
    nspr.PR_StringToNetAddr.argtypes = [ctypes.c_char_p, ctypes.c_void_p]
    rows = []
    for text in cases():
        buffer = ctypes.create_string_buffer(128)
        if nspr.PR_StringToNetAddr(text.encode(), buffer) != 0:
            rows.append(None)
            continue
        raw = buffer.raw
        family = int.from_bytes(raw[0:2], sys.byteorder)
        if family == AF_INET:
            rows.append({"family": family, "address": socket.inet_ntop(socket.AF_INET, raw[4:8])})
        elif family == PR_AF_INET6:
            rows.append({"family": family, "address": socket.inet_ntop(socket.AF_INET6, raw[8:24])})
        else:
            raise SystemExit(f"{text!r}: unexpected family {family}")
    nspr.PR_GetVersion.restype = ctypes.c_char_p
    json.dump({"nspr": nspr.PR_GetVersion().decode(), "rows": rows}, sys.stdout)


def thunderbird(library):
    ini = Path(library).with_name("application.ini")
    if ini.exists():
        for line in ini.read_text().splitlines():
            if line.startswith("Version="):
                return line.split("=", 1)[1]
    return "unknown"


def main(libraries):
    texts = cases()
    with tempfile.TemporaryDirectory() as scratch:
        shim = Path(scratch) / "noipv6.so"
        subprocess.run(["cc", "-shared", "-fPIC", "-o", shim, "-x", "c", "-", "-ldl"], input=SHIM.encode(), check=True)
        tables, versions = {}, {}
        for backend, preload in (("getaddrinfo", None), ("fallback", shim)):
            for library in libraries:
                env = dict(os.environ)
                if preload:
                    env["LD_PRELOAD"] = str(preload)
                run = subprocess.run([sys.executable, "-I", __file__, "--probe", library], env=env, check=True,
                                     capture_output=True, text=True)
                result = json.loads(run.stdout)
                rows = result["rows"]
                for name, text in SENTINELS.items():
                    if (rows[texts.index(text)] is not None) != (name == backend):
                        raise SystemExit(f"{library}: {text!r} shows the wrong backend for {backend}")
                if backend in tables and tables[backend][1] != rows:
                    raise SystemExit(f"{library} disagrees with {tables[backend][0]} ({backend})")
                tables.setdefault(backend, (library, rows))
                versions[library] = (thunderbird(library), result["nspr"])
    source = ", ".join(f"Thunderbird {tb} (NSPR {nspr})" for tb, nspr in versions.values())
    print("{")
    print(f'  "source": {json.dumps(f"Generated by scripts/nspr-reference.py with PR_StringToNetAddr of libnspr4.so from {source}; results for named scope ids depend on the interfaces of the generating machine.")},')
    print('  "cases": [')
    lines = [json.dumps({"text": text, "getaddrinfo": tables["getaddrinfo"][1][index], "fallback": tables["fallback"][1][index]})
             for index, text in enumerate(texts)]
    print(",\n".join(f"    {line}" for line in lines))
    print("  ]")
    print("}")


if __name__ == "__main__":
    if sys.argv[1:2] == ["--probe"]:
        probe(sys.argv[2])
    elif len(sys.argv) > 1:
        main(sys.argv[1:])
    else:
        raise SystemExit(__doc__)
