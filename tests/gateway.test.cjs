// SPDX-License-Identifier: MPL-2.0
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

// The sign-in window: without the tabs permission a page of a foreign origin has no url.
function fixture(tabs) {
  const browser = {
    windows: { create: async () => ({ id: 1 }), remove: async () => {}, onRemoved: { addListener() {}, removeListener() {} } },
    tabs: { query: async () => tabs() },
    cookies: { remove: async () => {}, get: async () => null },
  };
  const context = vm.createContext({ browser, URL, setInterval, clearInterval, setTimeout, clearTimeout, AbortSignal });
  for (const file of ["addon/university.js", "addon/gateway.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context);
  context.Gateway.init = async () => ({ login: "https://univpn.uni-graz.at/+CSCOE+/saml/sp/login", final: "https://univpn.uni-graz.at/+CSCOE+/saml_ac_login.html",
    cookie: "acSamlv2Token", opaque: "<opaque/>" });
  return context.Gateway;
}

test("a loaded page of unknown origin in the sign-in window ends the sign-in", async () => {
  const gateway = fixture(() => [{ id: 1, status: "complete" }]);
  const controller = new AbortController();
  const result = gateway.signIn(() => {}, controller.signal).then(() => "signed in", error => error.message);
  const timer = setTimeout(() => controller.abort(), 4000);
  assert.equal(await result, "gateway_error");
  clearTimeout(timer);
});

test("a page still loading, or a known origin, does not end the sign-in", async () => {
  let calls = 0;
  const gateway = fixture(() => (++calls % 2 ? [{ id: 1, status: "loading" }] : [{ id: 1, status: "complete", url: "https://login.uni-graz.at/auth/x" }]));
  const controller = new AbortController();
  const result = gateway.signIn(() => {}, controller.signal).then(() => "signed in", error => error.message);
  setTimeout(() => controller.abort(), 3000);
  assert.equal(await result, "login_cancelled");
});

// A minute becomes a few milliseconds: the long timers of the sign-in, shortened alike.
function quick(tabs) {
  const gateway = fixture(tabs);
  const context = vm.createContext({ browser: { windows: { create: async () => ({ id: 1 }), remove: async () => {}, onRemoved: { addListener() {}, removeListener() {} } },
    tabs: { query: async () => tabs() }, cookies: { remove: async () => {}, get: async () => null } }, URL, setInterval: (fn, ms) => setInterval(fn, ms / 20), clearInterval,
    setTimeout: (fn, ms) => setTimeout(fn, ms >= 60000 ? ms / 1000 : ms), clearTimeout, AbortSignal });
  for (const file of ["addon/university.js", "addon/gateway.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context);
  context.Gateway.init = gateway.init;
  return context.Gateway;
}

test("a sign-in page that does not load within a minute ends the sign-in with its own message", async () => {
  const gateway = quick(() => [{ id: 1, status: "loading" }]);
  const result = await gateway.signIn(() => {}, new AbortController().signal).then(() => "signed in", error => error.message);
  assert.equal(result, "login_unreachable");
});

test("once a page of the sign-in loaded, the user has the full time", async () => {
  let calls = 0;
  const gateway = quick(() => (++calls === 1 ? [{ id: 1, status: "complete", url: "https://login.uni-graz.at/auth/x" }] : [{ id: 1, status: "loading" }]));
  const result = await gateway.signIn(() => {}, new AbortController().signal).then(() => "signed in", error => error.message);
  assert.equal(result, "login_timeout");
});

// The requests as the real code builds them; the answers as parsed documents.
const element = (localName, textContent = "", children = []) => ({ localName, textContent, children });
const answer = ({ root = "config-auth", type = "complete", children = [], nested = null, error = false }) => ({
  documentElement: { localName: root, getAttribute: name => (name === "type" ? type : null), children },
  querySelector: selector => (selector === "error" && error ? element("error") :
    [...children, ...(nested ? [nested] : [])].find(child => child.localName === selector) || null),
});
function signingIn(reply, token = "a&b<c>") {
  const posted = [];
  const final = "https://univpn.uni-graz.at/+CSCOE+/saml_ac_login.html";
  const browser = {
    windows: { create: async () => ({ id: 1 }), remove: async () => {}, onRemoved: { addListener() {}, removeListener() {} } },
    tabs: { query: async () => [{ url: final, status: "complete" }] },
    cookies: { remove: async () => {}, get: async () => ({ value: token }) },
  };
  const fetch = async (url, options) => { posted.push({ url, options }); return { ok: true, text: async () => String(posted.length) }; };
  class XMLSerializer { serializeToString() { return '<opaque is-for="sg"><tunnel-group>unistud</tunnel-group></opaque>'; } }
  const context = vm.createContext({ browser, fetch, XMLSerializer, URL, setInterval, clearInterval, setTimeout, clearTimeout, AbortSignal });
  for (const file of ["addon/university.js", "addon/gateway.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context);
  const values = { "auth-method": "single-sign-on-v2", "sso-v2-login": "https://univpn.uni-graz.at/+CSCOE+/saml/sp/login",
    "sso-v2-login-final": final, "sso-v2-token-cookie-name": "acSamlv2Token" };
  const documents = [
    { querySelector: selector => (selector === "client-cert-request" ? element(selector) : null) },
    { querySelector: selector => (selector === "opaque" ? element("opaque") : values[selector] ? element(selector, values[selector]) : null) },
    reply,
  ];
  context.Gateway.parse = text => documents[Number(text) - 1];
  return { gateway: context.Gateway, posted };
}
const head = type => `<?xml version="1.0" encoding="UTF-8"?><config-auth client="vpn" type="${type}" aggregate-auth-version="2">` +
  '<version who="vpn">4.10.07061</version><device-id>linux-64</device-id>';
const complete = answer({ children: [element("session-id", "1"), element("session-token", "session")] });

test("the gateway requests are sent byte for byte as AnyConnect's, the token escaped", async () => {
  const { gateway, posted } = signingIn(complete);
  assert.equal(await gateway.signIn(() => {}, new AbortController().signal), "session");
  const capabilities = "<group-access>https://univpn.uni-graz.at/</group-access><capabilities><auth-method>single-sign-on-v2</auth-method></capabilities></config-auth>";
  assert.deepEqual(posted.map(item => item.options.body), [
    head("init") + "<group-select>Studierende</group-select>" + capabilities,
    head("init") + "<group-select>Studierende</group-select><client-cert-fail/>" + capabilities,
    head("auth-reply") + '<session-token/><session-id/><opaque is-for="sg"><tunnel-group>unistud</tunnel-group></opaque>' +
      "<auth><sso-token>a&amp;b&lt;c&gt;</sso-token></auth></config-auth>",
  ]);
  for (const { url, options } of posted) {
    assert.equal(url, "https://univpn.uni-graz.at/");
    assert.equal(options.method, "POST");
    assert.deepEqual({ ...options.headers }, { "User-Agent": "AnyConnect Linux_64 4.10.07061", "Content-Type": "application/x-www-form-urlencoded",
      "X-Aggregate-Auth": "1", "X-Transcend-Version": "1" });
  }
});
test("only a complete answer with its session token at the top and no error signs in", async () => {
  for (const [name, reply] of [
    ["an error beside a token", answer({ children: [element("session-token", "session")], error: true })],
    ["a nested token", answer({ children: [element("auth")], nested: element("session-token", "session") })],
    ["another type", answer({ type: "auth-request", children: [element("session-token", "session")] })],
    ["another root", answer({ root: "other", children: [element("session-token", "session")] })],
  ]) {
    const { gateway } = signingIn(reply);
    await assert.rejects(gateway.signIn(() => {}, new AbortController().signal), /gateway_error/, name);
  }
});
test("the helper names the same AnyConnect version as the add-on", () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync("addon/university.js", "utf8") + ";this.U = UNIVERSITY;", context);
  const helper = fs.readFileSync("helper/unibird.py", "utf8").match(/"--useragent", "([^"]+)"/);
  assert.ok(helper, "the helper passes no User-Agent");
  assert.equal(helper[1], context.U.userAgent);
});
