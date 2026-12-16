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
test("a \"No proxy for\" entry that Thunderbird applies to a host is found as it matches", () => {
  const host = "email.uni-graz.at";
  for (const [list, expected] of [
    ["email.uni-graz.at", "email.uni-graz.at"],
    ["EMAIL.UNI-GRAZ.AT", "EMAIL.UNI-GRAZ.AT"],
    ["uni-graz.at", "uni-graz.at"],
    [".uni-graz.at", ".uni-graz.at"],
    ["*.uni-graz.at", "*.uni-graz.at"],
    ["*", "*"],
    ["graz.at", null],
    ["mail.uni-graz.at", null],
    ["ni-graz.at", null],
    ["uni-graz.at.example.org", null],
    ["email.uni-graz.at:993", "email.uni-graz.at:993"],
    ["email.uni-graz.at:587", null],
    ["uni-graz.at:993", "uni-graz.at:993"],
    ["<local>", null],
    ["localhost, 127.0.0.1", null],
    ["localhost,  example.org ,uni-graz.at", "uni-graz.at"],
    ["localhost example.org\tuni-graz.at", "uni-graz.at"],
    ["", null],
  ]) assert.equal(policy.bypassedBy(list, host, 993), expected, JSON.stringify(list));
  assert.equal(policy.bypassedBy("<local>", "intranet", 993), "<local>");
  assert.equal(policy.bypassedBy("127.0.0.0/8", "127.0.0.2", 993), "127.0.0.0/8");
  assert.equal(policy.bypassedBy("127.0.0.2", "127.0.0.2", 993), "127.0.0.2");
  assert.equal(policy.bypassedBy("10.0.0.0/8", "127.0.0.2", 993), null);
  assert.equal(policy.bypassedBy("127.0.0.0/8", host, 993), null, "a network does not cover a name");
});
