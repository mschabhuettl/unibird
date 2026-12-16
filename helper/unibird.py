#!/usr/bin/env -S python3 -I
# SPDX-License-Identifier: MPL-2.0
"""Per-user native host and private tunnel supervisor. No credentials on disk."""
import ctypes
import datetime
import fcntl
import grp
import json
import os
import pwd
from pathlib import Path
import re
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


def listening_sockets(port):
    """One snapshot of the sockets listening on port: inode name to address."""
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
                sockets[f"socket:[{fields[9]}]"] = address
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


def session_listens(session, started, inodes):
    """True if a listening socket among inodes belongs to a process of the tunnel's session.
    A socket's descriptor exists before it listens, so a socket seen listening is found."""
    if not inodes:
        return False
    for pid in session_members(session, started):
        try:
            if any(os.readlink(fd) in inodes for fd in Path(f"/proc/{pid}/fd").iterdir()):
                return True
        except OSError:
            continue
    return False


def end_session(session, started, leader=None):
    """SIGTERM to every member, then SIGKILL to what is left; never a foreign process."""
    for sig in (signal.SIGTERM, signal.SIGKILL):
        for pid in session_members(session, started):
            try:
                os.kill(pid, sig)
            except OSError:
                pass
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

    def status(self):
        missing = []
        if not shutil.which("openconnect"):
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
            if session_listens(self.child.pid, self.started, set(sockets)):
                self.listen_grace = 0
            elif COLLIDING & set(sockets.values()):
                running = False
                self.taken = self.listen_grace > 0
            elif self.listen_grace > time.monotonic():
                starting = True
            else:
                running = False
        if self.child is not None and not running:
            self.stop()
        ready = running and not starting
        return {"running": running, "starting": starting, "port": self.port if ready else None,
                "expires": self.expires if ready else None, "missing": missing, "taken": self.taken}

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
        command = [shutil.which("openconnect"), "--cookie-on-stdin", "--non-inter",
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
            self.record.write_text(f"{child.pid} {self.started}")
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
        child = self.child
        if child is not None:
            # The proxy may outlive its leader or ignore SIGTERM.
            end_session(child.pid, self.started, child)
            child.wait()
            self.child = None
            self.owner = None
            # Only the own record: a newer supervisor may have written its tunnel there.
            if self.record is not None and self.record.exists() and self.record.read_text() == f"{child.pid} {self.started}":
                self.record.unlink()
        self.port = self.expires = None
        return {"running": False, "starting": False, "port": None, "expires": None, "missing": []}

    def reap(self):
        if self.record is None:
            return
        try:
            text = self.record.read_text()
        except OSError:
            return
        try:
            leader, started = map(int, text.split())
        except ValueError:
            leader = None
        if leader is not None:
            stat = process_stat(leader)
            # A live leader must be the same process; a reused PID is someone else's.
            if stat is None or stat == (leader, started):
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
            return {**state, "port": None, "expires": None, "foreign": True}
        if action == "start":
            state = self.start(message["token"], owner)
            self.renewed = state["running"]
        elif action == "stop":
            state = self.stop()
        return {**state, "foreign": False}


class UnsafeDirectory(ValueError):
    pass


class Uninstalled(Exception):
    pass


def own_group(gid):
    """True for the user's private group (umask 0002 setups): the user's primary group, with
    no other member and no other known account having it as primary group. Write access for
    such a group is no risk."""
    user = pwd.getpwuid(os.getuid())
    return (gid == user.pw_gid and not [name for name in grp.getgrgid(gid).gr_mem if name != user.pw_name]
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
    return private_directory(Path.home() / ".local/state/unibird")


def serve(listener, lock, record=None):
    """lock is this supervisor's own open file of the supervisor lock. Clean-up at the start
    and at the end runs under it, so an old and a new supervisor never clean up at once."""
    tunnel = Tunnel(record)
    fcntl.flock(lock, fcntl.LOCK_EX)
    tunnel.reap()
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
    helpers = []
    for proc in Path("/proc").iterdir():
        try:
            if (proc.name.isdigit() and int(proc.name) != os.getpid() and os.readlink(proc / "cwd") == str(directory.resolve())
                    and b"unibird.py" in (proc / "cmdline").read_bytes()):
                helpers.append((int(proc.name), process_stat(proc.name)))
                os.kill(int(proc.name), signal.SIGTERM)
        except OSError:
            continue
    fcntl.flock(lock, fcntl.LOCK_UN)
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline and any(process_stat(pid) == stat for pid, stat in helpers):
        time.sleep(.1)
    fcntl.flock(lock, fcntl.LOCK_EX)
    # A tunnel whose supervisor died hard is ended by its record.
    Tunnel(directory / "tunnel").reap()
    return lock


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
