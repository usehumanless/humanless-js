import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Humanless, HumanlessError, HumanlessTimeoutError, withIdentity } from "../src/index.js";
import { FakeApi } from "./fake-api.js";

const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

describe("SDK", () => {
  it("is a verbatim copy of the app repo sdk/index.ts (drift guard, skipped when the app repo is absent)", () => {
    const upstream = new URL("../../../../humanless/sdk/index.ts", import.meta.url);
    if (!existsSync(upstream)) return;
    expect(sha(new URL("../src/index.ts", import.meta.url).pathname)).toBe(sha(upstream.pathname));
  });

  it("requires an apiKey and defaults to the production base URL", () => {
    expect(() => new Humanless({ apiKey: "" })).toThrow(/apiKey is required/);
    const prev = process.env.HUMANLESS_BASE_URL;
    delete process.env.HUMANLESS_BASE_URL;
    expect(new Humanless({ apiKey: "k" }).baseUrl).toBe("https://api.usehumanless.com");
    expect(new Humanless({ apiKey: "k", baseUrl: "http://x/" }).baseUrl).toBe("http://x");
    if (prev !== undefined) process.env.HUMANLESS_BASE_URL = prev;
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
