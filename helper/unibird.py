#!/usr/bin/env -S python3 -I
# SPDX-License-Identifier: MPL-2.0
"""Per-user native host and private tunnel supervisor. No credentials on disk."""
import collections
import configparser
import ctypes
import datetime
import fcntl
import grp
import json
import os
import pwd
from pathlib import Path
import re
import secrets
import select
import shlex
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import threading
import time

GATEWAY = "univpn.uni-graz.at"
LIMIT = 65536
# The add-on asks for the status every 10 s while it wants a connection. Without a request
# from that profile for 90 s the tunnel ends: Thunderbird closed, add-on disabled or
# removed. The grace lets a restarted Thunderbird adopt the running session.
LEASE = 90
# Time for openconnect to set up the tunnel and for the proxy to bind its port.
GRACE = 30
TICK = 5


# Listening addresses that keep a proxy from binding 127.0.0.1: itself, the wildcards and
# their IPv4-mapped forms. A v6-only "::" looks like the dual-stack one here; it ends a start
# as taken although it would not block the bind (closed, and the next start takes a new port).
COLLIDING = {"0100007F", "00000000", "0" * 32, "0000000000000000FFFF00000100007F", "0000000000000000FFFF000000000000"}


def openconnect():
    """Debian puts openconnect into /usr/sbin, which a desktop user's PATH does not have."""
    return shutil.which("openconnect") or shutil.which("openconnect", path="/usr/sbin:/sbin")


def listening_sockets(port):
    """One snapshot of the sockets listening on port: inode name to address and owner."""
    sockets = {}
    for table in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            lines = Path(table).read_text().splitlines()[1:]
        except OSError:
            continue
        for line in lines:
            fields = line.split()
            address, number = fields[1].rsplit(":", 1)
            if fields[3] == "0A" and int(number, 16) == port:
                sockets[f"socket:[{fields[9]}]"] = address, int(fields[7])
    return sockets


def session_members(session, started):
    """PIDs of the tunnel's session: openconnect leads it, and its --script-tun child runs in
    a process group of its own within it. Start times rule out a reused session id."""
    members = []
    for proc in Path("/proc").iterdir():
        if proc.name.isdigit():
            stat = process_stat(proc.name)
            if stat and stat[0] == session and stat[1] >= started:
                members.append(int(proc.name))
    return members


def session_holder(session, started, inodes):
    """PID and inode name of a process of the tunnel's session that holds a listening socket among
    inodes, or None. A socket's descriptor exists before it listens, so a socket seen listening is found."""
    if not inodes:
        return None
    for pid in session_members(session, started):
        try:
            descriptors = list(Path(f"/proc/{pid}/fd").iterdir())
        except OSError:
            continue
        for fd in descriptors:
            # A descriptor closed meanwhile does not hide the others.
            try:
                inode = os.readlink(fd)
            except OSError:
                continue
            if inode in inodes:
                return pid, inode
    return None


def session_listens(session, started, inodes):
    """True if a listening socket among inodes belongs to a process of the tunnel's session."""
    return session_holder(session, started, inodes) is not None


# 127.0.0.1 as /proc/net/tcp writes it; the IPv6 table writes 32 digits, its IPv4-mapped form here.
LOOPBACK = "0100007F"
LOOPBACKS = {LOOPBACK, "0000000000000000FFFF00000100007F"}


def peer_sockets(port, local):
    """Inode number and owner of the sockets at the other end of a loopback connection from local to
    port: the rows with local address 127.0.0.1:port and remote 127.0.0.1:local, in either table. The
    owner is the user that made the socket; a connection a listener accepts, or still holds in its
    queue, is its listener's. A row without a file (inode 0) is a queued connection only while it is
    established, or in SYN_RECV when the listener's queue was full as the handshake ended; a closed socket
    (an orphan in FIN_WAIT, CLOSING, LAST_ACK or TIME_WAIT) shows inode 0 too, may hold bytes its user wrote
    before closing, and shows owner 0 on some kernels: its inode reads "-".
    A set: a table read while it changes may show a row twice. A table that
    cannot be read, or a row that cannot be parsed, raises; only a missing IPv6 table (IPv6 switched
    off, so no such socket can exist) is skipped."""
    found = set()
    for table in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            lines = Path(table).read_text().splitlines()[1:]
        except FileNotFoundError:
            if table.endswith("6"):
                continue
            raise
        for line in lines:
            fields = line.split()
            (near, near_port), (far, far_port) = (field.rsplit(":", 1) for field in fields[1:3])
            if near in LOOPBACKS and far in LOOPBACKS and int(near_port, 16) == port and int(far_port, 16) == local:
                found.add((fields[9] if fields[9] != "0" or fields[3] in ("01", "03") else "-", int(fields[7])))
    return found
# A socket path the add-on takes into a file URL unchanged: at most the 103 bytes Thunderbird's network
# address holds for a Unix socket, without characters a URL would read differently.
SOCKET_PATH = re.compile(r"/[A-Za-z0-9._/-]{1,102}")


def copy(source, target):
    """Copies one direction until it ends and passes the end on; a reset ends both directions."""
    try:
        while data := source.recv(65536):
            target.sendall(data)
        target.shutdown(socket.SHUT_WR)
    except OSError:
        for end in (source, target):
            try:
                end.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


class Relay:
    """The tunnel proxy's SOCKS port behind a Unix socket only this user can reach; Thunderbird never
    addresses the TCP port. A connection is passed on only if the tunnel's own proxy holds the
    listener on 127.0.0.1 before and after the connect to it, and the connection's other end is that
    listener's: while a socket listens there, no other socket covering 127.0.0.1 can be bound or
    listen, SO_REUSEADDR or not, and SO_REUSEPORT joins only sockets of the same user. A socket bound
    before the listen can still take the connect by a simultaneous open, with the listener untouched;
    the check of the other end, by its owner and its inode, refuses it. A check that finds a socket of
    someone else closes and removes the Unix socket."""

    def __init__(self, path, port, session, started, pid, inode):
        self.path, self.port, self.session, self.started, self.inode = path, port, session, started, inode
        self.closed = False
        # When connections were refused because their other end could not be told: shown in the status.
        self.refusals = collections.deque(maxlen=1000)
        self.guard = threading.Lock()
        # The proxy's end is seen at once through its process descriptor, not at the next status.
        self.pidfd = os.pidfd_open(pid)
        self.wake = os.pipe()
        try:
            # The PID may have been reused before the descriptor was taken: it must still hold the listener.
            if not (self.owned() and inode in (os.readlink(fd) for fd in Path(f"/proc/{pid}/fd").iterdir())):
                raise OSError("proxy_ended")
            self.listener = socket.socket(socket.AF_UNIX)
            try:
                self.listener.bind(str(path))
                os.chmod(path, 0o600)
                # A full backlog refuses a non-blocking connect at once instead of making it wait.
                self.listener.listen(socket.SOMAXCONN)
                threading.Thread(target=self.accept, daemon=True).start()
                threading.Thread(target=self.watch, daemon=True).start()
            except BaseException:
                path.unlink(missing_ok=True)
                try:
                    self.listener.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                self.listener.close()
                raise
        except BaseException:
            for fd in (self.pidfd, *self.wake):
                os.close(fd)
            raise

    def owned(self):
        # The owner as well: an inode number may repeat once its counter wraps.
        try:
            listener = listening_sockets(self.port).get(self.inode)
        except (ValueError, IndexError):
            # A row that cannot be parsed tells nothing: as not owned.
            return False
        return listener == (LOOPBACK, os.getuid()) and session_listens(self.session, self.started, {self.inode})

    def peer(self, local):
        """Whether the other end of the connection from local is the listener's: "own" if not yet taken
        from its queue (no inode, established) or held by the proxy; None for anything else (a socket of
        another user, a closed one, a connection still being set up or one the proxy accepted and closed
        meanwhile). Waits at most half a second for the row."""
        try:
            return self.judge(local)
        except (OSError, ValueError, IndexError):
            # A table that cannot be read or parsed tells nothing: this connection is refused.
            return None

    def judge(self, local):
        deadline = time.monotonic() + .5
        while not (rows := peer_sockets(self.port, local)) and time.monotonic() < deadline:
            time.sleep(.005)

        def own(rows):
            # The owner first: inode numbers repeat once their counter wraps, a socket's owner cannot be
            # faked. A queued connection (inode 0) shows owner 0 on kernels before 6.16 or so.
            inodes = {inode for inode, _ in rows}
            return (bool(rows) and all(row[1] == os.getuid() or row == ("0", 0) for row in rows)
                    and (inodes == {"0"} or (len(inodes) == 1 and session_listens(self.session, self.started, {f"socket:[{next(iter(inodes))}]"}))))
        # Two reads, the second after the descriptor scan, must each show the own end: a table that
        # changes while it is read cannot make a foreign row pass.
        if own(rows) and own(peer_sockets(self.port, local)):
            return "own"
        # Anything else refuses only this connection, a socket of another user too: checks (a) and (c)
        # still hold for the next one, and closing the relay would let another user end the tunnel.
        return None

    def watch(self):
        # poll, not select: the helper may have descriptors above 1024.
        waiter = select.poll()
        for fd in (self.pidfd, self.wake[0]):
            waiter.register(fd, select.POLLIN)
        waiter.poll()
        self.close()
        for fd in (self.pidfd, *self.wake):
            os.close(fd)

    def accept(self):
        while True:
            try:
                conn, _ = self.listener.accept()
            except OSError:
                return
            threading.Thread(target=self.forward, args=(conn,), daemon=True).start()

    def forward(self, conn):
        upstream = socket.socket()
        try:
            # Only this user, besides the private directory.
            if struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1] != os.getuid():
                return
            if not self.owned():
                self.close()
                return
            upstream.settimeout(10)
            try:
                upstream.connect(("127.0.0.1", self.port))
            except OSError:
                if not self.owned():
                    self.close()
                return
            peer = self.peer(upstream.getsockname()[1]) if self.owned() else "lost"
            if peer != "own":
                if peer == "lost":
                    self.close()
                else:
                    with self.guard:
                        self.refusals.append(time.monotonic())
                return
            upstream.settimeout(None)
            back = threading.Thread(target=copy, args=(upstream, conn), daemon=True)
            back.start()
            copy(conn, upstream)
            back.join()
        except OSError:
            pass
        finally:
            upstream.close()
            conn.close()

    def close(self):
        # Whole under the guard: the watcher closes the wake pipe only after the first close is through.
        with self.guard:
            if self.closed:
                return
            self.closed = True
            self.path.unlink(missing_ok=True)
            # A shutdown wakes the accepting thread; a close alone would not.
            try:
                self.listener.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self.listener.close()
            os.write(self.wake[1], b"x")


def signal_checked(pid, sig, check):
    """Sends sig only if check(pid) holds for the process a pidfd holds since before the check.
    Should it end after the check and its id go to a new process, the signal reaches nobody.
    Returns what check returned when the signal went out, else None."""
    try:
        pidfd = os.pidfd_open(pid)
    except OSError:
        return None
    try:
        found = check(pid)
        if found:
            signal.pidfd_send_signal(pidfd, sig)
            return found
    except OSError:
        pass
    finally:
        os.close(pidfd)
    return None


def end_session(session, started, leader=None):
    """SIGTERM to every member, then SIGKILL to what is left; never a foreign process."""
    def member(pid):
        stat = process_stat(pid)
        return stat and stat[0] == session and stat[1] >= started
    for sig in (signal.SIGTERM, signal.SIGKILL):
        for pid in session_members(session, started):
            signal_checked(pid, sig, member)
        if sig == signal.SIGTERM:
            if leader is not None:
                try:
                    leader.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    pass
            else:
                time.sleep(1)



def validate(message):
    if not isinstance(message, dict):
        raise ValueError("invalid_message")
    action = message.get("action")
    # Every request names the Thunderbird profile it comes from by a random key.
    owner = message.get("owner")
    if not (isinstance(owner, str) and re.fullmatch(r"[0-9a-f]{32}", owner)):
        raise ValueError("invalid_message")
    if action in ("status", "stop") and set(message) == {"action", "owner"}:
        return message
    if action == "start" and set(message) == {"action", "token", "owner"}:
        token = message["token"]
        if isinstance(token, str) and 1 <= len(token) <= 16384 and all(32 < ord(c) < 127 for c in token):
            return message
    raise ValueError("invalid_message")


def read_exact(stream, size):
    data = b""
    while len(data) < size:
        part = stream.read(size - len(data))
        if not part:
            raise EOFError
        data += part
    return data


def read_message(stream):
    size = struct.unpack("=I", read_exact(stream, 4))[0]
    if size > LIMIT:
        raise ValueError("invalid_message")
    return json.loads(read_exact(stream, size))


def write_message(stream, message):
    data = json.dumps(message, separators=(",", ":")).encode()
    stream.write(struct.pack("=I", len(data)) + data)
    stream.flush()


PR_SET_PDEATHSIG = 1
libc = ctypes.CDLL(None, use_errno=True)


def end_with_parent():
    """Runs in the tunnel's child before exec: if the supervisor dies, even by SIGKILL, the
    kernel sends openconnect SIGTERM, and openconnect ends its proxy."""
    libc.prctl(PR_SET_PDEATHSIG, signal.SIGTERM, 0, 0, 0)


def boot_id():
    """Names this boot of the system."""
    return Path("/proc/sys/kernel/random/boot_id").read_text().strip()


def process_stat(pid):
    """Session id and start time of a process, or None if it does not run."""
    try:
        fields = Path(f"/proc/{pid}/stat").read_text().rpartition(")")[2].split()
    except OSError:
        return None
    return int(fields[3]), int(fields[19])


class Tunnel:
    def __init__(self, record=None):
        # The record names the tunnel's session (leader PID and start time), so a tunnel
        # left behind by a supervisor that died hard is ended at the next start.
        self.record = record
        self.child = None
        self.started = 0
        self.port = None
        self.expires = None
        self.listen_grace = 0
        # The profile that started the tunnel: only it gets the port, keeps the lease or stops it.
        self.owner = None
        self.renewed = False
        # Set when the last start ended because another process held the reserved port.
        self.taken = False
        # The Unix socket in front of the proxy, made once the proxy listens.
        self.relay = None

    def status(self):
        missing = []
        if not openconnect():
            missing.append("openconnect")
        if not (shutil.which("ocproxy") or shutil.which("tunsocks")):
            missing.append("ocproxy")
        running = self.child is not None and self.child.poll() is None
        # The port counts only while the tunnel's own proxy listens on it; a dead proxy and
        # a foreign listener in its place mean no tunnel. Until the proxy first listens the
        # tunnel is starting: running, but without a port, so nothing is sent to whatever
        # else may hold that port meanwhile.
        # A foreign listener on the proxy's address ends a start at once: the own proxy can no
        # longer bind the port. Both are decided from one snapshot: a proxy that binds between
        # two readings would count as foreign.
        starting = False
        if running:
            sockets = listening_sockets(self.port)
            holder = session_holder(self.child.pid, self.started, set(sockets))
            if holder is not None:
                self.listen_grace = 0
                # A relay that closed, by a failed check or the proxy's end, ends the tunnel.
                if self.relay is not None and self.relay.closed:
                    running = False
                elif self.relay is None:
                    self.open_relay(*holder)
            elif COLLIDING & {address for address, _ in sockets.values()}:
                running = False
                self.taken = self.listen_grace > 0
            elif self.listen_grace > time.monotonic():
                starting = True
            else:
                running = False
        if self.child is not None and not running:
            self.stop()
        ready = running and not starting
        # The port stays for add-ons before the Unix socket; a ready tunnel without a socket has path
        # None, which blocks.
        # Connections refused in the last ten minutes because their other end could not be told: many of
        # them may be another program at work, which the add-on then names.
        refused = 0
        if ready and self.relay is not None:
            with self.relay.guard:
                refused = sum(time.monotonic() - at < 600 for at in self.relay.refusals)
        return {"running": running, "starting": starting, "port": self.port if ready else None,
                "path": str(self.relay.path) if ready and self.relay is not None else None, "refused": refused,
                "expires": self.expires if ready else None, "missing": missing, "taken": self.taken}

    def open_relay(self, pid, inode):
        """A Unix socket under a new random name for this tunnel; on any failure none, tried again at the next status."""
        try:
            path = socket_directory() / f"tun-{secrets.token_hex(8)}.sock"
            # Also no "." or ".." segments or double slashes: a file URL would read them differently.
            if not SOCKET_PATH.fullmatch(str(path)) or os.path.normpath(path) != str(path) or "//" in str(path):
                raise OSError("socket_path")
            self.relay = Relay(path, self.port, self.child.pid, self.started, pid, inode)
        # Whatever fails, no socket, and the supervisor goes on (a Python before 3.9 has no pidfd_open).
        except Exception:
            self.relay = None

    def consume_output(self, child):
        # Only a parsed timestamp is retained. Arbitrary child output is discarded.
        for raw in iter(child.stdout.readline, b""):
            line = raw.decode("utf-8", "replace")
            match = re.search(r"Session authentication will expire at (.+)", line)
            if match and self.child is child:
                try:
                    dt = datetime.datetime.strptime(match[1].strip(), "%a %b %d %H:%M:%S %Y")
                    self.expires = int(dt.timestamp() * 1000)
                except ValueError:
                    pass
        child.stdout.close()

    def start(self, token, owner=None):
        state = self.status()
        if state["running"] or state["missing"]:
            return state
        proxy = shutil.which("ocproxy") or shutil.which("tunsocks")
        self.taken = False
        with socket.socket() as reservation:
            reservation.bind(("127.0.0.1", 0))
            self.port = reservation.getsockname()[1]
        # Both supported script-tun proxies accept a local SOCKS port with -D. openconnect runs
        # the script with /bin/sh; the port comes from the environment, which only this user
        # can read, and so stays out of openconnect's world-readable command line.
        script = shlex.quote(proxy) + ' -D "$UNIBIRD_PORT"'
        command = [openconnect(), "--cookie-on-stdin", "--non-inter",
                   "--useragent", "AnyConnect Linux_64 4.10.07061", "--script-tun",
                   "--script", script, GATEWAY]
        env = dict(os.environ, LC_ALL="C", UNIBIRD_PORT=str(self.port))
        self.child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.STDOUT, start_new_session=True, env=env,
                                      preexec_fn=end_with_parent)
        child = self.child
        self.owner = owner
        self.started = process_stat(child.pid)[1]
        if self.record is not None:
            self.record.write_text(f"{child.pid} {self.started} {boot_id()}")
        # The proxy binds its port after openconnect has set up the tunnel.
        self.listen_grace = time.monotonic() + GRACE
        threading.Thread(target=self.consume_output, args=(child,), daemon=True).start()
        try:
            child.stdin.write(token.encode() + b"\n")
            child.stdin.close()
        except BrokenPipeError:
            self.stop()
        return self.status()

    def stop(self):
        if self.relay is not None:
            self.relay.close()
            self.relay = None
        child = self.child
        if child is not None:
            # The proxy may outlive its leader or ignore SIGTERM.
            end_session(child.pid, self.started, child)
            child.wait()
            self.child = None
            self.owner = None
            # Only the own record: a newer supervisor may have written its tunnel there.
            if self.record is not None and self.record.exists() and self.record.read_text() == f"{child.pid} {self.started} {boot_id()}":
                self.record.unlink()
        self.port = self.expires = None
        return {"running": False, "starting": False, "port": None, "path": None, "expires": None, "missing": []}

    def reap(self):
        if self.record is None:
            return
        try:
            text = self.record.read_text()
        except OSError:
            return
        try:
            leader, started, *boot = text.split()
            leader, started = int(leader), int(started)
        except ValueError:
            leader = None
        if leader is not None and boot in ([], [boot_id()]):
            stat = process_stat(leader)
            # A live leader must be the same process; a reused PID is someone else's. A leader gone
            # counts only in the boot that wrote the record: after a reboot ids and start times count
            # afresh, and its id may lead another session. A record without the boot, written before
            # 0.1.5, only with its leader alive.
            if stat == (leader, started) or (stat is None and boot):
                end_session(leader, started)
        # Only the examined record: a new supervisor may have recorded its tunnel meanwhile.
        try:
            if self.record.read_text() == text:
                self.record.unlink()
        except OSError:
            pass

    def dispatch(self, message):
        validate(message)
        owner, action = message["owner"], message["action"]
        state = self.status()
        foreign = state["running"] and owner != self.owner
        self.renewed = state["running"] and not foreign
        if foreign:
            # Another profile's tunnel: neither its port nor a way to end or replace it.
            return {**state, "port": None, "path": None, "refused": 0, "expires": None, "foreign": True}
        if action == "start":
            state = self.start(message["token"], owner)
            self.renewed = state["running"]
        elif action == "stop":
            state = self.stop()
        return {**state, "foreign": False}


class UnsafeDirectory(ValueError):
    pass


# Thunderbird is to block Experiment add-ons on its release channel unless they are in this list.
# install.py --allow-experiment enters UniBird in user.js of each profile, beside Thunderbird's own
# entries and any the profile has; uninstall.py takes its line out again.
ALLOWED = re.compile(r'\s*user_pref\s*\(\s*(["\'])extensions\.experiments\.allowed\1\s*,\s*(["\'])(.*?)\2\s*\)\s*;')
ALLOWED_MARK = " // UniBird: install.py --allow-experiment"
THUNDERBIRD_ALLOWED = ("tbpro-add-on@thunderbird.net", "owl@beonex.com")
ADDON_ID = "unibird@mschabhuettl.github.io"


def thunderbird_profiles():
    """The profile directories in Thunderbird's profiles.ini, under ~/.thunderbird and, from 153 on, ~/.config/thunderbird."""
    config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    found = []
    for base in (Path.home() / ".thunderbird", config / "thunderbird"):
        profiles = configparser.RawConfigParser()
        try:
            profiles.read(base / "profiles.ini", encoding="utf-8")
        except (configparser.Error, UnicodeDecodeError):
            continue
        for section in profiles.sections():
            if not profiles.has_option(section, "Path"):
                continue
            path = profiles.get(section, "Path")
            directory = base / path if profiles.get(section, "IsRelative", fallback="1") == "1" else Path(path)
            if directory.is_dir() and directory not in found:
                found.append(directory)
    return found


def own_lines(profile):
    """The lines of the profile's user.js without UniBird's; None when the rest names the list anywhere,
    on one line or spread over several: it is then the profile's own setting."""
    lines = (profile / "user.js").read_text().splitlines(keepends=True) if (profile / "user.js").exists() else []
    kept = [line for line in lines if not line.rstrip().endswith(ALLOWED_MARK)]
    return None if re.search(r'(["\'])extensions\.experiments\.allowed\1', "".join(kept)) else kept


def allow_experiment(profile):
    """Enters UniBird in the profile's list of allowed Experiment add-ons; False when the profile's own line sets it."""
    kept = own_lines(profile)
    if kept is None:
        return False
    ids = list(THUNDERBIRD_ALLOWED)
    prefs = (profile / "prefs.js").read_text(errors="replace") if (profile / "prefs.js").exists() else ""
    for match in map(ALLOWED.match, prefs.splitlines()):
        ids += [item.strip() for item in match.group(3).split(",")] if match else []
    ids = [item for item in dict.fromkeys(ids) if item and item != ADDON_ID] + [ADDON_ID]
    if kept and not kept[-1].endswith("\n"):
        kept[-1] += "\n"
    (profile / "user.js").write_text("".join(kept) + f'user_pref("extensions.experiments.allowed", "{",".join(ids)}");{ALLOWED_MARK}\n')
    return True


def withdraw_experiment(profile):
    """Takes UniBird's line out of the profile's user.js; True when there was one."""
    if not (profile / "user.js").exists():
        return False
    lines = (profile / "user.js").read_text().splitlines(keepends=True)
    kept = [line for line in lines if not line.rstrip().endswith(ALLOWED_MARK)]
    if kept != lines:
        (profile / "user.js").write_text("".join(kept))
    return kept != lines


class Uninstalled(Exception):
    pass


def own_group(gid):
    """True for the user's private group (umask 0002 setups): the user's primary group, named as
    the user, with no other member and no other known account having it as primary group. Write
    access for such a group is no risk. The name rules out a shared primary group such as "users"
    from a directory service, whose other accounts getpwall may not list."""
    user = pwd.getpwuid(os.getuid())
    return (gid == user.pw_gid and grp.getgrgid(gid).gr_name == user.pw_name and not [name for name in grp.getgrgid(gid).gr_mem if name != user.pw_name]
            and not [entry for entry in pwd.getpwall() if entry.pw_gid == gid and entry.pw_uid != user.pw_uid])


def has_acl(directory):
    try:
        return "system.posix_acl_access" in os.listxattr(directory, follow_symlinks=False)
    except OSError:
        return False


def private_directory(path, create=True):
    """Creates path below HOME for this user only; with create False it only checks it. Refuses it when a directory on the way,
    or path itself, could be written by someone else: a link, something other than a
    directory, another owner, or write access for others. The private group counts as the
    user, unless an ACL may give others write access through the group bits. path itself
    must already be private if it exists: what others could have put there is not used.
    Each step is checked before the next one is created, so nothing is made through a link."""
    home = Path.home()
    # HOME itself may be a link: its mode and ACL are read where it lies.
    directory = home.resolve()
    for part in (None, *path.relative_to(home).parts):
        if part is not None:
            directory = directory / part
            try:
                if create:
                    directory.mkdir(mode=0o700)
            except FileExistsError:
                pass
        # Below HOME nothing may be a link.
        info = directory.lstat()
        writable = info.st_mode & (0o002 if own_group(info.st_gid) and not has_acl(directory) else 0o022)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or writable:
            raise UnsafeDirectory(str(directory))
    if create:
        path.chmod(0o700)
    return path


def state_directory():
    # Above HOME as well: a directory there others may write to would let them move HOME away.
    if (loose := loose_ancestor(Path.home())) is not None:
        raise UnsafeDirectory(str(loose))
    return private_directory(Path.home() / ".local/state/unibird")


def loose_ancestor(path):
    """A directory or link on the way to path that someone else could rename or replace, or None.
    The way is walked as the kernel resolves it, through every link: each directory passed must
    belong to root or this user and be writable by others (the private group counting as the user,
    as in private_directory) only with the sticky bit; each link must belong to root or this user."""
    def loose(directory):
        info = os.lstat(directory)
        writable = info.st_mode & (0o002 if own_group(info.st_gid) and not has_acl(directory) else 0o022)
        return info.st_uid not in (0, os.getuid()) or bool(writable and not info.st_mode & stat.S_ISVTX)
    path = Path(path) if os.path.isabs(path) else Path.cwd() / path
    current, todo, links = Path("/"), list(path.parts[1:]), 0
    try:
        while todo:
            if loose(current):
                return current
            name = todo.pop(0)
            if name == "..":
                current = current.parent
                continue
            entry = current / name
            try:
                info = os.lstat(entry)
            except FileNotFoundError:
                if not todo:
                    return None
                raise
            if not stat.S_ISLNK(info.st_mode):
                current = entry
                continue
            links += 1
            if info.st_uid not in (0, os.getuid()) or links > 40:
                return entry
            target = Path(os.readlink(entry))
            if target.is_absolute():
                current, todo = Path("/"), [*target.parts[1:], *todo]
            else:
                todo = [*target.parts, *todo]
    except OSError:
        return current
    return None


def socket_directory():
    """unibird in XDG_RUNTIME_DIR, when that is a directory of this user's alone that nobody else can
    move away, else the state directory. The unibird directory must be this user's, not a link, and
    closed to others."""
    runtime = os.environ.get("XDG_RUNTIME_DIR", "")
    try:
        info = os.lstat(runtime) if os.path.isabs(runtime) else None
    except OSError:
        info = None
    if (info is None or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077
            or loose_ancestor(runtime) is not None):
        return state_directory()
    directory = Path(runtime) / "unibird"
    try:
        directory.mkdir(mode=0o700)
    except FileExistsError:
        pass
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise UnsafeDirectory(str(directory))
    return directory


def clean_sockets():
    """Removes the Unix sockets of supervisors that ended hard: nobody listens on them any more."""
    for find in (state_directory, socket_directory):
        try:
            for path in find().glob("tun-*.sock"):
                path.unlink(missing_ok=True)
        except (OSError, UnsafeDirectory):
            pass


def serve(listener, lock, record=None):
    """lock is this supervisor's own open file of the supervisor lock. Clean-up at the start
    and at the end runs under it, so an old and a new supervisor never clean up at once."""
    tunnel = Tunnel(record)
    fcntl.flock(lock, fcntl.LOCK_EX)
    tunnel.reap()
    clean_sockets()
    fcntl.flock(lock, fcntl.LOCK_UN)
    signal.signal(signal.SIGTERM, lambda _signum, _frame: sys.exit(0))
    listener.settimeout(TICK)
    last = time.monotonic()
    try:
        while True:
            # Checked on every round: requests of other profiles may come faster than the tick.
            if time.monotonic() - last > LEASE:
                break
            try:
                conn, _ = listener.accept()
            except socket.timeout:
                if not tunnel.status()["running"]:
                    break
                continue
            with conn:
                conn.settimeout(5)
                with conn.makefile("rwb", buffering=0) as stream:
                    tunnel.renewed = False
                    try:
                        result = tunnel.dispatch(read_message(stream))
                    except (ValueError, EOFError, OSError):
                        result = {"error": "invalid_message"}
                    # Only the profile that owns the tunnel keeps its lease.
                    if tunnel.renewed:
                        last = time.monotonic()
                    try:
                        write_message(stream, result)
                    except OSError:
                        pass
    finally:
        # No new supervisor starts before this one has ended its tunnel. The socket closes
        # first: no request waits on a supervisor that will not answer.
        fcntl.flock(lock, fcntl.LOCK_EX)
        listener.close()
        tunnel.stop()
        fcntl.flock(lock, fcntl.LOCK_UN)
        lock.close()


def shutdown(directory):
    """For uninstalling: ends every supervisor and its tunnel and returns the held lock, under
    which nobody reaches or starts a supervisor. The socket goes first, so no request reaches
    a supervisor afterwards; every helper process working in the directory is asked to end.
    A supervisor ends its tunnel under the lock, so the lock is released while they end."""
    lock = open(directory / "supervisor.lock", "a+b")
    fcntl.flock(lock, fcntl.LOCK_EX)
    (directory / "control.sock").unlink(missing_ok=True)
    here = str(directory.resolve())
    def helper_here(pid):
        proc = Path(f"/proc/{pid}")
        if os.readlink(proc / "cwd") == here and b"unibird.py" in (proc / "cmdline").read_bytes():
            return process_stat(pid)
        return None
    helpers = []
    for proc in Path("/proc").iterdir():
        if proc.name.isdigit() and int(proc.name) != os.getpid():
            stat = signal_checked(int(proc.name), signal.SIGTERM, helper_here)
            if stat:
                helpers.append((int(proc.name), stat))
    fcntl.flock(lock, fcntl.LOCK_UN)
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline and any(process_stat(pid) == stat for pid, stat in helpers):
        time.sleep(.1)
    fcntl.flock(lock, fcntl.LOCK_EX)
    # A tunnel whose supervisor died hard is ended by its record.
    Tunnel(directory / "tunnel").reap()
    return lock


def runs_file(pid, installed):
    """Whether the process runs the file installed with a Python interpreter; an editor or pager
    that has the file open does not count."""
    args = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
    script = next((arg for arg in args[1:] if not arg.startswith(b"-")), None)
    return pid != os.getpid() and script == installed and Path(os.fsdecode(args[0])).name.startswith("python")


def installed_helpers(installed):
    found = []
    for proc in Path("/proc").iterdir():
        try:
            if proc.name.isdigit() and runs_file(int(proc.name), installed):
                found.append(int(proc.name))
        except OSError:
            continue
    return found


def end_installed(installed):
    """Asks every process still running the installed file to end."""
    for pid in installed_helpers(installed):
        signal_checked(pid, signal.SIGTERM, lambda pid: runs_file(pid, installed))


def request(message):
    # A supervisor that is just exiting may take a connection and close it unanswered; the
    # next attempt reaches a new one.
    try:
        return request_once(message)
    except (EOFError, ConnectionResetError, BrokenPipeError):
        return request_once(message)


def request_once(message):
    # An uninstalled helper creates nothing, not even the state directory.
    if not Path(__file__).exists():
        raise Uninstalled
    directory = state_directory()
    # A relative socket name avoids the 108-byte limit of Unix socket paths.
    os.chdir(directory)
    address = "control.sock"
    lock = open(directory / "supervisor.lock", "a+b")
    fcntl.flock(lock, fcntl.LOCK_EX)
    conn = socket.socket(socket.AF_UNIX)
    conn.settimeout(10)
    try:
        # The uninstaller removes the helper before it takes the lock: a helper launched just
        # before reaches no supervisor and starts none.
        if not Path(__file__).exists():
            raise Uninstalled
        conn.connect(address)
    except (FileNotFoundError, ConnectionRefusedError):
        Path(address).unlink(missing_ok=True)
        listener = socket.socket(socket.AF_UNIX)
        listener.bind(address)
        os.chmod(address, 0o600)
        listener.listen(4)
        # The listener is ready before the lock is released, avoiding duplicate daemons.
        pid = os.fork()
        if pid == 0:
            conn.close()
            os.setsid()
            with open(os.devnull, "r+b", buffering=0) as null:
                for fd in (0, 1, 2):
                    os.dup2(null.fileno(), fd)
            # The supervisor locks through a file of its own; the inherited one stays the
            # requester's, which releases it once connected.
            own = open(directory / "supervisor.lock", "a+b")
            lock.close()
            serve(listener, own, directory / "tunnel")
            os._exit(0)
        listener.close()
        conn.connect(address)
    finally:
        fcntl.flock(lock, fcntl.LOCK_UN)
        lock.close()
    with conn, conn.makefile("rwb", buffering=0) as stream:
        write_message(stream, message)
        return read_message(stream)


def main():
    os.umask(0o077)
    try:
        if not Path(__file__).exists():
            raise Uninstalled
        message = validate(read_message(sys.stdin.buffer))
        result = request(message)
    except UnsafeDirectory:
        result = {"error": "unsafe_directory"}
    except Uninstalled:
        result = {"error": "uninstalled"}
    except (ValueError, EOFError, OSError):
        result = {"error": "invalid_message" if Path(__file__).exists() else "uninstalled"}
    write_message(sys.stdout.buffer, result)


if __name__ == "__main__":
    main()
