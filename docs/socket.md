# How the helper's socket keeps mail inside the tunnel

From version 0.1.3, Thunderbird does not connect to the port of the tunnel's SOCKS proxy (`ocproxy`) itself. It connects to a Unix socket of the helper, and the helper passes each connection on to the proxy's port on `127.0.0.1` only after the checks below. This page gives the reasoning, its assumptions and what was measured.

## Model

- Linux 5.3 or newer, Python 3.9 or newer.
- The attacker is another user on the same computer, without administrator rights. They can open any number of sockets, bind any free port on any address with `SO_REUSEADDR` and `SO_REUSEPORT`, read `/proc/net/tcp` and `/proc/net/tcp6`, and time all of this freely.
- A program running as your own user is out of scope: it can change Thunderbird, its profile or the helper directly.
- What must not happen: a byte Thunderbird sends for the university account reaches a program of the other user, or leaves the computer outside the tunnel.

## The path to the proxy, and what each check rules out

1. **The Unix socket.** It lies in `$XDG_RUNTIME_DIR/unibird`, or else in `~/.local/state/unibird`. The directory must belong to your user, must not be a link and has mode `0700`; every directory above it (and above your home directory, for the second place) must belong to root or your user and be writable by others (your private group counts as you: it carries your user's name and has no other member) only with the sticky bit, so nobody else can move it away; the socket has mode `0600` and a new random name for each tunnel. The helper also asks the kernel who connected (`SO_PEERCRED`) and takes only your user. *Rules out:* another user reaching the helper's socket, or putting a socket of their own in its place, also by renaming a directory on the way.
2. **Check (a), before connecting.** The proxy's listening socket, as the helper recorded it when the tunnel came up, is listed as listening on exactly `127.0.0.1` at the tunnel's port, is owned by your user, and is held by a process of the tunnel's session. *Rules out:* a proxy that has ended, a listener of someone else, and a listener on a wider address (`0.0.0.0`, `::`).
3. **Connecting** to `127.0.0.1` at the tunnel's port.
4. **Check (b), the other end of this connection.** In `/proc/net/tcp` and `/proc/net/tcp6`, the row whose local address is `127.0.0.1` (or `::ffff:127.0.0.1`) at the tunnel's port and whose remote address is the helper's side of the connection must be owned by your user and either have no file yet (inode 0: still in the listener's queue, so the row is in state ESTABLISHED) or be held by a process of the tunnel's session. Two reads, the second after the processes' descriptors were scanned, must both show this. *Rules out:* a socket another user bound to the port before the proxy listened that takes the connection by a TCP simultaneous open. The proxy's listener stays untouched by that, so checks (a) and (c) alone do not see it.
5. **Check (c), after connecting:** (a) again. *Rules out:* a proxy that ended during the connect.

A failed (a) or (c) closes the connection, removes the Unix socket and ends the tunnel: the proxy no longer holds its listener. Anything else that (b) does not take refuses only that connection: an other end of another user or a closed one, a connection the proxy accepted and closed meanwhile, a row of your user held by no process of the tunnel yet (the proxy accepted it but has not received its descriptor; a program of your own user is out of scope anyway), or a table that cannot be read or parsed. Refusing is enough, because (a) and (c) still hold for the next connection; ending the tunnel would let another user force a new sign-in with the second factor at will. The helper counts refusals; from three within ten minutes the UniBird window names them, so that a lasting interference does not just look like broken mail.

## Why this leaves no window for another user

- **While the proxy listens**, the kernel lets no other socket be bound that covers `127.0.0.1` at its port: not `127.0.0.1`, `0.0.0.0`, `::` or `::ffff:127.0.0.1`, with or without `SO_REUSEADDR`. `SO_REUSEPORT` joins only sockets of the same user. So no other user can listen there while (a) and (c) hold. This is a kernel test in `tests/test_helper.py` (`KernelBindTests`).
- **A socket bound before the proxy listened** (allowed with `SO_REUSEADDR` on both sides) cannot listen once the proxy does. It could still take the helper's connection by a simultaneous open, because a connecting socket needs no listen. Its row then shows the other user as owner and an inode no process of the tunnel holds, so (b) refuses it.
- **Owner and inode together.** Inode numbers come from a 32-bit counter and repeat after it wraps, so a matching inode alone could be faked by a patient attacker. A socket's owner cannot: an unprivileged user cannot give a socket to another user. A connection waiting in the proxy's queue, or accepted by it, carries the proxy's owner.
- **Rows without a file (inode 0).** A socket has inode 0 in these tables when no file refers to it: a connection still in a listener's queue, or a socket that was closed (orphan, in `FIN_WAIT1`, `FIN_WAIT2`, `CLOSING`, `LAST_ACK` or `TIME_WAIT`). A descriptor anywhere, even one being passed between processes, keeps the file and with it the inode. Such rows may show owner 0 instead of the real owner: queued connections on kernels before about 6.16, closed sockets on 6.8 and 6.1, and on 7.0 too when nothing was sent before closing. A closed socket can still hold bytes its user wrote before closing, and those would reach Thunderbird. So (b) takes a row without a file only in state `ESTABLISHED`: a queued connection always is, a closed socket never. Tests: `test_a_simultaneous_open_closed_at_once_is_refused` and `test_a_simultaneous_open_that_sends_before_closing_passes_nothing_on`.
- **The proxy ending.** The helper watches the proxy process (`pidfd`) and removes the Unix socket as soon as it exits; a connection already on its way fails (a), (b) or (c). Thunderbird then finds no socket and sends nothing.

## Measured

Kernels: 7.0 (development machine), 6.8 (Ubuntu 24.04.5, cloud image in a virtual machine) and 6.1 (Debian 12, cloud image in a virtual machine). On the two virtual machines the real `openconnect` and `ocproxy` of the distribution were installed.

- **Owner of a queued connection:** shown as your own user on 7.0, as owner 0 with inode 0 on 6.8 and 6.1; after the accept, your own user on all three.
- **Helper tests** (`python3 -m unittest tests.test_helper`), including the simultaneous open from IPv4 and from IPv6 on `::ffff:127.0.0.1`, the repeated-inode case, the closed-at-once case and the kernel bind tests: all passed on 7.0, 6.8 and 6.1.
- **Race at helper level** (`tests/race.py 300`): four clients keep connecting through the socket, another user binds the port in a loop on `127.0.0.1`, `0.0.0.0`, `::`, `::ffff:127.0.0.1` and `::1` with `SO_REUSEADDR` and `SO_REUSEPORT`, and the proxy is killed at a random moment after the first answers came through. In 300 repetitions each on 7.0, 6.8 and 6.1: about 1200 answers came through the tunnel before the kills, nothing reached the other user's program, and the other user was listening on a covering address in all 300 repetitions.
- **Closed by the other user:** closed right after taking the connection, the other end shows inode 0, owner 0 and `FIN_WAIT2` on 7.0, 6.8 and 6.1 (once `FIN_WAIT1` on 6.1). With a fake proxy reply written before closing, it shows `FIN_WAIT1` with inode 0, owner 0 on 6.8 and 6.1 and the other user's owner on 7.0; before the rule on the state, that reply reached the client on 6.8. Now both cases are refused on all three kernels (three runs each). A queued connection shows `ESTABLISHED` on all three.
- **With Thunderbird** 140.17.0esr, 162.0 and 163.0b4: every case of the suite passed on the final helper on all three, including the take-over, the race (three runs each), the restart with the tunnel up and both version mixes (this add-on with the helper of 0.1.2, the add-on of 0.1.2 with this helper); no connection reached the other user's server and none went directly. A few start-up and timing cases failed once by missing their time window, most of them while the machine was under heavy load from other work, never by a connection to the other user's server or a direct one; run again alone, they passed.

## Not covered

- Flatpak and Snap builds of Thunderbird (the helper cannot be reached from inside them).
- Containers with their own user namespace (toolbox, distrobox): directories of the host's root show another owner there, so the helper finds no safe place and university mail stays blocked.
- Another user with administrator rights, and programs of your own user.
- A primary group shared with other accounts that carries your user's name: the private group counts as you only if no other member and no listed account has it, and a directory service may not list all its accounts.
- Operating systems other than Linux.
