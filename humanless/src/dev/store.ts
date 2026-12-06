/**
 * In-memory state of the local catcher: identities, received mail and the waiters long-polling for it.
 * Semantics mirror the Humanless API (humanless/src/services/identities.ts + waiter.ts):
 *   - wait WITHOUT since: the oldest unconsumed message, which is then consumed (handed out once)
 *   - wait WITH since (unix ms): the oldest message received at/after it, consumed or not (re-readable)
 *   - an identity is "expired" as soon as expires_at passes; waiting on an ended identity is 410
 * Mail is routed by envelope recipient to the identity whose address matches (case-insensitive).
 * Mail for any other address is kept too, so the inbox view shows everything the app sent.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { parseMail } from "./mime.js";
import { htmlToText, parseMessage } from "./parser.js";
import { base32Encode, generateTotpSecret, totp } from "./totp.js";

export type Channel = "email" | "sms" | "totp";

export interface IdentityRecord {
  identity_id: string;
  channels: Channel[];
  email: string | null;
  phone: null;
  totp_secret: string | null;
  status: "active" | "deleted";
  expires_at: Date;
  created_at: Date;
  ended_at: Date | null;
}

export interface IdentityView {
  identity_id: string;
  channels: Channel[];
  email: string | null;
  phone: string | null;
  totp_secret: string | null;
  status: "active" | "deleted" | "expired";
  expires_at: string;
  created_at: string;
  ended_at: string | null;
}

export interface MessageView {
  type: "otp" | "magic_link" | "raw";
  code: string | null;
  url: string | null;
  channel: "email" | "sms";
  sender: string;
  subject: string | null;
  received_at: string;
  raw_snippet: string;
}

export interface StoredMail {
  id: string;
  /** Envelope recipients (lowercased). */
  recipients: string[];
  /** identity_ids this mail was routed to. */
  identityIds: string[];
  envelopeFrom: string;
  from: string | null;
  sender: string;
  to: string | null;
  subject: string | null;
  text: string | null;
  html: string | null;
  parsed: { type: "otp" | "magic_link" | "raw"; code: string | null; url: string | null };
  snippet: string;
  receivedAt: number;
  size: number;
}

/** Errors in the API's shape: { error: { code, message } } with an HTTP status. */
export class DevApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const DEFAULT_TTL_SECONDS = 3600;
export const MAX_TTL_SECONDS = 86_400;
const RAW_SNIPPET_LEN = 280;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

/** Same shape as production addresses: "hl-" + 10 lowercase base32 chars. */
export function generateLocalPart(): string {
  return "hl-" + base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
}

export interface StoreOptions {
  /** Domain for new identities' addresses. Default "humanless.local". */
  domain?: string;
  /** Keep at most this many mails (oldest dropped). Default 1000. */
  maxMails?: number;
  now?: () => number;
}

type Listener = () => void;

export class DevStore {
  readonly domain: string;
  readonly identities = new Map<string, IdentityRecord>();
  readonly mails: StoredMail[] = [];
  /** identity_id -> mail ids already handed out by a since-less wait. */
  private consumed = new Map<string, Set<string>>();
  private waiters = new Map<string, Set<Listener>>();
  private changeListeners = new Set<Listener>();
  private readonly maxMails: number;
  private readonly now: () => number;
  /** Increments on every change; the inbox page polls it. */
  version = 0;

  constructor(opts: StoreOptions = {}) {
    this.domain = (opts.domain ?? "humanless.local").toLowerCase();
    this.maxMails = opts.maxMails ?? 1000;
    this.now = opts.now ?? Date.now;
  }

  onChange(fn: Listener): () => void {
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  private changed() {
    this.version++;
    for (const fn of this.changeListeners) fn();
  }

  // ---------------------------------------------------------------- identities

  createIdentity(input: { channels?: unknown; domain?: unknown; ttl_seconds?: unknown }): IdentityView {
    const channels = input.channels === undefined ? ["email"] : input.channels;
    if (!Array.isArray(channels) || channels.length < 1 || channels.length > 3) {
      throw new DevApiError(400, "invalid_request", "channels: must be a list of 1-3 of \"email\", \"sms\", \"totp\"");
    }
    for (const [i, c] of channels.entries()) {
      if (c !== "email" && c !== "sms" && c !== "totp") {
        throw new DevApiError(400, "invalid_request", `channels.${i}: Invalid option: expected one of "email"|"sms"|"totp"`);
      }
    }
    if (channels.includes("sms")) {
      throw new DevApiError(
        400,
        "sms_not_available_locally",
        "The local catcher (humanless dev) handles email and TOTP only; there are no phone numbers locally. Use channels [\"email\"] or [\"totp\"].",
      );
    }
    const uniq = [...new Set(channels as Channel[])];
    let domain = this.domain;
    if (input.domain !== undefined) {
      if (typeof input.domain !== "string" || !DOMAIN_RE.test(input.domain.trim())) {
        throw new DevApiError(400, "invalid_domain", `Domain "${String(input.domain)}" is not a valid domain name`);
      }
      domain = input.domain.trim().toLowerCase(); // locally any domain is fine: nothing is verified
    }
    const ttl = input.ttl_seconds ?? DEFAULT_TTL_SECONDS;
    if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < 1) {
      throw new DevApiError(400, "invalid_request", "ttl_seconds must be a positive integer");
    }
    if (ttl > MAX_TTL_SECONDS) throw new DevApiError(400, "invalid_request", `ttl_seconds must be <= ${MAX_TTL_SECONDS}`);

    const now = this.now();
    const rec: IdentityRecord = {
      identity_id: randomUUID(),
      channels: uniq,
      email: uniq.includes("email") ? `${generateLocalPart()}@${domain}` : null,
      phone: null,
      totp_secret: uniq.includes("totp") ? generateTotpSecret() : null,
      status: "active",
      expires_at: new Date(now + ttl * 1000),
      created_at: new Date(now),
      ended_at: null,
    };
    this.identities.set(rec.identity_id, rec);
    this.changed();
    return this.view(rec);
  }

  view(r: IdentityRecord): IdentityView {
    const expired = r.status === "active" && r.expires_at.getTime() <= this.now();
    return {
      identity_id: r.identity_id,
      channels: r.channels,
      email: r.email,
      phone: r.phone,
      totp_secret: r.totp_secret,
      status: expired ? "expired" : r.status,
      expires_at: r.expires_at.toISOString(),
      created_at: r.created_at.toISOString(),
      ended_at: r.ended_at ? r.ended_at.toISOString() : null,
    };
  }

  private find(id: string): IdentityRecord {
    const r = UUID_RE.test(id) ? this.identities.get(id.toLowerCase()) : undefined;
    if (!r) throw new DevApiError(404, "not_found", "Identity not found");
    return r;
  }

  getIdentity(id: string): IdentityView {
    return this.view(this.find(id));
  }

  listIdentities(q: { status?: string; limit?: string; cursor?: string }): { identities: IdentityView[]; next_cursor: string | null } {
    const status = q.status ?? "active";
    if (status !== "active" && status !== "all") throw new DevApiError(400, "invalid_request", 'status: Invalid option: expected one of "active"|"all"');
    const limit = q.limit === undefined ? 50 : Number(q.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new DevApiError(400, "invalid_request", "limit: must be an integer from 1 to 200");
    let all = [...this.identities.values()]
      .map((r) => this.view(r))
      .filter((v) => status === "all" || v.status === "active")
      .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.identity_id < b.identity_id ? 1 : -1));
    if (q.cursor) {
      const i = all.findIndex((v) => v.identity_id === q.cursor);
      all = i === -1 ? [] : all.slice(i + 1);
    }
    const page = all.slice(0, limit);
    return { identities: page, next_cursor: all.length > limit ? page[page.length - 1]!.identity_id : null };
  }

  /** Idempotent: an already-ended identity answers the same. */
  deleteIdentity(id: string): { identity_id: string; status: "deleted" } {
    const r = this.find(id);
    if (r.status === "active") {
      r.status = "deleted";
      r.ended_at = new Date(this.now());
      this.changed();
      this.wake(r.identity_id);
    }
    return { identity_id: r.identity_id, status: "deleted" };
  }

  /** 404 unknown, 409 no totp channel, 410 ended. */
  getTotp(id: string): { code: string; seconds_remaining: number } {
    const r = this.find(id);
    if (!r.channels.includes("totp") || !r.totp_secret) {
      throw new DevApiError(409, "channel_not_enabled", "This identity was not created with the totp channel");
    }
    this.assertActive(r);
    return totp(r.totp_secret, this.now());
  }

  private assertActive(r: IdentityRecord) {
    const v = this.view(r);
    if (v.status !== "active") throw new DevApiError(410, "identity_ended", `Identity has ${v.status === "deleted" ? "been deleted" : "expired"}`);
  }

  /** Validates before a wait: 404 unknown, 410 ended, 409 channel not enabled. */
  assertWaitable(id: string, channel: "any" | "email" | "sms"): IdentityRecord {
    const r = this.find(id);
    this.assertActive(r);
    if (channel !== "any" && !r.channels.includes(channel)) {
      throw new DevApiError(409, "channel_not_enabled", `This identity was not created with the ${channel} channel`);
    }
    return r;
  }

  // ---------------------------------------------------------------- mail

  /** Store a mail received over SMTP; route it to every identity whose address is a recipient. */
  ingest(env: { from: string; recipients: string[]; raw: string }): StoredMail {
    const p = parseMail(env.raw);
    const parsed = parseMessage({ channel: "email", sender: p.fromAddress ?? env.from, subject: p.subject, text: p.text, html: p.html });
    const text = p.text ?? (p.html ? htmlToText(p.html) : "");
    const snippet = text.replace(/\s+/g, " ").trim();
    const recipients = [...new Set(env.recipients.map((r) => r.toLowerCase()))];
    const now = this.now();
    const identityIds: string[] = [];
    for (const r of this.identities.values()) {
      if (r.email && recipients.includes(r.email) && this.view(r).status === "active") identityIds.push(r.identity_id);
    }
    const mail: StoredMail = {
      id: randomUUID(),
      recipients,
      identityIds,
      envelopeFrom: env.from,
      from: p.from,
      sender: p.fromAddress ?? env.from,
      to: p.to,
      subject: p.subject,
      text: p.text,
      html: p.html,
      parsed,
      snippet: snippet.length > RAW_SNIPPET_LEN ? snippet.slice(0, RAW_SNIPPET_LEN - 1) + "…" : snippet,
      receivedAt: now,
      size: env.raw.length,
    };
    this.mails.push(mail);
    while (this.mails.length > this.maxMails) this.mails.shift();
    this.changed();
    for (const id of identityIds) this.wake(id);
    return mail;
  }

  messageView(m: StoredMail): MessageView {
    return {
      type: m.parsed.type,
      code: m.parsed.code,
      url: m.parsed.url,
      channel: "email",
      sender: m.sender,
      subject: m.subject,
      received_at: new Date(m.receivedAt).toISOString(),
      raw_snippet: m.snippet,
    };
  }

  mailsFor(identityId: string): StoredMail[] {
    return this.mails.filter((m) => m.identityIds.includes(identityId));
  }

  /** Claim the next matching message (see the file comment for the since / consumed rules). */
  claimNext(identityId: string, channel: "any" | "email" | "sms", sinceMs?: number): StoredMail | null {
    if (channel === "sms") return null; // no SMS locally
    const done = this.consumed.get(identityId) ?? new Set<string>();
    const m = this.mailsFor(identityId).find((x) => (sinceMs !== undefined ? x.receivedAt >= sinceMs : !done.has(x.id)));
    if (!m) return null;
    done.add(m.id);
    this.consumed.set(identityId, done);
    return m;
  }

  isConsumed(identityId: string, mailId: string): boolean {
    return this.consumed.get(identityId)?.has(mailId) ?? false;
  }

  /**
   * Long-poll: resolves with the next message, or null at the deadline / on abort.
   * Throws DevApiError (404/409/410) when the identity can't be waited on.
   */
  async waitForMessage(
    identityId: string,
    opts: { channel: "any" | "email" | "sms"; timeoutMs: number; sinceMs?: number; signal?: AbortSignal },
  ): Promise<MessageView | null> {
    const id = this.assertWaitable(identityId, opts.channel).identity_id;
    const deadline = Date.now() + opts.timeoutMs;
    for (;;) {
      this.assertActive(this.identities.get(id)!); // deleted or expired mid-wait: 410
      const m = this.claimNext(id, opts.channel, opts.sinceMs);
      if (m) {
        this.changed();
        return this.messageView(m);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0 || opts.signal?.aborted) return null;
      const outcome = await new Promise<"wake" | "timeout" | "abort">((resolve) => {
        const set = this.waiters.get(id) ?? new Set<Listener>();
        const done = (o: "wake" | "timeout" | "abort") => {
          clearTimeout(timer);
          set.delete(onWake);
          opts.signal?.removeEventListener("abort", onAbort);
          resolve(o);
        };
        const onWake = () => done("wake");
        const onAbort = () => done("abort");
        const timer = setTimeout(() => done("timeout"), remaining);
        set.add(onWake);
        this.waiters.set(id, set);
        opts.signal?.addEventListener("abort", onAbort, { once: true });
      });
      if (outcome === "abort") return null;
      if (outcome === "timeout") {
        const last = this.claimNext(id, opts.channel, opts.sinceMs);
        if (last) this.changed();
        return last ? this.messageView(last) : null;
      }
    }
  }

  private wake(identityId: string) {
    for (const fn of [...(this.waiters.get(identityId) ?? [])]) fn();
  }

  /** Forget everything (the inbox page's "Clear" button). Pending waits keep waiting. */
  reset(): void {
    this.mails.length = 0;
    this.consumed.clear();
    this.changed();
  }
}
