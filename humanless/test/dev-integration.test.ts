/**
 * End to end: the real SDK talks to `humanless dev` over HTTP while mail arrives over SMTP. This is the same
 * code a test suite runs against api.usehumanless.com; only HUMANLESS_BASE_URL differs.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/commands.js";
import { startDevServer, type DevServer } from "../src/dev/index.js";
import { Humanless, HumanlessError, withIdentity } from "../src/index.js";
import { smtpSend, verificationEmail } from "./smtp-client.js";

let dev: DevServer;
let hl: Humanless;

beforeAll(async () => {
  dev = await startDevServer({ port: 0, smtpPort: 0 });
  hl = new Humanless({ apiKey: "hl_dev_test", baseUrl: dev.baseUrl });
});
afterAll(async () => {
  await dev.close();
});

const send = (to: string, opts: Parameters<typeof verificationEmail>[1] = {}, auth?: "plain" | "login") =>
  smtpSend({ port: dev.smtpPort, from: "no-reply@acme.test", to: [to], data: verificationEmail(to, opts), auth });

describe("humanless dev + SDK", () => {
  it("waitForCode gets the code from mail sent over SMTP", async () => {
    const id = await hl.createIdentity({ channels: ["email"] });
    expect(id.email).toMatch(/@humanless\.local$/);
    const since = Date.now();
    setTimeout(() => void send(id.email!, { code: "482913" }), 50); // "the app sends the email"
    const msg = await hl.waitForCode({ identityId: id.identity_id, since, timeout: 10 });
    expect(msg).toMatchObject({ type: "otp", code: "482913", channel: "email", sender: "no-reply@acme.test", subject: "Your Acme code" });
    await hl.deleteIdentity(id.identity_id);
  });

  it("waitForLink skips a welcome mail and returns the magic link (AUTH LOGIN client)", async () => {
    await withIdentity(hl, { channels: ["email"] }, async (id) => {
      const since = Date.now();
      await send(id.email!, { subject: "Welcome to Acme" }, "login");
      await send(id.email!, { link: "https://acme.test/auth/magic?token=t0k3n", subject: "Sign in to Acme" }, "plain");
      const msg = await hl.waitForLink({ identityId: id.identity_id, since, timeout: 5 });
      expect(msg.url).toBe("https://acme.test/auth/magic?token=t0k3n");
      expect(msg.type).toBe("magic_link");
    });
  });

  it("HUMANLESS_BASE_URL alone switches the SDK to the local catcher", async () => {
    const prev = process.env.HUMANLESS_BASE_URL;
    process.env.HUMANLESS_BASE_URL = dev.baseUrl + "/v1";
    try {
      const local = new Humanless({ apiKey: "hl_dev_anything" });
      expect(local.baseUrl).toBe(dev.baseUrl);
      const id = await local.createIdentity({ channels: ["email", "totp"] });
      const t = await local.getTotp(id.identity_id);
      expect(t.code).toMatch(/^\d{6}$/);
      expect(t.seconds_remaining).toBeGreaterThan(0);
    } finally {
      if (prev === undefined) delete process.env.HUMANLESS_BASE_URL;
      else process.env.HUMANLESS_BASE_URL = prev;
    }
  });

  it("answers errors in the API's shape", async () => {
    const noKey = await fetch(`${dev.baseUrl}/v1/identities`, { method: "POST" });
    expect(noKey.status).toBe(401);
    expect((await noKey.json()).error.code).toBe("unauthorized");
    const e404 = await hl.getIdentity("00000000-0000-0000-0000-000000000000").catch((e) => e);
    expect(e404).toBeInstanceOf(HumanlessError);
    expect([e404.status, e404.code]).toEqual([404, "not_found"]);
    const sms = await hl.createIdentity({ channels: ["sms"] }).catch((e) => e);
    expect([sms.status, sms.code]).toEqual([400, "sms_not_available_locally"]);
    const keys = await hl.listKeys().catch((e) => e);
    expect([keys.status, keys.code]).toEqual([501, "not_available_locally"]);
    const bad = await fetch(`${dev.baseUrl}/v1/identities`, { method: "POST", headers: { authorization: "Bearer k" }, body: "{" });
    expect((await bad.json()).error.code).toBe("invalid_json");
  });

  it("a single wait round answers 408 timeout, and the SDK re-polls until its deadline", async () => {
    const id = await hl.createIdentity();
    const r = await fetch(`${dev.baseUrl}/v1/identities/${id.identity_id}/wait?timeout=0.2`, { headers: { authorization: "Bearer k" } });
    expect(r.status).toBe(408);
    expect((await r.json()).error.code).toBe("timeout");
    await expect(hl.waitForMessage({ identityId: id.identity_id, timeout: 0.3 })).rejects.toMatchObject({ status: 408, code: "timeout" });
    await hl.deleteIdentity(id.identity_id);
    const gone = await hl.waitForMessage({ identityId: id.identity_id, timeout: 1 }).catch((e) => e);
    expect([gone.status, gone.code]).toEqual([410, "identity_ended"]);
  });

  it("serves the SSE variant of wait", async () => {
    const id = await hl.createIdentity();
    setTimeout(() => void send(id.email!, { code: "777123" }), 50);
    const r = await fetch(`${dev.baseUrl}/v1/identities/${id.identity_id}/wait?timeout=5`, {
      headers: { authorization: "Bearer k", accept: "text/event-stream" },
    });
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    const text = await r.text();
    const m = /event: message\ndata: (.*)\n\n/.exec(text);
    expect(JSON.parse(m![1]!)).toMatchObject({ type: "otp", code: "777123" });
    const t = await fetch(`${dev.baseUrl}/v1/identities/${id.identity_id}/wait?timeout=0.1`, {
      headers: { authorization: "Bearer k", accept: "text/event-stream" },
    });
    expect(await t.text()).toMatch(/^event: timeout\ndata: \{"error":\{"code":"timeout"/);
  });

  it("accepts mail for any address and shows it on the inbox page's state", async () => {
    await send("anyone@whatever.test", { code: "999000" });
    const state = await (await fetch(`${dev.baseUrl}/_dev/state`)).json();
    const m = state.mails.find((x: { recipients: string[] }) => x.recipients.includes("anyone@whatever.test"));
    expect(m).toMatchObject({ code: "999000", identity_ids: [] });
    const page = await fetch(dev.baseUrl + "/");
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toContain("humanless dev");
    const detail = await (await fetch(`${dev.baseUrl}/_dev/mails/${m.id}`)).json();
    expect(detail.message).toMatchObject({ type: "otp", code: "999000", channel: "email" });
    const html = await fetch(`${dev.baseUrl}/_dev/mails/${m.id}/html`);
    expect(html.headers.get("content-security-policy")).toMatch(/^sandbox/);
  });

  it("handles dot-stuffed lines and many recipients in one SMTP transaction", async () => {
    const a = await hl.createIdentity();
    const b = await hl.createIdentity();
    const data = verificationEmail(a.email!, { code: "246810" }).replace("Thanks, Acme", ".leading dot line\r\nThanks, Acme");
    await smtpSend({ port: dev.smtpPort, from: "x@acme.test", to: [a.email!, b.email!], data });
    const [ma, mb] = await Promise.all([
      hl.waitForCode({ identityId: a.identity_id, timeout: 5 }),
      hl.waitForCode({ identityId: b.identity_id, timeout: 5 }),
    ]);
    expect([ma.code, mb.code]).toEqual(["246810", "246810"]);
    const stored = dev.store.mails.find((m) => m.recipients.includes(a.email!))!;
    expect(stored.text).toContain("\n.leading dot line");
  });
});

describe("humanless dev CLI", () => {
  it("starts, prints how to connect, and stops", async () => {
    const out: string[] = [];
    let stop!: () => void;
    const stopped = new Promise<void>((r) => (stop = r));
    const done = run({
      argv: ["dev", "--port", "0", "--smtp-port", "0", "--domain", "mail.myapp.test"],
      env: {},
      cwd: process.cwd(),
      home: process.cwd(),
      stdout: (s) => out.push(s),
      stderr: (s) => out.push(s),
      interactive: false,
      prompt: async () => "",
      untilStopped: () => stopped,
    });
    await new Promise((r) => setTimeout(r, 100));
    const text = out.join("");
    expect(text).toMatch(/export HUMANLESS_BASE_URL=http:\/\/localhost:\d+/);
    expect(text).toMatch(/@mail\.myapp\.test/);
    expect(text).not.toMatch(/sms/i);
    stop();
    expect(await done).toBe(EXIT.ok);
  });

  it("rejects bad flags with exit 2", async () => {
    const err: string[] = [];
    const io = { env: {}, cwd: ".", home: ".", stdout: () => {}, stderr: (s: string) => err.push(s), interactive: false, prompt: async () => "" };
    expect(await run({ ...io, argv: ["dev", "--port", "abc"] })).toBe(EXIT.usage);
    expect(await run({ ...io, argv: ["dev", "--domain", "bad domain"] })).toBe(EXIT.usage);
  });

  it("reports a busy port clearly", async () => {
    const err: string[] = [];
    const code = await run({
      argv: ["dev", "--port", String(dev.port), "--smtp-port", "0"],
      env: {},
      cwd: ".",
      home: ".",
      stdout: () => {},
      stderr: (s) => err.push(s),
      interactive: false,
      prompt: async () => "",
      untilStopped: async () => {},
    });
    expect(code).toBe(EXIT.error);
    expect(err.join("")).toMatch(/already in use/);
  });
});
