/*
 * VENDORED from the Humanless API repo: humanless/src/lib/totp.ts (commit 36442c1). Keep in sync by copying
 * the file verbatim; do not edit here.
 */
import { createHmac, randomBytes } from "node:crypto";

/** RFC 4648 base32 alphabet (no padding emitted; padding and case are ignored on decode). */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1; // keep only unconsumed bits so `value` never overflows
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const s = input.replace(/[\s=-]/g, "").toUpperCase();
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of s) {
    const idx = ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error(`invalid base32 character: ${JSON.stringify(ch)}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

/** 160-bit secret (RFC 4226 recommends >= 128, SHA1 block-friendly 20 bytes), base32 without padding. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export type TotpAlgorithm = "SHA1" | "SHA256" | "SHA512";
export const TOTP_ALGORITHMS = ["SHA1", "SHA256", "SHA512"] as const;
const HMAC_NAME: Record<TotpAlgorithm, string> = { SHA1: "sha1", SHA256: "sha256", SHA512: "sha512" };

/** RFC 4226 HOTP with dynamic truncation (HMAC-SHA1 by default; SHA256/SHA512 per RFC 6238). */
export function hotp(key: Uint8Array, counter: number | bigint, digits = 6, algorithm: TotpAlgorithm = "SHA1"): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(HMAC_NAME[algorithm], key).update(msg).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin =
    ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export interface TotpOptions {
  digits?: number;
  /** time step in seconds (RFC 6238 X) */
  period?: number;
  /** HMAC hash (default SHA1). */
  algorithm?: TotpAlgorithm;
}

export interface TotpResult {
  code: string;
  /** seconds until this code rolls over (1..period) */
  seconds_remaining: number;
}

/** RFC 6238 TOTP (T0 = 0). Defaults: HMAC-SHA1, 30s period, 6 digits. */
export function totp(secret: string, nowMs: number = Date.now(), opts: TotpOptions = {}): TotpResult {
  const period = opts.period ?? 30;
  const digits = opts.digits ?? 6;
  const seconds = Math.floor(nowMs / 1000);
  const counter = Math.floor(seconds / period);
  return {
    code: hotp(base32Decode(secret), counter, digits, opts.algorithm ?? "SHA1"),
    seconds_remaining: period - (seconds % period),
  };
}

/** Key URI understood by Google Authenticator & co (otpauth://totp/Issuer:label?...). */
export function otpauthUri(secret: string, label: string, issuer = "Humanless"): string {
  // encodeURIComponent, not URLSearchParams: authenticator apps (Android's Uri.getQueryParameter) don't read "+" as
  // a space, so spaces must be %20 here exactly as in the label.
  const query = Object.entries({ secret, issuer, algorithm: "SHA1", digits: "6", period: "30" })
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(label)}?${query}`;
}
