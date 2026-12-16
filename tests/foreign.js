// SPDX-License-Identifier: MPL-2.0
// A second extension with another id asks the UniBird helper for its status.
setTimeout(() => {
  browser.runtime.sendNativeMessage("at.unibird.vpn", { action: "status" })
    .then(result => console.log("UNIBIRD_FOREIGN " + JSON.stringify({ answered: result })),
      error => console.log("UNIBIRD_FOREIGN " + JSON.stringify({ refused: String(error) })));
}, 2000);
