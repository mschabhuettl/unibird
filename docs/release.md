# Releasing a version

Deutsch: [release.de.md](release.de.md)

UniBird is distributed through its GitHub releases. Thunderbird finds updates through the address in the manifest (`update_url`), the file `updates.json` on `main`. Neither `updates.json` nor the files under `packaging/` are part of a package, so setting them after the release changes no sum.

## Order

1. Raise the version in `addon/manifest.json`, `package.json` and `package-lock.json`, add the version to `CHANGELOG.md`. `updates.json` and `packaging/` keep naming the published version.
2. `nice -n 19 npm run check` and the integration run (see the README).
3. Tag the commit as `v<version>`. Build from a fresh clone (`npm run build`) and create the release "UniBird <version>" with `unibird-<version>.xpi`, `unibird-helper-<version>.tar.gz`, `unibird-helper_<version>_all.deb` and `SHA256SUMS`. Download the uploaded files and check them with `sha256sum -c SHA256SUMS`.
4. Only then: `python3 scripts/build.py --release` on the same commit, in a clean working tree; it refuses unless `HEAD` is the tag `v<version>`. It writes `updates.json` (version, download address in the release, `sha256` of the xpi, the Thunderbird versions from the manifest) and the helper archive's sum into `packaging/arch/PKGBUILD` and `packaging/fedora/unibird-helper.spec`. Compare the sums with the release's `SHA256SUMS`, commit these three files and push `main`. From now on, Thunderbird offers the update.
5. At once after that, raise the version for the next release (step 1): until then, every change to the add-on or to the README, which is in the helper archive, fails the build, because the files written in step 4 name the published packages.

`python3 scripts/thunderbird_versions.py` names Thunderbird's current release, beta and ESR and exits 1 if one of them is outside `strict_min_version` to `strict_max_version`. Then run the integration tests on that version before the next release, and raise `strict_max_version` only as far as they passed.

`updates.json` is written only by `--release`, never by hand: an entry for an older version is not checked by the build, and Thunderbird takes a higher `strict_max_version` from it even for a package that declares a lower one.

In this order, `updates.json` never names a file that is not downloadable yet. Every build checks the three files: an entry for the version being built must name the sums of the packages just built, the packaging may name a placeholder for it until the release; a newer version than the one being built fails the build.

## Helper packages

`packaging/arch/PKGBUILD` (AUR) and `packaging/fedora/unibird-helper.spec` (Copr) build the package `unibird-helper` from the helper archive of the release, with its sum fixed. They install the helper for all users as `/usr/lib/unibird/unibird.py` and the native messaging manifest into `/usr/lib/mozilla/native-messaging-hosts` (Fedora: also `/usr/lib64/mozilla/native-messaging-hosts`, as Thunderbird uses one of the two depending on its build). The state stays per user in `~/.local/state/unibird`. A helper installed with `install.py` takes precedence over the package; `uninstall.py` removes it.

- AUR: copy `PKGBUILD` into the package's AUR repository, run `makepkg --printsrcinfo > .SRCINFO`, check with `makepkg` and `namcap`, commit both and push.
- Copr: build a source package with `rpmbuild -bs` from the spec and the helper archive in `SOURCES`, then build it in the Copr project. The spec checks the archive's sum in `%prep`.

`npm run build` also builds `unibird-helper_<version>_all.deb` for Debian and Ubuntu with the same paths; it goes onto the release page as a file, there is no package repository. Installed and checked in containers (Debian stable, Ubuntu 24.04: `apt install`, the helper's answer, removal); in a Debian container also installed and run with Thunderbird 162 from its archive against the local test services (the integration case `auto` with `UNIBIRD_SYSTEM_HELPER=1`, which uses the helper of the package), then removed.

The AUR and Copr packages were built and checked in containers (Arch Linux with `makepkg` and `namcap`, Fedora with `rpmbuild` and `dnf install`); both were also built from the helper archive, installed and run with Thunderbird 162 from its archive against the local test services (`UNIBIRD_SYSTEM_HELPER=1`), then removed. None of the packages has been tried at the real gateway.
