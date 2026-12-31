// SPDX-License-Identifier: MPL-2.0
const t = key => browser.i18n.getMessage(key);
const send = (action, rest = {}) => browser.runtime.sendMessage({ action, ...rest });
const notice = key => { document.getElementById("error").textContent = t(key); };
document.documentElement.lang = t("lang");
for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = t(element.dataset.i18n);
for (const element of document.querySelectorAll("[data-action]")) {
  element.addEventListener("click", async () => {
    element.disabled = true;
    try {
      if (element.dataset.action === "rescan") await render(true);
      else { await send(element.dataset.action); await render(); }
    } catch (_) { notice("setup_error"); }
    finally { element.disabled = false; }
  });
}
async function render(rescan = false) {
  const view = await send("view");
  const status = document.getElementById("status");
  if (status) {
    const symbol = view.key === "connected" ? "●" : view.key === "signing_in" ? "◷" : view.key === "error" ? "⚠" : "○";
    // A "No proxy for" entry first: mail goes direct whatever the tunnel does.
    status.textContent = view.bypass ? `⚠ ${t("bypassed")}; ${t(view.key === "connected" ? "tunnel_running" : view.key)}` : `${symbol} ${t(view.key)}`;
    document.getElementById("address").textContent = view.address || t("no_selection");
    document.getElementById("checked").textContent = t("last_check") + " " + (view.checked ? new Date(view.checked).toLocaleTimeString() : t("never"));
    document.getElementById("expires").textContent = view.key === "connected" ?
      (view.expires ? t("session_until") + " " + new Date(view.expires).toLocaleString() : t("session_unknown")) : "";
    // Several refused connections may be another program at work on this computer: named, not hidden.
    document.getElementById("error").textContent = view.bypass ? browser.i18n.getMessage("bypassed_help", [view.bypass]) :
      view.error ? t(view.error) : view.refused >= 3 ? browser.i18n.getMessage("refused_connections", [String(view.refused)]) : "";
    const action = document.getElementById("primary");
    // A running tunnel of this profile can always be ended.
    action.dataset.action = view.stopPending || view.running || ["connected", "signing_in"].includes(view.key) ? "disconnect" : "connect";
    action.textContent = t(view.key === "expired" && action.dataset.action === "connect" ? "sign_again" : action.dataset.action);
    action.disabled = action.dataset.action === "connect" && ["account_missing", "reconfirm", "helper_missing", "disabled"].includes(view.key);
    // An older helper still carries mail, the way before the Unix socket: a hint to update it.
    document.getElementById("helperHint").hidden = view.key !== "helper_missing" && !view.outdated;
    document.getElementById("helperWhere").textContent = view.key !== "helper_missing" && view.outdated ? t("helper_outdated") :
      view.sandbox ? browser.i18n.getMessage("helper_sandbox", [view.sandbox]) : t("helper_where");
  }
  const experiments = document.getElementById("experiments");
  if (experiments) {
    // Only on Thunderbird's release channel, where the block is announced; entered only by a click.
    experiments.hidden = view.allowance?.channel !== "release";
    document.getElementById("experimentsState").textContent = t(view.allowance?.allowed ? "experiments_entered" : "experiments_not_entered");
    document.getElementById("allowButton").hidden = Boolean(view.allowance?.allowed);
    document.getElementById("disallowButton").hidden = !view.allowance?.allowed;
  }
  const reason = document.getElementById("reason");
  if (reason) {
    // Held by a "No proxy for" entry: that is the cause, and connecting changes nothing.
    reason.textContent = view.bypass ? browser.i18n.getMessage("bypassed_help", [view.bypass]) : t("blocked");
    document.getElementById("connect").hidden = Boolean(view.bypass);
  }
  const select = document.getElementById("accounts");
  if (select && (rescan || !select.dataset.loaded)) {
    select.dataset.loaded = "yes";
    select.replaceChildren(new Option(t("choose_account"), ""));
    for (const candidate of view.candidates) {
      // The confirmed account may have lost its university identity; it is still listed to be switched off.
      const email = (candidate.identities.find(identity => Policy.isUniversity(identity.email || "", UNIVERSITY.domain)) ?? candidate.identities[0])?.email ?? "";
      // Address, account name and server: two accounts with the same address stay apart.
      // Outgoing servers off the university list send without the tunnel.
      const outside = candidate.outside?.length ? `; ${t("outside_tunnel")}: ${candidate.outside.join(", ")}` : "";
      const problem = candidate.reconfirm ? `; ${t("reconfirm_hint")}` : candidate.error ? `; ${t("account_problem")}` : "";
      select.add(new Option(`${email} (${candidate.name}, ${candidate.host}${outside}${problem})`, candidate.id));
    }
    // One hit is shown preselected and still has to be confirmed; several hits need a choice.
    if (view.candidates.some(candidate => candidate.id === view.selected)) select.value = view.selected;
    else if (view.candidates.length === 1) select.value = view.candidates[0].id;
    document.getElementById("enabled").checked = view.enabled;
    document.getElementById("empty").hidden = view.candidates.length !== 0;
    document.getElementById("choice").hidden = view.candidates.length === 0;
  }
}
document.getElementById("choice")?.addEventListener("submit", async event => {
  event.preventDefault();
  // Said beside the choice, and the list read again: a hint it showed may be gone.
  const chosen = document.getElementById("chosen");
  const enabledNow = document.getElementById("enabled").checked;
  try {
    await send("choose", { accountId: document.getElementById("accounts").value, enabled: enabledNow });
    chosen.textContent = t(enabledNow ? "choice_saved_on" : "choice_saved_off");
  } catch (_) { chosen.textContent = t("setup_error"); }
  await render(true).catch(() => {});
});
const auto = document.getElementById("auto");
if (auto) {
  let saved = null;
  let active = false;
  let activeSource = "twofa";
  // The secret for computed codes is never shown again: only whether one is stored.
  const showOtp = async () => {
    const stored = await browser.unibird.hasSecret("totp");
    document.getElementById("otpStatus").textContent = t(stored ? "otp_stored" : "otp_missing");
    document.getElementById("otpDelete").hidden = !stored;
  };
  const dropTwofa = async () => {
    const { twofa } = await browser.storage.local.get("twofa");
    await browser.unibird.removeSecret("twofa");
    await browser.storage.local.remove("twofa");
    saved = null;
    const pattern = twofa && AutoLogin.pattern(twofa.base);
    if (pattern) await browser.permissions.remove({ origins: [pattern] });
    auto.elements.twofaBase.value = auto.elements.twofaId.value = auto.elements.twofaToken.value = "";
  };
  // Only the chosen source's fields are shown; the others are disabled, so they hold nothing up.
  const showSource = () => {
    const local = auto.elements.otpSource.value === "local";
    for (const [id, hide] of [["twofaFields", local], ["localFields", !local]]) {
      const group = document.getElementById(id);
      group.hidden = group.disabled = hide;
    }
  };
  auto.addEventListener("change", event => { if (event.target === auto.elements.otpSource) showSource(); });
  browser.storage.local.get(["autoLogin", "trustDevice", "twofa", "otpSource"]).then(stored => {
    saved = stored.twofa || null;
    active = stored.autoLogin === true;
    activeSource = stored.otpSource === "local" ? "local" : "twofa";
    auto.elements.autoLogin.checked = active;
    auto.elements.trustDevice.value = stored.trustDevice === true ? "yes" : "no";
    auto.elements.otpSource.value = stored.otpSource === "local" ? "local" : "twofa";
    auto.elements.twofaBase.value = stored.twofa?.base || "";
    auto.elements.twofaId.value = stored.twofa?.id || "";
    showSource();
  });
  showOtp().catch(() => {});
  // Every change runs under the background's settings lock: one options page at a time, and
  // no sign-in reads the settings meanwhile. The stored state is checked under it.
  // The lock belongs to this page's port: closing the page gives it back.
  const settingsPort = browser.runtime.connect({ name: "settings" });
  let lockRequests = 0;
  const locked = async change => {
    const request = ++lockRequests;
    await new Promise(resolve => {
      const listener = message => {
        if (message?.locked !== request) return;
        settingsPort.onMessage.removeListener(listener);
        resolve();
      };
      settingsPort.onMessage.addListener(listener);
      settingsPort.postMessage({ lock: request });
    });
    try { await change(); } finally { settingsPort.postMessage({ unlock: request }); }
  };
  document.getElementById("otpDelete").addEventListener("click", async () => {
    try {
      await locked(async () => {
        await browser.runtime.sendMessage({ action: "settings" });
        await browser.unibird.removeSecret("totp");
      });
      await showOtp();
      notice("saved");
    } catch (_) { notice("setup_error"); }
  });
  auto.addEventListener("submit", async event => {
    event.preventDefault();
    const fields = auto.elements;
    const trustDevice = fields.trustDevice.value === "yes";
    const secret = fields.otpSecret.value;
    fields.otpSecret.value = "";
    // A sign-in running with the old settings ends before anything changes, and only once the
    // new settings have been found valid: a refused save leaves it alone.
    const stop = () => browser.runtime.sendMessage({ action: "settings" });
    try {
      if (fields.autoLogin.checked) {
        // The consent is confirmed once, when switching on, and again when moving to computed codes.
        const moving = fields.otpSource.value === "local" && activeSource !== "local";
        if ((!active || moving) && !fields.autoConsent.checked) throw new Error("auto_consent");
        if (fields.otpSource.value === "local") {
          const parsed = secret.trim() ? Totp.parse(secret) : null;
          await locked(async () => {
            if (!parsed && !await browser.unibird.hasSecret("totp")) throw new Error("otp_invalid");
            await stop();
            if (parsed) await browser.unibird.setSecret("totp", JSON.stringify(parsed));
            await dropTwofa();
            await browser.storage.local.set({ autoLogin: true, trustDevice, otpSource: "local" });
          });
          activeSource = "local";
        } else {
          const base = fields.twofaBase.value.trim();
          const origin = AutoLogin.origin(base);
          const id = Number(fields.twofaId.value);
          // The token lives in the password store; an empty field keeps it for the same server.
          const token = fields.twofaToken.value;
          if (!origin || !(token || saved?.base === base) || !Number.isInteger(id) || id < 1) throw new Error("auto_invalid");
          // The password store entry takes at most 4096 characters (experiment/schema.json).
          if (token.length > 4096) throw new Error("auto_token_long");
          // Requested here, inside the click, and only for the user's own 2FAuth server.
          if (!await browser.permissions.request({ origins: [AutoLogin.pattern(base)] })) throw new Error("auto_permission");
          await locked(async () => {
            // Checked against what is stored now, not what this page read when it opened: another
            // options page may have saved another server meanwhile.
            const { twofa: current } = await browser.storage.local.get("twofa");
            const previous = current && AutoLogin.pattern(current.base);
            if (!token && (current?.base !== base || !await browser.unibird.hasSecret("twofa"))) {
              // The access asked for this refused save goes again, unless the stored server has it.
              if (previous !== AutoLogin.pattern(base)) await browser.permissions.remove({ origins: [AutoLogin.pattern(base)] });
              throw new Error("auto_invalid");
            }
            // A refused save of another page may have given the access back while this one waited.
            if (!await browser.permissions.contains({ origins: [AutoLogin.pattern(base)] })) throw new Error("auto_permission");
            await stop();
            if (token) {
              // A running sign-in reads the address before and after the token: removing the old
              // address first means it never pairs the new token with the old server.
              await browser.storage.local.remove("twofa");
              // Token and server are stored together; the sign-in sends it to this server only.
              // A refusing password store (Primary Password cancelled) leaves the old settings.
              try {
                await browser.unibird.setSecret("twofa", JSON.stringify({ base, token }));
              } catch (error) {
                if (current) await browser.storage.local.set({ twofa: current });
                if (previous !== AutoLogin.pattern(base)) await browser.permissions.remove({ origins: [AutoLogin.pattern(base)] });
                throw error;
              }
            }
            // A different server: give back the access to the old one.
            if (previous && previous !== AutoLogin.pattern(base)) await browser.permissions.remove({ origins: [previous] });
            saved = { base, id };
            await browser.storage.local.set({ autoLogin: true, trustDevice, twofa: saved, otpSource: "twofa" });
            await browser.unibird.removeSecret("totp");
          });
          activeSource = "twofa";
          fields.twofaToken.value = "";
        }
        active = true;
      } else {
        await locked(async () => {
          await stop();
          // The secrets go first: a refusing password store leaves the sign-in on, not its secrets.
          await browser.unibird.removeSecret("totp");
          await dropTwofa();
          await browser.storage.local.set({ autoLogin: false, trustDevice });
        });
        active = false;
      }
      await showOtp();
      notice("saved");
    } catch (error) { notice(error.message?.startsWith("auto_") || error.message === "otp_invalid" ? error.message : "setup_error"); }
  });
}
render();
if (document.getElementById("status")) setInterval(render, 1000);
// The background asks for it when the "No proxy for" warning comes or goes; the notice of a held
// message follows it too.
if (document.getElementById("status") || document.getElementById("reason")) {
  browser.runtime.onMessage.addListener(message => { if (message?.action === "render") render(); });
}
