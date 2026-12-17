# Berechtigungen

English: [permissions.md](permissions.md)

Jede Berechtigung wird verwendet; keine ist vorsorglich angefordert.

| Berechtigung | Wofür |
|---|---|
| `accountsRead` | IMAP-Konten und Identitäten lesen, Uni-Adressen erkennen, die bestätigte Konto-ID vor jeder Verwendung prüfen. |
| `compose` | `compose.onBeforeSend`: einen Sendeversuch des Uni-Absenders anhalten, solange der Tunnel fehlt. Kein Lesen von Nachrichteninhalten, kein Senden durch UniBird. |
| `storage` | Konto-ID, Ein/Aus, Verbindungswunsch und die Einstellungen der automatischen Anmeldung lokal speichern. |
| `nativeMessaging` | Den eigenen Linux-Helfer `at.unibird.vpn` mit `status`, `start` und `stop` ansprechen. |
| `cookies` | Das Token-Cookie `acSamlv2Token` am Gateway nach der Anmeldung lesen und danach entfernen. |
| `notifications` | Einmal melden, dass die Sitzung beendet ist. |
| `alarms` | Alle 10 Sekunden den Helfer nach dem Tunnel fragen, solange eine Verbindung gewünscht ist, sonst einmal pro Minute (das hält ihn zugleich am Leben; ohne Nachfrage endet er nach 90 Sekunden), den Mailserver alle zehn Minuten durch den Tunnel prüfen und das Uni-Konto alle fünf Minuten abrufen (Startsicherung, siehe README). |
| `https://univpn.uni-graz.at/*` | Anmeldeaustausch mit dem Gateway (init, Gruppe, auth-reply) und Anmeldefenster. |
| `https://login.uni-graz.at/*` | Anmeldefenster beobachten; bei eingeschalteter automatischer Anmeldung die drei bekannten Seiten ausfüllen. |
| optional `https://*/*` | Wird nur beim Einschalten der automatischen Anmeldung angefragt, und nur für den Rechnernamen des eigenen 2FAuth-Servers (Muster ohne Port). Beim Ausschalten oder beim Wechsel auf einen anderen Server gibt UniBird den alten Zugriff zurück. |

## Das Experiment

Das Experiment `unibird` (`experiment/api.js`) enthält nur, was keine eingebaute Schnittstelle leistet:

- **Proxy-Kanalfilter** (`nsIProtocolProxyService.registerChannelFilter`): Die eingebaute `proxy.onRequest` sieht IMAP nicht, nur SMTP. Der Filter muss außerdem vor der ersten Mailverbindung stehen; er wird im `onStartup` des Experiments registriert und im `onShutdown` entfernt. Er gibt nur für Host und Mailports des gewählten Kontos einen SOCKS5-Proxy auf `127.0.0.1` zurück, mit Namensauflösung durch den Proxy und ohne Ausweichweg. Fehlt der Tunnel, zeigt er auf einen toten Port. Tritt im Filter ein Fehler auf, gilt das für den Host des gewählten Kontos und für jeden Kanal, dessen Host sich nicht lesen lässt; andere Hosts bleiben unverändert, mit einer Ausnahme: Solange eine Prüfung nach einer gemeldeten Änderung aussteht oder gescheitert ist, sperrt der Filter auch den Server des bestätigten Kontos unter seinem jetzigen Namen, und lässt sich dieser Name nicht lesen, solange das Konto eingeschaltet ist, sperrt er jeden Kanal, den er sieht, auch HTTPS zu anderen Hosts, bis der Name wieder lesbar ist; solange dieser Fehler anhält, kann das über einen Durchlauf von Thunderbirds Hauptthread hinausgehen. Der tote Port ist ein Port, den das Add-on selbst belegt hält und der jede Verbindung sofort schließt, damit sich kein anderes Programm dort einnisten kann.
- **Endpunkte lesen**: Servername und Port für IMAP und SMTP; die MailExtension-APIs liefern den SMTP-Server einer Identität nicht.
- **Startsicherung**: die Abrufeinstellungen des Uni-Servers sichern, ausschalten und beim Deaktivieren zurücksetzen; nach dem Verbinden einmal abrufen; offene IMAP-Verbindungen beim Wechsel schließen.
- **Liste „Kein Proxy für“**: liest und beobachtet Thunderbirds `network.proxy.no_proxies_on`, ändert sie nie. Ein Eintrag, der einen Endpunkt des Kontos trifft, lässt Thunderbird den Filter übergehen; UniBird warnt dann, ruft nichts ab und schließt offene IMAP-Verbindungen, auch bei jeder weiteren Änderung der Liste.
- **Probe**: eine Verbindung durch den Tunnel zum IMAP-Port mit TLS-Handschlag (bei SSL/TLS) und dem IMAP-Gruß des Servers, Voraussetzung für „Verbunden“.
- **Passwort** (`password()`): nur für die automatische Anmeldung und nur für das bestätigte Konto liest es das gespeicherte Kennwort aus Thunderbirds Passwortspeicher. Eine MailExtension-API dafür gibt es nicht.
- **Geheimnisse der automatischen Anmeldung** (`setSecret`, `secret`, `hasSecret`, `removeSecret`): legt das Geheimnis für berechnete Codes und das 2FAuth-Zugriffstoken unter je einem eigenen Eintrag im Passwortspeicher ab (`chrome://unibird`), liest, prüft und löscht sie. Beim Entfernen des aktivierten Add-ons werden beide gelöscht; ein deaktiviertes Add-on kann beim Entfernen nichts mehr löschen. Die Berechnung der Codes läuft mit WebCrypto im Add-on.

Die im Add-on berechneten Einmalcodes brauchen keine zusätzliche Berechtigung.

Kontoauswahl, Gateway-Anfragen, Cookies, Oberfläche, Versandprüfung, Benachrichtigungen, 2FAuth und Native Messaging laufen über eingebaute APIs außerhalb des Experiments. Der Quelltext wird unverändert und unminifiziert ausgeliefert; das Build-Skript stellt nur `university.js` und `policy.js` vor das Experiment, weil Thunderbird 162 privilegiertes Nachladen aus Erweiterungen ablehnt.
