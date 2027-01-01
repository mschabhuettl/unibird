#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Serial Thunderbird integration tests with isolated profiles and loopback fixtures.

Every test package replaces the university constants with loopback fixtures, and the
helper finds stand-ins for openconnect and ocproxy first on PATH. Nothing here talks to
a university service. Each check prints PASS or raises."""
import argparse
import errno
import re
import base64
import hashlib
import http.server
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import zipfile

ROOT = Path(__file__).resolve().parents[1]
TESTS = ROOT / "tests"
sys.path.insert(0, str(ROOT / "scripts"))
from package import addon_entries  # noqa: E402

ADDON_ID = "unibird@mschabhuettl.github.io"
SYSTEM_MANIFEST = "/usr/lib/mozilla/native-messaging-hosts/at.unibird.vpn.json"
UNI, OTHER, UNI_NAME = "127.0.0.2", "127.0.0.3", "mail.uni.test"
ENV_PREFS = {
    "extensions.autoDisableScopes": 0, "extensions.enabledScopes": 15,
    "xpinstall.signatures.required": False,
    "devtools.console.stdout.content": True, "devtools.console.stdout.chrome": True,
    "browser.dom.window.dump.enabled": True,
    "mail.provider.suppress_dialog_on_startup": True,
    "mail.shell.checkDefaultClient": False, "mailnews.start_page.enabled": False,
    "app.update.enabled": False, "app.update.auto": False,
    "datareporting.policy.dataSubmissionEnabled": False, "toolkit.telemetry.enabled": False,
    "network.proxy.allow_hijacking_localhost": True,
    "network.captive-portal-service.enabled": False, "network.connectivity-service.enabled": False,
    "browser.region.network.url": "", "browser.region.update.enabled": False,
    "extensions.webextOptionalPermissionPrompts": False,
    # The package names the real update address; no run may ask it or replace the package under test.
    "extensions.update.enabled": False,
}


def available_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def inject(text, anchor, replacement):
    # A missing anchor would silently disable a hook and let a check pass for nothing.
    assert text.count(anchor) == 1, f"test hook anchor not found exactly once: {anchor!r}"
    return text.replace(anchor, replacement)


def pref_lines(values):
    return "".join(f"user_pref({json.dumps(key)}, {json.dumps(value)});\n" for key, value in values.items())


def account_prefs(config, uni_host):
    values = {
        "mail.accountmanager.accounts": "account1,account2,account3",
        "mail.accountmanager.defaultaccount": "account1", "mail.accountmanager.localfoldersserver": "server3",
        "mail.account.account3.server": "server3", "mail.server.server3.type": "none",
        "mail.server.server3.hostname": "Local Folders", "mail.server.server3.userName": "nobody",
        "mail.server.server3.directory-rel": "[ProfD]Mail/Local Folders", "mail.smtpservers": "smtp1,smtp2",
    }
    for i, host in enumerate((uni_host, OTHER), 1):
        values.update({
            f"mail.account.account{i}.server": f"server{i}", f"mail.account.account{i}.identities": f"id{i}",
            f"mail.server.server{i}.type": "imap", f"mail.server.server{i}.hostname": host,
            f"mail.server.server{i}.port": config["imap"], f"mail.server.server{i}.userName": "fixture",
            f"mail.server.server{i}.socketType": 3, f"mail.server.server{i}.authMethod": 3,
            f"mail.server.server{i}.login_at_startup": True, f"mail.server.server{i}.check_new_mail": True,
            f"mail.server.server{i}.check_time": 1,
            f"mail.server.server{i}.directory-rel": f"[ProfD]ImapMail/fixture{i}",
            f"mail.identity.id{i}.useremail": "fixture@edu.uni-graz.at" if i == 1 else "fixture@other.test",
            f"mail.identity.id{i}.fullName": "Test", f"mail.identity.id{i}.smtpServer": f"smtp{i}",
            f"mail.identity.id{i}.valid": True, f"mail.identity.id{i}.fcc": False,
            f"mail.identity.id{i}.compose_html": False,
            f"mail.smtpserver.smtp{i}.hostname": host, f"mail.smtpserver.smtp{i}.port": config["smtp"],
            f"mail.smtpserver.smtp{i}.authMethod": 1, f"mail.smtpserver.smtp{i}.try_ssl": 2,
            f"mail.smtpserver.smtp{i}.username": "fixture",
        })
    return values


class Suite:
    def __init__(self, work, config, services):
        self.work, self.config, self.services = work, config, services
        self.events_path = Path(config["events"])
        # Proves the repeat of a take-over run: so many first attempts count as not exercised.
        self.force_not_exercised = int(os.environ.get("UNIBIRD_FORCE_NOT_EXERCISED", "0"))

    # ----- packages -------------------------------------------------------------------
    def package(self, path, mode, fixture, version=None, updates=None):
        entries = {name: data for name, data in addon_entries().items()}
        manifest = json.loads(entries["manifest.json"])
        if version:
            manifest["version"] = version
        if updates:
            manifest["browser_specific_settings"]["gecko"]["update_url"] = updates
        manifest["permissions"] += ["compose.send", f"https://{UNI}/*"]
        product = mode in ("product", "auto", "nohelper", "lifecycle", "bypass", "hold")
        base = ["university.js", "policy.js"]
        manifest["background"]["scripts"] = base + (["gateway.js", "totp.js", "autologin.js", "background.js"] if product else []) + ["driver.js"]
        cfg = self.config
        university = entries["university.js"].decode()
        university = inject(university, '"https://univpn.uni-graz.at/"', json.dumps(f"https://{UNI}:{cfg['https']}/"))
        university = inject(university, '"https://login.uni-graz.at"', json.dumps(f"https://{UNI}:{cfg['login']}"))
        university = inject(university, '"email.uni-graz.at"', f"{json.dumps(UNI)}, {json.dumps(UNI_NAME)}")
        entries["university.js"] = university.encode()
        api = entries["experiment/api.js"].decode()
        # The Experiment carries its own copy of the university constants (scripts/package.py).
        api = inject(api, '"email.uni-graz.at"', f"{json.dumps(UNI)}, {json.dumps(UNI_NAME)}")
        api = inject(api, "  pps.registerChannelFilter(filter, 0xffffffff);\n",
                     '  pps.registerChannelFilter(filter, 0xffffffff);\n  dump("UNIBIRD_REGISTERED " + Date.now() / 1000 + "\\n");\n')
        api = inject(api, "        if (mapping?.enabled && policy.matches(mapping.rules, uri.asciiHost, port)) {\n",
                     "        if (mapping?.enabled && policy.matches(mapping.rules, uri.asciiHost, port)) {\n"
                     '          dump("UNIBIRD_FILTER " + Date.now() / 1000 + " " + uri.scheme + " " + uri.asciiHost + ":" + port + " -> " + activePort + "\\n");\n')
        api = inject(api, "  deadPort = deadSocket.port;\n", '  deadPort = deadSocket.port;\n  dump("UNIBIRD_DEAD " + deadPort + "\\n");\n')
        if fixture.get("noguard"):
            # First line alone: the add-on must not switch off Thunderbird's start-up check.
            api = inject(api, "    Services.prefs.setBoolPref(name, false);\n", "")
            api = inject(api, "      for (const name of Object.keys(mapping.guard || {})) Services.prefs.setBoolPref(name, false);\n", "")
        if mode == "exception":
            api = inject(api, "          result = proxy(activePort);", '          throw new Error("forced_fixture");')
        # The hold an updated version leaves behind: when it stands and why it ends.
        api = inject(api, "  service.registerChannelFilter(holdFilter, 0xffffffff);\n",
                     '  service.registerChannelFilter(holdFilter, 0xffffffff);\n  dump("UNIBIRD_HOLD_SET " + Date.now() / 1000 + "\\n");\n')
        released = lambda reason, call="release()": f'{{ if (held) dump("UNIBIRD_HOLD_RELEASED " + Date.now() / 1000 + " {reason}\\n"); {call}; }}'
        api = inject(api, "  const observer = { observe: () => release(false) };", f"  const observer = {{ observe: () => {released('announced', 'release(false)')} }};")
        api = inject(api, "  const listener = { onUninstalling(addon) { if (addon.id === id) release(); }, onDisabling(addon) { if (addon.id === id) release(); } };",
                     f"  const listener = {{ onUninstalling(addon) {{ if (addon.id === id) {released('removed')} }}, onDisabling(addon) {{ if (addon.id === id) {released('removed')} }} }};")
        api = inject(api, "        if (held && now() >= deadline) release();", f"        if (held && now() >= deadline) {released('deadline')}")
        api = inject(api, "  timer.initWithCallback({ notify: () => release() }, HOLD_LIMIT, Ci.nsITimer.TYPE_ONE_SHOT);",
                     f"  timer.initWithCallback({{ notify: () => {released('limit')} }}, HOLD_LIMIT, Ci.nsITimer.TYPE_ONE_SHOT);")
        api = inject(api, "      steps.push(() => socket.close(), () => timer.cancel());",
                     '      steps.push(() => socket.close(), () => timer.cancel(), () => dump("UNIBIRD_HOLD_CLOSED " + Date.now() / 1000 + "\\n"));')
        # The hold's error path: it keeps mapped endpoints closed too, so only this tells it ran.
        api = inject(api, "        // As the add-on's own filter: a mapped or unreadable host stays blocked.\n",
                     '        // As the add-on\'s own filter: a mapped or unreadable host stays blocked.\n        dump("UNIBIRD_HOLD_ERROR " + Date.now() / 1000 + "\\n");\n')
        if fixture.get("holdThrows"):
            api = inject(api, "          const endpoint = uri.port === -1 ? io.getProtocolHandler", '          throw new Error("forced_fixture");\n          const endpoint = uri.port === -1 ? io.getProtocolHandler')
        if fixture.get("holdLimit"):
            api = inject(api, "const HOLD_LIMIT = 120000;", f"const HOLD_LIMIT = {int(fixture['holdLimit'])};")
        # Start-up hook: optional delay of the whole Experiment start, read from a test pref.
        api = inject(api, "  onStartup() {", """  onStartup() {
    Cc["@mozilla.org/network/native-dns-override;1"].getService(Ci.nsINativeDNSResolverOverride).addIPOverride("mail.uni.test", "127.0.0.2");
    const fixtureDelay = Services.prefs.getIntPref("unibird.fixture.delay", 0);
    dump("UNIBIRD_START " + Date.now() / 1000 + " delay=" + fixtureDelay + "\\n");
    const gap = Services.prefs.getStringPref("unibird.fixture.gap", "");
    if (gap) { Services.prefs.clearUserPref("unibird.fixture.gap"); holdGap(gap, HOLD_LIMIT); }
    if (fixtureDelay) setTimeout(() => this.startFixture(), fixtureDelay); else this.startFixture();
  }
  startFixture() {""")
        extra = (TESTS / "test-api.js").read_text()
        schema = json.loads(entries["experiment/schema.json"])
        functions = schema[0]["functions"]
        functions += [{"name": "testLog", "type": "function", "async": True, "parameters": [{"name": "value", "type": "string"}]},
                      {"name": "testConsole", "type": "function", "async": True, "parameters": [{"name": "start", "type": "string"}]},
                      {"name": "testBiff", "type": "function", "async": True, "parameters": []},
                      {"name": "testSetPref", "type": "function", "async": True, "parameters": [{"name": "name", "type": "string"}, {"name": "value", "type": "string"}]},
                      {"name": "testAddLogin", "type": "function", "async": True, "parameters": [{"name": "password", "type": "string"}]},
                      {"name": "testHttp", "type": "function", "async": True, "parameters": [{"name": "url", "type": "string"}]},
                      {"name": "testPrefs", "type": "function", "async": True, "parameters": [{"name": "names", "type": "array", "items": {"type": "string"}}]},
                      {"name": "testCreateAccount", "type": "function", "async": True, "parameters": [
                          {"name": "host", "type": "string"}, {"name": "imapPort", "type": "integer"},
                          {"name": "smtpPort", "type": "integer"}, {"name": "email", "type": "string"}]},
                      {"name": "testKeyReuse", "type": "function", "async": True, "parameters": [{"name": "remove", "type": "boolean"}]},
                      {"name": "testMailWindow", "type": "function", "async": True, "parameters": []},
                      {"name": "testWatchPrompt", "type": "function", "async": True, "parameters": []},
                      {"name": "testAddIdentity", "type": "function", "async": True, "parameters": [
                          {"name": "accountKey", "type": "string"}, {"name": "host", "type": "string"}, {"name": "port", "type": "integer"},
                          {"name": "socketType", "type": "integer"}, {"name": "email", "type": "string"},
                          {"name": "connect", "type": "integer", "optional": True}]}]
        if mode == "hold":
            extra += (TESTS / "hold-api.js").read_text()
            api = (TESTS / "hold-gap.js").read_text() + api
        if mode in ("lifecycle", "hold"):
            if mode == "lifecycle":
                extra += (TESTS / "lifecycle-api.js").read_text()
            # Marks which package's Experiment code actually runs.
            api = f"const FIXTURE_BUILD = {json.dumps(manifest['version'])};\n" + api
            functions += [{"name": "testStage", "type": "function", "async": True, "parameters": []},
                          {"name": "testBuild", "type": "function", "async": True, "parameters": []},
                          {"name": "testLifecycle", "type": "function", "async": True, "parameters": []}]
        api = inject(api, "      async inspect() {", extra + "      async inspect() {")
        entries["experiment/api.js"] = api.encode()
        entries["experiment/schema.json"] = json.dumps(schema).encode()
        if product:
            background = entries["background.js"].decode()
            background = inject(background, "    expiredNotified = true;\n",
                                '    expiredNotified = true;\n    browser.unibird.testLog(JSON.stringify({ notification: true }));\n')
            entries["background.js"] = background.encode()
        driver = {"transport": "transport-driver.js", "exception": "transport-driver.js", "product": "product-driver.js",
                  "auto": "auto-driver.js", "nohelper": "nohelper-driver.js", "lifecycle": "lifecycle-driver.js", "hold": "lifecycle-driver.js",
                  "bypass": "bypass-driver.js"}[mode]
        entries["driver.js"] = (f"const FIXTURE = {json.dumps(fixture)};\n" + (TESTS / driver).read_text()).encode()
        entries["manifest.json"] = json.dumps(manifest).encode()
        with zipfile.ZipFile(path, "w") as archive:
            for name, data in entries.items():
                archive.writestr(name, data)

    def foreign_package(self, path):
        manifest = {"manifest_version": 2, "name": "foreign", "version": "1.0",
                    "browser_specific_settings": {"gecko": {"id": "foreign@fixture.test"}},
                    "permissions": ["nativeMessaging"], "background": {"scripts": ["foreign.js"]}}
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("manifest.json", json.dumps(manifest))
            archive.writestr("foreign.js", (TESTS / "foreign.js").read_text())

    # ----- profiles and runs ----------------------------------------------------------
    def profile(self, label, uni_host=UNI):
        folder = self.work / label
        profile = folder / "profile"
        (profile / "extensions").mkdir(parents=True)
        # Account prefs go to prefs.js so that what the add-on persists survives restarts.
        (profile / "prefs.js").write_text(pref_lines(account_prefs(self.config, uni_host)))
        (profile / "user.js").write_text(pref_lines(ENV_PREFS))
        subprocess.run(["certutil", "-N", "-d", f"sql:{profile}", "--empty-password"], check=True, capture_output=True)
        subprocess.run(["certutil", "-A", "-n", "Fixture", "-t", "C,,", "-i", self.config["ca"], "-d", f"sql:{profile}"],
                       check=True, capture_output=True)
        return folder, profile

    def release_tree(self, release):
        """The repository at a release tag, unpacked once: its helper, add-on and tests."""
        tree = self.work / f"tree-{release}"
        if not tree.exists():
            tree.mkdir()
            archive = subprocess.check_output(["git", "-C", str(ROOT), "archive", f"v{release}"])
            subprocess.run(["tar", "-x", "-C", str(tree)], input=archive, check=True)
        return tree

    def home(self, folder, helper=True, release=None):
        home = folder / "home"
        home.mkdir(exist_ok=True)
        # A short private runtime directory, as a desktop session has: the helper's socket goes there.
        runtime = Path(tempfile.mkdtemp(prefix="unibird-run-"))
        env = dict(os.environ, HOME=str(home), MOZ_CRASHREPORTER_DISABLE="1", XDG_RUNTIME_DIR=str(runtime),
                   PATH=str(TESTS / "stand-ins") + os.pathsep + os.environ["PATH"],
                   UNIBIRD_FIXTURE_CONFIG=str(self.work / "config.json"))
        # UNIBIRD_SYSTEM_HELPER: the helper of a package for all users (the .deb), in place of install.py.
        if helper and os.environ.get("UNIBIRD_SYSTEM_HELPER"):
            assert Path(SYSTEM_MANIFEST).is_file(), f"no helper installed for all users: {SYSTEM_MANIFEST}"
        elif helper:
            source = self.release_tree(release) if release else ROOT
            subprocess.run([sys.executable, source / "helper/install.py"], env=env, check=True, capture_output=True)
        return env

    def mark(self):
        return len(self.events_path.read_text().splitlines())

    def events(self, since):
        return [json.loads(line) for line in self.events_path.read_text().splitlines()[since:]]

    def launch(self, binary, profile, log_path, env, seconds, done=(), triggers=(), headless=True):
        """Runs Thunderbird until a done marker appears in its log or the time is up.
        triggers: (marker, action) pairs, each action runs once when its marker appears."""
        pending = list(triggers)
        with log_path.open("a") as output:
            process = subprocess.Popen([str(binary), *(["--headless"] if headless else []), "--no-remote", "--profile", str(profile)],
                                       stdout=output, stderr=subprocess.STDOUT, env=env)
            deadline = time.monotonic() + seconds
            try:
                while process.poll() is None and time.monotonic() < deadline:
                    content = log_path.read_text(errors="replace")
                    for item in list(pending):
                        if item[0] in content:
                            pending.remove(item)
                            item[1]()
                    if any(marker in content for marker in done) or 'UNIBIRD_TEST {"error":' in content:
                        time.sleep(1)
                        break
                    time.sleep(.5)
            finally:
                process.terminate()
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
        return log_path.read_text(errors="replace")

    @staticmethod
    def records(output):
        records = []
        for line in output.splitlines():
            if line.startswith("UNIBIRD_TEST "):
                records.append(json.loads(line.split(" ", 1)[1]))
        return records

    @staticmethod
    def routes(output):
        """(time, route) of each decision for the mapped host: the helper's socket path, its port, or 0."""
        return [(float(line.split()[1]), line.rsplit(" -> ", 1)[1]) for line in output.splitlines() if line.startswith("UNIBIRD_FILTER ")]

    def through_socket(self, output, env, label):
        """Every route the filter took was the helper's socket in the private runtime directory."""
        used = {route for _, route in self.routes(output) if route != "0"}
        prefix = env["XDG_RUNTIME_DIR"] + "/unibird/tun-"
        assert used and all(re.fullmatch(re.escape(prefix) + "[0-9a-f]{16}\\.sock", route) for route in used), \
            f"{label}: mail was not routed through the helper's socket: {used}"
        return used

    @staticmethod
    def times(output, prefix):
        return [float(line.split()[1]) for line in output.splitlines() if line.startswith(prefix + " ")]

    def common(self, output, events, label, uni_host=UNI, egress=("127.0.0.9",)):
        assert "UNIBIRD_START" in output, f"{label}: extension did not start"
        assert 'UNIBIRD_TEST {"error":' not in output and "START_ERROR" not in output, f"{label}: driver error"
        uni = [e for e in events if e["kind"] in ("imap", "smtp") and e["host"] == UNI]
        other = [e for e in events if e["kind"] in ("imap", "smtp") and e["host"] == OTHER]
        assert not [e for e in uni if e["peer"] not in egress], f"{label}: DIRECT CONNECTION of the mapped host: {uni}"
        assert other and all(e["peer"] == "127.0.0.1" for e in other), f"{label}: other account not direct: {other}"
        assert all(e["address_type"] == 3 for e in events if e["kind"] == "proxy"), f"{label}: proxy got resolved addresses"
        return uni, other

    def message(self, events, host, peer):
        return [e for e in events if e["kind"] == "message" and e["host"] == host and e["peer"] == peer and e["tls"]]

    # ----- line 1 and 2: transport --------------------------------------------------
    def transport(self, binary, version, mode, seconds=20):
        label = f"{version}-{mode}"
        uni_host = UNI_NAME if mode == "up" else UNI
        folder, profile = self.profile(label, uni_host)
        fixture = {"up": mode in ("up", "drop"), "proxy": self.config["proxy"], "choose": True,
                   "https": f"https://{uni_host}:{self.config['https']}/"}
        if mode == "failover":
            fixture.update(failover=30, host=uni_host, mailPorts=[self.config["imap"], self.config["smtp"]])
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "exception" if mode == "exception" else "transport", fixture)
        env = self.home(folder, helper=False)
        since = self.mark()
        triggers = []
        squatted = []

        def squat():
            # Another local process tries to take the dead port while the add-on runs.
            port = int(re.search(r"UNIBIRD_DEAD (\d+)", Path(folder / "thunderbird.log").read_text()).group(1))
            with socket.socket() as foreign:
                foreign.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    foreign.bind(("127.0.0.1", port))
                    foreign.listen(1)
                    squatted.append(("bound", port))
                except OSError as error:
                    squatted.append((error.errno, port))
        if mode in ("down", "failover"):
            triggers = [('"probe":false', squat)]
        if mode == "drop":
            triggers = [('"sent":"uni"', lambda: os.kill(self.services.pid, signal.SIGUSR1))]
        # The failover rounds take 150 s on an idle machine; the run ends once they are done.
        done = ['"failoverDone":true'] if mode == "failover" else ()
        output = self.launch(binary, profile, folder / "thunderbird.log", env, seconds, done=done, triggers=triggers)
        events = self.events(since)
        uni, _ = self.common(output, events, label, uni_host)
        filtered = self.times(output, "UNIBIRD_FILTER")
        assert filtered, f"{label}: the filter never saw the mapped host, the check proves nothing"
        assert self.message(events, OTHER, "127.0.0.1"), f"{label}: other account did not send"
        https = [e for e in events if e["kind"] == "https" and e["role"] == "gateway"]
        assert https and all(e["peer"] == "127.0.0.1" for e in https), f"{label}: HTTPS to the mapped name not direct: {https}"
        if mode == "failover":
            records = self.records(output)
            rounds = [r for r in records if "round" in r]
            assert {"failoverDone": True} in records and len(rounds) == 30, records[-3:]
            assert not uni, f"{label}: blocked traffic arrived: {uni}"
            prefs = next(r["prefs"] for r in records if "prefs" in r)
            print(f"PASS {label}: {len(rounds)} rounds over 150 s of HTTP to the mapped mail ports ({rounds[0]['http']}), "
                  f"each followed by IMAP and SMTP: none direct; {len(filtered)} filtered; prefs {prefs}", flush=True)
            return
        if mode in ("up", "drop"):
            assert {"probe": True} in self.records(output), f"{label}: probe failed"
            assert {e["kind"] for e in uni} == {"imap", "smtp"}, f"{label}: mapped mail missing: {uni}"
            assert self.message(events, UNI, "127.0.0.9"), f"{label}: mapped SMTP not sent through the proxy"
            assert any(e["kind"] == "proxy" and e["host"] == uni_host for e in events), f"{label}: proxy not used with the name"
        else:
            assert not uni, f"{label}: blocked traffic arrived: {uni}"
        if mode == "down":
            assert squatted and squatted[0][0] == errno.EADDRINUSE, f"{label}: a foreign process could listen on the dead port: {squatted}"
            print(f"PASS {label}-deadport: a foreign listener on the dead port {squatted[0][1]} is refused (EADDRINUSE)", flush=True)
        if mode == "drop":
            stopped = next(e["time"] for e in events if e["kind"] == "proxy_stopped")
            after = [t for t in filtered if t > stopped]
            assert not [e for e in uni if e["time"] > stopped], f"{label}: mapped mail after the proxy stopped"
            assert after and max(after) >= stopped + 120, f"{label}: reconnects not watched for 120 s: {after[-3:]}"
            assert any(e["time"] >= stopped + 120 for e in events if e.get("host") == OTHER), f"{label}: other account stopped"
            print(f"PASS {label}: {len(after)} filtered mapped connections over {max(after) - stopped:.0f} s after the "
                  "proxy stopped, none arrived, other account kept working", flush=True)
            return
        print(f"PASS {label}: mapped host {'through the proxy' if fixture['up'] else 'blocked'}, "
              f"other account direct, HTTPS to the mapped name direct", flush=True)

    # ----- confirmed account across an application restart ---------------------------
    def restart(self, binary, version):
        label = f"{version}-restart"
        folder, profile = self.profile(label)
        fixture = {"up": True, "proxy": self.config["proxy"], "choose": True, "restart": True,
                   "https": f"https://{UNI}:{self.config['https']}/"}
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "transport", fixture)
        env = self.home(folder, helper=False)
        inspections = []
        for start in range(2):
            (profile / "user.js").write_text(pref_lines({**ENV_PREFS, "unibird.fixture.restarted": bool(start)}))
            since = self.mark()
            output = self.launch(binary, profile, folder / f"thunderbird-{start}.log", env, 20)
            events = self.events(since)
            uni, _ = self.common(output, events, f"{label}-{start}")
            inspection = next(r["inspection"] for r in self.records(output) if "inspection" in r)
            inspections.append(inspection)
            assert inspection["mapping"]["accountId"] == "account1" and inspection["valid"], \
                f"{label}-{start}: the confirmed account was not kept: {inspection}"
            assert {"probe": True} in self.records(output), f"{label}-{start}: probe failed"
            assert {e["kind"] for e in uni} == {"imap", "smtp"}, f"{label}-{start}: mapped mail missing: {uni}"
            assert self.message(events, UNI, "127.0.0.9"), f"{label}-{start}: mapped SMTP not sent through the proxy"
        print(f"PASS {label}: account confirmed once, after the restart without choosing it is still confirmed "
              f"({inspections[1]['mapping']['accountId']}, valid) and mapped IMAP and SMTP go through the proxy", flush=True)
        # "Off" for the account, stored at the first start, holds after the restart as well.
        label = f"{version}-restart-off"
        folder, profile = self.profile(label)
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "transport",
                     {"choose": True, "off": True, "restart": True, "quiet": True, "proxy": 0, "https": ""})
        env = self.home(folder, helper=False)
        for start in range(2):
            (profile / "user.js").write_text(pref_lines({**ENV_PREFS, "unibird.fixture.restarted": bool(start)}))
            since = self.mark()
            output = self.launch(binary, profile, folder / f"thunderbird-{start}.log", env, 15)
            events = self.events(since)
            assert "UNIBIRD_START" in output and 'UNIBIRD_TEST {"error":' not in output, f"{label}-{start}: driver error"
            inspection = next(r["inspection"] for r in self.records(output) if "inspection" in r)
            assert inspection["mapping"]["accountId"] == "account1" and inspection["mapping"]["enabled"] is False, \
                f"{label}-{start}: the stored off was not kept: {inspection}"
        uni = [e for e in events if e["kind"] == "imap" and e["host"] == UNI]
        assert uni and all(e["peer"] == "127.0.0.1" for e in uni), f"{label}: the account switched off was not left direct: {uni}"
        assert not self.times(output, "UNIBIRD_FILTER"), f"{label}: the filter still took the account switched off"
        print(f"PASS {label}: off stored once, after the restart still off for {inspection['mapping']['accountId']}; "
              f"its {len(uni)} IMAP connections direct, none filtered", flush=True)

    # ----- university account created while the add-on runs ---------------------------
    def newaccount(self, binary, version):
        label = f"{version}-newaccount"
        folder, profile = self.profile(label)
        # Only the other account and Local Folders at start; the university account comes later.
        prefs = {key: value for key, value in account_prefs(self.config, UNI).items()
                 if not re.search(r"\.(account1|server1|id1|smtp1)\.", key)}
        prefs.update({"mail.accountmanager.accounts": "account2,account3", "mail.accountmanager.defaultaccount": "account2",
                      "mail.smtpservers": "smtp2"})
        (profile / "prefs.js").write_text(pref_lines(prefs))
        fixture = {"create": {"host": UNI, "imap": self.config["imap"], "smtp": self.config["smtp"],
                              "email": "new@edu.uni-graz.at"}, "proxy": 0, "https": f"https://{UNI}:{self.config['https']}/"}
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "transport", fixture)
        env = self.home(folder, helper=False)
        since = self.mark()
        output = self.launch(binary, profile, folder / "thunderbird.log", env, 25)
        events = self.events(since)
        uni, _ = self.common(output, events, label, egress=())
        records = self.records(output)
        before, after = [r["inspection"] for r in records if "inspection" in r]
        assert not before["mapping"], f"{label}: a university account existed before it was created: {before}"
        assert any(r.get("created") for r in records), f"{label}: the account was not created: {records}"
        mapping = after["mapping"]
        rules = {(rule["host"], rule["port"]) for rule in mapping["rules"]} if mapping else set()
        assert {(UNI, self.config["imap"]), (UNI, self.config["smtp"])} <= rules and mapping["enabled"], \
            f"{label}: the new university account is not blocked: {mapping}"
        filtered = {line.rsplit(":", 1)[1].split()[0] for line in output.splitlines()
                    if line.startswith("UNIBIRD_FILTER ") and f" {UNI}:" in line}
        assert {str(self.config["imap"]), str(self.config["smtp"])} <= filtered, \
            f"{label}: IMAP and SMTP of the new account were not both attempted: {filtered}"
        assert not uni, f"{label}: mail of the new university account arrived: {uni}"
        assert any(line.startswith("UNIBIRD_FILTER ") and f" https {UNI}:{self.config['imap']} -> 0" in line for line in output.splitlines()), \
            f"{label}: the connection opened in the same call as the account was not blocked by the filter"
        assert self.message(events, OTHER, "127.0.0.1"), f"{label}: other account did not send"
        print(f"PASS {label}: university account created through the account setup back end while the add-on ran; "
              "its IMAP port opened in the same call and, without a restart, its IMAP and SMTP are blocked (dead port), "
              "nothing arrived; other account direct", flush=True)

    # ----- Thunderbird's "No proxy for" list covering the university host ----------------
    def bypass(self, binary, version):
        label = f"{version}-bypass"
        folder, profile = self.profile(label)
        # Thunderbird drops every filter's result for this host; only the add-on fetches.
        prefs = account_prefs(self.config, UNI)
        prefs.update({"network.proxy.no_proxies_on": f"localhost, {UNI}",
                      "mail.server.server1.login_at_startup": False, "mail.server.server1.check_new_mail": False})
        (profile / "prefs.js").write_text(pref_lines(prefs))
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "bypass", {"proxy": self.config["proxy"]})
        env = self.home(folder)
        since = self.mark()
        output = self.launch(binary, profile, folder / "thunderbird.log", env, 60, done=['"bypassDone":true'])
        events = self.events(since)
        records = self.records(output)
        assert not [r for r in records if "error" in r], records
        shown = next(r for r in records if "bypassed" in r)
        assert shown == {"bypassed": UNI, "key": "disconnected", "badge": "!", "title": "UniBird: Proxy exception: mail goes direct"}, shown
        first, second = [r["checkMail"] for r in records if "checkMail" in r]
        direct = next(r["direct"] for r in records if "direct" in r)
        removed = next(r["removed"] for r in records if "removed" in r)
        uni = [e for e in events if e["kind"] in ("imap", "smtp") and e["host"] == UNI]
        # The probe of setPort goes through the tunnel on its own socket, before checkMail; after it nothing may arrive.
        assert not [e for e in uni if first < e["time"] < direct], f"{label}: the add-on fetched while the entry stood: {uni}"
        # Thunderbird's own fetch went direct and was still open when the entry went; it is closed then,
        # well before the fake server drops it after 8 s.
        opened = [e for e in uni if e["kind"] == "imap" and direct < e["time"] < removed and e["peer"] != "127.0.0.9"]
        assert opened, f"{label}: Thunderbird's own fetch did not go direct while the entry stood: {uni}"
        closes = {e["connection"]: e["time"] for e in events if e["kind"] == "imap_closed" and e["host"] == UNI}
        for e in opened:
            assert closes.get(e["connection"], removed + 99) > removed, f"{label}: the direct connection was gone before the entry: {e}"
            assert closes.get(e["connection"], removed + 99) < removed + 3, f"{label}: the direct connection stayed open after the entry went: {e}, {closes}"
        assert next({"recovered": r["recovered"], "badge": r["badge"]} for r in records if "recovered" in r) == {"recovered": None, "badge": ""}, records
        after = [e for e in uni if e["time"] > second]
        assert after and all(e["peer"] == "127.0.0.9" for e in after), f"{label}: no fetch through the tunnel after the entry went: {uni}"
        print(f"PASS {label}: entry {UNI} in \"No proxy for\": state Proxy exception with badge !, no fetch and nothing at the "
              f"university host although the tunnel port was set ({first:.0f}); Thunderbird's own direct connection closed "
              f"when the entry went; entry removed: recovered without a restart, fetch through the tunnel", flush=True)

    # ----- password prompt on the fetch after connecting --------------------------------
    def prompt(self, binary, version):
        label = f"{version}-prompt"
        folder, profile = self.profile(label)
        # The university account on a server that asks for a password, none stored; Thunderbird
        # itself does not fetch at start-up, so only the add-on's fetch can ask.
        prefs = account_prefs(self.config, UNI)
        prefs.update({"mail.server.server1.port": self.config["imap_password"],
                      "mail.server.server1.login_at_startup": False, "mail.server.server1.check_new_mail": False})
        (profile / "prefs.js").write_text(pref_lines(prefs))
        fixture = {"prompt": True, "proxy": self.config["proxy"]}
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "transport", fixture)
        env = self.home(folder, helper=False)
        since = self.mark()
        output = self.launch(binary, profile, folder / "thunderbird.log", env, 60, done=['"promptDone":true'])
        events = self.events(since)
        self.common(output, events, label)
        records = self.records(output)
        window = next((r["mailWindow"] for r in records if "mailWindow" in r), None)
        assert window and window["window"] and (window["msgWindow"] or not window["msgWindowInterface"]), \
            f"{label}: no main mail window (with a msgWindow up to 140 ESR): {window}"
        checked = next(r["checkMail"] for r in records if "checkMail" in r)
        arrived = [e for e in events if e["kind"] == "imap_password" and e["host"] == UNI]
        assert arrived and all(e["peer"] == "127.0.0.9" for e in arrived), f"{label}: not through the tunnel: {arrived}"
        fetched = [e for e in arrived if e["time"] > checked]
        assert fetched, f"{label}: the fetch after checkMail did not reach the server: {arrived}"
        assert {"probe": True} in records, f"{label}: probe failed"
        prompts = [r for r in records if r.get("prompt") == "common-dialog-loaded"]
        assert not [e for e in events if e["kind"] == "imap_login"], f"{label}: a login arrived although the prompt was cancelled"
        assert prompts and prompts[0]["type"] == "promptPassword" and prompts[0]["at"] > checked, \
            f"{label}: NO PASSWORD PROMPT after checkMail; window {window}; {len(fetched)} connections after it; dialogs {prompts}"
        console = next((r["console"] for r in records if "console" in r), None)
        assert console and len(console) == 1 and console[0].startswith("UniBird: fetch after connecting started; offline false"), \
            f"{label}: the error console does not name the started fetch: {console}"
        print(f"PASS {label}: no stored password; after checkMail through the tunnel Thunderbird asked for the password "
              f"{prompts[0]['at'] - checked:.1f} s later ({prompts[0]['type']}: {prompts[0]['text']!r}); cancelled, no login sent; "
              f"error console: {console[0]!r}", flush=True)

    # ----- outgoing server added to the confirmed account while connected ---------------
    def addserver(self, binary, version):
        label = f"{version}-addserver"
        folder, profile = self.profile(label)
        fixture = {"up": True, "proxy": self.config["proxy"], "choose": True, "https": "",
                   "addserver": {"host": UNI, "port": self.config["smtp"], "spare": self.config["spare"], "email": "alias@edu.uni-graz.at"}}
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "transport", fixture)
        env = self.home(folder, helper=False)
        since = self.mark()
        added = []
        output = self.launch(binary, profile, folder / "thunderbird.log", env, 25,
                             triggers=[('"added":', lambda: added.append(time.time()))])
        events = self.events(since)
        # First of all: a port no rule covered, opened in the same call that added it.
        arrived = [e for e in events if e["kind"] == "spare"]
        assert not arrived, f"{label}: DIRECT ARRIVAL at an endpoint opened in the same call that added it: {arrived}"
        uni, _ = self.common(output, events, label)
        records = self.records(output)
        assert {"probe": True} in records, f"{label}: probe failed"
        assert added, f"{label}: the identity was not added: {records}"
        spare = [line for line in output.splitlines() if line.startswith("UNIBIRD_FILTER ") and f" {UNI}:{self.config['spare']} -> 0" in line]
        assert spare, f"{label}: the endpoint opened in the same call was not blocked by the filter"
        at = next(r["at"] for r in records if "added" in r)
        after = next(r for r in records if "stored" in r)
        assert after["stored"]["reconfirm"] is True, f"{label}: the stored mapping was not blocked by the add-on's watchers: {after}"
        assert after["candidates"][0]["reconfirm"] is True, f"{label}: the choice does not ask to confirm again: {after}"
        late = [e for e in uni if e["time"] > at]
        assert not late, f"{label}: mail of the account arrived after it gained an endpoint: {late}"
        lines = output.splitlines()
        start = next(index for index, line in enumerate(lines) if line.startswith('UNIBIRD_TEST {"added":'))
        blocked = [line for line in lines[start:] if line.startswith("UNIBIRD_FILTER ") and f" {UNI}:{self.config['smtp']} -> 0" in line]
        assert blocked, f"{label}: no send to the new endpoint was tried and blocked"
        print(f"PASS {label}: identities with new outgoing servers added to the connected account: one on a port no rule "
              f"covered, opened in the same privileged call, blocked by the filter and nothing arrived there; one on the confirmed "
              f"host and port without STARTTLS, {len(blocked)} sends to it blocked once the add-on's watchers stored reconfirm; "
              "no mail of the account arrived from the moment of the additions", flush=True)

    # ----- an account that becomes a university account while Thunderbird runs ---------
    def becomes(self, binary, version):
        label = f"{version}-becomes"
        folder, profile = self.profile(label)
        prefs = account_prefs(self.config, UNI)
        prefs.update({"mail.identity.id1.useremail": "fixture@private.test",
                      "mail.server.server1.login_at_startup": False, "mail.server.server1.check_new_mail": False})
        (profile / "prefs.js").write_text(pref_lines(prefs))
        fixture = {"becomes": {"host": UNI, "spare": self.config["spare"]}, "proxy": 0, "https": ""}
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "transport", fixture)
        env = self.home(folder, helper=False)
        since = self.mark()
        output = self.launch(binary, profile, folder / "thunderbird.log", env, 30)
        events = self.events(since)
        records = self.records(output)
        # First of all: the new identity's outgoing server, opened in the same call that added it.
        arrived = [e for e in events if e["kind"] == "spare"]
        assert not arrived, f"{label}: DIRECT ARRIVAL at an endpoint opened in the same call that added it: {arrived}"
        assert 'UNIBIRD_TEST {"error":' not in output, f"{label}: driver error"
        at = next(r["at"] for r in records if "added" in r)
        late = [e for e in events if e["kind"] in ("imap", "smtp") and e["host"] == UNI and e["time"] > at]
        assert not late, f"{label}: DIRECT CONNECTION of the account after it became a university account: {late}"
        lines = output.splitlines()
        start = next(index for index, line in enumerate(lines) if line.startswith('UNIBIRD_TEST {"added":'))
        assert any(line.startswith("UNIBIRD_FILTER ") and f" http {UNI}:{self.config['spare']} -> 0" in line for line in lines[start:]), \
            f"{label}: the connection opened in the same call was not blocked by the filter"
        blocked = {line.rsplit(":", 1)[1].split()[0] for line in lines[start:] if line.startswith("UNIBIRD_FILTER ") and f" {UNI}:" in line}
        assert str(self.config["imap"]) in blocked, f"{label}: the account's IMAP was not blocked: {blocked}"
        sent = [e for e in self.message(events, OTHER, "127.0.0.1") if e["time"] > at]
        assert sent, f"{label}: the other account did not send directly after the change"
        print(f"PASS {label}: an account that was no university account gained a university identity while Thunderbird ran; "
              "the identity's outgoing server, opened in the same privileged call, was blocked by the filter and nothing arrived "
              "there; the account's IMAP blocked, none of its mail arrived; the other account sent directly after the change", flush=True)

    # ----- line 2: no helper ----------------------------------------------------------
    def nohelper(self, binary, version):
        label = f"{version}-nohelper"
        folder, profile = self.profile(label)
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "nohelper", {})
        env = self.home(folder, helper=False)
        since = self.mark()
        output = self.launch(binary, profile, folder / "thunderbird.log", env, 40, done=['"nohelperComplete":true'])
        events = self.events(since)
        uni, _ = self.common(output, events, label)
        records = self.records(output)
        assert {"afterConnect": "helper_missing", "error": None} in records, records
        where = json.loads((ROOT / "addon/_locales/en/messages.json").read_text())["helper_where"]["message"]
        window = next((r["window"] for r in records if "window" in r), None)
        assert window == {"hidden": False, "text": where, "connect": True}, f"{label}: the UniBird window does not show the hint: {window}"
        assert not uni, f"{label}: mapped mail arrived without helper: {uni}"
        assert self.times(output, "UNIBIRD_FILTER"), f"{label}: the filter never saw the mapped host"
        assert any(r.get("uni", "").startswith("cancelled") for r in records), records
        assert {"blockedWindows": 1} in records, f"{label}: the send was not stopped by UniBird's notice"
        assert not self.message(events, UNI, "127.0.0.1") and not self.message(events, UNI, "127.0.0.9")
        assert {"other": "sent"} in records and self.message(events, OTHER, "127.0.0.1"), records
        print(f"PASS {label}: state Helfer fehlt, the window shows the hint with install.py and Connect disabled, mapped mail blocked and its send cancelled, other account sends", flush=True)

    def screenshot(self, binary, version):
        """docs/images/helper-missing.png: the UniBird window in the state "Helper missing" on a
        virtual screen. A popup stays open only under a window manager."""
        label = f"{version}-screenshot"
        folder, profile = self.profile(label)
        prefs = account_prefs(self.config, UNI)
        prefs["mail.identity.id1.useremail"] = "max.mustermann@edu.uni-graz.at"
        (profile / "prefs.js").write_text(pref_lines(prefs))
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "nohelper", {"screenshot": True})
        display = ":91"
        screen = subprocess.Popen(["Xvfb", display, "-screen", "0", "1280x800x24", "-nolisten", "tcp"], stderr=subprocess.DEVNULL)
        manager = None
        target = ROOT / "docs/images/helper-missing.png"
        try:
            time.sleep(1)
            manager = subprocess.Popen(["openbox"], env={**os.environ, "DISPLAY": display}, stderr=subprocess.DEVNULL)
            env = {**self.home(folder, helper=False), "DISPLAY": display}
            # The window opens below the toolbar button at the right of this screen.
            capture = lambda: (time.sleep(2), subprocess.run(["import", "-display", display, "-window", "root",
                                                              "-crop", "700x500+425+22", "+repage", "-strip", str(target)], check=True))
            output = self.launch(binary, profile, folder / "thunderbird.log", env, 60, done=['"shot":true'],
                                 triggers=[('"popup":', capture)], headless=False)
        finally:
            if manager:
                manager.terminate()
                manager.wait()
            screen.terminate()
            screen.wait()
        assert {"afterConnect": "helper_missing", "error": None} in self.records(output), f"{label}: not in the state Helper missing"
        print(f"WROTE {target.relative_to(ROOT)} with {version}", flush=True)

    def flatpak(self, binary, version):
        # The variable a Flatpak sets: the window names the sandbox in place of the helper's whereabouts.
        label = f"{version}-nohelper-flatpak"
        folder, profile = self.profile(label)
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "nohelper", {"windowOnly": True})
        env = {**self.home(folder, helper=False), "FLATPAK_ID": "org.mozilla.Thunderbird"}
        output = self.launch(binary, profile, folder / "thunderbird.log", env, 40, done=['"nohelperComplete":true'])
        records = self.records(output)
        assert {"afterConnect": "helper_missing", "error": None} in records, records
        text = json.loads((ROOT / "addon/_locales/en/messages.json").read_text())["helper_sandbox"]["message"].replace("$KIND$", "Flatpak")
        window = next((r["window"] for r in records if "window" in r), None)
        assert window == {"hidden": False, "text": text, "connect": True}, f"{label}: the window does not name the Flatpak: {window}"
        print(f"PASS {label}: as a Flatpak the window says that Thunderbird cannot start the helper", flush=True)

    # ----- helper installed after Thunderbird first ran in a fresh home ------------------
    def profiles(self, binary, version):
        """Two profiles of the same user at once: the second neither uses, nor ends, the first one's tunnel."""
        label = f"{version}-profiles"
        folder, profile = self.profile(label)
        twofa = {"base": f"https://{UNI}:{self.config['twofa']}", "token": self.config["secrets"]["twofa"], "id": 7}
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "auto", {"twofa": twofa, "expect": "profiles", "source": "twofa"})
        env = self.home(folder)
        (self.work / "gateway-mode.json").write_text(json.dumps({"run": label}))
        Path(self.config["end_session"]).unlink(missing_ok=True)
        other_folder, other = self.profile(f"{label}-other")
        self.package(other / f"extensions/{ADDON_ID}.xpi", "nohelper", {"otherProfile": True})
        seen = []
        run_other = lambda: seen.append(self.launch(binary, other, other_folder / "thunderbird.log", env, 45, done=['"otherComplete":true']))
        output = self.launch(binary, profile, folder / "thunderbird.log", env, 240, done=['"autoComplete":true'],
                             triggers=[('"autoConnected":true', run_other)])
        subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True)
        assert seen and 'UNIBIRD_TEST {"error":' not in seen[0] and 'UNIBIRD_TEST {"error":' not in output, f"{label}: driver error"
        first = {key: value for r in self.records(output) for key, value in r.items()}
        result = next(r["other"] for r in self.records(seen[0]) if "other" in r)
        assert first.get("autoConnected") and first.get("stillConnected") == "connected", f"{label}: the first profile lost its tunnel: {first}"
        assert result["seen"] == result["afterConnect"] == result["afterDisconnect"] == "in_use", f"{label}: second profile: {result}"
        assert result["uni"].startswith("cancelled"), f"{label}: the second profile sent university mail: {result}"
        routes = {route for _, route in self.routes(seen[0])}
        assert routes == {"0"}, f"{label}: the second profile did not block every university connection: {routes}"
        self.through_socket(output, env, label)
        print(f"PASS {label}: while the first profile was connected the second showed {result['seen']!r} before and after Connect "
              f"and Disconnect, sent no university mail ({result['uni'][:40]!r}), routed none; the first stayed connected", flush=True)

    def allowlist(self, binary, version):
        """Thunderbird's list of allowed Experiment add-ons: entered by a click, it keeps UniBird running
        where Thunderbird suppresses Experiments; taken out, UniBird no longer starts there."""
        label = f"{version}-allowlist"
        folder, profile = self.profile(label)
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "nohelper", {"allowlist": True})
        env = self.home(folder)
        seen = []
        for stage, suppressed in ((1, False), (2, True), (3, True)):
            (profile / "user.js").write_text(pref_lines({**ENV_PREFS, "unibird.fixture.stage": stage, "extensions.experiments.suppressed": suppressed}))
            output = self.launch(binary, profile, folder / f"thunderbird-{stage}.log", env, 40, done=['"allowlist":'])
            assert 'UNIBIRD_TEST {"error":' not in output, f"{label}-{stage}: driver error"
            seen.append(next((r["allowlist"] for r in self.records(output) if "allowlist" in r), None))
        # install.py --allow-experiment, for the profile as profiles.ini names it: UniBird starts again.
        (profile / "user.js").write_text(pref_lines({**ENV_PREFS, "unibird.fixture.stage": 4, "extensions.experiments.suppressed": True}))
        (env_home := Path(env["HOME"]) / ".config/thunderbird").mkdir(parents=True, exist_ok=True)
        (env_home / "profiles.ini").write_text(f"[Profile0]\nName=fixture\nIsRelative=0\nPath={profile}\n")
        subprocess.run([sys.executable, ROOT / "helper/install.py", "--allow-experiment"], env={**env, "XDG_CONFIG_HOME": ""}, check=True, capture_output=True)
        output = self.launch(binary, profile, folder / "thunderbird-4.log", env, 40, done=['"allowlist":'])
        fourth = next((r["allowlist"] for r in self.records(output) if "allowlist" in r), None)
        # Taken out in that start, by the button: the installer's line went too, so it stays out.
        (profile / "user.js").write_text(pref_lines({**ENV_PREFS, "unibird.fixture.stage": 5, "extensions.experiments.suppressed": True}) +
                                         "".join(line for line in ((profile / "user.js").read_text().splitlines(keepends=True)) if "UniBird" in line))
        output = self.launch(binary, profile, folder / "thunderbird-5.log", env, 40, done=['"allowlist":'])
        fifth = next((r["allowlist"] for r in self.records(output) if "allowlist" in r), None)
        first, second, third = seen
        assert first and second, f"{label}: UniBird did not run: {seen}"
        assert fourth and ADDON_ID in fourth["before"].split(",") and ADDON_ID not in (fourth["after"] or "").split(","), \
            f"{label}: after install.py --allow-experiment and the button: {fourth}"
        release = first["channel"] == "release"
        entered = "UniBird is in the list of allowed add-ons."
        assert first["shown"] == release and (first["state"] == entered or not release), f"{label}: notice: {first}"
        assert ADDON_ID not in (first["before"] or "") and ADDON_ID in first["after"].split(","), f"{label}: not entered: {first}"
        assert ADDON_ID not in (second["after"] or "").split(","), f"{label}: not taken out: {second}"
        # Thunderbird 140 has no suppression; from 153 its own entries stay in the list.
        suppressing = first["before"] is not None
        if suppressing:
            assert first["after"].split(",")[:-1] == first["before"].split(",") == second["after"].split(","), f"{label}: Thunderbird's entries: {seen}"
            assert third is None and fifth is None, f"{label}: UniBird ran while suppressed and not on the list: {third} {fifth}"
        print(f"PASS {label}: channel {first['channel']}: notice {'shown' if first['shown'] else 'hidden'}; entered "
              f"({first['after']}); " + ("with Experiments suppressed UniBird still started, taken out it no longer did, "
              "entered by install.py --allow-experiment it started again, taken out by the button it stayed out" if suppressing else "Thunderbird has no suppression here"), flush=True)

    def noaccount(self, binary, version):
        label = f"{version}-noaccount"
        folder, profile = self.profile(label)
        # A new profile: no account at all, so Thunderbird opens its account setup.
        (profile / "prefs.js").write_text("")
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "nohelper", {"noAccount": True})
        env = self.home(folder)
        output = self.launch(binary, profile, folder / "thunderbird.log", env, 30, done=['"noAccount":'])
        assert 'UNIBIRD_TEST {"error":' not in output, f"{label}: driver error"
        seen = next(r["noAccount"] for r in self.records(output) if "noAccount" in r)
        expected = {"state": "account_missing", "status": "○ Account missing", "connect": True, "empty": True, "choice": False}
        assert seen == expected, f"{label}: without an account: {seen}"
        print(f"PASS {label}: a profile without any account: window {seen['status']!r} with Connect disabled; "
              f"the settings say to set up the university account first", flush=True)

    def freshhome(self, binary, version):
        label = f"{version}-freshhome"
        folder, profile = self.profile(label)
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "nohelper", {"stateOnly": True})
        env = self.home(folder, helper=False)
        assert not (folder / "home/.mozilla").exists()
        states = []
        for start in range(2):
            if start == 1:
                subprocess.run([sys.executable, ROOT / "helper/install.py"], env=env, check=True, capture_output=True)
            output = self.launch(binary, profile, folder / f"thunderbird-{start}.log", env, 20, done=['"fresh":'])
            assert 'UNIBIRD_TEST {"error":' not in output, f"{label}-{start}: driver error"
            states.append(next(r["fresh"] for r in self.records(output) if "fresh" in r))
        assert states[0] == "helper_missing", f"{label}: before installing the helper was not missing: {states}"
        assert states[1] == "disconnected", f"{label}: Thunderbird did not find the helper installed after its first start: {states}"
        print(f"PASS {label}: first start in a fresh home without helper: {states[0]}; after install.py: {states[1]}", flush=True)

    def keys(self, binary, version):
        # The guard is bound to the account holding the server: account keys must not come back.
        label = f"{version}-keys"
        folder, profile = self.profile(label)
        env = self.home(folder, helper=False)
        keys = []
        # One package for both starts: a package changed between them is started old, then updated.
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "transport", {"keys": True, "proxy": 0, "https": ""})
        for start in (1, 2):
            (profile / "user.js").write_text(pref_lines({**ENV_PREFS, "unibird.fixture.restarted": start == 2}))
            output = self.launch(binary, profile, folder / f"thunderbird-{start}.log", env, 40, done=['"keys":'])
            keys += next(r["keys"] for r in self.records(output) if "keys" in r)
        accounts = [entry["account"] for entry in keys]
        servers = [entry["server"] for entry in keys]
        assert len(set(accounts)) == len(accounts), f"{label}: a removed account's key was handed out again: {keys}"
        assert all(entry["empty"] == "null" for entry in keys), f"{label}: an account without a server does not give null: {keys}"
        reused = "some handed out again" if len(set(servers)) < len(servers) else "none handed out again"
        print(f"PASS {label}: two accounts created and removed, after a restart one more created: account keys "
              f"{', '.join(accounts)} (none handed out again); server keys {', '.join(servers)} ({reused}); an account without a "
              "server gives incomingServer null", flush=True)

    # ----- line 3: start-up -----------------------------------------------------------
    def startup(self, binary, version, restarts=10):
        # First line alone: user.js forces Thunderbird's own start-up check on every start.
        label = f"{version}-cold"
        folder, profile = self.profile(label)
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "transport", {"choose": True, "quiet": True, "noguard": True, "proxy": 0, "https": ""})
        env = self.home(folder, helper=False)
        forced = {"mail.server.server1.login_at_startup": True, "mail.server.server1.check_new_mail": True}
        for start in range(restarts + 1):
            (profile / "user.js").write_text(pref_lines({**ENV_PREFS, **forced}))
            since = self.mark()
            output = self.launch(binary, profile, folder / f"thunderbird-{start}.log", env, 14)
            events = self.events(since)
            uni, _ = self.common(output, events, f"{label}-{start}")
            assert not uni, f"{label}-{start}: mapped mail arrived: {uni}"
            started = self.times(output, "UNIBIRD_START")[0]
            early = [t for t in self.times(output, "UNIBIRD_FILTER") if t < started + 3]
            assert early, f"{label}-{start}: no start-up connection of the mapped host was attempted"
            print(f"PASS {label}-{start} ({'install' if start == 0 else 'restart'}): start-up check on, "
                  f"{len(early)} early mapped connections filtered, none direct", flush=True)
        # Second line: registration made to lose by 5 s; the guard persisted by the add-on holds.
        label = f"{version}-delayed"
        folder, profile = self.profile(label)
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "transport", {"choose": True, "proxy": 0, "https": "", "delay": 5000})
        env = self.home(folder, helper=False)
        for start in range(restarts + 2):
            control = start == restarts + 1
            delay = 0 if start == 0 else 5000
            prefs = {**ENV_PREFS, "unibird.fixture.delay": delay, **(forced if control else {})}
            (profile / "user.js").write_text(pref_lines(prefs))
            if start == 1:
                persisted = (profile / "prefs.js").read_text()
                assert 'user_pref("mail.server.server1.login_at_startup", false);' in persisted, "guard not persisted by the add-on"
                assert 'user_pref("mail.server.server1.check_new_mail", false);' in persisted, "guard not persisted by the add-on"
            since = self.mark()
            output = self.launch(binary, profile, folder / f"thunderbird-{start}.log", env, 18 if delay else 14)
            events = self.events(since)
            uni = [e for e in events if e["kind"] in ("imap", "smtp") and e["host"] == UNI]
            registered = self.times(output, "UNIBIRD_REGISTERED")
            if control:
                leaked = [e for e in uni if e["peer"] == "127.0.0.1"]
                assert leaked, f"{label}-control: without the guard the delay did not make the first line lose"
                print(f"PASS {label}-control: guard removed, registration delayed: {len(leaked)} direct connections "
                      "arrived (the race is real; the guard is what holds)", flush=True)
                continue
            self.common(output, events, f"{label}-{start}")
            assert registered, f"{label}-{start}: filter never registered"
            if delay:
                started = self.times(output, "UNIBIRD_START")[0]
                assert registered[0] - started >= 4.5, f"{label}-{start}: registration was not delayed"
                assert [t for t in self.times(output, "UNIBIRD_FILTER") if t > registered[0]], f"{label}-{start}: no later mail check"
            print(f"PASS {label}-{start}: {'registration delayed 5 s, ' if delay else 'install, '}"
                  "no direct connection of the mapped host", flush=True)

    # ----- line 4: lifecycle ----------------------------------------------------------
    def update_server(self, folder, profile, mode, fixture, prefs=None):
        # A local update server in place of the release page: the installed package names it, and
        # it offers the shipped version with one more part.
        served = folder / "updates"
        served.mkdir()
        port = available_port()
        base = f"http://127.0.0.1:{port}"
        current = json.loads(addon_entries()["manifest.json"])["version"]
        self.package(profile / f"extensions/{ADDON_ID}.xpi", mode, fixture, updates=f"{base}/updates.json")
        self.package(served / "update.xpi", mode, fixture, version=f"{current}.1", updates=f"{base}/updates.json")
        gecko = json.loads(addon_entries()["manifest.json"])["browser_specific_settings"]["gecko"]
        (served / "updates.json").write_text(json.dumps({"addons": {ADDON_ID: {"updates": [{
            "version": f"{current}.1", "update_link": f"{base}/update.xpi",
            "update_hash": "sha256:" + hashlib.sha256((served / "update.xpi").read_bytes()).hexdigest(),
            "applications": {"gecko": {"strict_min_version": gecko["strict_min_version"], "strict_max_version": gecko["strict_max_version"]}}}]}}}))
        requests = []

        class Updates(http.server.SimpleHTTPRequestHandler):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, directory=str(served), **kwargs)

            def log_message(self, *args):
                requests.append((time.time(), self.path))

        server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Updates)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        # Update checks only in these cases; plain http for the local server, and nothing fetched
        # from the add-on repository.
        (profile / "user.js").write_text(pref_lines({**ENV_PREFS, "extensions.update.enabled": True,
                                                     "extensions.checkUpdateSecurity": False,
                                                     "extensions.getAddons.cache.enabled": False,
                                                     "extensions.systemAddon.update.enabled": False, **(prefs or {})}))
        return current, requests, server

    def hold(self, binary, version, scenario):
        # "Update Now" while the old version runs: its hold keeps the mapped endpoints closed until
        # the new version's filter stands; a version that never starts, a removal meanwhile and a
        # failure inside the hold do not leave mail open or blocked for good.
        limit = 120000 if os.environ.get("UNIBIRD_HOLD_LIMIT") == "real" else 30000
        label = f"{version}-hold-{scenario}" + ("-real" if limit == 120000 else "")
        folder, profile = self.profile(label)
        twofa = {"base": f"https://{UNI}:{self.config['twofa']}", "token": self.config["secrets"]["twofa"], "id": 7}
        fixture = {"twofa": twofa, "holdLimit": limit, "holdThrows": scenario == "exception", "scenario": scenario}
        current, requests, server = self.update_server(folder, profile, "hold", fixture, {"unibird.fixture.scenario": scenario})
        env = self.home(folder)
        (self.work / "gateway-mode.json").write_text(json.dumps({"run": label}))
        Path(self.config["end_session"]).unlink(missing_ok=True)
        since = self.mark()
        probes = []

        def probe():
            # When the hold closes its dead port, the old version's port (the first one bound) refuses.
            port = int(re.search(r"UNIBIRD_DEAD (\d+)", (folder / "thunderbird.log").read_text()).group(1))
            try:
                socket.create_connection(("127.0.0.1", port), timeout=2).close()
                probes.append((port, "accepted"))
            except ConnectionRefusedError:
                probes.append((port, "refused"))
        try:
            output = self.launch(binary, profile, folder / "thunderbird.log", env, limit / 1000 + 180, done=(),
                                 triggers=[("UNIBIRD_HOLD_CLOSED", probe)])
        finally:
            server.shutdown()
        subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True)
        events = [e for e in self.events(since) if e.get("host") == UNI and e["kind"] in ("imap", "smtp")]
        records = self.records(output)
        errors = [r for r in records if "error" in r]
        assert not errors, f"{label}: {errors}"
        phases = {r["phase"]: r for r in records if "phase" in r}
        assert phases.get("postponed", {}).get("postponed"), f"{label}: the update did not wait: {phases}"
        assert [path for _, path in requests][:2] == ["/updates.json", "/update.xpi"], f"{label}: update server requests: {requests}"
        update_now = phases["updateNow"]["at"]
        held = self.times(output, "UNIBIRD_HOLD_SET")
        if scenario == "off":
            direct = [e for e in events if e["time"] >= phases["gap"]["at"] and e["peer"] == "127.0.0.1"]
            assert not held and direct, f"{label}: switched off, an update must hold nothing: {held}, {direct}"
            print(f"PASS {label}: switched off for the account: Update Now left no hold, the folder access went direct as documented", flush=True)
            return
        assert len(held) == 1 and held[0] >= update_now, f"{label}: the old version left no hold behind: {held}"
        ends = [line.split() for line in output.splitlines() if line.startswith("UNIBIRD_HOLD_RELEASED ")]
        assert len(ends) == 1, f"{label}: the hold must end exactly once: {ends}"
        released, reason = float(ends[0][1]), ends[0][2]
        # While the hold stands no connection to the mail server, direct or other: what was tried failed.
        fallbacks = self.times(output, "UNIBIRD_HOLD_ERROR")
        assert bool(fallbacks) == (scenario == "exception"), f"{label}: the hold's error path ran {len(fallbacks)} times"
        during = [e for e in events if update_now <= e["time"] < released]
        assert not during, f"{label}: connections while the hold stood: {during}"
        for phase in ["gap"] + (["beforeLimit"] if scenario == "failed" else []):
            assert phase in phases and phases[phase]["at"] < released, f"{label}: {phase} did not happen while the hold stood: {phases}"
            assert phases.get(phase + "Sent", {}).get("status", 0) != 0, f"{label}: the message of {phase} went out: {phases.get(phase + 'Sent')}"
        after = [e for e in events if e["time"] >= released]
        if scenario in ("now", "exception"):
            registered = [t for t in self.times(output, "UNIBIRD_REGISTERED") if t > update_now]
            assert reason == "announced" and registered and abs(released - registered[0]) < 1, \
                f"{label}: the hold must end when the new version's filter stands: {reason}, {released}, {registered}"
            assert phases.get("updated", {}).get("build") == f"{current}.1", f"{label}: the new version did not run: {phases.get('updated')}"
            assert after and all(e["peer"] == "127.0.0.9" for e in after), f"{label}: connections after the hold: {after}"
            # After the announcement the dead port stays bound until the limit; the timer then closes it.
            closed = self.times(output, "UNIBIRD_HOLD_CLOSED")
            assert len(closed) == 1 and closed[0] - held[0] >= limit / 1000 - 0.1 and [p for _, p in probes] == ["refused"], \
                f"{label}: the timer must close the dead port at the limit: {closed}, set {held[0]}, probes {probes}"
            outcome = (f"held {released - update_now:.1f} s until the new version's filter stood, then {len(after)} connections, all through the proxy; "
                       f"the dead port {probes[0][0]} closed by the timer {closed[0] - held[0]:.1f} s after the hold was set, then refused")
        elif scenario == "failed":
            # Ended by the timer, or by the deadline check of the first decision after the limit if the
            # timer comes later: never before the limit, and by the access after it.
            stood = released - held[0]
            assert reason in ("limit", "deadline") and stood >= limit / 1000 - 0.1, f"{label}: the hold must end at its limit: {reason}, {stood:.1f} s"
            direct = [e for e in after if e["peer"] == "127.0.0.1"]
            assert direct and phases["afterLimit"]["at"] >= released, f"{label}: mail must go again after the limit: {reason}, {released}, {phases.get('afterLimit')}, {after}"
            outcome = f"new version never started: held {stood:.1f} s (limit {limit / 1000:.0f} s, ended by {'the timer' if reason == 'limit' else 'the deadline check'}), then the folder access went direct as without the add-on"
        else:
            assert reason == "removed" and abs(released - phases["uninstalled"]["at"]) < 1, f"{label}: the hold must end with the removal: {reason}, {released}, {phases.get('uninstalled')}"
            direct = [e for e in after if e["peer"] == "127.0.0.1"]
            assert direct, f"{label}: mail must go direct after the removal: {after}"
            outcome = f"{'removed' if scenario == 'uninstall' else 'disabled'} while held: the hold ended with it ({released - update_now:.1f} s after Update Now), then the folder access went direct"
        print(f"PASS {label}: Update Now applied the update at once; while the hold stood a folder access and a message"
              + (" (and again shortly before the limit)" if scenario == "failed" else "") + " reached nothing, the message failed;"
              + (" a failure inside the hold kept it closed;" if scenario == "exception" else "") + f" {outcome}", flush=True)

    def lifecycle(self, binary, version):
        label = f"{version}-lifecycle"
        folder, profile = self.profile(label)
        twofa = {"base": f"https://{UNI}:{self.config['twofa']}", "token": self.config["secrets"]["twofa"], "id": 7}
        fixture = {"twofa": twofa}
        current, requests, server = self.update_server(folder, profile, "lifecycle", fixture)
        env = self.home(folder)
        (self.work / "gateway-mode.json").write_text(json.dumps({"run": label}))
        Path(self.config["end_session"]).unlink(missing_ok=True)
        since = self.mark()
        try:
            # First start: installed, disabled, enabled again, then the update is found and waits;
            # the add-on's test code quits Thunderbird. Second start: the update applies, then removal.
            first = self.launch(binary, profile, folder / "thunderbird-0.log", env, 240, done=())
            restarted = time.time()
            second = self.launch(binary, profile, folder / "thunderbird-1.log", env, 180, done=['"phase":"lifecycleComplete"'])
        finally:
            server.shutdown()
        subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True)
        events = self.events(since)
        output = first + second
        errors = [r for r in self.records(output) if "error" in r]
        assert not errors, f"{label}: {errors}"
        assert "UNIBIRD_HOLD_SET" not in output, f"{label}: a hold was left behind outside an update in the session"
        records = [r for r in self.records(output) if "phase" in r]
        phases = {r["phase"]: r["at"] for r in records}
        assert {"installed", "disabled", "reenabled", "enabled", "postponed", "waitingSent", "waitingLate", "updated", "restarted",
                "removed", "lifecycleComplete"} <= set(phases), phases
        # The startup safeguard stays on while the update waits and after the start that applied it.
        guards = {r["phase"]: r["guard"] for r in records if "guard" in r}
        assert set(guards) == {"postponed", "waitingLate", "restarted"} and all(v == [False, False] for v in guards.values()), \
            f"{label}: the startup safeguard must stay on: {guards}"
        builds = {r["phase"]: r["build"] for r in records if "build" in r}
        assert builds == {"installed": current, "enabled": current, "postponed": current, "waitingLate": current, "updated": f"{current}.1"}, \
            f"{label}: running code per phase: {builds}"
        waiting = next(r for r in records if r["phase"] == "postponed")
        assert waiting["postponed"] and waiting["version"] == current, f"{label}: the update did not wait for the next start: {waiting}"
        assert [path for _, path in requests][:2] == ["/updates.json", "/update.xpi"], f"{label}: update server requests: {requests}"
        # While the update waits, the running version's filter stands: nothing goes direct.
        # IMAP: every connection open while it waits, kept from before or new (Thunderbird reuses an open one).
        # The proxy's source port names a connection, and may be used again soon after: a connection ends
        # with the first close of its port after it opened.
        def ended(start):
            return min((e["time"] for e in events if e["kind"] == "imap_closed" and e["host"] == UNI
                        and e["connection"] == start["connection"] and e["time"] >= start["time"]), default=float("inf"))
        held = [e for e in events if e.get("host") == UNI and (
            (e["kind"] == "imap" and e["time"] < restarted and ended(e) > phases["postponed"])
            or (e["kind"] == "smtp" and phases["postponed"] <= e["time"] < restarted))]
        assert any(e["kind"] == "imap" and e["time"] >= phases["postponed"] for e in held) and any(e["kind"] == "smtp" for e in held), \
            f"{label}: the accesses while the update waits did not happen: {held}"
        assert all(e["peer"] == "127.0.0.9" for e in held), f"{label}: direct connection while the update waited: {held}"
        delivered = [e for e in events if e["kind"] == "message" and e["host"] == UNI and phases["postponed"] <= e["time"] < restarted]
        assert delivered and all(e["peer"] == "127.0.0.9" for e in delivered), f"{label}: the message sent while waiting: {delivered}"
        # The second start: the new version's Experiment starts 8 s late; until its filter stands
        # Thunderbird fetches nothing by itself, and from then on until connected all goes through the proxy.
        registered = min(t for t in self.times(second, "UNIBIRD_REGISTERED"))
        started_late = [line for line in second.splitlines() if line.startswith("UNIBIRD_START ")]
        assert started_late and started_late[0].endswith("delay=8000") and registered - float(started_late[0].split()[1]) >= 7.5, \
            f"{label}: the new version's filter was not registered late at the second start: {started_late}, {registered}"
        early = [e for e in events if e["kind"] in ("imap", "smtp") and e["host"] == UNI and restarted <= e["time"] < registered]
        assert not early, f"{label}: Thunderbird connected before the new version's filter stood: {early}"
        started = [e for e in events if e["kind"] in ("imap", "smtp") and e["host"] == UNI and restarted <= e["time"] < phases["updated"]]
        assert started and all(e["peer"] == "127.0.0.9" for e in started), f"{label}: connections at the start that applied the update: {started}"
        secrets = {r["phase"]: r["secrets"] for r in records if "secrets" in r}
        assert secrets == {"disabled": 1, "lifecycleComplete": 0}, f"{label}: the 2FAuth token must stay on disable and go with removal: {secrets}"
        stored = {r["phase"]: r["mapping"] for r in records if "mapping" in r}
        assert stored.get("disabled") is True and stored.get("removed") is False, \
            f"{label}: the stored mapping must survive disabling and go with removal: {stored}"
        summary = []
        # The background reports "enabled" only once connected again; the switch itself is "reenabled".
        for phase, end, peer in [("installed", "disabled", "127.0.0.9"), ("disabled", "reenabled", "127.0.0.1"),
                                 ("reenabled", "postponed", "127.0.0.9"), ("updated", "removed", "127.0.0.9"),
                                 ("removed", "lifecycleComplete", "127.0.0.1")]:
            # Every IMAP connection open in the phase, new or kept from before: Thunderbird reuses
            # an open one, and one left from an earlier phase would go on its old way.
            alive = [e for e in events if e["kind"] == "imap" and e["host"] == UNI and e["time"] < phases[end]
                     and ended(e) > phases[phase] + 0.5]
            assert alive and all(e["peer"] == peer for e in alive), (phase, alive)
            # Also every one opened in the phase, however short it lived.
            new = [e for e in events if e["kind"] == "imap" and e["host"] == UNI and phases[phase] <= e["time"] < phases[end]]
            assert all(e["peer"] == peer for e in new), (phase, new)
            summary.append(f"{phase}: IMAP {'through the proxy' if peer == '127.0.0.9' else 'DIRECT'}")
        opened = [e for e in events if e["kind"] == "imap" and e["host"] == UNI and e["time"] < phases["disabled"]]
        assert all(ended(e) <= phases["disabled"] + 0.5 for e in opened), "open IMAP connections were not closed on disable"
        print(f"PASS {label}: through the background with automatic sign-in; open IMAP closed on disable; " + "; ".join(summary)
              + f"; update found by Thunderbird's own check on the local server, it waited for the next start ({current} kept running);"
              f" while it waited: {len(held)} connections ({sorted(e['kind'] for e in held)}), all through the proxy, message delivered through the proxy;"
              f" the next start ran {builds['updated']}, its filter {registered - restarted:.0f} s after the start with none before,"
              f" {len(started)} connections until connected, all through the proxy; startup safeguard on throughout;"
              " stored mapping and 2FAuth token kept on disable, both gone after removal", flush=True)

    # ----- lines 5 to 9: product flows ------------------------------------------------
    def product(self, binary, version, mode="product", gateway=None, expect=None, source="twofa", attempt=1, release=None, race=False):
        label = f"{version}-{mode}" + ("-local" if source == "local" else "") + (f"-{expect}" if expect and expect != "connected" else "")
        label += ("-race" if race else "") + (f"-helper{release}" if release else "")
        # A changed sign-in: the stand-in's change names the run.
        label += "".join(f"-{key.replace('_', '')}" for key in ("stall", "interstitial", "init_changed") if (gateway or {}).get(key))
        self.changed_signin = next((key for key in ("stall", "interstitial", "init_changed") if (gateway or {}).get(key)), None)
        # A repeated run gets its own profile, log and name.
        label += f"-attempt{attempt}" if attempt > 1 else ""
        folder, profile = self.profile(label)
        twofa = {"base": f"https://{UNI}:{self.config['twofa']}", "token": self.config["secrets"]["twofa"], "id": 7}
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "auto" if mode == "auto" else "product", {"twofa": twofa, "expect": expect, "source": source})
        if mode == "product":
            self.foreign_package(profile / "extensions/foreign@fixture.test.xpi")
        env = self.home(folder, release=release)
        (self.work / "gateway-mode.json").write_text(json.dumps({"run": label, **(gateway or {})}))
        end = Path(self.config["end_session"])
        end.unlink(missing_ok=True)
        processes = []
        ps = lambda: processes.append(subprocess.check_output(["ps", "-eo", "args"]))
        triggers = [('"connected":"connected"', ps), ('"autoConnected":true', ps),
                    ('"sentAfterConnect":true', end.touch), ('"autoConnected":true', end.touch),
                    ('"ended":', lambda: end.unlink(missing_ok=True))]
        foreign = []
        if expect == "takeover":
            triggers = [('"autoConnected":true', ps), ('"autoConnected":true', lambda: foreign.append(self.race() if race else self.takeover()))]
        if expect == "quit":
            triggers = []
        done = ['"productComplete":true', '"autoComplete":true']
        since = self.mark()
        if expect == "quit":
            done = ['"autoConnected":true']
        output = self.launch(binary, profile, folder / "thunderbird.log", env, 240, done=done, triggers=triggers)
        if expect == "quit":
            # Thunderbird is gone; nobody asks the helper any more. The tunnel must end on its own.
            quit_at = time.time()
            assert [e for e in self.events(since) if e["kind"] == "openconnect_start"], f"{label}: no tunnel was started"

            def tunnel_alive():
                for proc in Path("/proc").iterdir():
                    try:
                        if any(arg.endswith(b"stand-ins/openconnect") for arg in (proc / "cmdline").read_bytes().split(b"\0")[:2]):
                            return True
                    except OSError:
                        continue
                return False
            assert tunnel_alive(), f"{label}: the tunnel did not survive Thunderbird at all"
            ended = []
            for attempt in range(130):
                if not tunnel_alive():
                    ended.append(time.time())
                    break
                time.sleep(1)
            assert ended, f"{label}: the tunnel outlived Thunderbird for 130 s"
            assert ended[0] - quit_at >= 60, f"{label}: ended before the grace for a restart: {ended[0] - quit_at:.0f} s"
            subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True)
            print(f"PASS {label}: Thunderbird quit with the tunnel up; the helper ended the tunnel after "
                  f"{ended[0] - quit_at:.0f} s (grace 90 s for a restart)", flush=True)
            return
        squatted = ""
        for process in foreign:
            # sudo passes the signal on to a squatter of another user.
            process.terminate()
            squatted += (process.communicate()[0] or "") if race else ""
            process.wait()
        subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True)
        end.unlink(missing_ok=True)
        events = self.events(since)
        records = self.records(output)
        # Through the foreign server (egress 127.0.0.8): counted in the take-over check itself with a helper
        # before the socket, the control; with this helper none may come.
        uni, _ = self.common(output, events, label, egress=("127.0.0.9", "127.0.0.8") if expect == "takeover" and release else ("127.0.0.9",))
        count = lambda kind: sum(e["kind"] == kind for e in events)
        assert not [e for e in events if e["kind"] == "gateway_failure"], [e for e in events if e["kind"] == "gateway_failure"]
        # Runs that reach a connection must have had the process list taken.
        assert processes or count("openconnect_start") == 0, f"{label}: the process list was never taken while connected"
        self.secrets_absent(folder, processes, label)
        if os.environ.get("UNIBIRD_SYSTEM_HELPER") and processes:
            helper = json.loads(Path(SYSTEM_MANIFEST).read_text())["path"]
            assert any(helper.encode() in snapshot for snapshot in processes), f"{label}: the helper for all users did not run"
        if release:
            used = {route for _, route in self.routes(output) if route != "0"}
            assert used and all(route.isdigit() for route in used), f"{label}: a helper before the socket was not used by its port: {used}"
        elif count("openconnect_start"):
            self.through_socket(output, env, label)
        if mode == "product":
            self.check_product(output, events, records, count, label)
        else:
            self.check_auto(output, events, records, count, label, expect, source, release, squatted if race else None)

    def adopt(self, binary, version):
        """Thunderbird quits with the tunnel up and starts again within the grace: the running session and
        its socket are taken over, and mail goes through it, without a new sign-in."""
        label = f"{version}-auto-restart"
        folder, profile = self.profile(label)
        twofa = {"base": f"https://{UNI}:{self.config['twofa']}", "token": self.config["secrets"]["twofa"], "id": 7}
        self.package(profile / f"extensions/{ADDON_ID}.xpi", "auto", {"twofa": twofa, "expect": "restart", "source": "twofa"})
        env = self.home(folder)
        (self.work / "gateway-mode.json").write_text(json.dumps({"run": label, "refuse": "none"}))
        since = self.mark()
        first = self.launch(binary, profile, folder / "thunderbird-0.log", env, 240, done=['"autoConnected":true'])
        (profile / "user.js").write_text(pref_lines({**ENV_PREFS, "unibird.fixture.restarted": True}))
        restarted = self.mark()
        second = self.launch(binary, profile, folder / "thunderbird-1.log", env, 120, done=['"autoComplete":true'])
        subprocess.run([sys.executable, ROOT / "helper/uninstall.py"], env=env, check=True, capture_output=True)
        events = self.events(since)
        self.common(first, events, f"{label}-0")
        self.common(second, events, f"{label}-1")
        assert {"adopted": True} in self.records(second), f"{label}: the running session was not taken over"
        starts = [e for e in events if e["kind"] == "openconnect_start"]
        assert len(starts) == 1, f"{label}: the restart started another tunnel: {starts}"
        before, after = self.through_socket(first, env, f"{label}-0"), self.through_socket(second, env, f"{label}-1")
        assert before == after, f"{label}: another socket after the restart: {before} {after}"
        fetched = [e for e in self.events(restarted) if e["kind"] == "imap" and e["host"] == UNI]
        assert fetched and all(e["peer"] == "127.0.0.9" for e in fetched), f"{label}: no mail through the tunnel after the restart: {fetched}"
        print(f"PASS {label}: Thunderbird quit with the tunnel up and started again; the session was taken over without a new "
              f"sign-in, mail went through the same socket ({len(fetched)} IMAP connections through the tunnel)", flush=True)

    def oldaddon(self, binary, version, release="0.1.2"):
        """The add-on of a released version with this helper, as after installing only the new helper:
        that version's own automatic sign-in run, with its helper swapped for this one."""
        tree = self.release_tree(release)
        shutil.rmtree(tree / "helper")
        shutil.copytree(ROOT / "helper", tree / "helper")
        result = subprocess.run([sys.executable, tree / "tests/thunderbird.py", "--binary", str(binary), "--only", "auto",
                                 "--work", str(self.work)], capture_output=True, text=True)
        passed = [line for line in result.stdout.splitlines() if line.startswith("PASS ")]
        shutil.rmtree(tree)
        assert result.returncode == 0 and passed, f"{version}-oldaddon: the {release} add-on failed with this helper:\n{result.stdout}\n{result.stderr[-3000:]}"
        print(f"PASS {version}-addon{release}-with-this-helper: {passed[0].split(': ', 1)[1]}", flush=True)

    def check_product(self, output, events, records, count, label):
        assert "productComplete" in output, f"{label}: product flow did not finish"
        first = next(r for r in records if "firstSend" in r)
        assert first["firstSend"].startswith("cancelled") and first["draftRetained"] and first["blockedWindows"] == 1, first
        other = next(r for r in records if "otherSend" in r)
        assert other["otherSend"] == "sent" and other["blockedWindows"] == 1, other
        for kind in ("certificate_question", "group_selected", "sso_start", "login_page", "password_accepted",
                     "otp_accepted", "token_cookie", "final_page", "auth_reply"):
            assert count(kind) == 1, (kind, count(kind))
        assert count("otp_refused") == 1, "refused code missing"
        assert [e["value"] for e in events if e["kind"] == "trust_answer"] == ["no"]
        manual = next(r["manualFillAt"] for r in records if "manualFillAt" in r)
        submitted = [e["time"] for e in events if e["kind"] in ("password_accepted", "password_refused")]
        assert all(t > manual for t in submitted), "a page was filled before the user typed: automatic sign-in was off"
        assert count("twofa_request") == 0, "2FAuth asked although automatic sign-in was off"
        starts = [e for e in events if e["kind"] == "openconnect_start"]
        assert len(starts) == 1 and starts[0]["token_ok"] and starts[0]["args_ok"], starts
        connected = next(r for r in records if "connected" in r)
        assert connected["connected"] == "connected" and connected["expires"], connected
        assert {"badge": "✓", "title": "UniBird: Connected"} in records, [r for r in records if "badge" in r]
        assert {"badgeExpired": "!"} in records, [r for r in records if "badgeExpired" in r]
        messages = [e for e in events if e["kind"] == "message" and e["host"] == UNI]
        assert len(messages) == 1 and messages[0]["peer"] == "127.0.0.9" and messages[0]["tls"], messages
        ended = next(e["time"] for e in events if e["kind"] == "openconnect_end")
        assert not [e for e in events if e["kind"] in ("imap", "smtp") and e["host"] == UNI and e["time"] > ended + 1]
        assert [t for t in self.times(output, "UNIBIRD_FILTER") if t > ended + 1], "no mail attempt after the session ended"
        assert sum(r == {"notification": True} for r in records) == 1, "not exactly one notification"
        assert any(r.get("finalState") == "expired" for r in records), records
        foreign = [line for line in output.splitlines() if "UNIBIRD_FOREIGN" in line]
        assert foreign and "refused" in foreign[0] and "No such native application" in foreign[0], foreign
        assert "answered" not in "".join(foreign), foreign
        print(f"PASS {label}: group Studierende, certificate question, three pages, token cookie, auth-reply; "
              "session token on the helper's stdin; secrets in no file, log or process list; draft kept with "
              "attachment, one notice, other account unaffected, exactly one message after connecting; session end: "
              "state, one notification, mail blocked, no reconnect; foreign extension refused", flush=True)

    def takeover(self):
        """Kills the tunnel's own SOCKS stand-in and starts a foreign one on the same port (egress 127.0.0.8)."""
        for proc in Path("/proc").iterdir():
            try:
                args = (proc / "cmdline").read_bytes().split(b"\0")[:-1]
            except OSError:
                continue
            if len(args) == 4 and args[1].endswith(b"fake_services.py"):
                port = int(args[3])
                os.kill(int(proc.name), signal.SIGKILL)
                break
        else:
            raise AssertionError("tunnel proxy stand-in not found")
        for attempt in range(100):
            with socket.socket() as probe:
                if probe.connect_ex(("127.0.0.1", port)) != 0:
                    break
            time.sleep(.05)
        process = subprocess.Popen([sys.executable, TESTS / "fake_services.py", self.work / "config.json", str(port), "127.0.0.8"],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        # The take-over counts from the moment the foreign server listens, read from the
        # kernel's socket table rather than by connecting to it.
        listen = f"0100007F:{port:04X} 00000000:0000 0A"
        for attempt in range(200):
            if listen in Path("/proc/net/tcp").read_text():
                break
            time.sleep(.05)
        else:
            raise AssertionError("the foreign SOCKS server did not start")
        self.taken = time.time()
        return process

    def race(self):
        """Another user (nobody) races for the tunnel proxy's port from before its end, on both address
        families with SO_REUSEADDR and SO_REUSEPORT, and passes what it gets on to the mail server."""
        port = next(int(args[3]) for args in self.proxy_stand_ins())
        process = subprocess.Popen(["sudo", "-n", "-u", "nobody", sys.executable, "-I", "-c", (TESTS / "squatter.py").read_text(), str(port), "socks"],
                                   cwd="/", stdout=subprocess.PIPE, text=True)
        assert process.stdout.readline().startswith("RACING"), "the squatter did not start"
        time.sleep(1)
        for pid, args in self.proxy_stand_ins(with_pid=True):
            os.kill(pid, signal.SIGKILL)
        self.taken = time.time()
        return process

    @staticmethod
    def proxy_stand_ins(with_pid=False):
        found = []
        for proc in Path("/proc").iterdir():
            try:
                args = (proc / "cmdline").read_bytes().split(b"\0")[:-1]
            except OSError:
                continue
            if len(args) == 4 and args[1].endswith(b"fake_services.py"):
                found.append((int(proc.name), args) if with_pid else args)
        assert found, "tunnel proxy stand-in not found"
        return found

    def check_auto(self, output, events, records, count, label, expect, source, release=None, squatted=None):
        assert "autoComplete" in output, f"{label}: automatic flow did not finish"
        if expect == "takeover" and not release:
            detected = next(r for r in records if "takeoverDetected" in r)
            foreign = [e for e in events if e["kind"] == "proxy" and e.get("egress") == "127.0.0.8"]
            assert not foreign, f"{label}: mail went through the foreign SOCKS server: {foreign}"
            # Exercised only if Thunderbird tried the route between the take-over and its detection.
            tried = [t for t, route in self.routes(output) if route != "0" and self.taken < t < detected["at"]]
            covering = [line for line in (squatted or "").splitlines() if line.startswith("LISTENING") and " ::1 " not in line]
            if not tried or (squatted is not None and not covering) or self.force_not_exercised:
                self.force_not_exercised = max(0, self.force_not_exercised - 1)
                raise NotExercised(f"{label}: tried {len(tried)} times after the take-over; squatter: {squatted}")
            if squatted is not None:
                # A connection it accepted carries nothing until bytes come; data is what would leak.
                assert "DATA" not in squatted and "CONNECT" not in squatted, f"{label}: the other user got data: {squatted}"
            assert detected["takeoverDetected"] != "connected" and detected["at"] - self.taken < 15, (detected, self.taken)
            print(f"PASS {label}: {'another user raced for the port from before the kill and listened (' + covering[0].split()[1] + ')' if squatted is not None else 'foreign SOCKS server on the tunnel port'}; "
                  f"{len(tried)} mail attempts through the helper's socket after it, none reached it or went direct; "
                  f"detected after {detected['at'] - self.taken:.0f} s (state {detected['takeoverDetected']})", flush=True)
            return
        if expect == "takeover":
            assert {"outdated": True} in records, f"{label}: no hint to update the helper"
            detected = next(r for r in records if "takeoverDetected" in r)
            # Until UniBird notices, mail fetched meanwhile goes through the foreign server: a documented
            # limit. One "proxy" record per connection the foreign server accepted.
            foreign = [e for e in events if e["kind"] == "proxy" and e.get("egress") == "127.0.0.8"]
            before = [e for e in foreign if e["time"] <= detected["at"]]
            after = [e for e in foreign if e["time"] > detected["at"] + 1]
            # Mail is fetched every 2 s and the status checked every 10 s, so a detection may come
            # before any fetch: then the take-over was not exercised and the run is repeated.
            if not before or self.force_not_exercised:
                self.force_not_exercised = max(0, self.force_not_exercised - 1)
                raise NotExercised(f"{label}: no connection reached the foreign SOCKS server before detection "
                                   f"(detected {detected['at'] - self.taken:.1f} s after it listened; all through it: {foreign})")
            assert not after, f"{label}: mail went through the foreign SOCKS server after detection: {after}"
            # The status check runs every 10 s; with a 30 s check this took 19 s.
            assert detected["takeoverDetected"] != "connected" and detected["at"] - self.taken < 15, (detected, self.taken)
            print(f"PASS {label}: control with the helper before the socket (its port, hint to update shown): foreign SOCKS server "
                  f"on the tunnel port detected after {detected['at'] - self.taken:.0f} s (state {detected['takeoverDetected']}); "
                  f"with mail fetched every 2 s, {len(before)} connections went through it before detection, none after", flush=True)
            return
        assert {"storedPassword": True} in records, f"{label}: the fixture password is not in the password store"
        reused = [e for e in events if e["kind"] == "otp_refused" and e["reused"]]
        assert not reused, "a code was sent twice"
        if expect == "connected":
            starts = [e for e in events if e["kind"] == "openconnect_start"]
            assert len(starts) == 2 and all(s["token_ok"] for s in starts), starts
            assert count("password_accepted") == 2 and count("otp_accepted") == 2 and count("otp_refused") == 2, events
            assert [e["value"] for e in events if e["kind"] == "trust_answer"] == ["no", "no"]
            assert {"renewed": True} in records and sum(r == {"notification": True} for r in records) == 1, records
            if source == "local":
                assert count("twofa_request") == 0 and {"secretStored": True} in records and {"secretRemoved": True} in records, records
                print(f"PASS {label}: code computed in the add-on from an otpauth address in the password store (replaced and removed there) "
                      "and accepted by the TOTP check; refused code retried once with a new code, trust answered no, ended session renewed once", flush=True)
                return
            assert count("twofa_request") >= 4 and all(e["status"] == "200" for e in events if e["kind"] == "twofa_request")
            print(f"PASS {label}: filled from the password store and 2FAuth, refused code retried once with a new code, "
                  "trust answered no, ended session renewed once", flush=True)
            return
        stopped = next(r for r in records if "stillStopped" in r)
        stopped_at = next(r["at"] for r in records if "stopped" in r)
        if self.changed_signin in ("stall", "init_changed"):
            # Ended with its own message and no window left behind, not waited out until the timeout.
            assert stopped["key"] == "error" and stopped["error"] == expect and not stopped["windowOpen"], stopped
            assert count("openconnect_start") == 0 and count("password_accepted") == 0 and count("twofa_request") == 0
            if self.changed_signin == "stall":
                stalled = next(e["time"] for e in events if e["kind"] == "login_stalled")
                assert 55 < stopped_at - stalled < 75, f"{label}: ended {stopped_at - stalled:.0f} s after the page was asked for"
                print(f"PASS {label}: the sign-in page never answered; after {stopped_at - stalled:.0f} s UniBird closed the window "
                      f"and named it (state error, {expect})", flush=True)
            else:
                assert count("login_page") == 0 and count("group_selected") == 1
                print(f"PASS {label}: the gateway named another sign-in method; UniBird opened no window and named it at once "
                      f"(state error, {expect})", flush=True)
            return
        assert stopped["stillStopped"] and stopped["windowOpen"], stopped
        assert count("openconnect_start") == 0
        if expect == "auto_code_refused":
            assert count("otp_refused") == 2 and count("otp_accepted") == 0, "not exactly two automatic codes"
            print(f"PASS {label}: two codes refused, automation stopped, window left to the user", flush=True)
        elif expect == "auto_code_refused_clock":
            assert count("otp_refused") == 2 and count("otp_accepted") == 0 and count("twofa_request") == 0
            assert {"secretStored": True} in records and {"secretRemoved": True} in records, records
            print(f"PASS {label}: wrong secret, two computed codes refused by the TOTP check, stopped with the clock hint, "
                  "window left to the user", flush=True)
        elif self.changed_signin == "interstitial":
            assert count("password_accepted") == 1 and count("twofa_request") == 0 and count("otp_accepted") + count("otp_refused") == 0
            print(f"PASS {label}: an unknown page after the password; nothing filled there, automation stopped, window left to the user", flush=True)
        else:
            assert count("password_accepted") + count("password_refused") == 0 and count("twofa_request") == 0
            assert count("login_page") == 1
            print(f"PASS {label}: changed page, nothing filled, window left to the user", flush=True)

    def secrets_absent(self, folder, processes, label):
        values = self.config["secrets"]
        # The computed-code secret is kept encrypted in the password store: never in plain text anywhere.
        everywhere = [values["password"], values["session"], values["sso"], values["totp"], values["totp"].lower()]
        for snapshot in processes:
            for value in everywhere + [values["twofa"]]:
                assert value.encode() not in snapshot, f"{label}: secret in the process list"
        for path in folder.rglob("*"):
            if not path.is_file():
                continue
            data = path.read_bytes()
            for value in everywhere:
                assert value.encode() not in data, f"{label}: secret in {path}"
            # The 2FAuth token lives encrypted in the password store; only the test package
            # carries it, as fixture input.
            if path.suffix != ".xpi":
                assert values["twofa"].encode() not in data, f"{label}: 2FAuth token in {path}"


def certificates(work):
    ca, ca_key, cert, key = work / "ca.pem", work / "ca.key", work / "fixture.pem", work / "fixture.key"
    run = lambda *args: subprocess.run(args, check=True, capture_output=True)
    run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-keyout", str(ca_key), "-out", str(ca),
        "-subj", "/CN=UniBird fixture CA", "-addext", "basicConstraints=critical,CA:TRUE")
    ext = work / "fixture.ext"
    ext.write_text(f"subjectAltName=IP:{UNI},IP:{OTHER},DNS:{UNI_NAME}\nbasicConstraints=CA:FALSE\n"
                   "keyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n")
    csr = work / "fixture.csr"
    run("openssl", "req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", str(key), "-out", str(csr), "-subj", f"/CN={UNI}")
    run("openssl", "x509", "-req", "-in", str(csr), "-CA", str(ca), "-CAkey", str(ca_key), "-CAcreateserial",
        "-out", str(cert), "-days", "1", "-extfile", str(ext))
    return ca, cert, key


MODES = ["up", "down", "exception", "nohelper", "nohelper-flatpak", "product", "auto", "auto-refused", "auto-changed", "auto-stall", "auto-interstitial", "auto-initchanged", "auto-local", "auto-local-wrong",
         "lifecycle", "hold-now", "hold-failed", "hold-uninstall", "hold-disable", "hold-exception", "hold-off", "startup", "drop", "failover", "auto-takeover", "auto-takeover-oldhelper", "auto-race", "auto-restart", "oldaddon", "auto-quit", "restart", "newaccount", "noaccount", "profiles", "allowlist", "freshhome", "addserver", "keys", "becomes", "prompt", "bypass"]


class NotExercised(AssertionError):
    """The take-over run ended before any connection went through the foreign server."""


def binaries():
    """The Thunderbird installations to test: UNIBIRD_THUNDERBIRD, paths separated like PATH, else
    thunderbird on PATH. Each must be the binary of an unpacked Thunderbird, as its directory is copied."""
    listed = os.environ.get("UNIBIRD_THUNDERBIRD")
    found = shutil.which("thunderbird")
    paths = [Path(item).resolve() for item in listed.split(os.pathsep) if item] if listed else [Path(found).resolve()] if found else []
    if not paths:
        raise SystemExit("no Thunderbird: set UNIBIRD_THUNDERBIRD or put thunderbird on PATH")
    for path in paths:
        if not (path.parent / "application.ini").is_file():
            raise SystemExit(f"{path}: not the binary of an unpacked Thunderbird (no application.ini beside it)")
    return paths


RUN_MARK = ".unibird-tests-run"


def work_directory(parent):
    """A fresh run directory, marked as the suite's own; all runs share one parent, unibird-tests,
    which must be a real directory."""
    base = Path(parent or tempfile.gettempdir()) / "unibird-tests"
    if base.is_symlink():
        raise SystemExit(f"{base} is a link; the suite removes runs there and wants a real directory")
    base.mkdir(exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="run-", dir=base))
    (work / RUN_MARK).write_text("running\n")
    return work


def finish_work(work, passed, keep=3):
    """A passed run leaves nothing; after a failed one the latest `keep` failed runs stay for inspection.
    Only directories the suite made and marked as failed are removed, never one still going."""
    if passed:
        shutil.rmtree(work)
        return
    (work / RUN_MARK).write_text("failed\n")

    def failed(path):
        mark = path / RUN_MARK
        return (re.fullmatch(r"run-[a-z0-9_]{8}", path.name) and not path.is_symlink() and path.is_dir()
                and not mark.is_symlink() and mark.is_file() and mark.read_text() == "failed\n")
    others = sorted((path for path in work.parent.iterdir() if path != work and failed(path)),
                    key=lambda path: (path / RUN_MARK).stat().st_mtime)
    for old in others[:max(0, len(others) - (keep - 1))]:
        shutil.rmtree(old)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", type=Path)
    parser.add_argument("--only", help="comma-separated: " + ",".join(MODES))
    parser.add_argument("--work", type=Path, help="where unibird-tests/ holds the runs (default: the system temp directory); "
                        "each holds copies of Thunderbird, several hundred MB; a passed run is removed, the latest three failed ones stay")
    args = parser.parse_args()
    modes = args.only.split(",") if args.only else MODES
    # On request only: needs Xvfb, openbox and ImageMagick, and writes the README's picture.
    assert set(modes) <= set(MODES) | {"screenshot"}, modes
    sources = [args.binary] if args.binary else binaries()
    work = work_directory(args.work)
    passed = False
    try:
        print(f"Artifacts: {work}", flush=True)
        ca, cert, key = certificates(work)
        config = {name: available_port() for name in ("imap", "smtp", "https", "login", "twofa", "proxy", "spare", "imap_password")}
        fixture_secrets = {name: secrets.token_urlsafe(24) for name in ("sso", "session", "password", "twofa")}
        fixture_secrets["totp"] = base64.b32encode(secrets.token_bytes(20)).decode()
        config.update(ca=str(ca), cert=str(cert), key=str(key), events=str(work / "events.jsonl"),
                      end_session=str(work / "end-session"),
                      session_hash=hashlib.sha256(fixture_secrets["session"].encode()).hexdigest())
        # The stand-ins read this file; it holds a hash of the session token, never a secret.
        (work / "config.json").write_text(json.dumps(config))
        Path(config["events"]).touch()
        config["secrets"] = fixture_secrets
        log = (work / "services.log").open("w")

        def start_services():
            process = subprocess.Popen([sys.executable, TESTS / "fake_services.py", work / "config.json"],
                                       stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT)
            process.stdin.write(json.dumps(fixture_secrets).encode() + b"\n")
            process.stdin.close()
            time.sleep(.7)
            if process.poll() is not None:
                raise RuntimeError((work / "services.log").read_text())
            return process

        services = start_services()
    except BaseException:
        finish_work(work, False)
        raise
    try:
        for index, source in enumerate(sources):
            app = work / f"app-{index}-{source.parents[1].name}"
            shutil.copytree(source.parent, app)
            (app / "distribution").mkdir(exist_ok=True)
            (app / "distribution/policies.json").write_text(json.dumps(
                {"policies": {"Certificates": {"Install": [str(ca)]}, "DisableAppUpdate": True}}))
            binary = app / "thunderbird"
            version = subprocess.check_output([binary, "--version"], stderr=subprocess.DEVNULL).decode().strip().replace(" ", "-")
            suite = Suite(work, config, services)
            for mode in modes:
                if mode in ("up", "down", "exception", "drop", "failover"):
                    suite.transport(binary, version, mode, seconds=240 if mode == "failover" else 150 if mode == "drop" else 20)
                elif mode == "nohelper":
                    suite.nohelper(binary, version)
                elif mode == "nohelper-flatpak":
                    suite.flatpak(binary, version)
                elif mode == "product":
                    suite.product(binary, version)
                elif mode == "auto":
                    suite.product(binary, version, "auto", {"refuse": "first"}, "connected")
                elif mode == "auto-refused":
                    suite.product(binary, version, "auto", {"refuse": "all"}, "auto_code_refused")
                elif mode == "auto-changed":
                    suite.product(binary, version, "auto", {"changed": True}, "auto_page_changed")
                elif mode == "auto-stall":
                    suite.product(binary, version, "auto", {"stall": True}, "login_unreachable")
                elif mode == "auto-interstitial":
                    suite.product(binary, version, "auto", {"interstitial": True}, "auto_page_changed")
                elif mode == "auto-initchanged":
                    suite.product(binary, version, "auto", {"init_changed": True}, "gateway_error")
                elif mode == "auto-local":
                    suite.product(binary, version, "auto", {"refuse": "first"}, "connected", "local")
                elif mode == "auto-quit":
                    suite.product(binary, version, "auto", {"refuse": "none"}, "quit")
                elif mode == "auto-takeover":
                    for attempt in range(1, 4):
                        try:
                            suite.product(binary, version, "auto", {"survive_proxy": True}, "takeover", attempt=attempt)
                            break
                        except NotExercised as error:
                            if attempt == 3:
                                raise
                            print(f"NOT EXERCISED {error}; running it again", flush=True)
                elif mode in ("auto-takeover-oldhelper", "auto-race"):
                    # The race three times; each repeated while Thunderbird tried nothing in the window.
                    for repetition in range(3 if mode == "auto-race" else 1):
                        for attempt in range(1, 4):
                            try:
                                suite.product(binary, version, "auto", {"survive_proxy": True}, "takeover", attempt=attempt + 3 * repetition,
                                              release="0.1.2" if mode == "auto-takeover-oldhelper" else None, race=mode == "auto-race")
                                break
                            except NotExercised as error:
                                if attempt == 3:
                                    raise
                                print(f"NOT EXERCISED {error}; running it again", flush=True)
                elif mode == "auto-restart":
                    suite.adopt(binary, version)
                elif mode == "oldaddon":
                    suite.oldaddon(binary, version)
                elif mode == "auto-local-wrong":
                    suite.product(binary, version, "auto", {"wrong_secret": True}, "auto_code_refused_clock", "local")
                elif mode == "lifecycle":
                    suite.lifecycle(binary, version)
                elif mode.startswith("hold-"):
                    suite.hold(binary, version, mode.removeprefix("hold-"))
                elif mode == "startup":
                    suite.startup(binary, version)
                elif mode == "restart":
                    suite.restart(binary, version)
                elif mode == "newaccount":
                    suite.newaccount(binary, version)
                elif mode == "keys":
                    suite.keys(binary, version)
                elif mode == "becomes":
                    suite.becomes(binary, version)
                elif mode == "allowlist":
                    suite.allowlist(binary, version)
                elif mode == "profiles":
                    suite.profiles(binary, version)
                elif mode == "noaccount":
                    suite.noaccount(binary, version)
                elif mode == "freshhome":
                    suite.freshhome(binary, version)
                elif mode == "bypass":
                    suite.bypass(binary, version)
                elif mode == "addserver":
                    suite.addserver(binary, version)
                elif mode == "prompt":
                    suite.prompt(binary, version)
                elif mode == "screenshot":
                    suite.screenshot(binary, version)
                if mode == "drop":
                    services.terminate()
                    services.wait()
                    services = start_services()
                    suite.services = services
        print("Thunderbird integration: PASS", flush=True)
        passed = True
    finally:
        services.terminate()
        services.wait()
        log.close()
        finish_work(work, passed)


if __name__ == "__main__":
    main()
