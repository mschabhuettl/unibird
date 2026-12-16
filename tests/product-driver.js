// SPDX-License-Identifier: MPL-2.0
// Runs after the real background page; FIXTURE is prepended by tests/thunderbird.py.
// Plays the user: types into the university pages, never through UniBird code.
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
const fixture = async path => (await fetch(UNIVERSITY.loginOrigin + path, { cache: "no-store" })).text();
async function loginTab() {
  for (const tab of await browser.tabs.query({})) {
    if (tab.url?.startsWith(UNIVERSITY.loginOrigin) && tab.status === "complete") return tab;
  }
  return null;
}
// Acts once per loaded page that shows the selector.
function step(selector, script) {
  return waitFor(async () => {
    const tab = await loginTab();
    if (!tab) return false;
    const code = await script();
    try {
      return (await browser.tabs.executeScript(tab.id, { code: `(() => {
        if (window.fixtureHandled || !document.querySelector(${JSON.stringify(selector)})) return false;
        window.fixtureHandled = true; ${code}; return true; })()` }))[0];
    } catch (_) { return false; }
  }, selector);
}
const value = (selector, text) => `document.querySelector(${JSON.stringify(selector)}).value = ${JSON.stringify(text)};`;
async function blockedWindows() {
  return (await browser.windows.getAll({ populate: true }))
    .filter(window => window.tabs.some(tab => tab.url?.endsWith("/blocked.html"))).length;
}

(async () => {
  await pause(1000);
  await handleMessage({ action: "choose", accountId: "account1", enabled: true });
  log({ initialState: state.key });
  const password = await fixture("/fixture-password");
  await browser.unibird.testAddLogin(password);
  // Automatic sign-in configured but off: UniBird must not fill anything.
  await browser.unibird.setSecret("twofa", JSON.stringify({ base: FIXTURE.twofa.base, token: FIXTURE.twofa.token }));
  await browser.storage.local.set({ autoLogin: false, twofa: { base: FIXTURE.twofa.base, id: FIXTURE.twofa.id } });

  const draft = await browser.compose.beginNew({ identityId: "id1", to: "recipient@other.test", subject: "fixture", plainTextBody: "retained body", isPlainText: true });
  await browser.compose.addAttachment(draft.id, { file: new File(["retained attachment"], "fixture.txt", { type: "text/plain" }) });
  await pause(500);
  const first = await browser.compose.sendMessage(draft.id, { mode: "sendNow" }).then(() => "sent", error => "cancelled: " + error);
  await pause(1500);
  const retained = await browser.compose.getComposeDetails(draft.id);
  const attachments = await browser.compose.listAttachments(draft.id);
  log({ firstSend: first, draftRetained: retained.plainTextBody.includes("retained body") && attachments.length === 1, blockedWindows: await blockedWindows() });
  const other = await browser.compose.beginNew({ identityId: "id2", to: "recipient@other.test", subject: "fixture", plainTextBody: "other body", isPlainText: true });
  await pause(500);
  log({ otherSend: await browser.compose.sendMessage(other.id, { mode: "sendNow" }).then(() => "sent", error => "cancelled: " + error), blockedWindows: await blockedWindows() });

  const login = connect();
  await waitFor(loginTab, "login page");
  await pause(4000);
  log({ manualFillAt: Date.now() / 1000 });
  await step("#username", async () => value("#username", "fixture@edu.uni-graz.at") + value("#password", password) + "document.querySelector('#kc-login').click()");
  await step("#otp", async () => value("#otp", "000000") + "document.querySelector('#kc-login').click()");
  await step("#otp", async () => value("#otp", await fixture("/fixture-code")) + "document.querySelector('#kc-login').click()");
  await step("#kc-trusted-device-no", async () => "document.querySelector('#kc-trusted-device-no').click()");
  await login;
  log({ connected: state.key, expires: state.expires });
  await pause(3000);
  // The toolbar button as Thunderbird holds it, a second after the state was taken.
  log({ badge: await browser.browserAction.getBadgeText({}), title: await browser.browserAction.getTitle({}) });
  await browser.compose.sendMessage(draft.id, { mode: "sendNow" });
  log({ sentAfterConnect: true });
  // The test runner ends the stand-in session now; the 10 s status check must notice.
  await waitFor(() => state.key === "expired", "session end", 75);
  log({ expired: Date.now() / 1000 });
  await pause(1500);
  log({ badgeExpired: await browser.browserAction.getBadgeText({}) });
  await browser.unibird.testBiff();
  await pause(40000);
  await browser.unibird.testBiff();
  await pause(3000);
  log({ finalState: state.key, productComplete: true });
})().catch(error => log({ error: String(error), stack: error.stack }));
