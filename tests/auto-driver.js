// SPDX-License-Identifier: MPL-2.0
// Automatic sign-in against the fakes; FIXTURE is prepended by tests/thunderbird.py.
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function log(value) { browser.unibird.testLog(JSON.stringify(value)); }
async function waitFor(condition, label, seconds = 30) {
  for (let i = 0; i < seconds * 10; i++) {
    const value = await condition();
    if (value) return value;
    await pause(100);
  }
  throw new Error("timeout: " + label + " " + JSON.stringify(state));
}
async function loginWindowOpen() {
  return (await browser.tabs.query({})).some(tab => tab.url?.startsWith(UNIVERSITY.loginOrigin));
}

(async () => {
  await pause(1000);
  if (FIXTURE.expect === "restart" && (await browser.unibird.testPrefs(["unibird.fixture.restarted"]))["unibird.fixture.restarted"]) {
    // Thunderbird started again while the tunnel stayed up: the session is taken over, not started anew.
    await waitFor(() => state.key === "connected", "adopted session", 60);
    log({ adopted: true });
    await browser.unibird.testBiff();
    await pause(4000);
    await handleMessage({ action: "disconnect" });
    log({ autoComplete: true });
    return;
  }
  await handleMessage({ action: "choose", accountId: "account1", enabled: true });
  await browser.unibird.testAddLogin(await (await fetch(UNIVERSITY.loginOrigin + "/fixture-password", { cache: "no-store" })).text());
  log({ storedPassword: Boolean(await browser.unibird.password()) });
  if (FIXTURE.source === "local") {
    // As the options page does: parse the pasted address, store it in the password store only.
    // A first secret is replaced by the pasted one: exactly one entry remains.
    await browser.unibird.setSecret("totp", JSON.stringify(Totp.parse("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")));
    const pasted = await (await fetch(UNIVERSITY.loginOrigin + "/fixture-otpauth", { cache: "no-store" })).text();
    const value = JSON.stringify(Totp.parse(pasted));
    await browser.unibird.setSecret("totp", value);
    log({ secretStored: await browser.unibird.hasSecret("totp") && await browser.unibird.secret("totp") === value });
    await browser.storage.local.set({ autoLogin: true, otpSource: "local" });
  } else {
    // As the options page does: the token goes to the password store, base and entry to storage.
    await browser.unibird.setSecret("twofa", JSON.stringify({ base: FIXTURE.twofa.base, token: FIXTURE.twofa.token }));
    await browser.storage.local.set({ autoLogin: true, twofa: { base: FIXTURE.twofa.base, id: FIXTURE.twofa.id } });
  }
  connect();
  if (FIXTURE.expect === "profiles") {
    await waitFor(() => state.key === "connected", "automatic sign-in", 90);
    log({ autoConnected: true });
    // The test runner now runs a second profile of the same user beside this one, for at most 45 s.
    await pause(50000);
    await refresh();
    log({ stillConnected: state.key });
    await handleMessage({ action: "disconnect" });
    log({ autoComplete: true });
    return;
  }
  if (FIXTURE.expect === "quit" || FIXTURE.expect === "restart") {
    await waitFor(() => state.key === "connected", "automatic sign-in", 90);
    if (FIXTURE.expect === "restart") {
      await browser.unibird.testBiff();
      await pause(3000);
    }
    log({ autoConnected: true });
    return;
  }
  if (FIXTURE.expect === "takeover") {
    await waitFor(() => state.key === "connected", "automatic sign-in", 90);
    // A helper before the Unix socket: mail goes through its port, and the popup asks to update it.
    log({ outdated: (await handleMessage({ action: "view" })).outdated });
    log({ autoConnected: true });
    // The test runner now puts a foreign SOCKS server on the tunnel port. Mail is fetched
    // every two seconds meanwhile, to show what goes through it before UniBird notices.
    const fetching = setInterval(() => browser.unibird.testBiff(), 2000);
    await waitFor(() => state.key !== "connected", "takeover detected", 75);
    clearInterval(fetching);
    log({ takeoverDetected: state.key, at: Date.now() / 1000 });
    await browser.unibird.testBiff();
    await pause(8000);
  } else if (FIXTURE.expect === "connected") {
    await waitFor(() => state.key === "connected", "automatic sign-in", 90);
    log({ autoConnected: true });
    // The test runner ends the stand-in session now; automatic sign-in renews it once.
    await waitFor(() => state.key !== "connected", "session end", 75);
    log({ ended: state.key });
    await waitFor(() => state.key === "connected", "renewal", 90);
    log({ renewed: true });
  } else {
    await waitFor(() => state.error === FIXTURE.expect, FIXTURE.expect, 90);
    log({ stopped: state.error, at: Date.now() / 1000 });
    await pause(12000);
    log({ stillStopped: state.key === "signing_in" && state.error === FIXTURE.expect, windowOpen: await loginWindowOpen(), key: state.key, error: state.error });
  }
  await handleMessage({ action: "disconnect" });
  if (FIXTURE.source === "local") {
    await browser.unibird.removeSecret("totp");
    log({ secretRemoved: !await browser.unibird.hasSecret("totp") && await browser.unibird.secret("totp") === null });
  }
  log({ autoComplete: true });
})().catch(error => log({ error: String(error), stack: error.stack }));
