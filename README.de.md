<img src="addon/icons/bird.svg" alt="UniBird-Symbol" width="64" height="64">

# UniBird

English: [README.md](README.md)

[![Release](https://img.shields.io/github/v/release/mschabhuettl/unibird)](https://github.com/mschabhuettl/unibird/releases) [![License: MPL-2.0](https://img.shields.io/badge/license-MPL--2.0-blue)](LICENSE) ![Thunderbird 140 to 163](https://img.shields.io/badge/Thunderbird-140%20to%20163-0a84ff) ![Linux](https://img.shields.io/badge/platform-Linux-lightgrey)

**Add-on für das Studierenden-Postfach der Uni Graz**

UniBird stammt nicht von der Universität Graz. Es ist ein eigenständiges Projekt und kein Angebot der Universität.

UniBird schickt in Thunderbird nur die Verbindungen zum Uni-Mailserver durch das uniVPN. Alles andere auf dem Rechner bleibt, wie es ist: andere Mailkonten, der Browser, Routen und DNS. Solange UniBird läuft und für das Konto eingeschaltet ist, schlägt Uni-Mail ohne Tunnel fehl und geht nicht direkt hinaus, außer in den Fällen unter Grenzen. Ist UniBird ausgeschaltet, deaktiviert oder entfernt, schützt es nichts mehr; dann bleibt nur, dass die Mailports der Universität von außen geschlossen sind.

## Schnellstart

1. Von der [Release-Seite](https://github.com/mschabhuettl/unibird/releases) das Add-on `unibird-<Version>.xpi` und das Helferarchiv `unibird-helper-<Version>.tar.gz` laden.
2. Das Helferarchiv entpacken und darin `python3 install.py` ausführen, ohne `sudo` (Linux, mit `openconnect` und `ocproxy`).
3. In Thunderbird die `.xpi` über „Add-on aus Datei installieren“ installieren, in den UniBird-Einstellungen „Dieses Konto verwenden“ wählen und in der UniBird-Schaltfläche „Verbinden“.

Spätere Versionen kommen als Add-on-Updates in Thunderbird und wirken ab dessen nächstem Start. Voraussetzungen, Prüfsummen und Einzelheiten: [Installation](#installation).

## Was UniBird tut

- „Verbinden“ in der UniBird-Schaltfläche öffnet die Anmeldeseite der Universität in einem Thunderbird-Fenster. Du meldest dich dort selbst an, mit Kennwort und Einmalcode. UniBird sieht und speichert beides in dieser Betriebsart nicht.
- Danach laufen Empfang (IMAP) und Versand (SMTP) des gewählten Uni-Kontos über einen lokalen Tunnel. TLS und STARTTLS bleiben zwischen Thunderbird und dem Mailserver bestehen.
- Die Oberfläche folgt der Sprache von Thunderbird: Deutsch bei deutschem Thunderbird, sonst Englisch. Die Zustandsnamen in diesem Text sind die deutschen.
- Die Schaltfläche in der Symbolleiste zeigt den Zustand als Zeichen (✓ verbunden, … Anmeldung läuft, ! braucht Aufmerksamkeit, nichts bei getrennt oder ausgeschaltet) und als Tooltip. Ihr Fenster zeigt die Adresse, den Zustand als Text und Symbol, die letzte Prüfung und den nächsten sinnvollen Schritt. „Webmail öffnen“ ist immer da. Fehlt der Helfer, verweist es auf die Release-Seite.
- Zustände: Konto fehlt, Konto neu bestätigen (Einstellungen), Helfer fehlt, Für dieses Konto ausgeschaltet, Getrennt, Anmeldung läuft, Verbunden (mit Ende der Sitzung), Sitzung abgelaufen, Von einem anderen Thunderbird-Profil verwendet, Fehler. Neben jedem davon außer „Für dieses Konto ausgeschaltet“ die Warnung „Proxy-Ausnahme: Mail geht direkt“ (siehe Grenzen). „Verbunden“ erscheint erst, wenn der Helfer einen laufenden Tunnel mit Port meldet und ein Probezugriff durch den Tunnel den Mailserver erreicht hat. Einen Port nennt der Helfer erst, wenn der Proxy des Tunnels selbst darauf lauscht; bis dahin bleibt es bei „Anmeldung läuft“.
- Ein Sendeversuch vom Uni-Konto ohne Tunnel wird angehalten. Das Verfassenfenster bleibt mit Text und Anhängen offen, ein Hinweis bietet „Verbinden“ an. Andere Konten warten nie und sehen keinen Hinweis, außer wenn UniBirds Prüfung vor dem Senden scheitert oder nicht binnen 5 Sekunden antwortet: Dann wird jede Mail mit dem Hinweis angehalten, weil offen ist, wem sie gehört.
- Endet die Sitzung, ändert sich der Zustand, es kommt eine Benachrichtigung, und Uni-Mail bleibt gesperrt. Ohne automatische Anmeldung wird nicht neu verbunden.

## Bildschirmfotos

Bilder der englischen Oberfläche, mit einer Beispieladresse (im Repository unter `docs/images`).

![Das UniBird-Fenster im Zustand Verbunden: Adresse, Zustand, letzte Prüfung, Ende der Sitzung und die Schaltfläche Trennen](docs/images/connected.png)

Verbunden: Das Fenster der UniBird-Schaltfläche zeigt die Adresse, den Zustand und wann die Sitzung endet.

![Das UniBird-Fenster mit der Warnung „Proxy-Ausnahme: Mail geht direkt“, die den Eintrag in Thunderbirds Liste „Kein Proxy für“ nennt](docs/images/proxy-exception.png)

Ein Eintrag in Thunderbirds Liste „Kein Proxy für“ deckt den Uni-Mailserver: UniBird warnt und nennt den Eintrag.

![Der Hinweis, der eine Mail anhält: Die Uni-Verbindung ist nicht verfügbar, mit den Schaltflächen Verbinden und Webmail öffnen](docs/images/send-held.png)

Ein Sendeversuch vom Uni-Konto ohne Tunnel wird angehalten; die Mail bleibt mit Text und Anhängen offen.

<img src="docs/images/helper-missing.png" alt="Das UniBird-Fenster im Zustand Helfer fehlt, mit der Schaltfläche zur Release-Seite" width="340"> <img src="docs/images/automatic-sign-in.png" alt="Die Einstellungen der automatischen Anmeldung mit 2FAuth als Quelle des Einmalcodes" width="340">

Links: Ohne Helfer verweist das Fenster auf die Release-Seite. Rechts: die optionale automatische Anmeldung in den Einstellungen, standardmäßig aus.

## Was UniBird nicht tut

- Kein Cisco-Client, keine Routen, kein DNS, kein systemweiter Proxy, nichts mit Administratorrechten.
- Keine Telemetrie, keine nachgeladenen Skripte, keine Protokolle mit persönlichen Daten.
- Keine Mailkonten anlegen und keine Server oder Zugangsdaten ändern. Einzige Änderung an einem Konto: die Abrufeinstellungen des Uni-Kontos (siehe unten). Die Zuordnung bestätigst du selbst.

## Installation

Voraussetzungen: Thunderbird 140 ESR bis 163 (getestet mit 140.17.0esr, 162.0 und 163.0b4), Linux, Python 3, `openconnect` und `ocproxy`.

UniBird enthält ein Experiment und gibt deshalb eine Obergrenze an (`strict_max_version` 163.*). Eine neuere Thunderbird-Version deaktiviert das Add-on still, bis eine angepasste Version erscheint; dann ist der Schutz weg. Die Abrufeinstellungen des Uni-Kontos bleiben in diesem Fall ausgeschaltet, weil UniBird sie nicht mehr zurückstellen kann. Nach Berichten zur Planung von Thunderbird sollen Experiments im monatlichen Release-Kanal voraussichtlich ab Sommer 2027 nicht mehr laufen, nur noch in ESR.

- Arch Linux: `openconnect` aus den offiziellen Paketquellen, `ocproxy` aus dem AUR.
- Fedora: `sudo dnf install openconnect ocproxy`.
- Fehlt `ocproxy`, verwendet der Helfer `tunsocks`, falls installiert. Dieser Weg ist nicht getestet: Es gibt weder einen Test mit `tunsocks` noch einen Nachbau davon.

Die Dateien liegen auf der Release-Seite: https://github.com/mschabhuettl/unibird/releases. Dort von der neuesten Version das Add-on `unibird-<Version>.xpi`, das Helferarchiv `unibird-helper-<Version>.tar.gz` und `SHA256SUMS` laden.

1. Das Helferarchiv `unibird-helper-<Version>.tar.gz` entpacken und darin `python3 install.py` ausführen, ohne `sudo`. Das Skript nennt fehlende Programme mit den Paketnamen für Arch Linux und Fedora. Es bricht ab, wenn ein Verzeichnis auf dem Weg von deinem Home-Verzeichnis zu `~/.local/lib/unibird`, `~/.local/state/unibird` oder `~/.mozilla/native-messaging-hosts` ein Verweis ist, nicht dir gehört oder von anderen beschreibbar ist, und nennt das Verzeichnis. Das gilt auch für die drei Zielverzeichnisse selbst, wenn sie schon da sind: Was andere hineinlegen konnten, wird nicht übernommen. Schreibrecht nur für deine eigene Benutzergruppe (übliche umask 0002) ist erlaubt, solange niemand sonst in ihr ist und keine ACL anderen Schreibrecht geben kann. Der Helfer prüft sein Zustandsverzeichnis bei jedem Aufruf ebenso und meldet ein unsicheres Verzeichnis im Add-on; er läuft mit `python3 -I`, lädt also keine Module aus seinem eigenen Verzeichnis.
2. In Thunderbird unter „Add-ons und Themes“ über das Zahnrad „Add-on aus Datei installieren“ die Datei `unibird-<Version>.xpi` wählen.
3. In den UniBird-Einstellungen die angezeigte Uni-Adresse prüfen und „Dieses Konto verwenden“ wählen. Ein einzelner Treffer muss bestätigt werden, bei mehreren wählst du eines. Ohne Treffer führt „Uni-Konto einrichten“ zur Anleitung der Universität.
4. In der UniBird-Schaltfläche „Verbinden“ wählen und auf der Universitätsseite anmelden.

Ab 0.1.2 aktualisiert Thunderbird das Add-on von der Release-Seite selbst, wie andere Add-ons auch; ein Update wirkt ab dem nächsten Start von Thunderbird (siehe Grenzen). Wer 0.1.0 oder 0.1.1 hat, installiert die neueste Version einmal von Hand wie in Schritt 2: Diese Versionen wissen nicht, woher Updates kommen. Der Helfer wird nicht mit dem Add-on aktualisiert, Thunderbird zeigt zu einem Update keine Release-Notizen, und das Add-on bemerkt einen veralteten Helfer nicht: Ändert ein Release den Helfer, sagen es seine Notizen auf der Release-Seite, und `python3 install.py` aus dem neuen Helferarchiv ersetzt ihn.

`sha256sum -c SHA256SUMS` prüft die Pakete.

Unter Windows und macOS gibt es keinen Helfer; UniBird zeigt dort „Helfer fehlt“, und „Webmail öffnen“ bleibt nutzbar. Thunderbird als Flatpak oder Snap braucht eine eigene Native-Messaging-Anbindung und wird nicht unterstützt.

## Automatisch anmelden (optional, aus)

In den Einstellungen lässt sich „Automatisch anmelden“ einschalten. **Damit liegen Kennwort und zweiter Faktor auf demselben Gerät; die Zwei-Faktor-Anmeldung schützt dann nicht mehr vor einem übernommenen Rechner.** Empfohlen ist ein Hauptpasswort in Thunderbird (Einstellungen, Datenschutz & Sicherheit). Beim Einschalten bestätigst du diesen Hinweis einmal.

- Das Kennwort kommt aus Thunderbirds Passwortspeicher für das gewählte Konto. UniBird speichert es nicht selbst.
- Für den Einmalcode gibt es zwei Quellen. **2FAuth-Server:** ein Server, den du selbst betreibst. Adresse und Nummer des Eintrags liegen im lokalen Speicher des Add-ons, das persönliche Zugriffstoken zusammen mit der Serveradresse in Thunderbirds Passwortspeicher; UniBird schickt es nur an diese Adresse. Ein 2FAuth-Token gilt meist für alle Einträge des Servers, nicht nur für den Uni-Eintrag: wer es hat, kann alle deine Einmalcodes abrufen. Lege dafür nach Möglichkeit ein eigenes Konto auf dem Server an. Thunderbird fragt beim Einschalten nach dem Zugriff auf genau diesen Server. **Im Add-on berechnen:** Du gibst das Geheimnis einmal ein, als Base32 oder als ganze `otpauth://`-Adresse aus dem Einrichtungs-QR-Code (6 oder 8 Stellen, SHA1, SHA256 oder SHA512, Zeitschritt 1 bis 300 Sekunden). Es liegt nur in Thunderbirds Passwortspeicher und wird danach nur noch als „hinterlegt“ angezeigt, mit Ersetzen und Löschen. UniBird berechnet den Code nach RFC 6238 mit WebCrypto, ohne fremde Bibliothek und ohne Netzwerkzugriff.
- UniBird füllt die drei bekannten Seiten in einem sichtbaren Fenster aus und beantwortet „Diesem Gerät vertrauen?“ so, wie du es eingestellt hast (Vorgabe: Nein).
- Ein Code wird nur einmal verwendet, auch über einen Neustart hinweg: UniBird merkt sich davon nur einen Zeitpunkt eine volle Code-Periode später und gesalzene Prüfsummen der letzten 32 Codes, nie die Codes selbst. Wird er abgelehnt, wartet UniBird auf den nächsten und versucht es genau noch einmal. Bei berechneten Codes weist UniBird dann auf die Uhr des Rechners hin, denn eine falsch gehende Uhr ist die häufigste Ursache. Danach, bei einem abgelehnten Kennwort, einer wiederkehrenden Vertrauensfrage oder einer unbekannten Seite hört UniBird sofort auf und überlässt dir das Fenster.
- Endet die Sitzung, meldet UniBird sich neu an, höchstens zweimal hintereinander, solange keine Sitzung eine halbe Stunde gehalten hat und du nicht selbst gehandelt hast.

## Grenzen

- **Ist UniBird für das Konto ausgeschaltet, das Add-on deaktiviert oder entfernt, verbindet Thunderbird wieder direkt.** Beim Deaktivieren schließt UniBird offene IMAP-Verbindungen, neue gehen danach direkt. Gemessen: nach Deaktivieren und Entfernen neue IMAP-Verbindungen direkt, nach erneutem Aktivieren und nach einem Update wieder durch den Tunnel. Beim Start, auch nach dem Aktivieren oder einem Update, schließt UniBird, außer das Konto ist ausgeschaltet, die offenen IMAP-Verbindungen zum Uni-Mailserver, da ihr bisheriger Weg unbekannt ist; Thunderbird öffnet sie danach durch den Tunnel neu. Das unterbricht laufende IMAP-Arbeit, auch die eines anderen Kontos auf demselben Server mit anderem Port. Dasselbe geschieht bei jeder Änderung der Liste „Kein Proxy für“, solange das Konto eingeschaltet ist.
- **Ein Eintrag in Thunderbirds Liste „Kein Proxy für“ (Einstellungen, Allgemein, Netzwerk & Speicherplatz, Einstellungen…), der den Uni-Mailserver trifft, über seinen Namen, eine Domain-Endung wie `uni-graz.at` oder Name und Port, lässt Thunderbird direkt dorthin verbinden; Thunderbird übergeht für einen solchen Host die Proxy-Entscheidung jedes Add-ons.** UniBird kann diese Verbindung nicht verhindern. Es liest die Liste nach Thunderbirds eigenen Regeln, zweifelhafte Formen zählen als Treffer, und erkennt einen solchen Eintrag beim Start und bei jeder Änderung der Liste; eine Liste, die es nicht lesen kann, zählt als Eintrag. Solange das Konto eingeschaltet ist, zeigt es dann neben dem Zustand die Warnung „Proxy-Ausnahme: Mail geht direkt“ mit dem Eintrag und dem Ort zum Entfernen; ein laufender Tunnel dieses Profils lässt sich weiterhin trennen. Solange das Konto eingeschaltet ist, schließt UniBird offene IMAP-Verbindungen bei jeder Änderung der Liste, also auch, wenn ein Eintrag wegfällt, ruft keine Mail ab, solange der Eintrag steht, zeigt ab dem Erkennen des Eintrags nicht mehr „Verbunden“ und hält Uni-Mail beim Senden an, vor der Bestätigung eines Kontos oder nach dem Entfernen des bestätigten auch die der geschützten Kandidaten. Die Liste ändert UniBird nicht selbst. Ist der Eintrag entfernt, verschwindet die Warnung nach kurzer Zeit, ohne Neustart.
- **Die Regel gilt pro Server, nicht pro Konto.** Sie erfasst Servername und Mailports des gewählten Kontos. Ein weiteres Konto auf demselben Server und Port geht ebenfalls durch den Tunnel. HTTPS zum selben Server ist nicht betroffen.
- **Nach einer Änderung an den Mailkonten oder ihren Servern prüft UniBird bei Thunderbirds nächstem Durchlauf neu; bis dahin wartet eine Verbindung zum Uni-Mailserver außerhalb des bekannten Servers und seiner Ports, ebenso eine zum Server des bestätigten Kontos unter einem neuen Namen.** Normalerweise ist das ein Augenblick. Kann Thunderbird die Prüfung nicht ausführen (ein Fehler in Thunderbird selbst), bleiben solche Verbindungen gesperrt, bis es wieder geht. Scheitert eine Prüfung, bleiben sie gesperrt, bis eine gelingt; lässt sich der Servername des bestätigten Kontos währenddessen nicht lesen, solange das Konto eingeschaltet ist, wartet jede Verbindung, die der Filter des Add-ons sieht, auch HTTPS zu anderen Hosts, bis der Name wieder lesbar ist.
- **Der Helfer läuft nur unter Linux.**
- **Ein Tunnel je Benutzer, er gehört dem Thunderbird-Profil, das ihn gestartet hat.** Ein anderes Profil desselben Benutzers bekommt weder seinen Port noch kann es ihn beenden oder verlängern; es zeigt „Von einem anderen Thunderbird-Profil verwendet“ und hält seine Uni-Mail gesperrt, bis der Tunnel endet. Das Profil erkennt der Helfer an einem zufälligen Schlüssel im Add-on-Speicher. Eine Kopie eines Profils trägt denselben Schlüssel und gilt deshalb als dasselbe Profil; wer ein Profil kopiert, entfernt UniBird in der Kopie und installiert es neu.
- Als Uni-Konto gilt ein IMAP-Konto auf dem Mailserver der Universität (`email.uni-graz.at`) mit einer Adresse `@edu.uni-graz.at`. Ein anderes Postfach, das die Uni-Adresse nur als Absender führt, ist keines. Vor der Bestätigung eines Kontos sperrt UniBird bereits alle Uni-Konten, die es findet; die Auswahl zeigt Adresse, Kontoname und Server. Durch den Tunnel gehen nur Server auf dieser Liste. Die Bestätigung gilt für die Endpunkte des Kontos (Server, Port und Verbindungssicherheit: keine, STARTTLS oder SSL/TLS). Eine weitere Identität auf demselben Postausgangsserver oder eine entfernte ändert daran nichts. Kommt ein Endpunkt hinzu oder ändert sich einer, auch nur in der Verbindungssicherheit, sperrt UniBird ihn sofort mit, auch über Neustarts, bis das Konto in den Einstellungen neu bestätigt ist; Popup und Auswahl sagen das. Wandert der Server von der Liste weg, lässt sich das Konto nur noch ausschalten. Jeder Postausgangsserver des bestätigten Kontos auf dem Uni-Mailserver geht durch den Tunnel, auch der einer Identität mit anderer Absenderadresse. Sendet die Uni-Adresse über einen anderen Postausgangsserver, geht dieser weiter direkt hinaus, ohne Sperre und ohne Anhalten beim Senden; die Auswahl nennt ihn. Eine Identität eines anderen Kontos, die über den Uni-Mailserver sendet, folgt den Endpunkten des bestätigten Kontos: auf einem seiner Ports durch den Tunnel, auf einem anderen Port direkt. Ein Konto, das gerade erst eingerichtet wird, gibt es für UniBird noch nicht: Die Anmeldeprüfung des Einrichtungsassistenten verbindet sich mit dem Server, bevor das Konto angelegt ist, und geht deshalb direkt hinaus, außer eine bestehende Regel deckt Server und Port schon ab. Ist noch kein Konto bestätigt, sperrt UniBird das neue Konto, sobald es angelegt ist. Ist schon ein anderes bestätigt, gelten für das neue Konto die Endpunkte des bestätigten (siehe oben: auf einem seiner Ports durch den Tunnel, auf einem anderen direkt).
- Startsicherung: UniBird schaltet für das Uni-Konto „Beim Start auf neue Nachrichten prüfen“ und den regelmäßigen Abruf aus, merkt sich die bisherigen Werte und ruft selbst ab, sobald der Schutz steht. So hält der Schutz auch dann, wenn Thunderbird die Erweiterung später startet als seine eigenen Abrufe. Beim Deaktivieren und Entfernen stellt UniBird die alten Werte wieder her, bei einem Update nicht. Ein Update wartet auf den nächsten Start von Thunderbird und wird dort eingespielt, wo diese Sicherung greift; bis dahin bleiben die laufende Version und ihr Schutz bestehen, es gibt während einer Sitzung also keine Lücke zwischen alter und neuer Version. Gemessen auf 140.17.0esr, 162.0 und 163.0b4 mit einem Update, das Thunderbirds eigene Prüfung fand: Während es wartete, gingen ein Ordnerabruf und eine über Thunderbirds SMTP-Versand gesendete Nachricht durch den Tunnel; nach dem Neustart lief die neue Version, und nichts ging direkt. Nicht abgedeckt ist alles, was Thunderbird vor dem Start der Erweiterung ohne diese Einstellungen tut: den zuletzt gewählten Uni-Ordner, den Thunderbird beim Start von selbst wieder anzeigt, einen Ordner, den du von Hand öffnest, und ungesendete Nachrichten, die beim Wechsel in den Online-Modus hinausgehen. Sobald die Erweiterung läuft, gehen auch diese nur durch den Tunnel. Gemessen ist der Startschutz nur ohne Fenster (headless), wo Thunderbird keinen Ordner wieder anzeigt; ob die Erweiterung mit Fenster vor dem wieder angezeigten Ordner startet, ist nicht geprüft. Wer sichergehen will, wählt vor dem Beenden einen Ordner eines anderen Kontos.
- „Trennen“ beendet nur den Tunnel, den der Helfer gestartet hat. Fragt UniBird 90 Sekunden lang nicht mehr nach (Thunderbird geschlossen, Add-on deaktiviert oder entfernt), beendet der Helfer den Tunnel selbst. Die Frist erlaubt einen Neustart von Thunderbird, ohne neu anzumelden. Stirbt der Helfer selbst, auch hart, endet der Tunnel mit ihm. Läuft der Tunnel beim nächsten Start von Thunderbird nicht mehr, zeigt UniBird „Getrennt“, ohne Benachrichtigung; auch mit automatischer Anmeldung meldet es sich erst nach „Verbinden“ wieder an.
- **Der lokale Proxy-Port ist ein Zugang ins Uni-Netz für jedes Programm jedes Benutzers dieses Rechners**, solange der Tunnel läuft: Verbindungen über die Loopback-Schnittstelle prüfen keinen Benutzer. Er lässt sich nicht auf den Mailserver beschränken: `ocproxy -L` mit festen Zielen bräuchte einen eigenen SOCKS-Vorsatz mit Zugangsdaten je Sitzung im Helfer, damit Thunderbird den Servernamen für TLS behält. Das ist für diese Version zu groß und bleibt eine bekannte Grenze. Auf einem Rechner mit fremden Benutzern UniBird nur mit Bedacht verwenden.
- Als laufend gilt der Tunnel nur, solange der eigene Proxy auf seinem Port lauscht; UniBird fragt das alle 10 Sekunden ab. Den Port gibt der Helfer an `ocproxy` über die Umgebung weiter, nicht über die für alle lesbare Befehlszeile von `openconnect`. Sichtbar bleibt er in der Befehlszeile von `ocproxy`, sobald dieser läuft, und wie jeder lauschende Port in `/proc/net/tcp`. Besetzt ein anderes Programm den Port vor dem Proxy, nennt der Helfer ihn nie: Er beendet den Tunnel bei der nächsten Abfrage, und UniBird meldet den belegten Port. Lauscht nach 30 Sekunden noch niemand auf dem Port, beendet er den Tunnel ebenfalls. **Stirbt der Proxy und setzt sich ein anderes Programm, auch eines anderen Benutzers, auf seinen Port, geht Uni-Mail bis zur nächsten Abfrage durch dieses Programm und von dort ohne VPN zum Mailserver.** Nutzt das Konto SSL/TLS oder STARTTLS, bleibt TLS zum Mailserver dabei intakt, das Programm sieht also keine Inhalte, aber Verbindungsdaten; mit der Verbindungssicherheit „keine“ kann es auch die Inhalte lesen, das Kennwort eingeschlossen. Gemessen mit Abruf alle zwei Sekunden: bemerkt nach 4 bis 8 Sekunden, 4 bis 8 Verbindungen gingen in den Testläufen vorher durch das fremde Programm, danach keine. Beim Bemerken schließt UniBird die Verbindungen zum Posteingang. Eine Sendung, die schon über das fremde Programm läuft, etwa mit großem Anhang, kann Thunderbird nicht abbrechen: Es bietet dafür keine Schnittstelle, und `closeCachedConnections` schickt nur `QUIT`, das mitten in einer Übertragung in den Nachrichtentext geriete. Diese Sendung läuft daher bis zu ihrem Ende weiter; die zeitliche Grenze oben gilt für sie nicht, neue Verbindungen sind ab dem Bemerken gesperrt.
- Lauscht beim Start des Tunnels schon ein anderes Programm auf dem gewählten Port an `127.0.0.1`, an einer Wildcard-Adresse oder deren IPv4-Form unter IPv6, endet der Start mit „Port belegt“. Ein Programm, das nur IPv6 auf `::` lauscht, sieht für den Helfer genauso aus und beendet den Start ebenfalls, obwohl es den Port nicht blockieren würde. Der nächste Versuch nimmt einen neuen Port.

## Entfernen

1. In UniBird „Trennen“ wählen.
2. Wer die automatische Anmeldung nutzt: sie zuerst in den UniBird-Einstellungen ausschalten; das löscht Geheimnis und 2FAuth-Token sofort. Dann das Add-on in Thunderbird entfernen, solange es aktiviert ist. Es stellt dabei die Abrufeinstellungen des Uni-Kontos wieder her und löscht seine gespeicherte Kontozuordnung (`extensions.unibird.mapping`) und seine Einträge `chrome://unibird` im Passwortspeicher (Geheimnis oder 2FAuth-Token der automatischen Anmeldung). Wer das Entfernen in der Add-on-Verwaltung rückgängig macht, bestätigt das Uni-Konto danach neu und richtet die automatische Anmeldung neu ein; bis dahin sperrt UniBird alle Uni-Konten. Mailkonten und Nachrichten bleiben erhalten.
3. Danach entfernt `python3 uninstall.py` aus dem Helferarchiv zuerst Manifest und Helfer, damit kein neuer Start mehr möglich ist, beendet dann laufende Helfer samt ihrem Tunnel und wartet auf sie, auch auf einen Helfer, den Thunderbird gerade erst gestartet hat, beendet auch einen Tunnel, den ein abgestürzter Helfer hinterlassen hat, und entfernt `~/.local/lib/unibird`, `~/.local/state/unibird` und `~/.mozilla/native-messaging-hosts/at.unibird.vpn.json`. Ist `~/.local/state/unibird` kein eigenes Verzeichnis (etwa ein Verweis), bleibt es unangetastet und das Skript nennt es.

Ein bloßes Deaktivieren lässt die Einträge `chrome://unibird` stehen. Wird ein deaktiviertes Add-on entfernt, läuft sein Code nicht mehr: Die Kontozuordnung (`extensions.unibird.mapping`) und die Einträge `chrome://unibird` bleiben dann stehen; die Abrufeinstellungen hat schon das Deaktivieren zurückgestellt. Die Einträge lassen sich in Thunderbirds Passwortverwaltung von Hand löschen.

## Entwickeln und prüfen

Benötigt Node.js 22 oder neuer, Python 3.11 oder neuer, OpenSSL und `certutil` (NSS). Der Helfer selbst nutzt nur die Python-Standardbibliothek.

```sh
npm ci --ignore-scripts
nice -n 19 npm run check             # Unit-Tests, Lint, Build; läuft auch in einem frischen Klon
nice -n 19 npm run test:thunderbird  # Integrationstests, seriell, etwa 40 Minuten
```

Die Integrationstests laufen gegen lokale Fälschungen: Gateway, Anmeldeseiten, 2FAuth, IMAP- und SMTP-Server auf Loopback-Adressen sowie Stand-ins für `openconnect` und `ocproxy`. Sie kontaktieren keinen Dienst der Universität. Die Suite prüft die Thunderbird-Installationen aus `UNIBIRD_THUNDERBIRD` (Pfade zum `thunderbird`-Binär entpackter Installationen, getrennt durch `:`), sonst `thunderbird` aus dem `PATH`; `--binary` wählt eine einzelne, `--only` einzelne Fälle, `--work` den Ort, an dem `unibird-tests/` die Läufe ablegt (Standard: das temporäre Verzeichnis des Systems, je mehrere hundert MB). Ein bestandener Lauf entfernt seinen Ordner; von den gescheiterten bleiben die letzten drei.

`python3 scripts/build.py` erzeugt `dist/unibird-<Version>.xpi`, `dist/unibird-helper-<Version>.tar.gz` und `dist/SHA256SUMS`, bei gleichen Quellen und gleicher Python- und zlib-Version byteidentisch (geprüft durch zwei Builds hintereinander auf derselben Maschine).

[Datenschutz](docs/privacy.de.md) · [Berechtigungen](docs/permissions.de.md) · [Sicherheitskontakt](docs/security.de.md) · [Abnahme am echten Gateway](docs/acceptance.de.md) · [Änderungen](CHANGELOG.md)

Lizenz: MPL-2.0, siehe [LICENSE](LICENSE).
