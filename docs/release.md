# Releasing a version

Deutsch: [release.de.md](release.de.md)

UniBird is distributed through its GitHub releases. Thunderbird finds updates through the address in the manifest (`update_url`), the file `updates.json` on `main`. Neither `updates.json` nor the files under `packaging/` are part of a package, so setting them after the release changes no sum.

## Order

1. Raise the version in `addon/manifest.json`, `package.json` and `package-lock.json`, add the version to `CHANGELOG.md`. `updates.json` and `packaging/` keep naming the published version.
2. `nice -n 19 npm run check` and the integration run (see the README).
3. Tag the commit as `v<version>`. Build from a fresh clone (`npm run build`) and create the release "UniBird <version>" with `unibird-<version>.xpi`, `unibird-helper-<version>.tar.gz` and `SHA256SUMS`. Download the uploaded files and check them with `sha256sum -c SHA256SUMS`.
4. Only then: `python3 scripts/build.py --release` on the same commit. It writes `updates.json` (version, download address in the release, `sha256` of the xpi, the Thunderbird versions from the manifest) and the helper archive's sum into `packaging/arch/PKGBUILD` and `packaging/fedora/unibird-helper.spec`. Compare the sums with the release's `SHA256SUMS`, commit these three files and push `main`. From now on, Thunderbird offers the update.

In this order, `updates.json` never names a file that is not downloadable yet. Every build checks the three files: an entry for the version being built must name the sums of the packages just built, the packaging may name a placeholder for it until the release; a newer version than the one being built fails the build.

## Helper packages

`packaging/arch/PKGBUILD` (AUR) and `packaging/fedora/unibird-helper.spec` (Copr) build the package `unibird-helper` from the helper archive of the release, with its sum fixed. They install the helper for all users as `/usr/lib/unibird/unibird.py` and the native messaging manifest into `/usr/lib/mozilla/native-messaging-hosts` (Fedora: also `/usr/lib64/mozilla/native-messaging-hosts`, as Thunderbird uses one of the two depending on its build). The state stays per user in `~/.local/state/unibird`. A helper installed with `install.py` takes precedence over the package; `uninstall.py` removes it.

- AUR: copy `PKGBUILD` into the package's AUR repository, run `makepkg --printsrcinfo > .SRCINFO`, check with `makepkg` and `namcap`, commit both and push.
- Copr: build a source package with `rpmbuild -bs` from the spec and the helper archive in `SOURCES`, then build it in the Copr project. The spec checks the archive's sum in `%prep`.

Both were built and checked in containers (Arch Linux with `makepkg` and `namcap`, Fedora with `rpmbuild` and `dnf install`); neither has been tested with a running Thunderbird.
