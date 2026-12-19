// SPDX-License-Identifier: MPL-2.0
async testStage() {
  return Services.prefs.getIntPref("unibird.fixture.stage", 0);
},
async testBuild() {
  return FIXTURE_BUILD;
},
async testLifecycle() {
  const { AddonManager: manager, AddonManagerPrivate } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const emit = (phase, extra = {}) => dump("UNIBIRD_TEST " + JSON.stringify({ phase, at: Date.now() / 1000, ...extra }) + "\n");
  const stage = Services.prefs.getIntPref("unibird.fixture.stage", 0);
  if (stage > 0) {
    // The new version runs and is connected: done, after the old hold's limit where its timer
    // closes the dead port the announcement left bound.
    const handedOver = ["now", "exception"].includes(Services.prefs.getStringPref("unibird.fixture.scenario", ""));
    setTimeout(() => Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit), handedOver ? HOLD_LIMIT + 5000 : 3000);
    return;
  }
  // The new version's start reports itself as "updated".
  Services.prefs.setIntPref("unibird.fixture.stage", 2);
  // Thunderbird's own check finds the update; it waits, as an update listener is registered.
  await AddonManagerPrivate.backgroundUpdateCheck();
  let install = null;
  for (let i = 0; i < 300 && !install; i++) {
    install = (await manager.getAllInstalls()).find(item => item.addon?.id === "unibird@mschabhuettl.github.io" && item.state === manager.STATE_POSTPONED) ?? null;
    if (!install) await new Promise(resolve => setTimeout(resolve, 100));
  }
  emit("postponed", { postponed: Boolean(install) });
  const scenario = Services.prefs.getStringPref("unibird.fixture.scenario");
  if (scenario === "off") {
    // Switched off for the account by the user: its mail goes direct, an update holds nothing.
    mapping.enabled = false;
    save();
  }
  // What the new version's start does in the test: its Experiment starts 8 s late, or never
  // within the run; its start-up hook does what a user does meanwhile.
  Services.prefs.setIntPref("unibird.fixture.delay", ["failed", "uninstall", "disable"].includes(scenario) ? 600000 : 8000);
  Services.prefs.setStringPref("unibird.fixture.gap", scenario);
  setTimeout(() => {
    emit("updateNow");
    // "Update Now" in the Add-ons Manager, as the add-on card calls it.
    install.continuePostponedInstall();
  }, 2000);
},
