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
  await handleMessage({ action: "choose", accountId: "account1", enabled: true });
  log({ state: state.key });
  // A fresh home: only the helper's state is wanted, from a complete check after choosing.
  if (FIXTURE.stateOnly) {
    await pause(2000);
    log({ fresh: (await refresh()).key });
    return;
  }
  connect();
  await pause(3000);
  log({ afterConnect: state.key, error: state.error });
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
