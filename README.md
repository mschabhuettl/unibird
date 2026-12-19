<img src="addon/icons/bird.svg" alt="UniBird icon" width="64" height="64">

# UniBird

Deutsch: [README.de.md](README.de.md)

[![Release](https://img.shields.io/github/v/release/mschabhuettl/unibird)](https://github.com/mschabhuettl/unibird/releases) [![License: MPL-2.0](https://img.shields.io/badge/license-MPL--2.0-blue)](LICENSE) ![Thunderbird 140 to 163](https://img.shields.io/badge/Thunderbird-140%20to%20163-0a84ff) ![Linux](https://img.shields.io/badge/platform-Linux-lightgrey)

**Add-on for the student mailbox of the University of Graz**

UniBird does not come from the University of Graz. It is an independent project and not an offering of the university.

In Thunderbird, UniBird sends only the connections to the university mail server through the uniVPN. Everything else on the computer stays as it is: other mail accounts, the browser, routes and DNS. As long as UniBird is running and enabled for the account, university mail fails without the tunnel and does not go out directly, except in the cases named under Limits. If UniBird is turned off, disabled or removed, it protects nothing any more; the only thing left is that the university's mail ports are closed from the outside.

## Quick start

1. From the [release page](https://github.com/mschabhuettl/unibird/releases), download the add-on `unibird-<version>.xpi` and the helper archive `unibird-helper-<version>.tar.gz`.
2. Unpack the helper archive and run `python3 install.py` in it, without `sudo` (Linux, with `openconnect` and `ocproxy`).
3. In Thunderbird, install the `.xpi` with "Install Add-on From File", choose "Use this account" in the UniBird settings and "Connect" in the UniBird button.

Later versions arrive as add-on updates in Thunderbird; an update Thunderbird installs by itself takes effect at its next start. Requirements, checks and details: [Installation](#installation).

## What UniBird does

- "Connect" in the UniBird button opens the university's sign-in page in a Thunderbird window. You sign in there yourself, with password and one-time code. In this mode UniBird neither sees nor stores either of them.
- After that, receiving (IMAP) and sending (SMTP) for the chosen university account run through a local tunnel. TLS and STARTTLS stay in place between Thunderbird and the mail server.
- The interface follows the language of Thunderbird: German with a German Thunderbird, English otherwise. The state names in this text are the English ones.
- The toolbar button shows the state as a character (✓ connected, … signing in, ! needs attention, nothing when disconnected or turned off) and as a tooltip. Its window shows the address, the state as text and symbol, the last check and the next sensible step. "Open webmail" is always there. If the helper is missing, it points to the release page.
- States: Account missing, Confirm the account again (settings), Helper missing, Disabled for this account, Disconnected, Signing in, Connected (with the end of the session), Session expired, In use by another Thunderbird profile, Error. Beside any of them except "Disabled for this account", the warning "Proxy exception: mail goes direct" (see Limits). "Connected" appears only when the helper reports a running tunnel with a port and a test access through the tunnel has reached the mail server. The helper names a port only when the tunnel's own proxy is listening on it; until then the state stays "Signing in".
- An attempt to send from the university account without a tunnel is held back. The compose window stays open with text and attachments, and a notice offers "Connect". Other accounts never wait and see no notice, except when UniBird's check before sending fails or does not answer within 5 seconds: then every message is held with the notice, as it is open whose mail it is.
- When the session ends, the state changes, a notification appears, and university mail stays blocked. Without automatic sign-in, it does not reconnect.

## Screenshots

Pictures of the English interface, with an example address (in the repository under `docs/images`).

![The UniBird window while connected: address, state, last check, end of the session and the Disconnect button](docs/images/connected.png)

Connected: the window of the UniBird button shows the address, the state and when the session ends.

![The UniBird window with the warning "Proxy exception: mail goes direct", naming the entry in Thunderbird's "No proxy for" list](docs/images/proxy-exception.png)

An entry in Thunderbird's "No proxy for" list covers the university mail server: UniBird warns and names the entry.

![The notice that holds a message: the university connection is unavailable, with the buttons Connect and Open webmail](docs/images/send-held.png)

Sending from the university account without a tunnel is held; the message stays open with text and attachments.

<img src="docs/images/helper-missing.png" alt="The UniBird window in the state Helper missing, with the button Open release page" width="340"> <img src="docs/images/automatic-sign-in.png" alt="The settings for automatic sign-in with 2FAuth as the source of the one-time code" width="340">

Left: without the helper, the window points to the release page. Right: the optional automatic sign-in in the settings, off by default.

## What UniBird does not do

- No Cisco client, no routes, no DNS, no system-wide proxy, nothing with administrator rights.
- No telemetry, no scripts loaded at runtime, no logs with personal data.
- It does not create mail accounts and does not change servers or credentials. The only change to an account: the fetch settings of the university account (see below). You confirm the assignment yourself.

## Installation

Requirements: Thunderbird 140 ESR to 163 (tested with 140.17.0esr, 162.0 and 163.0b4), Linux, Python 3, `openconnect` and `ocproxy`.

UniBird contains an Experiment and therefore declares an upper limit (`strict_max_version` 163.*). A newer Thunderbird version silently disables the add-on until an adapted version appears; the protection is then gone. In this case the fetch settings of the university account stay switched off, because UniBird can no longer restore them. According to reports on Thunderbird's planning, Experiments are expected to stop running in the monthly release channel from summer 2027, and to run only in ESR.

- Arch Linux: `openconnect` from the official repositories, `ocproxy` from the AUR.
- Fedora: `sudo dnf install openconnect ocproxy`.
- If `ocproxy` is missing, the helper uses `tunsocks` if it is installed. This path is untested: there is neither a test with `tunsocks` nor a stand-in for it.

The files are on the release page: https://github.com/mschabhuettl/unibird/releases. Download from the latest version the add-on `unibird-<version>.xpi`, the helper archive `unibird-helper-<version>.tar.gz` and `SHA256SUMS`.

1. Unpack the helper archive `unibird-helper-<version>.tar.gz` and run `python3 install.py` in it, without `sudo`. The script names missing programs with the package names for Arch Linux and Fedora. It aborts if a directory on the way from your home directory to `~/.local/lib/unibird`, `~/.local/state/unibird` or `~/.mozilla/native-messaging-hosts` is a link, does not belong to you or is writable by others, and names the directory. This also applies to the three target directories themselves if they already exist: whatever others could have put into them is not taken over. Write permission only for your own user group (usual umask 0002) is allowed, as long as nobody else is in it and no ACL can give others write permission. The helper checks its state directory in the same way on every call and reports an unsafe directory in the add-on; it runs with `python3 -I`, so it loads no modules from its own directory.
2. In Thunderbird, under "Add-ons and Themes", choose "Install Add-on From File" via the gear icon and select the file `unibird-<version>.xpi`.
3. In the UniBird settings, check the displayed university address and choose "Use this account". A single match must be confirmed; with several you pick one. With no match, "Set up university account" leads to the university's instructions.
4. In the UniBird button choose "Connect" and sign in on the university page.

From 0.1.2 on, Thunderbird updates the add-on from the release page by itself, as it does other add-ons; an update it installs by itself takes effect at the next start of Thunderbird (see Limits). Whoever has 0.1.0 or 0.1.1 installs the newest version once by hand, as in step 2: these versions do not know where updates come from. The helper is not updated with the add-on, Thunderbird shows no release notes for an update, and the add-on does not notice an outdated helper: when a release changes the helper, its notes on the release page say so, and `python3 install.py` from the new helper archive replaces it.

`sha256sum -c SHA256SUMS` checks the packages.

On Windows and macOS there is no helper; UniBird shows "Helper missing" there, and "Open webmail" remains usable. Thunderbird as a Flatpak or Snap needs its own native messaging connection and is not supported.

## Signing in automatically (optional, off)

In the settings, "Sign in automatically" can be turned on. **With it, password and second factor are on the same device; two-factor sign-in then no longer protects against a taken-over computer.** A primary password in Thunderbird is recommended (Settings, Privacy & Security). When turning it on, you confirm this warning once.

- The password comes from Thunderbird's password store for the chosen account. UniBird does not store it itself.
- There are two sources for the one-time code. **2FAuth server:** a server that you run yourself. Address and entry number are kept in the add-on's local storage, the personal access token together with the server address in Thunderbird's password store; UniBird sends it only to this address. A 2FAuth token usually applies to all entries of the server, not just the university entry: whoever has it can retrieve all your one-time codes. If possible, create a separate account on the server for this. When you turn it on, Thunderbird asks for access to exactly this server. **Compute in the add-on:** You enter the secret once, as Base32 or as the whole `otpauth://` address from the setup QR code (6 or 8 digits, SHA1, SHA256 or SHA512, time step 1 to 300 seconds). It is kept only in Thunderbird's password store and afterwards is shown only as "stored", with replace and delete. UniBird computes the code according to RFC 6238 with WebCrypto, without a third-party library and without network access.
- UniBird fills in the three known pages in a visible window and answers "Trust this device?" as you have set it (default: No).
- A code is used only once, also across a restart: UniBird remembers only a point in time one full code period later and salted checksums of the last 32 codes, never the codes themselves. If a code is rejected, UniBird waits for the next one and tries exactly once more. For computed codes, UniBird then points to the computer's clock, because a wrong clock is the most common cause. After that, on a rejected password, a recurring trust question or an unknown page, UniBird stops immediately and leaves the window to you.
- When the session ends, UniBird signs in again, at most twice in a row, as long as no session has lasted half an hour and you have not acted yourself.

## Limits

- **If UniBird is turned off for the account, or the add-on is disabled or removed, Thunderbird connects directly again.** On disabling, UniBird closes open IMAP connections; new ones then go out directly. Measured: after disabling and after removing, new IMAP connections went directly; after enabling again and after an update, they went through the tunnel again. When UniBird starts, also after enabling or an update, and the account is not switched off, it closes the open IMAP connections to the university mail server, as their earlier route is unknown; Thunderbird then opens them again through the tunnel. This interrupts running IMAP work, also that of another account on the same server with another port. The same happens at every change of the "No proxy for" list while the account is switched on.
- **An entry in Thunderbird's list "No proxy for" (Settings, General, Network & Disk Space, Settings…) that covers the university mail server, by its name, a domain ending such as `uni-graz.at`, or name and port, makes Thunderbird connect to it directly; it ignores every add-on's proxy decision for such a host.** UniBird cannot prevent that connection. It reads the list following Thunderbird's own rules, counting doubtful forms as a match, and detects such an entry at start and whenever the list changes; a list it cannot read counts as one. While the account is switched on, it then shows the warning "Proxy exception: mail goes direct" beside the state, with the entry and where to remove it; a running tunnel of this profile can still be ended. While the account is switched on, UniBird closes open IMAP connections whenever the list changes, so also when an entry goes, does not fetch mail while the entry stands, no longer shows "Connected" from the moment it has detected the entry, and holds university mail at sending, before an account is confirmed or after the confirmed one was removed also that of the protected candidates. UniBird does not change the list itself. Once the entry is removed, the warning goes within moments, without a restart.
- **The rule applies per server, not per account.** It covers the server name and mail ports of the chosen account. Another account on the same server and port also goes through the tunnel. HTTPS to the same server is not affected.
- **After a change to the mail accounts or their servers, UniBird checks again on Thunderbird's next turn; until then, a connection to the university mail server outside the known server and ports waits, as does one to the confirmed account's server under a new name.** Normally that is a moment. If Thunderbird cannot run the check (an error in Thunderbird itself), such connections stay blocked until it can. If a check fails, they stay blocked until one succeeds; if the confirmed account's server name cannot be read meanwhile while the account is switched on, every connection the add-on's filter sees waits, HTTPS to other hosts included, until the name can be read again.
- **The helper runs only on Linux.**
- **One tunnel per user, and it belongs to the Thunderbird profile that started it.** Another profile of the same user gets neither its port nor can it end or extend it; it shows "In use by another Thunderbird profile" and keeps its university mail blocked until the tunnel ends. The helper recognizes the profile by a random key in the add-on storage. A copy of a profile carries the same key and therefore counts as the same profile; whoever copies a profile removes UniBird in the copy and installs it again.
- A university account is an IMAP account on the university's mail server (`email.uni-graz.at`) with an address `@edu.uni-graz.at`. Another mailbox that only carries the university address as a sender is not one. Before an account is confirmed, UniBird already blocks all university accounts it finds; the selection shows address, account name and server. Only servers on this list go through the tunnel. The confirmation applies to the account's endpoints (server, port and connection security: none, STARTTLS or SSL/TLS). Another identity on the same outgoing server, or a removed one, does not change this. If an endpoint is added or one changes, even only in the connection security, UniBird immediately blocks it as well, also across restarts, until the account is confirmed again in the settings; the popup and the selection say so. If the server moves off the list, the account can only be turned off. Every outgoing server of the confirmed account on the university mail server goes through the tunnel, also that of an identity with a different sender address. If the university address sends through another outgoing server, that one continues to go out directly, without a block and without holding back at send time; the selection names it. An identity of another account that sends through the university mail server follows the endpoints of the confirmed account: through the tunnel on one of its ports, directly on another port. An account that is only just being set up does not yet exist for UniBird: the sign-in check of the setup wizard connects to the server before the account is created, and therefore goes out directly, unless an existing rule already covers server and port. If no account is confirmed yet, UniBird blocks the new account as soon as it is created. If another one is already confirmed, the endpoints of the confirmed one apply to the new account (see above: through the tunnel on one of its ports, directly on another).
- Startup safeguard: UniBird turns off "Check for new messages at startup" and the regular fetch for the university account, remembers the previous values and fetches by itself as soon as the protection is in place. This way the protection holds even when Thunderbird starts the extension later than its own fetches. On disabling and removing, UniBird restores the old values; on an update it does not. An update that Thunderbird finds and installs by itself waits for the next start of Thunderbird and is applied there, where this safeguard holds; until then the running version and its protection stay in place. Measured on 140.17.0esr, 162.0 and 163.0b4 with an update found by Thunderbird's own check: while it waited, a folder fetch and a message sent via Thunderbird's SMTP sending went through the tunnel; after the restart the new version ran, and nothing went directly. **"Update Now"** in the add-on's notice in "Add-ons and Themes" applies the waiting update at once; a newer version installed by hand from a file while UniBird runs waits like an update, with the same notice. For the moment between the end of the old version and the start of the new one, the old version leaves a hold behind: the endpoints UniBird protects stay closed until the new version's protection stands, at most about 120 seconds (measured: 120.0 s on Thunderbird 162 and 163, 120.0 to 123.5 s on 140, whose timers at times ran late on the test machine). Measured on 140.17.0esr, 162.0 and 163.0b4: without delay the hand-over took 0.06 to 0.15 seconds (a one-off measurement, three runs each); with the start of the new version artificially delayed by 8 seconds, a folder fetch and a message sent in this time reached nothing (the message failed), and afterwards everything went through the tunnel; an error forced inside the hold kept it closed. If the new version does not start within 120 seconds, the hold ends and university mail goes directly, as without the add-on; removing or disabling UniBird meanwhile ends it at once, with the same effect. There is no hold while UniBird is switched off for the account. **Not covered:** disabling or enabling UniBird by hand acts at once, and what Thunderbird does in this moment goes out directly; close the university folders and empty the outbox first. Not covered is everything that Thunderbird does before the extension starts without these settings: the last selected university folder that Thunderbird shows again by itself at startup, a folder you open by hand, and unsent messages that go out when switching to online mode. As soon as the extension is running, these also go only through the tunnel. The startup protection is measured only without a window (headless), where Thunderbird does not show a folder again; whether, with a window, the extension starts before the restored folder is shown has not been checked. Whoever wants to be sure selects a folder of another account before quitting.
- "Disconnect" ends only the tunnel that the helper started. If UniBird does not ask for 90 seconds (Thunderbird closed, add-on disabled or removed), the helper ends the tunnel itself. The period allows a restart of Thunderbird without signing in again. If the helper itself dies, even abruptly, the tunnel ends with it. If the tunnel is no longer running at the next start of Thunderbird, UniBird shows "Disconnected", without a notification; even with automatic sign-in it signs in again only after "Connect".
- **The local proxy port is an access into the university network for every program of every user of this computer** as long as the tunnel runs: connections over the loopback interface check no user. It cannot be restricted to the mail server: `ocproxy -L` with fixed targets would need its own SOCKS front end with credentials per session in the helper, so that Thunderbird keeps the server name for TLS. That is too large for this version and remains a known limit. On a computer with other users, use UniBird only with care.
- The tunnel counts as running only as long as its own proxy listens on its port; UniBird checks this every 10 seconds. The helper passes the port to `ocproxy` through the environment, not through the command line of `openconnect`, which everyone can read. It stays visible in the command line of `ocproxy` once that is running, and, like every listening port, in `/proc/net/tcp`. If another program occupies the port before the proxy, the helper never names it: it ends the tunnel at the next check, and UniBird reports the port in use. If nobody is listening on the port after 30 seconds, it ends the tunnel as well. **If the proxy dies and another program, even one of another user, takes its port, university mail goes through that program until the next check, and from there without VPN to the mail server.** If the account uses SSL/TLS or STARTTLS, TLS to the mail server stays intact, so the program sees no contents, but it sees connection data; with the connection security "none" it can also read the contents, the password included. Measured with mail fetched every two seconds: noticed after 4 to 8 seconds; in the test runs 4 to 8 connections went through the foreign program beforehand, none afterwards. On noticing, UniBird closes the connections to the inbox. A send that is already running through the foreign program, for example with a large attachment, cannot be aborted by Thunderbird: it offers no interface for this, and `closeCachedConnections` sends only `QUIT`, which in the middle of a transfer would end up in the message text. This send therefore continues until its end; the time limit above does not apply to it, and new connections are blocked from the moment of noticing.
- If another program is already listening on the chosen port at `127.0.0.1`, on a wildcard address or its IPv4 form under IPv6 when the tunnel starts, the start ends with "Port in use". A program that listens only on IPv6 at `::` looks the same to the helper and also ends the start, although it would not block the port. The next attempt takes a new port.

## Removal

1. In UniBird choose "Disconnect".
2. If you use automatic sign-in: turn it off first in the UniBird settings; this deletes the secret and the 2FAuth token immediately. Then remove the add-on in Thunderbird while it is enabled. It restores the fetch settings of the university account and deletes its stored account assignment (`extensions.unibird.mapping`) and its `chrome://unibird` entries in the password store (secret or 2FAuth token of the automatic sign-in). Whoever undoes the removal in the add-on manager confirms the university account again afterwards and sets up automatic sign-in again; until then UniBird blocks all university accounts. Mail accounts and messages are kept.
3. After that, `python3 uninstall.py` from the helper archive first removes the manifest and the helper, so that no new start is possible, then ends running helpers together with their tunnel and waits for them, also for a helper that Thunderbird has only just started, also ends a tunnel left behind by a crashed helper, and removes `~/.local/lib/unibird`, `~/.local/state/unibird` and `~/.mozilla/native-messaging-hosts/at.unibird.vpn.json`. If `~/.local/state/unibird` is not a directory of its own (a link, for example), it is left untouched and the script names it.

Merely disabling leaves the `chrome://unibird` entries in place. If a disabled add-on is removed, its code no longer runs: the account assignment (`extensions.unibird.mapping`) and the `chrome://unibird` entries then remain; the fetch settings were already restored by disabling. The entries can be deleted by hand in Thunderbird's password manager.

## Development and testing

Requires Node.js 22 or newer, Python 3.11 or newer, OpenSSL and `certutil` (NSS). The helper itself uses only the Python standard library.

```sh
npm ci --ignore-scripts
nice -n 19 npm run check             # unit tests, lint, build; passes in a fresh clone
nice -n 19 npm run test:thunderbird  # integration tests, serial, about 40 minutes
```

The integration tests run against local fakes: gateway, sign-in pages, 2FAuth, IMAP and SMTP servers on loopback addresses, and stand-ins for `openconnect` and `ocproxy`. They contact no service of the university. The suite tests the Thunderbird installations listed in `UNIBIRD_THUNDERBIRD` (paths to the `thunderbird` binary of unpacked installations, separated by `:`), otherwise `thunderbird` from `PATH`; `--binary` selects a single one, `--only` single cases, `--work` where `unibird-tests/` holds the runs (default: the system's temporary directory, several hundred MB each). A passed run removes its directory; of the failed ones the latest three stay.

`python3 scripts/build.py` produces `dist/unibird-<version>.xpi`, `dist/unibird-helper-<version>.tar.gz` and `dist/SHA256SUMS`, byte-identical for the same sources and the same Python and zlib version (verified by two builds in a row on the same machine).

[Privacy](docs/privacy.md) · [Permissions](docs/permissions.md) · [Security contact](docs/security.md) · [Acceptance at the real gateway](docs/acceptance.md) · [Changelog](CHANGELOG.md)

License: MPL-2.0, see [LICENSE](LICENSE).
