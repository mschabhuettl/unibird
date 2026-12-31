// SPDX-License-Identifier: MPL-2.0
// Test-only Experiment functions, injected by tests/thunderbird.py. Never shipped.
async testLog(value) {
  dump("UNIBIRD_TEST " + value + "\n");
},
async testConsole(start) {
  return Services.console.getMessageArray().map(message => message.message).filter(text => text.startsWith(start));
},
async testBiff() {
  for (const server of MailServices.accounts.allServers) {
    if (server.type === "imap") server.performBiff(null);
  }
},
async testSetPref(name, value) {
  Services.prefs.setStringPref(name, value);
},
async testAddLogin(password) {
  const server = MailServices.accounts.getAccount("account1").incomingServer;
  const origin = "imap://" + (server.hostName ?? server.hostname);
  const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
  login.init(origin, null, origin, server.username, password, "", "");
  await Services.logins.addLoginAsync(login);
},
// An HTTP channel opened like a remote image in an HTML message; resolves with its status.
async testHttp(url) {
  const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
  const channel = NetUtil.newChannel({ uri: url, loadUsingSystemPrincipal: true, contentPolicyType: Ci.nsIContentPolicy.TYPE_IMAGE });
  return new Promise(resolve => {
    channel.asyncOpen({
      onStartRequest() {},
      onDataAvailable(_request, stream, _offset, count) { NetUtil.readInputStreamToString(stream, count); },
      onStopRequest(_request, status) {
        resolve(Object.keys(Cr).find(name => Cr[name] === status) || String(status));
      },
    });
  });
},
async testPrefs(names) {
  const read = name => {
    const type = Services.prefs.getPrefType(name);
    return type === Services.prefs.PREF_BOOL ? Services.prefs.getBoolPref(name) :
      type === Services.prefs.PREF_INT ? Services.prefs.getIntPref(name) :
      type === Services.prefs.PREF_STRING ? Services.prefs.getStringPref(name) : null;
  };
  return Object.fromEntries(names.map(name => [name, read(name)]));
},
// Creates an IMAP account with its identity and outgoing server through Thunderbird's own
// account setup back end, in its order; returns the new identity's key. Its IMAP port is opened
// in the same call, right after.
async testCreateAccount(host, imapPort, smtpPort, email) {
  const { AccountConfig } = ChromeUtils.importESModule("resource:///modules/accountcreation/AccountConfig.sys.mjs");
  const { CreateInBackend } = ChromeUtils.importESModule("resource:///modules/accountcreation/CreateInBackend.sys.mjs");
  const config = new AccountConfig();
  Object.assign(config.incoming, { type: "imap", hostname: host, port: imapPort, username: "fixture", password: "fixture",
    socketType: 3, auth: Ci.nsMsgAuthMethod.passwordCleartext });
  Object.assign(config.outgoing, { type: "smtp", hostname: host, port: smtpPort, socketType: 2, auth: Ci.nsMsgAuthMethod.none });
  config.identity = { realname: "Test", emailAddress: email };
  const account = await CreateInBackend.createAccountInBackend(config);
  const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
  // TLS, as the fixture's IMAP server records a connection after its handshake.
  NetUtil.newChannel({ uri: `https://${host}:${imapPort}/`, loadUsingSystemPrincipal: true })
    .asyncOpen({ onStartRequest() {}, onDataAvailable() {}, onStopRequest() {} });
  return account.defaultIdentity.key;
},
// Creates an account and, with remove, removes it again; returns the keys handed out.
async testKeyReuse(remove) {
  const account = MailServices.accounts.createAccount();
  // What an account without a server gives.
  let empty;
  try { empty = account.incomingServer === null ? "null" : String(account.incomingServer); } catch (error) { empty = `throws ${error}`; }
  account.incomingServer = MailServices.accounts.createIncomingServer("keys", "keys.test", "imap");
  const keys = { account: account.key, server: account.incomingServer.key, empty };
  if (remove) MailServices.accounts.removeAccount(account, true);
  return keys;
},
// Adds to an account an identity with an outgoing server of its own; returns the identity's key.
// connect: a port of host opened in the same call, right after the identity is added.
async testAddIdentity(accountKey, host, port, socketType, email, connect) {
  // Listed first, as Thunderbird's own UI has by then: created on a list nothing read yet, the
  // service would hold only the new server.
  void MailServices.outgoingServer.servers;
  const smtp = MailServices.outgoingServer.createServer("smtp").QueryInterface(Ci.nsISmtpServer);
  smtp.hostname = host;
  smtp.port = port;
  smtp.socketType = socketType;
  smtp.authMethod = Ci.nsMsgAuthMethod.none;
  const identity = MailServices.accounts.createIdentity();
  identity.email = email;
  identity.fullName = "Test";
  identity.smtpServerKey = smtp.key;
  identity.valid = true;
  MailServices.accounts.getAccount(accountKey).addIdentity(identity);
  if (connect) {
    const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
    NetUtil.newChannel({ uri: `http://${host}:${connect}/`, loadUsingSystemPrincipal: true })
      .asyncOpen({ onStartRequest() {}, onDataAvailable() {}, onStopRequest() {} });
  }
  return identity.key;
},
// Whether the main mail window and its msgWindow exist (also under --headless); Thunderbird 162
// has no nsIMsgWindow at all.
async testMailWindow() {
  const window = Services.wm.getMostRecentWindow("mail:3pane");
  return { window: Boolean(window), msgWindow: Boolean(window?.msgWindow), msgWindowInterface: Boolean(Ci.nsIMsgWindow) };
},
// Logs every window and every common dialog that opens; a dialog is cancelled at once, so
// nothing waits for an answer.
async testWatchPrompt() {
  const log = value => dump("UNIBIRD_TEST " + JSON.stringify({ ...value, at: Date.now() / 1000 }) + "\n");
  Services.obs.addObserver({ observe(subject, topic) {
    const args = subject.Dialog?.args || subject.args || {};
    log({ prompt: topic, uri: subject.document?.documentURI, type: args.promptType, title: args.title, text: args.text });
    setTimeout(() => {
      try { subject.document.querySelector("dialog").cancelDialog(); } catch (error) { log({ cancelError: String(error) }); }
    }, 0);
  } }, "common-dialog-loaded");
  Services.obs.addObserver({ observe(_subject, topic) { log({ prompt: topic }); } }, "tabmodal-dialog-loaded");
  Services.ww.registerNotification({ observe(subject, topic) {
    if (topic !== "domwindowopened") return;
    subject.addEventListener("load", () => log({ window: subject.document.documentURI }), { once: true });
  } });
},
