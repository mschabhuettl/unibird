// SPDX-License-Identifier: MPL-2.0
var Policy = {
  isUniversity(email, domain) {
    const parts = email.split("@");
    return parts.length === 2 && parts[0].length > 0 && parts[1].toLowerCase() === domain;
  },
  matches(rules, host, port) {
    return rules.some(rule => rule.host === host.toLowerCase() && rule.port === port);
  },
  // The entry of Thunderbird's "No proxy for" list (network.proxy.no_proxies_on) that sends this
  // host and port direct whatever a filter decides, or null. As Thunderbird matches, or stricter:
  // whole labels, a leading "*" or "." dropped, an optional ":port", "<local>" for names without a
  // dot, IPv4 networks for IPv4 hosts.
  bypassedBy(list, host, port) {
    const address = text => (/^\d+\.\d+\.\d+\.\d+$/.test(text) ? text.split(".").reduce((sum, part) => sum * 256 + Number(part), 0) : null);
    host = host.toLowerCase();
    for (const entry of list.split(/[\s,]+/).filter(Boolean)) {
      let name = entry.toLowerCase();
      if (name === "<local>") {
        if (!host.includes(".") && !host.includes(":")) return entry;
        continue;
      }
      const withPort = name.match(/^([^\[\]]*):(\d+)$/);
      if (withPort) {
        if (Number(withPort[2]) !== port) continue;
        name = withPort[1];
      }
      if (name.includes("/")) {
        const [network, bits] = name.split("/");
        const size = 2 ** (32 - Math.min(32, Number(bits) || 0));
        if (address(host) !== null && address(network) !== null && Math.floor(address(host) / size) === Math.floor(address(network) / size)) return entry;
        continue;
      }
      name = name.replace(/^\*+/, "").replace(/^\./, "");
      if (!name || host === name || host.endsWith(`.${name}`)) return entry;
    }
    return null;
  },
};
