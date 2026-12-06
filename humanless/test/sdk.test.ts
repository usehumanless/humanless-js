import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Humanless, HumanlessError, HumanlessTimeoutError, withIdentity } from "../src/index.js";
import { FakeApi } from "./fake-api.js";

const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

describe("SDK", () => {
  it("is a verbatim copy of the app repo sdk/index.ts (drift guard, skipped when the app repo is absent)", () => {
    // HUMANLESS_APP_REPO points at another checkout of the app repo (e.g. a feature-branch worktree).
    const upstream = process.env.HUMANLESS_APP_REPO
      ? `${process.env.HUMANLESS_APP_REPO.replace(/\/+$/, "")}/sdk/index.ts`
      : new URL("../../../../humanless/sdk/index.ts", import.meta.url).pathname;
    if (!existsSync(upstream)) return;
    expect(sha(new URL("../src/index.ts", import.meta.url).pathname)).toBe(sha(upstream));
  });

  it("requires an apiKey and defaults to the production base URL", () => {
    expect(() => new Humanless({ apiKey: "" })).toThrow(/apiKey is required/);
    const prev = process.env.HUMANLESS_BASE_URL;
    delete process.env.HUMANLESS_BASE_URL;
    expect(new Humanless({ apiKey: "k" }).baseUrl).toBe("https://api.usehumanless.com");
    expect(new Humanless({ apiKey: "k", baseUrl: "http://x/" }).baseUrl).toBe("http://x");
    if (prev !== undefined) process.env.HUMANLESS_BASE_URL = prev;
  });

  it("passkeys: register / assert / list / delete hit the documented routes", async () => {
    const calls: { method: string; path: string; body: unknown }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      calls.push({ method: init?.method ?? "GET", path: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.pathname.endsWith("/assert") && (JSON.parse(String(init!.body)) as { origin: string }).origin === "https://evil.example") {
        return new Response(JSON.stringify({ error: { code: "passkey_rp_id_mismatch", message: "no", details: { dom_exception: "SecurityError" } } }), { status: 400 });
      }
      const body = url.pathname.endsWith("/passkeys?rp_id=example.com") || url.pathname.endsWith("/passkeys") ? { passkeys: [{ passkey_id: "p1" }] } : { passkey_id: "p1", response: { id: "c" } };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const hl = new Humanless({ apiKey: "k", baseUrl: "http://api.test", fetch });
    const pk = hl.passkeys("idn");
    const options = { challenge: "AAAA", rp: { name: "Example" } };
    expect((await pk.register(options, "https://app.example.com")).response).toEqual({ id: "c" });
    await pk.assert({ challenge: "AAAA" }, "https://app.example.com", { credentialId: "c" });
    expect(await pk.list({ rpId: "example.com" })).toEqual([{ passkey_id: "p1" }]);
    await pk.delete("p1");
    expect(calls.map((c) => [c.method, c.path])).toEqual([
      ["POST", "/v1/identities/idn/passkeys/register"],
      ["POST", "/v1/identities/idn/passkeys/assert"],
      ["GET", "/v1/identities/idn/passkeys?rp_id=example.com"],
      ["DELETE", "/v1/identities/idn/passkeys/p1"],
    ]);
    expect(calls[0]!.body).toEqual({ options, origin: "https://app.example.com" });
    expect(calls[1]!.body).toMatchObject({ credential_id: "c" });
    await expect(hl.assertPasskey("idn", { challenge: "AAAA" }, "https://evil.example")).rejects.toMatchObject({
      code: "passkey_rp_id_mismatch",
      details: { dom_exception: "SecurityError" },
    });
  });

  it("creates an identity with Bearer auth and the request body", async () => {
    const api = new FakeApi();
    const hl = new Humanless({ apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch });
    const idn = await hl.createIdentity({ channels: ["email", "totp"], ttl_seconds: 600 });
    expect(idn.email).toMatch(/@/);
    expect(idn.totp_secret).toBe("JBSWY3DPEHPK3PXP");
    expect(api.calls[0]).toMatchObject({
      method: "POST",
      path: "/v1/identities",
      body: { channels: ["email", "totp"], ttl_seconds: 600 },
      auth: `Bearer ${api.key}`,
    });
  });

  it("maps API errors, details and Retry-After onto HumanlessError", async () => {
    const api = new FakeApi();
    const hl = new Humanless({ apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch });
    api.failNext = { status: 402, code: "credits_exhausted", message: "no credits", details: { billing_url: "https://b" } };
    const e = await hl.createIdentity().catch((x) => x);
    expect(e).toBeInstanceOf(HumanlessError);
    expect(e.isCreditsExhausted).toBe(true);
    expect(e.details).toEqual({ billing_url: "https://b" });
    api.failNext = { status: 429, code: "rate_limited", message: "slow down", retryAfter: 7 };
    const r = await hl.createIdentity().catch((x) => x);
    expect(r.retryAfterSeconds).toBe(7);
    const u = await new Humanless({ apiKey: "bad", baseUrl: "http://api.test", fetch: api.fetch }).createIdentity().catch((x) => x);
    expect(u.status).toBe(401);
    expect(u.code).toBe("unauthorized");
  });

  it("waitForCode re-polls on 408 and skips messages without a code", async () => {
    const api = new FakeApi();
    const hl = new Humanless({ apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch });
    const idn = await hl.createIdentity();
    const since = Date.now();
    let polls = 0;
    const origFetch = api.fetch;
    const fetchSpy: typeof fetch = async (i, init) => {
      if (String(i).includes("/wait") && ++polls === 2) {
        const t = Date.now();
        api.deliver(idn.identity_id, { raw_snippet: "Welcome!", received_at: new Date(t).toISOString() });
        api.deliver(idn.identity_id, { code: "424242", received_at: new Date(t + 5).toISOString() });
      }
      return origFetch(i, init);
    };
    const hl2 = new Humanless({ apiKey: api.key, baseUrl: "http://api.test", fetch: fetchSpy });
    const m = await hl2.waitForCode({ identityId: idn.identity_id, since, timeout: 5 });
    expect(m.code).toBe("424242");
    const waits = api.calls.filter((c) => c.path.endsWith("/wait"));
    expect(waits[0]!.query.since).toBe(String(since));
    expect(Number(waits[0]!.query.timeout)).toBeLessThanOrEqual(5);
    expect(waits[0]!.query.channel).toBe("any");
  });

  it("throws HumanlessTimeoutError (status 408) after the overall deadline", async () => {
    const api = new FakeApi();
    const hl = new Humanless({ apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch });
    const idn = await hl.createIdentity();
    const e = await hl.waitForLink({ identityId: idn.identity_id, timeout: 0.05 }).catch((x) => x);
    expect(e).toBeInstanceOf(HumanlessTimeoutError);
    expect(e.status).toBe(408);
  });

  it("withIdentity always deletes, even when the callback throws", async () => {
    const api = new FakeApi();
    const hl = new Humanless({ apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch });
    await expect(withIdentity(hl, { channels: ["email"] }, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(api.calls.at(-1)).toMatchObject({ method: "DELETE" });
    expect([...api.identities.values()][0]!.status).toBe("deleted");
  });
});
