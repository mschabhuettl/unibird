# Abnahme am echten Gateway

English: [acceptance.md](acceptance.md)

Diese Abnahme macht eine Person mit eigenem, berechtigtem Uni-Konto. Die automatischen Tests laufen nur gegen lokale Fälschungen und ersetzen sie nicht. Gegen die Fälschungen decken sie auf jeder unterstützten Thunderbird-Version bereits ab: eine per SMTP über den Socket des Helfers gesendete Nachricht nach dem Verbinden und eine getrennt zurückgehaltene Nachricht, die nach dem Verbinden genau einmal gesendet wird. Was sie nicht zeigen können, sind der Mailserver und die Anmeldung der Uni selbst; dafür sind die Punkte unten da. Jeden Punkt mit Ergebnis notieren; was nicht geprüft wurde, ausdrücklich als offen markieren. Keine Kennwörter, Codes, Tokens oder Profile in den Bericht.

## Umgebung notieren

- [ ] Distribution (Arch Linux und Fedora getrennt), Thunderbird-Version (140 ESR und aktuelle Version), `openconnect --version`, ocproxy-Version, SHA-256 der XPI.

## Helfer

- [ ] `python3 install.py` ohne `sudo`; ohne `openconnect` bzw. ohne `ocproxy` nennt es die fehlenden Pakete. In UniBird steht dann „Helfer fehlt“.
- [ ] `python3 uninstall.py` entfernt `~/.local/lib/unibird`, `~/.local/state/unibird` und das Manifest `~/.mozilla/native-messaging-hosts/at.unibird.vpn.json` und beendet einen laufenden eigenen Tunnel. Ein anderes VPN läuft weiter.

## Konto

- [ ] Kein Uni-Konto: „Uni-Konto einrichten“ öffnet die Anleitung der Universität.
- [ ] Ein Uni-Konto: Adresse wird angezeigt, Zuordnung erst nach „Dieses Konto verwenden“.
- [ ] Zwei Uni-Konten: keine Vorauswahl. Ein Konto mit ähnlicher Domain (z. B. `student.tugraz.at`) wird nicht angeboten.
- [ ] Gewähltes Konto entfernen: „Konto fehlt“, Uni-Mail bleibt gesperrt.

## Anmeldung

- [ ] „Verbinden“: Das Fenster zeigt die echte Anmeldeseite (`login.uni-graz.at`); Gruppe Studierende; Kennwort, Einmalcode, Frage „Diesem Gerät vertrauen?“.
- [ ] Das Anmeldefenster schließt sich auf keiner Seite der Anmeldung von selbst (es bricht bei einer geladenen Seite ohne lesbare Adresse ab).
- [ ] Die Adressen der Anmeldeseiten beginnen mit `https://login.uni-graz.at/auth/realms/UniGraz/`; sonst füllt die automatische Anmeldung nichts aus.
- [ ] Nach der Anmeldung schließt sich das Fenster, „Verbunden“ mit plausiblem Sitzungsende (etwa 12 Stunden).
- [ ] Fenster während der Anmeldung schließen: „Die Anmeldung wurde abgebrochen.“, Uni-Mail gesperrt.
- [ ] `ps -eo args` während der Sitzung: kein Token in den Argumenten.

## Netzweg

- [ ] IMAP 993 (TLS) und SMTP 587 (STARTTLS) des Uni-Kontos funktionieren. Senden mit „Passwort, normal“ geht.
- [ ] Private Konten und der Browser behalten ihren Weg: keine neue Route (`ip route`), kein geändertes DNS (`resolvectl status`), kein tun-Gerät.
- [ ] Ein Aufruf von `https://email.uni-graz.at/` aus Thunderbird geht nicht durch den Tunnel.
- [ ] Tunnel beenden (ocproxy-Prozess beenden): mindestens 120 Sekunden lang einschließlich Thunderbirds eigener Wiederverbindungen keine direkte Verbindung zum Uni-Mailserver (z. B. `ss -tnp` oder Paketmitschnitt auf Port 993/587). Andere Konten arbeiten weiter.
- [ ] Standby und Netzwechsel während einer Sitzung: kein direkter Weg.

## Start

- [ ] Je Thunderbird-Version mindestens zehn Kaltstarts mit verbundenem und mit getrenntem Tunnel: kein direkter Verbindungsversuch zum Uni-Mailserver beim Start.
- [ ] Start mit wiederhergestelltem Uni-Ordner und offenem Verfassenfenster beobachten und das Ergebnis notieren (in den automatischen Tests nicht abgedeckt).

## Versand und Sitzungsende

- [ ] Getrennt eine Nachricht mit Text und Anhang vom Uni-Konto senden: ein Hinweis, Fenster und Inhalt bleiben. Nach dem Verbinden erneut senden: genau eine Zustellung.
- [ ] Senden von einem privaten Konto: kein Hinweis, keine Verzögerung.
- [ ] Sitzung ablaufen lassen (oder Tunnel beenden): Zustand „Sitzung abgelaufen“, genau eine Benachrichtigung, keine automatische Neuverbindung.
- [ ] „Webmail öffnen“ öffnet `https://univpn.uni-graz.at/` im Standardbrowser, in jedem Zustand.

## Add-on-Lebenszyklus

- [ ] Deaktivieren, Aktivieren, Aktualisieren und Entfernen während einer Sitzung: offene und neue Verbindungen beobachten. Erwartet: deaktiviert oder entfernt heißt direkt (dokumentierte Grenze), aktiviert wieder durch den Tunnel; ein Update, das Thunderbird selbst installiert, wartet auf den nächsten Start, bis dahin bleibt die laufende Version, und nach dem Neustart geht alles durch den Tunnel; sofortiges Aktualisieren spielt es gleich ein, und bis der Schutz der neuen Version steht, höchstens etwa 120 s, erreicht nichts den Mailserver.

## Automatische Anmeldung (nur wenn eingeschaltet geprüft)

- [ ] Einschalten fragt nach dem Zugriff auf den eigenen 2FAuth-Server; die Warnung ist sichtbar.
- [ ] Das IMAP-Kennwort von Thunderbird selbst speichern lassen (nicht von Hand anlegen). Danach muss die automatische Anmeldung es finden. In den Tests wird der Eintrag vom Test angelegt.
- [ ] Die Seite akzeptiert die Uni-Adresse als Benutzername zusammen mit dem Kennwort des IMAP-Kontos.
- [ ] Anmeldung läuft sichtbar durch; Vertrauensfrage wird wie eingestellt beantwortet.
- [ ] Einen bereits benutzten Code provozieren (zweimal kurz hintereinander verbinden): ein weiterer Versuch mit neuem Code, dann Halt.
- [ ] Ausschalten löscht das Zugriffstoken und gibt den Serverzugriff zurück. Auch ein Wechsel der 2FAuth-Adresse gibt den Zugriff auf die alte zurück (Add-on-Verwaltung, Berechtigungen).
- [ ] 2FAuth-Server mit eigenem Port (etwa `:8443`) lässt sich einschalten.
- [ ] Quelle „Im Add-on berechnen“: Geheimnis aus dem Einrichtungs-QR-Code als `otpauth://`-Adresse einfügen. Danach steht nur noch „hinterlegt“ da; der Code wird an der echten Seite angenommen und stimmt mit der Authenticator-App überein.
- [ ] Das Geheimnis steht nicht im Klartext im Profil (`grep` über das Profilverzeichnis nach dem Base32-Text, ohne Treffer) und ist in der Passwortverwaltung von Thunderbird als eigener Eintrag sichtbar.
- [ ] Ersetzen und Löschen funktionieren; Ausschalten der automatischen Anmeldung entfernt das Geheimnis.
- [ ] Beim Einschalten ist die Zustimmung nötig; ohne Häkchen wird nichts gespeichert.
- [ ] Systemuhr absichtlich um zwei Minuten verstellen: zwei Codes abgelehnt, dann Halt mit dem Hinweis auf die Uhr.

## Oberfläche

- [ ] Helles und dunkles Thema lesbar; alles mit der Tastatur erreichbar; der Zustand ist auch ohne Farbe erkennbar.
