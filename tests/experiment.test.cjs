// SPDX-License-Identifier: MPL-2.0
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const os = require("node:os");
const path = require("node:path");
function fixture({ initial = [], late = false, before = null, clocks = "Cu" } = {}) {
  const prefs = new Map([["mail.server.server1.login_at_startup", true], ["mail.server.server2.login_at_startup", true], ...initial]);
  const incoming = { key: "server1", type: "imap", hostName: "mail.test", username: "fixture", prettyName: "Uni", port: 993, socketType: 3, closeCachedConnections() {}, performBiff() {} };
  const account = { key: "account1", incomingServer: incoming, identities: [{ key: "id1", email: "test@edu.uni-graz.at" }] };
  // The university address as a send-as identity of a foreign mailbox: not a university account.
  const foreignServer = { key: "server2", type: "imap", hostName: "imap.example.com", prettyName: "Private", port: 993, socketType: 3, closeCachedConnections() {}, performBiff() {} };
  const foreignAccount = { key: "account2", incomingServer: foreignServer, identities: [{ key: "id2", email: "test@edu.uni-graz.at" }] };
  // late: the university account is set up only after the add-on started.
  const accounts = late ? [foreignAccount] : [account, foreignAccount];
  let registered, closed = false, position, listener = null, addonListener = null, serverListener = null, timer = null;
  // Every add-on listener; addonListener is the add-on's own, added first.
  const addonListeners = new Set();
  const observers = new Map();
  // The monotonic clock: Cu.now() as in 140, ChromeUtils.now() as in 153 and later, or none.
  const clock = { now: 1000 };
  const messages = [];
  const accepted = [];
  const pendingProbes = [];
  // reads: how often the accounts are listed, as a check does; hook runs on each.
  const reads = { count: 0, hook: null, dispatched: 0 };
  const transports = [];
  const probeProxies = [];
  const pps = { newProxyInfo: (type, host, port, user, pass, flags, timeout, failover) => ({ type, host, port, flags, failover }),
    registerChannelFilter: (filter, priority) => { registered = filter; position = priority; order.push("filter"); }, unregisterChannelFilter: filter => { if (registered === filter) registered = null; } };
  let observer, proxyObserver = null;
  const notified = [];
  // Filter registrations and notifications, in the order they happen.
  const order = [];
  // The main mail window, as Services.wm finds it.
  const windows = { mail: null };
  // The password store with one entry per secret of the automatic sign-in.
  const logins = [{ origin: "chrome://unibird", httpRealm: "UniBird totp" }, { origin: "chrome://unibird", httpRealm: "UniBird twofa" },
    { origin: "imap://mail.test", httpRealm: "imap://mail.test" }];
  const services = { console: { logStringMessage: message => messages.push(message) }, logins: {
    searchLoginsAsync: async query => logins.filter(login => login.origin === query.origin && login.httpRealm === query.httpRealm),
    removeLoginAsync: async login => { logins.splice(logins.indexOf(login), 1); },
  }, dirsvc: { get: () => ({ path: path.join(os.tmpdir(), "unibird-no-profile") }) }, wm: { getMostRecentWindow: type => type === "mail:3pane" ? windows.mail : null }, obs: { notifyObservers: (_subject, topic) => { notified.push(topic); order.push(topic); for (const value of [...(observers.get(topic) || [])]) value.observe(null, topic, null); },
    addObserver: (value, topic) => observers.set(topic, new Set([...(observers.get(topic) || []), value])), removeObserver: (value, topic) => observers.get(topic)?.delete(value) }, tm: { currentThread: {}, dispatchToMainThread: fn => { if (reads.dispatchFails) throw new Error("NS_ERROR_FAILURE"); reads.dispatched++; setImmediate(fn); } }, io: { getProtocolHandler: () => ({ defaultPort: 993 }) }, prefs: {
    addObserver: (prefix, value) => { if (prefix === "network.proxy.no_proxies_on") proxyObserver = value; else observer = value; },
    removeObserver: prefix => { if (prefix === "network.proxy.no_proxies_on") proxyObserver = null; else observer = null; },
    getStringPref: (key, fallback) => prefs.get(key) ?? fallback,
    setStringPref: (key, value) => prefs.set(key, value), savePrefFile() {},
    prefHasUserValue: key => prefs.has(key), getBoolPref: key => prefs.get(key),
    setBoolPref: (key, value) => prefs.set(key, value), clearUserPref: key => prefs.delete(key),
  }, scriptloader: { loadSubScript: (path, scope) => vm.runInNewContext(fs.readFileSync(`addon/${path}`, "utf8"), scope) } };
  const ci = { nsIProxyInfo: { TRANSPARENT_PROXY_RESOLVES_HOST: 1 }, nsIMsgWindow: {}, nsITimer: { TYPE_ONE_SHOT: 0 } };
  const context = vm.createContext({ Services: services,
    IOUtils: { exists: async file => fs.existsSync(file), readUTF8: async file => fs.readFileSync(file, "utf8"), writeUTF8: async (file, text) => fs.writeFileSync(file, text) },
    PathUtils: { join: (...parts) => path.join(...parts) },
    ChromeUtils: { ...(clocks === "ChromeUtils" ? { now: () => clock.now } : {}), importESModule: path => path.includes("AddonManager") ? { AddonManager: { addAddonListener: value => { addonListener ??= value; addonListeners.add(value); }, removeAddonListener: value => { addonListeners.delete(value); if (value === addonListener) addonListener = null; } } } :
      path.includes("ExtensionCommon") ? { ExtensionCommon: { ExtensionAPI: class {}, EventManager: class {
        constructor({ register }) { this.register = register; }
        api() { return { addListener: listener => { this.unregister = this.register({ async: (...args) => listener(...args) }); }, removeListener: () => this.unregister?.() }; }
      } } } : path.includes("MailServices") ?
      { MailServices: { accounts: { getAccount: key => accounts.find(item => item.key === String(key)), get accounts() { reads.count++; reads.hook?.(); return accounts; }, allServers: [incoming, foreignServer],
        addIncomingServerListener: value => { serverListener = value; }, removeIncomingServerListener: () => { serverListener = null; } }, outgoingServer: { getServerByIdentity: identity => identity.smtp ? { QueryInterface: () => identity.smtp } : prefs.get("mail.smtp.defaultserver") === "none" ? null : ({ QueryInterface() { if (prefs.get("mail.smtp.defaultserver") === "throw") throw Object.assign(new Error("NS_ERROR_NO_INTERFACE"), { result: 0x80004002 }); return prefs.get("mail.smtp.defaultserver") === "foreign" ? { hostname: "smtp.example.com", port: 587, socketType: 2 } : prefs.get("mail.smtp.defaultserver") === "smtp2" ?
        { hostname: "mail.test", port: 2525, socketType: 2 } : { hostname: "mail.test", port: 587, socketType: 2 }; } }) } } } : { setTimeout, clearTimeout }, generateQI() {} },
    Cc: new Proxy({}, { get: (_, name) => name.includes("protocol-proxy") ? { getService: () => pps } : name.includes("socket-transport") ? { getService: () => ({
        // Each pending probe delivers one read event; null ends the stream.
        createTransport: (types, _host, _port, proxyInfo) => { transports.push([...types]); probeProxies.push(proxyInfo); return { close() {}, openInputStream: () => { const input = { data: "", ended: false, QueryInterface() { return this; }, close() {},
          available() { if (input.ended && !input.data) throw new Error("NS_BASE_STREAM_CLOSED"); return input.data.length; },
          asyncWait(callback) { pendingProbes.push((data = "* OK IMAP ready\r\n") => { if (data === null) input.ended = true; else input.data += data; callback.onInputStreamReady(input); }); } }; return input; } }; }
      }) } : name.includes("timer") ? { createInstance: () => ({ initWithCallback(callback, ms) { timer = { callback, ms }; }, cancel() { timer = null; } }) } :
      name.includes("scriptableinputstream") ? { createInstance: () => ({ init(stream) { this.stream = stream; },
        read(count) { const part = this.stream.data.slice(0, count); this.stream.data = this.stream.data.slice(count); return part; } }) } :
      { createInstance: () => ({ init() {}, port: 43210, asyncListen(value) { listener = value; }, close() { closed = true; listener = null; } }) } }),
    Ci: ci, Cr: { NS_OK: 0, NS_ERROR_NO_INTERFACE: 0x80004002 }, Cu: clocks === "Cu" ? { now: () => clock.now } : {},
    // Without a monotonic clock, the wall clock stands in.
    ...(clocks === "none" ? { Date: class extends Date { static now() { return clock.now; } } } : {}),
  });
  // The fixture's university mail server stands in for the real one.
  const university = fs.readFileSync("addon/university.js", "utf8").replace('"email.uni-graz.at"', '"mail.test"');
  assert.notEqual(university, fs.readFileSync("addon/university.js", "utf8"));
  vm.runInContext(university, context);
  for (const file of ["policy.js", "experiment/api.js"]) vm.runInContext(fs.readFileSync(`addon/${file}`, "utf8"), context);
  const extension = new context.unibird();
  extension.extension = { id: "unibird@mschabhuettl.github.io", rootURI: { resolve: path => path } };
  // before: changes made while Thunderbird was closed.
  before?.({ account, incoming, accounts, services });
  extension.onStartup();
  // A connection to the dead port: the listener must take it and close it at once.
  const connect = () => { const transport = { closed: false, close() { this.closed = true; } }; listener?.onSocketAccepted(null, transport); accepted.push(transport); return transport; };
  return { extension, api: extension.getAPI().unibird, reads, prefs, incoming, pendingProbes, position: () => position, changed: name => observer?.observe(null, "nsPref:changed", name), proxyListChanged: () => proxyObserver?.observe(null, "nsPref:changed", "network.proxy.no_proxies_on"), serverLoaded: server => serverListener?.onServerLoaded(server), transports, probeProxies,
    watching: () => ({ observer: observer !== null, servers: serverListener !== null, proxyList: proxyObserver !== null }), filter: () => registered, closed: () => closed, listening: () => listener !== null, connect, addons: () => addonListener, addonEvent: (name, addon) => [...addonListeners].forEach(value => value[name]?.(addon)), addonCount: () => addonListeners.size,
    run: code => vm.runInContext(code, context), timer: () => timer, clock, messages, order, observing: topic => observers.get(topic)?.size ?? 0, notified, logins, account, accounts, windows, ci, services };
}
test("fail closed before login, remote DNS, no failover; unrelated channels preserved", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const apply = uri => new Promise(resolve => f.filter().applyFilter({ URI: uri }, null, { onProxyFilterResult: resolve }));
  const blocked = await apply({ asciiHost: "mail.test", port: 993 });
  assert.equal(blocked.host, "127.0.0.1");
  assert.equal(blocked.port, 43210);
  assert.equal(blocked.flags, 1);
  assert.equal(blocked.failover, null);
  assert.equal(await apply({ asciiHost: "mail.test", port: 443 }), null);
  assert.equal(await apply({ asciiHost: "other.test", port: 993 }), null);
  assert.equal((await apply({ get asciiHost() { throw new Error("forced"); } })).port, 43210);
  await f.api.choose("account1", false);
  assert.equal(await apply({ asciiHost: "mail.test", port: 993 }), null);
  f.extension.onShutdown(false);
  assert.equal(f.filter(), null);
  assert.equal(f.closed(), true);
});
test("the fetch after connecting is interactive, so Thunderbird asks for a missing password", async () => {
  const f = fixture();
  const biffs = [];
  f.incoming.performBiff = value => biffs.push(value);
  await f.api.choose("account1", true);
  const connected = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await connected, true);
  const msgWindow = {};
  f.windows.mail = { msgWindow };
  await f.api.checkMail(true);
  // Without a main window nothing fails: the fetch is not interactive.
  f.windows.mail = null;
  await f.api.checkMail(true);
  // Thunderbird 162 has no nsIMsgWindow; a flag makes the fetch interactive, only with a mail window.
  delete f.ci.nsIMsgWindow;
  await f.api.checkMail(true);
  f.windows.mail = {};
  await f.api.checkMail(true);
  // The periodic fetch never asks: a cancelled prompt does not come back every five minutes.
  await f.api.checkMail(false);
  f.ci.nsIMsgWindow = {};
  f.windows.mail = { msgWindow };
  await f.api.checkMail(false);
  assert.deepEqual(biffs.slice(4), [false, null]);
  assert.equal(biffs.length, 6);
  assert.equal(biffs[0], msgWindow);
  assert.equal(biffs[1], null);
  assert.equal(biffs[2], false);
  assert.equal(biffs[3], true);
});
test("the fetch after connecting is logged with what can hold it back, also when it is skipped", async () => {
  const f = fixture();
  let biffing = false;
  f.incoming.performBiff = () => { biffing = true; };
  Object.defineProperty(f.incoming, "performingBiff", { get: () => biffing });
  f.incoming.serverBusy = false;
  f.services.io.offline = false;
  await f.api.choose("account1", true);
  await f.api.checkMail(true);
  assert.match(f.messages.at(-1), /^UniBird: fetch after connecting skipped \(no route\); offline false, server busy false, biff running false$/);
  const connected = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await connected, true);
  f.services.io.offline = true;
  await f.api.checkMail(true);
  // The flags as they were before the fetch was started.
  assert.match(f.messages.at(-1), /^UniBird: fetch after connecting started; offline true, server busy false, biff running false$/);
  f.prefs.set("network.proxy.no_proxies_on", "mail.test");
  await f.api.checkMail(true);
  assert.match(f.messages.at(-1), /^UniBird: fetch after connecting skipped \(No proxy for\); offline true, server busy false, biff running true$/);
  // The periodic fetch writes nothing.
  const count = f.messages.length;
  await f.api.checkMail(false);
  assert.equal(f.messages.length, count);
});
test("a Thunderbird in a Snap or Flatpak is named by the environment those set", async () => {
  const f = fixture();
  const variables = new Map();
  f.services.env = { get: name => variables.get(name) ?? "", exists: name => variables.has(name) };
  assert.equal(await f.api.sandbox(), "");
  variables.set("FLATPAK_ID", "org.mozilla.Thunderbird");
  assert.equal(await f.api.sandbox(), "Flatpak");
  variables.clear();
  variables.set("SNAP", "/snap/thunderbird/123");
  assert.equal(await f.api.sandbox(), "Snap");
});
test("UniBird enters itself in Thunderbird's list of allowed Experiment add-ons only when asked, and keeps the other entries", async () => {
  const f = fixture();
  const key = "extensions.experiments.allowed";
  const defaults = new Map([["app.update.channel", "release"], [key, "tbpro-add-on@thunderbird.net,owl@beonex.com"]]);
  f.services.prefs.getDefaultBranch = () => ({ getCharPref: (name, fallback) => defaults.get(name) ?? fallback, getStringPref: (name, fallback) => defaults.get(name) ?? fallback });
  f.services.prefs.getStringPref = (name, fallback) => f.prefs.get(name) ?? defaults.get(name) ?? fallback;
  assert.deepEqual({ ...await f.api.allowance() }, { channel: "release", allowed: false });
  assert.equal(f.prefs.has(key), false);
  await f.api.allow(true);
  assert.equal(f.prefs.get(key), "tbpro-add-on@thunderbird.net,owl@beonex.com,unibird@mschabhuettl.github.io");
  assert.deepEqual({ ...await f.api.allowance() }, { channel: "release", allowed: true });
  // Thunderbird's own list is read afresh: an entry it adds later is kept.
  defaults.set(key, "tbpro-add-on@thunderbird.net,owl@beonex.com,new@thunderbird.net");
  await f.api.allow(true);
  assert.equal(f.prefs.get(key), "tbpro-add-on@thunderbird.net,owl@beonex.com,new@thunderbird.net,unibird@mschabhuettl.github.io");
  await f.api.allow(false);
  assert.equal(f.prefs.has(key), false);
  assert.deepEqual({ ...await f.api.allowance() }, { channel: "release", allowed: false });
  // An entry of the user's own stays when UniBird takes itself out.
  f.prefs.set(key, "owl@beonex.com, mine@example.org ,unibird@mschabhuettl.github.io");
  await f.api.allow(false);
  assert.equal(f.prefs.get(key), "tbpro-add-on@thunderbird.net,owl@beonex.com,new@thunderbird.net,mine@example.org");
  defaults.set("app.update.channel", "esr");
  assert.equal((await f.api.allowance()).channel, "esr");
});
test("taking UniBird out of the list also takes out the line install.py --allow-experiment wrote to the profile's user.js", async () => {
  const f = fixture();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "unibird-profile-"));
  f.services.dirsvc = { get: () => ({ path: profile }) };
  f.services.prefs.getDefaultBranch = () => ({ getStringPref: (_, fallback) => "owl@beonex.com" ?? fallback });
  const own = 'user_pref("mail.biff.play_sound", false);\n';
  fs.writeFileSync(path.join(profile, "user.js"), own + 'user_pref("extensions.experiments.allowed", "owl@beonex.com,unibird@mschabhuettl.github.io"); // UniBird: install.py --allow-experiment\n');
  await f.api.allow(false);
  assert.equal(fs.readFileSync(path.join(profile, "user.js"), "utf8"), own);
  // Without a user.js there is nothing to take out.
  fs.rmSync(path.join(profile, "user.js"));
  await f.api.allow(false);
  assert.equal(fs.existsSync(path.join(profile, "user.js")), false);
  fs.rmSync(profile, { recursive: true });
});
test("startup guard is persisted and restored on disabling", async () => {
  const f = fixture();
  f.prefs.set("mail.server.server1.login_at_startup", true);
  await f.api.choose("account1", true);
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), false);
  assert.equal(f.prefs.get("mail.server.server1.check_new_mail"), false);
  assert.ok(JSON.parse(f.prefs.get("extensions.unibird.mapping")).guard);
  f.extension.onShutdown(false);
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), true);
  assert.equal(f.prefs.has("mail.server.server1.check_new_mail"), false);
});
test("account endpoint changes are blocked before background polling", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.incoming.hostName = "changed.test";
  f.incoming.port = 1993;
  f.changed("mail.server.server1.hostname");
  const result = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "changed.test", port: 1993 } }, null, { onProxyFilterResult: resolve }));
  assert.equal(result?.port, 43210);
  assert.equal((await f.api.inspect()).valid, false);
});
test("implicit default mail ports remain protected", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const result = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "mail.test", port: -1, scheme: "imaps" } }, null, { onProxyFilterResult: resolve }));
  assert.equal(result?.port, 43210);
});
test("unconfirmed university accounts are blocked and filter runs after standard filters", async () => {
  const f = fixture();
  const result = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "mail.test", port: 993 } }, null, { onProxyFilterResult: resolve }));
  assert.equal(result.port, 43210);
  assert.equal(f.position(), 0xffffffff);
  assert.equal((await f.api.inspect()).valid, false);
});
test("same-port status probe keeps a working route, and disconnect wins an in-flight probe", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const route = () => new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "mail.test", port: 993 } }, null, { onProxyFilterResult: resolve }));
  const first = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await first, true);
  const refresh = f.api.setPort(1080);
  assert.equal((await route()).port, 1080);
  await f.api.setPort(0);
  f.pendingProbes.shift()();
  assert.equal(await refresh, false);
  assert.equal((await route()).port, 43210);
});
test("the dead port stays owned by the add-on: it listens, takes each connection and closes it, until shutdown", async () => {
  const f = fixture();
  assert.equal(f.closed(), false);
  assert.equal(f.listening(), true);
  assert.equal(f.connect().closed, true);
  f.extension.onShutdown(false);
  assert.equal(f.closed(), true);
});
test("the probe counts only an IMAP greeting, not any byte", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const foreign = f.api.setPort(1080);
  f.pendingProbes.shift()("SSH-2.0-foreign\r\n");
  assert.equal(await foreign, false);
  const imap = f.api.setPort(1080);
  f.pendingProbes.shift()("* PREAUTH ready\r\n");
  assert.equal(await imap, true);
});
test("the probe reads a greeting that arrives in parts and decides on a complete line only", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const split = f.api.setPort(1080);
  f.pendingProbes.shift()("* ");
  await new Promise(resolve => setTimeout(resolve, 50));
  f.pendingProbes.shift()("OK IMAP ready\r\n");
  assert.equal(await split, true);
  const cut = f.api.setPort(1080);
  f.pendingProbes.shift()("* OK IMAP");
  f.pendingProbes.shift()(null);
  assert.equal(await cut, false, "a greeting cut off by the end of the stream counts as one");
  const endless = f.api.setPort(1080);
  f.pendingProbes.shift()("* OK " + "x".repeat(600));
  assert.equal(await endless, false, "a first line without its end within 512 bytes counted as a greeting");
  const inside = f.api.setPort(1080);
  f.pendingProbes.shift()("x * OK IMAP ready\r\n");
  assert.equal(await inside, false, "a greeting found inside the line counted");
  const later = f.api.setPort(1080);
  f.pendingProbes.shift()("SSH-2.0-foreign\r\n* OK IMAP ready\r\n");
  assert.equal(await later, false, "a greeting on a later line counted");
});
test("an error in the filter blocks the mapped host (or an unreadable host) and leaves other hosts alone", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const apply = uri => new Promise(resolve => f.filter().applyFilter({ URI: uri }, null, { onProxyFilterResult: resolve }));
  assert.equal(await apply({ asciiHost: "other.test", get port() { throw new Error("forced"); } }), null);
  assert.equal((await apply({ asciiHost: "MAIL.test", get port() { throw new Error("forced"); } })).port, 43210);
  assert.equal((await apply({ get asciiHost() { throw new Error("forced"); } })).port, 43210);
});
test("removing the add-on clears its stored mapping; disabling and a cancelled removal keep it", async () => {
  const disabled = fixture();
  await disabled.api.choose("account1", true);
  disabled.addons().onUninstalling({ id: "other@example" });
  disabled.extension.onShutdown(false);
  assert.ok(disabled.prefs.has("extensions.unibird.mapping"));
  const cancelled = fixture();
  await cancelled.api.choose("account1", true);
  cancelled.addons().onUninstalling({ id: "unibird@mschabhuettl.github.io" });
  cancelled.addons().onOperationCancelled({ id: "unibird@mschabhuettl.github.io" });
  cancelled.extension.onShutdown(false);
  assert.ok(cancelled.prefs.has("extensions.unibird.mapping"));
  const removed = fixture();
  await removed.api.choose("account1", true);
  assert.equal(removed.prefs.get("mail.server.server1.login_at_startup"), false);
  removed.addons().onUninstalling({ id: "unibird@mschabhuettl.github.io" });
  removed.extension.onShutdown(false);
  assert.equal(removed.prefs.has("extensions.unibird.mapping"), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(removed.logins.map(login => login.origin), ["imap://mail.test"], "the add-on's own secrets stay behind");
  assert.equal(disabled.logins.length, 3, "disabling keeps the secrets");
  assert.equal(removed.prefs.get("mail.server.server1.login_at_startup"), true, "the guard is restored first");
  assert.equal(removed.addons(), null);
});
test("an update keeps the startup guard and the mapping for the new version and clears the startup cache", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.addons().onInstalling({ id: "unibird@mschabhuettl.github.io" });
  f.extension.onShutdown(false);
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), false, "the guard stays on until the new version runs");
  assert.ok(f.prefs.has("extensions.unibird.mapping"));
  assert.deepEqual(f.notified, ["unibird-filter-registered", "startupcache-invalidate"]);
  const quit = fixture();
  quit.extension.onShutdown(true);
  assert.deepEqual(quit.notified, ["unibird-filter-registered"]);
});
test("only accounts on a university mail server are candidates, protected before confirmation or choosable", async () => {
  const f = fixture();
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), false, "the university account is protected at once");
  assert.equal(f.prefs.get("mail.server.server2.login_at_startup"), true, "a foreign mailbox with a university identity is left alone");
  const apply = uri => new Promise(resolve => f.filter().applyFilter({ URI: uri }, null, { onProxyFilterResult: resolve }));
  assert.equal(await apply({ asciiHost: "imap.example.com", port: 993 }), null);
  assert.deepEqual(JSON.parse(JSON.stringify(await f.api.candidates())),
    [{ id: "account1", name: "Uni", host: "mail.test", outside: [], error: null, reconfirm: false, identities: [{ id: "id1", email: "test@edu.uni-graz.at", direct: false, tunnelled: true }] }]);
  await assert.rejects(f.api.choose("account2", true), /account_missing/);
});
test("a new default outgoing server is blocked at once for an identity without its own", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.prefs.set("mail.smtp.defaultserver", "smtp2");
  f.changed("mail.smtp.defaultserver");
  const result = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "mail.test", port: 2525 } }, null, { onProxyFilterResult: resolve }));
  assert.equal(result?.port, 43210);
  assert.equal((await f.api.inspect()).valid, false);
});
test("a failed update leaves no update mark: a later disable restores the guard", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.addons().onInstalling({ id: "unibird@mschabhuettl.github.io" });
  f.addons().onOperationCancelled({ id: "unibird@mschabhuettl.github.io" });
  f.extension.onShutdown(false);
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), true);
});

test("without an outgoing server the incoming endpoint stays protected, also after it changes", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  // The last outgoing server is deleted, then the IMAP port changes.
  f.prefs.set("mail.smtp.defaultserver", "none");
  f.changed("mail.smtp.defaultserver");
  f.incoming.port = 1993;
  f.changed("mail.server.server1.port");
  const result = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "mail.test", port: 1993 } }, null, { onProxyFilterResult: resolve }));
  assert.equal(result?.port, 43210, "the changed IMAP port went direct");
  assert.equal((await f.api.inspect()).valid, false);
  assert.equal(await f.api.setPort(1080), false, "a configuration error must keep the tunnel port off");
});

for (const stored of ["{", "5", "{}", '{"accountId":"account1","enabled":true}']) {
  test(`an unreadable stored mapping (${stored}) still leaves the filter in place, blocking university accounts`, async () => {
    const f = fixture({ initial: [["extensions.unibird.mapping", stored]] });
    assert.ok(f.filter(), "no filter registered");
    const result = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "mail.test", port: 993 } }, null, { onProxyFilterResult: resolve }));
    assert.equal(result?.port, 43210);
  });
}

test("an outgoing server off the university list is neither blocked nor tunnelled, and the choice says so", async () => {
  const f = fixture({ initial: [["mail.smtp.defaultserver", "foreign"]] });
  const apply = uri => new Promise(resolve => f.filter().applyFilter({ URI: uri }, null, { onProxyFilterResult: resolve }));
  assert.equal(await apply({ asciiHost: "smtp.example.com", port: 587 }), null, "a foreign outgoing server is blocked before any choice");
  assert.equal((await apply({ asciiHost: "mail.test", port: 993 }))?.port, 43210);
  const [candidate] = JSON.parse(JSON.stringify(await f.api.candidates()));
  assert.deepEqual(candidate.outside, ["smtp.example.com"]);
  assert.deepEqual(candidate.identities, [{ id: "id1", email: "test@edu.uni-graz.at", direct: true, tunnelled: false }]);
  await f.api.choose("account1", true);
  const connected = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await connected, true);
  assert.equal(await apply({ asciiHost: "smtp.example.com", port: 587 }), null, "a foreign outgoing server goes through the tunnel");
});
test("the confirmed account stays in the choice after its server moved off the list, to be switched off, not on", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.incoming.hostName = "changed.test";
  f.changed("mail.server.server1.hostname");
  assert.deepEqual(JSON.parse(JSON.stringify((await f.api.candidates()).map(item => [item.id, item.host, item.error]))),
    [["account1", "changed.test", "host_outside"]]);
  await f.api.choose("account1", false);
  assert.equal((await f.api.inspect()).mapping.enabled, false);
  await assert.rejects(f.api.choose("account1", true), /host_outside/);
});
test("a confirmed account without a usable outgoing server stays in the choice and can be switched off", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.prefs.set("mail.smtp.defaultserver", "none");
  f.changed("mail.smtp.defaultserver");
  assert.deepEqual(JSON.parse(JSON.stringify((await f.api.candidates()).map(item => [item.id, item.error]))), [["account1", "smtp_missing"]]);
  await f.api.choose("account1", false);
  assert.equal((await f.api.inspect()).mapping.enabled, false);
  await assert.rejects(f.api.choose("account1", true), /smtp_missing/);
});

const direct = (f, port) => new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "mail.test", port } }, null, { onProxyFilterResult: resolve }))
  .then(result => result === null);
test("changing the sender address of the confirmed account does not end the tracking of its incoming server", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.account.identities[0].email = "test@private.test";
  f.changed("mail.identity.id1.useremail");
  f.incoming.port = 143;
  f.incoming.socketType = 2;
  f.changed("mail.server.server1.port");
  assert.equal(await direct(f, 143), false, "the new IMAP port went direct");
  assert.equal((await f.api.inspect()).valid, false);
});
test("every outgoing server of the confirmed account on the university host is covered, whatever the sender address", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  // The sender address moves to another domain, then the outgoing port changes.
  f.account.identities[0].email = "test@private.test";
  f.changed("mail.identity.id1.useremail");
  f.account.identities[0].smtp = { hostname: "mail.test", port: 465, socketType: 3 };
  f.changed("mail.smtpserver.smtp1.port");
  assert.equal(await direct(f, 465), false, "the new outgoing port of a changed sender went direct");
  // A second identity with another address sends through a second entry on the university host.
  const g = fixture();
  g.account.identities.push({ key: "id3", email: "me@private.test", smtp: { hostname: "mail.test", port: 2526, socketType: 2 } });
  await g.api.choose("account1", true);
  assert.equal(await direct(g, 2526), false, "the outgoing server of a non-university identity went direct");
  assert.deepEqual(JSON.parse(JSON.stringify((await g.api.candidates())[0].identities)),
    [{ id: "id1", email: "test@edu.uni-graz.at", direct: false, tunnelled: true }, { id: "id3", email: "me@private.test", direct: false, tunnelled: true }]);
  // Off the university list it stays an ordinary direct server, not named.
  const h = fixture();
  h.account.identities.push({ key: "id3", email: "me@private.test", smtp: { hostname: "smtp.example.com", port: 587, socketType: 2 } });
  await h.api.choose("account1", true);
  const candidate = (await h.api.candidates())[0];
  assert.deepEqual(JSON.parse(JSON.stringify([candidate.outside, candidate.error])), [[], null]);
  assert.equal(candidate.identities[1].tunnelled, false);
});
// Each one valid but for one field: it must count as none, so the account is not taken as confirmed.
const rule = { host: "mail.test", port: 993, tls: true };
for (const stored of [{ accountId: ["account1"], enabled: true, rules: [rule], guard: {}, reconfirm: false },
  { accountId: "account1", enabled: "yes", rules: [rule], guard: {}, reconfirm: false },
  { accountId: "account1", enabled: true, rules: [rule], guard: { "mail.server.server1.login_at_startup": "x" }, reconfirm: false },
  { accountId: "account1", enabled: true, rules: [rule], guard: 5, reconfirm: false },
  { accountId: "account1", enabled: true, rules: [rule], guard: {}, reconfirm: "no" }]) {
  test(`a stored mapping wrong in one field (${JSON.stringify(stored)}) confirms no account`, async () => {
    const f = fixture({ initial: [["extensions.unibird.mapping", JSON.stringify(stored)]] });
    assert.equal((await f.api.inspect()).mapping.accountId, null);
  });
}
test("a confirmed account whose rules stand but whose configuration fails is not valid", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.account.identities[0].email = "test@private.test";
  f.changed("mail.identity.id1.useremail");
  assert.equal((await f.api.inspect()).valid, false);
  assert.equal(await f.api.setPort(1080), false);
});
test("an account that is not IMAP is no university account", async () => {
  const f = fixture();
  f.incoming.type = "pop3";
  assert.deepEqual(JSON.parse(JSON.stringify(await f.api.candidates())), []);
  await assert.rejects(f.api.choose("account1", true), /account_missing/);
});
test("removing the confirmed account blocks the university accounts found at once", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const server = { ...f.incoming, key: "server3", port: 1993 };
  f.accounts.splice(0, 1, { key: "account3", incomingServer: server, identities: [{ key: "id3", email: "new@edu.uni-graz.at" }] });
  f.changed("mail.accountmanager.accounts");
  assert.equal(await direct(f, 1993), false, "a new university account went direct after the confirmed one was removed");
});
test("\"off\" holds only while its account exists; a university account found then is blocked", async () => {
  const f = fixture({ initial: [["extensions.unibird.mapping", JSON.stringify({ accountId: "gone", enabled: false, rules: [], guard: {}, reconfirm: false })]] });
  assert.equal(await direct(f, 993), false, "a university account went direct under the \"off\" of a removed account");
  const g = fixture({ initial: [["extensions.unibird.mapping", JSON.stringify({ accountId: "account1", enabled: false, rules: [], guard: {}, reconfirm: false })]] });
  assert.equal(await direct(g, 993), true, "\"off\" for an existing account was not honoured");
});
test("an outgoing-server lookup that throws leaves the incoming server protected", async () => {
  const f = fixture({ initial: [["mail.smtp.defaultserver", "throw"]] });
  assert.equal(await direct(f, 993), false, "an unconfirmed university account went direct");
  const g = fixture();
  await g.api.choose("account1", true);
  g.prefs.set("mail.smtp.defaultserver", "throw");
  g.changed("mail.smtp.defaultserver");
  g.incoming.port = 1993;
  g.changed("mail.server.server1.port");
  assert.equal(await direct(g, 1993), false, "the confirmed account's new port went direct");
});
for (const stored of ['{"rules":[null]}', '{"rules":[null],"enabled":true,"accountId":"account1"}', '{"rules":[],"enabled":true,"accountId":"gone"}',
  '{"rules":[{"host":5,"port":"x"}],"enabled":true}', '{"rules":[],"enabled":"yes","accountId":"account1","guard":5}']) {
  test(`a stored mapping of the wrong shape (${stored}) leaves no university endpoint without a rule`, async () => {
    let f;
    assert.doesNotThrow(() => { f = fixture({ initial: [["extensions.unibird.mapping", stored]] }); });
    assert.equal(await direct(f, 993), false);
    assert.doesNotThrow(() => f.extension.onShutdown(false));
  });
}
test("a university account set up while the add-on runs is blocked once its server is loaded", async () => {
  const f = fixture({ late: true });
  assert.equal(f.prefs.get("extensions.unibird.mapping"), undefined);
  // Thunderbird's order: the account exists and its server pref is written before it holds the server.
  const created = { key: "account1", incomingServer: null, identities: [] };
  f.accounts.push(created);
  f.changed("mail.accountmanager.accounts");
  created.identities.push(f.account.identities[0]);
  f.changed("mail.account.account1.identities");
  f.changed("mail.account.account1.server");
  assert.equal(f.prefs.get("extensions.unibird.mapping"), undefined);
  created.incomingServer = f.incoming;
  f.serverLoaded(f.incoming);
  const mapping = JSON.parse(f.prefs.get("extensions.unibird.mapping"));
  assert.equal(mapping.enabled, true);
  assert.deepEqual(JSON.parse(JSON.stringify(mapping.rules)), [{ host: "mail.test", port: 993, tls: true, socket: 3 }, { host: "mail.test", port: 587, tls: false, socket: 2 }]);
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), false);
  f.extension.onShutdown(false);
  assert.deepEqual(plain(f.watching()), { observer: false, servers: false, proxyList: false }, "observer or server listener left after shutdown");
});
// The confirmation covers the account's endpoints (host, port and TLS), not its list of identities.
const stored = f => JSON.parse(f.prefs.get("extensions.unibird.mapping"));
const plain = value => JSON.parse(JSON.stringify(value));
const restarted = f => fixture({ initial: [["extensions.unibird.mapping", f.prefs.get("extensions.unibird.mapping")]] });
test("an alias on the same outgoing server keeps the confirmation, also after a restart", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  let closed = 0;
  f.incoming.closeCachedConnections = () => { closed++; };
  const alias = { key: "id3", email: "alias@edu.uni-graz.at" };
  f.account.identities.push(alias);
  f.changed("mail.account.account1.identities");
  assert.equal((await f.api.inspect()).valid, true);
  assert.equal(closed, 0, "connections of an unchanged endpoint were closed");
  assert.deepEqual(plain(stored(f).rules), [{ host: "mail.test", port: 993, tls: true, socket: 3 }, { host: "mail.test", port: 587, tls: false, socket: 2 }]);
  const up = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await up, true);
  const route = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "mail.test", port: 587 } }, null, { onProxyFilterResult: resolve }));
  assert.equal(route.port, 1080, "the alias's endpoint did not go through the tunnel");
  const g = restarted(f);
  g.account.identities.push(alias);
  assert.equal((await g.api.inspect()).valid, true);
  assert.equal((await g.api.candidates())[0].reconfirm, false);
});
test("a removed identity keeps the confirmation without closing connections", async () => {
  const f = fixture();
  f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at" });
  await f.api.choose("account1", true);
  assert.deepEqual(plain(stored(f).rules), [{ host: "mail.test", port: 993, tls: true, socket: 3 }, { host: "mail.test", port: 587, tls: false, socket: 2 }], "a shared endpoint was stored twice");
  let closed = 0;
  f.incoming.closeCachedConnections = () => { closed++; };
  f.account.identities.pop();
  f.changed("mail.account.account1.identities");
  assert.equal((await f.api.inspect()).valid, true);
  assert.equal(closed, 0);
});
test("an added endpoint on the university host needs confirming again, also after a restart", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const extra = { key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2525, socketType: 2 } };
  f.account.identities.push(extra);
  f.changed("mail.account.account1.identities");
  assert.equal((await f.api.inspect()).valid, false);
  assert.equal(await direct(f, 2525), false, "the added endpoint went direct");
  assert.equal(stored(f).reconfirm, true);
  assert.equal((await f.api.candidates())[0].reconfirm, true);
  const g = restarted(f);
  g.account.identities.push(extra);
  assert.equal((await g.api.inspect()).valid, false, "a restart confirmed the added endpoint");
  assert.equal(await direct(g, 2525), false);
  // Confirming again covers exactly the current endpoints.
  await g.api.choose("account1", true);
  assert.equal((await g.api.inspect()).valid, true);
  assert.equal(stored(g).reconfirm, false);
  assert.deepEqual(plain(stored(g).rules), [{ host: "mail.test", port: 993, tls: true, socket: 3 }, { host: "mail.test", port: 587, tls: false, socket: 2 },
    { host: "mail.test", port: 2525, tls: false, socket: 2 }]);
});
test("a replaced endpoint or a changed TLS setting needs confirming again, also after a restart", async () => {
  for (const smtp of [{ hostname: "mail.test", port: 465, socketType: 3 }, { hostname: "mail.test", port: 587, socketType: 3 },
    { hostname: "mail.test", port: 587, socketType: 0 }]) {
    const f = fixture();
    await f.api.choose("account1", true);
    f.account.identities[0].smtp = smtp;
    f.changed("mail.smtpserver.smtp1.port");
    assert.equal((await f.api.inspect()).valid, false, JSON.stringify(smtp));
    const g = restarted(f);
    g.account.identities[0].smtp = smtp;
    assert.equal((await g.api.inspect()).valid, false, JSON.stringify(smtp));
    assert.equal(await direct(g, smtp.port), false);
  }
});
test("the start-up guard of a removed confirmed account does not touch another account that reuses its server key", async () => {
  // server2 now belongs to another provider's account; the stored guard came from a removed one.
  const guard = { "mail.server.server2.login_at_startup": false, "mail.server.server2.check_new_mail": false };
  const f = fixture({ initial: [["mail.server.server2.check_new_mail", true],
    ["extensions.unibird.mapping", JSON.stringify({ accountId: "gone", enabled: true, rules: [], guard, reconfirm: false })]] });
  assert.equal(f.prefs.get("mail.server.server2.login_at_startup"), true, "another account's start-up check was switched off");
  assert.equal(f.prefs.get("mail.server.server2.check_new_mail"), true);
  const stored = JSON.parse(f.prefs.get("extensions.unibird.mapping"));
  assert.deepEqual(Object.keys(stored.guard).sort(), ["mail.server.server1.check_new_mail", "mail.server.server1.login_at_startup"]);
  f.extension.onShutdown(false);
  assert.equal(f.prefs.get("mail.server.server2.login_at_startup"), true, "disabling wrote the removed account's values");
  assert.equal(f.prefs.get("mail.server.server2.check_new_mail"), true);
});
test("a changed outgoing server announced only by the list of outgoing servers is blocked at once", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.account.identities[0].smtp = { hostname: "mail.test", port: 2600, socketType: 2 };
  f.changed("mail.smtpservers");
  assert.equal(await direct(f, 2600), false, "the new outgoing server went direct");
});
test("an identity with another address neither lacks an outgoing server nor sends direct in the account's state", async () => {
  // The university identity has its own outgoing server; the other one has none.
  const f = fixture({ initial: [["mail.smtp.defaultserver", "none"]] });
  f.account.identities[0].smtp = { hostname: "mail.test", port: 587, socketType: 2 };
  f.account.identities.push({ key: "id3", email: "me@private.test" });
  await f.api.choose("account1", true);
  assert.equal((await f.api.candidates())[0].error, null, "a missing outgoing server of another address counted");
  assert.equal((await f.api.inspect()).valid, true);
  // Another address sending through a server off the list is not named as a direct university identity.
  const g = fixture();
  g.account.identities.push({ key: "id3", email: "me@private.test", smtp: { hostname: "smtp.example.com", port: 587, socketType: 2 } });
  assert.deepEqual(plain((await g.api.candidates())[0].identities.map(identity => identity.direct)), [false, false]);
});
test("at start-up the guard of the confirmed account is switched on again, whatever set it meanwhile", async () => {
  const guard = { "mail.server.server1.login_at_startup": true, "mail.server.server1.check_new_mail": true };
  const mapping = { accountId: "account1", enabled: true, rules: [{ host: "mail.test", port: 993, tls: true }, { host: "mail.test", port: 587, tls: false }], guard, reconfirm: false };
  const f = fixture({ initial: [["mail.server.server1.check_new_mail", true], ["extensions.unibird.mapping", JSON.stringify(mapping)]] });
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), false);
  assert.equal(f.prefs.get("mail.server.server1.check_new_mail"), false);
});
test("a mapping stored before the reconfirm field keeps its account, its off and its guard", async () => {
  const guard = { "mail.server.server1.login_at_startup": true, "mail.server.server1.check_new_mail": null };
  const f = fixture({ initial: [["extensions.unibird.mapping", JSON.stringify({ accountId: "account1", enabled: false, rules: [], guard: {} })]] });
  assert.deepEqual(plain([(await f.api.inspect()).mapping.accountId, (await f.api.inspect()).mapping.enabled]), ["account1", false]);
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), true, "an account switched off was blocked after the update");
  const g = fixture({ initial: [["mail.server.server1.login_at_startup", false], ["extensions.unibird.mapping",
    JSON.stringify({ accountId: "account1", enabled: true, rules: [{ host: "mail.test", port: 993, tls: true }, { host: "mail.test", port: 587, tls: false }], guard })]] });
  assert.equal((await g.api.inspect()).valid, true);
  assert.deepEqual(plain(stored(g).guard), guard);
});
test("a server that stops being a university account gets its start-up values back", async () => {
  const f = fixture();
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), false);
  f.account.identities[0].email = "test@private.test";
  f.changed("mail.identity.id1.useremail");
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), true, "the switched-off start-up check was not given back");
  assert.equal(f.prefs.has("mail.server.server1.check_new_mail"), false);
  assert.deepEqual(plain(stored(f).guard), {});
  f.extension.onShutdown(false);
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), true);
});
test("confirming again is offered only where it can work: not for an account with an error or switched off", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.incoming.hostName = "changed.test";
  f.changed("mail.server.server1.hostname");
  assert.deepEqual(plain((await f.api.candidates()).map(item => [item.error, item.reconfirm])), [["host_outside", false]]);
  const g = fixture();
  await g.api.choose("account1", false);
  g.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2525, socketType: 2 } });
  g.changed("mail.account.account1.identities");
  assert.equal(stored(g).reconfirm, true);
  assert.equal((await g.api.candidates())[0].reconfirm, false);
});
test("at start-up a guard entry of a server no longer found is dropped without writing: the key may be another account's", async () => {
  // Removed while the add-on was off; server2 now belongs to another account that set its own false.
  const guard = { "mail.server.server2.login_at_startup": true, "mail.server.server2.check_new_mail": true };
  const f = fixture({ initial: [["mail.server.server2.login_at_startup", false], ["mail.server.server2.check_new_mail", false],
    ["extensions.unibird.mapping", JSON.stringify({ accountId: "gone", enabled: true, rules: [], guard, reconfirm: false })]] });
  assert.equal(f.prefs.get("mail.server.server2.login_at_startup"), false, "another account's own value was overwritten");
  assert.equal(f.prefs.get("mail.server.server2.check_new_mail"), false);
  assert.equal(Object.keys(stored(f).guard).some(name => name.includes("server2")), false);
});
test("an endpoint added while the tunnel is up is blocked at once and its connections closed", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const up = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await up, true);
  let closed = 0;
  f.incoming.closeCachedConnections = () => { closed++; };
  f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2525, socketType: 2 } });
  f.changed("mail.account.account1.identities");
  const route = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "mail.test", port: 993 } }, null, { onProxyFilterResult: resolve }));
  assert.equal(route.port, 43210, "the tunnel stayed in use for an account that needs confirming again");
  assert.ok(closed > 0, "open connections were not closed");
  // A stored reconfirm blocks as well, also when nothing else changed.
  const g = restarted(f);
  g.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2525, socketType: 2 } });
  assert.equal(await g.api.setPort(1080), false);
});
test("a removed endpoint stays covered until confirming again, without asking for it", async () => {
  const f = fixture();
  f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2525, socketType: 2 } });
  await f.api.choose("account1", true);
  f.account.identities.pop();
  f.changed("mail.account.account1.identities");
  assert.equal(stored(f).reconfirm, false);
  assert.ok(stored(f).rules.some(rule => rule.port === 2525), "the removed endpoint lost its rule");
  assert.equal(await direct(f, 2525), false);
});
test("a loaded server also checks the confirmed account", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.incoming.port = 1993;
  f.serverLoaded(f.incoming);
  assert.equal(stored(f).reconfirm, true);
});
for (const name of ["mail.server.server1.port", "mail.server.server1.socketType", "mail.smtpserver.smtp1.try_ssl", "mail.account.account1.server"]) {
  test(`a change announced by ${name} is checked at once`, async () => {
    const f = fixture();
    await f.api.choose("account1", true);
    f.incoming.socketType = 2;
    f.changed(name);
    assert.equal(stored(f).reconfirm, true);
  });
}
test("guard entries of server10 are not taken for server1", async () => {
  // account10 was a candidate and is no university account any more; server1 still is one.
  const guard = { "mail.server.server10.login_at_startup": true };
  const f = fixture({ before: ({ accounts }) => {
    accounts.push({ key: "account10", incomingServer: { key: "server10", type: "imap", hostName: "private.test", username: "x", closeCachedConnections() {} },
      identities: [{ key: "id10", email: "x@private.test" }] });
  }, initial: [["mail.server.server10.login_at_startup", false],
    ["extensions.unibird.mapping", JSON.stringify({ accountId: null, enabled: true, rules: [], guard, servers: { server10: "account10" }, reconfirm: false })]] });
  assert.equal(Object.hasOwn(stored(f).guard, "mail.server.server10.login_at_startup"), false);
  assert.equal(f.prefs.get("mail.server.server10.login_at_startup"), true, "server10 was kept as server1 and not given back");
});
test("a stored mapping whose accounts are not names counts as none", async () => {
  const f = fixture({ initial: [["extensions.unibird.mapping", JSON.stringify({ accountId: "account1", enabled: true, guard: {}, reconfirm: false,
    servers: { server1: 1 }, rules: [{ host: "mail.test", port: 993, tls: true, socket: 3 }, { host: "mail.test", port: 587, tls: false, socket: 2 }] })]] });
  assert.equal(stored(f).accountId, null);
});
test("a greeting is the word OK or PREAUTH, not a longer one", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const okay = f.api.setPort(1080);
  f.pendingProbes.shift()("* OKAY ready\r\n");
  assert.equal(await okay, false);
});
test("rules stored without the full connection security get it at the next check, so a later change is seen", async () => {
  const rules = [{ host: "mail.test", port: 993, tls: true }, { host: "mail.test", port: 587, tls: false }];
  const f = fixture({ initial: [["extensions.unibird.mapping", JSON.stringify({ accountId: "account1", enabled: true, rules, guard: {}, reconfirm: false })]] });
  assert.equal((await f.api.inspect()).valid, true);
  assert.deepEqual(plain(stored(f).rules.map(rule => rule.socket)), [3, 2]);
  f.account.identities[0].smtp = { hostname: "mail.test", port: 587, socketType: 0 };
  f.changed("mail.smtpserver.smtp1.try_ssl");
  assert.equal((await f.api.inspect()).valid, false, "STARTTLS to none passed for a rule stored without it");
});
test("a filled-in connection security whose pref file could not be written is saved again at the next check", async () => {
  const rules = [{ host: "mail.test", port: 993, tls: true }, { host: "mail.test", port: 587, tls: false }];
  let writes = 0, refuse = true;
  const f = fixture({ initial: [["extensions.unibird.mapping", JSON.stringify({ accountId: "account1", enabled: true, rules, guard: {}, reconfirm: false })]],
    before: ({ services }) => { services.prefs.savePrefFile = () => { if (refuse) { refuse = false; throw new Error("NS_ERROR_FILE_ACCESS_DENIED"); } writes++; }; } });
  assert.equal(refuse, false, "the filled-in setting was not written at start");
  assert.equal(writes, 0);
  f.changed("mail.server.server1.port");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(writes > 0, "the pref file was never written after the refused write");
});
// The guard is written back only to the server it was taken from: same type, user and host.
const owned = { "mail.server.server1.login_at_startup": true, "mail.server.server1.check_new_mail": null };
test("a candidate that stopped being a university account while Thunderbird was closed gets its values back", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; },
    initial: [["mail.server.server1.login_at_startup", false], ["mail.server.server1.check_new_mail", false],
      ["extensions.unibird.mapping", JSON.stringify({ accountId: null, enabled: true, rules: [], guard: owned,
        servers: { server1: "account1" }, reconfirm: false })]] });
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), true, "its start-up check stayed off for good");
  assert.equal(f.prefs.has("mail.server.server1.check_new_mail"), false);
});
test("the guard is not written to another account that holds the server key now", async () => {
  // account9, guarded, was removed while Thunderbird was closed; account1 got its server key after a restart.
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; },
    initial: [["mail.server.server1.login_at_startup", false],
      ["extensions.unibird.mapping", JSON.stringify({ accountId: null, enabled: true, rules: [], guard: owned,
        servers: { server1: "account9" }, reconfirm: false })]] });
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), false, "another account's own value was overwritten");
});
// The guarded account edited in place: its values come back at every end.
const ends = {
  "off": async f => { await f.api.choose("account1", false); },
  "disable": async f => { f.extension.onShutdown(false); },
  "remove": async f => { f.addons().onUninstalling({ id: "unibird@mschabhuettl.github.io" }); f.extension.onShutdown(false); },
  "confirm again": async f => { await f.api.choose("account1", true); f.extension.onShutdown(false); },
};
const edits = {
  "user name": f => { f.incoming.username = "corrected"; },
  "server name": f => { f.incoming.hostName = "elsewhere.test"; f.changed("mail.server.server1.hostname"); },
};
for (const confirmed of [true, false]) {
  for (const [edit, change] of Object.entries(edits)) {
    for (const [end, finish] of Object.entries(ends)) {
      // An account off the university list cannot be confirmed, nor chosen unless it is the confirmed one.
      if (edit === "server name" && (end === "confirm again" || (end === "off" && !confirmed))) continue;
      test(`${confirmed ? "the confirmed account" : "a candidate"} with its ${edit} changed gets its values back: ${end}`, async () => {
        const f = fixture({ initial: [["mail.server.server1.login_at_startup", true], ["mail.server.server1.check_new_mail", true]] });
        if (confirmed) await f.api.choose("account1", true);
        assert.equal(f.prefs.get("mail.server.server1.check_new_mail"), false);
        change(f);
        await finish(f);
        assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), true, "the start-up check stayed off");
        assert.equal(f.prefs.get("mail.server.server1.check_new_mail"), true, "the periodic check stayed off");
      });
    }
  }
}
test("an identity added to the confirmed account is seen also when its pref is written before the account holds it", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  // Thunderbird's order: the identities pref first, the identity in memory right after.
  f.changed("mail.account.account1.identities");
  f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 587, socketType: 0 } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stored(f).reconfirm, true, "the added endpoint was missed until the next check");
});
test("a check left from a pref change does not run after shutdown", async () => {
  const f = fixture();
  f.changed("mail.account.account1.identities");
  f.addons().onUninstalling({ id: "unibird@mschabhuettl.github.io" });
  f.extension.onShutdown(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.prefs.has("extensions.unibird.mapping"), false, "the mapping was written again after the removal");
});
test("the probe uses implicit TLS only for an SSL/TLS server, not for STARTTLS", async () => {
  for (const [socketType, types] of [[3, ["ssl"]], [2, []]]) {
    const f = fixture();
    f.incoming.socketType = socketType;
    await f.api.choose("account1", true);
    const up = f.api.setPort(1080);
    f.pendingProbes.shift()();
    await up;
    assert.deepEqual(plain(f.transports.at(-1)), types);
  }
});
test("a rule stored without the full setting differs from an endpoint with another implicit TLS, and takes the exact setting", async () => {
  const old = (rules, before = null) => fixture({ before, initial: [["extensions.unibird.mapping", JSON.stringify({ accountId: "account1", enabled: true, rules, guard: {}, reconfirm: false })]] });
  const f = old([{ host: "mail.test", port: 993, tls: true }, { host: "mail.test", port: 587, tls: true }]);
  assert.equal((await f.api.inspect()).valid, false, "a rule without the full setting matched another implicit TLS");
  // Updated while the outgoing server had no connection security: the rule takes exactly that.
  const g = old([{ host: "mail.test", port: 993, tls: true }, { host: "mail.test", port: 587, tls: false }],
    ({ account }) => { account.identities[0].smtp = { hostname: "mail.test", port: 587, socketType: 0 }; });
  assert.equal((await g.api.inspect()).valid, true);
  assert.deepEqual(plain(stored(g).rules.map(rule => rule.socket)), [3, 0]);
});
test("confirming again is asked only of the confirmed account, not of another candidate", async () => {
  const f = fixture();
  const server3 = { ...f.incoming, key: "server3", closeCachedConnections() {} };
  f.accounts.push({ key: "account3", incomingServer: server3, identities: [{ key: "id4", email: "other@edu.uni-graz.at" }] });
  await f.api.choose("account1", true);
  f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2525, socketType: 2 } });
  f.changed("mail.account.account1.identities");
  assert.deepEqual(plain((await f.api.candidates()).map(item => [item.id, item.reconfirm])), [["account1", true], ["account3", false]]);
});
test("an added endpoint keeps the removed ones covered; confirming again covers exactly the current ones", async () => {
  const f = fixture();
  f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2525, socketType: 2 } });
  await f.api.choose("account1", true);
  f.account.identities.pop();
  f.changed("mail.account.account1.identities");
  f.account.identities.push({ key: "id4", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2600, socketType: 2 } });
  f.changed("mail.account.account1.identities");
  assert.deepEqual(plain(stored(f).rules.map(rule => rule.port)), [993, 587, 2525, 2600]);
  await f.api.choose("account1", true);
  assert.deepEqual(plain(stored(f).rules.map(rule => rule.port)), [993, 587, 2600], "confirming again kept a removed endpoint");
});
test("at start-up the confirmed account is checked before anything asks, so a changed endpoint is blocked at once", async () => {
  const mapping = { accountId: "account1", enabled: true, guard: {}, reconfirm: false,
    rules: [{ host: "mail.test", port: 993, tls: true, socket: 3 }, { host: "mail.test", port: 587, tls: false, socket: 2 }] };
  const f = fixture({ before: ({ account }) => { account.identities[0].smtp = { hostname: "mail.test", port: 2525, socketType: 2 }; },
    initial: [["extensions.unibird.mapping", JSON.stringify(mapping)]] });
  assert.equal(stored(f).reconfirm, true);
  assert.equal(await direct(f, 2525), false);
});
test("an account that gets an error while connected leaves the tunnel at once", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const up = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await up, true);
  f.account.identities[0].smtp = null;
  f.prefs.set("mail.smtp.defaultserver", "none");
  f.changed("mail.smtp.defaultserver");
  assert.equal((await f.api.candidates())[0].error, "smtp_missing");
  const route = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "mail.test", port: 993 } }, null, { onProxyFilterResult: resolve }));
  assert.notEqual(route.port, 1080, "the account kept the tunnel after it got an error");
});
test("a guard stored before the servers were recorded is still written back when switching off", async () => {
  const f = fixture({ initial: [["mail.server.server1.login_at_startup", false], ["mail.server.server1.check_new_mail", false],
    ["extensions.unibird.mapping", JSON.stringify({ accountId: "account1", enabled: true, reconfirm: false, guard: owned,
      rules: [{ host: "mail.test", port: 993, tls: true, socket: 3 }, { host: "mail.test", port: 587, tls: false, socket: 2 }] })]] });
  f.extension.onShutdown(false);
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), true, "the account's start-up check stayed off");
  assert.equal(f.prefs.has("mail.server.server1.check_new_mail"), false);
});
test("another university account under a guarded server key gets its own values guarded", async () => {
  const f = fixture({ initial: [["mail.server.server1.check_new_mail", true],
    ["extensions.unibird.mapping", JSON.stringify({ accountId: null, enabled: true, rules: [], guard: owned,
      servers: { server1: "account9" }, reconfirm: false })]] });
  assert.equal(f.prefs.get("mail.server.server1.check_new_mail"), false);
  f.extension.onShutdown(false);
  assert.equal(f.prefs.get("mail.server.server1.check_new_mail"), true, "the new account's own value was not kept");
});
test("a candidate's guard entry kept through further checks still knows its account", async () => {
  const f = fixture({ initial: [["mail.server.server1.login_at_startup", true]] });
  f.changed("mail.server.server1.port");
  assert.equal(stored(f).servers.server1, "account1");
  f.extension.onShutdown(false);
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), true, "a kept entry lost its account");
});
test("an account that becomes a university account through an added identity is blocked, also when the pref comes first", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  assert.equal(await direct(f, 993), true);
  f.changed("mail.account.account1.identities");
  f.account.identities.push({ key: "id3", email: "new@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 587, socketType: 2 } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await direct(f, 993), false, "the new university account stayed direct");
});
test("a connection between Thunderbird's pref write and the check after it is blocked by the filter itself", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  // The identities pref first, the identity in memory after, a connection before the check right after.
  f.changed("mail.account.account1.identities");
  f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2600, socketType: 2 } });
  assert.equal(await direct(f, 2600), false, "the new endpoint went direct");
  assert.equal(stored(f).reconfirm, true);
  // An account becoming a university account in the same window.
  const g = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  g.changed("mail.account.account1.identities");
  g.account.identities.push({ key: "id3", email: "new@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 587, socketType: 2 } });
  assert.equal(await direct(g, 993), false, "the new university account went direct");
});
test("the filter runs a pending check once per decision, also when the check itself reports changes, and none when nothing is pending", async () => {
  const f = fixture();
  // One check, as the observer runs it, lists the accounts this often.
  let before = f.reads.count;
  await direct(f, 993);
  assert.equal(f.reads.count, before, "a check ran with nothing pending");
  f.changed("mail.account.account1.identities");
  before = f.reads.count;
  f.changed("mail.account.account1.identities");
  const check = f.reads.count - before;
  // Once the queued check ran, nothing is pending: decisions check no more.
  await direct(f, 993);
  await new Promise(resolve => setImmediate(resolve));
  before = f.reads.count;
  await direct(f, 993);
  assert.equal(f.reads.count, before, "the filter ran a check with nothing pending");
  for (let i = 0; i < 1000; i++) f.changed("mail.account.account1.identities");
  // Every listing during a check reports another change, as a pref the check writes would.
  let inside = false;
  f.reads.hook = () => { if (inside) return; inside = true; f.changed("mail.account.account1.identities"); inside = false; };
  for (let call = 0; call < 3; call++) {
    inside = true;
    before = f.reads.count;
    inside = false;
    await direct(f, 993);
    // The filter's own check, checked once more as it reported changes, and the observer's for
    // each change they report: bounded, however often changes are reported.
    assert.ok(f.reads.count - before <= 2 * check * (check + 1), `decision ${call} checked ${(f.reads.count - before) / check} times`);
  }
  f.reads.hook = null;
  await new Promise(resolve => setImmediate(resolve));
  before = f.reads.count;
  await direct(f, 993);
  await direct(f, 587);
  assert.equal(f.reads.count, before, "a check ran after the pending one was done");
});
test("a pending check that fails blocks university hosts and leaves others", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  f.changed("mail.account.account1.identities");
  f.reads.hook = () => { throw new Error("broken"); };
  assert.equal(await direct(f, 993), false);
  const other = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "other.test", port: 993 } }, null, { onProxyFilterResult: resolve }));
  assert.equal(other, null);
  // Working again, the check still pending runs at the next decision.
  f.reads.hook = null;
  f.account.identities[0].email = "test@edu.uni-graz.at";
  assert.equal(await direct(f, 993), false);
  assert.equal(stored(f).rules.length > 0, true);
});
test("after shutdown a pending check does not run", async () => {
  const f = fixture();
  const filter = f.filter();
  f.changed("mail.account.account1.identities");
  f.addons().onUninstalling({ id: "unibird@mschabhuettl.github.io" });
  f.extension.onShutdown(false);
  const before = f.reads.count;
  await new Promise(resolve => filter.applyFilter({ URI: { asciiHost: "mail.test", port: 993 } }, null, { onProxyFilterResult: resolve }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.reads.count, before);
  assert.equal(f.prefs.has("extensions.unibird.mapping"), false);
});
test("a candidate's guard recorded with type, user and host is taken over for the account holding that server", async () => {
  const f = fixture({ initial: [["mail.server.server1.login_at_startup", false], ["mail.server.server1.check_new_mail", false],
    ["extensions.unibird.mapping", JSON.stringify({ accountId: null, enabled: true, rules: [], guard: owned,
      servers: { server1: "imap://fixture@mail.test" }, reconfirm: false })]] });
  assert.equal(stored(f).servers.server1, "account1");
  f.extension.onShutdown(false);
  assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), true, "the start-up check stayed off");
  // Another user under the key: not taken over.
  const g = fixture({ initial: [["mail.server.server1.login_at_startup", false],
    ["extensions.unibird.mapping", JSON.stringify({ accountId: null, enabled: true, rules: [], guard: owned,
      servers: { server1: "imap://someone@mail.test" }, reconfirm: false })]] });
  g.extension.onShutdown(false);
  assert.equal(g.prefs.get("mail.server.server1.login_at_startup"), false);
});
test("a check that fails outside the filter leaves the check pending, so a new endpoint is still blocked", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  // The observer's and the queued check fail (an unwritable prefs.js), then it works again.
  f.reads.hook = () => { throw new Error("broken"); };
  f.account.identities.push({ key: "id3", email: "new@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 587, socketType: 2 } });
  try { f.changed("mail.account.account1.identities"); } catch (_) { /* Thunderbird logs a throwing observer. */ }
  await new Promise(resolve => setImmediate(resolve));
  f.reads.hook = null;
  assert.equal(await direct(f, 993), false, "the new university account went direct after a failed check");
});
test("connections are closed before the candidates' mapping is stored", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  const order = [];
  f.incoming.closeCachedConnections = () => order.push("close");
  const saving = f.prefs.set.bind(f.prefs);
  f.prefs.set = (name, value) => { if (name === "extensions.unibird.mapping") order.push("save"); return saving(name, value); };
  f.account.identities[0].email = "test@edu.uni-graz.at";
  f.changed("mail.identity.id1.useremail");
  assert.deepEqual(order.slice(0, 2), ["close", "save"]);
});
test("a change of a server's type is watched", async () => {
  const f = fixture({ before: ({ incoming }) => { incoming.type = "pop3"; } });
  assert.equal(await direct(f, 993), true);
  f.incoming.type = "imap";
  f.changed("mail.server.server1.type");
  assert.equal(await direct(f, 993), false, "the account that became an IMAP account stayed direct");
});
test("one queued check at a time; a change reported during the filter's check is not lost", async () => {
  const f = fixture();
  const before = f.reads.dispatched;
  for (let i = 0; i < 1000; i++) f.changed("mail.account.account1.identities");
  assert.equal(f.reads.dispatched - before, 1, "every change queued its own check");
  // During the filter's check another change is reported: the next decision checks again.
  let once = true;
  f.reads.hook = () => { if (once) { once = false; f.changed("mail.account.account1.identities"); } };
  await direct(f, 993);
  f.reads.hook = null;
  const count = f.reads.count;
  await direct(f, 993);
  assert.ok(f.reads.count > count, "a change reported during the check was lost");
  await new Promise(resolve => setImmediate(resolve));
});
test("the queued check runs even when the filter used the pending check before Thunderbird held the change", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.changed("mail.account.account1.identities");
  // Any channel decided before the identity is held uses the pending check on the old state.
  await direct(f, 443);
  f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2600, socketType: 2 } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await direct(f, 2600), false, "the new endpoint went direct after the queued check was skipped");
});
test("a check that cannot be queued still runs at once, and the next change queues again", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  f.reads.dispatchFails = true;
  f.account.identities[0].email = "test@edu.uni-graz.at";
  f.changed("mail.identity.id1.useremail");
  assert.equal(await direct(f, 993), false);
  f.reads.dispatchFails = false;
  const before = f.reads.dispatched;
  f.changed("mail.identity.id1.useremail");
  assert.equal(f.reads.dispatched - before, 1, "no check was queued again after a failed one");
  await new Promise(resolve => setImmediate(resolve));
});
// A read that fails inside a check: the check is not done, university hosts stay blocked.
const failing = () => { throw new Error("NS_ERROR_FAILURE"); };
test("a failing read of an identity during the candidates' check keeps university hosts blocked", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  f.account.identities.push({ key: "id3", get email() { return failing(); }, smtp: { hostname: "mail.test", port: 587, socketType: 2 } });
  f.changed("mail.account.account1.identities");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await direct(f, 993), false, "a university host went direct while its check failed");
});
test("a failing read of the confirmed account's new endpoint keeps university hosts blocked", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { get hostname() { return failing(); }, port: 2600, socketType: 2 } });
  f.changed("mail.account.account1.identities");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await direct(f, 2600), false, "the new endpoint went direct while its check failed");
});
test("a failing outgoing server lookup is no missing outgoing server", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  f.account.identities.push({ key: "id3", email: "new@edu.uni-graz.at", get smtp() { return failing(); } });
  f.changed("mail.account.account1.identities");
  await new Promise(resolve => setImmediate(resolve));
  // Its outgoing server is unknown: any port of the university host stays blocked.
  assert.equal(await direct(f, 2700), false, "the outgoing server went direct while its lookup failed");
});
test("a server loaded while its check fails leaves the check pending", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  f.account.identities[0].email = "test@edu.uni-graz.at";
  f.reads.hook = failing;
  try { f.serverLoaded(f.incoming); } catch (_) { /* Thunderbird logs a throwing listener. */ }
  assert.equal(await direct(f, 993), false);
  f.reads.hook = null;
  assert.equal(await direct(f, 993), false);
});
test("while a check is queued the filter checks before every decision", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.changed("mail.account.account1.identities");
  // The first decision, on the old state, uses the pending check; then Thunderbird holds the change.
  await direct(f, 443);
  f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2600, socketType: 2 } });
  assert.equal(await direct(f, 2600), false, "a second decision before the queued check let the new endpoint pass");
  await new Promise(resolve => setImmediate(resolve));
});
test("only the observer's own check fails and nothing can be queued: the filter checks before its decision", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  f.account.identities[0].email = "test@edu.uni-graz.at";
  f.reads.dispatchFails = true;
  let once = true;
  f.reads.hook = () => { if (once) { once = false; failing(); } };
  try { f.changed("mail.identity.id1.useremail"); } catch (_) { /* Thunderbird logs a throwing observer. */ }
  f.reads.hook = null;
  f.reads.dispatchFails = false;
  assert.equal(await direct(f, 993), false);
});
test("a change after a queued check ran queues again", async () => {
  const f = fixture();
  f.changed("mail.account.account1.identities");
  await new Promise(resolve => setImmediate(resolve));
  const before = f.reads.dispatched;
  f.changed("mail.account.account1.identities");
  assert.equal(f.reads.dispatched - before, 1);
  await new Promise(resolve => setImmediate(resolve));
});
test("the confirmed account's connections are closed before a gained endpoint is stored", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const order = [];
  f.incoming.closeCachedConnections = () => order.push("close");
  const saving = f.prefs.set.bind(f.prefs);
  f.prefs.set = (name, value) => { if (name === "extensions.unibird.mapping") order.push("save"); return saving(name, value); };
  f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2600, socketType: 2 } });
  f.changed("mail.account.account1.identities");
  assert.deepEqual(order.slice(0, 2), ["close", "save"]);
  await new Promise(resolve => setImmediate(resolve));
});
// The too strict direction: an expected case is no failed check, a university port outside the rules stays direct.
const outsideRules = f => direct(f, 2700);
test("an identity without an address and an outgoing server without a name fail no check", async () => {
  const f = fixture();
  f.account.identities.push({ key: "id3", email: null, smtp: { hostname: null, port: 25, socketType: 0 } });
  f.changed("mail.account.account1.identities");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await outsideRules(f), true, "a university port outside the rules was blocked after a check that did not fail");
});
test("the candidates' mapping is stored only when it changed", async () => {
  const f = fixture();
  let saves = 0;
  const saving = f.prefs.set.bind(f.prefs);
  f.prefs.set = (name, value) => { if (name === "extensions.unibird.mapping") saves++; return saving(name, value); };
  f.changed("mail.server.server1.port");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saves, 0, "an unchanged mapping was stored again");
});
test("a notification during the filter's own working check blocks nothing that matches a rule, and no foreign host", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const connected = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await connected, true);
  const decide = (host, port) => new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: host, port } }, null, { onProxyFilterResult: resolve }));
  // Fires in the filter's check: a nested notification from a pref the check itself causes.
  const identities = f.account.identities;
  let once = false;
  Object.defineProperty(f.account, "identities", { configurable: true, get() { if (once) { once = false; f.changed("mail.smtp.defaultserver"); } return identities; } });
  const nested = () => { once = true; };
  for (const [host, port, expected] of [["mail.test", 993, 1080], ["other.test", 443, null]]) {
    f.changed("mail.server.server1.port");
    nested();
    const result = await decide(host, port);
    assert.equal(result === null ? null : result.port, expected, `${host}:${port}`);
    assert.equal(once, false, "the notification never came");
    await new Promise(resolve => setImmediate(resolve));
  }
  // A university endpoint that no rule covers waits for a settled check.
  f.changed("mail.server.server1.port");
  nested();
  assert.equal((await decide("mail.test", 2700))?.port, 43210, "an endpoint no rule covers went direct after an unsettled check");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await decide("mail.test", 2700), null, "the block outlasted the settled check");
});
// Every pair of calls inside one filter decision: Thunderbird tells of a new identity at call i
// and holds it only at call j, with no second notification. Property reads on the accounts,
// their servers and identities count as calls.
test("an identity told of during a decision and held only later never goes direct, and nothing stays blocked", { timeout: 600000 }, async () => {
  const third = () => ({ key: "account3", incomingServer: { key: "server3", type: "imap", hostName: "mail.test", username: "third", prettyName: "Third", port: 1993, socketType: 3, closeCachedConnections() {}, performBiff() {} },
    identities: [{ key: "id5", email: "third@private.test" }] });
  const counting = (accounts, tick) => {
    const cache = new WeakMap();
    const wrap = value => {
      if (value === null || typeof value !== "object") return value;
      if (Array.isArray(value)) return value.map(wrap);
      if (!cache.has(value)) cache.set(value, new Proxy(value, { get(target, name) { if (typeof name !== "symbol") tick(); const item = target[name]; return typeof item === "function" ? item.bind(target) : wrap(item); } }));
      return cache.get(value);
    };
    for (let index = 0; index < accounts.length; index++) accounts[index] = wrap(accounts[index]);
  };
  const states = {
    candidates: async tick => { let target; const f = fixture({ before: ({ accounts }) => { target = third(); accounts.push(target); counting(accounts, tick); } }); return { f, target, pref: "mail.account.account3.identities" }; },
    confirmed: async tick => { let target; const f = fixture({ before: ({ accounts, account }) => { target = account; counting(accounts, tick); } });
      await f.api.choose("account1", true); const connected = f.api.setPort(1080); f.pendingProbes.shift()(); await connected; return { f, target, pref: "mail.account.account1.identities" }; },
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const report = [];
  for (const [name, make] of Object.entries(states)) {
    const run = async (i, j) => {
      let active = false, count = 0, fired = 0;
      const state = await make(() => {
        if (!active) return;
        count++;
        if (count !== i && count !== j) return;
        active = false;
        fired++;
        if (count === i) state.f.changed(state.pref);
        else state.target.identities.push({ key: "id9", email: "new@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2600, socketType: 2 } });
        active = true;
      });
      await settle();
      const { f } = state;
      // A change is pending when the decision comes, so the filter checks.
      f.changed("mail.smtpserver.smtp1.port");
      active = true;
      const now = await direct(f, 2600);
      active = false;
      const before = await direct(f, 2600);
      await settle();
      const after = await direct(f, 2600);
      await settle();
      const free = await direct(f, 4444);
      return { count, fired, now, before, after, free };
    };
    const calls = (await run(0, 0)).count;
    let cells = 0, wentDirect = 0, stayed = 0, sample = "";
    for (let i = 1; i <= calls; i++) for (let j = i + 1; j <= 2 * calls + 2; j++) {
      const result = await run(i, j);
      if (result.fired < 2) continue;
      cells++;
      if (result.now || result.before || result.after) { wentDirect++; sample ||= `i=${i} j=${j} ${JSON.stringify(result)}`; }
      if (!result.free) { stayed++; sample ||= `i=${i} j=${j} ${JSON.stringify(result)}`; }
    }
    report.push({ name, calls, cells, wentDirect, stayed, sample });
  }
  for (const item of report) assert.ok(item.cells > 0, `${item.name}: no cell had both events`);
  assert.deepEqual(report.map(({ name, wentDirect, stayed, sample }) => ({ name, wentDirect, stayed, sample })),
    report.map(({ name }) => ({ name, wentDirect: 0, stayed: 0, sample: "" })), JSON.stringify(report.map(({ name, calls, cells }) => ({ name, calls, cells }))));
});
test("after a dispatch that failed the filter checks before every decision until one succeeds", async () => {
  const f = fixture();
  f.reads.dispatchFails = true;
  f.changed("mail.server.server1.port");
  for (let decision = 0; decision < 3; decision++) {
    const before = f.reads.count;
    await outsideRules(f);
    assert.ok(f.reads.count > before, `decision ${decision} did not check`);
  }
  f.reads.dispatchFails = false;
  f.changed("mail.server.server1.port");
  await new Promise(resolve => setImmediate(resolve));
  const before = f.reads.count;
  await outsideRules(f);
  assert.equal(f.reads.count, before, "checks went on after a dispatch succeeded");
});
for (const [name, setup] of [
  ["an account without a server", f => { f.accounts.push({ key: "account9", incomingServer: null, identities: [] }); f.changed("mail.accountmanager.accounts"); }],
  ["an identity whose outgoing server is no SMTP server", f => { f.prefs.set("mail.smtp.defaultserver", "throw"); f.account.identities[0].smtp = null; f.changed("mail.smtp.defaultserver"); }],
  ["the observer's own working check", f => { f.changed("mail.server.server1.port"); }],
]) {
  test(`after a check with ${name} a university port outside the rules stays direct`, async () => {
    const f = fixture();
    await setup(f);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await outsideRules(f), true);
  });
}
test("a confirmed account found gone outside a check leaves nothing pending", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  await new Promise(resolve => setImmediate(resolve));
  // Gone before Thunderbird tells: the status read finds no account, which is expected.
  f.accounts.splice(f.accounts.indexOf(f.account), 1);
  assert.equal((await f.api.inspect()).valid, false);
  const before = f.reads.count;
  assert.equal(await outsideRules(f), true);
  assert.equal(f.reads.count, before, "a missing account counted as a failed check");
});
test("a failing check blocks only university hosts", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  f.changed("mail.identity.id1.useremail");
  f.reads.hook = failing;
  const result = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "example.org", port: 993 } }, null, { onProxyFilterResult: resolve }));
  f.reads.hook = null;
  assert.equal(result, null, "another host was blocked while a check failed");
  await new Promise(resolve => setImmediate(resolve));
});
test("the candidates list an identity without an address with an empty one", async () => {
  const f = fixture();
  f.account.identities.unshift({ key: "id0", email: null, smtp: null });
  const [candidate] = await f.api.candidates();
  assert.equal(candidate.identities[0].email, "");
});
test("a candidates' mapping whose save failed is stored at the next check", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  const saving = f.prefs.set.bind(f.prefs);
  let refuse = true;
  f.prefs.set = (name, value) => { if (name === "extensions.unibird.mapping" && refuse) { refuse = false; throw new Error("NS_ERROR_FAILURE"); } return saving(name, value); };
  f.account.identities[0].email = "test@edu.uni-graz.at";
  try { f.changed("mail.identity.id1.useremail"); } catch (_) { /* Thunderbird logs a throwing observer. */ }
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(JSON.parse(f.prefs.get("extensions.unibird.mapping") || "null")?.rules?.length, "the refused mapping was never stored");
});
// Thunderbird tells of an identity before the account shows it, while the filter's check runs.
function lateIdentity(f) {
  let current = [...f.account.identities];
  let armed = false;
  Object.defineProperty(f.account, "identities", { configurable: true, get() {
    if (!armed) return current;
    armed = false;
    const snapshot = current;
    // The observer sees the old state, then the identity is held.
    f.changed("mail.account.account1.identities");
    current = [...current, { key: "id3", email: "new@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 587, socketType: 2 } }];
    return snapshot;
  } });
  return () => { armed = true; };
}
test("an identity told of during the filter's check, before it is held, is checked again before the decision", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  const arm = lateIdentity(f);
  f.changed("mail.server.server1.port");
  arm();
  assert.equal(await direct(f, 993), false, "the new university account's IMAP went direct on the old snapshot");
  await new Promise(resolve => setImmediate(resolve));
});
test("a check that stays unsettled after checking again blocks university hosts", async () => {
  const f = fixture();
  f.changed("mail.server.server1.port");
  // Every check causes another notification: it never settles.
  let rounds = 0;
  const unsettle = () => { f.reads.hook = null; if (rounds++ < 6) { f.changed("mail.smtp.defaultserver"); f.reads.hook = unsettle; } };
  f.reads.hook = unsettle;
  assert.equal(await outsideRules(f), false, "a check that never settled let a university decision pass");
  f.reads.hook = null;
  await new Promise(resolve => setImmediate(resolve));
});
test("an unchanged stored mapping still closes the university connections at start", async () => {
  const first = fixture();
  const initial = [...first.prefs];
  let closed = 0;
  fixture({ initial, before: ({ incoming }) => { incoming.closeCachedConnections = () => { closed++; }; } });
  assert.ok(closed > 0, "a connection Thunderbird opened before the start stayed open");
});
test("a mapping pref that cannot be read at start leaves the filter blocking", async () => {
  let f, refused = 0;
  try {
    f = fixture({ before: ({ services }) => {
      const getting = services.prefs.getStringPref;
      services.prefs.getStringPref = (key, fallback) => {
        if (key === "extensions.unibird.mapping") { refused++; throw new Error("NS_ERROR_FAILURE"); }
        return getting(key, fallback);
      };
    } });
  } catch (_) { assert.fail("the start failed on a pref read"); }
  assert.ok(refused > 0, "the pref was never read");
  assert.equal(await direct(f, 993), false, "the university account's IMAP went direct");
});
test("a mapping whose pref file could not be written is saved again at the next check", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  let writes = 0, refuse = true;
  f.services.prefs.savePrefFile = () => { if (refuse) { refuse = false; throw new Error("NS_ERROR_FILE_ACCESS_DENIED"); } writes++; };
  f.account.identities[0].email = "test@edu.uni-graz.at";
  try { f.changed("mail.identity.id1.useremail"); } catch (_) { /* Thunderbird logs a throwing observer. */ }
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(writes > 0, "the pref file was never written after the refused write");
});
test("after a dispatch that failed the filter's next decision queues the check again", async () => {
  const f = fixture();
  f.reads.dispatchFails = true;
  f.changed("mail.server.server1.port");
  f.reads.dispatchFails = false;
  const before = f.reads.dispatched;
  await outsideRules(f);
  assert.equal(f.reads.dispatched - before, 1, "the check was queued only at the next notification");
  await new Promise(resolve => setImmediate(resolve));
  const reads = f.reads.count;
  await outsideRules(f);
  assert.equal(f.reads.count, reads, "checks went on after the queued one ran");
});
// Thunderbird drops every filter's result for a host on its "No proxy for" list.
test("a \"No proxy for\" entry covering a university endpoint is named, closes its connections and stops the add-on's fetch", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const connected = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await connected, true);
  assert.equal((await f.api.inspect()).bypass, null);
  let closed = 0, biffs = 0;
  f.incoming.closeCachedConnections = () => { closed++; };
  f.incoming.performBiff = () => { biffs++; };
  f.prefs.set("network.proxy.no_proxies_on", "localhost, .test");
  f.proxyListChanged();
  assert.equal((await f.api.inspect()).bypass, ".test");
  assert.ok(closed > 0, "connections stayed open");
  await f.api.checkMail(true);
  assert.equal(biffs, 0, "the add-on fetched mail that goes direct");
  // Removed: recovered without a restart.
  f.prefs.set("network.proxy.no_proxies_on", "localhost");
  f.proxyListChanged();
  assert.equal((await f.api.inspect()).bypass, null);
  await f.api.checkMail(true);
  assert.equal(biffs, 1);
});
test("a \"No proxy for\" entry stored before the start covers a candidate and closes its connections at once", async () => {
  let closed = 0;
  const f = fixture({ initial: [["network.proxy.no_proxies_on", "mail.test:993"]], before: ({ incoming }) => { incoming.closeCachedConnections = () => { closed++; }; } });
  assert.equal((await f.api.inspect()).bypass, "mail.test:993");
  assert.ok(closed > 0);
});
test("removing a \"No proxy for\" entry closes connections opened direct meanwhile before it counts as recovered", async () => {
  const f = fixture({ initial: [["network.proxy.no_proxies_on", "mail.test"]] });
  let closed = 0;
  f.incoming.closeCachedConnections = () => { closed++; };
  f.prefs.set("network.proxy.no_proxies_on", "");
  f.proxyListChanged();
  assert.ok(closed > 0, "a connection opened direct during the exception stayed");
  assert.equal((await f.api.inspect()).bypass, null);
});
test("a mapping whose connections could not be closed is closed and stored at the next check", async () => {
  const f = fixture({ before: ({ account }) => { account.identities[0].email = "test@private.test"; } });
  let refuse = true, closed = 0, writes = 0;
  f.incoming.closeCachedConnections = () => { if (refuse) { refuse = false; throw new Error("NS_ERROR_FAILURE"); } closed++; };
  f.services.prefs.savePrefFile = () => { writes++; };
  f.account.identities[0].email = "test@edu.uni-graz.at";
  try { f.changed("mail.identity.id1.useremail"); } catch (_) { /* Thunderbird logs a throwing observer. */ }
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(closed > 0 && writes > 0, `closed ${closed}, written ${writes}`);
});
test("removing a \"No proxy for\" entry closes connections also when the mapping was switched on meanwhile", async () => {
  const f = fixture();
  await f.api.choose("account1", false);
  f.prefs.set("network.proxy.no_proxies_on", "mail.test");
  f.proxyListChanged();
  await f.api.choose("account1", true);
  // Thunderbird connects direct now; then the entry goes.
  let closed = 0;
  f.incoming.closeCachedConnections = () => { closed++; };
  f.prefs.set("network.proxy.no_proxies_on", "");
  f.proxyListChanged();
  assert.ok(closed > 0, "the connection opened direct during the exception stayed");
});
test("a change of the \"No proxy for\" list is told to the background at once", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  let told = 0;
  f.api.onBypassChanged.addListener(() => { told++; });
  f.prefs.set("network.proxy.no_proxies_on", "mail.test");
  f.proxyListChanged();
  f.prefs.set("network.proxy.no_proxies_on", "");
  f.proxyListChanged();
  assert.equal(told, 2);
});
test("a server without a host name fails neither the start nor the closing nor the account list", async () => {
  let f;
  try {
    f = fixture({ before: ({ accounts }) => { accounts[1].incomingServer.hostName = null; } });
  } catch (error) { assert.fail(`the start failed: ${error.message}`); }
  await f.api.choose("account1", true);
  const stored = [...f.prefs];
  const mapping = JSON.parse(f.prefs.get("extensions.unibird.mapping"));
  // A server recorded in the earlier format, whose host is gone now.
  mapping.servers = { server1: "imap://fixture@mail.test" };
  const initial = stored.map(([name, value]) => [name, name === "extensions.unibird.mapping" ? JSON.stringify(mapping) : value]);
  try {
    f = fixture({ initial, before: ({ incoming }) => { incoming.hostName = null; } });
  } catch (error) { assert.fail(`the start with a recorded server failed: ${error.message}`); }
  const listed = await f.api.candidates();
  assert.equal(JSON.stringify(listed.map(item => [item.id, item.host])), JSON.stringify([["account1", ""]]));
});
test("the confirmed account's new endpoint is closed and stored at the next check after either failed", async () => {
  for (const failing of ["close", "write"]) {
    const f = fixture();
    await f.api.choose("account1", true);
    let refuse = true, closed = 0, writes = 0;
    f.incoming.closeCachedConnections = () => { if (failing === "close" && refuse) { refuse = false; throw new Error("NS_ERROR_FAILURE"); } closed++; };
    f.services.prefs.savePrefFile = () => { if (failing === "write" && refuse) { refuse = false; throw new Error("NS_ERROR_FILE_ACCESS_DENIED"); } writes++; };
    f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2600, socketType: 2 } });
    try { f.changed("mail.account.account1.identities"); } catch (_) { /* Thunderbird logs a throwing observer. */ }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(refuse, false, `${failing}: never refused`);
    assert.ok(closed > 0 && writes > 0, `${failing}: closed ${closed}, written ${writes}`);
    assert.equal(JSON.parse(f.prefs.get("extensions.unibird.mapping")).reconfirm, true);
  }
});
test("a check that failed once blocks no longer after a check that went through", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const connected = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await connected, true);
  const route = () => new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "mail.test", port: 993 } }, null, { onProxyFilterResult: resolve }));
  f.changed("mail.server.server1.port");
  // The filter's own check fails once.
  const identities = f.account.identities;
  let refuse = true;
  Object.defineProperty(f.account, "identities", { configurable: true, get() { if (refuse) { refuse = false; throw new Error("NS_ERROR_FAILURE"); } return identities; } });
  assert.equal((await route()).port, 43210, "the failed check did not block");
  assert.equal(refuse, false);
  await new Promise(resolve => setImmediate(resolve));
  // The failed check also dropped the port: confirmed again.
  const again = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await again, true);
  f.changed("mail.server.server1.port");
  assert.equal((await route()).port, 1080, "a check that went through still blocked");
  // Until the queued check ran, only a university endpoint that no rule covers waits.
  const decide = (host, port) => new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: host, port } }, null, { onProxyFilterResult: resolve }));
  assert.equal((await decide("mail.test", 2700))?.port, 43210);
  assert.equal(await decide("other.test", 443), null);
  await new Promise(resolve => setImmediate(resolve));
  // One turn later the queued check ran: free.
  assert.equal(await decide("mail.test", 2700), null, "still blocked after the queued check ran");
});
test("after a dispatch that went through again the filter queues no more", async () => {
  const f = fixture();
  f.reads.dispatchFails = true;
  f.changed("mail.server.server1.port");
  f.reads.dispatchFails = false;
  f.changed("mail.server.server1.port");
  const before = f.reads.dispatched;
  await outsideRules(f);
  await outsideRules(f);
  assert.equal(f.reads.dispatched, before, "a queued check was queued again at every decision");
  await new Promise(resolve => setImmediate(resolve));
});
test("no mail is fetched before the tunnel port is confirmed", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  let biffs = 0;
  f.incoming.performBiff = () => { biffs++; };
  await f.api.checkMail(true);
  assert.equal(biffs, 0);
});
test("a \"No proxy for\" entry stored before the start closes the confirmed account's connections at start", async () => {
  const first = fixture();
  await first.api.choose("account1", true);
  const initial = [...first.prefs, ["network.proxy.no_proxies_on", "mail.test"]];
  let closed = 0;
  fixture({ initial, before: ({ incoming }) => { incoming.closeCachedConnections = () => { closed++; }; } });
  assert.ok(closed > 0, "a connection Thunderbird opened direct before the start stayed open");
});
test("a \"No proxy for\" list that cannot be read counts as covering", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const getting = f.services.prefs.getStringPref;
  f.services.prefs.getStringPref = (key, fallback) => { if (key === "network.proxy.no_proxies_on") throw new Error("NS_ERROR_UNEXPECTED"); return getting(key, fallback); };
  assert.equal((await f.api.inspect()).bypass, "network.proxy.no_proxies_on");
});
test("a \"No proxy for\" entry counts only for a mapping that is switched on, and for any of its rules", async () => {
  const f = fixture();
  await f.api.choose("account1", false);
  f.prefs.set("network.proxy.no_proxies_on", "mail.test");
  assert.equal((await f.api.inspect()).bypass, null, "a switched-off mapping showed the warning");
  await f.api.choose("account1", true);
  // Only the outgoing server's rule is covered.
  f.prefs.set("network.proxy.no_proxies_on", "mail.test:587");
  assert.equal((await f.api.inspect()).bypass, "mail.test:587");
});
test("a close that failed when the \"No proxy for\" entry went is done at the next check before recovery counts", async () => {
  for (const confirmed of [true, false]) {
  const f = fixture();
  if (confirmed) await f.api.choose("account1", true);
  else assert.equal(stored(f).accountId, null, "no candidates' mapping");
  f.prefs.set("network.proxy.no_proxies_on", "mail.test");
  f.proxyListChanged();
  // Refused at the change and again at the inspection.
  let told = 0, closed = 0, refusals = 2;
  f.api.onBypassChanged.addListener(() => { told++; });
  f.incoming.closeCachedConnections = () => { if (refusals > 0) { refusals--; throw new Error("NS_ERROR_FAILURE"); } closed++; };
  f.prefs.set("network.proxy.no_proxies_on", "");
  try { f.proxyListChanged(); } catch (_) { /* Thunderbird logs a throwing observer. */ }
  assert.notEqual((await f.api.inspect()).bypass, null, "recovery counted though the connections were not closed");
  assert.equal(refusals, 0);
  // No other notification comes: the close is queued by itself.
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(closed > 0, "the close was never done again");
  assert.equal((await f.api.inspect()).bypass, null);
  assert.ok(told >= 2, "the recovery was not told");
  }
});
test("a close that failed twice after the \"No proxy for\" entry went is done again at the regular inspection", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.prefs.set("network.proxy.no_proxies_on", "mail.test");
  f.proxyListChanged();
  let refusals = 2, closed = 0;
  f.incoming.closeCachedConnections = () => { if (refusals > 0) { refusals--; throw new Error("NS_ERROR_FAILURE"); } closed++; };
  f.prefs.set("network.proxy.no_proxies_on", "");
  try { f.proxyListChanged(); } catch (_) { /* Thunderbird logs a throwing observer. */ }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refusals, 0, "the queued close was not tried");
  const { bypass } = await f.api.inspect();
  assert.ok(closed > 0, "the close was not done again at the inspection");
  assert.equal(bypass, null, "the warning stayed after the close went through");
});
test("connections Thunderbird opened while the add-on was off are closed at start, also for a confirmed account", async () => {
  const rules = [{ host: "mail.test", port: 993, tls: true, socket: 3 }, { host: "mail.test", port: 587, tls: false, socket: 2 }];
  let closed = 0;
  fixture({ initial: [["extensions.unibird.mapping", JSON.stringify({ accountId: "account1", enabled: true, rules, guard: {}, servers: {}, reconfirm: false })]],
    before: ({ incoming }) => { incoming.closeCachedConnections = () => { closed++; }; } });
  assert.ok(closed > 0, "a direct connection from before the start stayed open");
});
test("a close at start that fails leaves the start complete and the close owed, for a confirmed account and for candidates", async () => {
  const rules = [{ host: "mail.test", port: 993, tls: true, socket: 3 }, { host: "mail.test", port: 587, tls: false, socket: 2 }];
  for (const confirmed of [true, false]) {
    const initial = confirmed ? [["extensions.unibird.mapping", JSON.stringify({ accountId: "account1", enabled: true, rules, guard: {}, servers: {}, reconfirm: false })]] : [];
    let closed = 0, refusals = 1, f;
    try {
      f = fixture({ initial, before: ({ incoming }) => { incoming.closeCachedConnections = () => { if (refusals > 0) { refusals--; throw new Error("NS_ERROR_FAILURE"); } closed++; }; } });
    } catch (_) { assert.fail("the start failed on a refused close"); }
    assert.equal(refusals, 0, "the close at start was not tried");
    assert.deepEqual(f.watching(), { observer: true, servers: true, proxyList: true }, "observers missing after the refused close");
    // The close is owed: the warning stands until it went through, which the next inspection tries.
    const { bypass } = await f.api.inspect();
    assert.ok(closed > 0, "the refused close was never tried again");
    assert.equal(bypass, null);
    if (confirmed) {
      // A new endpoint of the confirmed account is blocked as soon as Thunderbird tells of it.
      f.account.identities.push({ key: "id3", email: "alias@edu.uni-graz.at", smtp: { hostname: "mail.test", port: 2600, socketType: 2 } });
      f.changed("mail.account.account1.identities");
      assert.equal(await direct(f, 2600), false, "the confirmed account's new endpoint went direct");
      await new Promise(resolve => setImmediate(resolve));
    }
    // A change of the "No proxy for" list still closes and is told.
    let told = 0;
    f.api.onBypassChanged.addListener(() => { told++; });
    const before = closed;
    f.prefs.set("network.proxy.no_proxies_on", "mail.test");
    f.proxyListChanged();
    assert.ok(closed > before, "a change of the list closed nothing");
    assert.ok(told > 0, "a change of the list was not told");
    assert.doesNotThrow(() => f.extension.onShutdown(false), "switching off failed");
  }
});
test("a change of the \"No proxy for\" list closes nothing while the mapping is switched off", async () => {
  const f = fixture();
  await f.api.choose("account1", false);
  let closed = 0;
  f.incoming.closeCachedConnections = () => { closed++; };
  f.prefs.set("network.proxy.no_proxies_on", "mail.test");
  f.proxyListChanged();
  assert.equal(closed, 0);
});
test("while a check is held, the confirmed account's server whose name cannot be read is blocked under any name", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const connected = f.api.setPort(1080);
  f.pendingProbes.shift()();
  await connected;
  f.changed("mail.server.server1.hostname");
  Object.defineProperty(f.incoming, "hostName", { configurable: true, get: failing });
  const result = await new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "renamed.test", port: 993 } }, null, { onProxyFilterResult: resolve }));
  assert.equal(result?.port, 43210, "a server name that could not be read let the renamed server go direct");
  Object.defineProperty(f.incoming, "hostName", { configurable: true, writable: true, value: "mail.test" });
  await new Promise(resolve => setImmediate(resolve));
});
test("a check that fails when queued and again before a decision, with none queued any more, blocks a university endpoint no rule covers", async () => {
  const f = fixture();
  f.changed("mail.smtpserver.smtp1.port");
  let refusals = 2;
  f.reads.hook = () => { if (refusals > 0) { refusals--; failing(); } };
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refusals, 1, "the queued check did not run");
  assert.equal(await direct(f, 2700), false, "a failed check with none queued let a university endpoint go direct");
  assert.equal(refusals, 0, "the decision did not check first");
  f.reads.hook = null;
  assert.equal(await direct(f, 2700), true, "still blocked after a check went through");
});
test("a server loaded queues a check, which takes a change Thunderbird holds only after the observer's check", async () => {
  const f = fixture({ late: true });
  f.account.identities[0].email = "test@private.test";
  f.accounts.push(f.account);
  f.serverLoaded(f.incoming);
  f.account.identities[0].email = "test@edu.uni-graz.at";
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.prefs.has("extensions.unibird.mapping") && stored(f).rules.some(rule => rule.host === "mail.test" && rule.port === 993), "no check ran after the server was loaded");
});
test("no connection is closed at start while the mapping is switched off", async () => {
  const rules = [{ host: "mail.test", port: 993, tls: true, socket: 3 }, { host: "mail.test", port: 587, tls: false, socket: 2 }];
  let closed = 0;
  fixture({ initial: [["extensions.unibird.mapping", JSON.stringify({ accountId: "account1", enabled: false, rules, guard: {}, servers: {}, reconfirm: false })]],
    before: ({ incoming }) => { incoming.closeCachedConnections = () => { closed++; }; } });
  assert.equal(closed, 0, "the account switched off lost its connections at start");
});
test("a close that fails after a check could not be queued is queued again and done without a decision", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.reads.dispatchFails = true;
  f.changed("mail.server.server1.port");
  f.reads.dispatchFails = false;
  let refusals = 1, closed = 0;
  f.incoming.closeCachedConnections = () => { if (refusals > 0) { refusals--; failing(); } closed++; };
  f.prefs.set("network.proxy.no_proxies_on", "mail.test");
  try { f.proxyListChanged(); } catch (_) { /* Thunderbird logs a throwing observer. */ }
  assert.equal(refusals, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(closed > 0, "the refused close waited for a decision");
});
test("a close at start that keeps failing has the first decision check first, which blocks a university endpoint no rule covers", async () => {
  const rules = [{ host: "mail.test", port: 993, tls: true, socket: 3 }, { host: "mail.test", port: 587, tls: false, socket: 2 }];
  let refusals = 2;
  const f = fixture({ initial: [["extensions.unibird.mapping", JSON.stringify({ accountId: "account1", enabled: true, rules, guard: {}, servers: {}, reconfirm: false })]],
    before: ({ incoming }) => { incoming.closeCachedConnections = () => { if (refusals > 0) { refusals--; failing(); } }; } });
  assert.equal(refusals, 1);
  assert.equal(await direct(f, 2700), false, "the first decision did not check before the close went through");
  assert.equal(refusals, 0);
});
test("the confirmed account's server under a new name is blocked only while the mapping is on, compared in any case, and also after a check failed with none queued", async () => {
  const renamedRoute = f => new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: "renamed.test", port: 993 } }, null, { onProxyFilterResult: resolve })).then(result => result === null);
  // Every check fails, so no rule learns the new name: only the name read at the decision can hold it.
  const refusing = (f, refusals = Infinity) => {
    const identities = f.account.identities;
    Object.defineProperty(f.account, "identities", { configurable: true, get() { if (refusals > 0) { refusals--; failing(); } return identities; } });
    return () => refusals;
  };
  for (const [enabled, name, blocked] of [[false, "renamed.test", false], [true, "Renamed.TEST", true]]) {
    const f = fixture();
    await f.api.choose("account1", enabled);
    f.changed("mail.server.server1.hostname");
    f.incoming.hostName = name;
    refusing(f);
    assert.equal(await renamedRoute(f), !blocked, `switched on ${enabled}, name ${name}`);
    Object.defineProperty(f.account, "identities", { configurable: true, writable: true, value: [{ key: "id1", email: "test@edu.uni-graz.at" }] });
    await new Promise(resolve => setImmediate(resolve));
  }
  // A check failed in the queued run and again twice at the decision, none queued any more.
  const f = fixture();
  await f.api.choose("account1", true);
  f.changed("mail.server.server1.hostname");
  f.incoming.hostName = "renamed.test";
  const left = refusing(f, 3);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(left(), 2, "the queued check did not run");
  assert.equal(await renamedRoute(f), false, "the renamed server went direct after a failed check");
  assert.equal(left(), 0);
});
// Across two decisions, before the queued check: one or two changes, each told of at one call and
// held at a later one. A decision for a new endpoint that returns direct after its change was held
// is a fault; once the queued checks ran, nothing outside the rules stays blocked. A change is an
// added identity, or the confirmed account's server renamed to a host off the university list.
test("changes told of before or during two decisions and held at any later call never go direct, and nothing stays blocked", { timeout: 600000 }, async () => {
  const third = () => ({ key: "account3", incomingServer: { key: "server3", type: "imap", hostName: "mail.test", username: "third", prettyName: "Third", port: 1993, socketType: 3, closeCachedConnections() {}, performBiff() {} },
    identities: [{ key: "id5", email: "third@private.test" }] });
  const counting = (accounts, tick) => {
    const cache = new WeakMap();
    const wrap = value => {
      if (value === null || typeof value !== "object") return value;
      if (Array.isArray(value)) return value.map(wrap);
      if (!cache.has(value)) cache.set(value, new Proxy(value, { get(target, name) { if (typeof name !== "symbol") tick(); const item = target[name]; return typeof item === "function" ? item.bind(target) : wrap(item); } }));
      return cache.get(value);
    };
    for (let index = 0; index < accounts.length; index++) accounts[index] = wrap(accounts[index]);
  };
  const ports = { A: 2600, B: 2700 };
  const route = (f, host, port) => new Promise(resolve => f.filter().applyFilter({ URI: { asciiHost: host, port } }, null, { onProxyFilterResult: resolve })).then(result => result === null);
  const identity = target => ({ hold: change => target.identities.push({ key: `id-${change}`, email: `${change.toLowerCase()}@edu.uni-graz.at`, smtp: { hostname: "mail.test", port: ports[change], socketType: 2 } }),
    decide: (f, change) => direct(f, ports[change]) });
  const confirm = async f => { await f.api.choose("account1", true); const connected = f.api.setPort(1080); f.pendingProbes.shift()(); await connected; };
  const states = {
    candidates: async tick => { let target; const f = fixture({ before: ({ accounts }) => { target = third(); accounts.push(target); counting(accounts, tick); } }); return { f, ...identity(target), pref: "mail.account.account3.identities" }; },
    confirmed: async tick => { let target; const f = fixture({ before: ({ accounts, account }) => { target = account; counting(accounts, tick); } });
      await confirm(f); return { f, ...identity(target), pref: "mail.account.account1.identities" }; },
    renamed: async tick => { let target; const f = fixture({ before: ({ accounts, incoming }) => { target = incoming; counting(accounts, tick); } });
      await confirm(f); return { f, hold: () => { target.hostName = "renamed.test"; }, decide: f => route(f, "renamed.test", 993), pref: "mail.server.server1.hostname" }; },
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const report = [];
  for (const [name, make] of Object.entries(states)) {
    // events: call number -> [["tell" | "hold", "A" | "B"]]
    const run = async events => {
      let active = false, count = 0;
      const held = new Set(), done = [];
      const tick = () => {
        if (!active) return;
        count++;
        for (const [kind, change] of events.get(count) || []) {
          active = false;
          if (kind === "tell") state.f.changed(state.pref);
          else { state.hold(change); held.add(change); }
          done.push(kind + change);
          active = true;
        }
      };
      const state = await make(tick);
      await settle();
      const { f } = state;
      const faults = [];
      const decide = async change => {
        const result = await state.decide(f, change);
        if (result && held.has(change)) faults.push(`${change} direct after its change was held`);
      };
      f.changed("mail.smtpserver.smtp1.port");
      // Call 0: before the first decision.
      count = -1;
      active = true;
      tick();
      await decide("A");
      await decide("B");
      active = false;
      await decide("A");
      await decide("B");
      await settle();
      await decide("A");
      await decide("B");
      await settle();
      if (!await direct(f, 4444)) faults.push("blocked after the queued checks");
      return { count, fired: done.length, faults };
    };
    const calls = (await run(new Map())).count;
    const add = (events, at, item) => events.set(at, [...(events.get(at) || []), item]);
    let cells = 0, faulty = 0, sample = "";
    const record = async (events, wanted) => {
      const result = await run(events);
      if (result.fired < wanted) return;
      cells++;
      if (result.faults.length) { faulty++; sample ||= `${JSON.stringify([...events])}: ${result.faults}`; }
    };
    const limit = 2 * calls + 4;
    for (let i = 0; i <= limit; i++) for (let j = i + 1; j <= limit; j++) {
      const events = new Map();
      add(events, i, ["tell", "A"]);
      add(events, j, ["hold", "A"]);
      await record(events, 2);
    }
    const step = Math.max(1, Math.ceil(limit / 7));
    // Two changes only of identities.
    if (name !== "renamed") for (let i = 0; i <= limit; i += step) for (let j = i + 1; j <= limit; j += step) for (let k = 0; k <= limit; k += step) for (let l = k + 1; l <= limit; l += step) {
      const events = new Map();
      add(events, i, ["tell", "A"]);
      add(events, j, ["hold", "A"]);
      add(events, k, ["tell", "B"]);
      add(events, l, ["hold", "B"]);
      await record(events, 4);
    }
    report.push({ name, calls, cells, faulty, sample });
  }
  for (const item of report) assert.ok(item.cells > 100, `${item.name}: only ${item.cells} cells had all events`);
  assert.deepEqual(report.map(({ name, faulty, sample }) => ({ name, faulty, sample })), report.map(({ name }) => ({ name, faulty: 0, sample: "" })),
    JSON.stringify(report.map(({ name, calls, cells }) => ({ name, calls, cells }))));
});
test("a change of the \"No proxy for\" list is told after the connections are closed, and also when closing failed", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  let closed = 0, refuse = false;
  const seen = [];
  f.incoming.closeCachedConnections = () => { if (refuse) { refuse = false; throw new Error("NS_ERROR_FAILURE"); } closed++; };
  f.api.onBypassChanged.addListener(() => { seen.push(closed); });
  f.prefs.set("network.proxy.no_proxies_on", "mail.test");
  f.proxyListChanged();
  assert.deepEqual(seen, [1], "told before the connections were closed");
  refuse = true;
  f.prefs.set("network.proxy.no_proxies_on", "");
  try { f.proxyListChanged(); } catch (_) { /* Thunderbird logs a throwing observer. */ }
  assert.equal(seen.length, 2, "a failed close was not told");
  await new Promise(resolve => setImmediate(resolve));
});
test("the \"No proxy for\" observer and the background's listener go at shutdown", async () => {
  const f = fixture();
  let told = 0;
  const listener = () => { told++; };
  f.api.onBypassChanged.addListener(listener);
  f.api.onBypassChanged.removeListener(listener);
  f.proxyListChanged();
  assert.equal(told, 0, "a removed listener was still told");
  f.extension.onShutdown(true);
  assert.equal(f.watching().proxyList, false, "the observer stayed after shutdown");
});
test("a change of the \"No proxy for\" list closes only servers on the mapping's hosts", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  let foreign = 0;
  f.accounts[1].incomingServer.closeCachedConnections = () => { foreign++; };
  f.prefs.set("network.proxy.no_proxies_on", "mail.test");
  f.proxyListChanged();
  assert.equal(foreign, 0);
});

const ID = "unibird@mschabhuettl.github.io";
const decide = (filter, uri) => new Promise(resolve => filter.applyFilter({ URI: uri }, "supplied", { onProxyFilterResult: resolve }));
const updated = async options => {
  const f = fixture(options);
  await f.api.choose("account1", true);
  f.addons().onInstalling({ id: ID });
  f.extension.onShutdown(false);
  return f;
};
test("an update leaves a hold on the mapped endpoints until the new version announces its filter", async () => {
  const f = await updated();
  const hold = f.filter();
  assert.ok(hold, "no hold after an update");
  assert.equal(f.closed(), false, "the dead port is kept for the hold");
  assert.deepEqual(await decide(hold, { asciiHost: "mail.test", port: 993 }), { type: "socks", host: "127.0.0.1", port: 43210, flags: 1, failover: null });
  assert.equal(await decide(hold, { asciiHost: "example.org", port: 443 }), "supplied");
  assert.equal(f.timer().ms, 120000);
  // The new version registers its filter.
  f.services.obs.notifyObservers(null, "unibird-filter-registered");
  assert.equal(f.filter(), null, "the hold stays after the new filter stands");
  assert.deepEqual([f.observing("unibird-filter-registered"), f.addonCount()], [0, 0], "the hold left something behind");
  // The dead port stays bound until the limit, for decisions of a chain begun before.
  assert.equal(f.closed(), false, "the dead port was released with the announcement");
  // Ended once only.
  f.services.obs.notifyObservers(null, "unibird-filter-registered");
  assert.equal(f.closed(), false);
  f.timer().callback.notify();
  assert.deepEqual([f.closed(), f.timer()], [true, null], "the dead port outlived the limit");
});
test("a hold blocks exactly the mapped host and port, case-blind and with the scheme's default port, from the last place", async () => {
  const f = await updated();
  const hold = f.filter();
  assert.equal(f.position(), 0xffffffff, "the hold does not decide last");
  assert.equal((await decide(hold, { asciiHost: "MAIL.Test", port: 993 })).port, 43210, "an upper-case host passed");
  assert.equal(await decide(hold, { asciiHost: "mail.test", port: 2525 }), "supplied", "another port of the mapped host was blocked");
  // Without a port in the address, the scheme's default (993 in the fixture) counts.
  assert.equal((await decide(hold, { asciiHost: "mail.test", port: -1, scheme: "imap" })).port, 43210, "the default port passed");
});
test("a shutdown after a start that failed before its add-on listener does not throw", async () => {
  for (const isAppShutdown of [true, false]) {
    const f = fixture();
    f.run("removal = null");
    assert.doesNotThrow(() => f.extension.onShutdown(isAppShutdown), String(isAppShutdown));
    assert.deepEqual([f.filter(), f.closed()], [null, true]);
  }
});
test("a version announces its filter only once it is registered", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const announced = f.order.indexOf("unibird-filter-registered");
  assert.ok(announced > f.order.indexOf("filter") && f.order.indexOf("filter") >= 0, `order: ${f.order}`);
});
test("a hold ends at its limit, and with a removal or disabling meanwhile", async () => {
  const limit = await updated();
  limit.timer().callback.notify();
  assert.deepEqual([limit.filter(), limit.closed(), limit.addonCount()], [null, true, 0], "limit");
  for (const event of ["onUninstalling", "onDisabling"]) {
    const f = await updated();
    f.addonEvent(event, { id: "other@example.org" });
    assert.ok(f.filter(), `${event} of another add-on ended the hold`);
    f.addonEvent(event, { id: ID });
    assert.deepEqual([f.filter(), f.closed(), f.timer()], [null, true, null], event);
  }
});
test("a failure inside the hold keeps mapped and unknown hosts closed and passes others", async () => {
  const f = await updated();
  const hold = f.filter();
  const throwing = host => ({ asciiHost: host, get port() { throw new Error("broken"); } });
  assert.equal((await decide(hold, throwing("mail.test"))).port, 43210);
  assert.equal((await decide(hold, { get asciiHost() { throw new Error("no host"); } })).port, 43210);
  assert.equal(await decide(hold, throwing("example.org")), "supplied");
});
test("no hold when Thunderbird quits, on disabling, on removal, or while switched off for the account", async () => {
  const quit = fixture();
  await quit.api.choose("account1", true);
  quit.addons().onInstalling({ id: ID });
  quit.extension.onShutdown(true);
  const disabled = fixture();
  await disabled.api.choose("account1", true);
  disabled.extension.onShutdown(false);
  const removed = fixture();
  await removed.api.choose("account1", true);
  removed.addons().onInstalling({ id: ID });
  removed.addons().onUninstalling({ id: ID });
  removed.extension.onShutdown(false);
  const off = fixture();
  await off.api.choose("account1", false);
  off.addons().onInstalling({ id: ID });
  off.extension.onShutdown(false);
  for (const [name, f] of Object.entries({ quit, disabled, removed, off })) {
    assert.deepEqual([f.filter(), f.closed(), f.timer()], [null, true, null], name);
  }
});
test("a removal or disabling while an update runs, or an install that ended before it began, leaves no hold and restores the guard", async () => {
  const cases = {
    removed: f => { f.addons().onInstalling({ id: ID }); f.addons().onUninstalling({ id: ID }); },
    disabled: f => { f.addons().onInstalling({ id: ID }); f.addons().onDisabling({ id: ID }); },
    // A temporary reload reports the install only after the new version started.
    unmatched: f => { f.addons().onInstalled({ id: ID }); },
    // An undone removal ends with a cancel that no install began.
    undone: f => { f.addons().onUninstalling({ id: ID }); f.addons().onOperationCancelled({ id: ID }); },
  };
  for (const [name, events] of Object.entries(cases)) {
    const f = fixture();
    await f.api.choose("account1", true);
    assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), false, name);
    events(f);
    f.extension.onShutdown(false);
    assert.deepEqual([f.filter(), f.closed(), f.timer()], [null, true, null], name);
    assert.equal(f.prefs.get("mail.server.server1.login_at_startup"), true, `${name}: the guard stayed on`);
  }
});
test("a hold ends at its deadline on the next decision, also without the timer", async () => {
  const f = await updated();
  const hold = f.filter();
  f.clock.now += 119999;
  assert.equal((await decide(hold, { asciiHost: "mail.test", port: 993 })).port, 43210);
  f.clock.now += 1;
  assert.equal(await decide(hold, { asciiHost: "mail.test", port: 993 }), "supplied");
  assert.deepEqual([f.filter(), f.closed(), f.timer()], [null, true, null]);
});
test("a hold keeps its deadline with ChromeUtils.now() alone, and on the wall clock without either", async () => {
  for (const clocks of ["ChromeUtils", "none"]) {
    const f = await updated({ clocks });
    const hold = f.filter();
    assert.ok(hold, `${clocks}: no hold`);
    f.clock.now += 119999;
    assert.equal((await decide(hold, { asciiHost: "mail.test", port: 993 })).port, 43210, clocks);
    f.clock.now += 1;
    assert.equal(await decide(hold, { asciiHost: "mail.test", port: 993 }), "supplied", clocks);
  }
});
test("a failure while setting up the hold leaves no filter behind and is logged", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.addons().onInstalling({ id: ID });
  f.services.obs.addObserver = () => { throw new Error("forced"); };
  f.extension.onShutdown(false);
  assert.deepEqual([f.filter(), f.closed(), f.timer()], [null, true, null]);
  assert.match(f.messages.join("\n"), /update hold could not be set: Error: forced/);
});
test("overlapping installs: one that ends without replacing does not clear the other's update", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.addons().onInstalling({ id: ID });
  f.addons().onInstalling({ id: ID });
  f.addons().onInstalled({ id: ID });
  f.extension.onShutdown(false);
  assert.ok(f.filter(), "the update left no hold");
});
test("after the new filter stands, a decision still reaching the hold keeps mapped endpoints closed", async () => {
  const f = await updated();
  const hold = f.filter();
  f.services.obs.notifyObservers(null, "unibird-filter-registered");
  assert.equal((await decide(hold, { asciiHost: "mail.test", port: 993 })).port, 43210);
  assert.equal(await decide(hold, { asciiHost: "example.org", port: 443 }), "supplied");
});
test("an install that did not replace the running version leaves no hold on a later disabling", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  f.addons().onInstalling({ id: ID });
  f.addons().onInstalled({ id: ID });
  f.extension.onShutdown(false);
  assert.deepEqual([f.filter(), f.closed()], [null, true]);
});
test("a route through the helper's Unix socket goes to SOCKS at its file URL; no route is the dead port", async () => {
  const f = fixture();
  await f.api.choose("account1", true);
  const apply = uri => new Promise(resolve => f.filter().applyFilter({ URI: uri }, null, { onProxyFilterResult: resolve }));
  const path = "/run/user/1000/unibird/tun-0123456789abcdef.sock";
  const connected = f.api.setPort(path);
  f.pendingProbes.shift()();
  assert.equal(await connected, true);
  assert.deepEqual({ ...f.probeProxies.at(-1) }, { type: "socks", host: `file://${path}`, port: 0, flags: 1, failover: null }, "the probe did not go through the socket");
  assert.deepEqual({ ...await apply({ asciiHost: "mail.test", port: 993 }) }, { type: "socks", host: `file://${path}`, port: 0, flags: 1, failover: null });
  // A helper before the socket: its port on 127.0.0.1, as before.
  const old = f.api.setPort(1080);
  f.pendingProbes.shift()();
  assert.equal(await old, true);
  assert.deepEqual({ ...await apply({ asciiHost: "mail.test", port: 993 }) }, { type: "socks", host: "127.0.0.1", port: 1080, flags: 1, failover: null });
  await f.api.setPort(0);
  assert.deepEqual({ ...await apply({ asciiHost: "mail.test", port: 993 }) }, { type: "socks", host: "127.0.0.1", port: 43210, flags: 1, failover: null });
  // A socket that does not answer as the mail server leaves the route closed.
  const dead = f.api.setPort(path);
  f.pendingProbes.shift()(null);
  assert.equal(await dead, false);
  assert.equal((await apply({ asciiHost: "mail.test", port: 993 })).port, 43210);
});
test("the API accepts only a port or an absolute socket path of printable characters", () => {
  const schema = JSON.parse(fs.readFileSync("addon/experiment/schema.json", "utf8"));
  const [choiceInt, choiceString] = schema[0].functions.find(item => item.name === "setPort").parameters[0].choices;
  assert.deepEqual([choiceInt.minimum, choiceInt.maximum], [0, 65535]);
  const pattern = new RegExp(choiceString.pattern);
  for (const good of ["/run/user/1000/unibird/tun-0123456789abcdef.sock", `/${"a".repeat(102)}`]) assert.ok(pattern.test(good), good);
  for (const bad of ["relative", "/with space", "/new\nline", "/a%41", "/a#b", "/a?b", "/~user", `/${"a".repeat(103)}`, "/", ""]) assert.ok(!pattern.test(bad), bad);
});
