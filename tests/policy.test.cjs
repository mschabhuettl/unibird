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
