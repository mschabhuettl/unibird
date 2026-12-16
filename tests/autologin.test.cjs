// SPDX-License-Identifier: MPL-2.0
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function fixture({ password = "fixture-password", stored = {}, codes = ["111111", "222222", "333333"], storage = new Map(Object.entries(stored)),
  source = "twofa", otpSecret = null, token = JSON.stringify({ base: "https://2fa.test/", token: "fixture-token" }) } = {}) {
  // As the options page stores it: base and entry in storage, the token in the password store.
  if (!storage.has("twofa")) storage.set("twofa", { base: "https://2fa.test/", id: 7 });
  const pages = [];
  const filled = [];
  const requests = [];
  let code = 0;
  const browser = {
    storage: { local: {
      get: async keys => Object.fromEntries([keys].flat().filter(key => storage.has(key)).map(key => [key, storage.get(key)])),
      set: async values => { for (const [key, value] of Object.entries(values)) storage.set(key, value); },
    } },
    unibird: { password: async () => password, secret: async name => (name === "totp" ? otpSecret : token),
      hasSecret: async name => Boolean(name === "totp" ? otpSecret : token) },
    tabs: {
      executeScript: async (_id, details) => { assert.equal(details.file, "fill.js"); return [pages.shift() ?? "seen"]; },
      sendMessage: async (_id, message) => { filled.push(message); return true; },
    },
  };
  const fetch = async (url, options) => {
    requests.push({ url, headers: options.headers });
    return { ok: true, json: async () => ({ password: codes[Math.min(code++, codes.length - 1)], period: 1 }) };
  };
  const context = vm.createContext({ browser, fetch, URL, AbortSignal, setTimeout, clearTimeout, Number, Date, crypto, TextEncoder, Uint8Array, Array, URLSearchParams, DataView, ArrayBuffer, Math, String, JSON });
  for (const file of ["addon/university.js", "addon/totp.js", "addon/autologin.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context);
  const stops = [];
  const settings = { on: true, trust: false, source, twofa: { base: "https://2fa.test/", id: 7 } };
  const abort = new AbortController();
  const driver = context.AutoLogin.driver({ username: "student@edu.uni-graz.at", settings, signal: abort.signal,
    onStop: reason => stops.push(reason) });
  const visit = async (page, url = "https://login.uni-graz.at/auth/realms/UniGraz/protocol/saml") => { pages.push(page); await driver.visit({ id: 1, url }); };
  return { context, driver, visit, filled, stops, requests, settings, storage, abort };
}

test("off by default and only valid https settings switch it on", async () => {
  const off = fixture();
  assert.equal((await off.context.AutoLogin.settings()).on, false);
  const twofa = { base: "https://2fa.test", id: 3 };
  assert.equal((await fixture({ stored: { autoLogin: true, twofa } }).context.AutoLogin.settings()).on, true);
  assert.equal((await fixture({ stored: { autoLogin: true, twofa }, token: null }).context.AutoLogin.settings()).on, false);
  assert.equal((await fixture({ stored: { autoLogin: true, twofa: { ...twofa, base: "http://2fa.test" } } }).context.AutoLogin.settings()).on, false);
  assert.equal((await fixture({ stored: { autoLogin: true, twofa: { ...twofa, id: "3" } } }).context.AutoLogin.settings()).on, false);
  assert.equal((await fixture({ stored: { autoLogin: true, twofa } }).context.AutoLogin.settings()).trust, false);
});

test("fills the three known pages with the stored password, a fresh code and the chosen trust answer", async () => {
  const f = fixture();
  await f.visit("login");
  await f.visit("seen");
  await f.visit("otp");
  await f.visit("trust");
  const place = { origin: "https://login.uni-graz.at", path: "/auth/realms/UniGraz/" };
  assert.deepEqual(f.filled.map(message => ({ ...message })), [
    { page: "login", username: "student@edu.uni-graz.at", password: "fixture-password", ...place },
    { page: "otp", code: "111111", ...place },
    { page: "trust", trust: false, ...place },
  ]);
  assert.deepEqual(f.stops, []);
  assert.equal(f.requests[0].url, "https://2fa.test/api/v1/twofaccounts/7/otp");
  assert.equal(f.requests[0].headers.Authorization, "Bearer fixture-token");
  assert.equal(f.requests[0].headers.Accept, "application/json");
});

test("a refused code is never reused: one more try in the next window, then stop", async () => {
  const f = fixture({ codes: ["111111", "111111", "222222", "333333"] });
  await f.visit("otp");
  const started = Date.now();
  await f.visit("otp");
  assert.ok(Date.now() - started >= 1000, "waited for the next code window");
  await f.visit("otp");
  assert.deepEqual(f.filled.map(message => message.code), ["111111", "222222"]);
  assert.deepEqual(f.stops, ["auto_code_refused"]);
  await f.visit("otp");
  assert.equal(f.filled.length, 2);
});

test("a changed page stops at once without filling anything", async () => {
  const f = fixture();
  await f.visit("unknown");
  await f.visit("login");
  assert.deepEqual(f.filled, []);
  assert.deepEqual(f.stops, ["auto_page_changed"]);
});

test("a refused password or a missing password leaves the window to the user", async () => {
  const refused = fixture();
  await refused.visit("login");
  await refused.visit("login");
  assert.equal(refused.filled.length, 1);
  assert.deepEqual(refused.stops, ["auto_login_refused"]);
  const missing = fixture({ password: null });
  await missing.visit("login");
  assert.deepEqual(missing.filled, []);
  assert.deepEqual(missing.stops, ["auto_no_password"]);
});

test("the trust answer follows the setting", async () => {
  const f = fixture();
  f.settings.trust = true;
  await f.visit("trust");
  assert.equal(f.filled[0].trust, true);
});

test("the trust page is answered once; coming back stops the automation", async () => {
  const f = fixture();
  await f.visit("trust");
  await f.visit("trust");
  assert.equal(f.filled.length, 1);
  assert.deepEqual(f.stops, ["auto_stopped"]);
});

test("a used code is not sent again after a restart, whatever the server's clock; only a time is stored", async () => {
  const storage = new Map();
  const before = Date.now();
  const first = fixture({ storage, codes: ["111111"] });
  await first.visit("otp");
  assert.equal(first.filled[0].code, "111111");
  assert.equal([...storage.values()].some(value => JSON.stringify(value).includes("111111")), false, "the code itself is stored");
  // A full period after the use: by then the server's window of that code has ended too.
  assert.ok(storage.get("usedUntil") >= before + 1000 && storage.get("usedUntil") <= Date.now() + 1000, storage.get("usedUntil"));
  const restarted = fixture({ storage, codes: ["111111", "222222"] });
  await restarted.visit("otp");
  assert.equal(restarted.filled[0].code, "222222");
});

test("after the window closes the driver neither fills nor reports", async () => {
  const f = fixture();
  f.abort.abort();
  await f.visit("otp");
  assert.deepEqual(f.filled, []);
  assert.deepEqual(f.stops, []);
});

test("the 2FAuth permission pattern has no port", () => {
  const f = fixture();
  assert.equal(f.context.AutoLogin.pattern("https://2fa.example:8443/sub/"), "https://2fa.example/*");
  assert.equal(f.context.AutoLogin.pattern("http://2fa.example"), null);
});

// RFC 6238 SHA1 seed "12345678901234567890" in Base32, 6 digits, 1 s windows for a fast test.
const LOCAL = JSON.stringify({ secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", digits: 6, period: 1, algorithm: "SHA1" });

test("codes computed in the add-on: on only with a stored secret, no network request, the code matches RFC 6238", async () => {
  assert.equal((await fixture({ stored: { autoLogin: true, otpSource: "local" } }).context.AutoLogin.settings()).on, false);
  const on = await fixture({ stored: { autoLogin: true, otpSource: "local" }, otpSecret: LOCAL }).context.AutoLogin.settings();
  assert.equal(on.on, true);
  assert.equal(on.source, "local");
  const f = fixture({ source: "local", otpSecret: LOCAL });
  const before = Math.floor(Date.now() / 1000);
  await f.visit("otp");
  const after = Math.floor(Date.now() / 1000);
  assert.deepEqual(f.requests, []);
  const expected = [];
  for (let second = before; second <= after; second++) expected.push(await f.context.Totp.code(JSON.parse(LOCAL), second * 1000));
  assert.ok(expected.includes(f.filled[0].code), f.filled[0].code);
});

test("computed codes follow the same rules: never reused, one more try, then stop with a hint on the clock", async () => {
  const f = fixture({ source: "local", otpSecret: LOCAL });
  await f.visit("otp");
  await f.visit("otp");
  assert.notEqual(f.filled[0].code, f.filled[1].code);
  await f.visit("otp");
  assert.equal(f.filled.length, 2);
  assert.deepEqual(f.stops, ["auto_code_refused_clock"]);
  assert.equal(JSON.stringify([...f.storage.values()]).includes("GEZDGNBV"), false);
});

test("a computed-code setup without a stored secret stops instead of guessing", async () => {
  const f = fixture({ source: "local", otpSecret: null });
  await f.visit("otp");
  assert.deepEqual(f.filled, []);
  assert.deepEqual(f.stops, ["auto_code"]);
});

test("a page outside the known realm path stops at once, nothing is injected or filled", async () => {
  const f = fixture();
  await f.visit("login", "https://login.uni-graz.at/auth/realms/Other/login");
  assert.deepEqual(f.filled, []);
  assert.deepEqual(f.stops, ["auto_page_changed"]);
});

test("changed 2FAuth settings during a sign-in: the new token never goes to the old server", async () => {
  const f = fixture();
  await f.visit("login");
  f.storage.set("twofa", { base: "https://new.example/", id: 7 });
  await f.visit("otp");
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.stops, ["auto_stopped"]);
});

test("a used code is recognised after a restart with the clock moved forward", async () => {
  const storage = new Map();
  const first = fixture({ storage, codes: ["111111"] });
  await first.visit("otp");
  // The clock jumped ahead: the stored time has passed, the server still hands out the same code.
  storage.set("usedUntil", Date.now() - 1);
  const restarted = fixture({ storage, codes: ["111111", "222222"] });
  await restarted.visit("otp");
  assert.equal(restarted.filled[0].code, "222222");
});

test("a stored wait far in the future (clock was ahead, then corrected) does not block the sign-in", async () => {
  const storage = new Map([["usedUntil", Date.now() + 3600000]]);
  const f = fixture({ storage, codes: ["111111"] });
  const limit = setTimeout(() => f.abort.abort(), 3000);
  await f.visit("otp");
  clearTimeout(limit);
  assert.equal(f.filled[0]?.code, "111111", "the sign-in waited on a stale time");
});

test("stopped while the password is read: nothing is filled", async () => {
  const f = fixture();
  const read = f.context.browser.unibird.password;
  f.context.browser.unibird.password = async () => { f.abort.abort(); return read(); };
  await f.visit("login");
  assert.deepEqual(f.filled, []);
});

test("an earlier code is recognised too, not only the last one: clock set back into its window and a restart", async () => {
  const storage = new Map();
  const first = fixture({ storage, codes: ["111111", "222222"] });
  await first.visit("otp");
  await first.visit("otp");
  assert.deepEqual(first.filled.map(message => message.code), ["111111", "222222"]);
  // The clock goes back into the first code's window; the stored wait no longer applies.
  storage.set("usedUntil", Date.now() - 1);
  const restarted = fixture({ storage, codes: ["111111", "333333"] });
  await restarted.visit("otp");
  assert.equal(restarted.filled[0]?.code, "333333", "an earlier code went out again");
});

test("a token stored for another server is never sent", async () => {
  const f = fixture({ token: JSON.stringify({ base: "https://other.test/", token: "other-token" }) });
  await f.visit("otp");
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.filled, []);
  assert.deepEqual(f.stops, ["auto_stopped"]);
});
