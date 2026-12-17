# Permissions

Deutsch: [permissions.de.md](permissions.de.md)

Every requested permission is used; none is requested just in case.

| Permission | Purpose |
|---|---|
| `accountsRead` | Read IMAP accounts and identities, recognize university addresses, check the confirmed account ID before every use. |
| `compose` | `compose.onBeforeSend`: hold back an attempt to send from the university sender while the tunnel is missing. No reading of message contents, no sending by UniBird. |
| `storage` | Store account ID, on/off, connection wish and the settings of automatic sign-in locally. |
| `nativeMessaging` | Talk to the own Linux helper `at.unibird.vpn` with `status`, `start` and `stop`. |
| `cookies` | Read the token cookie `acSamlv2Token` at the gateway after sign-in and remove it afterwards. |
| `notifications` | Report once that the session has ended. |
| `alarms` | Ask the helper about the tunnel every 10 seconds while a connection is wanted, otherwise once a minute (this also keeps it alive; without a query it ends after 90 seconds), check the mail server through the tunnel every ten minutes and fetch the university account every five minutes (startup safeguard, see README). |
| `https://univpn.uni-graz.at/*` | Sign-in exchange with the gateway (init, group, auth-reply) and sign-in window. |
| `https://login.uni-graz.at/*` | Observe the sign-in window; with automatic sign-in turned on, fill in the three known pages. |
| optional `https://*/*` | Requested only when turning on automatic sign-in, and only for the host name of your own 2FAuth server (pattern without port). When turning it off or switching to another server, UniBird gives back the old access. |

## The Experiment

The Experiment `unibird` (`experiment/api.js`) contains only what no built-in interface provides:

- **Proxy channel filter** (`nsIProtocolProxyService.registerChannelFilter`): The built-in `proxy.onRequest` does not see IMAP, only SMTP. The filter must also be in place before the first mail connection; it is registered in the Experiment's `onStartup` and removed in `onShutdown`. It returns a SOCKS5 proxy on `127.0.0.1` only for host and mail ports of the chosen account, with name resolution by the proxy and without a fallback path. If the tunnel is missing, it points to a dead port. If an error occurs in the filter, this applies to the host of the chosen account and to every channel whose host cannot be read; other hosts remain unchanged, with one exception: while a check after a reported change is outstanding or has failed, the filter also blocks the confirmed account's server under its current name, and if that name cannot be read while the account is switched on, it blocks every channel it sees, HTTPS to other hosts included, until the name can be read again; while that failure lasts, this can go beyond one turn of Thunderbird's main thread. The dead port is a port that the add-on itself keeps occupied and that closes every connection immediately, so that no other program can settle there.
- **Reading endpoints**: server name and port for IMAP and SMTP; the MailExtension APIs do not provide the SMTP server of an identity.
- **Startup safeguard**: back up the fetch settings of the university server, turn them off and reset them on disabling; fetch once after connecting; close open IMAP connections on switching.
- **"No proxy for" list**: reads and observes Thunderbird's `network.proxy.no_proxies_on`, never changes it. An entry covering an endpoint of the account makes Thunderbird ignore the filter; UniBird then warns, fetches nothing and closes open IMAP connections, also when the list changes again.
- **Probe**: a connection through the tunnel to the IMAP port with TLS handshake (for SSL/TLS) and the server's IMAP greeting, a precondition for "Connected".
- **Password** (`password()`): only for automatic sign-in and only for the confirmed account, it reads the stored password from Thunderbird's password store. There is no MailExtension API for this.
- **Secrets of automatic sign-in** (`setSecret`, `secret`, `hasSecret`, `removeSecret`): stores the secret for computed codes and the 2FAuth access token, each under its own entry in the password store (`chrome://unibird`), reads, checks and deletes them. When the enabled add-on is removed, both are deleted; a disabled add-on can no longer delete anything on removal. The computation of the codes runs with WebCrypto in the add-on.

The one-time codes computed in the add-on need no additional permission.

Account selection, gateway requests, cookies, interface, send check, notifications, 2FAuth and native messaging run through built-in APIs outside the Experiment. The source code is shipped unchanged and unminified; the build script only places `university.js` and `policy.js` before the Experiment, because Thunderbird 162 rejects privileged loading from extensions.
