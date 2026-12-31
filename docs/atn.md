# Listing on addons.thunderbird.net

Deutsch: [atn.de.md](atn.de.md)

UniBird is not listed on addons.thunderbird.net (ATN). This page holds what a listing needs; the submission itself is made by the owner of the add-on in the ATN developer hub.

## Decision first: update address

The manifest names `update_url`, and Thunderbird takes updates from the GitHub releases. ATN does not accept an add-on with its own update address: its linter reports the rule `update-url`, and `npm run lint` lets exactly this one finding pass. A copy of the 0.1.6 package without `update_url`, checked with the same linter options as `npm run lint`, has no finding at all.

- **Listed on ATN:** the package for ATN has no `update_url`; Thunderbird then takes updates from ATN. Each release goes through ATN's review before users get it. A user who installed a package from the release page keeps updating from GitHub, so both ways must carry the same versions.
- **Not listed:** everything stays as it is.

The build does not yet make a package without `update_url`; that follows once listing is decided.

## Listing texts

- **Name:** UniBird
- **Summary (en):** Add-on for the student mailbox of the University of Graz: university mail through the uniVPN, everything else on the computer stays as it is. UniBird does not come from the University of Graz.
- **Summary (de):** Add-on für das Studierenden-Postfach der Uni Graz: Uni-Mail durch das uniVPN, alles andere am Computer bleibt, wie es ist. UniBird stammt nicht von der Universität Graz.
- **Description:** the README sections "What UniBird does" and "Limits", with the note that a helper program for Linux is needed and comes from the release page.
- **Category:** suggested Privacy & Security, or the closest category ATN offers
- **Platform:** Linux only (the helper runs `openconnect` and `ocproxy`).
- **License:** MPL-2.0
- **Homepage and support:** the GitHub repository and its issues.
- **Screenshots:** `docs/images/connected.png`, `send-held.png`, `proxy-exception.png`, `helper-missing.png`, `automatic-sign-in.png`.
- **Privacy policy:** [privacy.md](privacy.md).

## Notes for the reviewers

- **Experiment API** (`addon/experiment/`): routes only the connections of the chosen university account through the helper's socket, holds university mail at sending without the tunnel, and reads Thunderbird's "No proxy for" list. Why each part is needed: [permissions.md](permissions.md).
- **Native messaging** (`at.unibird.vpn`): the helper from the release page starts `openconnect` with `ocproxy`; its socket and the checks on it: [socket.md](socket.md), [security.md](security.md).
- **Source:** the package is built from the tagged repository with `python3 scripts/build.py`; the build is reproducible and checks its own result. `scripts/package.py` joins the shared constants and policy in front of the Experiment script, as Thunderbird 162 refuses to load them from the extension; nothing is minified.
- **Hosts:** only `univpn.uni-graz.at` and `login.uni-graz.at` are fixed permissions. The optional `https://*/*` is requested only when the user turns on automatic sign-in, and only for the host name of their own 2FAuth server.
- **Testing:** a reviewer without a university account sees the states "Account missing" or "Helper missing" and the held sending; connecting needs a student account of the University of Graz.
