// SPDX-License-Identifier: MPL-2.0
// Drives the Experiment directly; FIXTURE is prepended by tests/thunderbird.py.
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function log(value) { browser.unibird.testLog(JSON.stringify(value)); }
async function send(identityId) {
  const tab = await browser.compose.beginNew({ identityId, to: "recipient@other.test", subject: "fixture", plainTextBody: "fixture body", isPlainText: true });
  await pause(500);
  return browser.compose.sendMessage(tab.id, { mode: "sendNow" });
}
(async () => {
  await pause(FIXTURE.delay ? FIXTURE.delay + 1000 : 1500);
  if (FIXTURE.prompt) {
    // Once the main window stands: every dialog watched, then connected and the add-on's own fetch.
    let window;
    for (let tries = 0; tries < 40 && !((window = await browser.unibird.testMailWindow()).window && (window.msgWindow || !window.msgWindowInterface)); tries++) await pause(500);
    log({ mailWindow: window });
    await browser.unibird.testWatchPrompt();
    await browser.unibird.choose("account1", true);
    log({ probe: await browser.unibird.setPort(FIXTURE.proxy) });
    log({ checkMail: Date.now() / 1000 });
    await browser.unibird.checkMail(true);
    await pause(15000);
    log({ console: await browser.unibird.testConsole("UniBird: fetch after connecting") });
    log({ promptDone: true });
    return;
  }
  // A restart run chooses only at its first start.
  const restarted = FIXTURE.restart && (await browser.unibird.testPrefs(["unibird.fixture.restarted"]))["unibird.fixture.restarted"];
  if (FIXTURE.choose && !restarted) await browser.unibird.choose("account1", !FIXTURE.off);
  log({ inspection: await browser.unibird.inspect() });
  if (FIXTURE.keys) {
    // Created and removed twice, then after a restart created once more.
    const first = !(await browser.unibird.testPrefs(["unibird.fixture.restarted"]))["unibird.fixture.restarted"];
    const keys = [await browser.unibird.testKeyReuse(first)];
    if (first) keys.push(await browser.unibird.testKeyReuse(true));
    log({ keys });
    return;
  }
  if (FIXTURE.becomes) {
    // An account that is no university account gains a university identity; its endpoint is
    // opened in the same privileged call, then its mail is tried.
    const { host, spare } = FIXTURE.becomes;
    const at = Date.now() / 1000;
    const identity = await browser.unibird.testAddIdentity("account1", host, spare, 2, "new@edu.uni-graz.at", spare);
    log({ added: identity, at });
    browser.unibird.testBiff();
    send("id2").then(() => log({ sent: "other" }), error => log({ sendError: String(error) }));
    send(identity).then(() => log({ sent: "uni" }), error => log({ sendError: String(error) }));
    setInterval(() => browser.unibird.testBiff(), 3000);
    return;
  }
  if (FIXTURE.create) {
    // A university account set up while the add-on runs; then its mail is tried at once.
    const { host, imap, smtp, email } = FIXTURE.create;
    const identity = await browser.unibird.testCreateAccount(host, imap, smtp, email);
    log({ created: identity });
    await pause(500);
    log({ inspection: await browser.unibird.inspect() });
    await browser.unibird.testBiff();
    send(identity).then(() => log({ sent: "uni" }), error => log({ sendError: String(error) }));
    send("id2").then(() => log({ sent: "other" }), error => log({ sendError: String(error) }));
    setInterval(() => browser.unibird.testBiff(), 5000);
    return;
  }
  // Start-up runs only watch Thunderbird's own connections.
  if (FIXTURE.quiet) return;
  log({ probe: await browser.unibird.setPort(FIXTURE.up ? FIXTURE.proxy : 0) });
  await browser.unibird.checkMail();
  if (FIXTURE.addserver) {
    // While connected, the confirmed account gains an identity whose outgoing server is a new
    // endpoint: the same university host and port, without STARTTLS.
    await pause(2000);
    const { host, port, email } = FIXTURE.addserver;
    // At once, before anything of the add-on is asked: only its own watchers act. The second
    // identity's outgoing server is a port no rule covers, opened in the same privileged call.
    const at = Date.now() / 1000;
    const identity = await browser.unibird.testAddIdentity("account1", host, port, 0, email);
    await browser.unibird.testAddIdentity("account1", host, FIXTURE.addserver.spare, 2, email, FIXTURE.addserver.spare);
    log({ added: identity, at });
    browser.unibird.testBiff();
    send(identity).then(() => log({ sent: "added" }), error => log({ sendError: String(error) }));
    send("id1").then(() => log({ sent: "uni" }), error => log({ sendError: String(error) }));
    const stored = (await browser.unibird.testPrefs(["extensions.unibird.mapping"]))["extensions.unibird.mapping"];
    log({ stored: JSON.parse(stored), candidates: await browser.unibird.candidates() });
    setInterval(() => browser.unibird.testBiff(), 3000);
    return;
  }
  await browser.unibird.testBiff();
  try { log({ https: (await fetch(FIXTURE.https, { cache: "no-store" })).status }); } catch (error) { log({ httpsError: String(error) }); }
  if (FIXTURE.failover) {
    // Proxy failover: HTTP channels to the mapped mail ports fail at the proxy; IMAP and SMTP follow at once.
    send("id2").then(() => log({ sent: "other" }), error => log({ sendError: String(error) }));
    log({ prefs: await browser.unibird.testPrefs(["network.proxy.failover_direct", "network.proxy.failover_timeout",
      "network.proxy.type", "network.proxy.retry_failed_proxies"]) });
    for (let round = 0; round < FIXTURE.failover; round++) {
      const results = [];
      for (const port of FIXTURE.mailPorts) results.push(await browser.unibird.testHttp(`http://${FIXTURE.host}:${port}/`));
      browser.unibird.testBiff();
      if (round % 3 === 0) send("id1").catch(() => {});
      await pause(200);
      browser.unibird.testBiff();
      log({ round, http: results });
      await pause(4800);
    }
    log({ failoverDone: true });
    return;
  }
  send("id1").then(() => log({ sent: "uni" }), error => log({ sendError: String(error) }));
  send("id2").then(() => log({ sent: "other" }), error => log({ sendError: String(error) }));
  setInterval(() => browser.unibird.testBiff(), 10000);
})().catch(error => log({ error: String(error), stack: error.stack }));
