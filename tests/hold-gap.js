// SPDX-License-Identifier: MPL-2.0
// Runs from the start-up hook of the new version, before its Experiment starts: what a user or
// the outbox does while the old version's hold stands.
function holdGap(scenario, limit) {
  const emit = (phase, extra = {}) => dump("UNIBIRD_TEST " + JSON.stringify({ phase, at: Date.now() / 1000, ...extra }) + "\n");
  const collect = () => { for (let i = 0; i < 3; i++) { Cu.forceGC(); Cu.forceCC(); } };
  let sent = 0;
  // A folder access on a new connection and a message through Thunderbird's own SMTP client.
  const access = async phase => {
    collect();
    for (const server of MailServices.accounts.allServers) {
      if (server.type === "imap") { server.closeCachedConnections(); server.performBiff(null); }
    }
    const identity = MailServices.accounts.getAccount("account1").identities[0];
    const file = Services.dirsvc.get("TmpD", Ci.nsIFile);
    file.append(`unibird-${phase}.eml`);
    const id = `<${phase}-${++sent}@uni.test>`;
    await IOUtils.writeUTF8(file.path, `From: ${identity.email}\r\nTo: ${phase}@uni.test\r\nSubject: ${phase}\r\nMessage-ID: ${id}\r\n\r\n${phase}\r\n`);
    MailServices.outgoingServer.getServerByIdentity(identity).sendMailMessage(file, MailServices.headerParser.parseEncodedHeaderW(`${phase}@uni.test`),
      [], identity, identity.email, "", null, false, id, { QueryInterface: ChromeUtils.generateQI(["nsIMsgOutgoingListener"]), onSendStart() {},
        onSendStop(_server, status) { emit(phase + "Sent", { status }); } });
    emit(phase);
  };
  const at = (seconds, step) => setTimeout(() => step().catch(error => emit("gapError", { error: String(error) })), seconds * 1000);
  const quit = () => Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
  at(1.5, () => access("gap"));
  if (scenario === "failed") {
    // The new version never registers: the hold stands until its limit, then mail goes direct.
    at(limit / 1000 - 8, () => access("beforeLimit"));
    at(limit / 1000 + 4, () => access("afterLimit"));
    at(limit / 1000 + 12, async () => quit());
  } else if (scenario === "off") {
    at(12, async () => quit());
  } else if (scenario === "uninstall" || scenario === "disable") {
    at(4, async () => {
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      const addon = await AddonManager.getAddonByID("unibird@mschabhuettl.github.io");
      await (scenario === "uninstall" ? addon.uninstall() : addon.disable());
      emit("uninstalled");
    });
    at(7, () => access("afterRemoval"));
    at(15, async () => quit());
  }
}
