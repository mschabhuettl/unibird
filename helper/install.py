#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Install the native host for the current Linux user."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys

# Messages in English, in German where the environment asks for German messages.
GERMAN = (os.environ.get("LC_ALL") or os.environ.get("LC_MESSAGES") or os.environ.get("LANG") or "").startswith("de")


def say(english, german):
    return german if GERMAN else english


if sys.platform != "linux":
    sys.exit(say("UniBird: the helper supports Linux only.", "UniBird: Der Helfer unterstützt ausschließlich Linux."))
# Thunderbird runs the helper as this user: nobody else may be able to replace it.
os.umask(0o077)


spec = importlib.util.spec_from_file_location("unibird", Path(__file__).with_name("unibird.py"))
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


def private_directory(path):
    try:
        helper.private_directory(path)
    except helper.UnsafeDirectory as error:
        sys.exit(say(f"UniBird: {error} is not a directory of your own that only you can write to (a link, a file, "
                     f"another owner, write access for others or an ACL). Installation stopped. "
                     f"Check it with ls -ld and getfacl; chmod go-w makes a directory of your own safe, "
                     f"replace anything else with a new directory. If UniBird is in it, delete it and install again.",
                     f"UniBird: {error} ist kein eigenes Verzeichnis, nur für dich beschreibbar (Verweis, Datei, "
                     f"anderer Besitzer, Schreibrecht für andere oder eine ACL). Installation abgebrochen. "
                     f"Prüfe es mit ls -ld und getfacl; ein eigenes Verzeichnis wird mit chmod go-w sicher, "
                     f"alles andere ersetze durch ein neues Verzeichnis. Liegt UniBird darin, lösche es und installiere neu."))


allow = sys.argv[1:] == ["--allow-experiment"]
if sys.argv[1:] and not allow:
    sys.exit(say("Usage: python3 install.py [--allow-experiment]", "Aufruf: python3 install.py [--allow-experiment]"))
root = Path.home() / ".local/lib/unibird"
manifest = Path.home() / ".mozilla/native-messaging-hosts/at.unibird.vpn.json"
# All places are checked before anything is written, the helper's state directory too, and above HOME
# as the helper checks it before it uses its state directory.
if (loose := helper.loose_ancestor(Path.home())) is not None:
    sys.exit(say(f"UniBird: {loose} lies on the way to your home directory, and it cannot be checked or someone else could rename or replace it "
                 f"(it must belong to root or you, and be writable by others only with the sticky bit). Installation "
                 f"stopped. Check it with ls -ld; if it is not yours to change, ask the administrator.",
                 f"UniBird: {loose} liegt auf dem Weg zu deinem Home-Verzeichnis, und es lässt sich nicht prüfen, oder jemand anderer könnte es umbenennen "
                 f"oder ersetzen (es muss root oder dir gehören und darf für andere nur mit Sticky-Bit beschreibbar sein). "
                 f"Installation abgebrochen. Prüfe es mit ls -ld; darfst du es nicht ändern, frag die Administration."))
private_directory(root)
private_directory(manifest.parent)
private_directory(Path.home() / ".local/state/unibird")
for target in (manifest, root / "unibird.py"):
    if target.is_dir() and not target.is_symlink():
        sys.exit(say(f"UniBird: {target} is a directory. Installation stopped. Remove it and install again.",
                     f"UniBird: {target} ist ein Verzeichnis. Installation abgebrochen. Entferne es und installiere neu."))
# Removing first replaces a planted link instead of writing through it.
(root / "unibird.py").unlink(missing_ok=True)
shutil.copyfile(Path(__file__).with_name("unibird.py"), root / "unibird.py")
(root / "unibird.py").chmod(0o700)
manifest.unlink(missing_ok=True)
manifest.write_text(json.dumps({
    "name": "at.unibird.vpn", "description": "UniBird VPN-Helfer",
    "path": str(root / "unibird.py"), "type": "stdio",
    "allowed_extensions": ["unibird@mschabhuettl.github.io"]
}, indent=2) + "\n")
# A supervisor of the previous helper would keep its tunnel, answer for the old version and be adopted
# again after the restart; it ends with its tunnel, after the new helper is in place.
# A helper started from the old file just before the copy may not have reached the state directory
# yet, where shutdown finds it, and would start the old supervisor again: under the lock shutdown
# returns, every helper still running the installed file is asked to end too. Only the interpreter
# running the file counts, not an editor or pager that has it open.
state = Path.home() / ".local/state/unibird"
installed = str(root / "unibird.py").encode()


running = bool(helper.installed_helpers(installed))
# The lock exists once any helper ran here; a fresh state directory stays empty.
lock = helper.shutdown(state) if (state / "supervisor.lock").exists() else None
helper.end_installed(installed)
if lock:
    lock.close()
if running:
    print(say("A running UniBird helper and its tunnel were ended; connect again after the restart.",
              "Ein laufender UniBird-Helfer und sein Tunnel wurden beendet; nach dem Neustart erneut verbinden."))
print(say("UniBird helper installed. Restart Thunderbird.", "UniBird-Helfer installiert. Thunderbird neu starten."))
missing = []
if not helper.openconnect():
    missing.append("openconnect")
if not (shutil.which("ocproxy") or shutil.which("tunsocks")):
    missing.append("ocproxy")
if missing:
    print(say("Missing: ", "Fehlt: ") + ", ".join(missing))
    print(say("Arch Linux: openconnect (repository), ocproxy (AUR).", "Arch Linux: openconnect (Repository), ocproxy (AUR)."))
    print(say("Fedora: openconnect, ocproxy. If not available: tunsocks in place of the proxy.",
              "Fedora: openconnect, ocproxy. Falls nicht verfügbar: tunsocks als Proxy-Ersatz."))
    print("Debian, Ubuntu: sudo apt install openconnect ocproxy")
    print(say("Until then UniBird shows \"Helper missing\"; once they are installed, it finds them within about a minute, without installing the helper again.",
              "Bis dahin zeigt UniBird „Helfer fehlt“; sind sie installiert, findet es sie nach etwa einer Minute, ohne den Helfer neu zu installieren."))
# Only when asked: UniBird in Thunderbird's list of allowed Experiment add-ons, in each profile's user.js.
profiles = helper.thunderbird_profiles()
if allow:
    for profile in profiles:
        if helper.allow_experiment(profile):
            print(say(f"Written to {profile / 'user.js'}: UniBird in Thunderbird's list of allowed Experiment add-ons (extensions.experiments.allowed).",
                      f"In {profile / 'user.js'} geschrieben: UniBird in Thunderbirds Liste der erlaubten Experiment-Add-ons (extensions.experiments.allowed)."))
        else:
            print(say(f"{profile / 'user.js'} already sets extensions.experiments.allowed; left as it is. Add {helper.ADDON_ID} there yourself if you want.",
                      f"{profile / 'user.js'} setzt extensions.experiments.allowed bereits; unverändert gelassen. Trag {helper.ADDON_ID} dort selbst ein, wenn du willst."))
elif profiles:
    print(say("Thunderbird is to block add-ons like UniBird (Experiments) on its release channel, announced for summer 2027. "
              "python3 install.py --allow-experiment enters UniBird in its list of allowed add-ons, in user.js of your Thunderbird profiles; "
              "the UniBird window offers the same on the release channel.",
              "Thunderbird will Add-ons wie UniBird (Experiments) im Release-Kanal sperren, angekündigt für Sommer 2027. "
              "python3 install.py --allow-experiment trägt UniBird in seine Liste der erlaubten Add-ons ein, in user.js deiner Thunderbird-Profile; "
              "das UniBird-Fenster bietet im Release-Kanal dasselbe an."))
# Ubuntu installs Thunderbird as a Snap; such a Thunderbird never reaches the helper.
sandboxed = (Path("/snap/bin/thunderbird"), Path("/var/lib/flatpak/app/org.mozilla.Thunderbird"),
             Path.home() / ".local/share/flatpak/app/org.mozilla.Thunderbird")
if any(path.exists() for path in sandboxed):
    print(say("Thunderbird as a Snap or Flatpak cannot start the helper: with that Thunderbird UniBird keeps showing \"Helper missing\". "
              "Use Thunderbird from thunderbird.net or a package of your distribution that is not a Snap or Flatpak.",
              "Thunderbird als Snap oder Flatpak kann den Helfer nicht starten: Mit diesem Thunderbird zeigt UniBird weiter „Helfer fehlt“. "
              "Verwende Thunderbird von thunderbird.net oder ein Paket deiner Distribution, das kein Snap oder Flatpak ist."))
