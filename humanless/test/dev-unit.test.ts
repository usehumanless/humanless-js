import { describe, expect, it } from "vitest";
import { addressOf, decodeWords, parseMail } from "../src/dev/mime.js";
import { parseMessage } from "../src/dev/parser.js";
import { pathArg } from "../src/dev/smtp.js";
import { DevApiError, DevStore } from "../src/dev/store.js";
import { totp } from "../src/dev/totp.js";
import { verificationEmail } from "./smtp-client.js";

const raw = (to: string, opts: Parameters<typeof verificationEmail>[1] = {}) => ({ from: "no-reply@acme.test", recipients: [to], raw: verificationEmail(to, opts) });

function apiError(fn: () => unknown): DevApiError {
  try {
    fn();
  } catch (e) {
    if (e instanceof DevApiError) return e;
    throw e;
  }
  throw new Error("expected a DevApiError");
}

describe("mime", () => {
  it("reads multipart/alternative with quoted-printable and base64 parts", () => {
    const html = Buffer.from('<p>Votre code: <b>739201</b></p><a href="https://acme.test/verify?t=1">Vérifier</a>').toString("base64");
    const m = parseMail(
      [
        "From: =?utf-8?Q?Acm=C3=A9?= <hello@acme.test>",
        "To: user@humanless.local",
        "Subject: =?utf-8?B?Vm90cmUgY29kZSDDqXTDqQ==?=",
        'Content-Type: multipart/alternative; boundary="xyz"',
        "",
        "preamble",
        "--xyz",
        "Content-Type: text/plain; charset=utf-8",
        "Content-Transfer-Encoding: quoted-printable",
        "",
        "Votre code de v=C3=A9rification est 739201. Un tr=",
        "=C3=A8s long texte.",
        "--xyz",
        "Content-Type: text/html; charset=utf-8",
        "Content-Transfer-Encoding: base64",
        "",
        html,
        "--xyz--",
        "epilogue",
      ].join("\r\n"),
    );
    expect(m.subject).toBe("Votre code été");
    expect(m.from).toBe("Acmé <hello@acme.test>");
    expect(m.fromAddress).toBe("hello@acme.test");
    expect(m.text).toBe("Votre code de vérification est 739201. Un très long texte.");
    expect(m.html).toContain("Vérifier");
    expect(m.text).not.toContain("epilogue");
  });

  it("walks nested multipart/mixed and skips attachments", () => {
    const m = parseMail(
      [
        "Subject: hi",
        "Content-Type: multipart/mixed; boundary=outer",
        "",
        "--outer",
        "Content-Type: multipart/alternative; boundary=inner",
        "",
        "--inner",
        "Content-Type: text/plain",
        "",
        "plain body",
        "--inner--",
        "--outer",
        "Content-Type: text/plain; name=a.txt",
        "Content-Disposition: attachment; filename=a.txt",
        "",
        "ATTACHMENT 123456",
        "--outer--",
      ].join("\n"),
    );
    expect(m.text).toBe("plain body");
    expect(m.html).toBeNull();
  });

  it("decodes latin1 bodies, folded headers and encoded words", () => {
    const m = parseMail("Subject: a very\r\n long subject\r\nContent-Type: text/plain; charset=iso-8859-1\r\n\r\nCaf\xe9 code 1234\r\n");
    expect(m.subject).toBe("a very long subject");
    expect(m.text).toContain("Café code 1234");
    expect(decodeWords("=?ISO-8859-1?Q?caf=E9_ol=E9?= =?utf-8?B?IQ==?=")).toBe("café olé!");
    expect(addressOf('"Last, First" <a.b@c.test>')).toBe("a.b@c.test");
    expect(addressOf("plain@x.test")).toBe("plain@x.test");
  });

  it("treats a message without Content-Type as text/plain", () => {
    expect(parseMail("Subject: s\r\n\r\nhello").text).toBe("hello");
  });
});

describe("vendored parser (same extractor as api.usehumanless.com)", () => {
  it("extracts codes and magic links", () => {
    expect(parseMessage({ channel: "email", subject: "Your code", text: "Your verification code is 482913." })).toEqual({ type: "otp", code: "482913", url: null });
    expect(parseMessage({ channel: "email", subject: "Sign in", html: '<a href="https://app.test/auth/magic?token=x">Sign in</a> <a href="https://app.test/unsubscribe">Unsubscribe</a>' })).toEqual({
      type: "magic_link",
      code: null,
      url: "https://app.test/auth/magic?token=x",
    });
    expect(parseMessage({ channel: "email", subject: "Welcome", text: "Thanks for joining." }).type).toBe("raw");
  });
});

describe("smtp path argument", () => {
  it("parses angle, bare and null paths", () => {
    expect(pathArg("<a@b.test> SIZE=100")).toBe("a@b.test");
    expect(pathArg("a@b.test")).toBe("a@b.test");
    expect(pathArg("<>")).toBe("");
  });
});

describe("store: identities", () => {
  it("creates identities shaped like the API's", () => {
    const s = new DevStore();
    const idn = s.createIdentity({ channels: ["email", "totp"], ttl_seconds: 600 });
    expect(idn.identity_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(idn.email).toMatch(/^hl-[a-z2-7]{10}@humanless\.local$/);
    expect(idn.phone).toBeNull();
    expect(idn.totp_secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(idn.status).toBe("active");
    expect(Date.parse(idn.expires_at) - Date.parse(idn.created_at)).toBe(600_000);
    expect(Object.keys(idn)).toEqual(["identity_id", "channels", "email", "phone", "totp_secret", "status", "expires_at", "created_at", "ended_at"]);
    expect(s.createIdentity({}).channels).toEqual(["email"]);
    expect(s.createIdentity({ channels: ["totp"] }).email).toBeNull();
  });

  it("uses the configured domain, or the one asked for", () => {
    expect(new DevStore({ domain: "Mail.Example.Test" }).createIdentity({}).email).toMatch(/@mail\.example\.test$/);
    expect(new DevStore().createIdentity({ domain: "inbox.myapp.dev" }).email).toMatch(/@inbox\.myapp\.dev$/);
    expect(apiError(() => new DevStore().createIdentity({ domain: "not a domain" })).code).toBe("invalid_domain");
  });

  it("validates like the API and never offers SMS", () => {
    const s = new DevStore();
    expect(apiError(() => s.createIdentity({ channels: ["fax"] })).status).toBe(400);
    expect(apiError(() => s.createIdentity({ channels: [] })).status).toBe(400);
    expect(apiError(() => s.createIdentity({ ttl_seconds: 0 })).status).toBe(400);
    expect(apiError(() => s.createIdentity({ ttl_seconds: 86_401 })).status).toBe(400);
    const sms = apiError(() => s.createIdentity({ channels: ["email", "sms"] }));
    expect([sms.status, sms.code]).toEqual([400, "sms_not_available_locally"]);
    expect(s.identities.size).toBe(0);
  });

  it("404s unknown or malformed ids, deletes idempotently, reports expiry", () => {
    let now = 1_800_000_000_000;
    const s = new DevStore({ now: () => now });
    expect(apiError(() => s.getIdentity("nope")).status).toBe(404);
    expect(apiError(() => s.getIdentity("00000000-0000-0000-0000-000000000000")).code).toBe("not_found");
    const a = s.createIdentity({ ttl_seconds: 60 });
    expect(s.deleteIdentity(a.identity_id)).toEqual({ identity_id: a.identity_id, status: "deleted" });
    expect(s.deleteIdentity(a.identity_id).status).toBe("deleted");
    expect(s.getIdentity(a.identity_id).ended_at).not.toBeNull();
    const b = s.createIdentity({ ttl_seconds: 60 });
    now += 61_000;
    expect(s.getIdentity(b.identity_id).status).toBe("expired");
    expect(apiError(() => s.assertWaitable(b.identity_id, "any")).code).toBe("identity_ended");
  });

  it("lists newest first with a cursor, active only by default", () => {
    let now = 1_800_000_000_000;
    const s = new DevStore({ now: () => now++ });
    const ids = [1, 2, 3].map(() => s.createIdentity({}).identity_id);
    s.deleteIdentity(ids[0]!);
    expect(s.listIdentities({}).identities.map((i) => i.identity_id)).toEqual([ids[2], ids[1]]);
    const p1 = s.listIdentities({ status: "all", limit: "2" });
    expect(p1.identities.map((i) => i.identity_id)).toEqual([ids[2], ids[1]]);
    const p2 = s.listIdentities({ status: "all", limit: "2", cursor: p1.next_cursor! });
    expect(p2).toEqual({ identities: [expect.objectContaining({ identity_id: ids[0], status: "deleted" })], next_cursor: null });
    expect(apiError(() => s.listIdentities({ limit: "500" })).status).toBe(400);
  });

  it("computes TOTP codes with the production algorithm, 409 without the channel", () => {
    const now = 1_800_000_007_000;
    const s = new DevStore({ now: () => now });
    const idn = s.createIdentity({ channels: ["totp"] });
    expect(s.getTotp(idn.identity_id)).toEqual(totp(idn.totp_secret!, now));
    expect(s.getTotp(idn.identity_id).seconds_remaining).toBe(23);
    // RFC 6238 test vector (SHA1, T=59s): 94287082 -> last 6 digits
    expect(totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59_000).code).toBe("287082");
    const e = s.createIdentity({ channels: ["email"] });
    expect(apiError(() => s.getTotp(e.identity_id)).code).toBe("channel_not_enabled");
  });
});

describe("store: routing and wait semantics", () => {
  it("routes by envelope recipient, case-insensitively, and keeps mail for unknown addresses", () => {
    const s = new DevStore();
    const a = s.createIdentity({});
    const b = s.createIdentity({});
    const m1 = s.ingest(raw(a.email!.toUpperCase(), { code: "111111" }));
    const m2 = s.ingest({ ...raw("someone@elsewhere.test", { code: "222222" }) });
    const m3 = s.ingest({ from: "x@acme.test", recipients: [a.email!, b.email!], raw: verificationEmail(a.email!, { code: "333333" }) });
    expect(m1.identityIds).toEqual([a.identity_id]);
    expect(m2.identityIds).toEqual([]);
    expect(m3.identityIds.sort()).toEqual([a.identity_id, b.identity_id].sort());
    expect(s.mailsFor(a.identity_id).map((m) => m.parsed.code)).toEqual(["111111", "333333"]);
    expect(s.mailsFor(b.identity_id).map((m) => m.parsed.code)).toEqual(["333333"]);
    expect(s.mails).toHaveLength(3);
  });

  it("does not route to deleted identities", () => {
    const s = new DevStore();
    const a = s.createIdentity({});
    s.deleteIdentity(a.identity_id);
    expect(s.ingest(raw(a.email!)).identityIds).toEqual([]);
  });

  it("shapes messages like the API's Message", () => {
    const s = new DevStore();
    const a = s.createIdentity({});
    const m = s.ingest(raw(a.email!, { code: "482913", link: "https://acme.test/verify?token=abc" }));
    expect(s.messageView(m)).toEqual({
      type: "otp",
      code: "482913",
      url: "https://acme.test/verify?token=abc",
      channel: "email",
      sender: "no-reply@acme.test",
      subject: "Your Acme code",
      received_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      raw_snippet: "Your verification code is 482913. Sign in: https://acme.test/verify?token=abc Thanks, Acme",
    });
  });

  it("without since: hands each message out once, oldest first", () => {
    let now = 1_800_000_000_000;
    const s = new DevStore({ now: () => now });
    const a = s.createIdentity({});
    s.ingest(raw(a.email!, { code: "111111" }));
    now += 10;
    s.ingest(raw(a.email!, { code: "222222" }));
    expect(s.claimNext(a.identity_id, "any")?.parsed.code).toBe("111111");
    expect(s.claimNext(a.identity_id, "email")?.parsed.code).toBe("222222");
    expect(s.claimNext(a.identity_id, "any")).toBeNull();
    expect(s.claimNext(a.identity_id, "sms")).toBeNull();
  });

  it("with since: re-reads consumed messages received at/after it", () => {
    let now = 1_800_000_000_000;
    const s = new DevStore({ now: () => now });
    const a = s.createIdentity({});
    s.ingest(raw(a.email!, { code: "111111" }));
    const t = (now += 10);
    s.ingest(raw(a.email!, { code: "222222" }));
    expect(s.claimNext(a.identity_id, "any")?.parsed.code).toBe("111111");
    expect(s.claimNext(a.identity_id, "any", t)?.parsed.code).toBe("222222");
    expect(s.claimNext(a.identity_id, "any", t)?.parsed.code).toBe("222222"); // repeatable
    expect(s.claimNext(a.identity_id, "any", t + 1)).toBeNull();
    expect(s.claimNext(a.identity_id, "any")).toBeNull(); // both consumed now
  });

  it("long-poll wakes on delivery, times out with null, 409s the sms channel", async () => {
    const s = new DevStore();
    const a = s.createIdentity({});
    const p = s.waitForMessage(a.identity_id, { channel: "any", timeoutMs: 2000 });
    setTimeout(() => s.ingest(raw(a.email!, { code: "654321" })), 20);
    expect((await p)?.code).toBe("654321");
    expect(await s.waitForMessage(a.identity_id, { channel: "any", timeoutMs: 30 })).toBeNull();
    await expect(s.waitForMessage(a.identity_id, { channel: "sms", timeoutMs: 30 })).rejects.toMatchObject({ status: 409, code: "channel_not_enabled" });
    const ac = new AbortController();
    const q = s.waitForMessage(a.identity_id, { channel: "any", timeoutMs: 5000, signal: ac.signal });
    ac.abort();
    expect(await q).toBeNull();
  });

  it("410s a wait when the identity is deleted mid-wait", async () => {
    const s = new DevStore();
    const a = s.createIdentity({});
    const p = s.waitForMessage(a.identity_id, { channel: "any", timeoutMs: 2000 });
    setTimeout(() => s.deleteIdentity(a.identity_id), 20);
    await expect(p).rejects.toMatchObject({ status: 410, code: "identity_ended" });
  });

  it("caps the mail kept", () => {
    const s = new DevStore({ maxMails: 2 });
    for (let i = 0; i < 4; i++) s.ingest(raw(`u${i}@x.test`));
    expect(s.mails.map((m) => m.recipients[0])).toEqual(["u2@x.test", "u3@x.test"]);
  });
});
