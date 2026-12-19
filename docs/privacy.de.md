# Datenschutz

English: [privacy.md](privacy.md)

UniBird hat keine Telemetrie, keine Analysedienste und lädt keine Skripte nach. Es schreibt keine Protokolle mit Adressen, Nachrichten oder Anmeldedaten.

## Was lokal gespeichert wird

- Im Speicher des Add-ons: die bestätigte Konto-ID, Ein/Aus, ob du verbunden sein willst, ein zufälliger Schlüssel dieses Profils, mit dem der Helfer den eigenen Tunnel von dem eines anderen Profils unterscheidet, und bei automatischer Anmeldung Adresse und Eintragsnummer deines 2FAuth-Servers sowie deine Antwort auf die Vertrauensfrage und die gewählte Quelle des Einmalcodes. Außerdem einen Zeitpunkt eine volle Code-Periode nach dem zuletzt verwendeten Einmalcode und Prüfsummen der letzten 32 verwendeten Codes mit einem Zufallswert dieser Installation, nie die Codes selbst. So geht keiner dieser Codes auch nach einem Neustart, bei abweichender Serveruhr oder nach verstellter Uhr ein zweites Mal hinaus; ältere erkennt UniBird nicht mehr. Ein abgelaufener Code nützt niemandem; die Prüfsummen dienen nur dem Wiedererkennen.
- Im Passwortspeicher von Thunderbird, unter eigenen Einträgen (`chrome://unibird`): das Geheimnis für im Add-on berechnete Einmalcodes oder das Zugriffstoken deines 2FAuth-Servers zusammen mit dessen Adresse, je nach gewählter Quelle; das Token geht nur an diese Adresse. Ein 2FAuth-Token reicht meist an alle Einträge des Servers. Beides steht nicht im Speicher des Add-ons und nicht in den Einstellungen. UniBird zeigt es nach dem Speichern nicht mehr an, schreibt es in keine Meldung und kein Protokoll und gibt es nicht an den Helfer. Ausschalten der automatischen Anmeldung entfernt beides, der Wechsel der Quelle den Eintrag der alten Quelle, Löschen das Geheimnis. Das Entfernen des aktivierten Add-ons löscht beide Einträge, das Deaktivieren nicht. Wird ein deaktiviertes Add-on entfernt, bleiben sie stehen, weil sein Code dann nicht mehr läuft; deshalb vor dem Entfernen die automatische Anmeldung ausschalten. Ohne Hauptpasswort in Thunderbird schützt nur das Benutzerkonto des Rechners den Passwortspeicher.
- In den Thunderbird-Einstellungen: Servernamen, Mailports und die ursprünglichen Abrufeinstellungen des Uni-Kontos.

Nichts davon verlässt das Profil.

## Updates

Thunderbird fragt etwa einmal am Tag nach Updates: Es lädt die Update-Liste `updates.json` von raw.githubusercontent.com und, wenn es eine neue Version gibt, diese aus dem GitHub-Release. GitHub sieht deine IP-Adresse und die Kennung von Thunderbird; die Anfrage enthält keine Daten des Add-ons oder deiner Konten. In „Add-ons und Themes“ hält in den Details von UniBird die Einstellung für automatische Updates auf „Aus“ Thunderbird davon ab, Updates selbst zu installieren; es zeigt sie dann nur an, und die Prüfung selbst läuft weiter. Ein angezeigtes Update, das du von Hand einspielst, wartet ebenfalls auf den nächsten Start; die Schaltfläche zum sofortigen Aktualisieren in seinem Hinweis spielt es sofort ein, unter der Sperre, die Grenzen in der README beschreibt.

## Anmeldung

Standardmäßig meldest du dich auf den Seiten der Universität selbst an. UniBird liest dabei weder Kennwort noch Einmalcode. Nach der Anmeldung liest es das Token-Cookie des Gateways, tauscht es gegen ein Sitzungstoken und löscht das Cookie wieder. Die Seiten der Universität können eigene Cookies setzen; darüber entscheidet die Universität.

Mit automatischer Anmeldung liest UniBird das Kennwort des Uni-Kontos aus Thunderbirds Passwortspeicher und holt den Einmalcode von deinem 2FAuth-Server oder berechnet ihn selbst (RFC 6238, WebCrypto, ohne Netzwerkzugriff). Kennwort und Code werden nur in das Anmeldefenster eingetragen und nirgends gespeichert oder protokolliert.

## Sitzungstoken und Helfer

Das Sitzungstoken geht im Speicher über Native Messaging und einen privaten Unix-Socket an den Helfer und von dort auf die Standardeingabe von `openconnect`. Es steht in keinem Prozessargument, keiner Datei und keinem Protokoll. Die Ausgaben von `openconnect` werden verworfen; nur die gemeldete Ablaufzeit bleibt im Speicher. Ein Speicherauszug laufender Prozesse könnte Sitzungsdaten enthalten.

Thunderbird startet den Helfer nur für `unibird@mschabhuettl.github.io` (Feld `allowed_extensions` seines Manifests); der Helfer selbst prüft das nicht. Sein Verzeichnis ist nur für dich lesbar; gegen andere Programme unter demselben Benutzer ist es keine Grenze.

UniBird lässt die Verbindungssicherheit des Kontos, wie Thunderbird sie hat: Mit SSL/TLS oder STARTTLS läuft die Verschlüsselung von Thunderbird bis zum Mailserver, und der Tunnel sieht nur verschlüsselte Daten. Ein Konto ohne Verbindungssicherheit schickt seine Mail auch durch den Tunnel unverschlüsselt; das verhindert UniBird nicht.
