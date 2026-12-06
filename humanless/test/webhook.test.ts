import { createHmac, createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Humanless, HumanlessError, isApprovalPending, verifyWebhook, WebhookVerificationError, type ApprovalPending } from "../src/index.js";
import { hmacSha256, sha256 } from "../src/webhook.js";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const SECRET = "whsec_test_" + "a".repeat(32);
const sign = (secret: string, t: number, body: string) => createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");

describe("sha256 / hmac (pure JS)", () => {
  it("matches node:crypto across lengths, including block boundaries and multi-byte UTF-8", () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 128, 1000, 70_000]) {
      const data = randomBytes(n);
      expect(hex(sha256(data))).toBe(createHash("sha256").update(data).digest("hex"));
      const key = randomBytes((n % 100) + 1);
      expect(hex(hmacSha256(key, data))).toBe(createHmac("sha256", key).update(data).digest("hex"));
    }
    const longKey = randomBytes(200); // > block size: hashed first
    expect(hex(hmacSha256(longKey, Buffer.from("x")))).toBe(createHmac("sha256", longKey).update("x").digest("hex"));
    expect(hex(sha256(new TextEncoder().encode("héllo ✓ 你好")))).toBe(createHash("sha256").update("héllo ✓ 你好").digest("hex"));
  });
});

describe("verifyWebhook", () => {
  const now = 1_800_000_000;
  const body = JSON.stringify({ id: "evt_1", type: "message.received", created_at: "2027-01-15T08:00:00.000Z", data: { code: "123456", subject: "Ünïcode ✓" } });

  it("returns the parsed event for a valid signature (string or raw bytes)", () => {
    const header = `t=${now},v1=${sign(SECRET, now, body)}`;
    const ev = verifyWebhook<{ code: string }>(body, header, SECRET, { nowSeconds: now });
    expect(ev).toMatchObject({ id: "evt_1", type: "message.received", data: { code: "123456" } });
    expect(verifyWebhook(new TextEncoder().encode(body), header, SECRET, { nowSeconds: now }).id).toBe("evt_1");
  });

  it("accepts either v1 during a secret rotation", () => {
    const header = `t=${now},v1=${sign("whsec_new", now, body)},v1=${sign(SECRET, now, body)}`;
    expect(verifyWebhook(body, header, SECRET, { nowSeconds: now }).id).toBe("evt_1");
    expect(verifyWebhook(body, header, "whsec_new", { nowSeconds: now }).id).toBe("evt_1");
  });

  const reason = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(WebhookVerificationError);
      return (e as WebhookVerificationError).reason;
    }
    throw new Error("did not throw");
  };

  it("rejects a tampered body, a wrong secret, a stale or future timestamp, and a missing header", () => {
    const header = `t=${now},v1=${sign(SECRET, now, body)}`;
    expect(reason(() => verifyWebhook(body.replace("123456", "654321"), header, SECRET, { nowSeconds: now }))).toBe("signature_mismatch");
    expect(reason(() => verifyWebhook(body, header, "whsec_other", { nowSeconds: now }))).toBe("signature_mismatch");
    expect(reason(() => verifyWebhook(body, header, SECRET, { nowSeconds: now + 301 }))).toBe("timestamp_out_of_tolerance");
    expect(reason(() => verifyWebhook(body, header, SECRET, { nowSeconds: now - 301 }))).toBe("timestamp_out_of_tolerance");
    expect(verifyWebhook(body, header, SECRET, { nowSeconds: now + 3000, toleranceSeconds: 3600 }).id).toBe("evt_1");
    expect(reason(() => verifyWebhook(body, undefined, SECRET))).toBe("missing_header");
    expect(reason(() => verifyWebhook(body, `t=${now}`, SECRET, { nowSeconds: now }))).toBe("no_signature");
    expect(reason(() => verifyWebhook(body, `v1=${sign(SECRET, now, body)}`, SECRET, { nowSeconds: now }))).toBe("no_signature");
    // A signature for another timestamp does not transfer.
    expect(reason(() => verifyWebhook(body, `t=${now + 1},v1=${sign(SECRET, now, body)}`, SECRET, { nowSeconds: now }))).toBe("signature_mismatch");
    expect(() => verifyWebhook(body, header, "")).toThrow(TypeError);
  });
});

describe("waiting through human approval (202 approval_pending)", () => {
  const pending: ApprovalPending = {
    status: "approval_pending",
    type: "otp",
    code: null,
    url: null,
    channel: "email",
    sender: "security@example.com",
    subject: null,
    received_at: "2027-01-15T08:00:00.000Z",
    raw_snippet: "",
    approval: { approval_id: "ap_1", status: "pending", expires_at: "2027-01-15T08:10:00.000Z", review_url: "https://app.test/approvals/ap_1" },
  };
  const approved = { type: "otp", code: "424242", url: null, channel: "email", sender: "security@example.com", subject: "Your code", received_at: pending.received_at, raw_snippet: "424242", approval: { ...pending.approval, status: "approved" } };

  const scripted = (responses: Array<{ status: number; body: unknown }>) => {
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      const r = responses.shift();
      if (!r) throw new Error("no more scripted responses");
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    return { f, urls };
  };

  it("keeps waiting, reports the request once, and returns the code once approved", async () => {
    const { f, urls } = scripted([
      { status: 202, body: pending },
      { status: 202, body: pending }, // still pending after a round: not reported twice
      { status: 200, body: approved },
    ]);
    const seen: ApprovalPending[] = [];
    const hl = new Humanless({ apiKey: "k", baseUrl: "http://api.test", fetch: f });
    const m = await hl.waitForCode({ identityId: "id_1", since: Date.parse(pending.received_at) - 1000, timeout: 30, onApprovalPending: (p) => seen.push(p) });
    expect(m.code).toBe("424242");
    expect(m.approval?.status).toBe("approved");
    expect(seen.map((p) => p.approval.review_url)).toEqual(["https://app.test/approvals/ap_1"]);
    expect(isApprovalPending(pending)).toBe(true);
    // A held message never advances `since` past itself.
    for (const u of urls) expect(new URL(u).searchParams.get("since")).toBe(String(Date.parse(pending.received_at) - 1000));
  });

  it("surfaces a denial as HumanlessError approval_denied", async () => {
    const { f } = scripted([
      { status: 202, body: pending },
      { status: 403, body: { error: { code: "approval_denied", message: "The account owner denied this code.", details: { approval_id: "ap_1" } } } },
    ]);
    const hl = new Humanless({ apiKey: "k", baseUrl: "http://api.test", fetch: f });
    const e = await hl.waitForCode({ identityId: "id_1", timeout: 30 }).catch((x) => x);
    expect(e).toBeInstanceOf(HumanlessError);
    expect(e).toMatchObject({ status: 403, code: "approval_denied" });
  });
});
