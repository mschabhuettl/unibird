// SPDX-License-Identifier: MPL-2.0
async testStage() {
  return Services.prefs.getIntPref("unibird.fixture.stage", 0);
},
async testBuild() {
  return FIXTURE_BUILD;
},
async testLifecycle(updatePath) {
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const current = await AddonManager.getAddonByID("unibird@mschabhuettl.github.io");
  const stage = Services.prefs.getIntPref("unibird.fixture.stage", 0);
  const emit = (phase, extra = {}) => dump("UNIBIRD_TEST " + JSON.stringify({ phase, at: Date.now() / 1000,
    mapping: Services.prefs.prefHasUserValue("extensions.unibird.mapping"), ...extra }) + "\n");
  const secrets = async () => (await Services.logins.searchLoginsAsync({ origin: "chrome://unibird" })).length;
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
      const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      file.initWithPath(updatePath);
      const install = await AddonManager.getInstallForFile(file);
      // The new version starts its Experiment late: a wide gap between the two versions.
      Services.prefs.setIntPref("unibird.fixture.delay", 8000);
      await install.install();
      Services.prefs.clearUserPref("unibird.fixture.delay");
      const guard = () => ["login_at_startup", "check_new_mail"].map(name => Services.prefs.getBoolPref(`mail.server.server1.${name}`));
      emit("gap", { guard: guard() });
      // What a user or the outbox might do in the gap: a folder access and a message sent
      // through Thunderbird's own SMTP client, as the send path hands it a prepared message.
      biff();
      const identity = MailServices.accounts.getAccount("account1").identities[0];
      const message = Services.dirsvc.get("TmpD", Ci.nsIFile);
      message.append("unibird-gap.eml");
      await IOUtils.writeUTF8(message.path, `From: ${identity.email}\r\nTo: gap@uni.test\r\nSubject: gap\r\n` +
        "Message-ID: <gap@uni.test>\r\n\r\nsent in the update gap\r\n");
      MailServices.outgoingServer.getServerByIdentity(identity).sendMailMessage(message,
        MailServices.headerParser.parseEncodedHeaderW("gap@uni.test"), [], identity, identity.email, "", null, false,
        "<gap@uni.test>", { QueryInterface: ChromeUtils.generateQI(["nsIMsgOutgoingListener"]), onSendStart() {},
          onSendStop(_server, status) { emit("gapSent", { status }); } });
      setTimeout(() => emit("gapLate", { guard: guard() }), 5000);
    } else {
      await current.uninstall();
      emit("removed");
      biff();
      setTimeout(async () => emit("lifecycleComplete", { secrets: await secrets() }), 3000);
    }
  }, 2500);
},
