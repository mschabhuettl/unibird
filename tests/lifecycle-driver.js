// SPDX-License-Identifier: MPL-2.0
// Runs after the real background page; FIXTURE is prepended by tests/thunderbird.py.
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function log(value) { browser.unibird.testLog(JSON.stringify(value)); }
async function waitFor(condition, label, seconds = 30) {
  for (let i = 0; i < seconds * 10; i++) {
    if (await condition()) return;
    await pause(100);
  }
  throw new Error("timeout: " + label + " " + JSON.stringify(state));
}
(async () => {
  await pause(1000);
  const stage = await browser.unibird.testStage();
  // A new version that never connects in its case (it never starts, or is switched off) has nothing to report.
  if (stage > 0 && ["failed", "off"].includes(FIXTURE.scenario)) return;
  if (stage === 0) {
    // Automatic sign-in as the options page sets it up; the background connects.
    await handleMessage({ action: "choose", accountId: "account1", enabled: true });
    await browser.unibird.testAddLogin(await (await fetch(UNIVERSITY.loginOrigin + "/fixture-password", { cache: "no-store" })).text());
    await browser.unibird.setSecret("twofa", JSON.stringify({ base: FIXTURE.twofa.base, token: FIXTURE.twofa.token }));
    await browser.storage.local.set({ autoLogin: true, twofa: { base: FIXTURE.twofa.base, id: FIXTURE.twofa.id } });
    connect();
  }
  // After enabling and after the update, the background finds the running tunnel on its own.
  await waitFor(() => state.key === "connected", "connected", 90);
  // The background fetches mail once connected; the phase's own fetch must not fall into it.
  await pause(1000);
  log({ phase: ["installed", "enabled", "updated"][stage], at: Date.now() / 1000, build: await browser.unibird.testBuild() });
  await browser.unibird.checkMail();
  await browser.unibird.testLifecycle();
})().catch(error => log({ error: String(error) }));
