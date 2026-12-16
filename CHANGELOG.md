# Änderungen

## 0.1.1

- Die Schaltfläche in der Symbolleiste zeigt den Zustand als Zeichen und Tooltip.
- Die Einstellungsseite bestätigt die Kontowahl direkt neben der Auswahl und zeigt bei der automatischen Anmeldung nur die Felder der gewählten Code-Quelle.
- Fehlt der Helfer, nennt das Fenster der Schaltfläche die Release-Seite; der Hilfetext zum Helfer ist verständlicher.
- Eine Identität ohne Adresse oder ein Postausgangsserver ohne Namen sperrt keine Uni-Verbindungen mehr; die Zuordnung wird nur noch gespeichert, wenn sie sich ändert.
- Schlägt eine Prüfung fehl, bleiben nur Uni-Hosts gesperrt, bis eine Prüfung gelingt; eine Benachrichtigung während einer gelingenden Prüfung sperrt nichts mehr.
- README: Installationsabschnitt mit Verweis auf die Release-Seite.

## 0.1.0

- Anmeldung am uniVPN im Thunderbird-Fenster; Sitzung über einen eigenen Linux-Helfer mit `openconnect` und `ocproxy`.
- Nur IMAP und SMTP des gewählten Uni-Kontos laufen durch den Tunnel, ohne direkten Ausweichweg; andere Konten, Browser, Routen und DNS bleiben unverändert.
- Startsicherung gegen verspätete Registrierung, Versandprüfung mit erhaltenem Entwurf, Benachrichtigung bei Sitzungsende.
- Optionale automatische Anmeldung mit Thunderbirds Passwortspeicher, standardmäßig aus. Der Einmalcode kommt von einem eigenen 2FAuth-Server oder wird im Add-on berechnet (RFC 6238, Geheimnis nur im Passwortspeicher).
- Oberfläche auf Englisch als Grundsprache und auf Deutsch, je nach Sprache von Thunderbird; helles und dunkles Thema.
- Reproduzierbarer Build, Lint und Tests gegen lokale Fälschungen.
