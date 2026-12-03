import { FakeApi } from "./fake-api.js";
import { test, expect, bindIdentity, Humanless } from "../src/index.js";

// Runs against an in-memory Humanless API: no browser and no network needed.
const api = new FakeApi();
test.use({ humanlessOptions: { apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch } });

const deletedIds = () => api.calls.filter((c) => c.method === "DELETE").map((c) => c.path.split("/").pop());

test("identity is created lazily with default email channel and annotated", async ({ identity }, testInfo) => {
  expect(identity.email).toMatch(/@inbox\.usehumanless\.com$/);
  expect(identity.channels).toEqual(["email"]);
  expect(testInfo.annotations).toContainEqual({ type: "humanless.identity", description: identity.identity_id });
});

test("waitForCode / waitForLink are bound to the identity and honour since", async ({ identity }) => {
  const since = Date.now();
  api.deliver(identity.identity_id, { code: "246810", received_at: new Date(since + 1).toISOString() });
  const m = await identity.waitForCode({ since, timeout: 5 });
  expect(m.code).toBe("246810");
  const wait = api.calls.filter((c) => c.path === `/v1/identities/${identity.identity_id}/wait`).at(-1)!;
  expect(wait.query.since).toBe(String(since));
  api.deliver(identity.identity_id, { url: "http://localhost:3000/magic?t=abc", received_at: new Date(since + 2).toISOString() });
  expect((await identity.waitForLink({ timeout: 5 })).url).toBe("http://localhost:3000/magic?t=abc");
});

test.describe("with totp", () => {
  test.use({ identityOptions: { channels: ["email", "totp"] } });
  test("totp() skips a code that is about to expire", async ({ identity }) => {
    expect(identity.totp_secret).toBeTruthy();
    api.totpQueue.push({ code: "000001", seconds_remaining: 1 }, { code: "000002", seconds_remaining: 30 });
    expect((await identity.totp()).code).toBe("000002");
    api.totpQueue.push({ code: "000003", seconds_remaining: 1 });
    expect((await identity.totp({ fresh: false })).code).toBe("000003");
  });
});

test("newIdentity creates extra identities that are all cleaned up", async ({ newIdentity }) => {
  const a = await newIdentity();
  const b = await newIdentity({ channels: ["totp"] });
  expect(a.identity_id).not.toBe(b.identity_id);
  expect(b.email).toBeNull();
  (globalThis as Record<string, unknown>).__extra = [a.identity_id, b.identity_id];
});

test("the identity is deleted even when the test fails", async ({ identity }) => {
  (globalThis as Record<string, unknown>).__failed = identity.identity_id;
  test.fail(true, "intentional failure to prove cleanup");
  expect(1).toBe(2);
});

test("bindIdentity works with a plain client", async () => {
  const hl = new Humanless({ apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch });
  const idn = bindIdentity(hl, await hl.createIdentity());
  await idn.delete();
  expect(api.identities.get(idn.identity_id)!.status).toBe("deleted");
});

test.afterAll(() => {
  const created = api.calls.filter((c) => c.method === "POST").length;
  const deleted = new Set(deletedIds());
  const g = globalThis as Record<string, unknown>;
  for (const id of [...(g.__extra as string[]), g.__failed as string]) expect(deleted.has(id)).toBe(true);
  // Every identity any test created was deleted.
  expect(deleted.size).toBe(created);
  expect([...api.identities.values()].every((i) => i.status === "deleted")).toBe(true);
});
