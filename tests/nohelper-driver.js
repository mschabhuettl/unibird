// SPDX-License-Identifier: MPL-2.0
// Runs with the real background page and without an installed helper.
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function log(value) { browser.unibird.testLog(JSON.stringify(value)); }
async function send(identityId) {
  const tab = await browser.compose.beginNew({ identityId, to: "recipient@other.test", subject: "fixture", plainTextBody: "fixture body", isPlainText: true });
  await pause(500);
  return browser.compose.sendMessage(tab.id, { mode: "sendNow" }).then(() => "sent", error => "cancelled: " + error);
}
(async () => {
  await pause(1000);
  // Thunderbird's list of allowed Experiment add-ons: the notice, the buttons, and the entry across starts.
  if (FIXTURE.allowlist) {
    const key = "extensions.experiments.allowed";
    const stage = (await browser.unibird.testPrefs(["unibird.fixture.stage"]))["unibird.fixture.stage"];
    const before = (await browser.unibird.testPrefs([key]))[key];
    if (stage === 4) {
      log({ allowlist: { stage, before } });
      return;
    }
    const { allowance } = await handleMessage({ action: "view" });
    const tab = await browser.tabs.create({ url: "popup.html" });
    await pause(1500);
    const popup = browser.extension.getViews({ type: "tab" }).find(item => item.location.pathname.endsWith("/popup.html")).document;
    const shown = !popup.getElementById("experiments").hidden;
    const button = popup.getElementById(stage === 1 ? "allowButton" : "disallowButton");
    // The button as the user clicks it where the notice shows; elsewhere the same action directly.
    if (shown) button.click(); else await handleMessage({ action: stage === 1 ? "allow" : "disallow" });
    await pause(1500);
    log({ allowlist: { stage, channel: allowance.channel, before, shown, state: popup.getElementById("experimentsState").textContent,
      after: (await browser.unibird.testPrefs([key]))[key] } });
    await browser.tabs.remove(tab.id);
    return;
  }
  // A new profile without any account: the UniBird window and the settings as the user opens them.
  if (FIXTURE.noAccount) {
    await refresh();
    const tab = await browser.tabs.create({ url: "popup.html" });
    await browser.runtime.openOptionsPage();
    await pause(2000);
    const views = browser.extension.getViews({ type: "tab" });
    const popup = views.find(item => item.location.pathname.endsWith("/popup.html")).document;
    const options = views.find(item => item.location.pathname.endsWith("/options.html")).document;
    log({ noAccount: { state: state.key, status: popup.getElementById("status").textContent, connect: popup.getElementById("primary").disabled,
      empty: !options.getElementById("empty").hidden, choice: !options.getElementById("choice").hidden } });
    await browser.tabs.remove(tab.id);
    return;
  }
  await handleMessage({ action: "choose", accountId: "account1", enabled: true });
  log({ state: state.key });
  // A second profile of the same user while the first one's tunnel runs.
  if (FIXTURE.otherProfile) {
    await refresh();
    const seen = state.key;
    await connect();
    const afterConnect = state.key;
    await handleMessage({ action: "disconnect" });
    await refresh();
    await browser.unibird.testBiff();
    log({ other: { seen, afterConnect, afterDisconnect: state.key, uni: await send("id1") } });
    await pause(2000);
    log({ otherComplete: true });
    return;
  }
  // A fresh home: only the helper's state is wanted, from a complete check after choosing.
  if (FIXTURE.stateOnly) {
    await pause(2000);
    log({ fresh: (await refresh()).key });
    return;
  }
  connect();
  await pause(3000);
  log({ afterConnect: state.key, error: state.error });
  if (FIXTURE.screenshot) {
    // The window as the toolbar button opens it, for the picture in the README.
    await browser.browserAction.openPopup();
    log({ popup: true });
    await pause(5000);
    log({ shot: true });
    return;
  }
  // The UniBird window as the user opens it: its hint names the helper, the programs and install.py.
  const tab = await browser.tabs.create({ url: "popup.html" });
  await pause(1500);
  const view = browser.extension.getViews({ type: "tab" }).find(item => item.location.pathname.endsWith("/popup.html"));
  log({ window: view && { hidden: view.document.getElementById("helperHint").hidden, text: view.document.getElementById("helperWhere").textContent,
    connect: view.document.querySelector('[data-action="connect"]').disabled } });
  await browser.tabs.remove(tab.id);
  if (FIXTURE.windowOnly) {
    log({ nohelperComplete: true });
    return;
  }
  await browser.unibird.testBiff();
  log({ uni: await send("id1") });
  await pause(1000);
  log({ blockedWindows: (await browser.windows.getAll({ populate: true }))
    .filter(window => window.tabs.some(tab => tab.url?.endsWith("/blocked.html"))).length });
  log({ other: await send("id2") });
  await browser.unibird.testBiff();
  await pause(4000);
  log({ nohelperComplete: true });
})().catch(error => log({ error: String(error), stack: error.stack }));
