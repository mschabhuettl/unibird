// A second, independent transcription of nsProtocolProxyService::LoadHostFilters and
// ::CanUseProxy (Thunderbird 140 and 162), kept close to the C++ token by token: mozilla::Tokenizer
// with Record and Claim, nsTSubstring::ToInteger, pr_inet_aton and StringToV6Addr. Only a test
// oracle for Policy.bypassedBy.
"use strict";

// mozilla::Tokenizer tokens that matter here: [start, end, type]; whitespace is " \t" only.
function tokenize(text) {
  const tokens = [];
  let at = 0;
  while (at < text.length) {
    const start = at;
    const char = text[at];
    let type = "char";
    if (/[A-Za-z_]/.test(char)) { while (at < text.length && /[A-Za-z_0-9]/.test(text[at])) at++; type = "word"; }
    else if (/[0-9]/.test(char)) { while (at < text.length && /[0-9]/.test(text[at])) at++; type = "number"; }
    else if (char === " " || char === "\t") { at++; type = "ws"; }
    else if (char === "\r") { at++; if (text[at] === "\n") at++; type = "eol"; }
    else if (char === "\n") { at++; type = "eol"; }
    else at++;
    tokens.push({ start, end: at, type, text: text.slice(start, at) });
  }
  tokens.push({ start: text.length, end: text.length, type: "eof", text: "" });
  return tokens;
}

function toInteger(s) {
  let cp = 0, negate = false, done = false;
  while (cp < s.length && !done) {
    const c = s[cp++];
    if ("abcdefABCDEF0123456789".includes(c)) done = true;
    else if (c === "-") negate = true;
  }
  if (!done) return { value: 0, ok: false };
  cp--;
  let result = 0;
  while (cp < s.length) {
    const c = s[cp++];
    if (c >= "0" && c <= "9") result = 10 * result + (c.charCodeAt(0) - 48);
    else if ((c >= "A" && c <= "F") || (c >= "a" && c <= "f")) return { value: 0, ok: false };
    else if ((c === "X" || c === "x") && result === 0) continue;
    else break;
    if (result > 2147483647) return { value: 0, ok: false };
  }
  return { value: negate ? -result : result, ok: true };
}

// pr_inet_aton: the address as an unsigned 32-bit number, or null.
function inetAton(cp) {
  const parts = [];
  let i = 0, c = cp[i], val, digit;
  const isdigit = x => x !== undefined && x >= "0" && x <= "9";
  const isxdigit = x => x !== undefined && /[0-9a-fA-F]/.test(x);
  for (;;) {
    if (!isdigit(c)) return null;
    val = 0;
    let base = 10;
    digit = 0;
    if (c === "0") {
      c = cp[++i];
      if (c === "x" || c === "X") { base = 16; c = cp[++i]; } else { base = 8; digit = 1; }
    }
    for (;;) {
      if (isdigit(c)) {
        if (base === 8 && (c === "8" || c === "9")) return null;
        val = (val * base + Number(c)) >>> 0;
        c = cp[++i];
        digit = 1;
      } else if (base === 16 && isxdigit(c)) {
        val = ((val << 4) + parseInt(c, 16)) >>> 0;
        c = cp[++i];
        digit = 1;
      } else break;
    }
    if (c === ".") {
      if (parts.length >= 3 || val > 0xff) return null;
      parts.push(val);
      c = cp[++i];
    } else break;
  }
  if (c !== undefined && !" \t\n\v\f\r".includes(c)) return null;
  if (!digit) return null;
  switch (parts.length + 1) {
    case 1: break;
    case 2: if (val > 0xffffff) return null; val = (val | (parts[0] << 24)) >>> 0; break;
    case 3: if (val > 0xffff) return null; val = (val | (parts[0] << 24) | (parts[1] << 16)) >>> 0; break;
    case 4: if (val > 0xff) return null; val = (val | (parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8)) >>> 0; break;
  }
  return val;
}

// StringToV6Addr: 16 bytes, or null.
function stringToV6Addr(string) {
  const s = Array.from(string);
  const at = k => s[k] ?? "\0";
  const hex = x => (/^[0-9a-fA-F]$/.test(x) ? parseInt(x, 16) : 127);
  const words = new Array(8).fill(0);
  let p = 0, section = 0, doubleColon = -1, val = 0, len;
  if (at(p) === ":") {
    if (at(p + 1) !== ":") return null;
    p += 2;
    words[0] = 0;
    section = doubleColon = 1;
  }
  while (at(p) !== "\0") {
    if (section === 8) return null;
    if (at(p) === ":") {
      if (doubleColon !== -1) return null;
      words[section++] = 0;
      doubleColon = section;
      p++;
      continue;
    }
    for (len = val = 0; len < 4 && hex(at(p)) !== 127; len++) val = (val << 4) + hex(at(p++));
    if (at(p) === ".") { if (len === 0) return null; break; }
    if (at(p) === ":") { p++; if (at(p) === "\0") return null; }
    else if (at(p) !== "\0") return null;
    words[section++] = val;
  }
  const bytes = () => words.flatMap(word => [word >> 8, word & 255]);
  if (at(p) === ".") {
    if (section > 6) return null;
    if (val > 0x0255 || (val & 0xf0) > 0x90 || (val & 0xf) > 9) return null;
    const four = [(val >> 8) * 100 + ((val >> 4) & 0xf) * 10 + (val & 0xf)];
    for (let n = 1; n < 4; n++) {
      p++;
      val = hex(at(p++));
      if (val > 9) return null;
      while (at(p) >= "0" && at(p) <= "9") { val = val * 10 + Number(at(p++)); if (val > 255) return null; }
      if (n < 3 ? at(p) !== "." : at(p) !== "\0") return null;
      four.push(val);
    }
    words[section++] = four[0] * 256 + four[1];
    words[section++] = four[2] * 256 + four[3];
  }
  if (doubleColon !== -1) {
    let ncopy = section - doubleColon, to = 7;
    for (; ncopy--; to--) words[to] = words[doubleColon + ncopy];
    while (to >= doubleColon) words[to--] = 0;
  } else if (section !== 8) return null;
  return bytes();
}

// PR_StringToNetAddr: { family, bytes } with IPv4 as 4 bytes, or null. Text with "%" goes to
// getaddrinfo with IPv6 present, else to the fallback; a match under either backend counts.
function stringToNetAddr(text) {
  if (!text) return null;
  const four = inetAton(text);
  if (four !== null) return { family: 4, bytes: [four >>> 24, (four >>> 16) & 255, (four >>> 8) & 255, four & 255] };
  const six = stringToV6Addr(text.split("%")[0]);
  return six && { family: 6, bytes: six };
}
const mapped = addr => (addr.family === 4 ? [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, ...addr.bytes] : addr.bytes);
function maskIPv6(bytes, maskLen) {
  if (maskLen >= 128) return bytes.slice();
  return bytes.map((byte, index) => {
    const keep = Math.max(0, Math.min(8, maskLen - 8 * index));
    return byte & ((0xff << (8 - keep)) & 0xff);
  });
}

function loadHostFilters(filters) {
  const result = { filterLocalHosts: false, hosts: [] };
  if (!filters) return result;
  const tokens = tokenize(filters);
  let cursor = 0, record = 0, eof = false;
  const claim = last => filters.slice(record, last.start);
  while (!eof) {
    while (tokens[cursor].type === "ws") cursor++;
    while (tokens[cursor].type === "char" && tokens[cursor].text === ",") { cursor++; while (tokens[cursor].type === "ws") cursor++; }
    let portStr = "", hostStr = "", maskStr = "";
    record = tokens[cursor].start;
    let parsingIPv6 = false, parsingPort = false, parsingMask = false, token = tokens[cursor];
    while (cursor < tokens.length) {
      token = tokens[cursor++];
      if (token.type === "eof") { eof = true; break; }
      if ((token.type === "char" && token.text === ",") || token.type === "ws") break;
      if (token.text === "[") { parsingIPv6 = true; continue; }
      if (!parsingIPv6 && token.text === ":") {
        if (parsingMask) maskStr = claim(token); else hostStr = claim(token);
        record = token.end;
        parsingPort = true;
        continue;
      }
      if (token.text === "/") { hostStr = claim(token); record = token.end; parsingMask = true; continue; }
      if (token.text === "]") { parsingIPv6 = false; continue; }
    }
    if (!parsingPort && !parsingMask) hostStr = claim(token);
    else if (parsingPort) portStr = claim(token);
    else maskStr = claim(token);
    if (!hostStr) continue;
    if (hostStr.toLowerCase() === "<local>") { result.filterLocalHosts = true; continue; }
    const hinfo = { entry: hostStr };
    const port = toInteger(portStr);
    hinfo.port = port.ok ? port.value : 0;
    const mask = toInteger(maskStr);
    const maskLen = mask.ok ? mask.value : 128;
    const addrString = hostStr[0] === "[" && hostStr[hostStr.length - 1] === "]" ? hostStr.slice(1, -1) : hostStr;
    const addr = stringToNetAddr(addrString);
    if (addr) {
      hinfo.isIpaddr = true;
      hinfo.maskLen = maskLen & 0xffff;
      if (hinfo.maskLen === 0) continue;
      if (addr.family === 4 && hinfo.maskLen <= 32) hinfo.maskLen += 96;
      hinfo.addr = maskIPv6(mapped(addr), hinfo.maskLen);
    } else {
      const name = hostStr[0] === "*" ? hostStr.slice(1) : hostStr;
      if (!name) continue;
      hinfo.isIpaddr = false;
      hinfo.name = name;
    }
    result.hosts.push(hinfo);
  }
  return result;
}

// True where Thunderbird sends the connection direct, whatever a filter decides.
function bypassed(filters, host, port) {
  const state = loadHostFilters(filters);
  if (!host) return true;
  const addr = stringToNetAddr(host);
  const isIpaddr = addr !== null;
  if (!isIpaddr && state.filterLocalHosts && !host.includes(".")) return true;
  for (const hinfo of state.hosts) {
    if (isIpaddr !== hinfo.isIpaddr) continue;
    if (hinfo.port && hinfo.port !== port) continue;
    if (isIpaddr) {
      // proxy_MaskIPv6Addr with mask_len beyond 128 shifts out of range, undefined behaviour; local
      // builds cover every address, so it counts as covering.
      if (hinfo.maskLen > 128) return true;
      const masked = maskIPv6(mapped(addr), hinfo.maskLen);
      if (masked.every((byte, index) => byte === hinfo.addr[index])) return true;
    } else if (host.length >= hinfo.name.length) {
      const tail = host.slice(host.length - hinfo.name.length);
      if (tail.toLowerCase() === hinfo.name.toLowerCase()) {
        if (hinfo.name.length > 0 && hinfo.name[0] === ".") return true;
        if (host.length > hinfo.name.length && host[host.length - hinfo.name.length - 1] === ".") return true;
        if (host.length === hinfo.name.length) return true;
      }
    }
  }
  return false;
}

module.exports = { bypassed };
