# Änderungen

## 0.1.0

- Anmeldung am uniVPN im Thunderbird-Fenster; Sitzung über einen eigenen Linux-Helfer mit `openconnect` und `ocproxy`.
- Nur IMAP und SMTP des gewählten Uni-Kontos laufen durch den Tunnel, ohne direkten Ausweichweg; andere Konten, Browser, Routen und DNS bleiben unverändert.
- Startsicherung gegen verspätete Registrierung, Versandprüfung mit erhaltenem Entwurf, Benachrichtigung bei Sitzungsende.
- Optionale automatische Anmeldung mit Thunderbirds Passwortspeicher, standardmäßig aus. Der Einmalcode kommt von einem eigenen 2FAuth-Server oder wird im Add-on berechnet (RFC 6238, Geheimnis nur im Passwortspeicher).
- Oberfläche auf Englisch als Grundsprache und auf Deutsch, je nach Sprache von Thunderbird; helles und dunkles Thema.
- Reproduzierbarer Build, Lint und Tests gegen lokale Fälschungen.
