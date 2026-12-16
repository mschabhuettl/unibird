// SPDX-License-Identifier: MPL-2.0
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const context = vm.createContext({});
vm.runInContext(fs.readFileSync("addon/policy.js", "utf8"), context);
const policy = context.Policy;
const domain = "edu.uni-graz.at";
test("university addresses: exact domain only", () => {
  assert.equal(policy.isUniversity("test@EDU.UNI-GRAZ.AT", domain), true);
  assert.equal(policy.isUniversity("test@edu.uni-graz.at.evil.test", domain), false);
  for (const address of ["@edu.uni-graz.at", "a@b@edu.uni-graz.at", "x@edu.uni-graz.at."]) assert.equal(policy.isUniversity(address, domain), false);
});
test("routing requires both exact host and mail port", () => {
  const rules = [{ host: "mail.test", port: 993 }, { host: "mail.test", port: 587 }];
  assert.equal(policy.matches(rules, "MAIL.test", 993), true);
  assert.equal(policy.matches(rules, "mail.test", 587), true);
  assert.equal(policy.matches(rules, "mail.test", 443), false);
  assert.equal(policy.matches(rules, "other.test", 993), false);
});
test("a \"No proxy for\" entry is matched as Thunderbird parses and applies it", () => {
  const host = "email.uni-graz.at";
  // [list, host, port, expected entry or null]
  for (const [list, target, port, expected] of [
    ["email.uni-graz.at", host, 993, "email.uni-graz.at"],
    ["EMAIL.UNI-GRAZ.AT", host, 993, "EMAIL.UNI-GRAZ.AT"],
    // The host as a channel may give it, in mixed case.
    ["email.uni-graz.at", "Email.UNI-Graz.at", 993, "email.uni-graz.at"],
    [".uni-graz.at", "EMAIL.uni-graz.AT", 993, ".uni-graz.at"],
    ["uni-graz.at", host, 993, "uni-graz.at"],
    ["uni-graz.at", "uni-graz.at", 993, "uni-graz.at"],
    // A leading dot, also from "*.", covers subdomains only.
    [".uni-graz.at", host, 993, ".uni-graz.at"],
    [".uni-graz.at", "uni-graz.at", 993, null],
    ["*.uni-graz.at", host, 993, "*.uni-graz.at"],
    ["*.uni-graz.at", "uni-graz.at", 993, null],
    ["*uni-graz.at", host, 993, "*uni-graz.at"],
    // A single star is dropped by Thunderbird.
    ["*", host, 993, null],
    ["graz.at", host, 993, null],
    ["ni-graz.at", host, 993, null],
    ["mail.uni-graz.at", host, 993, null],
    ["uni-graz.at.example.org", host, 993, null],
    // Ports: one that cannot be read, is empty or 0 restricts nothing.
    ["email.uni-graz.at:993", host, 993, "email.uni-graz.at:993"],
    ["email.uni-graz.at:587", host, 993, null],
    ["email.uni-graz.at:0", host, 993, "email.uni-graz.at:0"],
    ["email.uni-graz.at:", host, 993, "email.uni-graz.at:"],
    ["email.uni-graz.at:imaps", host, 993, "email.uni-graz.at:imaps"],
    // A mask on a name keeps the name.
    ["uni-graz.at/24", host, 993, "uni-graz.at/24"],
    ["uni-graz.at/", host, 993, "uni-graz.at/"],
    ["uni-graz.at/24:587", host, 993, null],
    // <local>: names without a dot, whatever port it names.
    ["<local>", host, 993, null],
    ["<local>", "intranet", 993, "<local>"],
    ["<LOCAL>:993", "intranet", 587, "<LOCAL>:993"],
    // Lists.
    ["localhost, 127.0.0.1", host, 993, null],
    ["localhost,  example.org ,uni-graz.at", host, 993, "uni-graz.at"],
    ["localhost example.org\tuni-graz.at", host, 993, "uni-graz.at"],
    [",,", host, 993, null],
    ["", host, 993, null],
    // IP filters apply to IP hosts only.
    ["127.0.0.2", "127.0.0.2", 993, "127.0.0.2"],
    ["127.0.0.0/8", "127.0.0.2", 993, "127.0.0.0/8"],
    ["127.0.0.0/8:993", "127.0.0.2", 993, "127.0.0.0/8:993"],
    ["127.0.0.0/8:587", "127.0.0.2", 993, null],
    ["10.0.0.0/8", "127.0.0.2", 993, null],
    ["127.0.0.0/8", host, 993, null],
    ["0.0.0.0/0", "127.0.0.2", 993, null],
    ["127.0.0.2/", "127.0.0.2", 993, "127.0.0.2/"],
    ["[::1]", "::1", 993, "[::1]"],
    ["[::1]:993", "::1", 993, "[::1]:993"],
    ["[::1]:587", "::1", 993, null],
    ["[2001:db8::]/32", "2001:db8:1::5", 993, "[2001:db8::]/32"],
    ["[2001:db8::]/32", "2001:db9::5", 993, null],
    ["[::ffff:127.0.0.0]/104", "127.0.0.2", 993, "[::ffff:127.0.0.0]/104"],
    // A scope id goes to getaddrinfo with IPv6 present, else to pr_inet_aton, which stops at white space.
    ["192.0.2.2\n%bad", "192.0.2.2", 993, "192.0.2.2\n%bad"],
    // pr_inet_aton wants a digit only in the last part.
    ["127.0x.0.2", "127.0.0.2", 993, "127.0x.0.2"],
    ["0177.0.0x.2", "127.0.0.2", 993, "0177.0.0x.2"],
    // A mask beyond 128 bits is undefined in proxy_MaskIPv6Addr: in doubt it covers every address.
    ["10.0.0.0/129", "127.0.0.2", 993, "10.0.0.0/129"],
    ["[2001:db8::]/200", "::1", 993, "[2001:db8::]/200"],
    ["10.0.0.0/129", "email.uni-graz.at", 993, null],
  ]) assert.equal(policy.bypassedBy(list, target, port), expected, `${JSON.stringify(list)} for ${target}:${port}`);
});
test("Policy.bypassedBy agrees with a transcription of Thunderbird's parser on random lists", () => {
  const { bypassed } = require("./no-proxy-oracle.cjs");
  let seed = 0x5eed1234;
  const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = items => items[Math.floor(random() * items.length)];
  const names = ["email.uni-graz.at", "EMAIL.Uni-Graz.AT", "uni-graz.at", ".uni-graz.at", "*.uni-graz.at", "*uni-graz.at", "**.uni-graz.at",
    ".email.uni-graz.at", "graz.at", "ni-graz.at", "mail.uni-graz.at", "*", "**", ".", "*.", "<local>", "<LOCAL>", "intranet", "imap://email.uni-graz.at/",
    "127.0.0.2", "127.2", "0x7f.0.0.2", "0177.0.0.2", "2130706434", "127.0.0.0", "10.0.0.0", "::1", "[::1]", "[::ffff:127.0.0.2]", "::ffff:7f00:2",
    "[2001:db8::]", "2001:db8::", "fe80::1%25eth0", "", "x"];
  const suffixes = ["", "", "", ":993", ":587", ":0", ":", ":imaps", ":993z", ":p993", ":-993", ":+993", ":99999999999", ":x993",
    "/8", "/24", "/0", "/", "/104", "/120", "/33", "/65536", "/65544", "/-1", "/8:993", ":993/8", "/", "]", "["];
  const separators = [",", " ", "\t", "\n", "\r\n", ", ", ",,", "", " ,\t"];
  const noise = "[]:/.*,-x0129af<> \t\n%";
  const hosts = ["email.uni-graz.at", "uni-graz.at", "intranet", "127.0.0.2", "::1", "2001:db8::5", "::ffff:127.0.0.2"];
  const misses = [], broad = [];
  for (let round = 0; round < 300000; round++) {
    let list = "";
    for (let n = 1 + Math.floor(random() * 3); n > 0; n--) {
      let entry = pick(names) + pick(suffixes);
      if (random() < 0.15) { const at = Math.floor(random() * (entry.length + 1)); entry = entry.slice(0, at) + pick(noise) + entry.slice(at); }
      list += (list ? pick(separators) : "") + entry;
    }
    const host = pick(hosts), port = pick([993, 587, 465]);
    const expected = bypassed(list, host, port), actual = policy.bypassedBy(list, host, port) !== null;
    if (expected && !actual) misses.push([list, host, port]);
    if (!expected && actual) broad.push([list, host, port]);
  }
  assert.deepEqual(misses.slice(0, 5), [], `${misses.length} entries Thunderbird applies were missed`);
  assert.deepEqual(broad.slice(0, 5), [], `${broad.length} entries Thunderbird ignores were counted`);
});
test("addresses are recognized wherever NSPR's PR_StringToNetAddr reads them, with IPv6 present or absent", () => {
  // Generated by scripts/nspr-reference.py with PR_StringToNetAddr of libnspr4.so from Thunderbird 140.17.0esr and 162.0.
  const { cases } = JSON.parse(fs.readFileSync("tests/nspr-addresses.json", "utf8"));
  const { bypassed } = require("./no-proxy-oracle.cjs");
  const misses = [];
  for (const { text, getaddrinfo, fallback } of cases) {
    for (const parsed of [getaddrinfo, fallback].filter(Boolean)) {
      // The string as host against the address as entry, and, where it can be an entry, the reverse.
      const checks = [[parsed.family === 10 ? `[${parsed.address}]` : parsed.address, text]];
      if (!/[ \t,/[\]]/.test(text)) checks.push([text.includes(":") ? `[${text}]` : text, parsed.address]);
      for (const [entry, host] of checks) {
        if (policy.bypassedBy(entry, host, 993) === null) misses.push(["policy", entry, host]);
        if (!bypassed(entry, host, 993)) misses.push(["oracle", entry, host]);
      }
    }
  }
  assert.ok(cases.length >= 150);
  assert.deepEqual(misses, []);
});
