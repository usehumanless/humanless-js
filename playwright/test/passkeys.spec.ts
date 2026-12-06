/**
 * Passkeys through the Playwright bridge, against a tiny local relying party (node:http + @simplewebauthn/server)
 * in a real Chromium. The page uses the browser APIs the usual way (PublicKeyCredential.parseCreationOptionsFromJSON +
 * credential.toJSON() for registration, raw ArrayBuffers for sign-in), and the RP verifies every response.
 *
 * Default: the Humanless API is the in-memory fake (test/fake-passkeys.ts). Against a real API:
 *   HUMANLESS_PASSKEY_API_URL=http://localhost:8797 HUMANLESS_API_KEY=hl_... npx playwright test test/passkeys.spec.ts
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type WebAuthnCredential,
} from "@simplewebauthn/server";
import { FakeApi } from "./fake-api.js";
import { expect, passkeyInitScript, test } from "../src/index.js";

const LIVE = process.env.HUMANLESS_PASSKEY_API_URL;
const api = new FakeApi();
test.use({
  humanlessOptions: LIVE ? { baseUrl: LIVE, apiKey: process.env.HUMANLESS_API_KEY } : { apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch },
});

const PAGE = `<!doctype html><meta charset="utf-8"><title>Tiny RP</title>
<input id="user" value="ada@example.com">
<button id="register">Create a passkey</button>
<button id="signin">Sign in with a passkey</button>
<button id="wrong-rp">Register for another site</button>
<button id="autofill">Start passkey autofill</button>
<output id="status"></output>
<script>
const st = (t) => (document.getElementById("status").textContent = t);
const dec = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const enc = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
const post = (p, body) => fetch(p, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body ?? {}) });
const run = (fn) => async () => { try { await fn(); } catch (e) { st("error " + e.name + ": " + e.message); } };
document.getElementById("register").onclick = run(async () => {
  const opts = await (await post("/register/options", document.getElementById("user").value)).json();
  const cred = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(opts) });
  if (!(cred instanceof PublicKeyCredential)) throw new Error("not a PublicKeyCredential");
  if (cred.response.getPublicKeyAlgorithm() !== -7 && cred.response.getPublicKeyAlgorithm() !== -8) throw new Error("bad algorithm");
  if (!cred.response.getTransports().length || !cred.response.getAuthenticatorData().byteLength) throw new Error("missing response data");
  st(await (await post("/register/verify", cred.toJSON())).text());
});
document.getElementById("signin").onclick = run(async () => {
  const o = await (await post("/login/options")).json();
  const cred = await navigator.credentials.get({ publicKey: {
    challenge: dec(o.challenge), rpId: o.rpId, userVerification: o.userVerification,
    allowCredentials: (o.allowCredentials || []).map((c) => ({ type: "public-key", id: dec(c.id) })) } });
  const r = cred.response;
  st(await (await post("/login/verify", { id: cred.id, rawId: enc(cred.rawId), type: cred.type, authenticatorAttachment: cred.authenticatorAttachment,
    clientExtensionResults: cred.getClientExtensionResults(),
    response: { clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.authenticatorData), signature: enc(r.signature),
                userHandle: r.userHandle ? enc(r.userHandle) : undefined } })).text());
});
document.getElementById("wrong-rp").onclick = run(async () => {
  const opts = await (await post("/register/options", "x@example.com")).json();
  opts.rp.id = "example.com";
  await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(opts) });
  st("registered?!");
});
document.getElementById("autofill").onclick = run(async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 300);
  const o = await (await post("/login/options")).json();
  await navigator.credentials.get({ mediation: "conditional", signal: ac.signal, publicKey: { challenge: dec(o.challenge), rpId: o.rpId } });
  st("autofill resolved");
});
</script>`;

/** A relying party on http://localhost:<port> (localhost is a secure context and a valid RP ID). */
async function startRp() {
  const creds = new Map<string, WebAuthnCredential & { user: string }>();
  let challenge = "";
  let origin = "";
  let pendingUser = "";
  const read = (req: import("node:http").IncomingMessage) =>
    new Promise<string>((resolve) => {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => resolve(b));
    });
  const server: Server = createServer(async (req, res) => {
    const body = await read(req);
    const send = (status: number, v: unknown) => {
      res.writeHead(status, { "content-type": typeof v === "string" ? "text/html; charset=utf-8" : "application/json" });
      res.end(typeof v === "string" ? v : JSON.stringify(v));
    };
    try {
      if (req.url === "/") return send(200, PAGE);
      if (req.url === "/register/options") {
        const o = await generateRegistrationOptions({
          rpName: "Tiny RP",
          rpID: "localhost",
          userName: body,
          userID: new TextEncoder().encode(body),
          authenticatorSelection: { residentKey: "required", userVerification: "required" },
          excludeCredentials: [...creds.values()].filter((c) => c.user === body).map((c) => ({ id: c.id })),
        });
        challenge = o.challenge;
        pendingUser = body;
        return send(200, o);
      }
      if (req.url === "/register/verify") {
        const v = await verifyRegistrationResponse({ response: JSON.parse(body), expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: "localhost" });
        if (!v.verified) return send(400, "not verified");
        creds.set(v.registrationInfo.credential.id, { ...v.registrationInfo.credential, user: pendingUser });
        return send(200, `registered ${v.registrationInfo.fmt} uv=${v.registrationInfo.userVerified}`);
      }
      if (req.url === "/login/options") {
        const o = await generateAuthenticationOptions({ rpID: "localhost", userVerification: "required" });
        challenge = o.challenge;
        return send(200, o);
      }
      if (req.url === "/login/verify") {
        const r = JSON.parse(body);
        const credential = creds.get(r.id);
        if (!credential) return send(400, "unknown credential");
        const v = await verifyAuthenticationResponse({ response: r, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: "localhost", credential });
        if (!v.verified) return send(400, "not verified");
        credential.counter = v.authenticationInfo.newCounter;
        const who = new TextDecoder().decode(Buffer.from(r.response.userHandle, "base64url"));
        return send(200, `signed in as ${who} (counter ${v.authenticationInfo.newCounter})`);
      }
      send(404, "not found");
    } catch (e) {
      send(400, `rp error: ${(e as Error).message}`);
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  return { origin, creds, close: () => new Promise<void>((r) => server.close(() => r())) };
}

let rp: Awaited<ReturnType<typeof startRp>>;
test.beforeAll(async () => {
  rp = await startRp();
});
test.afterAll(async () => {
  await rp.close();
});

test("register and sign in with a passkey: the RP library verifies both", async ({ page, inbox }) => {
  const bridge = await inbox.passkeys.install(page);
  await page.goto(rp.origin);
  await page.click("#register");
  await expect(page.locator("#status")).toHaveText(/^registered none uv=true$/);
  await page.click("#signin");
  await expect(page.locator("#status")).toHaveText("signed in as ada@example.com (counter 1)");
  await page.click("#signin");
  await expect(page.locator("#status")).toHaveText("signed in as ada@example.com (counter 2)");
  expect(bridge.ceremonies.map((c) => [c.kind, c.ok, c.origin, c.rp_id])).toEqual([
    ["create", true, rp.origin, "localhost"],
    ["get", true, rp.origin, "localhost"],
    ["get", true, rp.origin, "localhost"],
  ]);
  const listed = LIVE ? await inbox.passkeys.list() : null;
  if (listed) expect(listed.map((p) => p.rp_id)).toEqual(["localhost"]);
});

test("excludeCredentials surfaces InvalidStateError; another site's RP ID a SecurityError", async ({ page, inbox }) => {
  await inbox.passkeys.install(page);
  await page.goto(rp.origin);
  await page.fill("#user", "bob@example.com");
  await page.click("#register");
  await expect(page.locator("#status")).toHaveText(/^registered/);
  await page.click("#register");
  await expect(page.locator("#status")).toHaveText(/^error InvalidStateError/);
  await page.click("#wrong-rp");
  await expect(page.locator("#status")).toHaveText(/^error SecurityError/);
});

test("conditional mediation stays pending until aborted (autofill off), like a user who never picks", async ({ page, inbox }) => {
  await inbox.passkeys.install(page);
  await page.goto(rp.origin);
  expect(await page.evaluate(() => PublicKeyCredential.isConditionalMediationAvailable())).toBe(false);
  expect(await page.evaluate(() => PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())).toBe(true);
  await page.click("#autofill");
  await expect(page.locator("#status")).toHaveText(/^error AbortError/);
});

test("the page cannot choose its origin: a direct binding call from the page uses the frame's real origin", async ({ page, inbox }) => {
  const bridge = await inbox.passkeys.install(page);
  await page.goto(rp.origin);
  const r = await page.evaluate(() =>
    (window as unknown as { __humanlessWebAuthn: (x: unknown) => Promise<{ ok: boolean; name?: string }> }).__humanlessWebAuthn({
      kind: "create",
      origin: "https://bank.example",
      options: { rp: { id: "bank.example", name: "Bank" }, user: { id: "dQ", name: "u", displayName: "u" }, challenge: "AAAA", pubKeyCredParams: [{ type: "public-key", alg: -7 }] },
    }),
  );
  expect(r).toMatchObject({ ok: false, name: "SecurityError" });
  expect(bridge.ceremonies.at(-1)!.origin).toBe(rp.origin);
});

test("non-publicKey requests and insecure pages are left alone", async ({ page, inbox }) => {
  await inbox.passkeys.install(page);
  await page.goto("about:blank");
  expect(await page.evaluate(() => (window as unknown as { __humanlessPasskeys?: boolean }).__humanlessPasskeys ?? false)).toBe(false);
  await page.goto(rp.origin);
  expect(await page.evaluate(() => (window as unknown as { __humanlessPasskeys?: boolean }).__humanlessPasskeys)).toBe(true);
  expect(passkeyInitScript()).toContain("__humanlessWebAuthn");
});
