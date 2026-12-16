// SPDX-License-Identifier: MPL-2.0
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

// The sign-in page as fill.js sees it: a login form at the given address.
function page(href) {
  const fields = {};
  for (const id of ["username", "password", "kc-login"]) {
    fields[`#${id}`] = { value: "", clicked: false, dispatchEvent() {}, click() { this.clicked = true; } };
  }
  let listener = null;
  const window = {};
  const context = vm.createContext({ window, location: new URL(href), Event: class { constructor(type) { this.type = type; } },
    document: { querySelector: selector => fields[selector] || null },
    browser: { runtime: { onMessage: { addListener: fn => { listener = fn; } } } } });
  const result = vm.runInContext(fs.readFileSync("addon/fill.js", "utf8"), context);
  return { result, fields, send: message => listener(message) };
}
const message = { page: "login", username: "student@edu.uni-graz.at", password: "fixture-password",
  origin: "https://login.uni-graz.at", path: "/auth/realms/UniGraz/" };

test("the page itself is checked right before filling: origin and realm path", async () => {
  const known = page("https://login.uni-graz.at/auth/realms/UniGraz/login-actions/authenticate");
  assert.equal(known.result, "login");
  assert.equal(await known.send(message), true);
  assert.equal(known.fields["#password"].value, "fixture-password");
  for (const href of ["https://login.uni-graz.at/auth/realms/Other/login", "https://2fa.example/auth/realms/UniGraz/login"]) {
    const other = page(href);
    assert.equal(await other.send(message), false, href);
    assert.equal(other.fields["#password"].value, "", href);
    assert.equal(other.fields["#kc-login"].clicked, false, href);
  }
  // A message without the expected place fills nothing.
  const bare = page("https://login.uni-graz.at/auth/realms/UniGraz/login");
  assert.equal(await bare.send({ page: "login", username: "u", password: "p" }), false);
});
