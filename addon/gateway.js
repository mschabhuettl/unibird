// SPDX-License-Identifier: MPL-2.0
var Gateway = {
  // Every request starts as AnyConnect's does; the gateway cannot parse one without this.
  head: type => `<?xml version="1.0" encoding="UTF-8"?><config-auth client="vpn" type="${type}" aggregate-auth-version="2">` +
    `<version who="vpn">${UNIVERSITY.clientVersion}</version><device-id>linux-64</device-id>`,
  parse(xml) {
    const document = new DOMParser().parseFromString(xml, "application/xml");
    if (document.querySelector("parsererror")) throw new Error("gateway_error");
    return document;
  },
  async post(body, signal) {
    const response = await fetch(UNIVERSITY.gateway, {
      method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
      headers: { "User-Agent": UNIVERSITY.userAgent, "Content-Type": "application/x-www-form-urlencoded", "X-Aggregate-Auth": "1", "X-Transcend-Version": "1" },
      body, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error("gateway_error");
    return this.parse(await response.text());
  },
  async init(signal) {
    const request = certFailed => this.head("init") +
      `<group-select>${UNIVERSITY.group}</group-select>${certFailed ? "<client-cert-fail/>" : ""}` +
      `<group-access>${UNIVERSITY.gateway}</group-access>` +
      `<capabilities><auth-method>single-sign-on-v2</auth-method></capabilities></config-auth>`;
    let document = await this.post(request(false), signal);
    if (document.querySelector("client-cert-request")) document = await this.post(request(true), signal);
    const value = tag => document.querySelector(tag)?.textContent;
    if (value("auth-method") !== "single-sign-on-v2") throw new Error("gateway_error");
    const login = value("sso-v2-login"), final = value("sso-v2-login-final");
    const cookie = value("sso-v2-token-cookie-name"), opaque = document.querySelector("opaque");
    for (const address of [login, final]) {
      const url = new URL(address);
      if (url.origin !== new URL(UNIVERSITY.gateway).origin || url.username || url.password) throw new Error("gateway_error");
    }
    if (!cookie || !opaque) throw new Error("gateway_error");
    return { login, final, cookie, opaque: new XMLSerializer().serializeToString(opaque) };
  },
  async signIn(onWindow, signal, driver = null) {
    const init = await this.init(signal);
    signal.throwIfAborted();
    await browser.cookies.remove({ url: init.final, name: init.cookie });
    signal.throwIfAborted();
    const window = await browser.windows.create({ url: init.login, type: "popup", width: 720, height: 800 });
    onWindow(window.id);
    try {
      const token = await new Promise((resolve, reject) => {
        let busy = false;
        let unknown = 0;
        let loaded = false;
        const finish = (error, value) => {
          clearInterval(timer);
          clearTimeout(timeout);
          clearTimeout(unreachable);
          browser.windows.onRemoved.removeListener(removed);
          signal.removeEventListener("abort", aborted);
          if (error) reject(new Error(error)); else resolve(value);
        };
        const aborted = () => finish("login_cancelled");
        const removed = id => { if (id === window.id) finish("login_cancelled"); };
        const timer = setInterval(async () => {
          if (busy) return;
          busy = true;
          try {
            const tabs = await browser.tabs.query({ windowId: window.id });
            const allowed = [new URL(UNIVERSITY.gateway).origin, UNIVERSITY.loginOrigin];
            loaded ||= tabs.some(tab => tab.status === "complete" && tab.url && allowed.includes(new URL(tab.url).origin));
            if (tabs.some(tab => tab.url?.startsWith("https:") && !allowed.includes(new URL(tab.url).origin))) {
              finish("gateway_error");
              return;
            }
            // Without the tabs permission a page of any other origin has no url: a loaded page
            // without one, seen on two polls in a row, counts as foreign.
            unknown = tabs.some(tab => tab.status === "complete" && !tab.url) ? unknown + 1 : 0;
            if (unknown >= 2) {
              finish("gateway_error");
              return;
            }
            if (driver) {
              for (const tab of tabs) {
                if (tab.status === "complete" && tab.url && new URL(tab.url).origin === UNIVERSITY.loginOrigin) driver.visit(tab);
              }
            }
            if (tabs.some(tab => tab.url?.split("#")[0] === init.final)) {
              const cookie = await browser.cookies.get({ url: init.final, name: init.cookie });
              if (cookie?.value) finish(null, cookie.value);
            }
          } catch (_) { finish("login_cancelled"); }
          finally { busy = false; }
        }, 400);
        const timeout = setTimeout(() => finish("login_timeout"), 600000);
        // A sign-in page that never loads is named, not waited for until the timeout.
        const unreachable = setTimeout(() => { if (!loaded) finish("login_unreachable"); }, 60000);
        browser.windows.onRemoved.addListener(removed);
        signal.addEventListener("abort", aborted, { once: true });
        if (signal.aborted) aborted();
      });
      const escaped = token.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const document = await this.post(this.head("auth-reply") + "<session-token/><session-id/>" +
        init.opaque + `<auth><sso-token>${escaped}</sso-token></auth></config-auth>`, signal);
      // Only a complete answer, its session token at the top and no error anywhere.
      const root = document.documentElement;
      const session = [...root.children].find(child => child.localName === "session-token")?.textContent;
      if (root.localName !== "config-auth" || root.getAttribute("type") !== "complete" || document.querySelector("error") || !session) {
        throw new Error("gateway_error");
      }
      return session;
    } finally {
      await Promise.allSettled([
        browser.cookies.remove({ url: init.final, name: init.cookie }),
        browser.windows.remove(window.id),
      ]);
      onWindow(null);
    }
  },
};
