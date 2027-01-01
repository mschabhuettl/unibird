#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Stop the tunnel and remove the installed helper, its state and the native-host manifest."""
import importlib.util
import os
from pathlib import Path
import shutil
import sys
import time

# Messages in English, in German where the environment asks for German messages.
GERMAN = (os.environ.get("LC_ALL") or os.environ.get("LC_MESSAGES") or os.environ.get("LANG") or "").startswith("de")


def say(english, german):
    return german if GERMAN else english


root = Path.home() / ".local/lib/unibird"
state = Path.home() / ".local/state/unibird"
installed = str(root / "unibird.py").encode()
# Thunderbird starts no new helper once the manifest and the helper are gone.
(Path.home() / ".mozilla/native-messaging-hosts/at.unibird.vpn.json").unlink(missing_ok=True)
# The helper of this archive does the shutdown, whatever version is installed.
spec = importlib.util.spec_from_file_location("unibird", Path(__file__).with_name("unibird.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
shutil.rmtree(root, ignore_errors=True)
# Helpers launched before the removal; they refuse under the lock, but may create the state
# directory again before they get there.
launched = []
for proc in Path("/proc").iterdir():
    try:
        if proc.name.isdigit() and int(proc.name) != os.getpid() and installed in (proc / "cmdline").read_bytes():
            launched.append((proc.name, module.process_stat(proc.name)))
    except OSError:
        continue
if os.path.lexists(state):
    try:
        module.private_directory(state, create=False)
    except module.UnsafeDirectory as error:
        sys.exit(say(f"UniBird: {error} is not a directory of your own (a link, a file, another owner or write access "
                     f"for others). Helper and manifest are removed; {state} is left untouched. Check it with ls -ld.",
                     f"UniBird: {error} ist kein eigenes Verzeichnis (Verweis, Datei, anderer Besitzer oder Schreibrecht "
                     f"für andere). Helfer und Manifest sind entfernt; {state} bleibt unangetastet. Prüfe es mit ls -ld."))
    # Supervisors and tunnels end in order; the lock is held until their directory is gone.
    lock = module.shutdown(state)
    shutil.rmtree(state, ignore_errors=True)
    lock.close()
deadline = time.monotonic() + 30
while time.monotonic() < deadline and any(module.process_stat(pid) == stat for pid, stat in launched):
    time.sleep(.1)
shutil.rmtree(state, ignore_errors=True)
# The Unix sockets' directory in XDG_RUNTIME_DIR, after every helper has ended; its sockets went with them.
runtime = os.environ.get("XDG_RUNTIME_DIR", "")
sockets = Path(runtime) / "unibird"
if os.path.isabs(runtime) and sockets.is_dir() and not sockets.is_symlink() and sockets.lstat().st_uid == os.getuid():
    shutil.rmtree(sockets, ignore_errors=True)
# The line install.py --allow-experiment wrote; Thunderbird keeps the value it last read from it in prefs.js.
for profile in module.thunderbird_profiles():
    if module.withdraw_experiment(profile):
        print(say(f"Removed from {profile / 'user.js'}: UniBird in the list of allowed Experiment add-ons. Thunderbird keeps the last value "
                  f"until you change extensions.experiments.allowed in its Config Editor.",
                  f"Aus {profile / 'user.js'} entfernt: UniBird in der Liste der erlaubten Experiment-Add-ons. Thunderbird behält den letzten Wert, "
                  f"bis du extensions.experiments.allowed im Konfigurationseditor änderst."))
print(say("UniBird helper removed.", "UniBird-Helfer entfernt."))
