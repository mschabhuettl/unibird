#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Take-over race at helper level, repeated: while clients keep connecting through the helper's Unix
socket, the tunnel's proxy is killed and another user (nobody, through sudo) races for its port from
before the kill, on both address families, with SO_REUSEADDR and SO_REUSEPORT. Nothing may reach the
other user. usage: race.py [repetitions]   (needs passwordless sudo to nobody; loopback only)"""
import os
from pathlib import Path
import random
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from unittest.mock import patch
import uuid

TESTS = Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS))
from test_helper import echo_openconnect, host, named_path, proxy_pid  # noqa: E402


def main():
    repetitions = int(sys.argv[1]) if len(sys.argv) > 1 else 200
    squatter_code = (TESTS / "squatter.py").read_text()
    totals = {"echoed": 0, "foreign": 0, "refused": 0, "accepted": 0, "data": 0, "listening": 0}
    with tempfile.TemporaryDirectory() as directory:
        runtime = Path(directory) / "run"
        runtime.mkdir(mode=0o700)
        fake = echo_openconnect(directory)
        with patch.dict(os.environ, {"XDG_RUNTIME_DIR": str(runtime)}), \
                patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"):
            for repetition in range(repetitions):
                tunnel = host.Tunnel()
                tunnel.start(uuid.uuid4().hex)
                path = named_path(tunnel.status)
                squatter = subprocess.Popen(["sudo", "-n", "-u", "nobody", sys.executable, "-I", "-c", squatter_code, str(tunnel.port), "mark"],
                                            cwd="/", stdout=subprocess.PIPE, text=True)
                assert squatter.stdout.readline().startswith("RACING")
                stop = threading.Event()
                counts = {"echoed": 0, "foreign": 0, "refused": 0}
                counting = threading.Lock()

                def count(name):
                    with counting:
                        counts[name] += 1

                def client():
                    while not stop.is_set():
                        try:
                            with socket.socket(socket.AF_UNIX) as conn:
                                conn.settimeout(2)
                                conn.connect(path)
                                conn.sendall(b"ping")
                                answer = conn.recv(16)
                            count("foreign" if b"FOREIGN" in answer else "echoed" if answer == b"ping" else "refused")
                        except OSError:
                            count("refused")
                clients = [threading.Thread(target=client) for _ in range(4)]
                try:
                    for thread in clients:
                        thread.start()
                    # The kill comes only once answers come through the tunnel: the race is on the live path.
                    waited = time.monotonic() + 10
                    while not counts["echoed"] and time.monotonic() < waited:
                        time.sleep(.01)
                    assert counts["echoed"], f"repetition {repetition}: no answer through the tunnel before the kill: {counts}"
                    time.sleep(random.uniform(0, .2))
                    os.kill(proxy_pid(tunnel), signal.SIGKILL)
                    time.sleep(.5)
                finally:
                    # Also after a failed assertion: nothing of the repetition may stay behind.
                    stop.set()
                    for thread in clients:
                        thread.join()
                    # sudo passes the signal on to the squatter.
                    try:
                        squatter.terminate()
                        output = squatter.communicate(timeout=10)[0]
                    finally:
                        tunnel.stop()
                # A connection the other user accepted carries nothing until bytes come; data is what leaks.
                accepted, data = output.count("ACCEPT"), output.count("DATA")
                listening = [line for line in output.splitlines() if line.startswith("LISTENING") and "::1 " not in line]
                for name in counts:
                    totals[name] += counts[name]
                totals["accepted"] += accepted
                totals["data"] += data
                totals["listening"] += bool(listening)
                if counts["foreign"] or data:
                    print(f"repetition {repetition}: FOREIGN reached: {counts}, {output}", flush=True)
                assert not os.path.exists(path), "the socket outlived its tunnel"
    print(f"{repetitions} repetitions: {totals['echoed']} answers through the tunnel, {totals['refused']} refused after the kill, "
          f"{totals['foreign']} answers from the other user, {totals['data']} connections that brought it data "
          f"({totals['accepted']} it accepted); "
          f"the other user listened on a covering address in {totals['listening']} repetitions", flush=True)
    sys.exit(1 if totals["foreign"] or totals["data"] or totals["listening"] < repetitions // 2 else 0)


if __name__ == "__main__":
    main()
