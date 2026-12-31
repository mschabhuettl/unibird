// SPDX-License-Identifier: MPL-2.0
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture({ stored = { selected: "account1", enabled: true }, noHelper = false, hooks: preset = {} } = {}) {
  const listeners = {};
  const event = name => ({ addListener: fn => { listeners[name] = fn; } });
  const counters = { native: 0, notices: 0, dialogs: 0, starts: 0, signIns: 0, ports: [], drivers: [], messages: [], chosen: [], saved: [], alarms: [] };
  let signInResult = null;
  let accountList = null;
  let status = { running: false, port: null, expires: null, missing: [] };
  let reachable = true;
  let noticeFailure = false;
  let statusFailure = false;
  const hooks = { ...preset };
  const account = { id: "account1", type: "imap", identities: [{ id: "uni", email: "test@edu.uni-graz.at", tunnelled: true }, { id: "alias", email: "test@private.test", tunnelled: false },
    { id: "relay", email: "relay@private.test", tunnelled: true }] };
  accountList = [account];
  const browser = {
    i18n: { getMessage: key => key },
    runtime: { sendNativeMessage: async (_, message) => { counters.native++; counters.messages.push(message); if (noHelper) throw new Error("No such native application at.unibird.vpn"); if (statusFailure && message.action === "status") throw new Error("unavailable"); if (hooks.status && message.action === "status") { const answer = hooks.status(); if (answer) return answer; } if (message.action === "start") counters.starts++; return status; },
      getPlatformInfo: async () => ({ os: "linux" }), sendMessage: async message => { counters.broadcast = [...(counters.broadcast || []), message]; }, onMessage: event("message"), onInstalled: event("installed"), onConnect: event("connect"), onUpdateAvailable: event("update") },
    webRequest: { onBeforeSendHeaders: event("headers") },
    accounts: { list: async () => accountList, onDeleted: event("deleted"), onUpdated: event("updated") },
    unibird: { onBypassChanged: event("bypass"), inspect: async () => (hooks.inspected?.(), { mapping: "mapping" in hooks ? hooks.mapping : { accountId: "account1", enabled: stored.enabled !== false }, valid: true, bypass: hooks.bypass ?? null }), hasSecret: async () => true,
      candidates: async () => accountList.filter(item => item.identities.some(identity => identity.email.endsWith("@edu.uni-graz.at"))),
      setPort: async port => { counters.ports.push(port); return Boolean(port && reachable); }, choose: async (...args) => { counters.chosen.push(args); }, checkMail: async interactive => { counters.fetches = [...(counters.fetches || []), interactive]; }, sandbox: async () => hooks.sandbox ?? "", allowance: async () => hooks.allowance ?? { channel: "esr", allowed: false }, allow: async entered => { counters.allowed = [...(counters.allowed || []), entered]; } },
    windows: { create: async () => { counters.dialogs++; }, remove: async () => {} },
    notifications: { create: async () => { counters.notices++; if (noticeFailure) throw new Error("desktop_unavailable"); } },
    compose: { onBeforeSend: event("send") },
    storage: { local: { get: async () => { const value = stored; if (hooks.get) { const hook = hooks.get; hooks.get = null; await hook(); } return value; }, set: async values => { if (hooks.refuseSet) throw new Error("storage refused"); counters.saved.push(values); } } },
    alarms: { onAlarm: event("alarm"), create: async name => { counters.alarms.push(name); } },
    browserAction: { setBadgeText: async ({ text }) => { counters.badge = text; }, setBadgeBackgroundColor: async ({ color }) => { counters.badgeColor = color; },
      setTitle: async ({ title }) => { counters.title = title; } },
  };
  const clock = { offset: 0 };
  class FixtureDate extends Date { static now() { return Date.now() + clock.offset; } }
  const context = vm.createContext({ Date: FixtureDate, browser, window: { location: { href: "moz-extension://fixture/background.html" } },
    setTimeout: (callback, ms) => { const timer = setTimeout(callback, ms); timer.unref(); return timer; },
    setInterval: (callback, ms) => { counters.intervals = [...(counters.intervals || []), ms]; const timer = setInterval(callback, ms); timer.unref(); return timer; },
    clearTimeout, console, crypto: globalThis.crypto, AbortController, AbortSignal, URL, Gateway: { signIn: async (_window, signal, driver) => { counters.signIns++; counters.drivers.push(driver); if (signInResult) return signInResult(); return new Promise((resolve, reject) => { signal.addEventListener("abort", () => reject(new Error("login_cancelled"))); }); } } });
  for (const file of ["university.js", "policy.js", "autologin.js", "background.js"]) vm.runInContext(fs.readFileSync(`addon/${file}`, "utf8"), context);
  // An options page's port: lock and unlock as the page sends them, close as the page closing.
  const page = (name = "settings") => {
    const handlers = { message: [], disconnect: [] }, received = [];
    const port = { name, postMessage: value => received.push(value),
      onMessage: { addListener: fn => handlers.message.push(fn) }, onDisconnect: { addListener: fn => handlers.disconnect.push(fn) } };
    listeners.connect(port);
    let request = 0;
    return { received,
      lock: async () => { const id = ++request; handlers.message.forEach(fn => fn({ lock: id })); while (!received.some(item => item.locked === id)) await new Promise(resolve => setTimeout(resolve, 1)); return id; },
      ask: () => { const id = ++request; handlers.message.forEach(fn => fn({ lock: id })); return id; },
      unlock: id => handlers.message.forEach(fn => fn({ unlock: id })),
      close: () => handlers.disconnect.forEach(fn => fn()) };
  };
  return { browser, page, run: code => vm.runInContext(code, context), clock, listeners, counters, account, requestConnection: () => vm.runInContext("intent(true)", context), setStatus: value => { status = value; }, setReachable: value => { reachable = value; }, failNotices: () => { noticeFailure = true; }, failStatus: value => { statusFailure = value; }, signInWith: fn => { signInResult = fn; }, removeAccount: () => { accountList = []; }, hooks, store: value => { stored = value; } };
}
test("other identities never query native helper; mapped sending cancels without touching message", async () => {
  const f = fixture();
  await tick();
  const count = f.counters.native;
  await f.listeners.send({}, { identityId: "private" });
  await f.listeners.send({}, { identityId: "alias" });
  assert.equal(f.counters.native, count);
  assert.equal(f.counters.dialogs, 0);
  const details = { identityId: "uni", plainTextBody: "body", attachments: ["attachment"] };
  assert.equal((await f.listeners.send({}, details)).cancel, true);
  assert.equal(details.plainTextBody, "body");
  assert.deepEqual(details.attachments, ["attachment"]);
  assert.equal(f.counters.dialogs, 1);
  // Another address sending through the university host goes through the tunnel as well.
  assert.equal((await f.listeners.send({}, { identityId: "relay" })).cancel, true);
  assert.equal(f.counters.dialogs, 2);
  await f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 10000, missing: [] });
  assert.equal((await f.listeners.send({}, details)).cancel, undefined);
  assert.equal(f.counters.dialogs, 2);
});
test("connected requires probe, session loss notifies once and never signs in automatically", async () => {
  const f = fixture();
  await tick();
  await f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 10000, missing: [] });
  f.setReachable(false);
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "error");
  f.setReachable(true);
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  f.failNotices();
  f.setStatus({ running: false, port: null, expires: null, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "expired");
  await f.listeners.message({ action: "refresh" });
  assert.equal(f.counters.notices, 1);
  assert.equal(f.counters.starts, 0);
  assert.equal(f.counters.ports.at(-1), 0);
});
test("the view names a Thunderbird that runs as a Snap or Flatpak", async () => {
  const f = fixture({ noHelper: true, hooks: { sandbox: "Flatpak" } });
  await tick();
  const view = await f.listeners.message({ action: "view" });
  assert.equal(view.sandbox, "Flatpak");
  f.hooks.sandbox = "";
  assert.equal((await f.listeners.message({ action: "view" })).sandbox, "");
});
test("the view names Thunderbird's channel and UniBird's entry in the allowed list; only the user's actions change the entry", async () => {
  const f = fixture({ hooks: { allowance: { channel: "release", allowed: false } } });
  await tick();
  assert.deepEqual((await f.listeners.message({ action: "view" })).allowance, { channel: "release", allowed: false });
  assert.equal(f.counters.allowed, undefined);
  await f.listeners.message({ action: "allow" });
  await f.listeners.message({ action: "disallow" });
  assert.deepEqual(f.counters.allowed, [true, false]);
});
test("repeated connect clicks share one sign-in; disconnect cancels it", async () => {
  const f = fixture();
  await tick();
  await Promise.all([f.listeners.message({ action: "connect" }), f.listeners.message({ action: "connect" })]);
  await tick();
  assert.equal(f.counters.signIns, 1);
  await f.listeners.message({ action: "disconnect" });
  await tick();
  assert.equal(f.counters.starts, 0);
  assert.equal((await f.listeners.message({ action: "view" })).key, "disconnected");
});
test("failed stop never re-adopts a running tunnel", async () => {
  const f = fixture();
  await tick();
  await f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: null, missing: [] });
  await f.listeners.message({ action: "refresh" });
  await f.listeners.message({ action: "disconnect" });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "error");
  assert.equal((await f.listeners.message({ action: "view" })).stopPending, true);
  assert.equal(f.counters.ports.at(-1), 0);
  f.setStatus({ running: false, port: null, expires: null, missing: [] });
  await f.listeners.message({ action: "refresh" });
  assert.equal((await f.listeners.message({ action: "view" })).stopPending, false);
});
test("transient helper failure is not reported as session expiry", async () => {
  const f = fixture();
  await tick();
  await f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: null, missing: [] });
  await f.listeners.message({ action: "refresh" });
  f.failStatus(true);
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "error");
  assert.equal(f.counters.notices, 0);
  f.failStatus(false);
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  assert.equal(f.counters.notices, 0);
});

test("every helper request names this profile; another profile's tunnel is never used, stopped or replaced", async () => {
  const f = fixture();
  await tick();
  f.setStatus({ running: true, port: null, expires: null, missing: [], foreign: true });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "in_use");
  await f.requestConnection();
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "in_use");
  await f.listeners.message({ action: "connect" });
  await tick();
  assert.equal((await f.listeners.message({ action: "view" })).key, "in_use");
  assert.equal(f.counters.signIns, 0, "no sign-in while another profile holds the tunnel");
  assert.equal(f.counters.starts, 0);
  assert.equal(f.counters.messages.filter(message => message.action === "stop").length, 0);
  assert.ok(f.counters.ports.every(port => port === 0));
  const owners = new Set(f.counters.messages.map(message => message.owner));
  assert.equal(owners.size, 1);
  assert.match([...owners][0], /^[0-9a-f]{32}$/);
});

const twofa = { base: "https://2fa.test", token: "fixture-token", id: 1 };
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };
test("automatic sign-in off: no driver, and an ended session is not renewed", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, autoLogin: false, twofa } });
  await tick();
  f.signInWith(async () => { f.setStatus({ running: true, port: 1080, expires: null, missing: [] }); return "session"; });
  await f.listeners.message({ action: "connect" });
  await settle();
  assert.equal(f.counters.drivers.length, 1);
  assert.equal(f.counters.drivers[0], null);
  assert.equal((await f.listeners.message({ action: "view" })).key, "connected");
  f.setStatus({ running: false, port: null, expires: null, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "expired");
  await settle();
  assert.equal(f.counters.signIns, 1);
});
test("automatic sign-in on: a driver is used, an ended session is renewed once, a failed renewal waits for the user", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, autoLogin: true, twofa } });
  await tick();
  f.signInWith(async () => { f.setStatus({ running: true, port: 1080, expires: null, missing: [] }); return "session"; });
  await f.listeners.message({ action: "connect" });
  await settle();
  assert.equal(typeof f.counters.drivers[0]?.visit, "function");
  assert.equal((await f.listeners.message({ action: "view" })).key, "connected");
  // Session ends; the renewal itself fails.
  f.setStatus({ running: false, port: null, expires: null, missing: [] });
  f.signInWith(async () => { throw new Error("login_cancelled"); });
  await f.listeners.message({ action: "refresh" });
  await settle();
  assert.equal(f.counters.signIns, 2);
  assert.equal(f.counters.notices, 1);
  assert.equal((await f.listeners.message({ action: "view" })).key, "error");
  await f.listeners.message({ action: "refresh" });
  await settle();
  assert.equal(f.counters.signIns, 2);
});
test("automatic renewal: at most two in a row for sessions that do not hold; an adopted tunnel is renewed too", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, autoLogin: true, twofa, wantConnection: true } });
  // A tunnel from before the restart is adopted, then ends.
  f.setStatus({ running: true, port: 1080, expires: null, missing: [] });
  await settle();
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  f.signInWith(async () => { f.setStatus({ running: true, port: 1080, expires: null, missing: [] }); return "session"; });
  for (let round = 0; round < 3; round++) {
    f.setStatus({ running: false, port: null, expires: null, missing: [] });
    await f.listeners.message({ action: "refresh" });
    await settle();
  }
  assert.equal(f.counters.signIns, 2);
  assert.equal((await f.listeners.message({ action: "view" })).key, "expired");
  // The user acting resets the limit.
  await f.listeners.message({ action: "connect" });
  await settle();
  assert.equal(f.counters.signIns, 3);
});
test("the mapped account removed: Konto fehlt, mail blocked, sending not interfered with", async () => {
  const f = fixture();
  await tick();
  await f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: null, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  f.removeAccount();
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "account_missing");
  assert.equal(f.counters.ports.at(-1), 0);
  const view = await f.listeners.message({ action: "view" });
  assert.equal(view.address, undefined);
  assert.deepEqual([...view.candidates], []);
});
test("no helper installed: choosing the account shows Helfer fehlt, not a stop error", async () => {
  const f = fixture({ noHelper: true });
  await tick();
  assert.equal((await f.listeners.message({ action: "choose", accountId: "account1", enabled: true })).key, "helper_missing");
  await f.listeners.message({ action: "connect" });
  await settle();
  const view = await f.listeners.message({ action: "view" });
  assert.equal(view.key, "helper_missing");
  assert.equal(view.stopPending, false);
  assert.equal(view.error, null);
  assert.equal(f.counters.ports.at(-1), 0);
});
test("a disconnect while an ended session is being handled wins over the automatic renewal", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, autoLogin: true, twofa } });
  await tick();
  f.signInWith(async () => { f.setStatus({ running: true, port: 1080, expires: null, missing: [] }); return "session"; });
  await f.listeners.message({ action: "connect" });
  await settle();
  f.setStatus({ running: false, port: null, expires: null, missing: [] });
  const refresh = f.listeners.message({ action: "refresh" });
  for (let i = 0; i < 500 && f.counters.notices === 0; i++) await Promise.resolve();
  assert.equal(f.counters.notices, 1);
  await f.listeners.message({ action: "disconnect" });
  await refresh;
  await settle();
  assert.equal(f.counters.signIns, 1);
  assert.equal((await f.listeners.message({ action: "view" })).key, "disconnected");
});
test("a tunnel past its expiry counts as ended: Sitzung abgelaufen, mail blocked, one notice", async () => {
  const f = fixture();
  await tick();
  await f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 10000, missing: [] });
  f.setReachable(true);
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  f.setStatus({ running: true, port: 1080, expires: Date.now() - 1000, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "expired");
  assert.equal(f.counters.ports.at(-1), 0);
  assert.equal(f.counters.notices, 1);
  assert.equal(f.counters.signIns, 0);
});
test("the regular check asks the helper only; a real probe at connecting, after errors and every 10 minutes", async () => {
  const f = fixture();
  await tick();
  await f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 3600000, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  const probes = () => f.counters.ports.filter(port => port === 1080).length;
  assert.equal(probes(), 1);
  for (let i = 0; i < 5; i++) {
    f.clock.offset += 30000;
    assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  }
  assert.equal(probes(), 1, "no probe in the regular 10 s check");
  f.clock.offset += 10 * 60000;
  await f.listeners.message({ action: "refresh" });
  assert.equal(probes(), 2, "a probe after 10 minutes");
  f.setReachable(false);
  f.clock.offset += 10 * 60000;
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "error");
  f.setReachable(true);
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  assert.equal(probes(), 4, "after an error the next check probes again");
});
test("after a restart a tunnel that no longer runs is simply disconnected: no notice, no automatic sign-in", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, autoLogin: true, twofa, wantConnection: true } });
  await settle();
  assert.equal((await f.listeners.message({ action: "view" })).key, "disconnected");
  assert.equal(f.counters.notices, 0);
  assert.equal(f.counters.signIns, 0);
});
test("an error answer of the helper is a status error, not a missing helper", async () => {
  const f = fixture();
  await tick();
  f.setStatus({ error: "invalid_message" });
  const view = await f.listeners.message({ action: "refresh" });
  assert.equal(view.key, "error");
  assert.equal(view.error, "status_error");
});
test("a tunnel that is still starting has no port: nothing is mapped until the helper names one", async () => {
  const f = fixture();
  await tick();
  const starting = { running: true, starting: true, port: null, expires: null, missing: [] };
  f.signInWith(async () => { f.setStatus(starting); return "session"; });
  const connecting = f.listeners.message({ action: "connect" });
  await settle();
  // A status check meanwhile neither fails nor maps anything.
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "signing_in");
  assert.deepEqual(f.counters.ports.filter(Boolean), []);
  f.setStatus({ running: true, starting: false, port: 1080, expires: Date.now() + 3600000, missing: [] });
  await connecting;
  // The sign-in asks the helper once a second.
  await new Promise(resolve => setTimeout(resolve, 1300));
  await settle();
  assert.equal((await f.listeners.message({ action: "view" })).key, "connected");
  assert.deepEqual([...new Set(f.counters.ports.filter(Boolean))], [1080]);
});

test("a settings change stops the running automatic sign-in", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, autoLogin: true, twofa } });
  await tick();
  f.listeners.message({ action: "connect" });
  await settle();
  const driver = f.counters.drivers[0];
  assert.ok(driver && !driver.stopped);
  await f.listeners.message({ action: "settings" });
  assert.equal(driver.stopped, true, "the sign-in went on with the old settings");
});
test("one error answer of the helper passes: the next good answer clears it", async () => {
  const f = fixture();
  await tick();
  f.setStatus({ error: "invalid_message" });
  assert.equal((await f.listeners.message({ action: "refresh" })).error, "status_error");
  f.setStatus({ running: false, starting: false, port: null, expires: null, missing: [] });
  const view = await f.listeners.message({ action: "refresh" });
  assert.deepEqual([view.key, view.error], ["disconnected", null]);
});
test("the helper is asked every 10 s only while a connection is wanted; otherwise once a minute", async () => {
  const f = fixture();
  await settle();
  const asked = () => f.counters.messages.filter(message => message.action === "status").length;
  const tick10 = async () => { f.clock.offset += 10000; await f.listeners.alarm({ name: "status" }); await settle(); };
  let before = asked();
  for (let round = 0; round < 6; round++) await tick10();
  assert.equal(asked() - before, 1, "an idle profile asked more than once a minute");
  await f.requestConnection();
  f.setStatus({ running: true, starting: false, port: 1080, expires: Date.now() + 3600000, missing: [] });
  before = asked();
  for (let round = 0; round < 3; round++) await tick10();
  assert.equal(asked() - before, 3);
});

test("a university identity that sends through an outgoing server off the list is not held back", async () => {
  const f = fixture();
  await tick();
  f.account.identities = [{ id: "uni", email: "test@edu.uni-graz.at", direct: true, tunnelled: false }];
  assert.equal((await f.listeners.send({}, { identityId: "uni" })).cancel, undefined);
  assert.equal(f.counters.dialogs, 0);
});

test("a settings change while the sign-in reads its settings is not missed", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, autoLogin: true, twofa } });
  await tick();
  // The options page saves "off" right after the sign-in read the old settings.
  f.hooks.get = async () => {
    f.store({ selected: "account1", enabled: true, autoLogin: false });
    await f.listeners.message({ action: "settings" });
  };
  f.listeners.message({ action: "connect" });
  await settle();
  assert.equal(f.counters.signIns, 1);
  assert.equal(f.counters.drivers[0], null, "the sign-in started its driver with the old consent");
});
test("a save in the order of the options page (abort, then save) during the settings read starts no driver with the old settings", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, autoLogin: true, twofa } });
  await tick();
  const send = message => Promise.resolve(f.listeners.message(message)).then(value => value ?? {}, () => ({}));
  const options = f.page();
  f.hooks.get = async () => {
    const request = await options.lock();
    await send({ action: "settings" });
    // The page writes its changes only after the abort.
    setTimeout(async () => {
      f.store({ selected: "account1", enabled: true, autoLogin: false });
      options.unlock(request);
    }, 30);
  };
  f.listeners.message({ action: "connect" });
  await new Promise(resolve => setTimeout(resolve, 100));
  await settle();
  assert.equal(f.counters.signIns, 1);
  assert.equal(f.counters.drivers[0], null, "the sign-in read the old settings again before the save and started a driver");
});
test("saves of two options pages run one after the other; the lock ends with its holder or its page, not after a time", async () => {
  const f = fixture();
  await tick();
  const one = f.page(), two = f.page(), three = f.page();
  const first = await one.lock();
  const second = two.ask();
  await new Promise(resolve => setTimeout(resolve, 200));
  await settle();
  assert.equal(two.received.length, 0, "a second save began while the first one ran");
  one.unlock(first + 1);
  await settle();
  assert.equal(two.received.length, 0, "an unknown request ended the save");
  // A save that takes long (the Primary Password) keeps the lock: nothing ends it by time.
  three.unlock(first);
  await settle();
  assert.equal(two.received.length, 0, "another page ended the save");
  one.unlock(first);
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(two.received)), [{ locked: second }]);
  // A page closed while it holds the lock gives it back at once, and one closed while it
  // waits takes none.
  three.ask();
  const queued = one.ask();
  await settle();
  three.close();
  two.close();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(one.received.at(-1))), { locked: queued }, "a closed page kept the lock");
});
test("a sign-in that waits for a save says so, and goes on with the saved settings", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, autoLogin: true, twofa } });
  await tick();
  const options = f.page();
  const request = await options.lock();
  f.listeners.message({ action: "connect" });
  await new Promise(resolve => setTimeout(resolve, 100));
  await settle();
  assert.equal(f.counters.signIns, 0, "the sign-in read the settings during a save");
  assert.equal((await f.listeners.message({ action: "view" })).error, "settings_wait");
  f.store({ selected: "account1", enabled: true, autoLogin: false });
  options.unlock(request);
  await settle();
  assert.equal(f.counters.signIns, 1);
  assert.equal(f.counters.drivers[0], null);
  assert.equal((await f.listeners.message({ action: "view" })).error, null);
});
test("an unsafe helper directory is named, not reported as a passing status error", async () => {
  const f = fixture();
  await tick();
  f.setStatus({ error: "unsafe_directory" });
  const view = await f.listeners.message({ action: "refresh" });
  assert.deepEqual([view.key, view.error], ["error", "unsafe_directory"]);
  f.listeners.message({ action: "connect" });
  await settle();
  assert.equal((await f.listeners.message({ action: "view" })).error, "unsafe_directory");
  assert.equal(f.counters.signIns, 0);
  // Disconnect, connect again and the next checks: the answer to stop names the same cause.
  await f.listeners.message({ action: "disconnect" });
  assert.equal((await f.listeners.message({ action: "view" })).error, "unsafe_directory", "disconnect reported a pending stop");
  f.listeners.message({ action: "connect" });
  await settle();
  assert.equal((await f.listeners.message({ action: "view" })).error, "unsafe_directory", "connect after disconnect reported a pending stop");
  assert.equal((await f.listeners.message({ action: "refresh" })).error, "unsafe_directory", "the next check reported a pending stop");
  assert.equal((await f.listeners.message({ action: "view" })).stopPending, false);
});
test("connect keeps an own tunnel that is still starting instead of ending it", async () => {
  const f = fixture();
  await tick();
  await f.requestConnection();
  f.setStatus({ running: true, starting: true, port: null, expires: null, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "signing_in");
  const connecting = f.listeners.message({ action: "connect" });
  await settle();
  assert.equal(f.counters.messages.filter(message => message.action === "stop").length, 0, "the starting tunnel was stopped");
  assert.equal(f.counters.signIns, 0);
  f.setStatus({ running: true, starting: false, port: 1080, expires: Date.now() + 3600000, missing: [] });
  await connecting;
  await new Promise(resolve => setTimeout(resolve, 1300));
  await settle();
  assert.equal((await f.listeners.message({ action: "view" })).key, "connected");
});
test("two error answers during the start, or one at the first status of connect, are named as status errors", async () => {
  const f = fixture();
  await tick();
  f.signInWith(async () => { f.hooks.status = () => ({ error: "invalid_message" }); return "session"; });
  await f.listeners.message({ action: "connect" });
  await new Promise(resolve => setTimeout(resolve, 1300));
  await settle();
  assert.deepEqual(Object.values(pick(await f.listeners.message({ action: "view" }))), ["error", "status_error"]);
  const g = fixture();
  await tick();
  g.hooks.status = () => ({ error: "invalid_message" });
  await g.listeners.message({ action: "connect" });
  await settle();
  assert.deepEqual(Object.values(pick(await g.listeners.message({ action: "view" }))), ["error", "status_error"]);
  assert.equal(g.counters.signIns, 0);
});
const pick = view => ({ key: view.key, error: view.error });
test("a tunnel that ends during the start ends the attempt at once", async () => {
  const f = fixture();
  await tick();
  f.signInWith(async () => { f.setStatus({ running: false, starting: false, port: null, expires: null, missing: [], taken: false }); return "session"; });
  await f.listeners.message({ action: "connect" });
  await new Promise(resolve => setTimeout(resolve, 300));
  await settle();
  assert.deepEqual(Object.values(pick(await f.listeners.message({ action: "view" }))), ["error", "tunnel_error"]);
});
test("a connected tunnel that starts again has its port taken away at once", async () => {
  const f = fixture();
  await tick();
  await f.requestConnection();
  f.setStatus({ running: true, starting: false, port: 1080, expires: Date.now() + 3600000, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  f.setStatus({ running: true, starting: true, port: null, expires: null, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "signing_in");
  assert.equal(f.counters.ports.at(-1), 0);
});
test("one error answer of the helper during the start does not end the sign-in", async () => {
  const f = fixture();
  await tick();
  let answers = 0;
  f.signInWith(async () => {
    f.hooks.status = () => (++answers === 1 ? { error: "invalid_message" } : null);
    f.setStatus({ running: true, starting: false, port: 1080, expires: Date.now() + 3600000, missing: [] });
    return "session";
  });
  await f.listeners.message({ action: "connect" });
  await new Promise(resolve => setTimeout(resolve, 1300));
  await settle();
  assert.equal((await f.listeners.message({ action: "view" })).key, "connected");
  assert.equal(f.counters.messages.filter(message => message.action === "stop").length, 0);
});
test("the regular check keeps a starting tunnel signing in and maps nothing", async () => {
  const f = fixture();
  await tick();
  await f.requestConnection();
  f.setStatus({ running: true, starting: true, port: null, expires: null, missing: [] });
  await f.listeners.alarm({ name: "status" });
  assert.equal((await f.listeners.message({ action: "view" })).key, "signing_in");
  assert.deepEqual(f.counters.ports.filter(Boolean), []);
  assert.equal(f.counters.messages.filter(message => message.action === "stop").length, 0);
});
test("a start given up because another process held the port is named as such", async () => {
  const f = fixture();
  await tick();
  f.signInWith(async () => { f.setStatus({ running: false, starting: false, port: null, expires: null, missing: [], taken: true }); return "session"; });
  await f.listeners.message({ action: "connect" });
  await settle();
  const view = await f.listeners.message({ action: "view" });
  assert.deepEqual([view.key, view.error], ["error", "port_taken"]);
});
test("an account that gained a mail server says it needs confirming again, not that it is missing", async () => {
  const f = fixture();
  await tick();
  f.account.reconfirm = true;
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", reconfirm: true }, valid: false });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "reconfirm");
  assert.equal(f.counters.ports.at(-1), 0);
  f.removeAccount();
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "account_missing");
});
test("an account switched off says so, also when an endpoint was added", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: false } });
  await tick();
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: false, reconfirm: true }, valid: false });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "disabled");
});
test("disconnect ends a sign-in waiting for a save; connecting again waits visibly", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, autoLogin: true, twofa } });
  await tick();
  const options = f.page();
  const request = await options.lock();
  f.listeners.message({ action: "connect" });
  await new Promise(resolve => setTimeout(resolve, 50));
  await f.listeners.message({ action: "disconnect" });
  f.listeners.message({ action: "connect" });
  await new Promise(resolve => setTimeout(resolve, 50));
  await settle();
  const view = await f.listeners.message({ action: "view" });
  assert.deepEqual([view.key, view.error], ["signing_in", "settings_wait"], "the new connect waited without saying why");
  options.unlock(request);
  await settle();
  assert.equal(f.counters.signIns, 1);
});
test("at start-up the mapping, which the filter uses, decides the choice; an interrupted save is resolved from it", async () => {
  const f = fixture();
  await tick();
  assert.deepEqual(f.counters.chosen, [], "start-up confirmed the account again and replaced its kept rules");
  // Off to on, interrupted after the mapping was written.
  const g = fixture({ stored: { selected: "account1", enabled: false } });
  g.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: true });
  await tick();
  assert.deepEqual(g.counters.chosen, []);
  const view = await g.listeners.message({ action: "view" });
  assert.deepEqual([view.selected, view.enabled], ["account1", true], "the older stored choice won over the mapping");
  assert.deepEqual(JSON.parse(JSON.stringify(g.counters.saved.find(values => "selected" in values))), { selected: "account1", enabled: true });
  // Another account chosen, interrupted the same way.
  const h = fixture({ stored: { selected: "account3", enabled: true } });
  h.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: false }, valid: true });
  await tick();
  const other = await h.listeners.message({ action: "view" });
  assert.deepEqual([other.selected, other.enabled], ["account1", false]);
  // Only the account differs.
  const k = fixture({ stored: { selected: "account3", enabled: true } });
  k.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: true });
  await tick();
  assert.equal((await k.listeners.message({ action: "view" })).selected, "account1");
});
test("a refused write at start-up does not keep the alarms and the first check from running", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: false }, hooks: { refuseSet: true } });
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: true });
  await tick();
  assert.deepEqual(f.counters.alarms, ["status", "mail"]);
  assert.notEqual((await f.listeners.message({ action: "view" })).error, "setup_error");
});
test("only a port named for the settings takes the lock", async () => {
  const f = fixture();
  await tick();
  const other = f.page("other");
  other.ask();
  await settle();
  assert.equal(other.received.length, 0, "a port of another name took the lock");
});
test("off is shown only while the mapping holds the account switched off; else its mail is blocked and the account missing", async () => {
  // Switched off, add-on removed and the removal undone: the mapping is gone, the stored choice stayed.
  const f = fixture({ stored: { selected: "account1", enabled: false } });
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: null, enabled: true }, valid: false });
  await tick();
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "account_missing");
});
test("a refused confirmation shows the account's state at once, not a disconnected one", async () => {
  const f = fixture();
  await tick();
  f.browser.unibird.choose = async () => { throw new Error("host_outside"); };
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false });
  await assert.rejects(Promise.resolve(f.listeners.message({ action: "choose", accountId: "account1", enabled: true })));
  assert.equal((await f.listeners.message({ action: "view" })).key, "account_missing");
});
test("the toolbar button shows the state as badge and title", async () => {
  const f = fixture();
  await tick();
  assert.ok(f.counters.intervals?.includes(1000), "the button is not kept up to date");
  for (const [key, badge] of [["connected", "✓"], ["signing_in", "…"], ["error", "!"], ["helper_missing", "!"], ["expired", "!"],
    ["reconfirm", "!"], ["account_missing", "!"], ["in_use", "!"], ["disconnected", ""], ["disabled", ""]]) {
    f.run(`state = { key: ${JSON.stringify(key)}, checked: Date.now(), expires: null, error: null }; showState();`);
    await tick();
    assert.equal(f.counters.badge, badge, key);
    assert.equal(f.counters.title, `UniBird: ${key}`, key);
  }
});
test("the popup's releases button opens the release page", async () => {
  const f = fixture();
  await tick();
  let opened = null;
  f.browser.windows.openDefaultBrowser = async url => { opened = url; };
  await f.listeners.message({ action: "releases" });
  assert.equal(opened, "https://github.com/mschabhuettl/unibird/releases");
});
test("only the fetch right after connecting may ask for a password", async () => {
  const f = fixture();
  await tick();
  f.signInWith(async () => { f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] }); return "session"; });
  await f.listeners.message({ action: "connect" });
  for (let i = 0; i < 50 && !f.counters.fetches?.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(f.counters.fetches, [true]);
  await f.listeners.alarm({ name: "mail" });
  assert.deepEqual(f.counters.fetches, [true, false]);
});
test("a \"No proxy for\" entry is a warning beside the state: never shown connected, disconnect stays possible, mail held, no extra probes", async () => {
  const f = fixture();
  await tick();
  f.hooks.bypass = ".uni-graz.at";
  let view = await f.listeners.message({ action: "refresh" });
  assert.equal(view.bypass, ".uni-graz.at", "no warning while disconnected");
  f.run("showState()");
  await tick();
  assert.equal(f.counters.badge, "!");
  assert.equal(f.counters.title, "UniBird: bypassed");
  f.signInWith(async () => { f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] }); return "session"; });
  await f.listeners.message({ action: "connect" });
  for (let i = 0; i < 50 && f.counters.signIns === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
  await new Promise(resolve => setTimeout(resolve, 100));
  view = await f.listeners.message({ action: "refresh" });
  // The tunnel's own state stays for actions: it can be ended.
  assert.equal(view.key, "connected");
  assert.equal(view.bypass, ".uni-graz.at");
  f.run("showState()");
  await tick();
  assert.equal(f.counters.badge, "!", "the button showed connected");
  assert.equal((await f.listeners.send({}, { identityId: "uni" })).cancel, true, "university mail was sent");
  // A fresh tunnel is not probed again at every check.
  const probes = f.counters.ports.length;
  await f.listeners.message({ action: "refresh" });
  assert.equal(f.counters.ports.length, probes, "a fresh tunnel was probed again");
  // The entry removed: connected, without a restart.
  f.hooks.bypass = null;
  view = await f.listeners.message({ action: "refresh" });
  assert.equal(view.key, "connected");
  assert.equal(view.bypass, null);
});
test("the \"No proxy for\" warning stands in every state, also before an account is confirmed", async () => {
  const f = fixture();
  await tick();
  f.hooks.bypass = "uni-graz.at";
  f.removeAccount();
  const view = await f.listeners.message({ action: "refresh" });
  assert.equal(view.key, "account_missing");
  assert.equal(view.bypass, "uni-graz.at");
});
test("a change of the \"No proxy for\" list shows at once, and a check never shows connected in between", async () => {
  const f = fixture();
  await tick();
  f.signInWith(async () => { f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] }); return "session"; });
  await f.listeners.message({ action: "connect" });
  for (let i = 0; i < 50 && f.counters.signIns === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
  await new Promise(resolve => setTimeout(resolve, 100));
  await f.listeners.message({ action: "refresh" });
  f.run("showState()");
  await tick();
  assert.equal(f.counters.badge, "✓");
  // The entry comes: told by the Experiment, shown without waiting for the next check or the
  // toolbar's timer, and an open window is asked to draw again.
  f.hooks.bypass = "mail.test";
  f.counters.broadcast = [];
  f.listeners.bypass();
  await tick();
  assert.equal(f.counters.badge, "!", "the entry showed only at the next check");
  assert.equal(f.counters.title, "UniBird: bypassed");
  assert.equal(JSON.stringify(f.counters.broadcast), JSON.stringify([{ action: "render" }]));
  // A check replaces the state; the badge, shown while it asks, keeps the warning.
  const badges = [];
  f.hooks.inspected = () => { f.run("showState()"); badges.push(f.counters.badge); };
  await f.listeners.message({ action: "refresh" });
  f.hooks.inspected = null;
  await tick();
  assert.ok(!badges.includes("✓"), `shown connected during a check: ${badges}`);
});
test("a \"No proxy for\" entry read when connecting stands before connected is shown", async () => {
  const f = fixture();
  await tick();
  // The entry came without a notice reaching the background.
  f.hooks.bypass = "mail.test";
  const badges = [];
  f.hooks.inspected = () => { f.run("showState()"); badges.push(f.counters.badge); };
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "connect" });
  for (let i = 0; i < 50 && !badges.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  await new Promise(resolve => setTimeout(resolve, 100));
  f.hooks.inspected = null;
  f.run("showState()");
  await tick();
  assert.ok(badges.length && !badges.includes("✓"), `shown connected: ${badges}`);
  assert.equal(f.counters.badge, "!");
});
test("before an account is confirmed, a \"No proxy for\" entry holds the protected candidates' university mail; switched off stays off", async () => {
  // Candidates only: no account confirmed.
  const f = fixture({ stored: {}, hooks: { mapping: { accountId: null, enabled: true } } });
  await tick();
  f.hooks.bypass = "mail.test";
  await f.listeners.message({ action: "refresh" });
  assert.equal((await f.listeners.send({}, { identityId: "uni" })).cancel, true, "a candidate's university mail was sent with the exception standing");
  assert.equal((await f.listeners.send({}, { identityId: "alias" })).cancel, undefined, "an identity off the tunnel was held");
  f.hooks.bypass = null;
  await f.listeners.message({ action: "refresh" });
  assert.equal((await f.listeners.send({}, { identityId: "uni" })).cancel, undefined);
  const off = fixture({ stored: { selected: "account1", enabled: false } });
  await tick();
  off.hooks.bypass = "mail.test";
  await off.listeners.message({ action: "refresh" });
  assert.equal((await off.listeners.send({}, { identityId: "uni" })).cancel, undefined, "an account switched off was held");
});
test("once the confirmed account is gone, a \"No proxy for\" entry holds the remaining candidates' university mail, also if it was switched off", async () => {
  for (const enabled of [true, false]) {
    const f = fixture({ stored: { selected: "account1", enabled } });
    await tick();
    // The Experiment is back to blocking the candidates; the background still has the old choice.
    const other = { id: "account3", identities: [{ id: "third", email: "third@edu.uni-graz.at", tunnelled: true }] };
    f.browser.unibird.candidates = async () => [other];
    f.hooks.mapping = { accountId: null, enabled: true };
    f.hooks.bypass = "mail.test";
    await f.listeners.message({ action: "refresh" });
    assert.equal((await f.listeners.send({}, { identityId: "third" })).cancel, true, `a candidate's university mail was sent (switched on: ${enabled})`);
    // Also while the mapping still names the deleted account.
    f.hooks.mapping = { accountId: "account1", enabled };
    assert.equal((await f.listeners.send({}, { identityId: "third" })).cancel, true, `a candidate's university mail was sent before the mapping followed (switched on: ${enabled})`);
  }
});
test("a \"No proxy for\" entry holds a candidate's university mail before its notification arrives", async () => {
  const f = fixture({ stored: {}, hooks: { mapping: { accountId: null, enabled: true } } });
  await tick();
  f.hooks.bypass = "mail.test";
  assert.equal((await f.listeners.send({}, { identityId: "uni" })).cancel, true, "sent on the warning from before the entry came");
});
test("the view says the own tunnel runs also when its route check fails", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setReachable(false);
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "refresh" });
  const view = await f.listeners.message({ action: "view" });
  assert.equal(view.key, "error");
  assert.equal(view.running, true);
});
test("the popup's view carries the \"No proxy for\" warning", async () => {
  const f = fixture();
  await tick();
  f.hooks.bypass = "mail.test";
  await f.listeners.message({ action: "refresh" });
  assert.equal((await f.listeners.message({ action: "view" })).bypass, "mail.test");
});
test("a status answer that arrives after disconnecting does not offer disconnecting again", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  const running = { running: true, port: 1080, expires: Date.now() + 100000, missing: [] };
  f.setStatus(running);
  await f.listeners.message({ action: "refresh" });
  assert.equal((await f.listeners.message({ action: "view" })).running, true);
  let release = null;
  f.hooks.status = () => (release ? null : new Promise(resolve => { release = resolve; }));
  const refreshing = f.listeners.message({ action: "refresh" });
  for (let i = 0; i < 50 && !release; i++) await tick();
  assert.ok(release, "the refresh never asked for the status");
  f.setStatus({ running: false, missing: [] });
  await f.listeners.message({ action: "disconnect" });
  release(running);
  await refreshing;
  const view = await f.listeners.message({ action: "view" });
  assert.equal(view.running, false, `stale answer taken: ${view.key}`);
});
test("a failed status answer that arrives after disconnecting does not replace the disconnected state", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "refresh" });
  let fail = null;
  f.hooks.status = () => (fail ? null : new Promise((_, reject) => { fail = reject; }));
  const refreshing = f.listeners.message({ action: "refresh" });
  for (let i = 0; i < 50 && !fail; i++) await tick();
  assert.ok(fail, "the refresh never asked for the status");
  f.setStatus({ running: false, missing: [] });
  await f.listeners.message({ action: "disconnect" });
  assert.equal((await f.listeners.message({ action: "view" })).key, "disconnected");
  const ports = f.counters.ports.length;
  fail(new Error("unavailable"));
  await refreshing;
  assert.equal((await f.listeners.message({ action: "view" })).key, "disconnected", "a stale failed answer replaced the state");
  assert.equal(f.counters.ports.length, ports, "a stale failed answer set the port");
});
test("a stop answer that arrives after a later connect does not show the new tunnel as stopped", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  const running = { running: true, port: 1080, expires: Date.now() + 100000, missing: [] };
  f.setStatus(running);
  await f.listeners.message({ action: "refresh" });
  const send = f.browser.runtime.sendNativeMessage;
  let answer = null;
  f.browser.runtime.sendNativeMessage = async (name, message) => (message.action === "stop" && !answer ?
    new Promise(resolve => { answer = resolve; }) : send(name, message));
  const disconnecting = f.listeners.message({ action: "disconnect" });
  for (let i = 0; i < 50 && !answer; i++) await tick();
  assert.ok(answer, "disconnecting never asked to stop");
  await f.listeners.message({ action: "connect" });
  for (let i = 0; i < 50 && (await f.listeners.message({ action: "view" })).key !== "connected"; i++) await tick();
  assert.equal((await f.listeners.message({ action: "view" })).key, "connected");
  answer({ running: false, missing: [] });
  await disconnecting;
  const view = await f.listeners.message({ action: "view" });
  assert.equal(view.key, "connected", "a stale stop answer replaced the state");
  assert.equal(view.running, true, "a stale stop answer took the running tunnel for stopped");
});
test("a status asked after the click to disconnect and answered after the stop does not offer disconnecting again", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  const running = { running: true, port: 1080, expires: Date.now() + 100000, missing: [] };
  f.setStatus(running);
  await f.listeners.message({ action: "refresh" });
  let release = null, disconnecting = null;
  f.hooks.status = () => (release ? null : new Promise(resolve => { release = resolve; }));
  // Disconnect is clicked while the check reads the account; its status request goes out after the click.
  f.hooks.inspected = () => { f.hooks.inspected = null; f.setStatus({ running: false, missing: [] }); disconnecting = f.listeners.message({ action: "disconnect" }); };
  const refreshing = f.listeners.message({ action: "refresh" });
  for (let i = 0; i < 50 && !(release && disconnecting); i++) await tick();
  assert.ok(release && disconnecting, "the status was never asked after the click");
  await disconnecting;
  release(running);
  await refreshing;
  const view = await f.listeners.message({ action: "view" });
  assert.equal(view.key, "disconnected");
  assert.equal(view.running, false, "a status from before the stop offered disconnecting again");
});
test("after a start with an account to confirm again, a running own tunnel can still be ended", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, wantConnection: true } });
  f.account.reconfirm = true;
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null });
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await settle();
  const view = await f.listeners.message({ action: "view" });
  assert.equal(view.key, "reconfirm");
  assert.equal(view.running, true, "the running own tunnel was not seen");
  assert.equal(f.counters.ports.at(-1), 0);
});
test("an account that cannot be used at the first check after a start or an update leaves a wanted tunnel running", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, wantConnection: true } });
  const inspect = f.browser.unibird.inspect;
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null });
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await settle();
  assert.ok(!f.counters.messages.some(message => message.action === "stop"), "the wanted tunnel was stopped");
  f.browser.unibird.inspect = inspect;
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected", "the tunnel was not found again");
});
test("with an unusable account and a stored wish to connect but no tunnel, the helper is not asked every ten seconds", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, wantConnection: true } });
  f.account.reconfirm = true;
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null });
  f.setStatus({ running: false, missing: [] });
  await settle();
  const before = f.counters.native;
  for (let second = 10; second <= 60; second += 10) { f.clock.offset += 10000; await f.listeners.alarm({ name: "status" }); await settle(); }
  assert.ok(f.counters.native - before <= 1, `${f.counters.native - before} helper requests in 60 s`);
  const view = await f.listeners.message({ action: "view" });
  assert.deepEqual([view.key, view.running, view.stopPending], ["reconfirm", false, false]);
});
test("with an unusable account, a helper that does not answer keeps the wish to connect", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, wantConnection: true } });
  f.account.reconfirm = true;
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null });
  f.failStatus(true);
  await settle();
  assert.ok(!f.counters.saved.some(values => values.wantConnection === false), "the wish ended without an answer of the helper");
});
test("disconnecting shows disconnected at once, also when a connect that changes nothing overtakes its stop", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  const send = f.browser.runtime.sendNativeMessage;
  let answer = null;
  f.browser.runtime.sendNativeMessage = async (name, message) => (message.action === "stop" && !answer ?
    new Promise(resolve => { answer = resolve; }) : send(name, message));
  const disconnecting = f.listeners.message({ action: "disconnect" });
  for (let i = 0; i < 50 && !answer; i++) await tick();
  assert.ok(answer, "disconnecting never asked to stop");
  assert.equal((await f.listeners.message({ action: "view" })).key, "disconnected", "still shown connected while stopping");
  // A connect that returns early: the account cannot be used now.
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null });
  await f.listeners.message({ action: "connect" });
  await settle();
  answer({ running: false, missing: [] });
  await disconnecting;
  assert.equal((await f.listeners.message({ action: "view" })).key, "disconnected");
});
test("a failed or unanswered read before sending holds the mail with the notice, for every identity", { timeout: 20000 }, async () => {
  for (const fault of ["inspect", "candidates"]) {
    const f = fixture();
    await tick();
    f.browser.unibird[fault] = async () => { throw new Error("unavailable"); };
    for (const identityId of ["uni", "private"]) {
      const dialogs = f.counters.dialogs;
      assert.equal((await f.listeners.send({}, { identityId })).cancel, true, `${fault} failed, ${identityId}`);
      assert.equal(f.counters.dialogs, dialogs + 1, `${fault} failed, ${identityId}: no notice`);
    }
  }
  const f = fixture();
  await tick();
  f.browser.unibird.inspect = () => new Promise(() => {});
  const started = Date.now();
  const results = await Promise.all(["uni", "private"].map(identityId => f.listeners.send({}, { identityId })));
  assert.deepEqual(results.map(result => result.cancel), [true, true], "an inspection that never answers kept sending waiting");
  assert.ok(Date.now() - started < 7000, `held only after ${Date.now() - started} ms`);
  assert.equal(f.counters.dialogs, 2);
});
test("a status asked while a stop runs and answered after it does not offer disconnecting again", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  const running = { running: true, port: 1080, expires: Date.now() + 100000, missing: [] };
  f.setStatus(running);
  await f.listeners.message({ action: "refresh" });
  const send = f.browser.runtime.sendNativeMessage;
  let stopped = null, release = null;
  f.browser.runtime.sendNativeMessage = async (name, message) => (message.action === "stop" && !stopped ?
    new Promise(resolve => { stopped = resolve; }) : send(name, message));
  f.hooks.status = () => (release ? null : new Promise(resolve => { release = resolve; }));
  const disconnecting = f.listeners.message({ action: "disconnect" });
  for (let i = 0; i < 50 && !stopped; i++) await tick();
  assert.ok(stopped, "disconnecting never asked to stop");
  const refreshing = f.listeners.message({ action: "refresh" });
  for (let i = 0; i < 50 && !release; i++) await tick();
  assert.ok(release, "the refresh never asked for the status during the stop");
  stopped({ running: false, missing: [] });
  await disconnecting;
  release(running);
  await refreshing;
  assert.equal((await f.listeners.message({ action: "view" })).running, false, "a status from during the stop offered disconnecting again");
});
test("a check takes the \"No proxy for\" warning from its own inspection, before it publishes the state", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  f.hooks.bypass = "mail.test";
  let calls = 0, seen;
  f.hooks.inspected = () => { if (++calls === 2) seen = f.run("bypass"); };
  await f.listeners.message({ action: "refresh" });
  assert.equal(seen, "mail.test", "the state was published without the warning its check read");
});
test("another profile's tunnel never counts as the own one", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setStatus({ running: true, foreign: true, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "in_use");
  assert.equal((await f.listeners.message({ action: "view" })).running, false, "another profile's tunnel was offered for disconnecting");
});
test("a \"No proxy for\" entry that comes while connecting is shown once connected", async () => {
  const f = fixture();
  await tick();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  // After the connect's first inspection, without a notification.
  f.hooks.status = () => { f.hooks.bypass = "mail.test"; return null; };
  await f.listeners.message({ action: "connect" });
  for (let i = 0; i < 50 && (await f.listeners.message({ action: "view" })).bypass === null; i++) await tick();
  const view = await f.listeners.message({ action: "view" });
  assert.equal(view.key, "connected");
  assert.equal(view.bypass, "mail.test", "the warning that came while connecting was not shown");
});
test("with an account to confirm again, a stop still owed is tried again and a tunnel not wanted is stopped, as status requests keep it alive", async () => {
  for (const want of [true, false]) {
    const f = fixture({ stored: { selected: "account1", enabled: true, wantConnection: want } });
    f.account.reconfirm = true;
    f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null });
    const running = { running: true, port: 1080, expires: Date.now() + 100000, missing: [] };
    f.setStatus(running);
    await settle();
    const stops = () => f.counters.messages.filter(message => message.action === "stop").length;
    if (want) {
      // Disconnecting fails: the helper still reports the tunnel.
      await f.listeners.message({ action: "disconnect" });
      assert.equal((await f.listeners.message({ action: "view" })).stopPending, true);
    } else assert.ok(stops() > 0, "a tunnel not wanted was kept alive");
    const before = stops();
    f.setStatus({ running: false, missing: [] });
    await f.listeners.message({ action: "refresh" });
    if (want) assert.ok(stops() > before, "the owed stop was not tried again");
    const view = await f.listeners.message({ action: "view" });
    assert.deepEqual([view.key, view.stopPending, view.running], ["reconfirm", false, false]);
  }
});
test("a session that ends after connecting is an ended session, also when the only check before found no usable account", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true } });
  const inspect = f.browser.unibird.inspect;
  // The check at start finds no usable account.
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null });
  await settle();
  f.browser.unibird.inspect = inspect;
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "connect" });
  for (let i = 0; i < 50 && (await f.listeners.message({ action: "view" })).key !== "connected"; i++) await tick();
  assert.equal((await f.listeners.message({ action: "view" })).key, "connected");
  f.setStatus({ running: false, port: null, expires: null, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "expired", "the ended session was taken for one that ended before the start");
});
test("with an unusable account, a stop owed for a tunnel never seen running is tried again", async () => {
  const f = fixture();
  await tick();
  // Connecting fails on the status, and so does the stop after it: owed, the tunnel never seen.
  f.failStatus(true);
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "connect" });
  await settle();
  const view = await f.listeners.message({ action: "view" });
  assert.deepEqual([view.stopPending, view.running], [true, false]);
  f.failStatus(false);
  f.setStatus({ running: false, missing: [] });
  f.account.reconfirm = true;
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null });
  const stops = f.counters.messages.filter(message => message.action === "stop").length;
  await f.listeners.message({ action: "refresh" });
  assert.ok(f.counters.messages.filter(message => message.action === "stop").length > stops, "the owed stop was not tried again");
  assert.equal((await f.listeners.message({ action: "view" })).stopPending, false);
});
test("with an unusable account, a helper that fails leaves the account's state", async () => {
  const f = fixture();
  await tick();
  f.account.reconfirm = true;
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null });
  f.failStatus(true);
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "reconfirm");
});
test("a connect that meets another profile's tunnel leaves the first check: a session gone before the start is no ended session", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, wantConnection: true } });
  f.setStatus({ running: true, foreign: true, missing: [] });
  await settle();
  await f.listeners.message({ action: "connect" });
  await settle();
  assert.equal((await f.listeners.message({ action: "view" })).key, "in_use");
  f.setStatus({ running: false, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "disconnected");
  assert.equal(f.counters.notices, 0, "a session gone before the start was announced as ended");
});
test("a failed stop answer of an earlier disconnect changes nothing of a later connect", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "refresh" });
  const send = f.browser.runtime.sendNativeMessage;
  let answer = null;
  f.browser.runtime.sendNativeMessage = async (name, message) => (message.action === "stop" && !answer ?
    new Promise(resolve => { answer = resolve; }) : send(name, message));
  const disconnecting = f.listeners.message({ action: "disconnect" });
  for (let i = 0; i < 50 && !answer; i++) await tick();
  await f.listeners.message({ action: "connect" });
  for (let i = 0; i < 50 && (await f.listeners.message({ action: "view" })).key !== "connected"; i++) await tick();
  answer({ error: "unsafe_directory" });
  await disconnecting;
  const view = await f.listeners.message({ action: "view" });
  assert.deepEqual([view.key, view.error ?? null], ["connected", null], "a stale failed stop replaced the state");
});
test("an earlier stop answer naming an unsafe directory leaves a later attempt's owed stop", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  const running = { running: true, port: 1080, expires: Date.now() + 100000, missing: [] };
  f.setStatus(running);
  await f.listeners.message({ action: "refresh" });
  const send = f.browser.runtime.sendNativeMessage;
  let answer = null;
  f.browser.runtime.sendNativeMessage = async (name, message) => (message.action === "stop" && !answer ?
    new Promise(resolve => { answer = resolve; }) : send(name, message));
  const first = f.listeners.message({ action: "disconnect" });
  for (let i = 0; i < 50 && !answer; i++) await tick();
  // The second disconnect's stop fails: the tunnel still runs.
  await f.listeners.message({ action: "disconnect" });
  assert.equal((await f.listeners.message({ action: "view" })).stopPending, true);
  answer({ error: "unsafe_directory" });
  await first;
  assert.equal((await f.listeners.message({ action: "view" })).stopPending, true, "a stale answer cleared the owed stop");
});
test("after a stop whose request failed, a later status marks the own tunnel again", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "refresh" });
  const send = f.browser.runtime.sendNativeMessage;
  let failed = false;
  f.browser.runtime.sendNativeMessage = async (name, message) => {
    if (message.action === "stop" && !failed) { failed = true; throw new Error("unavailable"); }
    return send(name, message);
  };
  await f.listeners.message({ action: "disconnect" });
  assert.ok(failed);
  // The owed stop goes through at the next check: the tunnel is no longer marked as running.
  f.setStatus({ running: false, missing: [] });
  await f.listeners.message({ action: "refresh" });
  assert.equal((await f.listeners.message({ action: "view" })).running, false);
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "connect" });
  for (let i = 0; i < 50 && (await f.listeners.message({ action: "view" })).key !== "connected"; i++) await tick();
  const view = await f.listeners.message({ action: "view" });
  assert.deepEqual([view.key, view.running], ["connected", true], "the running tunnel was not offered for disconnecting");
});
test("the send hold follows the mapping, not the background's stored choice", async () => {
  // The stored choice says switched off; the mapping is gone (removal undone), so the candidates are protected again.
  const f = fixture({ stored: { selected: "account1", enabled: false }, hooks: { mapping: { accountId: null, enabled: true } } });
  await tick();
  f.hooks.bypass = "mail.test";
  assert.equal((await f.listeners.send({}, { identityId: "uni" })).cancel, true, "a protected candidate's university mail was sent on the stored choice");
});
test("a status answer that a connect made stale does not end the wish to connect", async () => {
  let release = null;
  const held = { status: () => (release ? null : new Promise(resolve => { release = resolve; })) };
  const f = fixture({ stored: { selected: "account1", enabled: true, wantConnection: true }, hooks: held });
  const inspect = f.browser.unibird.inspect;
  // The first check after the update finds the account unusable for a moment and asks the helper.
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null });
  const running = { running: true, port: 1080, expires: Date.now() + 100000, missing: [] };
  f.setStatus(running);
  for (let i = 0; i < 50 && !release; i++) await tick();
  assert.ok(release, "the first check never asked the helper");
  // Connect is clicked meanwhile; it waits for that check, then finds the account still unusable.
  await f.listeners.message({ action: "connect" });
  release(running);
  await settle();
  assert.ok(!f.counters.saved.some(values => values.wantConnection === false), "a stale status answer ended the wish");
  f.browser.unibird.inspect = inspect;
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  assert.ok(!f.counters.messages.some(message => message.action === "stop"), "the wanted tunnel was stopped");
});
test("a connect clicked while an unusable account's check is still reading keeps the wish to connect", async () => {
  const f = fixture({ stored: { selected: "account1", enabled: true, wantConnection: true } });
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await settle();
  assert.ok(!f.counters.saved.some(values => values.wantConnection === false), "the wish ended before the check");
  let release = null;
  const unusable = { mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null };
  f.browser.unibird.inspect = () => (release ? unusable : new Promise(resolve => { release = () => resolve(unusable); }));
  f.setStatus({ running: false, missing: [] });
  const checking = f.listeners.message({ action: "refresh" });
  for (let i = 0; i < 50 && !release; i++) await tick();
  const saved = f.counters.saved.length;
  f.listeners.message({ action: "connect" });
  await tick();
  release();
  await checking;
  await settle();
  assert.ok(!f.counters.saved.slice(saved).some(values => values.wantConnection === false), "the wish clicked during the check was ended");
});
test("a disconnect whose stop reports the tunnel still running ends in an error", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "refresh" });
  const send = f.browser.runtime.sendNativeMessage;
  f.browser.runtime.sendNativeMessage = async (name, message) => (message.action === "stop" ?
    { running: true, port: 1080, missing: [] } : send(name, message));
  await f.listeners.message({ action: "disconnect" });
  const view = await f.listeners.message({ action: "view" });
  assert.deepEqual([view.key, view.error, view.stopPending], ["error", "stop_error", true]);
});
test("a status answer taken while an earlier stop hangs does not end the wish of a connect that took over the tunnel", async () => {
  // The first check's status request is still out when Disconnect is clicked.
  let release = null;
  const held = { status: () => (release ? null : new Promise(resolve => { release = resolve; })) };
  const f = fixture({ stored: { selected: "account1", enabled: true, wantConnection: true }, hooks: held });
  const running = { running: true, port: 1080, expires: Date.now() + 100000, missing: [] };
  f.setStatus(running);
  for (let i = 0; i < 50 && !release; i++) await tick();
  assert.ok(release, "the first check never asked the helper");
  const send = f.browser.runtime.sendNativeMessage;
  let hanging = false;
  f.browser.runtime.sendNativeMessage = async (name, message) => {
    if (message.action === "stop") { hanging = true; return new Promise(() => {}); }
    return send(name, message);
  };
  // The stop of this disconnect never answers.
  f.listeners.message({ action: "disconnect" });
  for (let i = 0; i < 50 && !hanging; i++) await tick();
  assert.ok(hanging);
  release(running);
  await settle();
  // Connecting takes over the tunnel that still runs.
  await f.listeners.message({ action: "connect" });
  for (let i = 0; i < 50 && (await f.listeners.message({ action: "view" })).key !== "connected"; i++) await tick();
  assert.equal((await f.listeners.message({ action: "view" })).key, "connected");
  const saved = f.counters.saved.length;
  f.account.reconfirm = true;
  f.browser.unibird.inspect = async () => ({ mapping: { accountId: "account1", enabled: true }, valid: false, bypass: null });
  await f.listeners.message({ action: "refresh" });
  await settle();
  assert.ok(!f.counters.saved.slice(saved).some(values => values.wantConnection === false), "an answer taken while the stop hangs ended the wish");
});
test("a disconnect whose saving or port reset fails shows an error, and the stop is still sent", async () => {
  for (const fault of ["save", "port"]) {
    const f = fixture();
    await tick();
    f.requestConnection();
    f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
    await f.listeners.message({ action: "refresh" });
    if (fault === "save") f.hooks.refuseSet = true;
    else f.browser.unibird.setPort = async () => { throw new Error("unavailable"); };
    f.setStatus({ running: false, missing: [] });
    await f.listeners.message({ action: "disconnect" }).catch(() => {});
    assert.equal((await f.listeners.message({ action: "view" })).key, "error", `${fault}: not shown as an error`);
    assert.ok(f.counters.messages.some(message => message.action === "stop"), `${fault}: no stop sent`);
  }
});
test("the time limit before sending covers the state check too, and a late inspection changes no warning", { timeout: 30000 }, async () => {
  const f = fixture();
  await tick();
  // The state check never ends: the message is held within the limit.
  f.browser.runtime.sendNativeMessage = () => new Promise(() => {});
  const started = Date.now();
  assert.equal((await f.listeners.send({}, { identityId: "uni" })).cancel, true);
  assert.ok(Date.now() - started < 7000, `held only after ${Date.now() - started} ms`);
  // An inspection that answers after the limit leaves the warning as it was.
  const g = fixture();
  await tick();
  let answer;
  g.browser.unibird.inspect = () => new Promise(resolve => { answer = resolve; });
  assert.equal((await g.listeners.send({}, { identityId: "uni" })).cancel, true);
  answer({ mapping: { accountId: "account1", enabled: true }, valid: true, bypass: "mail.test" });
  await settle();
  assert.equal((await g.listeners.message({ action: "view" })).bypass ?? null, null, "a late inspection set the warning");
});
test("an available update waits for the next start: the listener is registered and does not reload", async () => {
  const f = fixture();
  await tick();
  assert.equal(typeof f.listeners.update, "function", "no listener for an available update");
  let reloaded = false;
  f.browser.runtime.reload = () => { reloaded = true; };
  await f.listeners.update({ version: "9.9.9" });
  assert.equal(reloaded, false);
});
test("a check before sending that answers after the limit: a late list starts no check, a late helper answer is applied in step", { timeout: 40000 }, async () => {
  for (const slow of ["candidates", "status"]) {
    const f = fixture();
    await tick();
    f.requestConnection();
    f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
    const before = await f.listeners.message({ action: "view" });
    await settle();
    const ports = f.counters.ports.length;
    let answer = null;
    if (slow === "candidates") {
      const candidates = f.browser.unibird.candidates;
      f.browser.unibird.candidates = () => (answer ? candidates() : new Promise(resolve => { answer = () => candidates().then(resolve); }));
    } else {
      const send = f.browser.runtime.sendNativeMessage;
      f.browser.runtime.sendNativeMessage = (name, message) => (message.action === "status" && !answer ?
        new Promise(resolve => { answer = () => send(name, message).then(resolve); }) : send(name, message));
    }
    assert.equal((await f.listeners.send({}, { identityId: "uni" })).cancel, true, `${slow}: not held`);
    assert.ok(answer, `${slow}: never asked`);
    answer();
    await settle();
    const after = await f.listeners.message({ action: "view" });
    if (slow === "candidates") {
      assert.equal(after.key, before.key, `${slow}: a late answer changed the state`);
      assert.deepEqual(f.counters.ports.slice(ports), [], `${slow}: a late answer set the port`);
    } else {
      // The check of the tunnel runs to its end: what it finds is applied, port and state together.
      assert.deepEqual([after.key, f.counters.ports.at(-1)], ["connected", 1080], `${slow}: a late answer that the tunnel runs was not applied`);
    }
  }
});
test("a disconnect left incomplete is finished at the next check: the wish saved again, the error cleared, with its own text", async () => {
  for (const fault of ["save", "port"]) {
    const f = fixture();
    await tick();
    f.requestConnection();
    f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
    await f.listeners.message({ action: "refresh" });
    const setPort = f.browser.unibird.setPort;
    if (fault === "save") f.hooks.refuseSet = true;
    else f.browser.unibird.setPort = async () => { throw new Error("unavailable"); };
    f.setStatus({ running: false, missing: [] });
    await f.listeners.message({ action: "disconnect" }).catch(() => {});
    const failed = await f.listeners.message({ action: "view" });
    assert.deepEqual([failed.key, failed.error], ["error", "disconnect_incomplete"], fault);
    f.hooks.refuseSet = false;
    f.browser.unibird.setPort = setPort;
    const saved = f.counters.saved.length;
    await f.listeners.message({ action: "refresh" });
    const view = await f.listeners.message({ action: "view" });
    assert.deepEqual([view.key, view.error ?? null], ["disconnected", null], `${fault}: the error stayed`);
    if (fault === "save") assert.ok(f.counters.saved.slice(saved).some(values => values.wantConnection === false), "the wish was not saved again");
  }
  for (const locale of ["en", "de"]) {
    const messages = JSON.parse(require("node:fs").readFileSync(`addon/_locales/${locale}/messages.json`, "utf8"));
    assert.ok(messages.disconnect_incomplete?.message, `${locale}: no text for an incomplete disconnect`);
  }
});
test("a check shared by two sends applies what the helper reports, also after the first send's limit", { timeout: 40000 }, async () => {
  for (const running of [false, true]) {
    const f = fixture();
    await tick();
    f.requestConnection();
    f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
    await f.listeners.message({ action: "refresh" });
    assert.equal((await f.listeners.message({ action: "view" })).key, "connected");
    const send = f.browser.runtime.sendNativeMessage;
    let answer = null;
    f.browser.runtime.sendNativeMessage = (name, message) => (message.action === "status" && !answer ?
      new Promise(resolve => { answer = resolve; }) : send(name, message));
    // A probe now would need the port: the state check is forced to probe again.
    f.clock.offset += 10 * 60 * 1000;
    const first = f.listeners.send({}, { identityId: "uni" });
    for (let i = 0; i < 50 && !answer; i++) await tick();
    assert.ok(answer, "the first send did not ask the helper");
    assert.equal((await first).cancel, true, "the first send was not held at its limit");
    const second = f.listeners.send({}, { identityId: "uni" });
    await tick();
    // Its session still runs past the clock moved for the probe.
    const report = running ? { running: true, port: 1080, expires: Date.now() + 3600000, missing: [] } : { running: false, missing: [] };
    f.setStatus(report);
    answer(report);
    const result = await second;
    await settle();
    const view = await f.listeners.message({ action: "view" });
    const port = f.counters.ports.at(-1);
    if (running) {
      assert.deepEqual([view.key, port], ["connected", 1080], "a running tunnel: state and port");
      assert.equal(result.cancel, undefined, "a running tunnel: the second send was held");
    } else {
      assert.equal(result.cancel, true, "the second send went out on a tunnel the helper reports gone");
      assert.equal(view.key, "expired", "the reported end of the tunnel was not applied");
      assert.equal(port, 0, "the port stayed set after the tunnel ended");
    }
  }
});
test("a probe that sets the port after a send's limit leaves state and port in step", { timeout: 40000 }, async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  const setPort = f.browser.unibird.setPort;
  let release = null;
  f.browser.unibird.setPort = port => (port && !release ? new Promise(resolve => { release = () => setPort(port).then(resolve); }) : setPort(port));
  assert.equal((await f.listeners.send({}, { identityId: "uni" })).cancel, true);
  assert.ok(release, "no probe started");
  release();
  await settle();
  const view = await f.listeners.message({ action: "view" });
  const port = f.counters.ports.at(-1);
  assert.ok((view.key === "connected" && port === 1080) || (view.key !== "connected" && port === 0), `state ${view.key}, port ${port}`);
});
test("a failed save of disconnecting is made up for even after another error, and when the stop failed too", async () => {
  for (const other of ["status", "stop"]) {
    const f = fixture();
    await tick();
    f.requestConnection();
    f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
    await f.listeners.message({ action: "refresh" });
    f.hooks.refuseSet = true;
    // The helper ends the tunnel on the stop, unless the stop is the other failure.
    f.setStatus({ running: false, missing: [] });
    const send = f.browser.runtime.sendNativeMessage;
    if (other === "stop") f.browser.runtime.sendNativeMessage = async (name, message) => (message.action === "stop" ? { running: true, port: 1080, missing: [] } : send(name, message));
    await f.listeners.message({ action: "disconnect" }).catch(() => {});
    if (other === "status") {
      f.failStatus(true);
      await f.listeners.message({ action: "refresh" });
      assert.equal((await f.listeners.message({ action: "view" })).key, "helper_missing", "the other error did not replace the shown one");
      f.failStatus(false);
    }
    f.browser.runtime.sendNativeMessage = send;
    f.setStatus({ running: false, missing: [] });
    f.hooks.refuseSet = false;
    const saved = f.counters.saved.length;
    await f.listeners.message({ action: "refresh" });
    assert.ok(f.counters.saved.slice(saved).some(values => values.wantConnection === false), `${other}: the failed save was not made up for`);
    assert.equal((await f.listeners.message({ action: "view" })).key, "disconnected", other);
  }
});
test("a send while a connect runs is held, also when an older check answers that the tunnel is gone", { timeout: 40000 }, async () => {
  for (const variant of ["older check", "connect's own status"]) {
    const f = fixture();
    await tick();
    f.requestConnection();
    f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
    await f.listeners.message({ action: "refresh" });
    const send = f.browser.runtime.sendNativeMessage;
    let answer = null;
    f.browser.runtime.sendNativeMessage = (name, message) => (message.action === "status" && !answer ?
      new Promise(resolve => { answer = resolve; }) : send(name, message));
    let during;
    if (variant === "older check") {
      f.clock.offset += 10 * 60 * 1000;
      const first = f.listeners.send({}, { identityId: "uni" });
      for (let i = 0; i < 50 && !answer; i++) await tick();
      assert.equal((await first).cancel, true);
      f.listeners.message({ action: "connect" });
      await tick();
      during = f.listeners.send({}, { identityId: "uni" });
      await tick();
      // The connect's own status waits too: the older answer alone must close the port.
      const pending = [];
      f.browser.runtime.sendNativeMessage = (name, message) => (message.action === "status" ?
        new Promise(resolve => pending.push(resolve)) : send(name, message));
      f.setStatus({ running: false, missing: [] });
      answer({ running: false, missing: [] });
      await settle();
      assert.equal(f.counters.ports.at(-1), 0, `${variant}: the port stayed set after the helper reported the tunnel gone`);
      f.browser.runtime.sendNativeMessage = send;
      pending.forEach(resolve => resolve({ running: false, missing: [] }));
    } else {
      f.listeners.message({ action: "connect" });
      for (let i = 0; i < 50 && !answer; i++) await tick();
      during = f.listeners.send({}, { identityId: "uni" });
    }
    assert.equal((await during).cancel, true, `${variant}: a send went out while a connect ran`);
    if (variant !== "older check") answer({ running: false, missing: [] });
    await settle();
    await f.listeners.message({ action: "disconnect" });
  }
});
test("a send whose check met a connect that then returned early is held", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  const answer = valid => ({ mapping: { accountId: "account1", enabled: true }, valid, bypass: null });
  const waiting = [];
  let calls = 0;
  // 1: the connect's own inspection; 3: the inspection after the send's check.
  f.browser.unibird.inspect = () => (++calls === 1 || calls === 3 ? new Promise(resolve => waiting.push(resolve)) : Promise.resolve(answer(true)));
  f.listeners.message({ action: "connect" });
  for (let i = 0; i < 20 && waiting.length < 1; i++) await tick();
  const send = f.listeners.send({}, { identityId: "uni" });
  for (let i = 0; i < 20 && waiting.length < 2; i++) await tick();
  assert.equal(waiting.length, 2, "the send's check did not wait");
  // The account has to be confirmed again: the connect returns without touching the state.
  waiting[0](answer(false));
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(f.run("connecting"), false);
  assert.equal(f.run("state.key"), "connected");
  waiting[1](answer(true));
  assert.equal((await send).cancel, true, "a send went out on the state from before the connect");
});
test("a newer check does not clear for a waiting send that its own check met a connect", async () => {
  // A newer check starts k microtasks after the send's check ended, before the send resumes.
  for (let k = 0; k <= 12; k++) {
    const f = fixture();
    await tick();
    f.requestConnection();
    f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
    assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
    const answer = valid => ({ mapping: { accountId: "account1", enabled: true }, valid, bypass: null });
    const waiting = [];
    let calls = 0;
    f.browser.unibird.inspect = () => (++calls === 1 || calls === 3 ? new Promise(resolve => waiting.push(resolve)) : Promise.resolve(answer(true)));
    f.listeners.message({ action: "connect" });
    for (let i = 0; i < 20 && waiting.length < 1; i++) await tick();
    const send = f.listeners.send({}, { identityId: "uni" });
    for (let i = 0; i < 20 && waiting.length < 2; i++) await tick();
    assert.equal(waiting.length, 2, "the send's check did not wait");
    waiting[0](answer(false));
    for (let i = 0; i < 20; i++) await tick();
    assert.equal(f.run("connecting"), false);
    let later = Promise.resolve();
    for (let i = 0; i < k; i++) later = later.then(() => {});
    later.then(() => { f.listeners.message({ action: "refresh" }); });
    waiting[1](answer(true));
    assert.equal((await send).cancel, true, `k=${k}: a newer check let the send out on the state from before the connect`);
    await settle();
  }
});
test("a disconnect owed to storage is made up also by a check that meets a running connect", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "refresh" });
  f.hooks.refuseSet = true;
  f.setStatus({ running: true, port: 1080, expires: Date.now() - 1000, missing: [] });
  await f.listeners.message({ action: "refresh" }).catch(() => {});
  f.hooks.refuseSet = false;
  // A connect waits on its inspection; a check meanwhile still saves the owed disconnect.
  const waiting = [];
  const inspect = f.browser.unibird.inspect;
  f.browser.unibird.inspect = () => (waiting.length ? inspect() : new Promise(resolve => waiting.push(() => resolve(inspect()))));
  f.listeners.message({ action: "connect" });
  for (let i = 0; i < 20 && !waiting.length; i++) await tick();
  assert.equal(f.run("connecting"), true);
  const saved = f.counters.saved.length;
  f.clock.offset += 61000;
  await f.listeners.message({ action: "refresh" }).catch(() => {});
  assert.ok(f.counters.saved.slice(saved).some(values => values.wantConnection === false), "the owed save waited for the connect");
  waiting.forEach(resolve => resolve());
  await settle();
});
test("a disconnect owed to storage still stops the tunnel and is made up whatever the check meets", async () => {
  const f = fixture();
  await tick();
  f.requestConnection();
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "refresh" });
  // The session ends while storage refuses: the wish cannot be saved, the tunnel still runs.
  f.hooks.refuseSet = true;
  f.setStatus({ running: true, port: 1080, expires: Date.now() - 1000, missing: [] });
  await f.listeners.message({ action: "refresh" }).catch(() => {});
  const stops = () => f.counters.messages.filter(message => message.action === "stop").length;
  const before = stops();
  f.clock.offset += 61000;
  await f.listeners.message({ action: "refresh" }).catch(() => {});
  assert.ok(stops() > before, "a running tunnel was not stopped while the save was refused");
  // Storage works again, but the helper does not answer: the save is made up all the same.
  f.hooks.refuseSet = false;
  f.failStatus(true);
  const saved = f.counters.saved.length;
  await f.listeners.message({ action: "refresh" }).catch(() => {});
  assert.ok(f.counters.saved.slice(saved).some(values => values.wantConnection === false), "the save was not made up while the helper did not answer");
});
test("a stopped tunnel takes its count of refused connections along", async () => {
  const f = fixture();
  await tick();
  await f.requestConnection();
  f.setStatus({ running: true, port: 1080, path: "/run/user/1000/unibird/tun-0123456789abcdef.sock", refused: 4, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "refresh" });
  assert.equal((await f.listeners.message({ action: "view" })).refused, 4);
  const send = f.browser.runtime.sendNativeMessage;
  f.browser.runtime.sendNativeMessage = async (name, message) => {
    if (message.action === "stop") f.setStatus({ running: false, port: null, expires: null, missing: [] });
    return send(name, message);
  };
  await f.listeners.message({ action: "disconnect" });
  await tick();
  assert.equal((await f.listeners.message({ action: "view" })).running, false);
  assert.equal((await f.listeners.message({ action: "view" })).refused, 0, "the count stayed after the tunnel was stopped");
});
test("a helper with the Unix socket is routed through it; one before it through its port, with a hint to update it", async () => {
  const f = fixture();
  await tick();
  await f.requestConnection();
  const path = "/run/user/1000/unibird/tun-0123456789abcdef.sock";
  f.setStatus({ running: true, port: 1080, path, expires: Date.now() + 100000, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  assert.equal(f.counters.ports.at(-1), path, "the port was used although the helper named its socket");
  assert.equal((await f.listeners.message({ action: "view" })).outdated, false);
  assert.equal((await f.listeners.send({}, { identityId: "uni" })).cancel, undefined);
  f.setStatus({ running: true, port: 1080, path, refused: 4, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "refresh" });
  assert.equal((await f.listeners.message({ action: "view" })).refused, 4, "the helper's count of refused connections was not taken over");
  // An older helper: mail goes the way before the socket, and the popup asks to update the helper.
  f.setStatus({ running: true, port: 1080, expires: Date.now() + 100000, missing: [] });
  assert.equal((await f.listeners.message({ action: "refresh" })).key, "connected");
  assert.equal(f.counters.ports.at(-1), 1080);
  assert.equal((await f.listeners.message({ action: "view" })).outdated, true);
  f.setStatus({ running: true, port: 1080, path, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "refresh" });
  assert.equal((await f.listeners.message({ action: "view" })).outdated, false);
});
test("a ready tunnel whose helper names no usable socket stays blocked with its own error", async () => {
  for (const path of [null, "", "relative.sock", "/with space.sock", "/a%2Fb.sock", "/a#b.sock", "/a?b.sock", `/${"a".repeat(103)}`, "/a/../b.sock", "/a//b.sock", "/a/./b.sock", "/a/b/", 5]) {
    const f = fixture();
    await tick();
    await f.requestConnection();
    f.setStatus({ running: true, port: 1080, path, expires: Date.now() + 100000, missing: [] });
    const state = await f.listeners.message({ action: "refresh" });
    assert.deepEqual([state.key, state.error], ["error", "socket_error"], `path ${path}`);
    assert.equal(f.counters.ports.at(-1), 0, "the port was used for a helper that has a socket field");
    assert.equal((await f.listeners.send({}, { identityId: "uni" })).cancel, true);
    // A tunnel still starting has no socket yet, and is no error.
    f.setStatus({ running: true, starting: true, port: null, path: null, expires: null, missing: [] });
    assert.equal((await f.listeners.message({ action: "refresh" })).key, "signing_in");
  }
});
test("a running tunnel without a usable socket still counts as the profile's own: it is shown, can be ended, and an unwanted one is stopped", async () => {
  const path = null;
  // Not wanted, for instance after a restart: the regular check stops it rather than renewing its lease.
  const f = fixture();
  await tick();
  f.setStatus({ running: true, port: 1080, path, expires: Date.now() + 100000, missing: [] });
  await f.listeners.message({ action: "refresh" });
  assert.ok(f.counters.messages.some(message => message.action === "stop"), "the unwanted tunnel was not stopped");
  // Wanted: blocked with its error, and the window offers ending it.
  const g = fixture();
  await tick();
  await g.requestConnection();
  g.setStatus({ running: true, port: 1080, path, expires: Date.now() + 100000, missing: [] });
  assert.equal((await g.listeners.message({ action: "refresh" })).error, "socket_error");
  assert.equal((await g.listeners.message({ action: "view" })).running, true);
  // Connecting to such a tunnel ends in the same error and ends the tunnel.
  const h = fixture();
  await tick();
  h.setStatus({ running: true, port: 1080, path, expires: Date.now() + 100000, missing: [] });
  // The helper ends the tunnel on the stop.
  const send = h.browser.runtime.sendNativeMessage;
  h.browser.runtime.sendNativeMessage = async (name, message) => {
    if (message.action === "stop") h.setStatus({ running: false, port: null, path: null, expires: null, missing: [] });
    return send(name, message);
  };
  await h.listeners.message({ action: "connect" });
  for (let i = 0; i < 50 && !h.counters.messages.some(message => message.action === "stop"); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await h.listeners.message({ action: "view" })).error, "socket_error");
  assert.ok(h.counters.messages.some(message => message.action === "stop"));
  assert.ok(!h.counters.ports.some(port => port === null), "no route was set from a missing socket");
});
