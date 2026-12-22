# Wie der Socket des Helfers Mail im Tunnel hält

Ab Version 0.1.3 verbindet sich Thunderbird nicht mehr selbst mit dem Port des SOCKS-Proxys des Tunnels (`ocproxy`). Es verbindet sich mit einem Unix-Socket des Helfers, und der Helfer reicht jede Verbindung erst nach den unten beschriebenen Prüfungen an den Port des Proxys auf `127.0.0.1` weiter. Diese Seite enthält die Begründung, ihre Annahmen und das Gemessene.

## Modell

- Linux 5.3 oder neuer, Python 3.9 oder neuer.
- Der Angreifer ist ein anderer Benutzer auf demselben Rechner, ohne Administratorrechte. Er kann beliebig viele Sockets öffnen, jeden freien Port auf jeder Adresse mit `SO_REUSEADDR` und `SO_REUSEPORT` binden, `/proc/net/tcp` und `/proc/net/tcp6` lesen und all das beliebig zeitlich abstimmen.
- Ein Programm, das unter deinem eigenen Benutzer läuft, liegt außerhalb: Es kann Thunderbird, sein Profil oder den Helfer direkt verändern.
- Was nicht passieren darf: Ein Byte, das Thunderbird für das Uni-Konto sendet, erreicht ein Programm des anderen Benutzers oder verlässt den Rechner außerhalb des Tunnels.

## Der Weg zum Proxy und was jede Prüfung ausschließt

1. **Der Unix-Socket.** Er liegt in `$XDG_RUNTIME_DIR/unibird`, sonst in `~/.local/state/unibird`. Das Verzeichnis muss deinem Benutzer gehören, darf kein Link sein und hat die Rechte `0700`. Der Socket hat die Rechte `0600` und für jeden Tunnel einen neuen Zufallsnamen. Der Helfer fragt außerdem den Kernel, wer sich verbunden hat (`SO_PEERCRED`), und nimmt nur deinen Benutzer an. *Schließt aus:* dass ein anderer Benutzer den Socket des Helfers erreicht oder einen eigenen an seine Stelle setzt.
2. **Prüfung (a), vor dem Verbinden.** Der lauschende Socket des Proxys, so wie der Helfer ihn beim Aufbau des Tunnels festgehalten hat, steht als lauschend auf genau `127.0.0.1` am Port des Tunnels. Er gehört deinem Benutzer und wird von einem Prozess der Sitzung des Tunnels gehalten. *Schließt aus:* einen beendeten Proxy, einen Lauscher eines anderen und einen Lauscher auf einer weiteren Adresse (`0.0.0.0`, `::`).
3. **Verbinden** mit `127.0.0.1` am Port des Tunnels.
4. **Prüfung (b), das andere Ende dieser Verbindung.** In `/proc/net/tcp` und `/proc/net/tcp6` wird die Zeile gesucht, deren lokale Adresse `127.0.0.1` (oder `::ffff:127.0.0.1`) am Port des Tunnels ist und deren entfernte Adresse die Seite des Helfers ist. Sie muss deinem Benutzer gehören. Außerdem hat sie entweder noch keine Datei (Inode 0: noch in der Warteschlange des Lauschers), oder ein Prozess der Sitzung des Tunnels hält sie. Zwei Lesungen müssen das beide zeigen, die zweite nach dem Durchsuchen der Deskriptoren der Prozesse. *Schließt aus:* einen Socket, den ein anderer Benutzer an den Port gebunden hat, bevor der Proxy lauschte, und der die Verbindung durch ein gleichzeitiges TCP-Öffnen (simultaneous open) übernimmt. Der Lauscher des Proxys bleibt davon unberührt, deshalb sehen (a) und (c) allein das nicht.
5. **Prüfung (c), nach dem Verbinden:** noch einmal (a). *Schließt aus:* einen Proxy, der während des Verbindens endete.

Ein fehlgeschlagenes (a) oder (c) oder ein anderes Ende, das in (b) jemand anderem gehört, schließt die Verbindung, entfernt den Unix-Socket und beendet den Tunnel. Kann (b) es nicht sagen, wird nur diese Verbindung abgewiesen. Das passiert etwa, wenn der Proxy die Verbindung inzwischen angenommen und geschlossen hat, wenn eine Zeile deines Benutzers noch von keinem Prozess des Tunnels gehalten wird (der Proxy hat sie angenommen, aber ihren Deskriptor noch nicht erhalten; ein Programm deines eigenen Benutzers liegt ohnehin außerhalb) oder wenn sich eine Tabelle nicht lesen oder auswerten lässt. Der Helfer zählt solche Abweisungen. Ab drei innerhalb von zehn Minuten nennt das UniBird-Fenster sie, damit eine dauernde Störung nicht bloß wie kaputte Mail aussieht.

## Warum das einem anderen Benutzer kein Fenster lässt

- **Solange der Proxy lauscht**, lässt der Kernel keinen anderen Socket binden, der `127.0.0.1` an seinem Port abdeckt. Das gilt für `127.0.0.1`, `0.0.0.0`, `::` und `::ffff:127.0.0.1`, mit oder ohne `SO_REUSEADDR`. `SO_REUSEPORT` verbindet nur Sockets desselben Benutzers. Kein anderer Benutzer kann dort also lauschen, solange (a) und (c) gelten. Das ist ein Kerneltest in `tests/test_helper.py` (`KernelBindTests`).
- **Ein Socket, der gebunden wurde, bevor der Proxy lauschte**, kann nicht mehr lauschen, sobald der Proxy es tut. Mit `SO_REUSEADDR` auf beiden Seiten ist das erlaubt. Er könnte die Verbindung des Helfers trotzdem durch ein gleichzeitiges Öffnen übernehmen, denn ein verbindender Socket braucht kein listen. Seine Zeile zeigt dann den anderen Benutzer als Besitzer und einen Inode, den kein Prozess des Tunnels hält, also weist (b) ihn ab.
- **Besitzer und Inode zusammen.** Inode-Nummern kommen aus einem 32-Bit-Zähler und wiederholen sich, wenn er überläuft. Ein passender Inode allein ließe sich also von einem geduldigen Angreifer fälschen. Der Besitzer eines Sockets nicht: Ein Benutzer ohne Rechte kann einen Socket keinem anderen Benutzer geben. Eine Verbindung in der Warteschlange des Proxys, oder von ihm angenommen, trägt den Besitzer des Proxys.
- **Zeilen ohne Datei (Inode 0).** Ein Socket hat in diesen Tabellen den Inode 0, wenn keine Datei auf ihn verweist. Das sind Verbindungen in der Warteschlange eines Lauschers, geschlossene Sockets (Waisen) und Sockets in `TIME_WAIT`. Ein Deskriptor irgendwo, auch einer, der gerade zwischen Prozessen übergeben wird, hält die Datei und damit den Inode. Kein Prozess kann also aus einem solchen Socket lesen. Solche Zeilen zeigen Besitzer 0 statt dem Besitzer des Lauschers: Verbindungen in der Warteschlange auf Kerneln vor etwa 6.16, geschlossene Sockets auch auf 7.0. Deshalb nimmt (b) bei ihnen Besitzer 0 an. Der andere Benutzer kann eine solche Zeile an der richtigen Adresse nur erzeugen, indem er seinen Socket schließt, und dann liest niemand die Daten. Dass er gleich nach der Übernahme schließt, ist ein Test (`test_a_simultaneous_open_closed_at_once_leaves_a_socket_nobody_reads`).
- **Wenn der Proxy endet.** Der Helfer beobachtet den Prozess des Proxys (`pidfd`) und entfernt den Unix-Socket, sobald er endet. Eine Verbindung, die schon unterwegs ist, scheitert an (a), (b) oder (c). Thunderbird findet dann keinen Socket und sendet nichts.

## Gemessen

Kernel: 7.0 (Entwicklungsrechner), 6.8 (Ubuntu 24.04.5, Cloud-Image in einer virtuellen Maschine) und 6.1 (Debian 12, Cloud-Image in einer virtuellen Maschine). Auf beiden virtuellen Maschinen waren das echte `openconnect` und `ocproxy` der Distribution installiert.

- **Besitzer einer Verbindung in der Warteschlange:** Auf 7.0 dein eigener Benutzer, auf 6.8 und 6.1 Besitzer 0 mit Inode 0. Nach dem accept auf allen dreien dein eigener Benutzer.
- **Tests des Helfers** (`python3 -m unittest tests.test_helper`): alle bestanden auf 7.0, 6.8 und 6.1. Dazu gehören das gleichzeitige Öffnen von IPv4 und von IPv6 auf `::ffff:127.0.0.1`, der Fall mit wiederholtem Inode, der Fall mit sofortigem Schließen und die Kerneltests zum Binden.
- **Rennen auf Ebene des Helfers** (`tests/race.py 300`): Vier Clients verbinden sich laufend über den Socket. Ein anderer Benutzer bindet den Port in einer Schleife auf `127.0.0.1`, `0.0.0.0`, `::`, `::ffff:127.0.0.1` und `::1` mit `SO_REUSEADDR` und `SO_REUSEPORT`. Der Proxy wird zu einem zufälligen Zeitpunkt getötet, nachdem die ersten Antworten durchkamen. In je 300 Wiederholungen auf 7.0, 6.8 und 6.1 kamen vor dem Töten jeweils etwa 1200 Antworten durch den Tunnel, nichts erreichte das Programm des anderen Benutzers, und der andere Benutzer lauschte in allen 300 Wiederholungen auf einer abdeckenden Adresse.
- **Mit Thunderbird** 140.17.0esr, 162.0 und 163.0b4: Auf 162.0 bestand die ganze Suite mit dem endgültigen Helfer, darunter Übernahme, Rennen (drei Läufe), Neustart bei laufendem Tunnel und beide Versionsmischungen (dieses Add-on mit dem Helfer von 0.1.2, das Add-on von 0.1.2 mit diesem Helfer); keine Verbindung erreichte den Server des anderen Benutzers, und keine ging direkt. Auf 163.0b4 bestanden dieselben Fälle mit einem früheren Stand des Helfers, vor der Prüfung des anderen Endes. Auf 140.17.0esr stehen sie noch aus.

## Nicht abgedeckt

- Flatpak- und Snap-Versionen von Thunderbird (der Helfer ist aus ihnen heraus nicht erreichbar).
- Ein anderer Benutzer mit Administratorrechten und Programme deines eigenen Benutzers.
- Andere Betriebssysteme als Linux.
