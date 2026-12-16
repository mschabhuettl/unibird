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
  // host and port direct whatever a filter decides, or null. Parsed and applied step by step as
  // nsProtocolProxyService (LoadHostFilters, CanUseProxy) does; line breaks also separate entries.
  bypassedBy(list, host, port) {
    // An IPv4 or IPv6 address as a 128-bit number, IPv4 mapped as ::ffff:a.b.c.d; null for a name.
    const address = text => {
      const v4 = text.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
      if (v4) return v4.slice(1).some(part => Number(part) > 255) ? null :
        (0xffffn << 32n) + v4.slice(1).reduce((sum, part) => sum * 256n + BigInt(part), 0n);
      if (!text.includes(":") || !/^[0-9a-f:.]+$/i.test(text)) return null;
      let tail = [];
      let rest = text;
      const embedded = rest.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
      if (embedded) {
        const value = address(embedded[2]);
        if (value === null) return null;
        tail = [Number((value >> 16n) & 0xffffn), Number(value & 0xffffn)];
        rest = embedded[1].endsWith("::") ? embedded[1] : embedded[1].slice(0, -1);
      }
      const halves = rest.split("::");
      if (halves.length > 2) return null;
      const groups = half => (half ? half.split(":") : []);
      const head = groups(halves[0]), back = halves.length === 2 ? groups(halves[1]) : [];
      const fill = 8 - head.length - back.length - tail.length;
      if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
      const all = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...back].map(group => (/^[0-9a-f]{1,4}$/i.test(group) ? parseInt(group, 16) : NaN));
      if (all.some(Number.isNaN)) return null;
      return [...all, ...tail].reduce((sum, group) => (sum << 16n) + BigInt(group), 0n);
    };
    const integer = text => (/^[+-]?\d+$/.test(text) ? Number(text) : null);
    const target = address(host.replace(/^\[(.*)\]$/, "$1"));
    host = host.toLowerCase();
    for (const entry of list.split(/[\s,]+/).filter(Boolean)) {
      // Host, mask and port as the tokenizer claims them.
      let hostText = "", maskText = "", portText = "", segment = "", ipv6 = false, inPort = false, inMask = false;
      for (const char of entry) {
        if (char === "[") { ipv6 = true; segment += char; continue; }
        if (!ipv6 && char === ":") {
          if (inMask) maskText = segment; else hostText = segment;
          segment = "";
          inPort = true;
          continue;
        }
        if (char === "/") { hostText = segment; segment = ""; inMask = true; continue; }
        if (char === "]") ipv6 = false;
        segment += char;
      }
      if (!inPort && !inMask) hostText = segment; else if (inPort) portText = segment; else maskText = segment;
      if (!hostText) continue;
      if (hostText.toLowerCase() === "<local>") {
        if (target === null && !host.includes(".")) return entry;
        continue;
      }
      const filterPort = integer(portText) ?? 0;
      if (filterPort && filterPort !== port) continue;
      const network = address(hostText.replace(/^\[(.*)\]$/, "$1"));
      if (network !== null) {
        let mask = integer(maskText) ?? 128;
        if (mask === 0) continue;
        if (/^\d/.test(hostText) && mask <= 32) mask += 96;
        mask = Math.max(0, Math.min(128, mask));
        const keep = mask === 0 ? 0n : ((1n << BigInt(mask)) - 1n) << BigInt(128 - mask);
        if (target !== null && (target & keep) === (network & keep)) return entry;
        continue;
      }
      if (target !== null) continue;
      const name = (hostText.startsWith("*") ? hostText.slice(1) : hostText).toLowerCase();
      if (!name || host.length < name.length || !host.endsWith(name)) continue;
      if (name.startsWith(".") || host.length === name.length || host[host.length - name.length - 1] === ".") return entry;
    }
    return null;
  },
};
