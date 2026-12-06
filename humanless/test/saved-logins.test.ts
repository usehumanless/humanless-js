import { describe, expect, it } from "vitest";
import { Humanless, HumanlessError, type StorageState } from "../src/index.js";
import { FakeApi } from "./fake-api.js";

const SITE = "https://app.example.test";
const STATE: StorageState = {
  cookies: [{ name: "sid", value: "abc", domain: "app.example.test", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" }],
  origins: [{ origin: SITE, localStorage: [{ name: "token", value: "t" }] }],
};

async function setup() {
  const api = new FakeApi();
  const hl = new Humanless({ apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch });
  const idn = await hl.createIdentity();
  return { api, hl, idn, me: hl.identity(idn.identity_id) };
}

describe("saved logins", () => {
  it("encodes the origin into the path (URL objects and full URLs keep only scheme + host)", async () => {
    const { api, me, idn } = await setup();
    await me.logins.save(SITE, { username: "u@example.test", password: "fake-password" });
    await me.logins.save(new URL(`${SITE}/login?next=/x`), { notes: "n" });
    await me.logins.save(`${SITE}/signup`, { notes: "m" });
    await me.logins.save("app.example.test", { notes: "bare host: the API reads it as https" });
    const puts = api.calls.filter((c) => c.method === "PUT");
    const enc = `/v1/identities/${idn.identity_id}/logins/${encodeURIComponent(SITE)}`;
    expect(puts.map((c) => c.path)).toEqual([enc, enc, enc, `/v1/identities/${idn.identity_id}/logins/app.example.test`]);
    expect(puts[0]!.body).toEqual({ username: "u@example.test", password: "fake-password" });
    expect(puts[1]!.body).toEqual({ notes: "n" });
  });

  it("save -> get -> list -> delete; generatePassword returns the password once", async () => {
    const { me } = await setup();
    const saved = await me.logins.save(SITE, { username: "u@example.test", password: "fake-password" });
    expect(saved).toMatchObject({ origin: SITE, has_password: true });
    expect(saved).not.toHaveProperty("password");
    expect((await me.logins.get(SITE)).password).toBe("fake-password");
    const gen = await me.logins.generatePassword(SITE, { length: 24 });
    expect(gen.password).toHaveLength(24);
    expect(gen.password_generated).toBe(true);
    expect((await me.logins.get(SITE)).password).toBe(gen.password);
    expect((await me.logins.list()).map((l) => l.origin)).toEqual([SITE]);
    expect(await me.logins.delete(SITE)).toMatchObject({ deleted: true });
    const e = await me.logins.get(SITE).catch((x) => x);
    expect(e).toBeInstanceOf(HumanlessError);
    expect(e.code).toBe("login_not_found");
  });

  it("surfaces a missing secrets permission as forbidden with details", async () => {
    const { api, me } = await setup();
    await me.logins.save(SITE, { password: "fake-password" });
    api.vault.secrets = false;
    const e = await me.logins.get(SITE).catch((x) => x);
    expect(e.isForbidden).toBe(true);
    expect(e.details).toEqual({ required_permission: "secrets" });
    // Saving still works without it.
    await expect(me.sessions.save(SITE, STATE)).resolves.toMatchObject({ cookie_count: 1 });
    await expect(me.sessions.load(SITE)).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("saved sessions", () => {
  it("save(origin, storageState) and load(origin) round-trip", async () => {
    const { api, me, hl, idn } = await setup();
    const s = await me.sessions.save(SITE, STATE, { expiresAt: new Date(Date.now() + 60_000) });
    expect(s).toMatchObject({ origin: SITE, cookie_count: 1, origin_count: 1 });
    const put = api.calls.find((c) => c.method === "PUT")!;
    expect(put.body).toMatchObject({ storage_state: STATE, expires_at: expect.stringMatching(/Z$/) });
    expect(await me.sessions.load(SITE)).toEqual(STATE);
    expect((await hl.getSession(idn.identity_id, SITE)).storage_state).toEqual(STATE);
    expect(await me.sessions.list()).toHaveLength(1);
  });

  it("load returns null when nothing is saved or the session expired, and rethrows other errors", async () => {
    const { api, me } = await setup();
    expect(await me.sessions.load(SITE)).toBeNull();
    await me.sessions.save(SITE, STATE, { expiresAt: new Date(Date.now() - 1).toISOString() });
    expect(await me.sessions.load(SITE)).toBeNull();
    api.failNext = { status: 500, code: "internal_error", message: "boom" };
    await expect(me.sessions.load(SITE)).rejects.toMatchObject({ status: 500 });
    expect(await me.sessions.delete(SITE)).toMatchObject({ deleted: false });
  });

  it("omits expires_at unless given; null clears", async () => {
    const { api, me } = await setup();
    await me.sessions.save(SITE, STATE);
    await me.sessions.save(SITE, STATE, { expiresAt: null });
    const puts = api.calls.filter((c) => c.method === "PUT").map((c) => c.body as Record<string, unknown>);
    expect(puts[0]).not.toHaveProperty("expires_at");
    expect(puts[1]).toHaveProperty("expires_at", null);
  });
});
