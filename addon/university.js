// SPDX-License-Identifier: MPL-2.0
var UNIVERSITY = Object.freeze({
  domain: "edu.uni-graz.at",
  // Incoming mail servers of student mailboxes; an account elsewhere is not a university account,
  // whatever addresses its identities carry.
  mailHosts: ["email.uni-graz.at"],
  gateway: "https://univpn.uni-graz.at/",
  loginOrigin: "https://login.uni-graz.at",
  loginPath: "/auth/realms/UniGraz/",
  group: "Studierende",
  guide: "https://it.uni-graz.at/de/anleitungen/e-mail-postfach-in-thunderbird-einrichten/",
  // The AnyConnect version the requests and the User-Agent name.
  clientVersion: "4.10.07061",
  get userAgent() { return `AnyConnect Linux_64 ${this.clientVersion}`; },
});
