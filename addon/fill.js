// SPDX-License-Identifier: MPL-2.0
// Injected into the university sign-in window only when automatic sign-in is on.
// It recognises exactly three known pages and never guesses a field.
"use strict";
(() => {
  if (window.unibirdPage) return "seen";
  const find = selector => document.querySelector(selector);
  const page = find("#username") && find("#password") && find("#kc-login") ? "login" :
    find("#otp") && find("#kc-login") ? "otp" :
    find("#kc-trusted-device-yes") && find("#kc-trusted-device-no") ? "trust" : "unknown";
  window.unibirdPage = page;
  const set = (element, value) => {
    element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  };
  browser.runtime.onMessage.addListener(message => {
    if (message?.page !== page) return undefined;
    // The tab may have moved on since the add-on looked at its address: check this document.
    const expected = typeof message.origin === "string" && typeof message.path === "string" &&
      location.origin === message.origin && location.pathname.startsWith(message.path);
    if (!expected || window.unibirdFilled) return Promise.resolve(false);
    window.unibirdFilled = true;
    if (page === "login") {
      set(find("#username"), message.username);
      set(find("#password"), message.password);
      find("#kc-login").click();
    } else if (page === "otp") {
      set(find("#otp"), message.code);
      find("#kc-login").click();
    } else if (page === "trust") {
      find(message.trust ? "#kc-trusted-device-yes" : "#kc-trusted-device-no").click();
    }
    return Promise.resolve(true);
  });
  return page;
})();
