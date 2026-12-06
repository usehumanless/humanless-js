/**
 * Webhook signature verification (https://usehumanless.com/docs/webhooks#verifying-signatures).
 *
 *   Humanless-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>[,v1=<...>]
 *
 * The HMAC key is the whole secret string ("whsec_..."). Right after a secret rotation the header carries two v1
 * entries (new and previous secret) for 24 hours; a request is valid if ANY v1 matches.
 *
 * Synchronous and dependency-free (a small SHA-256 below), so it runs the same in Node, Deno, Bun, Cloudflare
 * Workers and other edge runtimes without node:crypto or the async Web Crypto API.
 */

export const WEBHOOK_SIGNATURE_HEADER = "Humanless-Signature";
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

export type WebhookEventType =
  | "message.received"
  | "identity.created"
  | "identity.deleted"
  | "approval.requested"
  | "approval.decided"
  | "webhook.test";

/** The JSON body of every webhook request. `data` depends on `type` (see the docs for each shape). */
export interface WebhookEvent<T = Record<string, unknown>> {
  /** Event id (evt_...). The same id is re-sent on retries and redeliveries: use it to de-duplicate. */
  id: string;
  type: WebhookEventType | (string & {});
  created_at: string;
  data: T;
}

export type WebhookVerificationReason = "missing_header" | "no_signature" | "timestamp_out_of_tolerance" | "signature_mismatch" | "invalid_body";

export class WebhookVerificationError extends Error {
  constructor(readonly reason: WebhookVerificationReason, message: string) {
    super(message);
    this.name = "WebhookVerificationError";
  }
}

export interface VerifyWebhookOptions {
  /** Max age (and future skew) of the `t=` timestamp, in seconds. Default 300. */
  toleranceSeconds?: number;
  /** For tests: the current time in unix seconds. */
  nowSeconds?: number;
}

/**
 * Verifies a webhook request and returns the parsed event. Throws WebhookVerificationError when the signature is
 * missing, stale, or does not match.
 *
 * Pass the RAW request body (the exact bytes received, as a string or Uint8Array), not a re-serialized object:
 *
 *   app.post("/humanless", express.raw({ type: "application/json" }), (req, res) => {
 *     const event = verifyWebhook(req.body, req.get("Humanless-Signature"), process.env.HUMANLESS_WEBHOOK_SECRET!);
 *     res.sendStatus(200);
 *   });
 */
export function verifyWebhook<T = Record<string, unknown>>(
  body: string | Uint8Array,
  header: string | null | undefined,
  secret: string,
  opts: VerifyWebhookOptions = {},
): WebhookEvent<T> {
  if (!secret) throw new TypeError("verifyWebhook: secret is required (the whsec_... value shown when you added the endpoint)");
  if (!header) throw new WebhookVerificationError("missing_header", `Missing ${WEBHOOK_SIGNATURE_HEADER} header`);
  const { timestamp, signatures } = parseHeader(header);
  if (timestamp === null || signatures.length === 0) {
    throw new WebhookVerificationError("no_signature", `${WEBHOOK_SIGNATURE_HEADER} has no t= timestamp or v1= signature`);
  }
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = opts.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  if (Math.abs(now - timestamp) > tolerance) {
    throw new WebhookVerificationError("timestamp_out_of_tolerance", `Signature timestamp is more than ${tolerance}s from now`);
  }
  const bodyBytes = typeof body === "string" ? utf8(body) : body;
  const signed = concat(utf8(`${timestamp}.`), bodyBytes);
  const expected = toHex(hmacSha256(utf8(secret), signed));
  if (!signatures.some((s) => constantTimeEqual(s, expected))) {
    throw new WebhookVerificationError("signature_mismatch", "Signature does not match: check the endpoint's signing secret and that you pass the raw body");
  }
  try {
    return JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body)) as WebhookEvent<T>;
  } catch {
    throw new WebhookVerificationError("invalid_body", "Body is not valid JSON");
  }
}

function parseHeader(header: string): { timestamp: number | null; signatures: string[] } {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t" && /^\d{1,12}$/.test(v)) timestamp = Number(v);
    else if (k === "v1" && /^[0-9a-f]{64}$/i.test(v)) signatures.push(v.toLowerCase());
  }
  return { timestamp, signatures };
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const utf8 = (s: string) => new TextEncoder().encode(s);

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function toHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

// ---- SHA-256 / HMAC-SHA256 (FIPS 180-4, RFC 2104) ----------------------------------------------------------------

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256(data: Uint8Array): Uint8Array {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const bitLen = data.length * 8;
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  dv.setUint32(padded.length - 4, bitLen >>> 0);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!, b = w[i - 2]!;
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0; h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0; h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) odv.setUint32(i * 4, h[i]!);
  return out;
}

export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  const block = new Uint8Array(64);
  block.set(key.length > 64 ? sha256(key) : key);
  const ipad = new Uint8Array(64 + message.length);
  const opad = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) {
    ipad[i] = block[i]! ^ 0x36;
    opad[i] = block[i]! ^ 0x5c;
  }
  ipad.set(message, 64);
  opad.set(sha256(ipad), 64);
  return sha256(opad);
}
