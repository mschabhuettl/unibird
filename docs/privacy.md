# Privacy

Deutsch: [privacy.de.md](privacy.de.md)

UniBird has no telemetry, no analytics services and loads no scripts at runtime. It writes no logs with addresses, messages or credentials.

## What is stored locally

- In the add-on's storage: the confirmed account ID, on/off, whether you want to be connected, a random key of this profile with which the helper tells its own tunnel apart from that of another profile, and, with automatic sign-in, the address and entry number of your 2FAuth server as well as your answer to the trust question and the chosen source of the one-time code. Also a point in time one full code period after the one-time code used last, and checksums of the last 32 used codes with a random value of this installation, never the codes themselves. This way none of these codes goes out a second time, even after a restart, with a deviating server clock or after the clock was changed; UniBird no longer recognizes older ones. An expired code is of no use to anyone; the checksums serve only for recognition.
- In Thunderbird's password store, under its own entries (`chrome://unibird`): the secret for one-time codes computed in the add-on, or the access token of your 2FAuth server together with its address, depending on the chosen source; the token goes only to this address. A 2FAuth token usually reaches all entries of the server. Neither is in the add-on's storage or in the settings. UniBird does not show it again after saving, writes it into no message and no log, and does not pass it to the helper. Turning off automatic sign-in removes both, changing the source removes the entry of the old source, deleting removes the secret. Removing the enabled add-on deletes both entries, disabling does not. If a disabled add-on is removed, they remain, because its code no longer runs; therefore turn off automatic sign-in before removing. Without a primary password in Thunderbird, only the computer's user account protects the password store.
- In the Thunderbird settings: server names, mail ports and the original fetch settings of the university account.

None of this leaves the profile.

## Updates

Thunderbird asks for updates about once a day: it loads the update list `updates.json` from raw.githubusercontent.com and, when there is a new version, downloads it from the GitHub release. GitHub sees your IP address and Thunderbird's user agent; the request carries no data of the add-on or your accounts. In "Add-ons and Themes", the details of UniBird, "Allow automatic updates" set to "Off" keeps Thunderbird from installing updates by itself; it then only shows them, and the check itself goes on. A shown update installed by hand waits for the next start as well; "Update Now" in its notice applies it at once, under the hold described in Limits in the README.

## Sign-in

By default you sign in yourself on the university's pages. UniBird reads neither password nor one-time code in doing so. After sign-in it reads the gateway's token cookie, exchanges it for a session token and deletes the cookie again. The university's pages can set their own cookies; the university decides about that.

With automatic sign-in, UniBird reads the password of the university account from Thunderbird's password store and fetches the one-time code from your 2FAuth server or computes it itself (RFC 6238, WebCrypto, without network access). Password and code are only entered into the sign-in window and are stored or logged nowhere.

## Session token and helper

The session token goes in memory via native messaging and a private Unix socket to the helper and from there to the standard input of `openconnect`. It appears in no process argument, no file and no log. The output of `openconnect` is discarded; only the reported expiry time stays in memory. A memory dump of running processes could contain session data.

Thunderbird starts the helper only for `unibird@mschabhuettl.github.io` (field `allowed_extensions` of its manifest); the helper itself does not check this. Its directory is readable only by you; against other programs under the same user it is not a boundary.

UniBird leaves the account's connection security as Thunderbird has it: with SSL/TLS or STARTTLS, encryption runs from Thunderbird to the mail server and the tunnel sees only encrypted data. An account set to no connection security sends its mail unencrypted through the tunnel as well; UniBird does not prevent that.
