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
  ]) assert.equal(policy.bypassedBy(list, target, port), expected, `${JSON.stringify(list)} for ${target}:${port}`);
});
