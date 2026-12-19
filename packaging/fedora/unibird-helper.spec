# SPDX-License-Identifier: MPL-2.0
%global sha256 3dffb4ec156a46b158bb65fbfe2b069f4f65f3ade3f4680e0348a49810c7da05

Name:           unibird-helper
Version:        0.1.2
Release:        1%{?dist}
Summary:        Native messaging helper of the UniBird Thunderbird add-on
License:        MPL-2.0
URL:            https://github.com/mschabhuettl/unibird
Source0:        %{url}/releases/download/v%{version}/unibird-helper-%{version}.tar.gz
BuildArch:      noarch
Requires:       python3
Requires:       openconnect
Requires:       ocproxy
Requires:       mozilla-filesystem

%description
The helper of the UniBird Thunderbird add-on. It starts openconnect with ocproxy
for the uniVPN of the University of Graz and offers the tunnel to Thunderbird as
a local SOCKS5 proxy. UniBird is an independent project, not an offering of the
university.

%prep
echo "%{sha256}  %{SOURCE0}" | sha256sum -c -
%autosetup -n unibird-helper-%{version}

%build

%install
install -Dm755 unibird.py %{buildroot}%{_prefix}/lib/unibird/unibird.py
# Thunderbird looks in one of the two, depending on how it was built.
for dir in lib lib64; do
  install -d %{buildroot}%{_prefix}/$dir/mozilla/native-messaging-hosts
  cat > %{buildroot}%{_prefix}/$dir/mozilla/native-messaging-hosts/at.unibird.vpn.json <<'JSON'
{
  "name": "at.unibird.vpn",
  "description": "UniBird VPN-Helfer",
  "path": "/usr/lib/unibird/unibird.py",
  "type": "stdio",
  "allowed_extensions": ["unibird@mschabhuettl.github.io"]
}
JSON
done

%files
%license LICENSE
%doc README.md README.de.md
%{_prefix}/lib/unibird/
%{_prefix}/lib/mozilla/native-messaging-hosts/at.unibird.vpn.json
%{_prefix}/lib64/mozilla/native-messaging-hosts/at.unibird.vpn.json

%changelog
* Thu Dec 17 2026 Matthias Schabhüttl <63157170+mschabhuettl@users.noreply.github.com> - 0.1.2-1
- First package.
