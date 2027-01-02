# SPDX-License-Identifier: MPL-2.0
import atexit
import base64
import errno
import fcntl
import grp
import hashlib
import importlib.util
import io
import json
import os
import pwd
from pathlib import Path
import shutil
import signal
import socket
import ssl
import stat
import struct
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unittest
import uuid
from unittest.mock import patch

# Tests that run serve() clean up sockets in the runtime and the state directory: never the real ones,
# where an installed helper may hold a live socket.
SCRATCH = tempfile.mkdtemp(prefix="unibird-test-run-")
atexit.register(shutil.rmtree, SCRATCH, True)
os.environ["XDG_RUNTIME_DIR"] = SCRATCH
os.environ["HOME"] = os.path.join(SCRATCH, "home")
os.mkdir(os.environ["HOME"], 0o700)

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("host", ROOT / "helper/unibird.py")
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
# The key of one Thunderbird profile, as the add-on sends it with every request.
OWNER = uuid.uuid4().hex


class ProtocolTests(unittest.TestCase):
    def test_strict_commands(self):
        for message in [{"action": "status", "owner": OWNER}, {"action": "stop", "owner": OWNER},
                        {"action": "start", "token": "abc", "owner": OWNER}]:
            self.assertEqual(host.validate(message), message)
        for message in [None, [], {}, {"action": "shell"}, {"action": "start"},
                        {"action": "status"}, {"action": "stop"}, {"action": "start", "token": "abc"},
                        {"action": "status", "owner": "short"}, {"action": "status", "owner": OWNER.upper()},
                        {"action": "status", "owner": 1},
                        {"action": "status", "owner": OWNER, "host": "other.test"},
                        {"action": "start", "token": "secret\ncommand", "owner": OWNER},
                        {"action": "start", "token": "", "owner": OWNER}, {"action": "start", "token": 1, "owner": OWNER},
                        {"action": "start", "token": "abc", "owner": OWNER, "password": "no"}]:
            with self.assertRaises(ValueError):
                host.validate(message)

    def test_framing(self):
        buffer = io.BytesIO()
        host.write_message(buffer, {"action": "status"})
        buffer.seek(0)
        self.assertEqual(host.read_message(buffer), {"action": "status"})
        with self.assertRaises(ValueError):
            host.read_message(io.BytesIO(struct.pack("=I", 100000)))
        with self.assertRaises(EOFError):
            host.read_message(io.BytesIO(b"\x05"))

    def test_missing_programs(self):
        with patch.object(host.shutil, "which", return_value=None):
            self.assertEqual(host.Tunnel().status()["missing"], ["openconnect", "ocproxy"])

    def test_openconnect_outside_path(self):
        # Debian: openconnect in /usr/sbin, which a desktop user's PATH lacks.
        sbin = lambda name, path=None: "/usr/sbin/openconnect" if name == "openconnect" and path == "/usr/sbin:/sbin" else None
        with patch.object(host.shutil, "which", side_effect=sbin):
            self.assertEqual(host.openconnect(), "/usr/sbin/openconnect")
            self.assertEqual(host.Tunnel().status()["missing"], ["ocproxy"])
        # One on PATH comes first.
        with patch.object(host.shutil, "which", side_effect=lambda name, path=None: "/opt/bin/openconnect" if path is None else "/usr/sbin/openconnect"):
            self.assertEqual(host.openconnect(), "/opt/bin/openconnect")

    def test_install_and_uninstall_speak_english_and_german_in_a_german_environment(self):
        # The installer also looks in /usr/sbin and /sbin, so the expected list depends on this machine.
        missing = "ocproxy" if shutil.which("openconnect", path="/usr/sbin:/sbin") else "openconnect, ocproxy"
        for env_lang, expected in ((dict(LANG="C.UTF-8"), ("UniBird helper installed", f"Missing: {missing}", "UniBird helper removed")),
                                   (dict(LANG="de_AT.UTF-8"), ("UniBird-Helfer installiert", f"Fehlt: {missing}", "UniBird-Helfer entfernt")),
                                   (dict(LANG="de_AT.UTF-8", LC_MESSAGES="en_GB.UTF-8"), ("UniBird helper installed", "Missing:", "UniBird helper removed")),
                                   (dict(LANG="en_GB.UTF-8", LC_ALL="de_DE.UTF-8"), ("UniBird-Helfer installiert", "Fehlt:", "UniBird-Helfer entfernt"))):
            with self.subTest(**env_lang), tempfile.TemporaryDirectory() as home:
                env = {key: value for key, value in os.environ.items() if not key.startswith("LC_") and key != "LANG"}
                # No openconnect, ocproxy or tunsocks on this PATH.
                env.update(env_lang, HOME=home, PATH=home)
                installed = subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True, text=True).stdout
                removed = subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True, text=True).stdout
                self.assertIn(expected[0], installed)
                self.assertIn(expected[1], installed)
                # A Debian or Ubuntu user is told the packages too.
                self.assertIn("Debian, Ubuntu: sudo apt install openconnect ocproxy", installed)
                self.assertIn(expected[2], removed)

    def test_the_installer_says_that_thunderbird_as_a_snap_or_flatpak_cannot_start_the_helper(self):
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home, LANG="C.UTF-8")
            installed = subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True, text=True).stdout
            # A Thunderbird installed as a Snap or Flatpak for the whole system is found as well.
            if not any(Path(path).exists() for path in ("/snap/bin/thunderbird", "/var/lib/flatpak/app/org.mozilla.Thunderbird")):
                self.assertNotIn("Snap", installed)
            (Path(home) / ".local/share/flatpak/app/org.mozilla.Thunderbird").mkdir(parents=True)
            installed = subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True, text=True).stdout
            self.assertIn("Thunderbird as a Snap or Flatpak cannot start the helper", installed)

    def test_the_installer_enters_unibird_in_thunderbirds_list_of_allowed_experiments_only_when_asked(self):
        with tempfile.TemporaryDirectory() as home:
            home = Path(home)
            env = dict(os.environ, HOME=str(home), LANG="C.UTF-8")
            env.pop("XDG_CONFIG_HOME", None)
            # Thunderbird 153 and later make new profiles under ~/.config/thunderbird, older ones under ~/.thunderbird.
            new, old, elsewhere, own = home / ".config/thunderbird/a.default", home / ".thunderbird/b.default", home / "c", home / ".thunderbird/d.default"
            spread = home / ".thunderbird/e.default"
            for directory in (new, old, elsewhere, own, spread):
                directory.mkdir(parents=True)
            (home / ".config/thunderbird/profiles.ini").write_text(
                f"[Install4F96D1932A9F858E]\nDefault=a.default\n\n[Profile0]\nName=a\nIsRelative=1\nPath=a.default\n\n"
                f"[Profile1]\nName=c\nIsRelative=0\nPath={elsewhere}\n")
            (home / ".thunderbird/profiles.ini").write_text("[Profile0]\nName=b\nIsRelative=1\nPath=b.default\n\n[Profile1]\nName=d\nIsRelative=1\nPath=d.default\n"
                                                           "\n[Profile2]\nName=e\nIsRelative=1\nPath=e.default\n")
            (new / "prefs.js").write_text('user_pref("extensions.experiments.allowed", "mine@example.org");\n')
            (old / "user.js").write_text('user_pref("mail.biff.play_sound", false);\n')
            mine = 'user_pref( "extensions.experiments.allowed" , \'mine@example.org\' ) ;\n'
            (own / "user.js").write_text(mine)
            # Spread over lines, behind a block comment: still the profile's own setting.
            spread_out = '/* add-ons */ user_pref(\n  "extensions.experiments.allowed",\n  "mine@example.org"\n);\n'
            (spread / "user.js").write_text(spread_out)
            run = lambda *args: subprocess.run([sys.executable, ROOT / "helper/install.py", *args], env=env, check=True, capture_output=True, text=True).stdout
            asked = run()
            self.assertIn("--allow-experiment", asked)
            self.assertFalse((new / "user.js").exists() or (elsewhere / "user.js").exists())
            self.assertEqual((old / "user.js").read_text(), 'user_pref("mail.biff.play_sound", false);\n')
            line = lambda ids: f'user_pref("extensions.experiments.allowed", "{ids}"); // UniBird: install.py --allow-experiment\n'
            for _ in range(2):
                written = run("--allow-experiment")
                self.assertEqual((new / "user.js").read_text(), line("tbpro-add-on@thunderbird.net,owl@beonex.com,mine@example.org,unibird@mschabhuettl.github.io"))
                self.assertEqual((elsewhere / "user.js").read_text(), line("tbpro-add-on@thunderbird.net,owl@beonex.com,unibird@mschabhuettl.github.io"))
                self.assertEqual((old / "user.js").read_text(), 'user_pref("mail.biff.play_sound", false);\n' + line("tbpro-add-on@thunderbird.net,owl@beonex.com,unibird@mschabhuettl.github.io"))
            # A line of the user's own for the list is left as it is, and named.
            self.assertEqual((own / "user.js").read_text(), mine)
            self.assertEqual((spread / "user.js").read_text(), spread_out)
            self.assertIn(str(new / "user.js"), written)
            self.assertIn(f"{own / 'user.js'} already sets extensions.experiments.allowed", written)
            removed = subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True, text=True).stdout
            self.assertEqual((new / "user.js").read_text(), "")
            self.assertEqual((old / "user.js").read_text(), 'user_pref("mail.biff.play_sound", false);\n')
            self.assertEqual((own / "user.js").read_text(), mine)
            self.assertIn("extensions.experiments.allowed", removed)

    def test_install_manifest(self):
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home, LANG="C.UTF-8")
            installed = subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True, text=True).stdout
            self.assertNotIn("were ended", installed, "a first install claimed to end a running helper")
            manifest = json.loads((Path(home) / ".mozilla/native-messaging-hosts/at.unibird.vpn.json").read_text())
            self.assertEqual(manifest["allowed_extensions"], ["unibird@mschabhuettl.github.io"])
            self.assertEqual(manifest["type"], "stdio")
            self.assertTrue(os.access(manifest["path"], os.X_OK))


    def test_install_creates_private_directories_and_refuses_unsafe_paths(self):
        install = lambda env: subprocess.run(["sh", "-c", f"umask 0002; exec {sys.executable} {ROOT / 'helper/install.py'}"],
                                             env=env, capture_output=True, text=True)
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home)
            # A permissive umask: everything the installer creates is still private.
            self.assertEqual(install(env).returncode, 0)
            for path in [".local", ".local/lib", ".local/lib/unibird", ".mozilla", ".mozilla/native-messaging-hosts"]:
                self.assertEqual((Path(home) / path).stat().st_mode & 0o077, 0, path)
            for path in [".local/lib/unibird/unibird.py", ".mozilla/native-messaging-hosts/at.unibird.vpn.json"]:
                self.assertEqual((Path(home) / path).stat().st_mode & 0o022, 0, path)
        # Group write for the user's own private group (umask 0002 with user private groups)
        # is no risk: nobody else is in that group.
        private_group = not grp.getgrgid(os.getgid()).gr_mem and \
            [entry.pw_name for entry in pwd.getpwall() if entry.pw_gid == os.getgid()] == [pwd.getpwuid(os.getuid()).pw_name]
        if private_group:
            with tempfile.TemporaryDirectory() as home:
                (Path(home) / ".local").mkdir(mode=0o700)
                (Path(home) / ".local").chmod(0o775)
                self.assertEqual(install(dict(os.environ, HOME=home)).returncode, 0)
        # Any directory on the way that others can write to, or a link on the way, is refused.
        # A group shared with others needs a second group of the user to set up; without one
        # only the write bit for others is checked.
        shared = next((gid for gid in os.getgroups() if gid != os.getgid()), None)
        cases = [(".local", 0o757, os.getgid())]
        if shared is not None:
            cases += [(".local", 0o775, shared), (".local/lib", 0o775, shared), (".mozilla", 0o775, shared)]
        for unsafe, mode, group in cases:
            with self.subTest(unsafe=unsafe, mode=oct(mode)), tempfile.TemporaryDirectory() as home:
                directory = Path(home)
                for part in Path(unsafe).parts:
                    directory = directory / part
                    directory.mkdir(mode=0o700)
                    directory.chmod(0o700)
                directory.chmod(mode)
                os.chown(directory, -1, group)
                result = install(dict(os.environ, HOME=home))
                self.assertNotEqual(result.returncode, 0, f"installed below {unsafe} with mode {mode:o}, group {group}")
                self.assertIn(str(Path(home) / unsafe), result.stderr)
                self.assertFalse((Path(home) / ".local/lib/unibird/unibird.py").exists())
        for link in [".local/lib", ".local/lib/unibird"]:
            with self.subTest(link=link), tempfile.TemporaryDirectory() as home, tempfile.TemporaryDirectory() as elsewhere:
                (Path(home) / link).parent.mkdir(parents=True, exist_ok=True)
                for directory in [Path(home) / ".local", Path(home) / ".local/lib"]:
                    if directory.is_dir() and not directory.is_symlink():
                        directory.chmod(0o700)
                (Path(home) / link).symlink_to(elsewhere)
                result = install(dict(os.environ, HOME=home))
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(list(Path(elsewhere).rglob("*")), [], f"installed through a link at {link}")
        # Above HOME too: there others could move HOME away. The installer names that directory.
        with tempfile.TemporaryDirectory() as above:
            home = Path(above) / "home"
            home.mkdir(mode=0o700)
            Path(above).chmod(0o757)
            try:
                result = install(dict(os.environ, HOME=str(home)))
            finally:
                Path(above).chmod(0o700)
            self.assertNotEqual(result.returncode, 0, "installed below a directory others can write to")
            self.assertIn(f"{above} ", result.stderr)
            self.assertEqual(list(home.iterdir()), [], "the installer wrote before it checked above HOME")

    def test_install_refuses_unsafe_leaves_acls_odd_shapes_and_checks_the_state_path(self):
        install = lambda env: subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, capture_output=True, text=True)
        def tree(home, *parts):
            directory = Path(home)
            for part in parts:
                directory = directory / part
                directory.mkdir(mode=0o700, exist_ok=True)
                directory.chmod(0o700)
            return directory
        # A leaf that others can write to: whatever they put there would run as the user.
        for leaf in [(".local", "lib", "unibird"), (".local", "state", "unibird")]:
            with self.subTest(leaf=leaf), tempfile.TemporaryDirectory() as home:
                tree(home, *leaf).chmod(0o777)
                result = install(dict(os.environ, HOME=home))
                self.assertNotEqual(result.returncode, 0, f"accepted a world-writable {'/'.join(leaf)}")
                self.assertIn(str(Path(home, *leaf)), result.stderr)
        # The state path is checked like the others.
        with tempfile.TemporaryDirectory() as home, tempfile.TemporaryDirectory() as elsewhere:
            tree(home, ".local")
            (Path(home) / ".local/state").symlink_to(elsewhere)
            self.assertNotEqual(install(dict(os.environ, HOME=home)).returncode, 0, "accepted a link at .local/state")
        # An access ACL whose mask allows writing lets a named user write, whatever the group is.
        with tempfile.TemporaryDirectory() as home:
            local = tree(home, ".local")
            acl = struct.pack("<I", 2) + b"".join(struct.pack("<HHI", tag, perm, ident) for tag, perm, ident in
                                                 [(1, 7, 0xffffffff), (2, 7, 65534), (4, 5, 0xffffffff), (0x10, 7, 0xffffffff), (0x20, 5, 0xffffffff)])
            os.setxattr(local, "system.posix_acl_access", acl)
            result = install(dict(os.environ, HOME=home))
            self.assertNotEqual(result.returncode, 0, "accepted a directory a named user may write to through an ACL")
        # Links planted at the helper's and the manifest's place are replaced, not written through.
        with tempfile.TemporaryDirectory() as home, tempfile.TemporaryDirectory() as elsewhere:
            planted = [tree(home, ".local", "lib", "unibird") / "unibird.py", tree(home, ".mozilla", "native-messaging-hosts") / "at.unibird.vpn.json"]
            for index, link in enumerate(planted):
                (Path(elsewhere) / str(index)).write_text("untouched")
                link.symlink_to(Path(elsewhere) / str(index))
            self.assertEqual(install(dict(os.environ, HOME=home)).returncode, 0)
            for index, link in enumerate(planted):
                self.assertFalse(link.is_symlink(), f"{link} is still a link")
                self.assertEqual((Path(elsewhere) / str(index)).read_text(), "untouched", f"written through {link}")
        # Odd shapes end with a message, not a traceback.
        for odd in ["file-at-lib", "directory-at-manifest", "directory-at-helper"]:
            with self.subTest(odd=odd), tempfile.TemporaryDirectory() as home:
                if odd == "file-at-lib":
                    tree(home, ".local")
                    (Path(home) / ".local/lib").write_text("")
                elif odd == "directory-at-helper":
                    tree(home, ".local", "lib", "unibird", "unibird.py")
                else:
                    tree(home, ".mozilla", "native-messaging-hosts", "at.unibird.vpn.json")
                result = install(dict(os.environ, HOME=home))
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("Traceback", result.stderr)
                self.assertIn("UniBird:", result.stderr)

    def test_the_installed_helper_runs_isolated_and_names_an_unsafe_directory(self):
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home)
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            helper = Path(home) / ".local/lib/unibird/unibird.py"
            marker = Path(home) / "planted-ran"
            (helper.parent / "shlex.py").write_text(f"open({str(marker)!r}, 'w').close()\nfrom importlib import import_module\n")
            def call(message):
                buffer = io.BytesIO()
                host.write_message(buffer, message)
                result = subprocess.run([helper], input=buffer.getvalue(), env=env, capture_output=True, timeout=15)
                return host.read_message(io.BytesIO(result.stdout))
            call({"action": "status", "owner": OWNER})
            self.assertFalse(marker.exists(), "the helper imported a module planted next to it")
            (Path(home) / ".local/state/unibird").chmod(0o777)
            self.assertEqual(call({"action": "status", "owner": OWNER}).get("error"), "unsafe_directory")

    def test_uninstall_removes_everything_without_starting_a_supervisor(self):
        with tempfile.TemporaryDirectory() as home:
            runtime = Path(home) / "run"
            runtime.mkdir(mode=0o700)
            env = dict(os.environ, HOME=home, XDG_RUNTIME_DIR=str(runtime))
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            (runtime / "unibird").mkdir(mode=0o700)
            (runtime / "unibird/tun-0123456789abcdef.sock").touch()
            subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True)
            for path in [".local/lib/unibird", ".local/state/unibird", ".mozilla/native-messaging-hosts/at.unibird.vpn.json", "run/unibird"]:
                self.assertFalse((Path(home) / path).exists(), path)
            started = []
            for proc in Path("/proc").iterdir():
                try:
                    if f"HOME={home}".encode() in (proc / "environ").read_bytes().split(b"\0"):
                        started.append(proc.name)
                except OSError:
                    pass
            self.assertEqual(started, [], "uninstall started a supervisor")
            # A tunnel left by a supervisor that died hard is ended as well.
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            state = Path(home) / ".local/state/unibird"
            self.assertTrue(state.is_dir(), "the installer did not prepare the state directory")
            orphan = subprocess.Popen(["sleep", "120"], start_new_session=True)
            try:
                (state / "tunnel").write_text(f"{orphan.pid} {host.process_stat(orphan.pid)[1]}")
                subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True)
                self.assertIsNotNone(orphan.wait(timeout=5))
                self.assertFalse(state.exists())
            finally:
                orphan.kill()
                orphan.wait()


class ShutdownWindowTests(unittest.TestCase):
    def test_a_request_reset_by_an_exiting_supervisor_is_sent_again_once(self):
        with tempfile.TemporaryDirectory() as home:
            state = Path(home) / ".local/state/unibird"
            state.mkdir(parents=True, mode=0o700)
            listener = socket.socket(socket.AF_UNIX)
            listener.bind(str(state / "control.sock"))
            listener.listen(4)

            def supervisor():
                # The first connection meets a supervisor that is just exiting.
                conn, _ = listener.accept()
                conn.close()
                conn, _ = listener.accept()
                with conn, conn.makefile("rwb", buffering=0) as stream:
                    host.read_message(stream)
                    host.write_message(stream, {"running": False, "port": None, "expires": None, "missing": [], "foreign": False})
            server = threading.Thread(target=supervisor, daemon=True)
            server.start()
            cwd = os.getcwd()
            try:
                with patch.dict(os.environ, HOME=home):
                    self.assertEqual(host.request({"action": "status", "owner": OWNER})["running"], False)
            finally:
                os.chdir(cwd)
                listener.close()


class StartingTests(unittest.TestCase):
    def test_the_port_is_named_only_once_the_tunnels_own_proxy_listens(self):
        with tempfile.TemporaryDirectory() as directory:
            gate = Path(directory) / "gate"
            fake = fake_openconnect(directory, gate=gate)
            tunnel = host.Tunnel()
            with patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"):
                try:
                    first = tunnel.start(uuid.uuid4().hex)
                    self.assertEqual((first["running"], first["starting"], first["port"]), (True, True, None))
                    gate.touch()
                    wait_listening(tunnel.port)
                    ready = tunnel.status()
                    self.assertEqual((ready["running"], ready["starting"], ready["port"]), (True, False, tunnel.port))
                finally:
                    tunnel.stop()


    def test_a_listener_on_another_address_with_the_same_port_does_not_end_the_start(self):
        with tempfile.TemporaryDirectory() as directory:
            gate = Path(directory) / "gate"
            fake = fake_openconnect(directory, gate=gate)
            tunnel = host.Tunnel()
            with patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"):
                other = socket.socket()
                try:
                    tunnel.start(uuid.uuid4().hex)
                    other.bind(("127.0.0.2", tunnel.port))
                    other.listen()
                    state = tunnel.status()
                    self.assertEqual((state["running"], state["starting"], state["taken"]), (True, True, False),
                                     "a listener on 127.0.0.2 counted as holding the tunnel's port")
                    gate.touch()
                    wait_listening(tunnel.port)
                    self.assertEqual(tunnel.status()["port"], tunnel.port)
                finally:
                    other.close()
                    tunnel.stop()

    def test_the_own_proxy_binding_between_two_reads_of_the_tables_is_not_a_foreign_listener(self):
        with tempfile.TemporaryDirectory() as directory:
            gate = Path(directory) / "gate"
            fake = fake_openconnect(directory, gate=gate)
            tunnel = host.Tunnel()
            original = Path.read_text
            armed = []

            def read_text(path, *args, **kwargs):
                content = original(path, *args, **kwargs)
                if armed and str(path) == "/proc/net/tcp":
                    # The table is read before the proxy binds; it binds right after.
                    armed.clear()
                    gate.touch()
                    wait_listening(tunnel.port)
                return content
            with patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"):
                try:
                    tunnel.start(uuid.uuid4().hex)
                    armed.append(True)
                    with patch.object(host.Path, "read_text", autospec=True, side_effect=read_text):
                        state = tunnel.status()
                    self.assertEqual((state["running"], state["taken"]), (True, False),
                                     "the tunnel's own proxy was taken for a foreign listener")
                    self.assertEqual(tunnel.status()["port"], tunnel.port)
                finally:
                    tunnel.stop()

    def test_a_foreign_listener_after_the_proxy_listened_ends_the_tunnel_without_counting_as_taken(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = fake_openconnect(directory)
            tunnel = host.Tunnel()
            with patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"):
                try:
                    tunnel.start(uuid.uuid4().hex)
                    port = named_port(tunnel.status)
                    # The proxy dies and another process listens in its place.
                    members = host.session_members(tunnel.child.pid, tunnel.started)
                    for pid in members:
                        if pid != tunnel.child.pid:
                            os.kill(pid, signal.SIGKILL)
                    with socket.socket() as foreign:
                        foreign.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                        for attempt in range(100):
                            try:
                                foreign.bind(("127.0.0.1", port))
                                break
                            except OSError:
                                time.sleep(.05)
                        foreign.listen()
                        state = tunnel.status()
                        self.assertEqual((state["running"], state["taken"]), (False, False),
                                         "a listener that came after the proxy counted as taking the port at the start")
                finally:
                    tunnel.stop()

    def test_a_foreign_listener_on_a_wildcard_or_mapped_address_ends_the_start(self):
        for family, address in [(socket.AF_INET, "0.0.0.0"), (socket.AF_INET6, "::"), (socket.AF_INET6, "::ffff:127.0.0.1"),
                                (socket.AF_INET6, "::ffff:0.0.0.0")]:
            with self.subTest(address=address), tempfile.TemporaryDirectory() as directory:
                fake = fake_openconnect(directory, gate=Path(directory) / "gate")
                tunnel = host.Tunnel()
                with patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"), \
                        socket.socket(family) as foreign:
                    try:
                        tunnel.start(uuid.uuid4().hex)
                        foreign.bind((address, tunnel.port))
                        foreign.listen()
                        state = tunnel.status()
                        self.assertEqual((state["running"], state["taken"]), (False, True), f"a listener on {address} was not seen")
                    finally:
                        tunnel.stop()


class ProcessOwnershipTests(unittest.TestCase):
    def test_stop_kills_proxy_even_when_leader_exits_first(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = Path(directory) / "openconnect"
            child_code = "import signal,socket,time;signal.signal(signal.SIGTERM,signal.SIG_IGN);s=socket.socket();s.bind(('127.0.0.1',int(__import__('sys').argv[1])));s.listen();time.sleep(60)"
            fake.write_text("#!/usr/bin/python3\nimport sys,shlex,subprocess,time\n"
                            "sys.stdin.readline()\n"
                            "port=__import__('os').environ['UNIBIRD_PORT']\n"
                            f"subprocess.Popen([sys.executable,'-c',{child_code!r},port],process_group=0)\n"
                            "time.sleep(60)\n")
            fake.chmod(0o700)
            tunnel = host.Tunnel()
            with patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"):
                tunnel.start(uuid.uuid4().hex)
                port = tunnel.port
                try:
                    for attempt in range(50):
                        try:
                            with socket.create_connection(("127.0.0.1", port), timeout=.1):
                                break
                        except OSError:
                            time.sleep(.02)
                    else:
                        self.fail("proxy fixture did not start")
                    tunnel.stop()
                    # SIGKILL delivery is asynchronous even after the leader was reaped.
                    for attempt in range(50):
                        try:
                            with socket.create_connection(("127.0.0.1", port), timeout=.2):
                                pass
                        except OSError:
                            break
                        time.sleep(.02)
                    else:
                        self.fail("proxy survived stop")
                finally:
                    tunnel.stop()


def fake_openconnect(directory, survive_proxy=True, gate=None):
    """openconnect stand-in that runs the --script proxy; the proxy listens on its -D port,
    once the gate file exists if one is given."""
    wait = f"import os\nwhile not os.path.exists({str(gate)!r}): time.sleep(.02)\n" if gate else ""
    proxy_code = ("import socket,sys,time\n" + wait +
                  "s=socket.socket();s.bind(('127.0.0.1',int(sys.argv[1])));s.listen();time.sleep(120)")
    fake = Path(directory) / "openconnect"
    fake.write_text("#!/usr/bin/python3\nimport sys,shlex,subprocess,time\n"
                    "sys.stdin.readline()\n"
                    "print('Session authentication will expire at Tue Dec 15 23:59:00 2026',flush=True)\n"
                    "port=__import__('os').environ['UNIBIRD_PORT']\n"
                    f"proxy=subprocess.Popen([sys.executable,'-c',{proxy_code!r},port],process_group=0)\n"
                    + ("time.sleep(120)\n" if survive_proxy else "proxy.wait()\n"))
    fake.chmod(0o700)
    return fake


def named_port(ask):
    """Waits until the helper names the tunnel's port, which it does once the proxy listens."""
    for attempt in range(100):
        state = ask()
        if state["port"] is not None:
            return state["port"]
        time.sleep(.05)
    raise AssertionError("the helper never named the port")


def wait_listening(port):
    for attempt in range(100):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=.1):
                return
        except OSError:
            time.sleep(.02)
    raise AssertionError("proxy fixture did not start")


class PortOwnershipTests(unittest.TestCase):
    def test_a_foreign_listener_on_the_tunnel_port_is_not_the_tunnel(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = fake_openconnect(directory)
            tunnel = host.Tunnel()
            with patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"):
                tunnel.start(uuid.uuid4().hex)
                port = tunnel.port
                try:
                    wait_listening(port)
                    self.assertTrue(tunnel.status()["running"])
                    # The proxy dies, openconnect lives on, and another process takes the port.
                    for pid in host.session_members(tunnel.child.pid, 0):
                        if pid != tunnel.child.pid:
                            os.kill(pid, signal.SIGKILL)
                    for attempt in range(100):
                        foreign = socket.socket()
                        try:
                            foreign.bind(("127.0.0.1", port))
                            break
                        except OSError:
                            foreign.close()
                            time.sleep(.05)
                    else:
                        self.fail("port not released")
                    with foreign:
                        foreign.listen(1)
                        state = tunnel.status()
                        self.assertFalse(state["running"])
                        self.assertIsNone(state["port"])
                finally:
                    tunnel.stop()


REAL = [shutil.which(name) for name in ("openconnect", "ocproxy")]
# The real openconnect, without the test stand-ins that come first on PATH in integration runs.
REAL = [path if path and "stand-ins" not in path else None for path in REAL]


def cstp_stand_in(directory):
    """Loopback stand-in for the gateway's CSTP step only: answers the tunnel CONNECT with the
    headers openconnect needs to run its --script-tun child, then keeps the connection open."""
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
                    "-keyout", f"{directory}/key.pem", "-out", f"{directory}/cert.pem"], check=True, capture_output=True)
    public = subprocess.run(["openssl", "x509", "-pubkey", "-noout", "-in", f"{directory}/cert.pem"], check=True, capture_output=True).stdout
    der = subprocess.run(["openssl", "pkey", "-pubin", "-outform", "der"], input=public, check=True, capture_output=True).stdout
    pin = "pin-sha256:" + base64.b64encode(hashlib.sha256(der).digest()).decode()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(f"{directory}/cert.pem", f"{directory}/key.pem")
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(2)

    def serve():
        while True:
            try:
                raw, _ = server.accept()
            except OSError:
                return
            with raw:
                try:
                    conn = context.wrap_socket(raw, server_side=True)
                    data = b""
                    while b"\r\n\r\n" not in data:
                        part = conn.recv(4096)
                        if not part:
                            break
                        data += part
                    conn.sendall(b"HTTP/1.1 200 OK\r\nX-CSTP-Version: 1\r\nX-CSTP-Address: 10.99.0.2\r\n"
                                 b"X-CSTP-Netmask: 255.255.255.0\r\nX-CSTP-MTU: 1300\r\nX-CSTP-Keepalive: 20\r\n"
                                 b"X-CSTP-DPD: 30\r\n\r\n")
                    while conn.recv(4096):
                        pass
                except OSError:
                    pass
    threading.Thread(target=serve, daemon=True).start()
    return server, f"127.0.0.1:{server.getsockname()[1]}", pin


@unittest.skipUnless(all(REAL), "real openconnect and ocproxy are not installed; the helper ran only against stand-ins")
class RealProgramsTests(unittest.TestCase):
    """The helper with the installed openconnect and ocproxy, on loopback only."""

    def test_a_real_tunnel_counts_as_running_after_the_grace_and_stop_ends_it(self):
        with tempfile.TemporaryDirectory() as directory:
            server, address, pin = cstp_stand_in(directory)
            # Same PID and process model as the real program: the wrapper only swaps the
            # gateway for the loopback stand-in and pins its certificate, then execs.
            wrapper = Path(directory) / "openconnect"
            wrapper.write_text("#!/bin/sh\n"
                               f'[ "$(eval echo \\${{$#}})" = "{address}" ] || exit 99\n'
                               f'exec {REAL[0]} --servercert {pin} "$@"\n')
            wrapper.chmod(0o700)
            tunnel = host.Tunnel()
            with patch.object(host, "GATEWAY", address), \
                    patch.object(host.shutil, "which", side_effect=lambda name: str(wrapper) if name == "openconnect" else REAL[1]):
                tunnel.start(uuid.uuid4().hex)
                port = tunnel.port
                try:
                    # Every local user can read a command line; the port must not be in it
                    # before the proxy holds it.
                    leader_line = Path(f"/proc/{tunnel.child.pid}/cmdline").read_bytes()
                    self.assertNotIn(f"-D {port}".encode(), leader_line, "the port is in openconnect's command line")
                    wait_listening(port)
                    session = tunnel.child.pid
                    tunnel.listen_grace = time.monotonic() - 1
                    self.assertTrue(tunnel.status()["running"], "a healthy real tunnel counted as gone after the grace")
                    # The real ocproxy behind the helper's socket answers a SOCKS5 greeting through it.
                    with socket.socket(socket.AF_UNIX) as conn:
                        conn.settimeout(5)
                        conn.connect(named_path(tunnel.status))
                        conn.sendall(b"\x05\x01\x00")
                        self.assertEqual(conn.recv(2), b"\x05\x00", "the real ocproxy did not answer through the socket")
                    self.assertIsNone(tunnel.child.poll())
                    tunnel.stop()
                    with self.assertRaises(OSError):
                        with socket.create_connection(("127.0.0.1", port), timeout=.5):
                            pass
                    left = [pid for pid in os.listdir("/proc") if pid.isdigit() and (host.process_stat(pid) or (0,))[0] == session]
                    self.assertEqual(left, [], "members of the tunnel's session survived stop()")
                finally:
                    tunnel.stop()
                    server.close()


    def test_a_foreign_listener_on_the_reserved_port_never_gets_named_as_the_tunnel(self):
        with tempfile.TemporaryDirectory() as directory:
            server, address, pin = cstp_stand_in(directory)
            wrapper = Path(directory) / "openconnect"
            wrapper.write_text("#!/bin/sh\n"
                               f'[ "$(eval echo \\${{$#}})" = "{address}" ] || exit 99\n'
                               f'exec {REAL[0]} --servercert {pin} "$@"\n')
            wrapper.chmod(0o700)
            tunnel = host.Tunnel()
            with patch.object(host, "GATEWAY", address), patch.object(host, "GRACE", 4, create=True), \
                    patch.object(host.shutil, "which", side_effect=lambda name: str(wrapper) if name == "openconnect" else REAL[1]):
                first = tunnel.start(uuid.uuid4().hex)
                # Another local user takes the reserved port before ocproxy binds it.
                foreign = socket.socket()
                foreign.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    foreign.bind(("127.0.0.1", tunnel.port))
                    foreign.listen()
                    self.assertIsNone(first["port"], "the port was named before the tunnel's proxy held it")
                    seen = []
                    deadline = time.monotonic() + 8
                    while time.monotonic() < deadline:
                        state = tunnel.status()
                        seen.append(state)
                        if not state["running"]:
                            break
                        time.sleep(.2)
                    self.assertEqual([s["port"] for s in seen if s["port"] is not None], [],
                                     "the helper named a port held by a foreign process")
                    self.assertFalse(seen[-1]["running"], "a tunnel whose proxy never listened was kept past the grace")
                    self.assertTrue(seen[-1]["taken"])
                finally:
                    foreign.close()
                    tunnel.stop()
                    server.close()

    def test_a_foreign_listener_on_the_reserved_port_ends_the_start_at_once_and_is_named(self):
        with tempfile.TemporaryDirectory() as directory:
            server, address, pin = cstp_stand_in(directory)
            wrapper = Path(directory) / "openconnect"
            wrapper.write_text("#!/bin/sh\n"
                               f'[ "$(eval echo \\${{$#}})" = "{address}" ] || exit 99\n'
                               f'exec {REAL[0]} --servercert {pin} "$@"\n')
            wrapper.chmod(0o700)
            tunnel = host.Tunnel()
            with patch.object(host, "GATEWAY", address), \
                    patch.object(host.shutil, "which", side_effect=lambda name: str(wrapper) if name == "openconnect" else REAL[1]):
                tunnel.start(uuid.uuid4().hex)
                foreign = socket.socket()
                foreign.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    foreign.bind(("127.0.0.1", tunnel.port))
                    foreign.listen()
                    began = time.monotonic()
                    while time.monotonic() - began < 10 and tunnel.status()["running"]:
                        time.sleep(.2)
                    state = tunnel.status()
                    self.assertFalse(state["running"], "the start waited out the grace although a foreign process held the port")
                    self.assertTrue(state.get("taken"), "the helper did not say that the port was taken")
                    self.assertLess(time.monotonic() - began, 10)
                finally:
                    foreign.close()
                    tunnel.stop()
                    server.close()

    def test_a_hard_killed_supervisor_takes_the_real_tunnel_with_it(self):
        with tempfile.TemporaryDirectory() as directory:
            server, address, pin = cstp_stand_in(directory)
            wrapper = Path(directory) / "openconnect"
            wrapper.write_text("#!/bin/sh\n"
                               f'[ "$(eval echo \\${{$#}})" = "{address}" ] || exit 99\n'
                               f'exec {REAL[0]} --servercert {pin} "$@"\n')
            wrapper.chmod(0o700)
            supervisor = subprocess.Popen([sys.executable, "-c", (
                "import importlib.util,sys,time\n"
                f"spec=importlib.util.spec_from_file_location('host',{str(ROOT / 'helper/unibird.py')!r})\n"
                "host=importlib.util.module_from_spec(spec);spec.loader.exec_module(host)\n"
                f"host.GATEWAY={address!r}\n"
                f"host.shutil.which=lambda name:{str(wrapper)!r} if name=='openconnect' else {REAL[1]!r}\n"
                "tunnel=host.Tunnel();state=tunnel.start('x'*16)\n"
                "print(tunnel.port,tunnel.child.pid,flush=True);time.sleep(120)\n")],
                stdout=subprocess.PIPE, start_new_session=True)
            try:
                port, session = map(int, supervisor.stdout.readline().split())
                wait_listening(port)
                supervisor.kill()
                supervisor.wait()
                for attempt in range(100):
                    if not host.session_members(session, 0):
                        break
                    time.sleep(.1)
                else:
                    self.fail("the tunnel outlived its supervisor")
                with self.assertRaises(OSError):
                    with socket.create_connection(("127.0.0.1", port), timeout=.5):
                        pass
            finally:
                for pid in host.session_members(session, 0) if "session" in locals() else []:
                    os.kill(pid, signal.SIGKILL)
                supervisor.kill()
                server.close()


class LeaseTests(unittest.TestCase):
    def test_the_tunnel_ends_when_the_add_on_stops_asking(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = fake_openconnect(directory)
            address = str(Path(directory) / "control.sock")
            listener = socket.socket(socket.AF_UNIX)
            listener.bind(address)
            listener.listen(4)
            lock = open(Path(directory) / "lock", "a+b")
            def ask(message):
                with socket.socket(socket.AF_UNIX) as conn, conn.makefile("rwb", buffering=0) as stream:
                    conn.connect(address)
                    host.write_message(stream, message)
                    return host.read_message(stream)
            with patch.object(host, "LEASE", 2), patch.object(host, "TICK", .2), \
                    patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"), \
                    patch.object(host.signal, "signal"):
                server = threading.Thread(target=host.serve, args=(listener, lock))
                server.start()
                ask({"action": "start", "token": uuid.uuid4().hex, "owner": OWNER})
                state = {"port": named_port(lambda: ask({"action": "status", "owner": OWNER}))}
                for attempt in range(6):
                    time.sleep(.5)
                    self.assertTrue(ask({"action": "status", "owner": OWNER})["running"], "asking keeps the lease")
                # Another profile asking does not keep the tunnel alive, also when it asks more
                # often than the supervisor's tick.
                other = uuid.uuid4().hex
                for attempt in range(200):
                    if not server.is_alive():
                        break
                    try:
                        ask({"action": "status", "owner": other})
                    except OSError:
                        break
                    time.sleep(.05)
                else:
                    self.fail("the supervisor outlived its lease while another profile kept asking")
                server.join(timeout=10)
                self.assertFalse(server.is_alive(), "the supervisor did not end after the lease ran out")
                with self.assertRaises(OSError):
                    with socket.create_connection(("127.0.0.1", state["port"]), timeout=.5):
                        pass


class SupervisorChangeTests(unittest.TestCase):
    def test_stop_leaves_a_record_that_names_another_session(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = fake_openconnect(directory)
            record = Path(directory) / "tunnel"
            with patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"):
                tunnel = host.Tunnel(record)
                tunnel.start(uuid.uuid4().hex)
                # Meanwhile a new supervisor recorded its own tunnel.
                record.write_text("4242 4242")
                tunnel.stop()
                self.assertEqual(record.read_text() if record.exists() else None, "4242 4242",
                                 "the old supervisor deleted the new tunnel's record")

    def test_the_supervisor_reaps_a_left_tunnel_under_the_lock_at_its_start(self):
        with tempfile.TemporaryDirectory() as directory:
            record = Path(directory) / "tunnel"
            orphan = subprocess.Popen(["sleep", "120"], start_new_session=True)
            listener = socket.socket(socket.AF_UNIX)
            listener.bind(str(Path(directory) / "control.sock"))
            listener.listen(4)
            holder = open(Path(directory) / "lock", "a+b")
            fcntl.flock(holder, fcntl.LOCK_EX)
            try:
                record.write_text(f"{orphan.pid} {host.process_stat(orphan.pid)[1]}")
                with patch.object(host, "LEASE", 1), patch.object(host, "TICK", .2), patch.object(host.signal, "signal"):
                    server = threading.Thread(target=host.serve, args=(listener, open(Path(directory) / "lock", "a+b"), record))
                    server.start()
                    time.sleep(1)
                    self.assertIsNone(orphan.poll(), "the supervisor reaped without the lock")
                    fcntl.flock(holder, fcntl.LOCK_UN)
                    self.assertIsNotNone(orphan.wait(timeout=10))
                    server.join(timeout=10)
                    self.assertFalse(server.is_alive())
            finally:
                fcntl.flock(holder, fcntl.LOCK_UN)
                holder.close()
                orphan.kill()
                orphan.wait()

    def test_the_supervisor_ends_its_tunnel_under_the_lock(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = fake_openconnect(directory)
            address = str(Path(directory) / "control.sock")
            listener = socket.socket(socket.AF_UNIX)
            listener.bind(address)
            listener.listen(4)
            lock = open(Path(directory) / "lock", "a+b")
            with patch.object(host, "LEASE", 1), patch.object(host, "TICK", .2), \
                    patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"), \
                    patch.object(host.signal, "signal"):
                server = threading.Thread(target=host.serve, args=(listener, lock))
                server.start()
                with socket.socket(socket.AF_UNIX) as conn, conn.makefile("rwb", buffering=0) as stream:
                    conn.connect(address)
                    host.write_message(stream, {"action": "start", "token": uuid.uuid4().hex, "owner": OWNER})
                    host.read_message(stream)
                # Another request holds the lock, as one does while it starts a new supervisor.
                holder = open(Path(directory) / "lock", "a+b")
                fcntl.flock(holder, fcntl.LOCK_EX)
                try:
                    time.sleep(2.5)
                    self.assertTrue(server.is_alive(), "the supervisor ended its tunnel without the lock")
                finally:
                    fcntl.flock(holder, fcntl.LOCK_UN)
                    holder.close()
                server.join(timeout=10)
                self.assertFalse(server.is_alive())


class UninstallOlderTests(unittest.TestCase):
    def test_uninstall_does_not_depend_on_the_installed_helper_version(self):
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home)
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            # An older installed helper without the shutdown of this version.
            (Path(home) / ".local/lib/unibird/unibird.py").write_text("# older helper\n")
            result = subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse((Path(home) / ".local/state/unibird").exists())


class DirectoryRuleTests(unittest.TestCase):
    def test_only_a_private_group_of_the_user_counts_as_the_user(self):
        user = pwd.struct_passwd(("me", "x", 1000, 1000, "", "/var/empty", "/bin/sh"))
        other = pwd.struct_passwd(("you", "x", 1001, 1000, "", "/var/empty", "/bin/sh"))
        def group(members, name="me"):
            return grp.struct_group((name, "x", 1000, members))
        cases = [(1000, [], [user], True), (1000, ["me"], [user], True), (1001, [], [user], False),
                 (1000, ["you"], [user], False), (1000, [], [user, other], False),
                 # A shared primary group whose other accounts are not listed: its name tells it.
                 (1000, [], [user], False, "users")]
        for gid, members, accounts, expected, *name in cases:
            with self.subTest(gid=gid, members=members, accounts=[a.pw_name for a in accounts], name=name), \
                    patch.object(host.os, "getuid", return_value=1000), \
                    patch.object(host.pwd, "getpwuid", return_value=user), \
                    patch.object(host.pwd, "getpwall", return_value=accounts), \
                    patch.object(host.grp, "getgrgid", return_value=group(members, *name)):
                self.assertEqual(host.own_group(gid), expected)

    def test_home_and_every_step_need_the_user_as_owner_and_no_writer_besides(self):
        with tempfile.TemporaryDirectory() as home:
            target = Path(home) / ".local/state/unibird"
            with patch.dict(os.environ, {"HOME": home}):
                os.chmod(home, 0o777)
                with self.assertRaises(host.UnsafeDirectory, msg="a world-writable HOME was accepted"):
                    host.private_directory(target)
                os.chmod(home, 0o700)
                with patch.object(host.os, "getuid", return_value=os.getuid() + 1), patch.object(host, "own_group", return_value=False), \
                        self.assertRaises(host.UnsafeDirectory, msg="a directory of another owner was accepted"):
                    host.private_directory(target)
                self.assertEqual(host.private_directory(target), target)

    def test_a_home_reached_through_a_link_is_checked_where_it_lies_and_found_by_shutdown(self):
        with tempfile.TemporaryDirectory() as parent:
            real = Path(parent) / "real"
            real.mkdir(mode=0o700)
            link = Path(parent) / "link"
            link.symlink_to(real)
            with patch.dict(os.environ, {"HOME": str(link)}):
                # An access ACL on the real HOME lets a named user write there.
                acl = struct.pack("<I", 2) + b"".join(struct.pack("<HHI", tag, perm, ident) for tag, perm, ident in
                                                     [(1, 7, 0xffffffff), (2, 7, 65534), (4, 5, 0xffffffff), (0x10, 7, 0xffffffff), (0x20, 5, 0xffffffff)])
                os.setxattr(real, "system.posix_acl_access", acl)
                with patch.object(host, "own_group", return_value=True), \
                        self.assertRaises(host.UnsafeDirectory, msg="the ACL of a linked HOME was missed"):
                    host.private_directory(link / ".local/state/unibird")
                os.removexattr(real, "system.posix_acl_access")
                real.chmod(0o700)
                state = host.private_directory(link / ".local/state/unibird")
                helper = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)", "unibird.py"], cwd=real / ".local/state/unibird")
                # Reaped at once, as Thunderbird does: a zombie would keep shutdown waiting.
                reaper = threading.Thread(target=helper.wait)
                try:
                    time.sleep(.2)
                    reaper.start()
                    started = time.monotonic()
                    host.shutdown(state).close()
                    reaper.join(timeout=5)
                    self.assertIsNotNone(helper.returncode, "shutdown did not find a helper below a linked HOME")
                    self.assertLess(time.monotonic() - started, 10)
                finally:
                    helper.kill()
                    helper.wait()
    def test_an_existing_state_directory_is_made_private(self):
        with tempfile.TemporaryDirectory() as home, patch.dict(os.environ, {"HOME": home}):
            target = Path(home) / ".local/state/unibird"
            target.mkdir(parents=True)
            target.chmod(0o750)
            host.private_directory(target)
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o700)

    def test_checking_only_creates_nothing_and_changes_no_mode(self):
        with tempfile.TemporaryDirectory() as home, patch.dict(os.environ, HOME=home):
            target = Path(home) / ".local/state/unibird"
            with self.assertRaises(FileNotFoundError):
                host.private_directory(target, create=False)
            self.assertFalse((Path(home) / ".local").exists(), "checking created a directory")
            target.mkdir(parents=True)
            target.chmod(0o750)
            self.assertEqual(host.private_directory(target, create=False), target)
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o750, "checking changed the mode")

    def test_shutdown_removes_the_control_socket(self):
        with tempfile.TemporaryDirectory() as directory:
            address = Path(directory) / "control.sock"
            with socket.socket(socket.AF_UNIX) as listener:
                listener.bind(str(address))
                host.shutdown(Path(directory)).close()
            self.assertFalse(address.exists(), "the control socket was left after shutdown")

    def test_shutdown_returns_the_lock_held(self):
        with tempfile.TemporaryDirectory() as directory:
            lock = host.shutdown(Path(directory))
            try:
                with open(Path(directory) / "supervisor.lock", "a+b") as other, self.assertRaises(BlockingIOError):
                    fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                lock.close()


class PidReuseTests(unittest.TestCase):
    """A process that ends between the check and the signal: the kernel may give its id to a new
    process at once, so no signal may go out by that id afterwards."""

    def setUp(self):
        self.stale, self.sent = set(), []
        real = os.kill
        def kill(pid, sig):
            if pid in self.stale:
                self.sent.append((pid, sig))
            return real(pid, sig)
        patcher = patch.object(host.os, "kill", kill)
        patcher.start()
        self.addCleanup(patcher.stop)

    def end(self, process):
        process.kill()
        process.wait()
        self.stale.add(process.pid)

    def ends_after_reading(self, process):
        """The process ends right after its command line was read, as if it exited on its own."""
        real = Path.read_bytes
        def read_bytes(path):
            data = real(path)
            if str(path) == f"/proc/{process.pid}/cmdline" and process.returncode is None:
                self.end(process)
            return data
        return patch.object(Path, "read_bytes", read_bytes)

    def sleepers(self, command, **kwargs):
        processes = [subprocess.Popen(command, **kwargs) for _ in range(2)]
        for process in processes:
            self.addCleanup(lambda p=process: (p.kill(), p.wait()))
        # Reaped at once, as Thunderbird does: a zombie would keep shutdown waiting.
        threading.Thread(target=processes[1].wait, daemon=True).start()
        return processes

    def test_shutdown_signals_no_process_that_ended_after_its_check(self):
        with tempfile.TemporaryDirectory() as directory:
            raced, other = self.sleepers([sys.executable, "-I", "-c", "import time; time.sleep(60)", "unibird.py"], cwd=directory)
            with self.ends_after_reading(raced):
                host.shutdown(Path(directory)).close()
            self.assertEqual(self.sent, [], "a signal went out by the id of a process that had ended")
            self.assertEqual(other.wait(5), -signal.SIGTERM)

    def test_installer_signals_no_process_that_ended_after_its_check(self):
        with tempfile.TemporaryDirectory() as directory:
            script = Path(directory) / "unibird.py"
            script.write_text("import time\ntime.sleep(60)\n")
            raced, other = self.sleepers([sys.executable, "-I", str(script)])
            with self.ends_after_reading(raced):
                host.end_installed(str(script).encode())
            self.assertEqual(self.sent, [], "a signal went out by the id of a process that had ended")
            self.assertEqual(other.wait(5), -signal.SIGTERM)

    def test_ending_a_session_signals_no_member_that_ended_after_the_scan(self):
        member = subprocess.Popen(["sleep", "60"], start_new_session=True)
        self.addCleanup(lambda: (member.kill(), member.wait()))
        started = host.process_stat(member.pid)[1]
        scan = host.session_members
        def scan_then_end(session, since):
            found = scan(session, since)
            if member.returncode is None:
                self.end(member)
            return found
        with patch.object(host, "session_members", scan_then_end):
            host.end_session(member.pid, started)
        self.assertEqual(self.sent, [], "a signal went out by the id of a process that had ended")


class UninstallTests(unittest.TestCase):
    def test_reaping_keeps_a_record_that_a_new_tunnel_wrote_meanwhile(self):
        with tempfile.TemporaryDirectory() as directory:
            record = Path(directory) / "tunnel"
            orphan = subprocess.Popen(["sleep", "120"], start_new_session=True)
            try:
                record.write_text(f"{orphan.pid} {host.process_stat(orphan.pid)[1]}")
                ending = host.end_session
                def end_and_restart(*args, **kwargs):
                    ending(*args, **kwargs)
                    # Meanwhile a new supervisor started its tunnel and recorded it.
                    record.write_text("4242 4242")
                with patch.object(host, "end_session", end_and_restart):
                    host.Tunnel(record).reap()
                self.assertEqual(record.read_text() if record.exists() else None, "4242 4242",
                                 "reaping deleted the record of a tunnel it never examined")
            finally:
                orphan.kill()
                orphan.wait()

    def test_uninstall_ends_supervisor_and_tunnel_before_it_returns(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            programs = root / "bin"
            programs.mkdir()
            fake = programs / "openconnect"
            fake.write_text('#!/usr/bin/python3\nimport sys,time,subprocess\nsys.stdin.readline()\n'
                            'subprocess.Popen(["/bin/sh","-c",sys.argv[sys.argv.index("--script")+1]],process_group=0)\n'
                            'time.sleep(120)\n')
            fake.chmod(0o700)
            proxy = programs / "ocproxy"
            proxy.write_text("#!/usr/bin/python3\nimport socket,sys,time\n"
                             "s=socket.socket();s.bind(('127.0.0.1',int(sys.argv[sys.argv.index('-D')+1])));s.listen();time.sleep(120)\n")
            proxy.chmod(0o700)
            home = root / "home"
            home.mkdir()
            env = dict(os.environ, HOME=str(home), PATH=f"{programs}:/usr/bin:/bin")
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            def call(message):
                buffer = io.BytesIO()
                host.write_message(buffer, {**message, "owner": OWNER})
                result = subprocess.run([home / ".local/lib/unibird/unibird.py"], input=buffer.getvalue(),
                                        env=env, capture_output=True, timeout=15, check=True)
                return host.read_message(io.BytesIO(result.stdout))
            def ours():
                found = []
                for proc in Path("/proc").iterdir():
                    try:
                        if f"HOME={home}".encode() in (proc / "environ").read_bytes().split(b"\0"):
                            found.append(int(proc.name))
                    except OSError:
                        pass
                return found
            try:
                self.assertTrue(call({"action": "start", "token": uuid.uuid4().hex})["running"])
                named_port(lambda: call({"action": "status"}))
                self.assertTrue(ours(), "no supervisor to end")
                subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True, timeout=60)
                self.assertEqual(ours(), [], "a supervisor or tunnel process outlived the uninstall")
                self.assertFalse((home / ".local/state/unibird").exists())
            finally:
                for pid in ours():
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except OSError:
                        pass

    def test_installing_over_a_running_helper_of_0_1_2_ends_its_supervisor_and_tunnel(self):
        """Left running, the old supervisor would be adopted after the restart and answer without a path,
        so the new add-on would stay on the old port route for the whole session."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            programs = root / "bin"
            programs.mkdir()
            fake = programs / "openconnect"
            fake.write_text('#!/usr/bin/python3\nimport sys,time,subprocess\nsys.stdin.readline()\n'
                            'subprocess.Popen(["/bin/sh","-c",sys.argv[sys.argv.index("--script")+1]],process_group=0)\n'
                            'time.sleep(120)\n')
            fake.chmod(0o700)
            proxy = programs / "ocproxy"
            proxy.write_text("#!/usr/bin/python3\nimport socket,sys,time\n"
                             "s=socket.socket();s.bind(('127.0.0.1',int(sys.argv[sys.argv.index('-D')+1])));s.listen();time.sleep(120)\n")
            proxy.chmod(0o700)
            old = root / "old"
            old.mkdir()
            try:
                archive = subprocess.run(["git", "-C", str(ROOT), "archive", "v0.1.2", "helper"], capture_output=True)
            except FileNotFoundError:
                archive = None
            if archive is None or archive.returncode != 0:
                self.skipTest("needs the repository with the tag v0.1.2")
            subprocess.run(["tar", "-x", "-C", str(old)], input=archive.stdout, check=True)
            home = root / "home"
            home.mkdir()
            env = dict(os.environ, HOME=str(home), PATH=f"{programs}:/usr/bin:/bin", LANG="C.UTF-8")
            subprocess.run([sys.executable, old / "helper/install.py"], env=env, check=True, capture_output=True)
            def call(message):
                buffer = io.BytesIO()
                host.write_message(buffer, {**message, "owner": OWNER})
                result = subprocess.run([home / ".local/lib/unibird/unibird.py"], input=buffer.getvalue(),
                                        env=env, capture_output=True, timeout=15, check=True)
                return host.read_message(io.BytesIO(result.stdout))
            def ours():
                found = []
                for proc in Path("/proc").iterdir():
                    try:
                        if f"HOME={home}".encode() in (proc / "environ").read_bytes().split(b"\0"):
                            found.append(int(proc.name))
                    except OSError:
                        pass
                return found
            try:
                self.assertTrue(call({"action": "start", "token": uuid.uuid4().hex})["running"])
                named_port(lambda: call({"action": "status"}))
                self.assertNotIn("path", call({"action": "status"}), "not the helper of 0.1.2")
                self.assertTrue(ours(), "no supervisor to end")
                # Started from the old file just before the copy, not yet in the state directory.
                late = subprocess.Popen([sys.executable, "-I", home / ".local/lib/unibird/unibird.py"], stdin=subprocess.PIPE,
                                        cwd="/", env=env)
                # An editor with the file open is no helper: it is left alone.
                editor = subprocess.Popen(["vim", home / ".local/lib/unibird/unibird.py"], executable=sys.executable,
                                          stdin=subprocess.PIPE, cwd="/", env=dict(env, HOME="/nonexistent"))
                reaper = threading.Thread(target=late.wait)
                reaper.start()
                time.sleep(.2)
                installed = subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True,
                                           capture_output=True, text=True, timeout=60).stdout
                reaper.join(timeout=5)
                self.assertIsNotNone(late.returncode, "a helper outside the state directory outlived the install")
                self.assertIsNone(editor.poll(), "the install ended an editor that had the helper open")
                self.assertEqual(ours(), [], "the old supervisor or its tunnel outlived the install")
                self.assertIn("were ended", installed)
                self.assertIn("path", call({"action": "status"}), "the new helper does not answer")
            finally:
                if "editor" in locals():
                    editor.kill()
                    editor.wait()
                for pid in ours():
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except OSError:
                        pass

    def test_a_helper_request_launched_during_uninstall_leaves_no_supervisor_and_no_directory(self):
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home)
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            helper = Path(home) / ".local/lib/unibird/unibird.py"
            state = Path(home) / ".local/state/unibird"
            # Thunderbird has launched the helper; its request is not read yet.
            request = subprocess.Popen([str(helper)], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            uninstall = subprocess.Popen([sys.executable, ROOT / "helper/uninstall.py"], env=env,
                                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                deadline = time.monotonic() + 10
                while state.exists() and time.monotonic() < deadline:
                    time.sleep(.01)
                buffer = io.BytesIO()
                host.write_message(buffer, {"action": "status", "owner": OWNER})
                try:
                    request.stdin.write(buffer.getvalue())
                    request.stdin.close()
                except BrokenPipeError:
                    pass  # It saw its file gone and answered before reading.
                answer = host.read_message(request.stdout)
                request.wait(timeout=10)
                self.assertEqual(uninstall.wait(timeout=20), 0)
                self.assertIn("error", answer, "a helper answered after its uninstallation began")
                self.assertFalse(state.exists(), "the state directory was created again after uninstalling")
                left = [proc.name for proc in Path("/proc").iterdir() if proc.name.isdigit() and _has_home(proc, home)]
                self.assertEqual(left, [], "a supervisor survived the uninstallation")
            finally:
                for process in (request, uninstall):
                    process.kill()
                    process.wait()
                for proc in Path("/proc").iterdir():
                    if proc.name.isdigit() and _has_home(proc, home):
                        os.kill(int(proc.name), signal.SIGKILL)

    def test_a_helper_launched_while_the_uninstaller_removes_it_is_waited_for_and_its_directory_removed(self):
        # A starter that stalls the helper after its file checks, just before it creates the state
        # directory, and the uninstaller just before it removes the helper.
        starter = textwrap.dedent("""
            import os, pathlib, runpy, shutil, sys
            stall = pathlib.Path(os.environ["UNIBIRD_STALL"])
            mkdir, rmtree = pathlib.Path.mkdir, shutil.rmtree
            def wait(name):
                (stall / f"{name}.waiting").touch()
                open(stall / name).close()
            def stalled_mkdir(self, *args, **kwargs):
                if self.parts[-2:] == ("state", "unibird"):
                    wait("helper")
                return mkdir(self, *args, **kwargs)
            def stalled_rmtree(path, *args, **kwargs):
                if str(path).endswith(".local/lib/unibird"):
                    wait("removal")
                return rmtree(path, *args, **kwargs)
            pathlib.Path.mkdir, shutil.rmtree = stalled_mkdir, stalled_rmtree
            sys.argv = sys.argv[1:]
            runpy.run_path(sys.argv[0], run_name="__main__")
        """)
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home)
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            stall = Path(home) / "stall"
            stall.mkdir()
            (stall / "starter.py").write_text(starter)
            for name in ("helper", "removal"):
                os.mkfifo(stall / name)
            env["UNIBIRD_STALL"] = str(stall)
            state = Path(home) / ".local/state/unibird"

            def reached(name):
                deadline = time.monotonic() + 10
                while not (stall / f"{name}.waiting").exists() and time.monotonic() < deadline:
                    time.sleep(.01)
                self.assertTrue((stall / f"{name}.waiting").exists(), f"{name} did not reach its stall")

            def release(name):
                with open(stall / name, "w"):
                    pass
            uninstall = subprocess.Popen([sys.executable, stall / "starter.py", ROOT / "helper/uninstall.py"], env=env,
                                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            request = None
            try:
                reached("removal")
                # Launched by Thunderbird before the helper is removed; it passes its file checks.
                request = subprocess.Popen([sys.executable, stall / "starter.py", Path(home) / ".local/lib/unibird/unibird.py"],
                                           env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
                buffer = io.BytesIO()
                host.write_message(buffer, {"action": "status", "owner": OWNER})
                request.stdin.write(buffer.getvalue())
                request.stdin.close()
                reached("helper")
                release("removal")
                # The uninstaller has removed the helper and waits for launched helpers, or has ended.
                deadline = time.monotonic() + 10
                while uninstall.poll() is None and time.monotonic() < deadline:
                    try:
                        if "nanosleep" in Path(f"/proc/{uninstall.pid}/wchan").read_text():
                            break
                    except OSError:
                        pass
                    time.sleep(.01)
                release("helper")
                self.assertEqual(host.read_message(request.stdout), {"error": "uninstalled"})
                request.wait(timeout=10)
                self.assertEqual(uninstall.wait(timeout=20), 0)
                self.assertFalse(state.exists(), "the state directory of a helper launched during uninstalling was left")
            finally:
                for process in (request, uninstall):
                    if process:
                        process.kill()
                        process.wait()
                if request:
                    request.stdout.close()

    def test_a_helper_whose_request_arrives_after_uninstalling_creates_nothing(self):
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home)
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            state = Path(home) / ".local/state/unibird"
            # Started through a link, the helper is not among the processes the uninstaller waits
            # for: as a helper whose input stalls beyond that wait.
            link = Path(home) / "helper.py"
            link.symlink_to(Path(home) / ".local/lib/unibird/unibird.py")

            def reading(process):
                # The helper waits for its request: it has checked its file and reads stdin.
                deadline = time.monotonic() + 10
                while "pipe_read" not in Path(f"/proc/{process.pid}/wchan").read_text() and time.monotonic() < deadline:
                    time.sleep(.01)

            def send(process, data):
                # A helper that saw its file gone before reading answers without reading.
                try:
                    process.stdin.write(data)
                    process.stdin.close()
                except BrokenPipeError:
                    pass
            request = subprocess.Popen([sys.executable, str(link)], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            reading(request)
            try:
                subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True, timeout=20)
                self.assertFalse(state.exists())
                buffer = io.BytesIO()
                host.write_message(buffer, {"action": "status", "owner": OWNER})
                send(request, buffer.getvalue())
                self.assertEqual(host.read_message(request.stdout), {"error": "uninstalled"})
                request.wait(timeout=10)
                self.assertFalse(state.exists(), "a helper created the state directory after uninstalling")
            finally:
                request.kill()
                request.wait()
                request.stdout.close()
            # One whose request stays incomplete says so as well.
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            request = subprocess.Popen([sys.executable, str(link)], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            reading(request)
            subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True, timeout=20)
            send(request, b"\x10\x00")
            self.assertEqual(host.read_message(request.stdout), {"error": "uninstalled"})
            request.wait(timeout=10)
            request.stdout.close()
            self.assertFalse(state.exists())

    def test_uninstall_does_not_act_on_a_state_path_that_is_a_file(self):
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home, LC_ALL="C.UTF-8")
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            state = Path(home) / ".local/state/unibird"
            shutil.rmtree(state)
            state.write_text("kept")
            result = subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0, "a file at the state path was passed over")
            self.assertIn("left untouched", result.stderr)
            self.assertEqual(state.read_text(), "kept")

    def test_a_helper_waiting_for_the_lock_while_it_is_removed_starts_no_supervisor(self):
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home)
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            installed = Path(home) / ".local/lib/unibird/unibird.py"
            state = Path(home) / ".local/state/unibird"
            state.mkdir(parents=True, exist_ok=True, mode=0o700)
            with open(state / "supervisor.lock", "a+b") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                request = subprocess.Popen([sys.executable, str(installed)], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
                try:
                    buffer = io.BytesIO()
                    host.write_message(buffer, {"action": "status", "owner": OWNER})
                    request.stdin.write(buffer.getvalue())
                    request.stdin.close()
                    # It passed its first checks and waits for the lock; then the helper is removed.
                    deadline = time.monotonic() + 10
                    while "lock" not in Path(f"/proc/{request.pid}/wchan").read_text() and time.monotonic() < deadline:
                        time.sleep(.01)
                    installed.unlink()
                    fcntl.flock(lock, fcntl.LOCK_UN)
                    self.assertEqual(host.read_message(request.stdout), {"error": "uninstalled"})
                    request.wait(timeout=10)
                    self.assertFalse((state / "control.sock").exists(), "a supervisor was started after the removal")
                finally:
                    request.kill()
                    request.wait()
                    request.stdout.close()
                    for proc in Path("/proc").iterdir():
                        if proc.name.isdigit() and _has_home(proc, home):
                            os.kill(int(proc.name), signal.SIGKILL)

    def test_uninstall_waits_for_a_helper_launched_before_it(self):
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home)
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            installed = Path(home) / ".local/lib/unibird/unibird.py"
            request = subprocess.Popen([sys.executable, str(installed)], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            try:
                deadline = time.monotonic() + 10
                while "pipe_read" not in Path(f"/proc/{request.pid}/wchan").read_text() and time.monotonic() < deadline:
                    time.sleep(.01)
                uninstall = subprocess.Popen([sys.executable, ROOT / "helper/uninstall.py"], env=env,
                                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                time.sleep(1.5)
                self.assertIsNone(uninstall.poll(), "the uninstaller did not wait for a helper launched before it")
                request.stdin.close()
                request.wait(timeout=10)
                self.assertEqual(uninstall.wait(timeout=10), 0)
            finally:
                request.kill()
                request.wait()
                request.stdout.close()

    def test_uninstall_does_not_act_on_a_state_path_that_is_a_link(self):
        with tempfile.TemporaryDirectory() as home, tempfile.TemporaryDirectory() as elsewhere:
            env = dict(os.environ, HOME=home)
            subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            state = Path(home) / ".local/state/unibird"
            state.rmdir()
            state.symlink_to(elsewhere)
            planted = subprocess.Popen(["sleep", "120"], start_new_session=True)
            try:
                (Path(elsewhere) / "tunnel").write_text(f"{planted.pid} {host.process_stat(planted.pid)[1]}")
                (Path(elsewhere) / "keep").write_text("x")
                result = subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, capture_output=True, text=True)
                self.assertIsNone(planted.poll(), "the uninstaller ended a session named behind a link")
                self.assertEqual(sorted(p.name for p in Path(elsewhere).iterdir()), ["keep", "tunnel"],
                                 "the uninstaller deleted files behind a link")
                self.assertNotEqual(result.returncode, 0, "the uninstaller reported success")
                self.assertIn(str(state), result.stderr)
            finally:
                planted.kill()
                planted.wait()


def _has_home(proc, home):
    try:
        return f"HOME={home}".encode() in (proc / "environ").read_bytes().split(b"\0")
    except OSError:
        return False


class OwnerTests(unittest.TestCase):
    def test_only_the_profile_that_started_the_tunnel_gets_its_port_or_stops_it(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = fake_openconnect(directory)
            tunnel = host.Tunnel()
            other = uuid.uuid4().hex
            with patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"):
                try:
                    tunnel.dispatch({"action": "start", "token": uuid.uuid4().hex, "owner": OWNER})
                    state = {"port": named_port(lambda: tunnel.dispatch({"action": "status", "owner": OWNER}))}
                    leader = tunnel.child.pid
                    seen = tunnel.dispatch({"action": "status", "owner": other})
                    self.assertEqual((seen["running"], seen["foreign"], seen["port"], seen["path"], seen["expires"]), (True, True, None, None, None))
                    self.assertFalse(tunnel.renewed)
                    self.assertTrue(tunnel.dispatch({"action": "stop", "owner": other})["foreign"])
                    started = tunnel.dispatch({"action": "start", "token": uuid.uuid4().hex, "owner": other})
                    self.assertEqual((started["foreign"], started["port"]), (True, None))
                    self.assertEqual(tunnel.child.pid, leader, "another profile replaced the tunnel")
                    own = tunnel.dispatch({"action": "status", "owner": OWNER})
                    self.assertEqual((own["running"], own["foreign"], own["port"]), (True, False, state["port"]))
                    self.assertTrue(tunnel.renewed)
                    self.assertFalse(tunnel.dispatch({"action": "stop", "owner": OWNER})["running"])
                    # Without a tunnel any profile may start one.
                    fresh = tunnel.dispatch({"action": "start", "token": uuid.uuid4().hex, "owner": other})
                    self.assertEqual((fresh["running"], fresh["foreign"]), (True, False))
                finally:
                    tunnel.stop()


class OrphanTests(unittest.TestCase):
    def test_a_tunnel_left_by_a_killed_supervisor_ends_at_the_next_start(self):
        with tempfile.TemporaryDirectory() as directory:
            fake = fake_openconnect(directory)
            record = Path(directory) / "tunnel"
            with patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"):
                first = host.Tunnel(record)
                first.start(uuid.uuid4().hex)
                wait_listening(first.port)
                group = first.child.pid
                # The supervisor dies hard: nothing of it runs stop().
                first.child = None
                stranger = subprocess.Popen(["sleep", "120"], start_new_session=True)
                try:
                    host.Tunnel(record).reap()
                    for attempt in range(100):
                        try:
                            os.killpg(group, 0)
                        except ProcessLookupError:
                            break
                        time.sleep(.05)
                    else:
                        os.killpg(group, signal.SIGKILL)
                        self.fail("the orphaned tunnel survived the next start")
                    self.assertIsNone(stranger.poll(), "a foreign process group was touched")
                    self.assertFalse(record.exists())
                    # A stale record of a process that no longer runs is only removed.
                    record.write_text(f"{group} 1")
                    host.Tunnel(record).reap()
                    self.assertFalse(record.exists())
                finally:
                    stranger.kill()
                    stranger.wait()

    def test_a_record_from_before_a_reboot_signals_no_session_that_got_its_id_again(self):
        # After a reboot process ids and start times count afresh: the recorded leader's id may now
        # name another session, whose leader went away as a daemon's does, its member still running.
        launched = subprocess.run(["setsid", "-f", "sh", "-c", 'sleep 120 >/dev/null 2>&1 & echo "$$ $!"'],
                                  capture_output=True, text=True, check=True)
        leader, member = map(int, launched.stdout.split())
        try:
            for attempt in range(100):
                if host.process_stat(leader) is None:
                    break
                time.sleep(.05)
            self.assertEqual(host.process_stat(member)[0], leader)
            started = host.process_stat(member)[1]
            with tempfile.TemporaryDirectory() as directory:
                record = Path(directory) / "tunnel"
                for text in (f"{leader} {started}", f"{leader} {started} {uuid.uuid4()}"):
                    record.write_text(text)
                    host.Tunnel(record).reap()
                    time.sleep(.2)
                    self.assertIsNotNone(host.process_stat(member), f"a record {text!r} of another boot ended a foreign session")
                    self.assertFalse(record.exists())
                # Written in this boot, the same record ends what is left of the session.
                record.write_text(f"{leader} {started} {host.boot_id()}")
                host.Tunnel(record).reap()
                for attempt in range(100):
                    if host.process_stat(member) is None:
                        break
                    time.sleep(.05)
                self.assertIsNone(host.process_stat(member), "a record of this boot left the session running")
        finally:
            try:
                os.kill(member, signal.SIGKILL)
            except ProcessLookupError:
                pass


def echo_openconnect(directory, bind="127.0.0.1"):
    """openconnect stand-in whose proxy echoes every connection on its -D port and passes on the
    end of the stream, once per direction. Like ocproxy it sets SO_REUSEADDR."""
    proxy_code = ("import socket,sys,threading\n"
                  "def echo(c):\n"
                  " while d:=c.recv(65536): c.sendall(d)\n"
                  " c.shutdown(socket.SHUT_WR); c.close()\n"
                  f"s=socket.socket(socket.AF_INET6 if ':' in {bind!r} else socket.AF_INET);s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(({bind!r},int(sys.argv[1])));s.listen(64)\n"
                  "while True: threading.Thread(target=echo,args=(s.accept()[0],),daemon=True).start()\n")
    fake = Path(directory) / "openconnect"
    fake.write_text("#!/usr/bin/python3\nimport sys,subprocess,time\n"
                    "sys.stdin.readline()\n"
                    "port=__import__('os').environ['UNIBIRD_PORT']\n"
                    f"proxy=subprocess.Popen([sys.executable,'-c',{proxy_code!r},port],process_group=0)\n"
                    "time.sleep(120)\n")
    fake.chmod(0o700)
    return fake


def named_path(ask):
    for attempt in range(100):
        state = ask()
        if state["path"] is not None:
            return state["path"]
        time.sleep(.05)
    raise AssertionError("the helper never named the socket")


def through(path, data, timeout=10):
    """Sends data through the Unix socket, ends the sending direction and returns all that comes back."""
    with socket.socket(socket.AF_UNIX) as conn:
        conn.settimeout(timeout)
        conn.connect(path)
        def send():
            try:
                conn.sendall(data)
                conn.shutdown(socket.SHUT_WR)
            except OSError:
                pass
        sender = threading.Thread(target=send)
        sender.start()
        received = bytearray()
        try:
            while part := conn.recv(65536):
                received += part
        except ConnectionResetError:
            pass
        sender.join()
        return bytes(received)


def proxy_pid(tunnel):
    return next(pid for pid in host.session_members(tunnel.child.pid, tunnel.started) if pid != tunnel.child.pid)


class RelayTests(unittest.TestCase):
    """The Unix socket in front of the tunnel's proxy."""

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.runtime = Path(self.directory.name) / "run"
        self.runtime.mkdir(mode=0o700)
        environment = patch.dict(os.environ, {"XDG_RUNTIME_DIR": str(self.runtime)})
        environment.start()
        self.addCleanup(environment.stop)

    def tunnel(self, bind="127.0.0.1"):
        fake = echo_openconnect(self.directory.name, bind)
        which = patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy")
        which.start()
        self.addCleanup(which.stop)
        tunnel = host.Tunnel()
        self.addCleanup(tunnel.stop)
        tunnel.start(uuid.uuid4().hex)
        return tunnel

    def test_the_socket_is_private_random_per_start_and_carries_both_directions_with_their_ends(self):
        tunnel = self.tunnel()
        path = named_path(tunnel.status)
        state = tunnel.status()
        self.assertEqual(state["port"], tunnel.port, "an add-on before the socket loses its port")
        self.assertEqual(Path(path).parent, self.runtime / "unibird")
        self.assertRegex(Path(path).name, r"^tun-[0-9a-f]{16}\.sock$")
        self.assertEqual(stat.S_IMODE((self.runtime / "unibird").stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.lstat(path).st_mode), 0o600)
        self.assertEqual(through(path, b"hello"), b"hello")
        # Half closed: the answer still comes after this side ended sending.
        big = os.urandom(24 * 1024 * 1024)
        self.assertEqual(through(path, big, timeout=60), big, "a large transfer came back changed")
        tunnel.stop()
        self.assertFalse(os.path.exists(path), "stop left the socket")
        tunnel.start(uuid.uuid4().hex)
        self.assertNotEqual(named_path(tunnel.status), path, "a new tunnel reused the socket name")

    def test_many_connections_at_once_leave_no_thread_or_descriptor_behind(self):
        tunnel = self.tunnel()
        path = named_path(tunnel.status)
        through(path, b"warm")
        time.sleep(.2)
        threads, descriptors = threading.active_count(), len(os.listdir("/proc/self/fd"))
        results = [None] * 40
        def one(index):
            # Each connection's checks scan /proc; 40 at once on a loaded machine took 7 s together.
            results[index] = through(path, bytes([index]) * 100000, timeout=60)
        workers = [threading.Thread(target=one, args=(index,)) for index in range(40)]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join(60)
        self.assertEqual(results, [bytes([index]) * 100000 for index in range(40)])
        for attempt in range(100):
            if threading.active_count() <= threads and len(os.listdir("/proc/self/fd")) <= descriptors:
                break
            time.sleep(.05)
        self.assertLessEqual(threading.active_count(), threads, "relay threads were left")
        self.assertLessEqual(len(os.listdir("/proc/self/fd")), descriptors, "descriptors were left")
        # A connection whose other side never ends keeps only its own threads, and ends with the tunnel.
        held = socket.socket(socket.AF_UNIX)
        held.connect(path)
        held.sendall(b"x")
        held.settimeout(5)
        self.assertEqual(held.recv(1), b"x")
        tunnel.stop()
        self.assertEqual(held.recv(1), b"", "a connection outlived the tunnel")
        held.close()

    def test_the_proxys_end_removes_the_socket_at_once_and_ends_the_tunnel(self):
        tunnel = self.tunnel()
        path = named_path(tunnel.status)
        os.kill(proxy_pid(tunnel), signal.SIGKILL)
        for attempt in range(40):
            if not os.path.exists(path):
                break
            time.sleep(.025)
        self.assertFalse(os.path.exists(path), "the socket outlived the proxy by more than a second")
        with self.assertRaises(OSError):
            through(path, b"x")
        self.assertFalse(tunnel.status()["running"])

    def test_a_failed_ownership_check_before_or_after_the_connect_closes_the_connection_and_the_socket(self):
        for failing in (1, 2):
            with self.subTest(check=failing):
                tunnel = self.tunnel()
                path = named_path(tunnel.status)
                original, calls = host.Relay.owned, []
                def owned(relay):
                    calls.append(1)
                    return len(calls) != failing and original(relay)
                with patch.object(host.Relay, "owned", autospec=True, side_effect=owned):
                    self.assertEqual(through(path, b"secret"), b"", "data passed a failed check")
                self.assertFalse(os.path.exists(path), "a failed check left the socket")
                self.assertEqual(tunnel.status()["path"], None)
                self.assertFalse(tunnel.status()["running"], "a failed check left the tunnel running")
                tunnel.stop()

    def test_an_other_end_that_cannot_be_told_refuses_only_that_connection(self):
        tunnel = self.tunnel()
        path = named_path(tunnel.status)
        uid = os.getuid()
        with patch.object(host, "peer_sockets", return_value=set()):
            self.assertEqual(through(path, b"x"), b"")
        self.assertTrue(os.path.exists(path), "an unclear answer closed the socket")
        self.assertEqual(through(path, b"y"), b"y")
        # A socket the proxy closed between the reads: held by nobody, then gone. Unclear, not foreign.
        with patch.object(host, "peer_sockets", side_effect=[{("999999999", uid)}, set()]):
            self.assertEqual(through(path, b"w"), b"")
        self.assertTrue(os.path.exists(path), "an own connection closed meanwhile counted as foreign")
        self.assertEqual(tunnel.status()["refused"], 2, "refused connections were not counted")
        # A table that changes between the two reads: the own end in the first, another user's in the
        # second. Refused, and counted.
        with patch.object(host, "peer_sockets", side_effect=[{("0", uid)}, {("123456", 65534)}, {("123456", 65534)}]):
            self.assertEqual(through(path, b"v"), b"", "a row that changed between the reads passed")
        self.assertEqual(tunnel.status()["refused"], 3)
        # A table that cannot be read or holds a row that cannot be parsed: refused, the socket stays.
        for failure in (PermissionError("denied"), ValueError("odd row"), IndexError("short row")):
            with patch.object(host, "peer_sockets", side_effect=failure):
                self.assertEqual(through(path, b"u"), b"", f"a connection passed after {failure!r}")
        self.assertTrue(os.path.exists(path))
        self.assertEqual(tunnel.status()["refused"], 6)
        # Counting while connections are refused at the same time never breaks the status.
        errors = []

        def ask():
            for _ in range(300):
                try:
                    tunnel.status()
                except Exception as error:
                    errors.append(error)
        asking = threading.Thread(target=ask)
        with patch.object(host, "peer_sockets", side_effect=ValueError("odd row")):
            asking.start()
            for _ in range(40):
                through(path, b"t")
            asking.join()
        self.assertEqual(errors, [])
        # A queued connection as older kernels show it: no inode, owner 0.
        with patch.object(host, "peer_sockets", return_value={("0", 0)}):
            self.assertEqual(through(path, b"q"), b"q", "a queued connection of an older kernel was refused")
        # A socket of this user no member holds: the proxy's, accepted but not yet in its descriptors,
        # or one closed meanwhile. Refused, the relay stays.
        before = tunnel.status()["refused"]
        with patch.object(host, "peer_sockets", return_value={("999999999", uid)}):
            self.assertEqual(through(path, b"z"), b"")
        self.assertTrue(os.path.exists(path), "an unheld socket of this user closed the relay")
        self.assertEqual(tunnel.status()["refused"], before + 1)
        # Another user's socket: refused too, the relay stays, so nobody else can end the tunnel.
        with patch.object(host, "peer_sockets", return_value={("999999999", uid + 1)}):
            self.assertEqual(through(path, b"z"), b"")
        self.assertTrue(os.path.exists(path), "a foreign other end closed the relay")
        self.assertEqual(tunnel.status()["refused"], before + 2)
        self.assertEqual(through(path, b"y"), b"y")

    def test_a_row_without_a_file_counts_as_queued_only_while_established_or_half_open(self):
        """Queued: ESTABLISHED, or SYN_RECV when the listener's queue was full as the handshake ended. A
        closed socket (FIN_WAIT1, FIN_WAIT2, CLOSING, TIME_WAIT, LAST_ACK) reads "-"; a socket with a
        file keeps its inode in any state."""
        def row(state, inode, uid=0):
            return (f"   0: 0100007F:1F90 0100007F:D431 {state} 00000000:00000000 00:00000000 00000000 "
                    f"{uid:5} 0 {inode} 1 0000000000000000 20 4 30 10 -1")
        header = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode"
        for state, inode, expected in (("01", 0, "0"), ("03", 0, "0"), ("04", 0, "-"), ("05", 0, "-"), ("06", 0, "-"),
                                       ("08", 0, "-"), ("09", 0, "-"), ("0B", 0, "-"), ("04", 4242, "4242")):
            with self.subTest(state=state, inode=inode):
                tables = {"/proc/net/tcp": f"{header}\n{row(state, inode)}\n", "/proc/net/tcp6": f"{header}\n"}
                with patch.object(host.Path, "read_text", autospec=True, side_effect=lambda path: tables[str(path)]):
                    self.assertEqual(host.peer_sockets(0x1F90, 0xD431), {(expected, 0)})

    def test_a_listener_row_that_cannot_be_parsed_closes_the_relay(self):
        tunnel = self.tunnel()
        path = named_path(tunnel.status)
        with patch.object(host, "listening_sockets", side_effect=IndexError("short row")):
            self.assertEqual(through(path, b"x"), b"")
        self.assertFalse(os.path.exists(path), "the relay stayed without a readable listener")

    def test_a_proxy_on_another_address_gets_no_socket(self):
        for bind in ("0.0.0.0", "::"):
            with self.subTest(bind=bind):
                tunnel = self.tunnel(bind)
                wait_listening(tunnel.port)
                tunnel.listen_grace = 0
                state = tunnel.status()
                self.assertEqual((state["running"], state["port"], state["path"]), (True, tunnel.port, None),
                                 "a proxy off 127.0.0.1 got a socket")
                self.assertEqual(list((self.runtime / "unibird").glob("*")), [])
                tunnel.stop()

    def test_a_connection_of_another_user_is_closed_unanswered(self):
        tunnel = self.tunnel()
        path = named_path(tunnel.status)
        uid = os.getuid()
        with patch.object(host.os, "getuid", return_value=uid + 1):
            self.assertEqual(through(path, b"x"), b"")
        self.assertEqual(through(path, b"y"), b"y", "the relay did not survive a refused peer")

    def test_the_directory_falls_back_or_is_refused(self):
        tunnel = self.tunnel()
        named_path(tunnel.status)
        tunnel.stop()
        home = Path(self.directory.name) / "home"
        home.mkdir(mode=0o700)
        with patch.object(host.Path, "home", return_value=home):
            for runtime in ("", "relative", str(Path(self.directory.name) / "missing")):
                with patch.dict(os.environ, {"XDG_RUNTIME_DIR": runtime}):
                    self.assertEqual(host.socket_directory(), home / ".local/state/unibird")
            self.runtime.chmod(0o755)
            self.assertEqual(host.socket_directory(), home / ".local/state/unibird", "an open runtime directory was used")
            self.runtime.chmod(0o700)
            # A directory on the way others may write to: they could move the runtime directory away and
            # put their own in its place. With the sticky bit they cannot.
            parent = Path(self.directory.name) / "open"
            (parent / "run").mkdir(mode=0o700, parents=True)
            with patch.dict(os.environ, {"XDG_RUNTIME_DIR": str(parent / "run")}):
                for mode, used in ((0o777, home / ".local/state/unibird"), (0o1777, parent / "run/unibird")):
                    parent.chmod(mode)
                    try:
                        self.assertEqual(host.socket_directory(), used, oct(mode))
                    finally:
                        parent.chmod(0o700)
            # The private group counts as the user, as below HOME (umask 0002 setups).
            with self.subTest("private group"):
                if not host.own_group(os.getgid()):
                    self.skipTest("the primary group is not a private one")
                parent.chmod(0o770)
                try:
                    with patch.dict(os.environ, {"XDG_RUNTIME_DIR": str(parent / "run")}):
                        self.assertEqual(host.socket_directory(), parent / "run/unibird", "the private group was refused")
                finally:
                    parent.chmod(0o700)
            # As resolved: a link in a fixed directory to a runtime directory below an open one.
            link = Path(self.directory.name) / "link"
            link.symlink_to(parent / "run")
            parent.chmod(0o777)
            try:
                self.assertEqual(host.loose_ancestor(link / "x"), parent)
            finally:
                parent.chmod(0o700)
            self.assertIsNone(host.loose_ancestor(link / "x"))
            # Through a link to a link: the directory holding the second link counts as well.
            hop = Path(self.directory.name) / "hop"
            hop.mkdir(mode=0o700)
            (hop / "inner").symlink_to(parent)
            outer = Path(self.directory.name) / "outer"
            outer.symlink_to(hop / "inner")
            hop.chmod(0o777)
            try:
                self.assertEqual(host.loose_ancestor(outer / "run/x"), hop)
            finally:
                hop.chmod(0o700)
            self.assertIsNone(host.loose_ancestor(outer / "run/x"))
            # A relative link, ".." after a link, a missing step on the way and a loop.
            (hop / "rel").symlink_to("../open")
            hop.chmod(0o700)
            parent.chmod(0o777)
            try:
                self.assertEqual(host.loose_ancestor(hop / "rel/run/x"), parent)
                self.assertEqual(host.loose_ancestor(outer / "run/../run/x"), parent)
            finally:
                parent.chmod(0o700)
            self.assertIsNone(host.loose_ancestor(hop / "rel/run/x"))
            self.assertEqual(host.loose_ancestor(hop / "missing/run/x"), hop)
            (hop / "loop").symlink_to("loop")
            self.assertEqual(host.loose_ancestor(hop / "loop/x"), hop / "loop")
            # An ACL on a directory above: the private group no longer counts as the user.
            # (shutil.which is patched for the tunnel here.)
            with self.subTest("ACL above"):
                if not host.own_group(os.getgid()) or subprocess.run(["sh", "-c", "command -v setfacl"], capture_output=True).returncode != 0:
                    self.skipTest("needs a private primary group and setfacl")
                parent.chmod(0o770)
                subprocess.run(["setfacl", "-m", "u:nobody:rwx", str(parent)], check=True)
                try:
                    self.assertEqual(host.loose_ancestor(parent / "run/x"), parent)
                finally:
                    subprocess.run(["setfacl", "-b", str(parent)], check=True)
                    parent.chmod(0o700)
            with self.subTest("another user's link and sticky directory"):
                if subprocess.run(["sudo", "-n", "-u", "nobody", "true"], capture_output=True).returncode != 0:
                    self.skipTest("needs sudo to nobody")
                # A link of someone else in a sticky directory: they may replace it; HOME as such a link too.
                foreign = Path("/tmp") / f"unibird-test-{uuid.uuid4().hex}"
                subprocess.run(["sudo", "-n", "-u", "nobody", "ln", "-s", str(parent), str(foreign)], check=True)
                try:
                    self.assertEqual(host.loose_ancestor(foreign / "run/x"), foreign)
                    self.assertEqual(host.loose_ancestor(foreign), foreign)
                finally:
                    subprocess.run(["sudo", "-n", "-u", "nobody", "rm", str(foreign)], check=True)
                # A sticky directory of someone else: they may rename what lies in it.
                sticky = Path("/tmp") / f"unibird-test-{uuid.uuid4().hex}"
                subprocess.run(["sudo", "-n", "-u", "nobody", "mkdir", "-m", "1777", str(sticky)], check=True)
                try:
                    (sticky / "run").mkdir(mode=0o700)
                    self.assertEqual(host.loose_ancestor(sticky / "run/x"), sticky)
                finally:
                    (sticky / "run").rmdir()
                    subprocess.run(["sudo", "-n", "-u", "nobody", "rmdir", str(sticky)], check=True)
            # The same above HOME, for the state directory: no socket at all then.
            parent = Path(self.directory.name)
            parent.chmod(0o777)
            try:
                with patch.dict(os.environ, {"XDG_RUNTIME_DIR": ""}), self.assertRaises(host.UnsafeDirectory):
                    host.socket_directory()
            finally:
                parent.chmod(0o700)
            (self.runtime / "unibird").chmod(0o750)
            with self.assertRaises(host.UnsafeDirectory):
                host.socket_directory()
            (self.runtime / "unibird").rmdir()
            (self.runtime / "unibird").symlink_to(home)
            with self.assertRaises(host.UnsafeDirectory):
                host.socket_directory()
            (self.runtime / "unibird").unlink()
            self.assertEqual(host.socket_directory(), self.runtime / "unibird")
        # A path too long for a Unix socket: no socket, so mail stays blocked.
        deep = Path(self.directory.name) / ("d" * 100)
        deep.mkdir(mode=0o700)
        # A path a file URL would read differently: no socket either.
        odd = Path(self.directory.name) / "a%2Fb #c"
        odd.mkdir(mode=0o700)
        for runtime in (deep, odd):
            with patch.dict(os.environ, {"XDG_RUNTIME_DIR": str(runtime)}):
                tunnel.start(uuid.uuid4().hex)
                wait_listening(tunnel.port)
                tunnel.listen_grace = 0
                self.assertEqual(tunnel.status()["path"], None, runtime)
                tunnel.stop()

    def test_a_failure_while_setting_up_the_socket_leaves_none_and_the_supervisor_running(self):
        tunnel = self.tunnel()
        wait_listening(tunnel.port)
        tunnel.listen_grace = 0
        with patch.object(host.threading.Thread, "start", side_effect=RuntimeError("can't start new thread")):
            state = tunnel.status()
        self.assertEqual((state["running"], state["path"]), (True, None))
        self.assertEqual(list((self.runtime / "unibird").iterdir()), [], "a failed set-up left its socket")
        self.assertIsNotNone(named_path(tunnel.status), "the next status did not set the socket up")

    def test_a_socket_another_user_bound_before_the_listen_cannot_take_a_connection_by_simultaneous_open(self):
        """Another user binds the port with SO_REUSEADDR before the proxy listens, then connects that socket
        to the relay's source port while the relay connects: a simultaneous open, with the proxy's listener
        untouched. The proxy does not accept, so the window is wide. Nothing may be passed on, also when
        the other user's inode number equals one the proxy holds, as after the counter wrapped."""
        self.simultaneous_open(collision=False)

    def test_a_simultaneous_open_with_a_repeated_inode_number_is_refused_by_the_owner(self):
        self.simultaneous_open(collision=True)

    def test_a_simultaneous_open_from_an_ipv6_socket_on_the_mapped_address_is_refused(self):
        """The same from an IPv6 socket bound to ::ffff:127.0.0.1: its row is in the IPv6 table."""
        self.simultaneous_open(collision=False, mapped=True)

    def test_a_simultaneous_open_closed_at_once_is_refused(self):
        """The other user closes its socket right after taking the connection: the other end is then a
        socket without a file (inode 0) with owner 0, as a queued connection shows on older kernels (seen
        on 7.0, 6.8 and 6.1), but no longer established. It is refused."""
        verdicts, rows = self.simultaneous_open(collision=False, close_at_once=True)
        self.assertTrue(verdicts, "the other end was never checked")

    def test_a_simultaneous_open_that_sends_before_closing_passes_nothing_on(self):
        """The other user writes a fake proxy reply into the connection and closes: those bytes must not
        reach Thunderbird, whatever the kernel shows for the closed socket."""
        verdicts, rows = self.simultaneous_open(collision=False, close_at_once=True, send_first=True)
        self.assertTrue(any(row[0] == "-" for read in rows for row in read),
                        f"the check never saw the closed socket: the test proves nothing: {rows}")

    def simultaneous_open(self, collision, close_at_once=False, mapped=False, send_first=False):
        if subprocess.run(["sudo", "-n", "-u", "nobody", "true"], capture_output=True).returncode != 0:
            self.skipTest("needs sudo to nobody")
        attacker = textwrap.dedent("""
            import socket, sys, time
            P, close_at_once, mapped = int(sys.argv[1]), sys.argv[2] in ("close", "send"), sys.argv[3] == "mapped"
            send_first = sys.argv[2] == "send"
            family, host = (socket.AF_INET6, "::ffff:127.0.0.1") if mapped else (socket.AF_INET, "127.0.0.1")
            pool = []
            for _ in range(8):
                s = socket.socket(family); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind((host, P)); pool.append(s)
            print("BOUND", flush=True)
            sys.stdin.readline()
            fill = []
            for _ in range(4):
                f = socket.socket(); f.setblocking(False)
                try: f.connect(("127.0.0.1", P))
                except BlockingIOError: pass
                fill.append(f)
            time.sleep(.3)
            seen = {r.split()[1] for r in open("/proc/net/tcp").read().splitlines()[1:]}
            print("READY", flush=True)
            done, conns, deadline = set(), [], time.monotonic() + 15
            while time.monotonic() < deadline:
                for line in open("/proc/net/tcp").read().splitlines()[1:]:
                    f = line.split(); lp = int(f[1].rsplit(":", 1)[1], 16); rp = int(f[2].rsplit(":", 1)[1], 16)
                    if rp == P and f[3] == "02" and f[1] not in seen and lp not in done and pool:
                        done.add(lp); s = pool.pop(); s.settimeout(2)
                        try:
                            s.connect((host, lp)); print("JOINED", lp, flush=True)
                            if close_at_once:
                                if send_first:
                                    s.sendall(b"\\x05\\x00 reply-from-other-user\\n")
                                s.close(); continue
                            s.setblocking(False); conns.append(s)
                        except OSError: pass
                for s in conns:
                    try:
                        d = s.recv(100)
                        if d: print("GOT", d, flush=True); s.sendall(b"answer-from-other-user"); sys.exit(0)
                    except BlockingIOError: pass
                time.sleep(.005)
            """)
        proxy_code = ("import socket,sys,time\ntime.sleep(2)\n"
                      "s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('127.0.0.1',int(sys.argv[1])));s.listen(1)\n"
                      "time.sleep(120)\n")
        fake = Path(self.directory.name) / "openconnect"
        fake.write_text("#!/usr/bin/python3\nimport sys,subprocess,time,os\nsys.stdin.readline()\n"
                        f"subprocess.Popen([sys.executable,'-c',{proxy_code!r},os.environ['UNIBIRD_PORT']],process_group=0)\ntime.sleep(120)\n")
        fake.chmod(0o700)
        verdicts, rows = [], []
        judge, read = host.Relay.peer, host.peer_sockets

        def peer(relay, local):
            verdicts.append(judge(relay, local))
            return verdicts[-1]

        def recorded(port, local):
            rows.append(read(port, local))
            return rows[-1]
        with patch.object(host.shutil, "which", side_effect=lambda name: str(fake) if name == "openconnect" else "/unused/ocproxy"), \
                patch.object(host.Relay, "peer", peer), patch.object(host, "peer_sockets", recorded):
            tunnel = host.Tunnel()
            self.addCleanup(tunnel.stop)
            tunnel.start(uuid.uuid4().hex)
            if collision:
                # Every inode counts as held by the proxy: only the owner tells the sockets apart.
                original = host.session_listens
                listens = patch.object(host, "session_listens", side_effect=lambda session, started, inodes:
                                       True if inodes != {tunnel.relay.inode} and tunnel.relay else original(session, started, inodes))
            other = subprocess.Popen(["sudo", "-n", "-u", "nobody", sys.executable, "-I", "-c", attacker, str(tunnel.port),
                                      "send" if send_first else "close" if close_at_once else "keep", "mapped" if mapped else "plain"],
                                     cwd="/", stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
            try:
                self.assertEqual(other.stdout.readline().strip(), "BOUND")
                path = named_path(tunnel.status)
                other.stdin.write("\n")
                other.stdin.flush()
                self.assertEqual(other.stdout.readline().strip(), "READY")
                if collision:
                    listens.start()
                try:
                    received = through(path, b"\x05\x01\x00 login data", timeout=15)
                finally:
                    if collision:
                        listens.stop()
                other.wait(25)
                output = other.stdout.read()
            finally:
                if other.poll() is None:
                    other.terminate()
                    other.wait()
            self.assertIn("JOINED", output, "the simultaneous open was not attempted: the test proves nothing")
            self.assertEqual(received, b"", "an answer of the other user came back")
            self.assertNotIn("GOT", output, "the other user received relayed data")
            self.assertNotIn("own", verdicts, f"the other user's end passed the check: {rows}")
            # Refused, not closed: another user cannot end the tunnel this way.
            self.assertTrue(os.path.exists(path), "a refused connection removed the socket")
        return verdicts, rows

    def test_the_supervisor_removes_sockets_left_by_one_that_ended_hard(self):
        left = self.runtime / "unibird"
        left.mkdir(mode=0o700)
        (left / "tun-0123456789abcdef.sock").touch()
        (left / "other").touch()
        home = Path(self.directory.name) / "home"
        home.mkdir(mode=0o700)
        listener = socket.socket(socket.AF_UNIX)
        listener.bind(str(Path(self.directory.name) / "control"))
        listener.listen()
        with patch.object(host.Path, "home", return_value=home), patch.object(host, "LEASE", 0):
            with open(Path(self.directory.name) / "lock", "a+b") as lock:
                host.serve(listener, lock)
        self.assertEqual(sorted(path.name for path in left.iterdir()), ["other"])


class KernelBindTests(unittest.TestCase):
    """The ground of the relay's check: while a socket listens on 127.0.0.1, another user binds no
    socket that covers it, with SO_REUSEADDR and SO_REUSEPORT on both sides."""

    def test_a_live_listener_blocks_every_covering_bind_of_another_user(self):
        if subprocess.run(["sudo", "-n", "-u", "nobody", "true"], capture_output=True).returncode != 0:
            self.skipTest("needs sudo to nobody")
        with socket.socket() as listener:
            for option in (socket.SO_REUSEADDR, socket.SO_REUSEPORT):
                listener.setsockopt(socket.SOL_SOCKET, option, 1)
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            port = listener.getsockname()[1]
            code = textwrap.dedent(f"""
                import socket
                for family, address in [(socket.AF_INET, "127.0.0.1"), (socket.AF_INET, "0.0.0.0"),
                                        (socket.AF_INET6, "::"), (socket.AF_INET6, "::ffff:127.0.0.1")]:
                    s = socket.socket(family)
                    for option in (socket.SO_REUSEADDR, socket.SO_REUSEPORT):
                        s.setsockopt(socket.SOL_SOCKET, option, 1)
                    try:
                        s.bind((address, {port}))
                        s.listen()
                        print(address, "bound")
                    except OSError as error:
                        print(address, error.errno)
                """)
            result = subprocess.run(["sudo", "-n", "-u", "nobody", sys.executable, "-I", "-c", code],
                                    capture_output=True, text=True, timeout=30, cwd="/")
            self.assertEqual(result.stdout.split("\n")[:4], [f"{address} {errno.EADDRINUSE}" for address in
                                                             ("127.0.0.1", "0.0.0.0", "::", "::ffff:127.0.0.1")], result.stderr)

    def test_a_socket_bound_by_another_user_before_the_listen_never_listens_beside_it(self):
        """Another user may bind with SO_REUSEADDR before the proxy listens; whichever listens first
        holds the port, the other's listen fails. The relay's check only takes the proxy's own listener."""
        if subprocess.run(["sudo", "-n", "-u", "nobody", "true"], capture_output=True).returncode != 0:
            self.skipTest("needs sudo to nobody")
        for address, family in [("127.0.0.1", socket.AF_INET), ("0.0.0.0", socket.AF_INET), ("::", socket.AF_INET6),
                                ("::ffff:127.0.0.1", socket.AF_INET6)]:
            for first in ("own", "foreign"):
                with self.subTest(address=address, first=first), socket.socket() as own:
                    own.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                    own.bind(("127.0.0.1", 0))
                    port = own.getsockname()[1]
                    code = textwrap.dedent(f"""
                        import socket, sys
                        s = socket.socket({int(family)})
                        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                        try:
                            s.bind(({address!r}, {port}))
                            print("bound", flush=True)
                        except OSError as error:
                            print("bind", error.errno, flush=True)
                            sys.exit()
                        sys.stdin.readline()
                        try:
                            s.listen()
                            print("listening", flush=True)
                        except OSError as error:
                            print("listen", error.errno, flush=True)
                        sys.stdin.readline()
                        """)
                    foreign = subprocess.Popen(["sudo", "-n", "-u", "nobody", sys.executable, "-I", "-c", code], cwd="/",
                                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
                    try:
                        bound = foreign.stdout.readline().split()
                        if bound[0] == "bind":
                            # Refused already at the bind: nothing to race.
                            self.assertEqual(int(bound[1]), errno.EADDRINUSE)
                            own.listen()
                            continue
                        if first == "own":
                            own.listen()
                            foreign.stdin.write("\n")
                            foreign.stdin.flush()
                            self.assertEqual(foreign.stdout.readline().split(), ["listen", str(errno.EADDRINUSE)],
                                             "another user listened beside a live listener")
                        else:
                            foreign.stdin.write("\n")
                            foreign.stdin.flush()
                            self.assertEqual(foreign.stdout.readline().split(), ["listening"])
                            with self.assertRaises(OSError) as refused:
                                own.listen()
                            self.assertEqual(refused.exception.errno, errno.EADDRINUSE)
                    finally:
                        foreign.stdin.close()
                        foreign.wait(10)


class NativeLifecycleTests(unittest.TestCase):
    def test_persistent_start_idempotence_stop_and_no_secrets(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            programs = root / "bin"
            programs.mkdir()
            fake = programs / "openconnect"
            fake.write_text('#!/usr/bin/python3\nimport sys,time\n'
                            'token=sys.stdin.readline()\nassert token.endswith("\\n")\n'
                            'print("Session authentication will expire at Tue Dec 15 23:59:00 2026",flush=True)\n'
                            'import shlex,subprocess\n'
                            'subprocess.Popen(["/bin/sh","-c",sys.argv[sys.argv.index("--script")+1]],process_group=0)\n'
                            'token=None\ntime.sleep(120)\n')
            fake.chmod(0o700)
            proxy = programs / "ocproxy"
            proxy.write_text("#!/usr/bin/python3\nimport socket,sys,time\n"
                             "s=socket.socket();s.bind(('127.0.0.1',int(sys.argv[sys.argv.index('-D')+1])));s.listen();time.sleep(120)\n")
            proxy.chmod(0o700)
            # A home path long enough that the socket path exceeds the 108-byte Unix limit.
            home = root / ("long-home-" + "x" * 90)
            home.mkdir()
            env = dict(os.environ, HOME=str(home), PATH=str(programs))
            def call(message):
                message = {**message, "owner": OWNER} if message["action"] in ("status", "start", "stop") else message
                buffer = io.BytesIO()
                host.write_message(buffer, message)
                result = subprocess.run([sys.executable, ROOT / "helper/unibird.py"], input=buffer.getvalue(),
                                        env=env, capture_output=True, timeout=15, check=True)
                self.assertEqual(result.stderr, b"")
                return host.read_message(io.BytesIO(result.stdout))
            stranger = subprocess.Popen(["sleep", "120"])
            token = uuid.uuid4().hex
            try:
                self.assertFalse(call({"action": "status"})["running"])
                first = call({"action": "start", "token": token})
                self.assertTrue(first["running"])
                self.assertEqual(first["missing"], [])
                port = named_port(lambda: call({"action": "status"}))
                second = call({"action": "start", "token": uuid.uuid4().hex})
                self.assertEqual(second["port"], port)
                self.assertIsNotNone(second["expires"])
                self.assertTrue(call({"action": "status"})["running"])
                processes = subprocess.check_output(["ps", "-eo", "args"])
                self.assertNotIn(token.encode(), processes)
                for path in root.rglob("*"):
                    if path.is_file():
                        self.assertNotIn(token.encode(), path.read_bytes())
                # A tunnel left behind, in a session of its own and named in the record, is ended
                # by the next supervisor when it starts.
                self.assertEqual(call({"action": "stop"})["running"], False)
                # Without a tunnel the supervisor ends at its next tick.
                def supervisors():
                    found = []
                    for proc in Path("/proc").iterdir():
                        try:
                            if f"HOME={home}".encode() in (proc / "environ").read_bytes().split(b"\0"):
                                found.append(proc.name)
                        except OSError:
                            pass
                    return found
                for attempt in range(200):
                    if not supervisors():
                        break
                    time.sleep(.05)
                else:
                    self.fail("the supervisor without a tunnel did not end")
                with socket.socket() as reservation:
                    reservation.bind(("127.0.0.1", 0))
                    orphan_port = reservation.getsockname()[1]
                orphan = subprocess.Popen([sys.executable, "-c", "import socket,sys,time;s=socket.socket();"
                                           "s.bind(('127.0.0.1',int(sys.argv[1])));s.listen();time.sleep(120)", str(orphan_port)],
                                          start_new_session=True)
                try:
                    wait_listening(orphan_port)
                    (home / ".local/state/unibird/tunnel").write_text(f"{orphan.pid} {host.process_stat(orphan.pid)[1]}")
                    self.assertFalse(call({"action": "status"})["running"])
                    for attempt in range(100):
                        if orphan.poll() is not None:
                            break
                        time.sleep(.05)
                    self.assertEqual(host.session_members(orphan.pid, 0), [], "the orphaned tunnel survived the next supervisor start")
                    with self.assertRaises(OSError):
                        with socket.create_connection(("127.0.0.1", orphan_port), timeout=.5):
                            pass
                finally:
                    orphan.kill()
                    orphan.wait()
                self.assertEqual(call({"action": "start", "token": token})["running"], True)
                self.assertEqual(call({"action": "stop"})["running"], False)
                self.assertFalse(call({"action": "status"})["running"])
                self.assertIsNone(stranger.poll())
                self.assertEqual(call({"action": "arbitrary"}), {"error": "invalid_message"})
            finally:
                call({"action": "stop"})
                stranger.terminate()
                stranger.wait()


if __name__ == "__main__":
    unittest.main()
