# Changelog

## 0.2.1

## 0.2.0

- Thunderbird is to block add-ons with Experiment APIs, as UniBird is one, on its release channel, announced for the next ESR in summer 2027; an add-on in its list of allowed add-ons stays usable. On the release channel the UniBird window and settings say so, with a link to the announcement, and offer to enter UniBird in that list or take it out again. Nothing is written without that click.
- `python3 install.py --allow-experiment` enters UniBird in that list in `user.js` of each Thunderbird profile named in `profiles.ini`, under `~/.thunderbird` or, as Thunderbird 153 and later make new profiles, `~/.config/thunderbird`; it keeps Thunderbird's entries and those of the profile, and leaves a `user.js` alone that sets the list itself. Without the option it writes nothing there and only says how. "Remove UniBird from the list" takes the line out of its profile, `uninstall.py` out of all.
- The hint for an outdated helper names the package ways (the .deb, a distribution's package) next to install.py, and that a helper from install.py takes precedence.
- A sign-in page that does not load within a minute now ends the sign-in with its own message, "The university's sign-in page did not load within a minute", and closes the window, in place of "Signing in" until the ten-minute limit. The message for a sign-in that could not be completed adds that the university may have changed its sign-in and that the release page says whether a newer UniBird is needed.
- README: a section on Thunderbird's block of Experiments, with sources and dates. UniBird cannot be listed on addons.thunderbird.net, which has accepted no new add-ons with Experiments since 4 December 2026.

## 0.1.5

- Thunderbird as a Snap, as Ubuntu installs it, or as a Flatpak cannot start the helper. The UniBird window now says so in the state "Helper missing" in place of pointing to the helper, and `install.py` says so when it finds such a Thunderbird.
- A package for Debian and Ubuntu, `unibird-helper_<version>_all.deb`, on the release page: `sudo apt install ./unibird-helper_<version>_all.deb` installs the helper for all users together with `openconnect` and `ocproxy`, in place of `install.py`.
- A tunnel left behind by a helper that ended hard, for example at a power cut, is ended at the next start only if the system has not been restarted since. After a restart process numbers count afresh, and the helper could end processes of yours that only had the same number.
- The mail fetch right after connecting writes a line to Thunderbird's error console: whether it was started or why not, and whether Thunderbird was offline, its server busy or a mail check still running. A connection after which no mail arrives can then be explained.

## 0.1.4

- `install.py` also names the packages for Debian and Ubuntu, and says that UniBird finds missing programs once they are installed. The UniBird window in the state "Helper missing" says that the state also means missing programs and how to find out which.
- The helper and `install.py` end processes only through a process descriptor taken before the check, so a process ID that the system gave to a new process in between is never signalled.
- The helper and `install.py` also find `openconnect` in `/usr/sbin` and `/sbin` when `PATH` has none. On Debian a desktop user's `PATH` lacks `/usr/sbin`, so `install.py` reported it missing and UniBird showed "Helper missing" although it was installed.
## 0.1.3

- Thunderbird no longer connects to the tunnel proxy's port, but to a socket of the helper that only your user can reach. The helper passes a connection on only while the tunnel's own proxy holds its port, and removes the socket at once when the proxy ends. Another program, also one of another user, that takes the port of a dead proxy no longer gets university mail. Install the new helper as well: with an older helper UniBird keeps the previous way and asks in its window to update it.
- The helper needs Python 3.9 or newer and Linux 5.3 or newer.

## 0.1.2

- Updates come from the GitHub releases: from this version on, Thunderbird installs new versions by itself. An update Thunderbird installs by itself takes effect at the next start of Thunderbird, where the startup safeguard holds; the running version stays in place until then. "Update Now" in the Add-ons Manager applies an update at once; the old version then keeps the endpoints UniBird protects closed until the new version's protection stands, at most about 120 seconds. Disabling or enabling by hand still act at once and open the known gap; see Limits in the README. Whoever has 0.1.0 or 0.1.1 installs 0.1.2 once by hand; this install takes effect at once and without the hold, so close the university folders and empty the outbox first.
- Thunderbird up to 163.
- A message whose check before sending does not answer within the time limit is held; what the check then learns about the tunnel is still applied, so state and proxy port stay in step. While a connect runs, messages are held.
- When a "No proxy for" entry holds a message, the notice names the entry as the cause and no longer offers "Connect".
- If saving or resetting the proxy port fails while disconnecting, the state shows an error instead of "Disconnected", and the next check finishes disconnecting.
- The notice of a held message follows the proxy warning when it comes or goes.
- Packaging for the helper on Arch Linux and Fedora (`packaging/`), and a description of the release steps (`docs/release.md`).

## 0.1.1

- The toolbar button shows the state as a character and tooltip.
- The settings page confirms the account choice right next to the selection and, for automatic sign-in, shows only the fields of the chosen code source.
- If the helper is missing, the button's window names the release page; the help text about the helper is easier to understand.
- An identity without an address or an outgoing server without a name no longer blocks university connections; the assignment is now saved only when it changes.
- If a check fails, only university hosts and the confirmed account's server under its current name stay blocked until a check succeeds; if that name cannot be read meanwhile while the account is switched on, every connection the filter sees waits, HTTPS to other hosts included, until it can be read again. A change reported during the filter's check is checked once more before the decision; if it is still unsettled, university hosts stay blocked. After a reported change, a university endpoint that no rule covers, or the confirmed account's server under a new name, waits until a queued check has run settled.
- An entry in Thunderbird's "No proxy for" list that covers a university endpoint is detected, read as Thunderbird reads it: a warning beside the state names the entry, open IMAP connections are closed whenever the list changes while the account is switched on, no mail is fetched and university mail is held at sending until the entry is gone, before an account is confirmed or after the confirmed one was removed also that of the protected candidates.
- When UniBird starts or is switched on again, unless the account is switched off, it closes connections to the university mail server that Thunderbird opened while it was off; in 0.1.0 such a connection could go on direct.
- "Disconnect" is offered whenever the helper reports this profile's tunnel running, also in the states Error and Confirm again.
- If the check before sending fails or does not answer within 5 seconds, the message is held with the notice, whatever the account; before, the compose window could wait without end.
- If the account cannot be used and the helper reports no tunnel of this profile, the wish to connect ends, so the helper is no longer started every 10 seconds.
- "Disconnect" shows Disconnected at once, not only after the helper has answered.
- After connecting, the first mail check may ask for a missing password; the periodic check never asks.
- Documentation in English, with German versions alongside (`README.de.md`, `docs/*.de.md`); install and uninstall messages in English, in German in a German environment.
- README: installation section with a pointer to the release page.

## 0.1.0

- Sign-in to the uniVPN in the Thunderbird window; session through a dedicated Linux helper with `openconnect` and `ocproxy`.
- Only IMAP and SMTP of the chosen university account go through the tunnel, without a direct fallback path; other accounts, browser, routes and DNS stay unchanged.
- Startup safeguard against late registration, send check with the draft preserved, notification at session end.
- Optional automatic sign-in with Thunderbird's password store, off by default. The one-time code comes from your own 2FAuth server or is computed in the add-on (RFC 6238, secret only in the password store).
- Interface in English as the base language and in German, depending on the language of Thunderbird; light and dark theme.
- Reproducible build, lint and tests against local fakes.
