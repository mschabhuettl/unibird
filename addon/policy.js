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
  // host and port direct whatever a filter decides, or null. A port of nsProtocolProxyService's
  // LoadHostFilters and CanUseProxy with the parts of mozilla::Tokenizer, ToInteger and NSPR's
  // PR_StringToNetAddr they use; identical in Thunderbird 140 and 162.
  bypassedBy(list, host, port) {
    // nsTSubstring::ToInteger, radix 10: the value, or null where it reports an error.
    const toInteger = text => {
      let at = 0, negate = false;
      for (;;) {
        if (at >= text.length) return null;
        const char = text[at++];
        if (/[0-9a-fA-F]/.test(char)) { at--; break; }
        if (char === "-") negate = true;
      }
      let value = 0;
      for (; at < text.length; at++) {
        const char = text[at];
        if (/[0-9]/.test(char)) value = value * 10 + Number(char);
        else if (/[a-fA-F]/.test(char)) return null;
        else if (/[xX]/.test(char) && value === 0) continue;
        else break;
        if (value > 0x7fffffff) return null;
      }
      return negate ? -value : value;
    };
    // pr_inet_aton (BSD inet_aton): parts in decimal, octal or hex, only the last one needs a digit
    // ("0x.1"); trailing white space allowed, with anything after it.
    const inetAton = text => {
      const parts = [];
      let at = 0;
      for (;;) {
        if (!/[0-9]/.test(text[at] ?? "")) return null;
        let base = 10, value = 0, digit = false;
        if (text[at] === "0") {
          at++;
          if (/[xX]/.test(text[at] ?? "")) { base = 16; at++; } else { base = 8; digit = true; }
        }
        for (;; at++) {
          const char = text[at] ?? "";
          if (/[0-9]/.test(char)) {
            if (base === 8 && /[89]/.test(char)) return null;
            value = (value * base + Number(char)) >>> 0;
          } else if (base === 16 && /[0-9a-fA-F]/.test(char)) value = (value * 16 + parseInt(char, 16)) >>> 0;
          else break;
          digit = true;
        }
        if (!digit && text[at] !== ".") return null;
        if (text[at] !== ".") { parts.push(value); break; }
        if (parts.length >= 3 || value > 0xff) return null;
        parts.push(value);
        at++;
      }
      if (at < text.length && !/[\t\n\v\f\r ]/.test(text[at])) return null;
      const last = parts.pop();
      if (last >= 2 ** (8 * (4 - parts.length))) return null;
      return parts.reduce((sum, part, index) => sum + part * 2 ** (8 * (3 - index)), last);
    };
    // NSPR's StringToV6Addr: eight 16-bit groups, or null.
    const v6 = text => {
      const groups = [];
      let at = 0, gap = -1, value = 0;
      const hex = char => (/^[0-9a-fA-F]$/.test(char ?? "") ? parseInt(char, 16) : null);
      if (text[0] === ":") {
        if (text[1] !== ":") return null;
        at = 2;
        groups.push(0);
        gap = 1;
      }
      while (at < text.length) {
        if (groups.length === 8) return null;
        if (text[at] === ":") {
          if (gap !== -1) return null;
          groups.push(0);
          gap = groups.length;
          at++;
          continue;
        }
        let length = 0;
        for (value = 0; length < 4 && hex(text[at]) !== null; length++) value = value * 16 + hex(text[at++]);
        if (text[at] === ".") {
          if (length === 0) return null;
          break;
        }
        if (text[at] === ":") {
          at++;
          if (at >= text.length) return null;
        } else if (at < text.length) return null;
        groups.push(value);
      }
      if (text[at] === ".") {
        if (groups.length > 6) return null;
        if (value > 0x255 || (value & 0xf0) > 0x90 || (value & 0xf) > 9) return null;
        const bytes = [(value >> 8) * 100 + ((value >> 4) & 0xf) * 10 + (value & 0xf)];
        for (let part = 0; part < 3; part++) {
          at++;
          let byte = hex(text[at++]);
          if (byte === null || byte > 9) return null;
          while (/[0-9]/.test(text[at] ?? "")) {
            byte = byte * 10 + Number(text[at++]);
            if (byte > 255) return null;
          }
          if (part < 2 ? text[at] !== "." : at < text.length) return null;
          bytes.push(byte);
        }
        groups.push(bytes[0] * 256 + bytes[1], bytes[2] * 256 + bytes[3]);
      }
      if (gap !== -1) groups.splice(gap, 0, ...Array(8 - groups.length).fill(0));
      else if (groups.length !== 8) return null;
      return groups;
    };
    // PR_StringToNetAddr as a 128-bit number with IPv4 mapped, and whether it was IPv4; null for
    // anything else. Text with "%" goes to getaddrinfo where IPv6 is present (IPv6 with a scope
    // id, depending on the interfaces), else to pr_inet_aton and StringToV6Addr. Either is
    // possible, so what either backend takes counts: pr_inet_aton, then IPv6 before the "%".
    const address = text => {
      if (!text) return null;
      const four = inetAton(text);
      if (four !== null) return { value: (0xffffn << 32n) + BigInt(four), four: true };
      const groups = v6(text.split("%")[0]);
      return groups && { value: groups.reduce((sum, group) => (sum << 16n) + BigInt(group), 0n), four: false };
    };
    const unbracket = text => (text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text);
    const masked = (value, length) => (length >= 128 ? value : value & (((1n << BigInt(length)) - 1n) << BigInt(128 - length)));
    if (!host) return null;
    const target = address(unbracket(host));
    host = host.toLowerCase();
    let local = null;
    for (const entry of list.split(/[ \t,]+/).filter(Boolean)) {
      // Host, mask and port as LoadHostFilters claims them.
      let hostText = "", maskText = "", portText = "", segment = "", inV6 = false, inPort = false, inMask = false;
      for (const char of entry) {
        if (char === "[") inV6 = true;
        else if (char === "]") inV6 = false;
        if (!inV6 && char === ":") {
          if (inMask) maskText = segment; else hostText = segment;
          segment = "";
          inPort = true;
        } else if (char === "/") {
          hostText = segment;
          segment = "";
          inMask = true;
        } else segment += char;
      }
      if (inPort) portText = segment; else if (inMask) maskText = segment; else hostText = segment;
      if (!hostText) continue;
      if (hostText.toLowerCase() === "<local>") { local ??= entry; continue; }
      const filterPort = toInteger(portText) ?? 0;
      if (filterPort && filterPort !== port) continue;
      const network = address(unbracket(hostText));
      if (network) {
        // mask_len is 16 bits wide; 0 is refused, an IPv4 mask up to 32 is moved past the prefix.
        let length = (toInteger(maskText) ?? 128) & 0xffff;
        if (length === 0) continue;
        if (network.four && length <= 32) length += 96;
        // Beyond 128 bits proxy_MaskIPv6Addr shifts out of range, undefined in C: every address.
        if (target && length > 128) return entry;
        if (target && masked(target.value, length) === masked(network.value, length)) return entry;
        continue;
      }
      if (target) continue;
      const name = (hostText.startsWith("*") ? hostText.slice(1) : hostText).toLowerCase();
      if (!name || !host.endsWith(name)) continue;
      if (name.startsWith(".") || host.length === name.length || host[host.length - name.length - 1] === ".") return entry;
    }
    // "<local>" is checked before the list: names without a dot.
    return local && !target && !host.includes(".") ? local : null;
  },
};
