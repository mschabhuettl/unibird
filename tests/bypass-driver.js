// SPDX-License-Identifier: MPL-2.0
// Runs after the real background page with Thunderbird's "No proxy for" list covering the
// university host; FIXTURE is prepended by tests/thunderbird.py.
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function log(value) { browser.unibird.testLog(JSON.stringify(value)); }
async function fetchWithTunnel() {
  log({ probe: await browser.unibird.setPort(FIXTURE.proxy) });
  log({ checkMail: Date.now() / 1000 });
  await browser.unibird.checkMail(true);
  await pause(8000);
}
(async () => {
  await pause(1500);
  await handleMessage({ action: "choose", accountId: "account1", enabled: true });
  await refresh();
  await pause(1500);
  log({ bypassed: bypass, key: state.key, badge: await browser.browserAction.getBadgeText({}), title: await browser.browserAction.getTitle({}) });
  await fetchWithTunnel();
  // Thunderbird's own fetch goes direct while the entry stands; that connection is still open
  // when the entry goes, and must be closed then.
  log({ direct: Date.now() / 1000 });
  await browser.unibird.testBiff();
  await pause(2000);
  // The entry removed: the state recovers without a restart, and the add-on fetches again.
  log({ removed: Date.now() / 1000 });
  await browser.unibird.testSetPref("network.proxy.no_proxies_on", "");
  // No check: the Experiment tells the background of the change.
  await pause(1500);
  log({ recovered: bypass, badge: await browser.browserAction.getBadgeText({}) });
  await fetchWithTunnel();
  log({ bypassDone: true });
})().catch(error => log({ error: String(error), stack: error.stack }));
