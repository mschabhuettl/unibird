// SPDX-License-Identifier: MPL-2.0
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

async function settle() { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); }

async function options(stored = {}, otp = null, token = null) {
  const storage = new Map(Object.entries(stored));
  const requested = [], removed = [], granted = new Set();
  const vault = { totp: otp, twofa: token, order: [] };
  let submit, deleteClick, handling = false;
  const field = value => ({ value, checked: false });
  const elements = { autoLogin: field(""), trustDevice: field("no"), twofaBase: field(""), twofaToken: field(""), twofaId: field(""),
    otpSource: field("twofa"), otpSecret: field(""), autoConsent: field("") };
  const error = { textContent: "" };
  const otpStatus = { textContent: "" };
  const otpDelete = { hidden: false, addEventListener: (_, listener) => { deleteClick = listener; } };
  const listeners = {};
  const auto = { elements, addEventListener: (type, listener) => { listeners[type] = listener; if (type === "submit") submit = listener; } };
  const twofaFields = { hidden: false, disabled: false }, localFields = { hidden: false, disabled: false };
  const document = {
    documentElement: {}, querySelectorAll: () => [],
    getElementById: id => ({ auto, error, otpStatus, otpDelete, twofaFields, localFields })[id] || null,
  };
  const browser = {
    i18n: { getMessage: key => key },
    runtime: { onMessage: { addListener() {} }, sendMessage: async message => {
      if (message?.action === "settings") vault.order.push("settings");
      return { candidates: [] };
    },
    // The page's port to the background: the lock is granted after the fixture's onLock.
    connect: ({ name } = {}) => {
      vault.port = name;
      const handlers = [];
      vault.answer = message => [...handlers].forEach(fn => fn(message));
      return { onMessage: { addListener: fn => handlers.push(fn), removeListener: fn => handlers.splice(handlers.indexOf(fn), 1) },
        postMessage: async message => {
          if (message?.lock) { vault.order.push("lock"); await vault.onLock?.(); [...handlers].forEach(fn => fn({ locked: message.lock })); }
          if (message?.unlock) vault.order.push("unlock:fixture-key");
        } };
    } },
    // vault.fail: the password store refuses (a cancelled Primary Password); a name: only for that secret.
    unibird: { setSecret: async (name, value) => { if (vault.fail) throw new Error("cancelled"); vault.order.push(`secret:${name}`); if (name === "twofa" && storage.has("twofa")) vault.pairedWithOld = true; vault[name] = value; }, hasSecret: async name => vault[name] !== null,
      removeSecret: async name => { if (vault.fail === true || vault.fail === name) throw new Error("cancelled"); vault.order.push(`remove:${name}`); vault[name] = null; } },
    // As in Firefox: only from the synchronous part of a user input handler.
    permissions: { request: ({ origins }) => { if (!handling) return Promise.reject(new Error("permissions.request may only be called from a user input handler")); requested.push(...origins); origins.forEach(origin => granted.add(origin)); return Promise.resolve(true); },
      contains: async ({ origins }) => origins.every(origin => granted.has(origin)),
      remove: async ({ origins }) => { vault.order.push("permission"); removed.push(...origins); origins.forEach(origin => granted.delete(origin)); return true; } },
    storage: { local: {
      get: async keys => Object.fromEntries([keys].flat().filter(key => storage.has(key)).map(key => [key, storage.get(key)])),
      set: async values => { vault.order.push("storage"); for (const [key, value] of Object.entries(values)) storage.set(key, value); },
      remove: async key => { vault.order.push("storage"); storage.delete(key); },
    } },
  };
  const context = vm.createContext({ browser, document, URL, URLSearchParams, Number, String, JSON, setInterval, console });
  for (const file of ["addon/totp.js", "addon/autologin.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  await settle();
  const save = async () => { handling = true; const done = submit({ preventDefault() {} }); handling = false; await done; };
  const remove = async () => { await deleteClick(); };
  return { browser, elements, storage, requested, removed, error, save, vault, otpStatus, otpDelete, remove, listeners, twofaFields, localFields };
}

test("switching on asks for the 2FAuth host without its port and stores the settings", async () => {
  const f = await options();
  Object.assign(f.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://2fa.example:8443" },
    twofaToken: { value: "token" }, twofaId: { value: "7" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  await f.save();
  assert.deepEqual(f.requested, ["https://2fa.example/*"]);
  assert.equal(f.storage.get("autoLogin"), true);
  assert.equal(f.storage.get("twofa").id, 7);
  assert.equal("token" in f.storage.get("twofa"), false, "the token is not in the add-on storage");
  assert.deepEqual(JSON.parse(f.vault.twofa), { base: "https://2fa.example:8443", token: "token" });
  assert.equal(f.error.textContent, "saved");
});

test("a different 2FAuth server gives back the access to the old one; the token is kept only for the same server", async () => {
  const f = await options({ autoLogin: true, twofa: { base: "https://old.example", id: 1 } }, null, "old");
  Object.assign(f.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://new.example" },
    twofaToken: { value: "" }, twofaId: { value: "1" }, trustDevice: { value: "no" } });
  await f.save();
  assert.equal(f.error.textContent, "auto_invalid");
  f.elements.twofaToken.value = "new";
  await f.save();
  assert.deepEqual(f.removed, ["https://old.example/*"]);
  assert.equal(JSON.parse(f.vault.twofa).token, "new");
  assert.notEqual(f.vault.pairedWithOld, true, "the new token was stored while the old address was still set");
});

test("switching off removes the token and gives back the access", async () => {
  const f = await options({ autoLogin: true, twofa: { base: "https://2fa.example", id: 1 } }, null, "token");
  f.elements.autoLogin.checked = false;
  await f.save();
  assert.equal(f.storage.has("twofa"), false);
  assert.equal(f.vault.twofa, null);
  assert.equal(f.storage.get("autoLogin"), false);
  assert.deepEqual(f.removed, ["https://2fa.example/*"]);
});

const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

test("switching on needs the consent once; without it nothing is stored", async () => {
  const f = await options();
  Object.assign(f.elements, { autoLogin: { checked: true }, otpSource: { value: "local" }, otpSecret: { value: SECRET } });
  await f.save();
  assert.equal(f.error.textContent, "auto_consent");
  assert.equal(f.vault.totp, null);
  assert.equal(f.storage.has("autoLogin"), false);
});

test("a computed-code secret goes to the password store only, is never shown again, and lower case and spaces are fine", async () => {
  const f = await options();
  Object.assign(f.elements, { autoLogin: { checked: true }, otpSource: { value: "local" }, autoConsent: { checked: true },
    otpSecret: { value: SECRET.toLowerCase().replace(/(.{4})/g, "$1 ") } });
  await f.save();
  assert.equal(f.error.textContent, "saved");
  assert.deepEqual(JSON.parse(f.vault.totp), { secret: SECRET, digits: 6, period: 30, algorithm: "SHA1" });
  assert.equal(f.elements.otpSecret.value, "");
  assert.equal(f.otpStatus.textContent, "otp_stored");
  assert.equal(f.storage.get("otpSource"), "local");
  assert.equal(JSON.stringify([...f.storage.entries()]).includes("GEZDGNBV"), false);
  assert.deepEqual(f.requested, []);
});

test("an invalid secret is refused with a fixed message and the field is emptied", async () => {
  const f = await options({ autoLogin: true, otpSource: "local" });
  Object.assign(f.elements, { autoLogin: { checked: true }, otpSource: { value: "local" }, otpSecret: { value: "secret 1890" } });
  await f.save();
  assert.equal(f.error.textContent, "otp_invalid");
  assert.equal(f.elements.otpSecret.value, "");
  assert.equal(f.vault.totp, null);
});

test("stored: an empty field keeps the secret; delete removes it; switching off removes it too", async () => {
  const stored = JSON.stringify({ secret: SECRET, digits: 6, period: 30, algorithm: "SHA1" });
  const f = await options({ autoLogin: true, otpSource: "local" }, stored);
  assert.equal(f.otpStatus.textContent, "otp_stored");
  Object.assign(f.elements, { autoLogin: { checked: true }, otpSource: { value: "local" }, otpSecret: { value: "" } });
  await f.save();
  assert.equal(f.vault.totp, stored);
  await f.remove();
  assert.equal(f.vault.totp, null);
  assert.equal(f.otpStatus.textContent, "otp_missing");
  assert.equal(f.otpDelete.hidden, true);
  const g = await options({ autoLogin: true, otpSource: "local" }, stored);
  g.elements.autoLogin.checked = false;
  await g.save();
  assert.equal(g.vault.totp, null);
});

test("switching from 2FAuth to computed codes gives back the 2FAuth token and access", async () => {
  const f = await options({ autoLogin: true, twofa: { base: "https://2fa.example", id: 1 } }, null, "token");
  Object.assign(f.elements, { autoLogin: { checked: true }, otpSource: { value: "local" }, otpSecret: { value: SECRET }, autoConsent: { checked: true } });
  await f.save();
  assert.equal(f.storage.has("twofa"), false);
  assert.deepEqual(f.removed, ["https://2fa.example/*"]);
});

test("existing 2FAuth users confirm the consent before switching to computed codes", async () => {
  const f = await options({ autoLogin: true, twofa: { base: "https://2fa.example", id: 1 } }, null, "token");
  Object.assign(f.elements, { autoLogin: { checked: true }, otpSource: { value: "local" }, otpSecret: { value: SECRET } });
  await f.save();
  assert.equal(f.error.textContent, "auto_consent");
  assert.equal(f.vault.totp, null);
  assert.equal(f.storage.has("twofa"), true);
});

test("an invalid replacement keeps the stored secret", async () => {
  const stored = JSON.stringify({ secret: SECRET, digits: 6, period: 30, algorithm: "SHA1" });
  const f = await options({ autoLogin: true, otpSource: "local" }, stored);
  Object.assign(f.elements, { autoLogin: { checked: true }, otpSource: { value: "local" }, otpSecret: { value: "secret 1890" } });
  await f.save();
  assert.equal(f.error.textContent, "otp_invalid");
  assert.equal(f.vault.totp, stored);
});

test("a long 2FAuth token fits; one beyond the limit gets its own message", async () => {
  const schema = JSON.parse(fs.readFileSync("addon/experiment/schema.json", "utf8"));
  const limit = schema[0].functions.find(item => item.name === "setSecret").parameters[1].maxLength;
  // Token and server address are stored together.
  assert.equal(limit, 8192);
  const f = await options();
  Object.assign(f.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://2fa.example" },
    twofaToken: { value: "t".repeat(4097) }, twofaId: { value: "7" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  await f.save();
  assert.equal(f.error.textContent, "auto_token_long");
  assert.equal(f.vault.twofa, null);
  f.elements.twofaToken.value = "t".repeat(2000);
  await f.save();
  assert.equal(JSON.parse(f.vault.twofa).token, "t".repeat(2000));
});

test("every save first stops a running automatic sign-in, before anything changes", async () => {
  const f = await options();
  Object.assign(f.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://2fa.example" },
    twofaToken: { value: "token" }, twofaId: { value: "7" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  f.vault.order.length = 0;
  await f.save();
  // Taking the lock changes nothing.
  const changes = () => f.vault.order.filter(item => item !== "lock");
  assert.equal(changes()[0], "settings", `changed before the running sign-in was stopped: ${f.vault.order}`);
  f.elements.autoLogin.checked = false;
  f.vault.order.length = 0;
  await f.save();
  assert.equal(changes()[0], "settings");
});

test("every change of a save happens under the settings lock, after the abort, and the lock is given back", async () => {
  const within = (order, label) => {
    const lock = order.indexOf("lock");
    const unlock = order.indexOf("unlock:fixture-key");
    assert.ok(lock >= 0 && unlock === order.length - 1, `${label}: not locked or not given back: ${order}`);
    assert.equal(order[lock + 1], "settings", `${label}: changed before the abort: ${order}`);
    assert.ok(order.slice(0, lock).every(item => item === "settings"), `${label}: changed outside the lock: ${order}`);
  };
  const f = await options({ autoLogin: true, twofa: { base: "https://a.example", id: 1 } }, "secret", JSON.stringify({ base: "https://a.example", token: "token-a" }));
  Object.assign(f.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://b.example" },
    twofaToken: { value: "token-b" }, twofaId: { value: "2" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  f.vault.order.length = 0;
  await f.save();
  assert.equal(f.error.textContent, "saved");
  within(f.vault.order, "new server");
  f.elements.autoLogin.checked = false;
  f.vault.order.length = 0;
  await f.save();
  within(f.vault.order, "off");
  f.vault.totp = "secret";
  f.vault.order.length = 0;
  await f.remove();
  within(f.vault.order, "delete");
  // Computed codes with a new secret: the secret is stored under the lock too.
  Object.assign(f.elements, { autoLogin: { checked: true }, otpSource: { value: "local" }, otpSecret: { value: SECRET }, autoConsent: { checked: true } });
  f.vault.order.length = 0;
  await f.save();
  assert.equal(f.error.textContent, "saved");
  assert.ok(f.vault.order.includes("secret:totp"), `no secret stored: ${f.vault.order}`);
  within(f.vault.order, "computed codes");
});

test("the access given back is the stored server's, not the one this page read when it opened", async () => {
  const f = await options({ autoLogin: true, twofa: { base: "https://a.example", id: 1 } }, null, JSON.stringify({ base: "https://a.example", token: "token-a" }));
  // Another page meanwhile saved server B.
  f.storage.set("twofa", { base: "https://b.example", id: 2 });
  Object.assign(f.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://c.example" },
    twofaToken: { value: "token-c" }, twofaId: { value: "3" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  await f.save();
  assert.equal(f.error.textContent, "saved");
  assert.deepEqual(f.removed, ["https://b.example/*"]);
});

test("a save whose host access another page took back while it waited is refused, not reported as saved", async () => {
  const f = await options({ autoLogin: true, twofa: { base: "https://b.example", id: 2 } }, null, JSON.stringify({ base: "https://b.example", token: "token-b" }));
  Object.assign(f.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://a.example" },
    twofaToken: { value: "token-a" }, twofaId: { value: "1" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  // A refused stale page held the lock and gave back the access to A meanwhile.
  f.vault.onLock = () => f.browser.permissions.remove({ origins: ["https://a.example/*"] });
  await f.save();
  assert.equal(f.error.textContent, "auto_permission");
  assert.equal(f.storage.get("twofa").base, "https://b.example");
  assert.equal(f.vault.order.includes("settings"), false);
});

test("keeping the token needs one stored for that server", async () => {
  const f = await options({ autoLogin: true, twofa: { base: "https://a.example", id: 1 } }, null, null);
  Object.assign(f.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://a.example" },
    twofaToken: { value: "" }, twofaId: { value: "1" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  await f.save();
  assert.equal(f.error.textContent, "auto_invalid");
  assert.equal(f.vault.order.includes("settings"), false);
  assert.deepEqual(f.removed, [], "the refused keep took the stored server's access");
});

test("a stale options tab cannot keep a token that belongs to another server", async () => {
  const f = await options({ autoLogin: true, twofa: { base: "https://a.example", id: 1 } }, null, JSON.stringify({ base: "https://a.example", token: "token-a" }));
  // Another tab meanwhile saved server B with its token.
  f.storage.set("twofa", { base: "https://b.example", id: 2 });
  f.vault.twofa = JSON.stringify({ base: "https://b.example", token: "token-b" });
  Object.assign(f.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://a.example" },
    twofaToken: { value: "" }, twofaId: { value: "1" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  await f.save();
  assert.equal(f.error.textContent, "auto_invalid");
  assert.equal(f.storage.get("twofa").base, "https://b.example", "the old address was stored beside the new token");
  assert.deepEqual(f.removed, ["https://a.example/*"], "the access asked for the refused save was left");
  assert.equal(f.vault.order.at(-1), "unlock:fixture-key", "a refused save kept the lock");
});

test("a refused save does not stop a running sign-in", async () => {
  for (const [stored, fields] of [
    [{}, { autoLogin: { checked: true }, twofaBase: { value: "https://2fa.example" }, twofaToken: { value: "t" }, twofaId: { value: "x" }, autoConsent: { checked: true } }],
    [{}, { autoLogin: { checked: true }, otpSource: { value: "local" }, otpSecret: { value: "not base32!" }, autoConsent: { checked: true } }],
    [{ autoLogin: true, twofa: { base: "https://a.example", id: 1 } }, { autoLogin: { checked: true }, twofaBase: { value: "https://b.example" }, twofaToken: { value: "" }, twofaId: { value: "1" } }],
  ]) {
    const f = await options(stored);
    Object.assign(f.elements, fields);
    await f.save();
    assert.notEqual(f.error.textContent, "saved");
    assert.deepEqual(f.vault.order.filter(item => item === "settings"), [], `stopped for a refused save: ${JSON.stringify(fields)}`);
  }
});

test("popup and choice say that an account with a new mail server needs confirming again", async () => {
  const element = () => ({ textContent: "", dataset: {}, hidden: false, disabled: false, checked: false, value: "",
    options: [], add(option) { this.options.push(option); }, replaceChildren(...options) { this.options = options; }, addEventListener() {} });
  const ids = Object.fromEntries(["status", "address", "checked", "expires", "error", "primary", "helperHint", "helperWhere", "accounts", "enabled", "empty", "choice"].map(id => [id, element()]));
  const view = { key: "reconfirm", selected: "account1", enabled: true, candidates: [{ id: "account1", name: "Uni", host: "mail.test", outside: [], error: null,
    reconfirm: true, identities: [{ id: "id1", email: "test@edu.uni-graz.at" }] }] };
  const browser = { i18n: { getMessage: key => key }, runtime: { onMessage: { addListener() {} }, sendMessage: async () => view } };
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ids[id] ?? null };
  const context = vm.createContext({ browser, document, Option: function (text, value) { this.text = text; this.value = value; }, setInterval: () => 0, console });
  for (const file of ["addon/university.js", "addon/policy.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  await settle();
  assert.equal(ids.status.textContent, "○ reconfirm");
  assert.equal(ids.primary.disabled, true);
  assert.equal(ids.accounts.options[1].text, "test@edu.uni-graz.at (Uni, mail.test; reconfirm_hint)");
  assert.equal(ids.accounts.value, "account1");
});

test("a password store that refuses leaves the stored settings as they were", async () => {
  const f = await options({ autoLogin: true, twofa: { base: "https://a.example", id: 1 } }, null, JSON.stringify({ base: "https://a.example", token: "token-a" }));
  Object.assign(f.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://b.example" },
    twofaToken: { value: "token-b" }, twofaId: { value: "2" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  f.vault.fail = true;
  await f.save();
  assert.equal(f.error.textContent, "setup_error");
  assert.deepEqual(JSON.parse(JSON.stringify(f.storage.get("twofa"))), { base: "https://a.example", id: 1 }, "the address of the stored token is gone");
  assert.deepEqual(f.removed, ["https://b.example/*"], "the old server lost its access, or the new one kept the access asked for");
  // Switching off removes the secrets before it stores off.
  f.elements.autoLogin.checked = false;
  await f.save();
  assert.equal(f.storage.get("autoLogin"), true, "off was stored while the secrets stayed");
  assert.equal(f.storage.get("twofa").base, "https://a.example", "the token's address went while the token stayed");
  // Refused only for the token: its address stays with it.
  f.vault.fail = "twofa";
  await f.save();
  assert.equal(f.storage.get("autoLogin"), true);
  assert.equal(f.storage.get("twofa").base, "https://a.example", "the token's address went while the token stayed");
});

test("the page changes nothing before the background grants the lock, on a port named for it", async () => {
  const f = await options({ autoLogin: true, twofa: { base: "https://a.example", id: 1 } }, null, JSON.stringify({ base: "https://a.example", token: "token-a" }));
  assert.equal(f.vault.port, "settings");
  let grant;
  f.vault.onLock = () => new Promise(resolve => { grant = resolve; });
  f.elements.autoLogin.checked = false;
  f.vault.order.length = 0;
  const saving = f.save();
  await settle();
  // An answer for another request is no grant.
  f.vault.answer({ locked: 999 });
  await settle();
  assert.deepEqual(f.vault.order, ["lock"], "changed before the lock was granted");
  grant();
  await saving;
  assert.equal(f.error.textContent, "saved");
});
test("a refused token for the same server keeps its access; a first refused token leaves no address", async () => {
  const f = await options({ autoLogin: true, twofa: { base: "https://a.example", id: 1 } }, null, JSON.stringify({ base: "https://a.example", token: "token-a" }));
  Object.assign(f.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://a.example" },
    twofaToken: { value: "token-new" }, twofaId: { value: "1" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  f.vault.fail = true;
  await f.save();
  assert.deepEqual(f.removed, [], "the stored server lost its access");
  assert.equal(f.storage.get("twofa").base, "https://a.example");
  const g = await options({ autoLogin: false }, null, null);
  Object.assign(g.elements, { autoLogin: { checked: true }, twofaBase: { value: "https://b.example" },
    twofaToken: { value: "token-b" }, twofaId: { value: "2" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  g.vault.fail = true;
  await g.save();
  assert.equal(g.storage.has("twofa"), false, "an address was stored without its token");
  assert.deepEqual(g.removed, ["https://b.example/*"]);
});
test("an identity without an address does not keep the choice from being listed", async () => {
  const element = () => ({ textContent: "", dataset: {}, hidden: false, disabled: false, checked: false, value: "",
    options: [], add(option) { this.options.push(option); }, replaceChildren(...options) { this.options = options; }, addEventListener() {} });
  const ids = Object.fromEntries(["accounts", "enabled", "empty", "choice", "error"].map(id => [id, element()]));
  const view = { key: "disconnected", selected: null, enabled: true, candidates: [{ id: "account1", name: "Uni", host: "mail.test", outside: [], error: null,
    reconfirm: false, identities: [{ id: "id0", email: null }, { id: "id1", email: "test@edu.uni-graz.at" }] }] };
  const browser = { i18n: { getMessage: key => key }, runtime: { onMessage: { addListener() {} }, sendMessage: async () => view } };
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ids[id] ?? null };
  const context = vm.createContext({ browser, document, Option: function (text, value) { this.text = text; this.value = value; }, setInterval: () => 0, console });
  for (const file of ["addon/university.js", "addon/policy.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  await settle();
  assert.equal(ids.accounts.options[1]?.text, "test@edu.uni-graz.at (Uni, mail.test)");
});
test("only the fields of the chosen code source are shown and sent", async () => {
  const f = await options({ otpSource: "local" });
  assert.deepEqual([f.twofaFields.hidden, f.twofaFields.disabled, f.localFields.hidden, f.localFields.disabled], [true, true, false, false]);
  f.elements.otpSource.value = "twofa";
  f.listeners.change?.({ target: f.elements.otpSource });
  assert.deepEqual([f.twofaFields.hidden, f.twofaFields.disabled, f.localFields.hidden, f.localFields.disabled], [false, false, true, true]);
  const fresh = await options();
  assert.deepEqual([fresh.twofaFields.hidden, fresh.localFields.hidden], [false, true], "the stored default source shows the other fields");
});
function chooser(choose) {
  const element = () => ({ textContent: "", dataset: {}, hidden: false, disabled: false, checked: true, value: "",
    options: [], add(option) { this.options.push(option); }, replaceChildren(...options) { this.options = options; }, addEventListener(type, fn) { this.listeners[type] = fn; }, listeners: {} });
  const ids = Object.fromEntries(["accounts", "enabled", "empty", "choice", "error", "chosen"].map(id => [id, element()]));
  let views = 0;
  const view = () => ({ key: "disconnected", selected: "account1", enabled: true, candidates: [{ id: "account1", name: "Uni", host: "mail.test", outside: [], error: null,
    reconfirm: views === 1, identities: [{ id: "id1", email: "test@edu.uni-graz.at" }] }] });
  const browser = { i18n: { getMessage: key => key }, runtime: { onMessage: { addListener() {} }, sendMessage: async message => {
    if (message.action === "choose") return choose(message);
    views++;
    return view();
  } } };
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ids[id] ?? null };
  const context = vm.createContext({ browser, document, Option: function (text, value) { this.text = text; this.value = value; }, setInterval: () => 0, console });
  for (const file of ["addon/university.js", "addon/policy.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  return ids;
}
test("confirming an account says so beside the choice and lists the accounts again", async () => {
  const ids = chooser(async () => ({}));
  await settle();
  ids.accounts.value = "account1";
  await ids.choice.listeners.submit({ preventDefault() {} });
  await settle();
  assert.equal(ids.chosen.textContent, "choice_saved_on");
  assert.equal(ids.accounts.options[1].text, "test@edu.uni-graz.at (Uni, mail.test)", "the list was not read again");
  ids.enabled.checked = false;
  await ids.choice.listeners.submit({ preventDefault() {} });
  await settle();
  assert.equal(ids.chosen.textContent, "choice_saved_off");
});
test("a refused confirmation says so beside the choice", async () => {
  const ids = chooser(async () => { throw new Error("account_missing"); });
  await settle();
  ids.accounts.value = "account1";
  await ids.choice.listeners.submit({ preventDefault() {} });
  await settle();
  assert.equal(ids.chosen.textContent, "setup_error");
});
test("the popup says where the helper comes from when it is missing", async () => {
  const element = () => ({ textContent: "", dataset: {}, hidden: false, disabled: false, checked: false, value: "", addEventListener() {} });
  const ids = Object.fromEntries(["status", "address", "checked", "expires", "error", "primary", "helperHint", "helperWhere"].map(id => [id, element()]));
  let key = "helper_missing";
  const browser = { i18n: { getMessage: name => name }, runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ key, candidates: [] }) } };
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ids[id] ?? null };
  const context = vm.createContext({ browser, document, Option: function () {}, setInterval: () => 0, console });
  for (const file of ["addon/university.js", "addon/policy.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  await settle();
  assert.equal(ids.helperHint.hidden, false);
  assert.equal(ids.helperWhere.textContent, "helper_where");
  key = "disconnected";
  await vm.runInContext("render()", context);
  assert.equal(ids.helperHint.hidden, true);
});
test("the popup says that Thunderbird as a Snap or Flatpak cannot start the helper", async () => {
  const element = () => ({ textContent: "", dataset: {}, hidden: false, disabled: false, checked: false, value: "", addEventListener() {} });
  const ids = Object.fromEntries(["status", "address", "checked", "expires", "error", "primary", "helperHint", "helperWhere"].map(id => [id, element()]));
  let view = { key: "helper_missing", sandbox: "Snap", candidates: [] };
  const browser = { i18n: { getMessage: (name, values) => values ? `${name}:${values.join(",")}` : name }, runtime: { onMessage: { addListener() {} }, sendMessage: async () => view } };
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ids[id] ?? null };
  const context = vm.createContext({ browser, document, Option: function () {}, setInterval: () => 0, console });
  for (const file of ["addon/university.js", "addon/policy.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  await settle();
  assert.deepEqual([ids.helperHint.hidden, ids.helperWhere.textContent], [false, "helper_sandbox:Snap"]);
  // A helper that answers, if older, is told to be updated, wherever Thunderbird runs.
  view = { key: "connected", sandbox: "Snap", outdated: true, candidates: [] };
  await vm.runInContext("render()", context);
  assert.equal(ids.helperWhere.textContent, "helper_outdated");
});
test("the notice on Thunderbird's coming block of Experiments shows only on the release channel, with the entry's state and one button", async () => {
  const element = () => ({ textContent: "", dataset: {}, hidden: false, disabled: false, checked: false, value: "", addEventListener() {} });
  const ids = Object.fromEntries(["status", "address", "checked", "expires", "error", "primary", "helperHint", "helperWhere", "experiments", "experimentsState", "allowButton", "disallowButton"].map(id => [id, element()]));
  let view = { key: "disconnected", allowance: { channel: "release", allowed: false }, candidates: [] };
  const browser = { i18n: { getMessage: (name, values) => values ? `${name}:${values.join(",")}` : name }, runtime: { onMessage: { addListener() {} }, sendMessage: async () => view } };
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ids[id] ?? null };
  const context = vm.createContext({ browser, document, Option: function () {}, setInterval: () => 0, console });
  for (const file of ["addon/university.js", "addon/policy.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  await settle();
  assert.deepEqual([ids.experiments.hidden, ids.experimentsState.textContent, ids.allowButton.hidden, ids.disallowButton.hidden], [false, "experiments_not_entered", false, true]);
  view = { key: "disconnected", allowance: { channel: "release", allowed: true }, candidates: [] };
  await vm.runInContext("render()", context);
  assert.deepEqual([ids.experiments.hidden, ids.experimentsState.textContent, ids.allowButton.hidden, ids.disallowButton.hidden], [false, "experiments_entered", true, false]);
  for (const channel of ["esr", "beta", ""]) {
    view = { key: "disconnected", allowance: { channel, allowed: false }, candidates: [] };
    await vm.runInContext("render()", context);
    assert.equal(ids.experiments.hidden, true, channel);
  }
});
test("the popup names many connections the helper refused, as another program may be at work", async () => {
  const element = () => ({ textContent: "", dataset: {}, hidden: false, disabled: false, checked: false, value: "", addEventListener() {} });
  const ids = Object.fromEntries(["status", "address", "checked", "expires", "error", "primary", "helperHint", "helperWhere"].map(id => [id, element()]));
  let view = { key: "connected", refused: 2, candidates: [] };
  const browser = { i18n: { getMessage: (name, values) => values ? `${name}:${values.join(",")}` : name }, runtime: { onMessage: { addListener() {} }, sendMessage: async () => view } };
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ids[id] ?? null };
  const context = vm.createContext({ browser, document, Option: function () {}, setInterval: () => 0, console });
  for (const file of ["addon/university.js", "addon/policy.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  await settle();
  assert.equal(ids.error.textContent, "");
  view = { key: "connected", refused: 5, candidates: [] };
  await vm.runInContext("render()", context);
  assert.equal(ids.error.textContent, "refused_connections:5");
  // An error of its own comes first.
  view = { key: "error", error: "tunnel_error", refused: 5, candidates: [] };
  await vm.runInContext("render()", context);
  assert.equal(ids.error.textContent, "tunnel_error");
});
test("the popup asks to update a helper older than the add-on, while mail still goes", async () => {
  const element = () => ({ textContent: "", dataset: {}, hidden: false, disabled: false, checked: false, value: "", addEventListener() {} });
  const ids = Object.fromEntries(["status", "address", "checked", "expires", "error", "primary", "helperHint", "helperWhere"].map(id => [id, element()]));
  let view = { key: "connected", outdated: true, candidates: [] };
  const browser = { i18n: { getMessage: name => name }, runtime: { onMessage: { addListener() {} }, sendMessage: async () => view } };
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ids[id] ?? null };
  const context = vm.createContext({ browser, document, Option: function () {}, setInterval: () => 0, console });
  for (const file of ["addon/university.js", "addon/policy.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  await settle();
  assert.equal(ids.status.textContent, "● connected");
  assert.deepEqual([ids.helperHint.hidden, ids.helperWhere.textContent], [false, "helper_outdated"]);
  view = { key: "connected", outdated: false, candidates: [] };
  await vm.runInContext("render()", context);
  assert.equal(ids.helperHint.hidden, true);
});
test("the popup names the \"No proxy for\" entry and keeps the tunnel's own action", async () => {
  const element = () => ({ textContent: "", dataset: {}, hidden: false, disabled: false, checked: false, value: "", addEventListener() {} });
  const ids = Object.fromEntries(["status", "address", "checked", "expires", "error", "primary", "helperHint", "helperWhere"].map(id => [id, element()]));
  let view = { key: "connected", bypass: ".uni-graz.at", candidates: [] };
  const browser = { i18n: { getMessage: (name, values) => values ? `${name}:${values.join(",")}` : name },
    runtime: { onMessage: { addListener() {} }, sendMessage: async () => view } };
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ids[id] ?? null };
  const context = vm.createContext({ browser, document, Option: function () {}, setInterval: () => 0, console });
  for (const file of ["addon/university.js", "addon/policy.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  await settle();
  assert.equal(ids.error.textContent, "bypassed_help:.uni-graz.at");
  assert.ok(!ids.status.textContent.includes(" connected"), `shown as connected: ${ids.status.textContent}`);
  assert.equal(ids.primary.dataset.action, "disconnect", "a running tunnel could not be ended");
  view = { key: "disconnected", bypass: ".uni-graz.at", candidates: [] };
  await vm.runInContext("render()", context);
  assert.equal(ids.primary.dataset.action, "connect");
  assert.equal(ids.primary.disabled, false);
});
test("the popup draws again when the background asks", async () => {
  const element = () => ({ textContent: "", dataset: {}, hidden: false, disabled: false, checked: false, value: "", addEventListener() {} });
  const ids = Object.fromEntries(["status", "address", "checked", "expires", "error", "primary", "helperHint", "helperWhere"].map(id => [id, element()]));
  let view = { key: "connected", bypass: null, candidates: [] }, listener = null;
  const browser = { i18n: { getMessage: (name, values) => values ? `${name}:${values.join(",")}` : name },
    runtime: { onMessage: { addListener: fn => { listener = fn; } }, sendMessage: async () => view } };
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ids[id] ?? null };
  const context = vm.createContext({ browser, document, Option: function () {}, setInterval: () => 0, console });
  for (const file of ["addon/university.js", "addon/policy.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  await settle();
  assert.equal(ids.error.textContent, "");
  view = { key: "connected", bypass: "mail.test", candidates: [] };
  listener?.({ action: "render" });
  await settle();
  assert.equal(ids.error.textContent, "bypassed_help:mail.test", "the popup did not draw again when asked");
});
test("the secret of the source not chosen is neither stored nor sent", async () => {
  const local = await options({ autoLogin: true, otpSource: "twofa" }, null, null);
  Object.assign(local.elements, { autoLogin: { checked: true }, otpSource: { value: "local" }, otpSecret: { value: "JBSWY3DPEHPK3PXP" },
    twofaBase: { value: "https://2fa.example" }, twofaToken: { value: "token-not-chosen" }, twofaId: { value: "3" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  await local.save();
  assert.equal(local.vault.twofa, null, "the 2FAuth token was stored");
  assert.deepEqual(local.requested, [], "access to the 2FAuth server was asked for");
  const twofa = await options({ autoLogin: true, otpSource: "local" }, null, null);
  Object.assign(twofa.elements, { autoLogin: { checked: true }, otpSource: { value: "twofa" }, otpSecret: { value: "JBSWY3DPEHPK3PXP" },
    twofaBase: { value: "https://2fa.example" }, twofaToken: { value: "token" }, twofaId: { value: "3" }, trustDevice: { value: "no" }, autoConsent: { checked: true } });
  await twofa.save();
  assert.equal(twofa.vault.totp, null, "the secret for computed codes was stored");
  assert.equal(JSON.parse(twofa.vault.twofa).base, "https://2fa.example");
});
test("the popup offers disconnecting whenever the own tunnel runs, whatever the state", async () => {
  const element = () => ({ textContent: "", dataset: {}, hidden: false, disabled: false, checked: false, value: "", addEventListener() {} });
  const ids = Object.fromEntries(["status", "address", "checked", "expires", "error", "primary", "helperHint", "helperWhere"].map(id => [id, element()]));
  let view = { key: "error", error: "tunnel_error", running: true, candidates: [] };
  const browser = { i18n: { getMessage: name => name }, runtime: { onMessage: { addListener() {} }, sendMessage: async () => view } };
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ids[id] ?? null };
  const context = vm.createContext({ browser, document, Option: function () {}, setInterval: () => 0, console });
  for (const file of ["addon/university.js", "addon/policy.js", "addon/ui.js"]) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  await settle();
  for (const [key, running, action, disabled] of [["error", true, "disconnect", false], ["reconfirm", true, "disconnect", false], ["reconfirm", false, "connect", true], ["error", false, "connect", false]]) {
    view = { key, running, candidates: [] };
    await vm.runInContext("render()", context);
    assert.deepEqual([ids.primary.dataset.action, ids.primary.disabled], [action, disabled], `${key}, running ${running}`);
  }
});
test("the notice of a held message names a proxy exception as the cause and then offers no connecting", async () => {
  for (const bypass of [null, "mail.test"]) {
    const reason = { textContent: "" }, connect = { hidden: false };
    const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ({ reason, connect })[id] || null };
    const browser = { i18n: { getMessage: (key, values) => (values ? `${key}:${values.join()}` : key) },
      runtime: { sendMessage: async () => ({ candidates: [], bypass, key: "connected" }), onMessage: { addListener() {} } } };
    const context = vm.createContext({ browser, document, URL, URLSearchParams, Number, String, JSON, setInterval, console });
    vm.runInContext(fs.readFileSync("addon/ui.js", "utf8"), context, { filename: "addon/ui.js" });
    await settle();
    assert.deepEqual([reason.textContent, connect.hidden], bypass ? ["bypassed_help:mail.test", true] : ["blocked", false]);
  }
});
test("the notice of a held message has the elements it fills and draws again when the warning comes or goes", async () => {
  const html = fs.readFileSync("addon/blocked.html", "utf8");
  assert.match(html, /<p id="reason"/);
  assert.match(html, /<button id="connect"/);
  const reason = { textContent: "" }, connect = { hidden: false };
  let bypass = "mail.test", listener = null;
  const document = { documentElement: {}, querySelectorAll: () => [], getElementById: id => ({ reason, connect })[id] || null };
  const browser = { i18n: { getMessage: (key, values) => (values ? `${key}:${values.join()}` : key) },
    runtime: { sendMessage: async () => ({ candidates: [], bypass, key: "connected" }), onMessage: { addListener: fn => { listener = fn; } } } };
  const context = vm.createContext({ browser, document, URL, URLSearchParams, Number, String, JSON, setInterval, console });
  vm.runInContext(fs.readFileSync("addon/ui.js", "utf8"), context, { filename: "addon/ui.js" });
  await settle();
  assert.deepEqual([reason.textContent, connect.hidden], ["bypassed_help:mail.test", true]);
  assert.equal(typeof listener, "function", "the notice does not listen for a new drawing");
  bypass = null;
  listener({ action: "render" });
  await settle();
  assert.deepEqual([reason.textContent, connect.hidden], ["blocked", false]);
});
