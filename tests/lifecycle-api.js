// SPDX-License-Identifier: MPL-2.0
async testStage() {
  return Services.prefs.getIntPref("unibird.fixture.stage", 0);
},
async testBuild() {
  return FIXTURE_BUILD;
},
async testLifecycle() {
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const current = await AddonManager.getAddonByID("unibird@mschabhuettl.github.io");
  const stage = Services.prefs.getIntPref("unibird.fixture.stage", 0);
  const emit = (phase, extra = {}) => dump("UNIBIRD_TEST " + JSON.stringify({ phase, at: Date.now() / 1000,
    mapping: Services.prefs.prefHasUserValue("extensions.unibird.mapping"), ...extra }) + "\n");
  const secrets = async () => (await Services.logins.searchLoginsAsync({ origin: "chrome://unibird" })).length;
  const guard = () => ["login_at_startup", "check_new_mail"].map(name => Services.prefs.getBoolPref(`mail.server.server1.${name}`));
  const biff = () => {
    for (const server of MailServices.accounts.allServers) {
      if (server.type === "imap") server.performBiff(null);
    }
  };
  setTimeout(async () => {
    if (stage === 0) {
      Services.prefs.setIntPref("unibird.fixture.stage", 1);
      await current.disable();
      emit("disabled", { secrets: await secrets() });
      biff();
      setTimeout(async () => { await current.enable(); emit("reenabled"); }, 2500);
    } else if (stage === 1) {
      Services.prefs.setIntPref("unibird.fixture.stage", 2);
      // Thunderbird's own periodic check, as it runs about daily: it asks the update address of
      // the manifest (here a local server) and installs what it finds, unattended.
      const { AddonManager: manager, AddonManagerPrivate } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      await AddonManagerPrivate.backgroundUpdateCheck();
      let install = null;
      for (let i = 0; i < 300 && !install; i++) {
        install = (await manager.getAllInstalls()).find(item => item.addon?.id === current.id && item.state === manager.STATE_POSTPONED) ?? null;
        if (!install) await new Promise(resolve => setTimeout(resolve, 100));
      }
      const running = await manager.getAddonByID(current.id);
      emit("postponed", { build: FIXTURE_BUILD, postponed: Boolean(install), version: running.version, guard: guard(),
        states: (await manager.getAllInstalls()).map(item => [item.addon?.id ?? null, item.state, item.error]) });
      // What a user or the outbox might do while the update waits: a folder access on a new
      // connection and a message sent through Thunderbird's own SMTP client, as the send path hands
      // it a prepared message.
      for (const server of MailServices.accounts.allServers) {
        if (server.type === "imap") server.closeCachedConnections();
      }
      biff();
      const identity = MailServices.accounts.getAccount("account1").identities[0];
      const message = Services.dirsvc.get("TmpD", Ci.nsIFile);
      message.append("unibird-waiting.eml");
      await IOUtils.writeUTF8(message.path, `From: ${identity.email}\r\nTo: waiting@uni.test\r\nSubject: waiting\r\n` +
        "Message-ID: <waiting@uni.test>\r\n\r\nsent while the update waits\r\n");
      MailServices.outgoingServer.getServerByIdentity(identity).sendMailMessage(message,
        MailServices.headerParser.parseEncodedHeaderW("waiting@uni.test"), [], identity, identity.email, "", null, false,
        "<waiting@uni.test>", { QueryInterface: ChromeUtils.generateQI(["nsIMsgOutgoingListener"]), onSendStart() {},
          onSendStop(_server, status) { emit("waitingSent", { status }); } });
      setTimeout(async () => {
        emit("waitingLate", { build: FIXTURE_BUILD, version: (await manager.getAddonByID(current.id)).version, guard: guard() });
        // The new version starts its Experiment late at the next start: Thunderbird's own fetching
        // at start must wait for it. A regular quit: the next start applies the update.
        Services.prefs.setIntPref("unibird.fixture.delay", 8000);
        Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
      }, 5000);
    } else {
      Services.prefs.clearUserPref("unibird.fixture.delay");
      emit("restarted", { guard: guard() });
      await current.uninstall();
      emit("removed");
      biff();
      setTimeout(async () => emit("lifecycleComplete", { secrets: await secrets() }), 3000);
    }
  }, 2500);
},
