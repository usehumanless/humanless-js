/**
 * Humanless client SDK: a tiny, zero-dependency fetch client for the Humanless REST API.
 *
 *   const hl = new Humanless({ apiKey: process.env.HUMANLESS_API_KEY! });
 *   const id = await hl.createIdentity({ channels: ["email"] });
 *   // ...make the app send a code to id.email...
 *   const { code } = await hl.waitForCode({ identityId: id.identity_id });
 *
 * Works in Node 18+, Deno, Bun and browsers (anything with global fetch).
 */

export type IdentityChannel = "email" | "sms" | "totp";
export type WaitChannel = "any" | "email" | "sms";

export interface Identity {
  identity_id: string;
  channels: IdentityChannel[];
  email: string | null;
  phone: string | null;
  /** null for API keys without the "totp" permission. */
  totp_secret: string | null;
  /** Platforms the owner declared this identity is their own account on (only while abuse controls are on). */
  declared_platforms?: string[];
  /** Set while abuse controls paused this identity. */
  paused?: { paused_at: string; reason: string | null } | null;
  status: "active" | "deleted" | "expired";
  expires_at: string;
  created_at: string;
  ended_at: string | null;
}

export interface ListIdentitiesOptions {
  /** "active" (default) or "all" (also deleted/expired). */
  status?: "active" | "all";
  /** Page size, 1-200 (default 50). */
  limit?: number;
  /** next_cursor from the previous page. */
  cursor?: string;
}

export interface IdentityPage {
  identities: Identity[];
  next_cursor: string | null;
}

export type KeyPermission = "create" | "read" | "delete" | "totp";
export type KeyScope = "account" | "identities";

export interface ApiKey {
  id: string;
  name: string;
  /** Display prefix, e.g. "hl_live_a1B2c3De". */
  prefix: string;
  scope: KeyScope;
  permissions: KeyPermission[];
  agent_name: string | null;
  /** The identities an identity-scoped key may use (null for account-wide keys). */
  identity_ids: string[] | null;
  expires_at: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** Returned once by createKey: `key` is the secret and is never shown again. */
export interface CreatedApiKey extends ApiKey {
  key: string;
}

export interface CreateKeyOptions {
  /** Default "default". */
  name?: string;
  /** Shown as the actor in the audit log. */
  agent_name?: string;
  /** "account" (every identity) or "identities" (only identity_ids). Agent keys are usually "identities". */
  scope?: KeyScope;
  identity_ids?: string[];
  /** Account keys default to all four; identity-scoped keys hold at most read + totp. */
  permissions?: KeyPermission[];
  /** ISO 8601 expiry, or null for none. */
  expires_at?: string | Date | null;
}

export interface AuditEvent {
  id: string;
  at: string;
  action: string;
  actor: { type: "user" | "api_key" | "system" | "admin"; id: string | null; label: string | null };
  source: "rest" | "mcp" | "dashboard" | "system" | "admin";
  identity_id: string | null;
  delivery_id: string | null;
  ip_hash: string | null;
  user_agent_hash: string | null;
  mcp_client: string | null;
  meta: Record<string, unknown>;
}

export interface AuditQuery {
  identityId?: string;
  /** One action or a list, e.g. ["message.read", "totp.read"]. */
  action?: string | string[];
  actorId?: string;
  source?: AuditEvent["source"];
  since?: string | Date;
  until?: string | Date;
  /** 1-200 (default 50). */
  limit?: number;
  cursor?: string;
}

export interface AuditPage {
  events: AuditEvent[];
  next_cursor: string | null;
}

export interface Message {
  type: "otp" | "magic_link" | "raw";
  code: string | null;
  url: string | null;
  channel: "email" | "sms";
  sender: string;
  subject: string | null;
  received_at: string;
  raw_snippet: string;
}

export interface TotpCode {
  code: string;
  seconds_remaining: number;
}

export interface CreateIdentityOptions {
  /**
   * Default ["email"]. "sms" needs a paid plan and leases one of the account's dedicated numbers:
   * 409 `all_numbers_busy` when all are held by live identities, 503 `numbers_provisioning` (Retry-After) right after an upgrade.
   */
  channels?: IdentityChannel[];
  /** Email domain to use (a platform domain or one of your verified domains). */
  domain?: string;
  /** Lifetime in seconds (server default 1h). */
  ttl_seconds?: number;
}

export interface WaitOptions {
  identityId: string;
  /** Which inbox to watch. Default "any". */
  channel?: WaitChannel;
  /** Overall deadline in seconds across all long-poll rounds. Default 60. */
  timeout?: number;
  /**
   * Unix ms. Only messages received at/after this instant are eligible, consumed or not.
   * Pass Date.now() taken just BEFORE you trigger the send to make the wait race-free and re-readable.
   */
  since?: number | Date;
  /** Abort the wait early. */
  signal?: AbortSignal;
}

export interface HumanlessOptions {
  apiKey: string;
  /** Default: process.env.HUMANLESS_BASE_URL or https://api.usehumanless.com */
  baseUrl?: string;
  /** Custom fetch (tests, proxies). Default: global fetch. */
  fetch?: typeof fetch;
}

/** Any non-2xx API response. `code` is the API's machine-readable error code. */
export class HumanlessError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterSeconds?: number,
    /** The API's machine-readable `error.details`, when present (e.g. quota numbers and `billing_url`). */
    readonly details?: Record<string, unknown>,
  ) {
    super(`${code}: ${message}`);
    this.name = "HumanlessError";
  }

  /**
   * True for `sms_quota_exceeded` (402): the account's included SMS are used up and its credits can't pay
   * for more, so NEW SMS identities are refused until the owner tops up credits or upgrades
   * (`details.billing_url`). Existing SMS identities keep receiving. Fall back to email/TOTP.
   */
  get isSmsQuotaExceeded(): boolean {
    return this.code === "sms_quota_exceeded";
  }

  /**
   * True for `credits_exhausted` (402): the account has no subscription, no unused included identities and
   * no credits to pay for another identity. Nothing was created; retrying won't help until the owner tops up
   * credits or subscribes (`details.billing_url`).
   */
  get isCreditsExhausted(): boolean {
    return this.code === "credits_exhausted";
  }

  /**
   * True for `forbidden` (403): this API key lacks a permission (`details.required_permission`) or the route
   * needs an account-wide key (`details.required_scope`). Retrying with the same key won't help.
   */
  get isForbidden(): boolean {
    return this.code === "forbidden";
  }
}

/** Thrown by waitForCode / waitForLink / waitForMessage when the overall deadline passes. */
export class HumanlessTimeoutError extends HumanlessError {
  constructor(seconds: number) {
    super(408, "timeout", `No matching message arrived within ${seconds}s`);
    this.name = "HumanlessTimeoutError";
  }
}

/** Server-side cap on a single long-poll round. */
const MAX_ROUND_SECONDS = 60;
const DEFAULT_WAIT_SECONDS = 60;

function envBaseUrl(): string | undefined {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> } };
  return g.process?.env?.HUMANLESS_BASE_URL;
}

export class Humanless {
  readonly baseUrl: string;
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;

  constructor(opts: HumanlessOptions) {
    if (!opts?.apiKey) throw new Error("Humanless: apiKey is required");
    this.#apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? envBaseUrl() ?? "https://api.usehumanless.com").replace(/\/+$/, "");
    this.#fetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async #request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const res = await this.#fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.#apiKey}`,
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON body (proxy error page etc.) */
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error;
      const ra = res.headers.get("retry-after");
      throw new HumanlessError(
        res.status,
        err?.code ?? `http_${res.status}`,
        err?.message ?? (text.slice(0, 200) || res.statusText),
        ra ? Number(ra) : undefined,
        err?.details && typeof err.details === "object" ? err.details : undefined,
      );
    }
    return json as T;
  }

  /** POST /v1/identities */
  createIdentity(opts: CreateIdentityOptions = {}): Promise<Identity> {
    return this.#request<Identity>("POST", "/v1/identities", opts);
  }

  /** GET /v1/identities/:id */
  getIdentity(identityId: string): Promise<Identity> {
    return this.#request<Identity>("GET", `/v1/identities/${encodeURIComponent(identityId)}`);
  }

  /** GET /v1/identities/:id/totp — the current 6-digit code for the identity's TOTP secret. */
  getTotp(identityId: string): Promise<TotpCode> {
    return this.#request<TotpCode>("GET", `/v1/identities/${encodeURIComponent(identityId)}/totp`);
  }

  /** DELETE /v1/identities/:id — idempotent; frees the account's phone number for its next SMS identity. */
  deleteIdentity(identityId: string): Promise<{ identity_id: string; status: "deleted" }> {
    return this.#request("DELETE", `/v1/identities/${encodeURIComponent(identityId)}`);
  }

  /**
   * GET /v1/identities — identities this key can use, newest first (a scoped agent key sees only its own).
   * Pass the returned next_cursor as `cursor` for the next page.
   */
  listIdentities(opts: ListIdentitiesOptions = {}): Promise<IdentityPage> {
    const q = new URLSearchParams();
    if (opts.status) q.set("status", opts.status);
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    if (opts.cursor) q.set("cursor", opts.cursor);
    const qs = q.toString();
    return this.#request<IdentityPage>("GET", `/v1/identities${qs ? `?${qs}` : ""}`);
  }

  /** GET /v1/keys — the account's API keys (needs a full account key). */
  async listKeys(): Promise<ApiKey[]> {
    return (await this.#request<{ keys: ApiKey[] }>("GET", "/v1/keys")).keys;
  }

  /**
   * POST /v1/keys — create a (scoped) key for an agent. Needs a full account key. The returned `key` is
   * shown once; store it now.
   *
   *   const agentKey = await hl.createKey({ agent_name: "booking-bot", scope: "identities", identity_ids: [id.identity_id] });
   */
  createKey(opts: CreateKeyOptions = {}): Promise<CreatedApiKey> {
    const body = { ...opts, expires_at: opts.expires_at instanceof Date ? opts.expires_at.toISOString() : opts.expires_at };
    return this.#request<CreatedApiKey>("POST", "/v1/keys", body);
  }

  /** DELETE /v1/keys/:id — revoke a key immediately (needs a full account key). */
  async revokeKey(keyId: string): Promise<void> {
    await this.#request<null>("DELETE", `/v1/keys/${encodeURIComponent(keyId)}`);
  }

  /** GET /v1/audit — the account's audit log, newest first (needs an account-wide key with "read"). */
  audit(query: AuditQuery = {}): Promise<AuditPage> {
    const q = new URLSearchParams();
    if (query.identityId) q.set("identity_id", query.identityId);
    if (query.action) q.set("action", Array.isArray(query.action) ? query.action.join(",") : query.action);
    if (query.actorId) q.set("actor_id", query.actorId);
    if (query.source) q.set("source", query.source);
    const iso = (d: string | Date) => (d instanceof Date ? d.toISOString() : d);
    if (query.since) q.set("since", iso(query.since));
    if (query.until) q.set("until", iso(query.until));
    if (query.limit !== undefined) q.set("limit", String(query.limit));
    if (query.cursor) q.set("cursor", query.cursor);
    const qs = q.toString();
    return this.#request<AuditPage>("GET", `/v1/audit${qs ? `?${qs}` : ""}`);
  }

  /**
   * Waits for the next message (any type). Long-polls GET /wait, re-polling on 408 until the
   * overall deadline. Each returned message is consumed: the next call returns the next one.
   */
  waitForMessage(opts: WaitOptions): Promise<Message> {
    return this.#waitUntil(opts, () => true);
  }

  /** Waits for a message that contains an OTP code. Messages without a code are skipped. */
  async waitForCode(opts: WaitOptions): Promise<Message & { code: string }> {
    return (await this.#waitUntil(opts, (m) => m.code !== null)) as Message & { code: string };
  }

  /** Waits for a message that contains a magic link. Messages without a link are skipped. */
  async waitForLink(opts: WaitOptions): Promise<Message & { url: string }> {
    return (await this.#waitUntil(opts, (m) => m.url !== null)) as Message & { url: string };
  }

  async #waitUntil(opts: WaitOptions, accept: (m: Message) => boolean): Promise<Message> {
    const totalSeconds = opts.timeout ?? DEFAULT_WAIT_SECONDS;
    const deadline = Date.now() + totalSeconds * 1000;
    const since = opts.since instanceof Date ? opts.since.getTime() : opts.since;
    let seenUntil: string | null = null; // with `since`, skip messages already rejected by `accept`
    for (;;) {
      const remaining = (deadline - Date.now()) / 1000;
      if (remaining <= 0) throw new HumanlessTimeoutError(totalSeconds);
      const q = new URLSearchParams({
        channel: opts.channel ?? "any",
        timeout: String(Math.min(MAX_ROUND_SECONDS, Math.max(0, Math.round(remaining * 10) / 10))),
      });
      if (since !== undefined) {
        const s = seenUntil ? Math.max(since, Date.parse(seenUntil) + 1) : since;
        q.set("since", String(Math.floor(s)));
      }
      let msg: Message;
      try {
        msg = await this.#request<Message>(
          "GET",
          `/v1/identities/${encodeURIComponent(opts.identityId)}/wait?${q}`,
          undefined,
          opts.signal,
        );
      } catch (e) {
        if (e instanceof HumanlessError && e.status === 408) continue; // round timed out; deadline check above
        throw e;
      }
      if (accept(msg)) return msg;
      seenUntil = msg.received_at;
    }
  }
}

/**
 * Creates an identity, runs `fn`, and ALWAYS deletes the identity afterwards (even if `fn` throws),
 * so the account's dedicated phone number is free again promptly (409 all_numbers_busy otherwise). Great inside a Playwright test:
 *
 *   await withIdentity(hl, { channels: ["email"] }, async (id) => { ... });
 */
export async function withIdentity<T>(
  hl: Humanless,
  opts: CreateIdentityOptions,
  fn: (identity: Identity) => Promise<T>,
): Promise<T> {
  const identity = await hl.createIdentity(opts);
  try {
    return await fn(identity);
  } finally {
    await hl.deleteIdentity(identity.identity_id).catch(() => {});
  }
}
