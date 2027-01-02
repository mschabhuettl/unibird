# Eine Version veröffentlichen

English: [release.md](release.md)

UniBird wird über seine GitHub-Releases verteilt. Thunderbird findet Updates über die Adresse im Manifest (`update_url`), die Datei `updates.json` auf `main`. Weder `updates.json` noch die Dateien unter `packaging/` gehören zu einem Paket; sie nach dem Release zu setzen, ändert also keine Summe.

## Reihenfolge

1. Die Version in `addon/manifest.json`, `package.json` und `package-lock.json` erhöhen, die Version in `CHANGELOG.md` eintragen. `updates.json` und `packaging/` nennen weiter die veröffentlichte Version.
2. `nice -n 19 npm run check` und der Integrationslauf (siehe README).
3. Den Commit als `v<Version>` taggen. Aus einem frischen Klon bauen (`npm run build`) und das Release „UniBird <Version>“ mit `unibird-<Version>.xpi`, `unibird-helper-<Version>.tar.gz`, `unibird-helper_<Version>_all.deb` und `SHA256SUMS` anlegen. Die hochgeladenen Dateien herunterladen und mit `sha256sum -c SHA256SUMS` prüfen.
4. Erst dann: `python3 scripts/build.py --release` auf demselben Commit, in einem sauberen Arbeitsbaum; es verweigert, wenn `HEAD` nicht der Tag `v<Version>` ist. Es schreibt `updates.json` (Version, Download-Adresse im Release, `sha256` der xpi, die Thunderbird-Versionen aus dem Manifest) und die Summe des Helferarchivs in `packaging/arch/PKGBUILD` und `packaging/fedora/unibird-helper.spec`. Die Summen mit `SHA256SUMS` des Releases vergleichen, diese drei Dateien committen und `main` pushen. Ab jetzt bietet Thunderbird das Update an.
5. Gleich danach die Version für das nächste Release erhöhen (Schritt 1): Bis dahin lässt jede Änderung am Add-on oder an der README, die im Helferarchiv liegt, den Build scheitern, weil die in Schritt 4 geschriebenen Dateien die veröffentlichten Pakete nennen.

`python3 scripts/thunderbird_versions.py` nennt die aktuelle Release-, Beta- und ESR-Fassung von Thunderbird und endet mit 1, wenn eine davon außerhalb von `strict_min_version` bis `strict_max_version` liegt. Dann vor dem nächsten Release die Integrationstests auf dieser Fassung laufen lassen und `strict_max_version` nur so weit erhöhen, wie sie bestanden haben.

`updates.json` wird nur von `--release` geschrieben, nie von Hand: Einen Eintrag für eine ältere Version prüft der Build nicht, und Thunderbird übernimmt daraus ein höheres `strict_max_version` auch für ein Paket, das ein niedrigeres angibt.

In dieser Reihenfolge nennt `updates.json` nie eine Datei, die noch nicht herunterladbar ist. Jeder Build prüft die drei Dateien: Ein Eintrag für die gebaute Version muss die Summen der eben gebauten Pakete nennen, die Paketierung darf dafür bis zum Release einen Platzhalter nennen; eine neuere Version als die gebaute lässt den Build scheitern.

## Helferpakete

`packaging/arch/PKGBUILD` (AUR) und `packaging/fedora/unibird-helper.spec` (Copr) bauen das Paket `unibird-helper` aus dem Helferarchiv des Releases, mit fest eingetragener Summe. Sie installieren den Helfer für alle Nutzer als `/usr/lib/unibird/unibird.py` und das Native-Messaging-Manifest nach `/usr/lib/mozilla/native-messaging-hosts` (Fedora: zusätzlich `/usr/lib64/mozilla/native-messaging-hosts`, weil Thunderbird je nach Build eines der beiden nutzt). Der Zustand bleibt je Nutzer in `~/.local/state/unibird`. Ein mit `install.py` installierter Helfer hat Vorrang vor dem Paket; `uninstall.py` entfernt ihn.

- AUR: `PKGBUILD` in das AUR-Repository des Pakets kopieren, `makepkg --printsrcinfo > .SRCINFO` ausführen, mit `makepkg` und `namcap` prüfen, beides committen und pushen.
- Copr: mit `rpmbuild -bs` aus der Spec und dem Helferarchiv in `SOURCES` ein Quellpaket bauen, dann im Copr-Projekt bauen. Die Spec prüft die Summe des Archivs in `%prep`.

`npm run build` baut daneben `unibird-helper_<Version>_all.deb` für Debian und Ubuntu mit denselben Pfaden; es kommt als Datei auf die Release-Seite, ein eigenes Paketlager gibt es nicht. In Containern installiert und geprüft (Debian stable, Ubuntu 24.04: `apt install`, Antwort des Helfers, Entfernen); in einem Debian-Container außerdem installiert und mit Thunderbird 162 aus dessen Archiv gegen die lokalen Testdienste betrieben (der Integrationsfall `auto` mit `UNIBIRD_SYSTEM_HELPER=1`, der den Helfer des Pakets nimmt), danach entfernt.

AUR und Copr wurden in Containern gebaut und geprüft (Arch Linux mit `makepkg` und `namcap`, Fedora mit `rpmbuild` und `dnf install`); beide außerdem aus dem Helfer-Archiv gebaut, installiert und mit Thunderbird 162 aus dessen Archiv gegen die lokalen Testdienste betrieben (`UNIBIRD_SYSTEM_HELPER=1`), danach entfernt. Keines der Pakete wurde am echten Gateway ausprobiert.
