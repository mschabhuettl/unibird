# Listing auf addons.thunderbird.net

English: [atn.md](atn.md)

UniBird ist nicht auf addons.thunderbird.net (ATN) gelistet. Diese Seite enthält, was ein Listing braucht; die Einreichung selbst macht der Inhaber des Add-ons im ATN-Developer-Hub.

## Zuerst die Entscheidung: Update-Adresse

Das Manifest nennt `update_url`, und Thunderbird holt Updates von den GitHub-Releases. ATN nimmt kein Add-on mit eigener Update-Adresse an: sein Linter meldet die Regel `update-url`, und `npm run lint` lässt genau diesen einen Befund durch. Eine Kopie des Pakets 0.1.6 ohne `update_url`, geprüft mit denselben Linter-Optionen wie `npm run lint`, hat keinen Befund.

- **Auf ATN gelistet:** Das Paket für ATN hat keine `update_url`; Thunderbird holt Updates dann von ATN. Jede Fassung geht durch die Prüfung von ATN, bevor Nutzer sie bekommen. Wer ein Paket von der Release-Seite installiert hat, bekommt weiter Updates von GitHub; beide Wege müssen also dieselben Versionen tragen.
- **Nicht gelistet:** Alles bleibt, wie es ist.

Der Build macht noch kein Paket ohne `update_url`; das folgt, sobald das Listing entschieden ist.

## Texte für das Listing

- **Name:** UniBird
- **Zusammenfassung (en):** Add-on for the student mailbox of the University of Graz: university mail through the uniVPN, everything else on the computer stays as it is. UniBird does not come from the University of Graz.
- **Zusammenfassung (de):** Add-on für das Studierenden-Postfach der Uni Graz: Uni-Mail durch das uniVPN, alles andere am Computer bleibt, wie es ist. UniBird stammt nicht von der Universität Graz.
- **Beschreibung:** die README-Abschnitte "Was UniBird tut" und "Grenzen", mit dem Hinweis, dass ein Helfer für Linux nötig ist, der von der Release-Seite kommt.
- **Kategorie:** vorgeschlagen Privacy & Security, sonst die nächstliegende, die ATN anbietet
- **Plattform:** nur Linux (der Helfer startet `openconnect` und `ocproxy`).
- **Lizenz:** MPL-2.0
- **Homepage und Support:** das GitHub-Repository und seine Issues.
- **Screenshots:** `docs/images/connected.png`, `send-held.png`, `proxy-exception.png`, `helper-missing.png`, `automatic-sign-in.png`.
- **Datenschutzerklärung:** [privacy.de.md](privacy.de.md).

## Hinweise für die Prüfer

- **Experiment-API** (`addon/experiment/`): leitet nur die Verbindungen des gewählten Uni-Kontos über den Socket des Helfers, hält Uni-Mail beim Senden ohne Tunnel zurück und liest Thunderbirds Liste "Kein Proxy für". Wozu jeder Teil nötig ist: [permissions.de.md](permissions.de.md).
- **Native Messaging** (`at.unibird.vpn`): Der Helfer von der Release-Seite startet `openconnect` mit `ocproxy`; sein Socket und die Prüfungen daran: [socket.de.md](socket.de.md), [security.de.md](security.de.md).
- **Quelltext:** Das Paket entsteht aus dem getaggten Repository mit `python3 scripts/build.py`; der Build ist reproduzierbar und prüft sein eigenes Ergebnis. `scripts/package.py` stellt die gemeinsamen Konstanten und die Policy vor das Experiment-Skript, weil Thunderbird 162 sie nicht aus der Erweiterung lädt; nichts ist minifiziert.
- **Hosts:** Nur `univpn.uni-graz.at` und `login.uni-graz.at` sind feste Berechtigungen. Das optionale `https://*/*` wird nur angefragt, wenn der Nutzer die automatische Anmeldung einschaltet, und nur für den Hostnamen seines eigenen 2FAuth-Servers.
- **Testen:** Ein Prüfer ohne Uni-Konto sieht die Zustände "Konto fehlt" oder "Helfer fehlt" und das zurückgehaltene Senden; Verbinden braucht ein Studierendenkonto der Universität Graz.
