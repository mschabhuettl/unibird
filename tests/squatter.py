#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Another user racing for the tunnel proxy's port (loopback fixtures only). Tries to bind and listen on
port in a loop, on both address families, with SO_REUSEADDR and SO_REUSEPORT, from before the proxy
ends. Once it listens it reports every connection on stdout, and DATA for every connection that brought
bytes: a connection alone carries nothing, what leaks is data. "socks" relays SOCKS5 to the fixture mail
server from egress 127.0.0.8 (a squatter passing the login on), "mark" answers FOREIGN to data.
usage: squatter.py <port> socks|mark"""
import socket
import struct
import sys
import threading
import time

port, mode = int(sys.argv[1]), sys.argv[2]
ADDRESSES = [(socket.AF_INET, "127.0.0.1"), (socket.AF_INET, "0.0.0.0"), (socket.AF_INET6, "::"),
             (socket.AF_INET6, "::ffff:127.0.0.1"), (socket.AF_INET6, "::1")]


def report(*words):
    print(*words, round(time.time(), 3), flush=True)


def pipe(source, target):
    try:
        while data := source.recv(65536):
            target.sendall(data)
    except OSError:
        pass
    finally:
        for end in (source, target):
            try:
                end.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


def mark(conn):
    try:
        conn.settimeout(2)
        if data := conn.recv(100):
            report("DATA", len(data))
            conn.sendall(b"FOREIGN")
    except OSError:
        pass
    conn.close()


def socks(conn):
    try:
        head = conn.recv(2)
        if head:
            report("DATA", len(head))
        conn.recv(head[1])
        conn.sendall(b"\x05\x00")
        _, _, _, kind = conn.recv(4)
        host = conn.recv(conn.recv(1)[0]).decode() if kind == 3 else socket.inet_ntoa(conn.recv(4))
        target_port = struct.unpack(">H", conn.recv(2))[0]
        report("CONNECT", host, target_port)
        remote = socket.socket()
        remote.bind(("127.0.0.8", 0))
        remote.connect(({"mail.uni.test": "127.0.0.2"}.get(host, host), target_port))
        conn.sendall(b"\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00")
        threading.Thread(target=pipe, args=(remote, conn), daemon=True).start()
        pipe(conn, remote)
    except (OSError, IndexError, ValueError):
        conn.close()


def serve(listener, address):
    report("LISTENING", address)
    while True:
        conn, _ = listener.accept()
        report("ACCEPT", address)
        threading.Thread(target=mark if mode == "mark" else socks, args=(conn,), daemon=True).start()


report("RACING", port)
held = []
while len(held) < len(ADDRESSES):
    for family, address in ADDRESSES:
        if address in (name for name, _ in held):
            continue
        candidate = socket.socket(family)
        for option in (socket.SO_REUSEADDR, socket.SO_REUSEPORT):
            candidate.setsockopt(socket.SOL_SOCKET, option, 1)
        try:
            candidate.bind((address, port))
            candidate.listen(64)
        except OSError:
            candidate.close()
            continue
        held.append((address, candidate))
        threading.Thread(target=serve, args=(candidate, address), daemon=True).start()
    time.sleep(.001)
threading.Event().wait()
