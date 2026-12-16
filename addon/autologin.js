// SPDX-License-Identifier: MPL-2.0
// Optional automatic sign-in (off by default). The password stays in Thunderbird's
// password store; the one-time code comes from the user's own 2FAuth server or is
// computed in the add-on from a secret that also lives only in the password store.
// How many used codes are recognised by their hash: as many as sign-ins of several days.
const USED_CODES = 32;
var AutoLogin = {

  async settings() {
    const stored = await browser.storage.local.get(["autoLogin", "trustDevice", "twofa", "otpSource"]);
    const twofa = stored.twofa;
    const source = stored.otpSource === "local" ? "local" : "twofa";
    const valid = stored.autoLogin === true && (source === "local" ? await browser.unibird.hasSecret("totp") :
      Boolean(twofa && Number.isInteger(twofa.id) && this.origin(twofa.base)) && await browser.unibird.hasSecret("twofa"));
    return { on: stored.autoLogin === true && Boolean(valid), trust: stored.trustDevice === true, twofa, source };
  },

  origin(base) {
    try {
      const url = new URL(base);
      return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
    } catch (_) { return null; }
  },

  // Host permission pattern for the 2FAuth server; match patterns carry no port.
  pattern(base) {
    return this.origin(base) ? `https://${new URL(base).hostname}/*` : null;
  },

  async fetchCode(settings, signal) {
    if (settings.source === "local") {
      const stored = await browser.unibird.secret("totp");
      if (!stored) throw new Error("auto_code");
      const config = JSON.parse(stored);
      return { password: await Totp.code(config), period: config.period };
    }
    // Address and token are read together; settings changed since this sign-in began end
    // the automation, so a new token never goes to the old server.
    const twofa = settings.twofa;
    const same = async () => {
      const { twofa: current } = await browser.storage.local.get("twofa");
      return current?.base === twofa.base && current?.id === twofa.id;
    };
    const before = await same();
    const stored = await browser.unibird.secret("twofa");
    if (!before || !await same()) throw new Error("auto_stopped");
    if (!stored) throw new Error("auto_code");
    // The token is stored with the server it was given for and goes nowhere else.
    let bound = null;
    try { bound = JSON.parse(stored); } catch (_) { /* Not a bound token. */ }
    if (bound?.base !== twofa.base || typeof bound.token !== "string") throw new Error("auto_stopped");
    const token = bound.token;
    const base = twofa.base.replace(/\/+$/, "");
    const response = await fetch(`${base}/api/v1/twofaccounts/${twofa.id}/otp`, {
      credentials: "omit", cache: "no-store", redirect: "error",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    if (!response.ok) throw new Error("auto_code");
    const { password, period } = await response.json();
    if (typeof password !== "string" || !/^\d{6,8}$/.test(password)) throw new Error("auto_code");
    return { password, period: Number.isInteger(period) && period > 0 && period <= 300 ? period : 30 };
  },

  pause(ms, signal) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("login_cancelled")); }, { once: true });
    });
  },

  // A code is used once, also across a restart and a moved clock. Stored are a time a full
  // period after the use (by then the code's window has ended on any server clock) and hashes
  // of the last USED_CODES codes with a random value of this installation, never the codes. A stored time
  // more than one period ahead comes from a clock that was ahead and is ignored.
  lastCode: null,

  async codeHash(code) {
    let { codeSalt } = await browser.storage.local.get("codeSalt");
    if (typeof codeSalt !== "string") {
      codeSalt = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, "0")).join("");
      await browser.storage.local.set({ codeSalt });
    }
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${codeSalt}:${code}`));
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  },

  async nextCode(settings, signal) {
    for (let round = 0; round < 3; round++) {
      const { password, period } = await this.fetchCode(settings, signal);
      const window = period * 1000;
      const stored = await browser.storage.local.get(["usedUntil", "usedHashes"]);
      const used = Array.isArray(stored.usedHashes) ? stored.usedHashes : [];
      const usedUntil = Number.isFinite(stored.usedUntil) && stored.usedUntil <= Date.now() + window ? stored.usedUntil : 0;
      const hash = await this.codeHash(password);
      if (Date.now() >= usedUntil && password !== this.lastCode && !used.includes(hash)) {
        this.lastCode = password;
        // The last USED_CODES codes, as salted hashes: also an earlier code is recognised.
        await browser.storage.local.set({ usedUntil: Date.now() + window, usedHashes: [...used, hash].slice(-USED_CODES) });
        return password;
      }
      const next = Math.max(usedUntil, Math.floor(Date.now() / window) * window + window);
      await this.pause(next - Date.now() + 1000, signal);
    }
    throw new Error("auto_code");
  },

  // One driver per sign-in window. visit() is called for every loaded page of the
  // sign-in host; any page that is not one of the three known ones stops the driver.
  driver({ username, settings, signal, onStop }) {
    const state = { stopped: false, busy: false, login: 0, codes: 0, trust: 0 };
    const stop = reason => {
      if (state.stopped) return;
      state.stopped = true;
      onStop(reason);
    };
    // Ended from outside (settings changed, window closed): nothing is filled any more.
    signal.addEventListener("abort", () => { state.stopped = true; }, { once: true });
    const fill = async (tab, message) => {
      if (state.stopped) return;
      const place = { origin: UNIVERSITY.loginOrigin, path: UNIVERSITY.loginPath };
      if (!await browser.tabs.sendMessage(tab.id, { ...message, ...place })) throw new Error("auto_page_changed");
    };
    return {
      get stopped() { return state.stopped; },
      async visit(tab) {
        if (state.stopped || state.busy) return;
        state.busy = true;
        try {
          // Only pages of the known realm are ever touched.
          if (!new URL(tab.url).pathname.startsWith(UNIVERSITY.loginPath)) return stop("auto_page_changed");
          const [page] = await browser.tabs.executeScript(tab.id, { file: "fill.js" });
          if (page === "seen") return;
          if (page === "login") {
            // The sign-in page coming back means the password was refused: never retry it.
            if (state.login++) return stop("auto_login_refused");
            const password = await browser.unibird.password();
            if (!password) return stop("auto_no_password");
            await fill(tab, { page, username, password });
          } else if (page === "otp") {
            // Second automatic code at most; a refused second code needs the user.
            // A refused computed code most often means a wrong clock on this computer.
            if (state.codes >= 2) return stop(settings.source === "local" ? "auto_code_refused_clock" : "auto_code_refused");
            state.codes++;
            const code = await AutoLogin.nextCode(settings, signal);
            if (signal.aborted) return;
            await fill(tab, { page, code });
          } else if (page === "trust") {
            if (state.trust++) return stop("auto_stopped");
            await fill(tab, { page, trust: settings.trust });
          } else {
            stop("auto_page_changed");
          }
        } catch (error) {
          if (!signal.aborted) stop(error.message?.startsWith("auto_") ? error.message : "auto_stopped");
        } finally {
          state.busy = false;
        }
      },
    };
  },
};
