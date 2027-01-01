// SPDX-License-Identifier: MPL-2.0
"use strict";
var { ExtensionCommon } = ChromeUtils.importESModule("resource://gre/modules/ExtensionCommon.sys.mjs");
var { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
var { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
var { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");

const ALLOWED_EXPERIMENTS = "extensions.experiments.allowed";
const INSTALLER_MARK = " // UniBird: install.py --allow-experiment";
async function withdrawInstallerLine() {
  const file = PathUtils.join(Services.dirsvc.get("ProfD", Ci.nsIFile).path, "user.js");
  if (!await IOUtils.exists(file)) return;
  const lines = (await IOUtils.readUTF8(file)).split(/(?<=\n)/);
  const kept = lines.filter(line => !line.trimEnd().endsWith(INSTALLER_MARK));
  if (kept.length !== lines.length) await IOUtils.writeUTF8(file, kept.join(""));
}
const allowedExperiments = (branch = Services.prefs) => branch.getStringPref(ALLOWED_EXPERIMENTS, "").split(",").map(id => id.trim()).filter(Boolean);
const PREF = "extensions.unibird.mapping";
const pps = Cc["@mozilla.org/network/protocol-proxy-service;1"].getService(Ci.nsIProtocolProxyService);
let mapping = null;
let activePort = 0;
let portRevision = 0;
let filter = null;
let pending = false;
let queued = false;
// A check that failed, by a throw or a read it caught; set only there, so a notification during
// a working check is no failure.
let failed = false;
// A check that could not be queued: the filter checks before every decision until one is.
let undispatched = false;
// A save that has not fully gone through: the next check stores the mapping again.
let unsaved = false;
let deadSocket = null;
let deadPort = 9;
let university;
let policy;
// Experiments learn only whether the application shuts down, not whether the add-on is
// removed or updated; the add-on manager tells both before this version shuts down.
let removal = null;

// Secrets of the automatic sign-in, each under its own entry of the password store:
// "totp" (the secret for computed codes) and "twofa" (the 2FAuth access token).
// Each has its own realm, so it can be counted without decrypting anything.
const SECRET_ORIGIN = "chrome://unibird";
const secretRealm = name => `UniBird ${name}`;

function secretLogins(name) {
  return Services.logins.searchLoginsAsync({ origin: SECRET_ORIGIN, httpRealm: secretRealm(name) });
}

// Thunderbird 162 removes logins asynchronously only; 140 ESR synchronously only.
async function removeSecretLogins(name) {
  for (const login of await secretLogins(name)) {
    if (Services.logins.removeLoginAsync) await Services.logins.removeLoginAsync(login);
    else Services.logins.removeLogin(login);
  }
}

// The route is the helper's Unix socket, or the port on 127.0.0.1 of a helper before it; none is the dead port.
function proxy(route) {
  return typeof route === "string" ? pps.newProxyInfo("socks", `file://${route}`, 0, "", "",
    Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST, 0, null) : pps.newProxyInfo("socks", "127.0.0.1", route || deadPort, "", "",
    Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST, 0, null);
}

function save() {
  unsaved = true;
  Services.prefs.setStringPref(PREF, JSON.stringify(mapping));
  Services.prefs.savePrefFile(null);
  unsaved = false;
}

// Thunderbird's "No proxy for" list overrides every filter: an entry that covers an endpoint of the
// mapping sends it direct. Named, never changed; a list that cannot be read counts as covering.
const NO_PROXY = "network.proxy.no_proxies_on";
function bypassEntry() {
  if (!mapping?.enabled) return null;
  // Connections that could not be closed after a change of the list: no recovery until they are.
  if (closePending) return NO_PROXY;
  let list;
  try { list = Services.prefs.getStringPref(NO_PROXY, ""); } catch (_) { return NO_PROXY; }
  for (const rule of mapping.rules) {
    const entry = policy.bypassedBy(list, rule.host, rule.port);
    if (entry) return entry;
  }
  return null;
}
// Closed at every change of the list while the mapping is on: when an entry comes, and when it
// goes, so a connection opened direct meanwhile does not stay. By host name, whatever the port:
// another account on the same server loses its connections too, the safe side. A close that
// fails is done again at the next check. The background is told at once.
const bypassListeners = new Set();
let closePending = false;
function tellBypass() {
  for (const fire of bypassListeners) fire.async();
}
const proxyListObserver = { observe() {
  try {
    if (mapping?.enabled) {
      closePending = true;
      closeIncoming();
      closePending = false;
    }
  } finally {
    if (closePending) {
      pending = true;
      if (!queued || undispatched) queueCheck();
    }
    tellBypass();
  }
} };

// Connections that could not be closed after a change of the "No proxy for" list, tried again.
function closeAgain() {
  if (!closePending) return;
  closeIncoming();
  closePending = false;
  tellBypass();
}

function closeIncoming() {
  if (!mapping) return;
  for (const server of MailServices.accounts.allServers) {
    if (mapping.rules.some(rule => rule.host === (server.hostName ?? server.hostname ?? "").toLowerCase())) {
      server.closeCachedConnections();
    }
  }
}

// The guard is written back only to the account it was taken from, whatever its user or host
// became. Thunderbird never hands out a removed account's key again, a removed server's key
// after a restart.
const holder = key => [...MailServices.accounts.accounts].find(account => account.incomingServer?.key === key)?.key;
function ownServer(name) {
  const key = name.split(".")[2];
  const account = holder(key);
  return Boolean(account) && mapping?.servers?.[key] === account;
}

function restore() {
  if (!mapping?.guard) return;
  for (const [name, value] of Object.entries(mapping.guard)) {
    if (!ownServer(name)) continue;
    if (value === null) Services.prefs.clearUserPref(name);
    else Services.prefs.setBoolPref(name, value);
  }
}

function protect(server) {
  const guard = {};
  for (const suffix of ["login_at_startup", "check_new_mail"]) {
    const name = `mail.server.${server.key}.${suffix}`;
    guard[name] = Services.prefs.prefHasUserValue(name) ? Services.prefs.getBoolPref(name) : null;
    Services.prefs.setBoolPref(name, false);
  }
  return guard;
}

// The confirmed account keeps being followed whatever changes: its server, its identities or
// its outgoing servers, so a changed endpoint is blocked at once. Only choosing an account needs
// a university mail server and a university identity. Every endpoint that can be read is
// returned; anything missing, invalid or failing is reported as error beside them, so the known
// ones stay protected.
function accountRules(accountId, confirmed = false) {
  const account = MailServices.accounts.getAccount(accountId);
  // The expected cases are named; any other failure of a read is no answer and goes up.
  if (!account || !account.incomingServer || account.incomingServer.type !== "imap") throw new Error("account_missing");
  const incoming = account.incomingServer;
  const host = (incoming.hostName ?? incoming.hostname ?? "").toLowerCase();
  const identities = [...account.identities].filter(identity => policy.isUniversity(identity.email || "", university.domain));
  if (!confirmed && (!identities.length || !university.mailHosts.includes(host))) throw new Error("account_missing");
  // tls: implicit TLS, for the probe; socket: the full setting (none, STARTTLS, TLS), for comparing.
  const rules = [{ host, port: incoming.port, tls: incoming.socketType === 3, socket: incoming.socketType }];
  // A confirmed account whose server moved off the list stays blocked; it can only be switched off.
  let error = !identities.length ? "account_missing" : university.mailHosts.includes(host) ? null : "host_outside";
  // Outgoing servers off the university list are no university endpoint: neither tunnelled
  // nor blocked. The choice names those of university identities. Every identity's outgoing
  // server on the list gets a rule, whatever its sender address.
  const outside = [];
  const direct = [];
  const tunnelled = [];
  for (const identity of account.identities) {
    const own = identities.includes(identity);
    let smtp = null;
    try {
      smtp = MailServices.outgoingServer.getServerByIdentity(identity)?.QueryInterface(Ci.nsISmtpServer);
    } catch (failure) {
      // Not an SMTP server; any other failure is no answer.
      if (failure?.result !== Cr.NS_ERROR_NO_INTERFACE) throw failure;
    }
    if (!smtp) {
      if (own) error = "smtp_missing";
      continue;
    }
    const name = (smtp.hostname ?? "").toLowerCase();
    if (!university.mailHosts.includes(name)) {
      if (own && !outside.includes(name)) outside.push(name);
      if (own) direct.push(identity.key);
      continue;
    }
    rules.push({ host: name, port: smtp.port || (smtp.socketType === 3 ? 465 : 587),
      tls: smtp.socketType === 3, socket: smtp.socketType });
    tunnelled.push(identity.key);
  }
  const valid = rules.filter(validRule);
  if (valid.length !== rules.length) error = "invalid_server";
  return { incoming, rules: unique(valid), error, outside, direct, tunnelled };
}

function validRule(rule) {
  return typeof rule?.host === "string" && rule.host !== "" && Number.isInteger(rule.port) && rule.port >= 1 && rule.port <= 65535;
}

// An endpoint is its host, port and connection security; several identities may share one.
// A rule stored before the full setting was recorded is compared by its implicit TLS.
const sameRule = (rule, other) => rule.host === other.host && rule.port === other.port &&
  (rule.socket === undefined || other.socket === undefined ? rule.tls === other.tls : rule.socket === other.socket);
const unique = rules => rules.filter((rule, index) => rules.findIndex(other => sameRule(rule, other)) === index);

// A stored mapping is used only in its exact shape; anything else counts as none.
function readMapping() {
  let value;
  try {
    value = JSON.parse(Services.prefs.getStringPref(PREF, "null"));
  } catch (_) {
    return null;
  }
  const guard = value?.guard ?? {};
  const servers = value?.servers ?? {};
  // A mapping stored without the field counts as nothing to confirm again.
  const reconfirm = value?.reconfirm ?? false;
  const shaped = value !== null && typeof value === "object" && Array.isArray(value.rules) && value.rules.every(validRule) &&
    (value.accountId === null || typeof value.accountId === "string") && typeof value.enabled === "boolean" &&
    typeof reconfirm === "boolean" &&
    typeof guard === "object" && guard !== null && Object.values(guard).every(item => item === null || typeof item === "boolean") &&
    typeof servers === "object" && servers !== null && Object.values(servers).every(item => typeof item === "string");
  return shaped ? { ...value, guard, servers, reconfirm } : null;
}

function validateMapping() {
  if (!mapping?.accountId) return false;
  try {
    const current = accountRules(mapping.accountId, true);
    // The confirmation covers the endpoints the account had then. One it no longer uses stays
    // covered; one it gains is blocked, and stays so across restarts, until it is confirmed again.
    // A rule stored without the full connection security takes it from its endpoint now.
    let filled = false;
    for (const rule of mapping.rules.filter(item => item.socket === undefined)) {
      const match = current.rules.find(other => sameRule(rule, other));
      if (match) { rule.socket = match.socket; filled = true; }
    }
    if (filled) save();
    const added = current.rules.filter(rule => !mapping.rules.some(other => sameRule(rule, other)));
    if (added.length) {
      // Marked first: until closing and saving went through, the next check does both again.
      unsaved = true;
      mapping.rules = [...mapping.rules, ...added];
      mapping.reconfirm = true;
      activePort = 0;
      portRevision++;
      // Closed first: a save that fails leaves no connection open.
      closeIncoming();
      save();
      return false;
    }
    if (current.error || mapping.reconfirm) {
      activePort = 0;
      portRevision++;
      return false;
    }
    return true;
  } catch (error) {
    // An account that is gone is expected; any other failure leaves the check pending.
    if (error?.message !== "account_missing") pending = failed = true;
    activePort = 0;
    portRevision++;
    return false;
  }
}

function protectCandidates(starting = false) {
  // A confirmed account that no longer exists protects nothing, and its "off" counts no more:
  // the candidates are blocked again.
  // Its mapping changes in validateMapping; closing and saving that did not go through are
  // done again here.
  if (mapping?.accountId && MailServices.accounts.getAccount(mapping.accountId)) {
    if (unsaved) {
      closeIncoming();
      save();
    }
    return;
  }
  const rules = [...(mapping?.rules || [])];
  const found = [];
  for (const account of MailServices.accounts.accounts) {
    try {
      found.push({ ...accountRules(account.key), account: account.key });
    } catch (error) {
      // Not a university IMAP account; any other failure leaves the check pending.
      if (error?.message !== "account_missing") pending = failed = true;
    }
  }
  // Guard entries are kept only for servers still found. A server that is no longer one gets
  // its values back, if it is the server they came from and the switched-off value is still there.
  const keys = found.map(current => `mail.server.${current.incoming.key}.`);
  const guard = {};
  const servers = {};
  for (const [name, value] of Object.entries(mapping?.guard || {})) {
    // A key that another server holds now is guarded afresh below.
    if (keys.some(key => name.startsWith(key)) && ownServer(name)) {
      guard[name] = value;
      const key = name.split(".")[2];
      if (mapping.servers?.[key]) servers[key] = mapping.servers[key];
    } else if (ownServer(name) && Services.prefs.prefHasUserValue(name) && Services.prefs.getBoolPref(name) === false) {
      if (value === null) Services.prefs.clearUserPref(name);
      else Services.prefs.setBoolPref(name, value);
    }
  }
  for (const current of found) {
    rules.push(...current.rules);
    if (!Object.hasOwn(guard, `mail.server.${current.incoming.key}.login_at_startup`)) {
      Object.assign(guard, protect(current.incoming));
      servers[current.incoming.key] = current.account;
    }
  }
  // A stored mapping is replaced even without rules, so its dropped guard entries are gone.
  const next = { accountId: null, enabled: true, guard, servers, reconfirm: false, rules: unique(rules) };
  // Only a changed mapping, or one whose save did not go through, is stored, and its connections
  // closed first: a save that fails leaves none open. At start they are closed in any case:
  // Thunderbird may have opened one before the add-on started.
  if (rules.length || mapping) {
    const changed = unsaved || JSON.stringify(next) !== JSON.stringify(mapping);
    // Marked before anything is published: until closing and saving went through, the next check
    // does both again.
    if (changed) unsaved = true;
    mapping = next;
    if (changed || starting) closeIncoming();
    if (changed) save();
  }
}

// The pending check: the flag goes first, so a change reported meanwhile is not lost, and
// comes back if the check fails.
function check() {
  pending = false;
  failed = false;
  try {
    closeAgain();
    protectCandidates();
    validateMapping();
  } catch (error) {
    pending = true;
    failed = true;
    throw error;
  }
}
// A check that cannot be queued stays queued for the filter, which then checks before every
// decision and tries to queue it again.
function queueCheck() {
  queued = true;
  try {
    Services.tm.dispatchToMainThread(() => {
      queued = false;
      // Not after shutdown: a removal has just cleared the mapping. Always otherwise: the filter
      // may have checked before Thunderbird held the change.
      try {
        if (filter) check();
      } catch (_) { /* The flag stands: the filter checks before its next decision. */ }
    });
    undispatched = false;
  } catch (_) {
    undispatched = true;
  }
}

const preferenceObserver = {
  observe(_subject, _topic, name) {
    // mail.smtp.defaultserver: the outgoing server of an identity without its own;
    // mail.accountmanager.accounts and mail.smtpservers: accounts and outgoing servers added or removed.
    if (/\.(hostname|port|socketType|try_ssl|smtpServer|identities|server|useremail|defaultserver|accounts|smtpservers|type)$/.test(name)) {
      // Thunderbird writes some prefs before it holds the change (an account's identities):
      // checked now, by the filter before its next decision, and right after. The flag stands
      // before anything can fail, and this check leaves it, as the change may not be held yet.
      pending = true;
      if (!queued || undispatched) queueCheck();
      protectCandidates();
      validateMapping();
    }
  },
};

// Thunderbird writes an account's server pref before the account holds the server, so a new
// account is not yet seen from the pref observer; it is seen once its server is loaded.
const serverListener = {
  QueryInterface: ChromeUtils.generateQI(["nsIIncomingServerListener"]),
  onServerLoaded() {
    pending = true;
    if (!queued || undispatched) queueCheck();
    protectCandidates();
    validateMapping();
  },
  onServerUnloaded() {},
  onServerChanged() {},
};

// Between the end of a version that is being updated and the start of the new one no filter of
// the add-on stands. The old version leaves a hold behind that keeps the mapped endpoints on the
// dead port until the new version tells it has registered its filter. Contract across versions:
// every version announces its filter on this topic, and a hold ends at the first announcement.
const FILTER_TOPIC = "unibird-filter-registered";
// A version that never starts must not block university mail until Thunderbird restarts: after
// this time the hold ends as if the add-on were gone. A new version normally starts within a
// second of the old one's end.
const HOLD_LIMIT = 120000;

// The Experiment it comes from is unloaded meanwhile: the services, the clock and the topic are
// taken here, once, and the filter uses only these and plain data.
function hold(id, rules, socket, port) {
  const service = pps, io = Services.io, observers = Services.obs, manager = AddonManager, topic = FILTER_TOPIC;
  const resolves = Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST;
  // A monotonic clock, so a time jump does not end the hold early: ChromeUtils.now() in
  // Thunderbird 153 and later, Cu.now() in 140; the wall clock if neither exists.
  const now = typeof ChromeUtils.now === "function" ? ChromeUtils.now.bind(ChromeUtils) : typeof Cu.now === "function" ? Cu.now.bind(Cu) : Date.now.bind(Date);
  const deadline = now() + HOLD_LIMIT;
  const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
  let held = true;
  // Ended because the new filter stands: a decision that still reaches this filter, from a chain
  // begun before, keeps mapped endpoints closed; only the limit or a removal lets them through.
  let open = false;
  const blocked = () => service.newProxyInfo("socks", "127.0.0.1", port, "", "", resolves, 0, null);
  const fallback = blocked();
  // Ended by the announcement, the dead port stays bound until the limit, for decisions of a chain
  // begun before; ended otherwise, it is closed at once.
  const release = (passing = true) => {
    const steps = held ? [() => service.unregisterChannelFilter(holdFilter), () => observers.removeObserver(observer, topic),
      () => manager.removeAddonListener(listener)] : [];
    held = false;
    if (passing) {
      open = true;
      steps.push(() => socket.close(), () => timer.cancel());
    }
    for (const step of steps) {
      try { step(); } catch (_) { /* Released as far as it goes. */ }
    }
  };
  const observer = { observe: () => release(false) };
  // Removed or switched off meanwhile: without the add-on, mail goes direct.
  const listener = { onUninstalling(addon) { if (addon.id === id) release(); }, onDisabling(addon) { if (addon.id === id) release(); } };
  const holdFilter = {
    QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyChannelFilter"]),
    applyFilter(channel, supplied, callback) {
      let result = supplied;
      try {
        if (held && now() >= deadline) release();
        if (!open) {
          const uri = channel.URI;
          const host = uri.asciiHost.toLowerCase();
          const endpoint = uri.port === -1 ? io.getProtocolHandler(uri.scheme).defaultPort : uri.port;
          if (rules.some(([ruleHost, rulePort]) => ruleHost === host && rulePort === endpoint)) result = blocked();
        }
      } catch (_) {
        // As the add-on's own filter: a mapped or unreadable host stays blocked.
        try {
          let host = null;
          try { host = channel.URI.asciiHost.toLowerCase(); } catch (_unknown) { /* Unknown host. */ }
          if (!open && (host === null || rules.some(([ruleHost]) => ruleHost === host))) result = fallback;
        } catch (_failed) {
          result = fallback;
        }
      }
      callback.onProxyFilterResult(result);
    },
  };
  observers.addObserver(observer, topic);
  manager.addAddonListener(listener);
  timer.initWithCallback({ notify: () => release() }, HOLD_LIMIT, Ci.nsITimer.TYPE_ONE_SHOT);
  // Last, so a failure before leaves no filter behind.
  service.registerChannelFilter(holdFilter, 0xffffffff);
}

function register() {
  if (filter) return;
  // The dead port stays bound by the add-on for its lifetime, so no other local process
  // can listen there; every connection is taken and closed at once.
  deadSocket = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  deadSocket.init(-1, true, -1);
  deadSocket.asyncListen({
    onSocketAccepted(_server, transport) { transport.close(Cr.NS_OK); },
    onStopListening() {},
  });
  deadPort = deadSocket.port;
  filter = {
    QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyChannelFilter"]),
    applyFilter(channel, supplied, callback) {
      let result = supplied;
      try {
        const uri = channel.URI;
        const port = uri.port === -1 ? Services.io.getProtocolHandler(uri.scheme).defaultPort : uri.port;
        // Thunderbird writes an added identity's or account's prefs before it holds the change: a
        // check left pending by such a pref runs here first, once, so nothing is decided on the
        // state before it. If it fails, university hosts are blocked.
        // While a check is queued, before every decision: Thunderbird may hold the change only now.
        if (pending || queued) {
          if (undispatched) queueCheck();
          // A change told of during the check may not be in what it read: checked once more. Still
          // unsettled after that, or failed, university hosts stay blocked. A told change may be
          // held only after the reads: while the check queued after it has not run, across
          // decisions, a university endpoint that no rule covers waits. Normally that is one turn
          // of the main thread; while queuing fails, until it works again.
          let unsettled = false;
          try {
            check();
            if (pending) {
              check();
              unsettled = pending;
            }
          } catch (_) { /* Marked as failed. */ }
          if (failed || unsettled || (queued && !policy.matches(mapping?.rules || [], uri.asciiHost, port))) {
            const host = uri.asciiHost.toLowerCase();
            // Also the confirmed account's server under the name it has now, which a told rename
            // may have given it only after the reads; one that cannot be read counts as this host.
            let renamed = false;
            if (mapping?.enabled && mapping.accountId) {
              try {
                const server = MailServices.accounts.getAccount(mapping.accountId)?.incomingServer;
                renamed = Boolean(server) && (server.hostName ?? server.hostname ?? "").toLowerCase() === host;
              } catch (_) { renamed = true; }
            }
            if (renamed || university.mailHosts.includes(host)) throw new Error("check_pending");
          }
        }
        if (mapping?.enabled && policy.matches(mapping.rules, uri.asciiHost, port)) {
          result = proxy(activePort);
        }
      } catch (error) {
        // Fail closed for a host held above, the mapped host, and any channel whose host cannot be
        // read; this branch itself cannot fail open.
        try {
          let host = null;
          try { host = channel.URI.asciiHost.toLowerCase(); } catch (_unknown) { /* Unknown host. */ }
          result = error?.message === "check_pending" || host === null || university.mailHosts.includes(host) || (mapping?.enabled && mapping.rules.some(rule => rule.host === host)) ? proxy(0) : supplied;
        } catch (_failed) {
          result = proxy(0);
        }
      }
      callback.onProxyFilterResult(result);
    },
  };
  pps.registerChannelFilter(filter, 0xffffffff);
  Services.obs.notifyObservers(null, FILTER_TOPIC);
}

function probe(rule, port) {
  return new Promise(resolve => {
    let input, transport;
    const finish = success => {
      clearTimeout(timer);
      try { input?.close(); transport?.close(Cr.NS_OK); } catch (_) { /* Already closed. */ }
      resolve(success);
    };
    const timer = setTimeout(() => finish(false), 4000);
    try {
      const service = Cc["@mozilla.org/network/socket-transport-service;1"].getService(Ci.nsISocketTransportService);
      transport = service.createTransport(rule.tls ? ["ssl"] : [], rule.host, rule.port, proxy(port), null);
      input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
      const reader = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(Ci.nsIScriptableInputStream);
      reader.init(input);
      // Only the mail server's IMAP greeting counts, not any byte from whatever listens on the
      // port. It may arrive in parts: it is decided on its complete first line, which must start
      // with it. The end of the stream before that, or 512 bytes without a line end, is none.
      let greeting = "";
      const wait = () => input.asyncWait({ onInputStreamReady() {
        try {
          const available = input.available();
          if (!available) { finish(false); return; }
          greeting += reader.read(Math.min(available, 512 - greeting.length));
          if (greeting.includes("\n")) finish(/^\* (OK|PREAUTH)\b/i.test(greeting));
          else if (greeting.length >= 512) finish(false);
          else wait();
        } catch (_) { finish(false); }
      } }, 0, 0, Services.tm.currentThread);
      wait();
    } catch (_) { finish(false); }
  });
}

var unibird = class extends ExtensionCommon.ExtensionAPI {
  onStartup() {
    university = UNIVERSITY;
    policy = Policy;
    // The filter stands first; a stored mapping that cannot be read counts as none, so all
    // university accounts are blocked again until one is confirmed.
    register();
    mapping = readMapping();
    // A guard stored before its accounts were recorded: the confirmed account's own server is
    // known as long as the account exists. Others cannot be told from a later account's.
    const confirmed = mapping?.accountId && MailServices.accounts.getAccount(mapping.accountId)?.incomingServer;
    const own = confirmed && `mail.server.${confirmed.key}.`;
    let recorded = false;
    if (own && mapping.servers[confirmed.key] !== mapping.accountId && Object.keys(mapping.guard).some(name => name.startsWith(own))) {
      mapping.servers[confirmed.key] = mapping.accountId;
      recorded = true;
    }
    // Entries recorded with type, user and host (an earlier format) belong to the account whose
    // server still matches them.
    for (const [key, value] of Object.entries(mapping?.servers || {})) {
      const server = holder(key) && MailServices.accounts.getAccount(holder(key)).incomingServer;
      if (server && value === `${server.type}://${server.username}@${(server.hostName ?? server.hostname ?? "").toLowerCase()}`) {
        mapping.servers[key] = holder(key);
        recorded = true;
      }
    }
    if (recorded) save();
    // Thunderbird may have opened connections while the add-on was off; they would go on direct.
    // A close that fails is owed: the start goes on, and the next check or inspection closes.
    try {
      protectCandidates(true);
      if (mapping?.enabled) closeIncoming();
    } catch (_) {
      pending = failed = closePending = true;
    }
    Services.prefs.addObserver(NO_PROXY, proxyListObserver);
    Services.prefs.addObserver("mail.", preferenceObserver);
    MailServices.accounts.addIncomingServerListener(serverListener);
    const id = this.extension.id;
    // Installs of this add-on still running: one that ends does not clear another.
    removal = { uninstalling: false, disabling: false, updating: 0,
      onInstalling(addon) { if (addon.id === id) removal.updating++; },
      // An install that did not replace this version (a location without precedence) is over;
      // on a real update this version has shut down before.
      onInstalled(addon) { if (addon.id === id) removal.updating = Math.max(0, removal.updating - 1); },
      onUninstalling(addon) { if (addon.id === id) removal.uninstalling = true; },
      // Disabled while an update runs: mail goes direct as on any disabling, so no hold.
      onDisabling(addon) { if (addon.id === id) removal.disabling = true; },
      // Also a failed update ends with this.
      onOperationCancelled(addon) {
        if (addon.id !== id) return;
        removal.uninstalling = false;
        removal.updating = Math.max(0, removal.updating - 1);
      } };
    AddonManager.addAddonListener(removal);
    if (mapping?.enabled) {
      validateMapping();
      for (const name of Object.keys(mapping.guard || {})) Services.prefs.setBoolPref(name, false);
    }
  }
  onShutdown(isAppShutdown) {
    Services.prefs.removeObserver("mail.", preferenceObserver);
    Services.prefs.removeObserver(NO_PROXY, proxyListObserver);
    MailServices.accounts.removeIncomingServerListener(serverListener);
    activePort = 0;
    portRevision++;
    closeIncoming();
    if (filter) pps.unregisterChannelFilter(filter);
    filter = null;
    // An update, also "Update Now": the old filter's place is held until the new one stands.
    // Not when Thunderbird quits, nor on disabling or removal, where mail goes direct.
    let held = false;
    const leaving = removal?.uninstalling || removal?.disabling;
    if (!isAppShutdown && removal?.updating && !leaving && mapping?.enabled && deadSocket) {
      try {
        hold(this.extension.id, mapping.rules.map(rule => [rule.host, rule.port]), deadSocket, deadPort);
        held = true;
      } catch (error) {
        // Then as without the hold; the error console tells why.
        try { Services.console.logStringMessage(`UniBird: the update hold could not be set: ${error}`); } catch (_) { /* Nothing more to do. */ }
      }
    }
    pending = false;
    queued = false;
    failed = false;
    undispatched = false;
    unsaved = false;
    closePending = false;
    // A hold keeps the dead port bound and closes it at its end.
    if (!held) deadSocket?.close();
    deadSocket = null;
    // On an update the guard stays on, so Thunderbird does not fetch mail directly in the
    // gap before the new version has registered its filter; the new version keeps it. A removal or
    // disabling while an update runs restores it.
    if (!isAppShutdown && (!removal?.updating || leaving)) restore();
    // Experiment scripts are cached; a new version must not run the old code.
    if (!isAppShutdown) Services.obs.notifyObservers(null, "startupcache-invalidate");
    // A start that failed early left no listener.
    if (removal) AddonManager.removeAddonListener(removal);
    if (removal?.uninstalling) {
      Services.prefs.clearUserPref(PREF);
      Services.prefs.savePrefFile(null);
      // The secrets of the automatic sign-in go with the add-on.
      for (const name of ["totp", "twofa"]) removeSecretLogins(name).catch(() => {});
    }
    removal = null;
  }
  getAPI(context) {
    const own = this.extension.id;
    return { unibird: {
      onBypassChanged: new ExtensionCommon.EventManager({ context, name: "unibird.onBypassChanged", register: fire => {
        bypassListeners.add(fire);
        return () => { bypassListeners.delete(fire); };
      } }).api(),
      // University accounts: IMAP on a university mail server with a university identity.
      async candidates() {
        const list = [];
        for (const account of MailServices.accounts.accounts) {
          try {
            // The confirmed account stays listed after its server moved, so it can be switched
            // off or confirmed again.
            const confirmed = account.key === mapping?.accountId;
            const { incoming, error, outside, direct, tunnelled } = accountRules(account.key, confirmed);
            // A configuration error hides a new candidate; the confirmed account stays, to be switched off.
            if (error && !confirmed) continue;
            // reconfirm: the confirmed account gained an endpoint and is blocked until confirmed again;
            // offered only where confirming works and applies (no error, switched on).
            list.push({ id: account.key, name: incoming.prettyName, host: (incoming.hostName ?? incoming.hostname ?? "").toLowerCase(), outside, error,
              reconfirm: confirmed && mapping.reconfirm && !error && mapping.enabled,
              // direct: a university identity sending through an outgoing server off the list.
              // tunnelled: sends through an outgoing server on the list, so through the tunnel.
              identities: [...account.identities].map(identity => ({ id: identity.key, email: identity.email || "", direct: direct.includes(identity.key),
                tunnelled: tunnelled.includes(identity.key) })) });
          } catch (_) { /* Not a university account. */ }
        }
        return list;
      },
      async inspect() {
        // A close still failing keeps the warning; the filter blocks meanwhile.
        try { closeAgain(); } catch (_) { /* Tried again at the next check or inspection. */ }
        return { mapping, valid: validateMapping(), bypass: bypassEntry() };
      },
      async choose(accountId, enabled) {
        const { incoming, rules, error } = accountRules(accountId, accountId === mapping?.accountId);
        if (error && enabled) throw new Error(error);
        activePort = 0;
        portRevision++;
        closeIncoming();
        restore();
        mapping = { accountId, rules, enabled, guard: enabled ? protect(incoming) : {},
          servers: enabled ? { [incoming.key]: accountId } : {}, reconfirm: false };
        save();
        closeIncoming();
      },
      async setPort(port) {
        const revision = ++portRevision;
        if (port !== activePort) activePort = 0;
        if (port && (!mapping?.enabled || !validateMapping())) return false;
        if (port && !await probe(mapping.rules[0], port)) {
          if (revision !== portRevision) return false;
          activePort = 0;
          closeIncoming();
          return false;
        }
        if (revision !== portRevision) return false;
        activePort = port;
        if (!port) closeIncoming();
        return Boolean(port);
      },
      // Optional automatic sign-in only: the stored password of the confirmed account.
      async password() {
        if (!mapping?.enabled || !validateMapping()) return null;
        const server = MailServices.accounts.getAccount(mapping.accountId).incomingServer;
        const origin = `${server.type}://${server.hostName ?? server.hostname}`;
        const logins = await Services.logins.searchLoginsAsync({ origin, httpRealm: origin });
        return logins.find(login => login.username === server.username)?.password || null;
      },
      // Secrets live only in the password store; never in prefs or extension storage.
      async setSecret(name, value) {
        await removeSecretLogins(name);
        const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
        login.init(SECRET_ORIGIN, null, secretRealm(name), name, value, "", "");
        await Services.logins.addLoginAsync(login);
      },
      async secret(name) {
        return (await secretLogins(name))[0]?.password || null;
      },
      // Counting does not decrypt, so it never asks for the Primary Password.
      async hasSecret(name) {
        const count = Services.logins.countLoginsAsync ? await Services.logins.countLoginsAsync(SECRET_ORIGIN, "", secretRealm(name)) :
          Services.logins.countLogins(SECRET_ORIGIN, "", secretRealm(name));
        return count > 0;
      },
      async removeSecret(name) {
        await removeSecretLogins(name);
      },
      // Thunderbird in a Snap or Flatpak cannot start a native messaging host outside its sandbox.
      async sandbox() {
        return Services.env.get("SNAP") ? "Snap" : Services.env.exists("FLATPAK_ID") ? "Flatpak" : "";
      },
      // Thunderbird is to block Experiment add-ons on its release channel unless they are on its
      // list of allowed ones. UniBird enters itself only when the user asks, with Thunderbird's own
      // entries read afresh each time and any other entry kept.
      async allowance() {
        return { channel: Services.prefs.getDefaultBranch("").getCharPref("app.update.channel", ""), allowed: allowedExperiments().includes(own) };
      },
      async allow(entered) {
        // Out means out at the next start too: the line install.py --allow-experiment wrote goes as well.
        if (!entered) await withdrawInstallerLine();
        const defaults = allowedExperiments(Services.prefs.getDefaultBranch(""));
        const kept = [...new Set([...defaults, ...allowedExperiments()])].filter(id => id !== own);
        if (entered) Services.prefs.setStringPref(ALLOWED_EXPERIMENTS, [...kept, own].join(","));
        else if (kept.length === defaults.length) Services.prefs.clearUserPref(ALLOWED_EXPERIMENTS);
        else Services.prefs.setStringPref(ALLOWED_EXPERIMENTS, kept.join(","));
      },
      async checkMail(interactive) {
        // Not while the "No proxy for" list sends the fetch direct.
        const skipped = !activePort ? "no route" : !mapping?.enabled ? "not enabled" : !validateMapping() ? "mapping invalid" : bypassEntry() ? "No proxy for" : null;
        if (interactive) {
          // The fetch right after connecting, with what can hold Thunderbird back from it, as it was before.
          let server = null;
          try { server = MailServices.accounts.getAccount(mapping?.accountId)?.incomingServer ?? null; } catch (_) { /* Logged as unknown. */ }
          Services.console.logStringMessage(`UniBird: fetch after connecting ${skipped ? `skipped (${skipped})` : "started"}; ` +
            `offline ${Services.io.offline}, server busy ${server?.serverBusy}, biff running ${server?.performingBiff}`);
        }
        if (!skipped) {
          // Interactive with a mail window, so a missing password is asked for: its msgWindow up to 140 ESR, a flag in 162.
          // Only the fetch right after connecting is: a cancelled prompt does not come back with every periodic fetch.
          const window = interactive ? Services.wm.getMostRecentWindow("mail:3pane") : null;
          MailServices.accounts.getAccount(mapping.accountId).incomingServer.performBiff(
            Ci.nsIMsgWindow ? window?.msgWindow ?? null : Boolean(window));
        }
      },
    } };
  }
};
