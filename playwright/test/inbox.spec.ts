import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeApi } from "./fake-api.js";
import { test, expect, toInbox, recordForCleanup, Humanless } from "../src/index.js";

// The zero-config `inbox` fixture, against an in-memory Humanless API (no browser, no network).
const api = new FakeApi();
test.use({ humanlessOptions: { apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch } });

const cleanupFile = join(mkdtempSync(join(tmpdir(), "hl-pw-")), "ids.txt");
process.env.HUMANLESS_CLEANUP_FILE = cleanupFile;

test("inbox.email, inbox.code() and inbox.link() return plain values", async ({ inbox }) => {
  expect(inbox.email).toMatch(/@inbox\.usehumanless\.com$/);
  api.deliver(inbox.id, { code: "482913" });
  api.deliver(inbox.id, { url: "http://localhost:3000/magic?t=1" });
  expect(await inbox.code({ timeout: 5 })).toBe("482913");
  expect(await inbox.link({ timeout: 5 })).toBe("http://localhost:3000/magic?t=1");
  api.deliver(inbox.id, { subject: "Welcome" });
  expect((await inbox.message({ timeout: 5 })).subject).toBe("Welcome");
});

test("inbox is the same identity as the identity fixture", async ({ inbox, identity }) => {
  expect(inbox.id).toBe(identity.identity_id);
  expect(inbox.identity.identity_id).toBe(identity.identity_id);
  expect(api.calls.filter((c) => c.method === "POST" && c.path === "/v1/identities").length).toBeGreaterThan(0);
});

test("inbox.totp() explains how to enable the totp channel", async ({ inbox }) => {
  await expect(inbox.totp()).rejects.toThrow(/"totp" channel/);
});

test.describe("with the totp channel", () => {
  test.use({ identityOptions: { channels: ["email", "totp"] } });
  test("inbox.totp() returns a fresh code string", async ({ inbox }) => {
    expect(inbox.totpSecret).toBe("JBSWY3DPEHPK3PXP");
    api.totpQueue.push({ code: "000001", seconds_remaining: 1 }, { code: "000002", seconds_remaining: 30 });
    expect(await inbox.totp()).toBe("000002");
  });
});

test.describe("without the email channel", () => {
  test.use({ identityOptions: { channels: ["totp"] } });
  test("inbox.email throws a helpful error", async ({ inbox }) => {
    expect(() => inbox.email).toThrow(/no email channel/);
  });
});

test("inbox.enrollTotp() accepts a setup key, an otpauth URI or a QR data URL", async ({ inbox }) => {
  const a = await inbox.enrollTotp("jbsw y3dp-ehpk 3pxp");
  expect(a.firstCode).toBe("111111");
  expect(api.authenticators.get(a.id)!.body).toMatchObject({ secret: "JBSWY3DPEHPK3PXP" });
  api.authenticators.get(a.id)!.codes.push({ code: "900001", seconds_remaining: 2 }, { code: "900002", seconds_remaining: 29 });
  expect(await a.code()).toBe("900002");

  const b = await inbox.enrollTotp("otpauth://totp/Acme:me?secret=JBSWY3DPEHPK3PXP&issuer=Acme");
  expect(api.authenticators.get(b.id)!.body).toMatchObject({ otpauth_uri: "otpauth://totp/Acme:me?secret=JBSWY3DPEHPK3PXP&issuer=Acme" });
  const c = await inbox.enrollTotp("data:image/png;base64,iVBORw0KGgo=");
  expect(api.authenticators.get(c.id)!.body).toMatchObject({ qr_image: "data:image/png;base64,iVBORw0KGgo=" });
  const d = await inbox.enrollTotp({ secret: "JBSWY3DPEHPK3PXP", digits: 8 });
  expect(api.authenticators.get(d.id)!.body).toMatchObject({ secret: "JBSWY3DPEHPK3PXP", digits: 8 });
});

test("newInbox() creates more inboxes that are cleaned up", async ({ inbox, newInbox }) => {
  const invitee = await newInbox();
  expect(invitee.email).not.toBe(inbox.email);
  (globalThis as Record<string, unknown>).__invitee = invitee.id;
});

test("toInbox() works with a plain client outside fixtures", async () => {
  const hl = new Humanless({ apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch });
  const inbox = toInbox(hl, await hl.createIdentity());
  api.deliver(inbox.id, { code: "135790" });
  expect(await inbox.code({ timeout: 5 })).toBe("135790");
  await inbox.delete();
});

test("recordForCleanup() is a no-op without HUMANLESS_CLEANUP_FILE", () => {
  const saved = process.env.HUMANLESS_CLEANUP_FILE;
  delete process.env.HUMANLESS_CLEANUP_FILE;
  expect(() => recordForCleanup("x")).not.toThrow();
  process.env.HUMANLESS_CLEANUP_FILE = saved;
});

test.afterAll(() => {
  const deleted = new Set(api.calls.filter((c) => c.method === "DELETE").map((c) => c.path.split("/").pop()));
  expect(deleted.has((globalThis as Record<string, unknown>).__invitee as string)).toBe(true);
  // Every identity was deleted, and every fixture-created one was written to the cleanup file.
  expect([...api.identities.values()].every((i) => i.status === "deleted")).toBe(true);
  const recorded = readFileSync(cleanupFile, "utf8").trim().split("\n");
  const fixtureCreated = [...api.identities.keys()].length - 1; // toInbox() test used a plain client
  expect(recorded.length).toBe(fixtureCreated);
});
