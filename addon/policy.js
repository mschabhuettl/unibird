// SPDX-License-Identifier: MPL-2.0
var Policy = {
  isUniversity(email, domain) {
    const parts = email.split("@");
    return parts.length === 2 && parts[0].length > 0 && parts[1].toLowerCase() === domain;
  },
  matches(rules, host, port) {
    return rules.some(rule => rule.host === host.toLowerCase() && rule.port === port);
  },
};
