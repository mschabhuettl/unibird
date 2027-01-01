# Acceptance at the real gateway

Deutsch: [acceptance.de.md](acceptance.de.md)

This acceptance is done by a person with their own authorized university account. The automatic tests run only against local fakes and do not replace it. Against the fakes they already cover, on every supported Thunderbird version: a message sent over SMTP through the helper's socket after connecting, and a message held while disconnected and sent once after connecting. What they cannot show is the university's own mail server and sign-in; that is what the items below are for. Note every item with its result; explicitly mark anything that was not checked as open. No passwords, codes, tokens or profiles in the report.

## Note the environment

- [ ] Distribution (Arch Linux and Fedora separately), Thunderbird version (140 ESR and current version), `openconnect --version`, ocproxy version, SHA-256 of the XPI.

## Helper

- [ ] `python3 install.py` without `sudo`; without `openconnect` or without `ocproxy` it names the missing packages. UniBird then shows "Helper missing".
- [ ] `python3 uninstall.py` removes `~/.local/lib/unibird`, `~/.local/state/unibird` and the manifest `~/.mozilla/native-messaging-hosts/at.unibird.vpn.json` and ends a running tunnel of its own. Another VPN keeps running.

## Account

- [ ] No university account: "Set up university account" opens the university's instructions.
- [ ] One university account: the address is shown, the assignment is made only after "Use this account".
- [ ] Two university accounts: no preselection. An account with a similar domain (e.g. `student.tugraz.at`) is not offered.
- [ ] Remove the chosen account: "Account missing", university mail stays blocked.

## Sign-in

- [ ] "Connect": the window shows the real sign-in page (`login.uni-graz.at`); group Studierende; password, one-time code, question "Trust this device?".
- [ ] The sign-in window does not close by itself on any page of the sign-in (it aborts on a loaded page without a readable address).
- [ ] The addresses of the sign-in pages begin with `https://login.uni-graz.at/auth/realms/UniGraz/`; otherwise automatic sign-in fills in nothing.
- [ ] After sign-in the window closes, "Connected" with a plausible session end (about 12 hours).
- [ ] Close the window during sign-in: "Sign-in was cancelled.", university mail blocked.
- [ ] `ps -eo args` during the session: no token in the arguments.

## Network path

- [ ] IMAP 993 (TLS) and SMTP 587 (STARTTLS) of the university account work. Sending with "Normal password" works.
- [ ] Private accounts and the browser keep their path: no new route (`ip route`), no changed DNS (`resolvectl status`), no tun device.
- [ ] A request to `https://email.uni-graz.at/` from Thunderbird does not go through the tunnel.
- [ ] End the tunnel (kill the ocproxy process): for at least 120 seconds, including Thunderbird's own reconnections, no direct connection to the university mail server (e.g. `ss -tnp` or a packet capture on port 993/587). Other accounts keep working.
- [ ] Standby and network change during a session: no direct path.

## Startup

- [ ] At least ten cold starts per Thunderbird version with the tunnel connected and with it disconnected: no direct connection attempt to the university mail server at startup.
- [ ] Observe a start with a restored university folder and an open compose window and note the result (not covered in the automatic tests).

## Sending and session end

- [ ] While disconnected, send a message with text and attachment from the university account: a notice appears; the window and its content stay. Send again after connecting: exactly one delivery.
- [ ] Sending from a private account: no notice, no delay.
- [ ] Let the session expire (or end the tunnel): state "Session expired", exactly one notification, no automatic reconnection.
- [ ] "Open webmail" opens `https://univpn.uni-graz.at/` in the default browser, in every state.

## Add-on lifecycle

- [ ] Disable, enable, update and remove during a session: observe open and new connections. Expected: disabled or removed means direct (documented limit), enabled means through the tunnel again; an update Thunderbird installs by itself waits for the next start, the running version stays in place until then, and after the restart everything goes through the tunnel; "Update Now" applies it at once, and until the new version's protection stands, at most about 120 s, nothing reaches the mail server.

## Automatic sign-in (checked only when it is turned on)

- [ ] Turning it on asks for access to your own 2FAuth server; the warning is visible.
- [ ] Let Thunderbird itself save the IMAP password (do not create it by hand). Automatic sign-in must then find it. In the tests the entry is created by the test.
- [ ] The page accepts the university address as user name together with the password of the IMAP account.
- [ ] Sign-in runs through visibly; the trust question is answered as set.
- [ ] Provoke an already used code (connect twice in quick succession): one further attempt with a new code, then stop.
- [ ] Turning it off deletes the access token and gives back the server access. Changing the 2FAuth address also gives back the access to the old one (add-on manager, permissions).
- [ ] A 2FAuth server with its own port (such as `:8443`) can be turned on.
- [ ] Source "Compute in the add-on": paste the secret from the setup QR code as an `otpauth://` address. Afterwards only "stored" is shown; the code is accepted at the real page and matches the authenticator app.
- [ ] The secret is not in plain text in the profile (`grep` over the profile directory for the Base32 text, no hits) and is visible as its own entry in Thunderbird's password manager.
- [ ] Replacing and deleting work; turning off automatic sign-in removes the secret.
- [ ] When turning it on, the consent is required; without the checkmark nothing is saved.
- [ ] Deliberately set the system clock off by two minutes: two codes rejected, then stop with the hint about the clock.

## Interface

- [ ] Light and dark theme legible; everything reachable by keyboard; the state is recognizable even without color.
