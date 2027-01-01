// SPDX-License-Identifier: MPL-2.0
const t = key => browser.i18n.getMessage(key);
let state = { key: "account_missing", checked: null, expires: null, error: null };
let selected = null;
let enabled = true;
let wantConnection = false;
let stopPending = false;
let loginWindow = null;
let connecting = false;
let connectTask = null;
let loginAbort = null;
let generation = 0;
let refreshTask = null;
let expiredNotified = false;
// The first status check after a start: a tunnel that ended while Thunderbird was closed is
// no session that just ended; it is shown as disconnected, without a notice or a sign-in.
let firstCheck = true;
const IDLE_CHECK = 60000;
// Ends the automatic part of the running sign-in when its settings change.
let settingsAbort = null;
// Saves of the options pages run one at a time, and a sign-in reads its settings only between
// them. The lock is held by a page's port: it ends when the page gives it back or closes, never
// after a time, so a save waiting for the Primary Password keeps it to its end.
let settingsLock = null;
async function lockSettings() {
  while (settingsLock) await settingsLock.done;
  let release;
  const done = new Promise(resolve => { release = resolve; });
  const key = {};
  settingsLock = { key, done, release };
  return key;
}
function unlockSettings(key) {
  if (!key || settingsLock?.key !== key) return;
  settingsLock.release();
  settingsLock = null;
}
browser.runtime.onConnect.addListener(port => {
  if (port.name !== "settings") return;
  const held = new Map();
  let gone = false;
  port.onMessage.addListener(async message => {
    if (Number.isInteger(message?.lock)) {
      const key = await lockSettings();
      if (gone) { unlockSettings(key); return; }
      held.set(message.lock, key);
      port.postMessage({ locked: message.lock });
    } else if (Number.isInteger(message?.unlock)) {
      unlockSettings(held.get(message.unlock));
      held.delete(message.unlock);
    }
  });
  port.onDisconnect.addListener(() => {
    gone = true;
    for (const key of held.values()) unlockSettings(key);
    held.clear();
  });
});
// Automatic renewals since the user last acted or since a session that held.
let autoRenewals = 0;
let connectedSince = null;
const HELD_SESSION = 30 * 60 * 1000;
function markConnected() { connectedSince ??= Date.now(); }
// The helper's status (process alive, its own proxy listening) is the regular check every
// 10 s while a connection is wanted: local and cheap, and it bounds how long a foreign process
// on a dead proxy's port goes unnoticed. Without a wanted connection it runs once a minute.
// The mail server itself is probed at connecting, after an error and every 10 minutes:
// about 144 unauthenticated TLS handshakes a day instead of 2880, while a broken route
// still shows within the same span as the five-minute mail check.
const PROBE_INTERVAL = 10 * 60 * 1000;
let probed = { port: null, at: 0 };
async function probeRoute(port) {
  const reachable = await browser.unibird.setPort(port);
  probed = reachable ? { port, at: Date.now() } : { port: null, at: 0 };
  return reachable;
}
// A random key of this Thunderbird profile goes with every helper request: only the profile
// that started the tunnel gets its port, keeps it alive or stops it. Another profile sees
// the tunnel as in use and stays blocked.
let owner = null;
async function profileKey() {
  if (owner) return owner;
  const stored = (await browser.storage.local.get("owner")).owner;
  if (typeof stored === "string" && /^[0-9a-f]{32}$/.test(stored)) owner = stored;
  else {
    owner = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    await browser.storage.local.set({ owner });
  }
  return owner;
}
const native = async message => Promise.race([
  browser.runtime.sendNativeMessage("at.unibird.vpn", { ...message, owner: await profileKey() }),
  new Promise((_, reject) => setTimeout(() => reject(new Error("helper_missing")), 12000)),
]);
const inUse = () => ({ key: "in_use", checked: Date.now(), expires: null, error: null });

async function account() {
  return (await browser.unibird.candidates()).find(item => item.id === selected);
}

// A wish to disconnect that could not be saved is owed until a save goes through, whatever is
// shown meanwhile; a new wish to connect replaces it.
let owedSave = false;
async function intent(value) {
  wantConnection = value;
  owedSave = false;
  try {
    await browser.storage.local.set({ wantConnection });
  } catch (error) {
    owedSave = !value;
    throw error;
  }
}

// Stops asked for, and those not answered yet: a status answer from around a stop says nothing
// about the tunnel after it.
let stops = 0;
let stopping = 0;
async function stopTunnel() {
  const version = generation;
  stops++;
  stopping++;
  let response, pending;
  try {
    response = await native({ action: "stop" });
    // Another profile's tunnel is not ours to stop.
    pending = response.running !== false && response.foreign !== true;
  } catch (error) {
    // Without an installed helper no tunnel of ours can be running.
    pending = !/No such native application/.test(error.message);
  } finally {
    stopping--;
  }
  // An unsafe directory is the cause to name, not a pending stop: the helper starts nothing
  // there, and a tunnel no request reaches ends with its lease.
  // An answer from before another attempt changes nothing of it.
  if (response?.error === "unsafe_directory") {
    if (version === generation) stopPending = false;
    throw new Error("unsafe_directory");
  }
  if (version === generation) {
    stopPending = pending;
    if (!pending) {
      ownTunnel = false;
      refused = 0;
    }
  }
  return !pending;
}

async function disconnect() {
  const version = ++generation;
  loginAbort?.abort();
  connecting = false;
  connectedSince = null;
  // Shown at once; a stop that fails or another attempt writes its own state later.
  state = { key: "disconnected", checked: Date.now(), expires: null, error: null };
  // Shown as an error if either fails; the stop is sent all the same.
  let failed = false;
  await intent(false).catch(() => { failed = true; });
  await browser.unibird.setPort(0).catch(() => { failed = true; });
  if (loginWindow !== null) await browser.windows.remove(loginWindow).catch(() => {});
  let stopped;
  try {
    stopped = await stopTunnel();
  } catch (error) {
    if (version === generation) state = { key: "error", checked: Date.now(), expires: null, error: error.message };
    return;
  }
  // A later attempt has its own state.
  if (version !== generation) return;
  state = { key: stopped && !failed ? "disconnected" : "error", checked: Date.now(), expires: null,
    error: !stopped ? "stop_error" : failed ? "disconnect_incomplete" : null };
}

async function sessionEnded() {
  await intent(false);
  state = { key: "expired", checked: Date.now(), expires: null, error: null };
  if (!expiredNotified) {
    expiredNotified = true;
    await browser.notifications.create("session-ended", { type: "basic", iconUrl: "icons/bird.svg", title: "UniBird", message: t("session_ended") }).catch(() => {});
  }
}

// The helper last reported a tunnel of this profile running: it can be ended, whatever the state.
let ownTunnel = false;
// The helper's last answer had no Unix socket field: it is older than this add-on.
let outdated = false;
// Connections the helper refused in the last ten minutes because their other end could not be told.
let refused = 0;
async function helperStatus() {
  const version = generation;
  const quiet = !stopping;
  const before = stops;
  if ((await browser.runtime.getPlatformInfo()).os !== "linux") throw new Error("helper_missing");
  const response = await native({ action: "status" }).catch(error => {
    throw /No such native application/.test(error.message) ? new Error("helper_missing") : error;
  });
  // The helper is there but could not answer this request; an unsafe directory stays until fixed.
  if (response?.error === "unsafe_directory") throw new Error("unsafe_directory");
  if (typeof response?.error === "string") throw new Error("status_error");
  if (!Array.isArray(response.missing) || response.missing.length || typeof response.running !== "boolean") throw new Error("helper_missing");
  // A starting tunnel runs but has no port yet: its proxy does not listen yet.
  if (response.running && !response.foreign && !response.starting && (!Number.isInteger(response.port) || response.port < 1 || response.port > 65535)) throw new Error("helper_missing");
  // A helper before the Unix socket names no path: its port, as before, and a hint to update it. A
  // newer one routes through its socket only; a ready tunnel without one stays blocked, but counts as
  // running, so it can still be ended. A file URL reads "." and ".." segments and double slashes
  // differently: no such path.
  const older = !("path" in response);
  const usable = older || !(response.running && !response.foreign && !response.starting) || (typeof response.path === "string" &&
    /^\/[A-Za-z0-9._/-]{1,102}$/.test(response.path) && !/\/\.{0,2}(\/|$)/.test(response.path));
  // An answer from before a disconnect or another attempt, or from around a stop, says nothing
  // about the tunnel now.
  const accepted = version === generation && quiet && before === stops;
  if (accepted) {
    ownTunnel = response.running && !response.foreign;
    outdated = older;
    refused = Number.isInteger(response.refused) ? response.refused : 0;
  }
  return { ...response, route: older ? response.port : usable ? response.path : null, socketError: !usable, accepted };
}

async function refreshOnce() {
  // A disconnect whose save failed is saved again, whatever the check meets after, so a restart
  // does not take the tunnel back.
  if (owedSave && !wantConnection) await intent(false).catch(() => {});
  // A check that meets a running connect returns without checking: its state is not current,
  // which its own result says, so a newer check cannot clear it for those waiting on this one.
  if (connecting) return { ...state, unchecked: true };
  const version = generation;
  state.checked = Date.now();
  const candidate = await account();
  const inspected = await browser.unibird.inspect();
  applyBypass(inspected.bypass);
  if (!candidate || !inspected.valid) {
    await browser.unibird.setPort(0);
    // A tunnel of this profile may run, for instance from before a restart: it can be ended.
    // Status requests keep it alive, so a stop still owed is tried again and one not wanted done.
    // A wanted one stays: the account may be unusable only for a moment, as at the first check
    // after an update.
    // Only a current answer, taken while no connect runs, tells that no tunnel of this profile runs.
    let answered = false;
    try {
      if (!stopPending) answered = (await helperStatus()).accepted && version === generation && !connecting;
      if (stopPending || (ownTunnel && !wantConnection)) await stopTunnel();
    } catch (_) { /* Shown once the account can be used again. */ }
    // The helper reports no tunnel of this profile: the wish ends, so it is not started every 10 s.
    if (wantConnection && answered && !ownTunnel) await intent(false);
    // An account that gained a mail server is there, but blocked until it is confirmed again.
    // Off only while the mapping holds this account switched off; else its mail is blocked.
    const off = candidate && inspected.mapping?.accountId === selected && inspected.mapping.enabled === false;
    state.key = candidate?.reconfirm ? "reconfirm" : off ? "disabled" : "account_missing";
    return state;
  }
  if (!enabled) { state.key = "disabled"; return state; }
  try {
    if (stopPending) {
      await browser.unibird.setPort(0);
      if (!await stopTunnel()) { state.key = "error"; state.error = "stop_error"; return state; }
    }
    const response = await helperStatus();
    // From before a disconnect or another attempt: only an end of the tunnel is taken over, as
    // closing is always safe.
    if (version !== generation) {
      if (!response.running || response.foreign) await browser.unibird.setPort(0);
      return state;
    }
    if (response.foreign) {
      await browser.unibird.setPort(0);
      state = inUse();
      return state;
    }
    const first = firstCheck;
    firstCheck = false;
    if (first && wantConnection && !response.running) {
      await browser.unibird.setPort(0);
      await intent(false);
      state = { key: "disconnected", checked: Date.now(), expires: null, error: null };
      return state;
    }
    if (!wantConnection) {
      await browser.unibird.setPort(0);
      if (response.running && !await stopTunnel()) { state.key = "error"; state.error = "stop_error"; return state; }
      // The save of the disconnect failed again at the start of this check: shown.
      if (owedSave) {
        state = { key: "error", checked: Date.now(), expires: null, error: "disconnect_incomplete" };
        return state;
      }
      // A failed stop, status answer or disconnect is over once the helper answers normally again.
      if (["stop_error", "status_error", "disconnect_incomplete"].includes(state.error)) { state.key = "disconnected"; state.error = null; }
      if (state.key !== "expired" && state.key !== "error") state.key = "disconnected";
      return state;
    }
    if (response.running && response.starting) {
      await browser.unibird.setPort(0);
      state = { key: "signing_in", checked: Date.now(), expires: null, error: null };
    } else if (!response.running || (response.expires && response.expires <= Date.now())) {
      await browser.unibird.setPort(0);
      await sessionEnded();
      if (response.running) await stopTunnel();
      // Automatic sign-in renews an ended session; two renewals in a row without a
      // session that held, or without the user acting, is the limit.
      if (connectedSince !== null && Date.now() - connectedSince >= HELD_SESSION) autoRenewals = 0;
      connectedSince = null;
      // A disconnect by the user while this check ran wins over the renewal.
      if (autoRenewals < 2 && (await AutoLogin.settings()).on && version === generation) {
        autoRenewals++;
        connect();
      }
    } else if (response.socketError) {
      await browser.unibird.setPort(0);
      state = { key: "error", checked: Date.now(), expires: null, error: "socket_error" };
    } else {
      const fresh = state.key === "connected" && probed.port === response.route && Date.now() - probed.at < PROBE_INTERVAL;
      const reachable = fresh || await probeRoute(response.route);
      if (version !== generation) { await browser.unibird.setPort(0); return state; }
      if (reachable) markConnected();
      state = { key: reachable ? "connected" : "error", checked: Date.now(), expires: reachable ? response.expires : null,
        error: reachable ? null : "tunnel_error" };
    }
  } catch (error) {
    // An answer from before a disconnect or another attempt says nothing about now.
    if (version !== generation) return state;
    await browser.unibird.setPort(0);
    const transient = error.message === "status_error" || (wantConnection && error.message !== "helper_missing");
    state.key = transient || error.message === "unsafe_directory" ? "error" : "helper_missing";
    state.error = error.message === "unsafe_directory" ? "unsafe_directory" : transient ? "status_error" : null;
  }
  return state;
}

// An entry of Thunderbird's "No proxy for" list that covers a university endpoint sends its mail
// direct whatever the tunnel does: a warning beside the state, which stays for actions, until the
// entry is gone. Mail is never shown connected meanwhile. Kept apart from the state, which a
// check replaces; read again at once when the list changes.
let bypass = null;
// Taken over from every inspection, before a state is published: the toolbar follows at once,
// and an open window is asked to draw again.
function applyBypass(value) {
  const changed = value !== bypass;
  bypass = value;
  showState();
  if (changed) browser.runtime.sendMessage({ action: "render" }).catch(() => {});
}
async function bypassed() {
  applyBypass((await browser.unibird.inspect()).bypass);
  return { ...state, bypass };
}
browser.unibird.onBypassChanged.addListener(() => { bypassed().catch(() => {}); });
// The check of the tunnel is shared and runs to its end, whoever waits for it: what the helper
// reports is applied, also after a send stopped waiting, so state and port stay in step.
function refresh() {
  if (!refreshTask) refreshTask = refreshOnce().then(async checked => ({ ...await bypassed(), unchecked: checked.unchecked === true }))
    .finally(() => { refreshTask = null; });
  return refreshTask;
}

function connect() {
  if (connectTask) {
    if (connectTask.version === generation) return connectTask.promise;
    const version = generation;
    return connectTask.promise.then(() => { if (version === generation) return connect(); });
  }
  const task = { version: ++generation };
  connectTask = task;
  task.promise = connectOnce(task.version).then(bypassed).finally(() => { if (connectTask === task) connectTask = null; });
  return task.promise;
}

async function connectOnce(version) {
  connecting = true;
  loginAbort = new AbortController();
  try {
    // Let an older status probe finish before starting a fresh explicit attempt.
    if (refreshTask) await refreshTask;
    if (version !== generation || !enabled || !await account()) return;
    const inspected = await browser.unibird.inspect();
    applyBypass(inspected.bypass);
    if (!inspected.valid) return;
    const existing = await helperStatus();
    if (version !== generation) return;
    if (existing.foreign) {
      await browser.unibird.setPort(0);
      state = inUse();
      return;
    }
    if (existing.socketError) throw new Error("socket_error");
    await intent(true);
    stopPending = false;
    expiredNotified = false;
    // A session started or adopted now that ends later is an ended session.
    firstCheck = false;
    if (existing.running && !existing.starting && (!existing.expires || existing.expires > Date.now()) && await probeRoute(existing.route)) {
      if (version !== generation) return;
      markConnected();
      state = { key: "connected", checked: Date.now(), expires: existing.expires, error: null };
      return;
    }
    if (version !== generation) return;
    state = { key: "signing_in", checked: Date.now(), expires: null, error: null };
    await browser.unibird.setPort(0);
    // An own tunnel that is still starting is watched until it is ready or the helper gives it up.
    if (!existing.starting) await signIn(version, existing);
    if (version !== generation) return;
    let errors = 0;
    for (let attempt = 0; attempt < 35 && version === generation; attempt++) {
      let response;
      try {
        response = await helperStatus();
      } catch (error) {
        // A single error answer passes; the next one ends the attempt.
        if (error.message !== "status_error" || ++errors > 1) throw error;
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }
      if (response.foreign) throw new Error("in_use");
      if (!response.running) throw new Error(response.taken ? "port_taken" : "tunnel_error");
      if (response.socketError) throw new Error("socket_error");
      if (!response.starting && (!response.expires || response.expires > Date.now()) && await probeRoute(response.route)) {
        if (version !== generation) { await browser.unibird.setPort(0); return; }
        markConnected();
        state = { key: "connected", checked: Date.now(), expires: response.expires, error: null };
        await browser.unibird.checkMail(true);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    if (version === generation) throw new Error("tunnel_error");
  } catch (error) {
    if (version === generation) {
      await intent(false);
      await browser.unibird.setPort(0);
      // Another profile started its tunnel meanwhile: ours never ran, theirs is not ours to stop.
      if (error.message === "in_use") { state = inUse(); return; }
      const unsafe = error.message === "unsafe_directory" || await stopTunnel().then(() => false, stopError => stopError.message === "unsafe_directory");
      const known = ["login_cancelled", "login_timeout", "login_unreachable", "tunnel_error", "helper_missing", "unsafe_directory", "port_taken", "status_error", "socket_error"];
      state = { key: error.message === "helper_missing" ? "helper_missing" : "error", checked: Date.now(), expires: null,
        // An unsafe directory also fails the stop; it is the cause to name.
        error: unsafe ? "unsafe_directory" : stopPending ? "stop_error" : error.message === "helper_missing" ? null :
          known.includes(error.message) ? error.message : "gateway_error" };
    }
  } finally { if (version === generation) { connecting = false; loginAbort = null; } }
}

// Signs in and hands the session to the helper. The settings are bound to this attempt from
// before they are read: a change while reading them reads them again.
async function signIn(version, existing) {
  if (existing.running && !await stopTunnel()) throw new Error("stop_error");
  const abort = loginAbort;
  let settings, chosen, autoAbort;
  do {
    // The driver ends with the sign-in window, also after success.
    autoAbort = new AbortController();
    settingsAbort = autoAbort;
    if (settingsLock) {
      // Shown while an options page saves, for instance while it waits for the Primary Password.
      // Disconnecting ends the wait; the save keeps its lock.
      state.error = "settings_wait";
      const aborted = new Promise(resolve => abort.signal.addEventListener("abort", resolve, { once: true }));
      while (settingsLock && !abort.signal.aborted) await Promise.race([settingsLock.done, aborted]);
      if (state.error === "settings_wait") state.error = null;
    }
    settings = await AutoLogin.settings();
    chosen = await account();
  } while (autoAbort.signal.aborted && version === generation);
  if (version !== generation) return;
  const driver = settings.on ? AutoLogin.driver({ settings, signal: AbortSignal.any([loginAbort.signal, autoAbort.signal]),
    username: chosen.identities.find(identity => Policy.isUniversity(identity.email, UNIVERSITY.domain)).email,
    onStop: reason => {
      if (version !== generation) return;
      state.error = reason;
      if (loginWindow !== null) browser.windows.update(loginWindow, { focused: true }).catch(() => {});
    } }) : null;
  const token = await Gateway.signIn(id => { loginWindow = id; }, loginAbort.signal, driver)
    .finally(() => autoAbort.abort());
  if (version !== generation) return;
  await native({ action: "start", token });
  if (version !== generation) await stopTunnel();
}

// The compose window waits for the send check: reads of the Experiment that do not answer within
// this time hold the mail. They normally take milliseconds; the helper's own limit is 12 s.
const SEND_CHECK = 5000;
// Whether this message may go out. Past the time limit the message is held; what the check then
// learns about the tunnel is still applied.
async function sendAllowed(details, late) {
  // Read afresh: the mapping, which the filter uses, names the account, and the "No proxy for"
  // list may have changed before its notification arrived.
  const inspected = await browser.unibird.inspect();
  if (late()) return false;
  applyBypass(inspected.bypass);
  const candidates = await browser.unibird.candidates();
  if (late()) return false;
  const chosen = inspected.mapping?.accountId ? candidates.find(item => item.id === inspected.mapping.accountId) : null;
  // Switched off by the user: sent as Thunderbird does.
  if (chosen && inspected.mapping.enabled === false) return true;
  // Before an account is confirmed, or once the confirmed one is gone, the filter blocks every
  // candidate; a "No proxy for" entry overrides it, so their university mail is held while the
  // warning stands.
  const holding = chosen ? [chosen] : inspected.bypass ? candidates : [];
  // Only identities sending through an outgoing server on the university list use the tunnel.
  if (!holding.some(item => item?.identities.some(identity => identity.id === details.identityId && identity.tunnelled))) return true;
  const checked = await refresh();
  // While a connect runs, or when the check met one, the state is not checked: held, the next
  // send is decided anew.
  return !late() && !connecting && !checked.unchecked && state.key === "connected" && !bypass;
}
// Thunderbird installs an update it finds at once, also mid-session, and between the old version's
// end and the new one's start no filter stands. A listener makes an update Thunderbird installs by
// itself wait for the next start, where the start-up safeguard holds; it does nothing. "Update Now"
// in the Add-ons Manager still applies it at once.
browser.runtime.onUpdateAvailable.addListener(() => {});
browser.compose.onBeforeSend.addListener(async (tab, details) => {
  let timer, expired = false;
  try {
    const allowed = await Promise.race([sendAllowed(details, () => expired), new Promise((_, reject) => {
      timer = setTimeout(() => { expired = true; reject(new Error("send_check_timeout")); }, SEND_CHECK);
    })]);
    clearTimeout(timer);
    if (allowed) return {};
  } catch (_) {
    // A check that failed or did not answer leaves open whose mail this is: held, whatever the identity.
    clearTimeout(timer);
  }
  try {
    await browser.windows.create({ url: "blocked.html", type: "popup", width: 440, height: 360 });
  } catch (_) { /* A failed notice must still cancel the send. */ }
  return { cancel: true };
});

// The toolbar button shows the state, whichever path changed it: a badge and the state as title.
const BADGES = { connected: ["✓", "#2e7d32"], signing_in: ["…", "#9a6700"], disconnected: ["", ""], disabled: ["", ""] };
let shown = null;
function showState() {
  const key = bypass ? "bypassed" : state.key;
  if (key === shown) return;
  shown = key;
  const [text, color] = BADGES[shown] ?? ["!", "#c62828"];
  browser.browserAction.setBadgeText({ text }).catch(() => {});
  if (color) browser.browserAction.setBadgeBackgroundColor({ color }).catch(() => {});
  browser.browserAction.setTitle({ title: `UniBird: ${browser.i18n.getMessage(shown)}` }).catch(() => {});
}
setInterval(showState, 1000);
const RELEASES = "https://github.com/mschabhuettl/unibird/releases";
const EXPERIMENTS = "https://thunderbird.topicbox.com/groups/addons/T5426c1d2b0ba520c";
async function handleMessage(message) {
  switch (message.action) {
    case "view": {
      const chosen = await account();
      return { ...state, bypass, running: ownTunnel, outdated, refused, enabled, selected, stopPending, address: chosen?.identities.find(identity => Policy.isUniversity(identity.email, UNIVERSITY.domain))?.email,
        candidates: await browser.unibird.candidates(), sandbox: await browser.unibird.sandbox(), allowance: await browser.unibird.allowance() };
    }
    case "refresh": return refresh();
    case "connect": autoRenewals = 0; connect(); return {};
    case "disconnect": await disconnect(); return {};
    case "choose": {
      await disconnect();
      // A refused confirmation shows the account's state at once.
      await browser.unibird.choose(message.accountId, message.enabled).catch(async error => { await refresh(); throw error; });
      selected = message.accountId;
      enabled = message.enabled;
      await browser.storage.local.set({ selected, enabled });
      return refresh();
    }
    case "webmail": return browser.windows.openDefaultBrowser(UNIVERSITY.gateway);
    case "guide": return browser.windows.openDefaultBrowser(UNIVERSITY.guide);
    case "releases": return browser.windows.openDefaultBrowser(RELEASES);
    // Only on the user's click: UniBird in, or out of, Thunderbird's list of allowed Experiment add-ons.
    case "allow": return browser.unibird.allow(true);
    case "disallow": return browser.unibird.allow(false);
    case "experiments": return browser.windows.openDefaultBrowser(EXPERIMENTS);
    case "options": return browser.runtime.openOptionsPage();
    // The options page changes the automatic sign-in: a running one ends, the user goes on by hand.
    case "settings": settingsAbort?.abort(); return {};
    default: throw new Error("invalid_message");
  }
}
browser.runtime.onMessage.addListener(message => {
  if (["view", "refresh", "connect", "disconnect", "choose", "webmail", "guide", "releases", "options", "settings", "allow", "disallow", "experiments"].includes(message?.action)) return handleMessage(message);
  return undefined;
});
browser.alarms.onAlarm.addListener(async alarm => {
  // Every 10 s while a connection is wanted or a stop is pending; otherwise once a minute, as
  // each request of an idle profile starts the helper.
  if (alarm.name === "status" && (wantConnection || stopPending || Date.now() - state.checked >= IDLE_CHECK)) await refresh();
  if (alarm.name === "mail") { await refresh(); await browser.unibird.checkMail(false); }
});
browser.runtime.onInstalled.addListener(details => {
  if (details.reason === "install") browser.runtime.openOptionsPage();
});
browser.accounts.onDeleted.addListener(() => refresh());
browser.accounts.onUpdated.addListener(() => refresh());

(async () => {
  const stored = await browser.storage.local.get(["selected", "enabled", "wantConnection"]);
  selected = stored.selected || null;
  enabled = stored.enabled !== false;
  wantConnection = stored.wantConnection === true;
  const inspected = await browser.unibird.inspect();
  // The mapping, which the filter uses, is written first when choosing: it decides the choice,
  // also after a save that ended between the two writes. Its kept rules stay as they are.
  if (inspected.mapping?.accountId && (inspected.mapping.accountId !== selected || inspected.mapping.enabled !== enabled)) {
    selected = inspected.mapping.accountId;
    enabled = inspected.mapping.enabled;
    // Not deciding: the mapping decides again at every start.
    await browser.storage.local.set({ selected, enabled }).catch(() => {});
  }
  await browser.alarms.create("status", { periodInMinutes: 1 / 6 });
  await browser.alarms.create("mail", { periodInMinutes: 5 });
  await refresh();
})().catch(() => { state.key = "error"; state.error = "setup_error"; });
