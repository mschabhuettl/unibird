// SPDX-License-Identifier: MPL-2.0
// One-time codes computed in the add-on (RFC 4226 HOTP, RFC 6238 TOTP) with WebCrypto.
// Errors carry a fixed message only, never any part of the secret.
var Totp = {
  ALPHABET: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",

  // Accepts a Base32 secret (spaces, lower case and padding tolerated) or a whole
  // otpauth://totp/ address. Returns { secret, digits, period, algorithm }.
  parse(input) {
    const invalid = () => new Error("otp_invalid");
    const text = String(input ?? "").trim();
    if (text.length > 512) throw invalid();
    let secret = text, digits = "6", period = "30", algorithm = "SHA1";
    if (/^otpauth:/i.test(text)) {
      const match = /^otpauth:\/\/totp\/[^?#]*\?([^#]*)/i.exec(text);
      if (!match) throw invalid();
      const params = new URLSearchParams(match[1]);
      secret = params.get("secret") ?? "";
      digits = params.get("digits") ?? digits;
      period = params.get("period") ?? period;
      algorithm = (params.get("algorithm") ?? algorithm).toUpperCase();
    }
    secret = secret.replace(/\s+/g, "").toUpperCase().replace(/=+$/, "");
    if (!/^[A-Z2-7]+$/.test(secret) || ![0, 2, 4, 5, 7].includes(secret.length % 8) || secret.length * 5 / 8 < 10 || secret.length > 128) throw invalid();
    if (!/^(6|8)$/.test(digits) || !/^[1-9]\d{0,2}$/.test(period) || Number(period) > 300) throw invalid();
    if (!["SHA1", "SHA256", "SHA512"].includes(algorithm)) throw invalid();
    return { secret, digits: Number(digits), period: Number(period), algorithm };
  },

  decode(secret) {
    const bytes = new Uint8Array(Math.floor(secret.length * 5 / 8));
    let buffer = 0, bits = 0, index = 0;
    for (const char of secret) {
      buffer = (buffer << 5) | this.ALPHABET.indexOf(char);
      bits += 5;
      if (bits >= 8) {
        bits -= 8;
        bytes[index++] = (buffer >> bits) & 0xff;
      }
    }
    return bytes;
  },

  async hotp({ secret, digits, algorithm }, counter) {
    const name = { SHA1: "SHA-1", SHA256: "SHA-256", SHA512: "SHA-512" }[algorithm];
    const key = await crypto.subtle.importKey("raw", this.decode(secret), { name: "HMAC", hash: name }, false, ["sign"]);
    const message = new DataView(new ArrayBuffer(8));
    message.setUint32(0, Math.floor(counter / 2 ** 32));
    message.setUint32(4, counter >>> 0);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, message.buffer));
    const offset = mac[mac.length - 1] & 0x0f;
    const binary = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
    return String(binary % 10 ** digits).padStart(digits, "0");
  },

  code(config, now = Date.now()) {
    return this.hotp(config, Math.floor(now / 1000 / config.period));
  },
};
