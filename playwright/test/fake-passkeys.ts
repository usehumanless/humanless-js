/**
 * Test double for the Humanless passkey endpoints (POST /v1/identities/:id/passkeys/register|assert): a minimal ES256
 * software authenticator with "none" attestation, so the bridge can be tested without the API. The real API's
 * responses are verified against @simplewebauthn/server in the app repo (test/passkeys.test.ts); passkeys.spec.ts
 * also runs against a real API when HUMANLESS_PASSKEY_API_URL is set.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest();
const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");

function cborHead(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  const b = Buffer.alloc(3);
  b[0] = (major << 5) | 25;
  b.writeUInt16BE(n, 1);
  return b;
}
const cborText = (s: string) => Buffer.concat([cborHead(3, Buffer.byteLength(s)), Buffer.from(s)]);
const cborBytes = (b: Uint8Array) => Buffer.concat([cborHead(2, b.length), b]);

interface Cred {
  identityId: string;
  id: Buffer;
  rpId: string;
  userHandle: Buffer;
  key: KeyObject;
  count: number;
}

type Reply = { status: number; body: unknown };
const error = (status: number, code: string, message: string, dom: string): Reply => ({
  status,
  body: { error: { code, message, details: { dom_exception: dom } } },
});

export class FakePasskeys {
  creds: Cred[] = [];

  private rp(origin: string, requested: unknown): { rpId: string } | Reply {
    const host = new URL(origin).hostname;
    const rpId = typeof requested === "string" && requested ? requested : host;
    if (rpId !== host && !host.endsWith(`.${rpId}`)) return error(400, "passkey_rp_id_mismatch", `RP ID ${rpId} does not match ${origin}`, "SecurityError");
    return { rpId };
  }

  handle(identityId: string, op: string, body: { options: any; origin: string; credential_id?: string }): Reply {
    const o = body.options.publicKey ?? body.options;
    const r = this.rp(body.origin, op === "register" ? o.rp?.id : o.rpId);
    if ("status" in r) return r;
    const challenge = Buffer.from(o.challenge, "base64url");
    if (op === "register") {
      const excluded = (o.excludeCredentials ?? []).some((d: { id: string }) => this.creds.some((c) => c.identityId === identityId && b64u(c.id) === d.id));
      if (excluded) return error(409, "passkey_excluded", "Already registered", "InvalidStateError");
      const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const jwk = publicKey.export({ format: "jwk" });
      const id = randomBytes(16);
      const cose = Buffer.concat([
        Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]),
        cborBytes(Buffer.from(jwk.x!, "base64url")),
        Buffer.from([0x22]),
        cborBytes(Buffer.from(jwk.y!, "base64url")),
      ]);
      const len = Buffer.alloc(2);
      len.writeUInt16BE(id.length);
      const authData = Buffer.concat([sha256(Buffer.from(r.rpId)), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), len, id, cose]);
      const att = Buffer.concat([Buffer.from([0xa3]), cborText("fmt"), cborText("none"), cborText("attStmt"), Buffer.from([0xa0]), cborText("authData"), cborBytes(authData)]);
      const cdj = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: b64u(challenge), origin: body.origin, crossOrigin: false }));
      const userHandle = Buffer.from(o.user.id, "base64url");
      this.creds.push({ identityId, id, rpId: r.rpId, userHandle, key: privateKey, count: 0 });
      return {
        status: 201,
        body: {
          passkey_id: `pk-${this.creds.length}`,
          credential_id: b64u(id),
          rp_id: r.rpId,
          response: {
            id: b64u(id),
            rawId: b64u(id),
            type: "public-key",
            response: {
              clientDataJSON: b64u(cdj),
              attestationObject: b64u(att),
              authenticatorData: b64u(authData),
              transports: ["internal"],
              publicKeyAlgorithm: -7,
              publicKey: b64u(publicKey.export({ type: "spki", format: "der" })),
            },
            authenticatorAttachment: "platform",
            clientExtensionResults: o.extensions?.credProps ? { credProps: { rk: true } } : {},
          },
        },
      };
    }
    const allow: string[] = (o.allowCredentials ?? []).map((d: { id: string }) => d.id);
    const cred = this.creds.find(
      (c) => c.identityId === identityId && c.rpId === r.rpId && (!allow.length || allow.includes(b64u(c.id))) && (!body.credential_id || b64u(c.id) === body.credential_id),
    );
    if (!cred) return error(404, "passkey_not_found", `No passkey for ${r.rpId}`, "NotAllowedError");
    cred.count++;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(cred.count);
    const authData = Buffer.concat([sha256(Buffer.from(r.rpId)), Buffer.from([0x05]), counter]);
    const cdj = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: b64u(challenge), origin: body.origin, crossOrigin: false }));
    const sig = sign("sha256", Buffer.concat([authData, sha256(cdj)]), { key: cred.key, dsaEncoding: "der" });
    return {
      status: 200,
      body: {
        passkey_id: "pk",
        credential_id: b64u(cred.id),
        rp_id: r.rpId,
        sign_count: cred.count,
        response: {
          id: b64u(cred.id),
          rawId: b64u(cred.id),
          type: "public-key",
          response: { clientDataJSON: b64u(cdj), authenticatorData: b64u(authData), signature: b64u(sig), userHandle: b64u(cred.userHandle) },
          authenticatorAttachment: "platform",
          clientExtensionResults: {},
        },
      },
    };
  }
}
