// SPDX-License-Identifier: MPL-2.0
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const context = vm.createContext({ crypto, URLSearchParams, Uint8Array, DataView, Number, Math, Date, Error });
vm.runInContext(fs.readFileSync("addon/totp.js", "utf8"), context, { filename: "addon/totp.js" });
const { Totp } = context;

function base32(text) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "", out = "";
  for (const byte of Buffer.from(text)) bits += byte.toString(2).padStart(8, "0");
  for (let i = 0; i < bits.length; i += 5) out += alphabet[parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2)];
  return out;
}

const SEED = { SHA1: "12345678901234567890", SHA256: "12345678901234567890123456789012",
  SHA512: "1234567890123456789012345678901234567890123456789012345678901234" };

test("RFC 4226 HOTP test vectors", async () => {
  const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
  for (const [counter, code] of expected.entries()) {
    assert.equal(await Totp.hotp({ secret: base32(SEED.SHA1), digits: 6, algorithm: "SHA1" }, counter), code);
  }
});

test("RFC 6238 TOTP test vectors for SHA1, SHA256 and SHA512", async () => {
  const vectors = [
    [59, "94287082", "46119246", "90693936"],
    [1111111109, "07081804", "68084774", "25091201"],
    [1111111111, "14050471", "67062674", "99943326"],
    [1234567890, "89005924", "91819424", "93441116"],
    [2000000000, "69279037", "90698825", "38618901"],
    [20000000000, "65353130", "77737706", "47863826"],
  ];
  for (const [seconds, ...codes] of vectors) {
    for (const [index, algorithm] of ["SHA1", "SHA256", "SHA512"].entries()) {
      const config = { secret: base32(SEED[algorithm]), digits: 8, period: 30, algorithm };
      assert.equal(await Totp.code(config, seconds * 1000), codes[index], `${algorithm} at ${seconds}`);
    }
  }
});

test("a Base32 secret: spaces and lower case are accepted; defaults 6 digits, 30 s, SHA1", () => {
  const secret = base32(SEED.SHA1);
  const spaced = secret.toLowerCase().replace(/(.{4})/g, "$1 ");
  assert.deepEqual({ ...Totp.parse(spaced) }, { secret, digits: 6, period: 30, algorithm: "SHA1" });
  assert.deepEqual({ ...Totp.parse(secret + "====") }, { secret, digits: 6, period: 30, algorithm: "SHA1" });
});

test("an otpauth address gives secret, digits, period and algorithm", () => {
  const secret = base32(SEED.SHA256);
  const parsed = Totp.parse(`otpauth://totp/Uni%20Graz:student?secret=${secret.toLowerCase()}&issuer=Uni&algorithm=sha256&digits=8&period=60`);
  assert.deepEqual({ ...parsed }, { secret, digits: 8, period: 60, algorithm: "SHA256" });
  assert.deepEqual({ ...Totp.parse(`OTPAUTH://totp/x?secret=${secret}`) }, { secret, digits: 6, period: 30, algorithm: "SHA1" });
});

test("invalid input is refused with one fixed message that never repeats the input", () => {
  const secret = base32(SEED.SHA1);
  const invalid = ["", "   ", "not base32 1890", secret.slice(0, 8), secret + "1",
    `otpauth://hotp/x?secret=${secret}&counter=1`, `otpauth://totp/x?digits=6`,
    `otpauth://totp/x?secret=${secret}&digits=5`, `otpauth://totp/x?secret=${secret}&algorithm=MD5`,
    `otpauth://totp/x?secret=${secret}&period=0`, "A".repeat(2000), `otpauth://totp/x?secret=${"A".repeat(1000)}`, `otpauth://totp/x?secret=${secret}&period=abc`, "https://example.org/?secret=" + secret];
  for (const value of invalid) {
    assert.throws(() => Totp.parse(value), error => error.message === "otp_invalid", JSON.stringify(value));
  }
});
