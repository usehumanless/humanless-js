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

export {
  verifyWebhook,
  WebhookVerificationError,
  WEBHOOK_SIGNATURE_HEADER,
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  type WebhookEvent,
  type WebhookEventType,
  type WebhookVerificationReason,
  type VerifyWebhookOptions,
} from "./webhook.js";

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
  /**
   * Codes and links for this identity are held until the account owner approves each one in the dashboard (or
   * Slack). Present where the server has human approval turned on.
   */
  require_approval?: boolean;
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

/** "secrets" = read saved passwords and browser sessions back (default keys hold it; agent keys and OAuth apps only when granted). */
export type KeyPermission = "create" | "read" | "delete" | "totp" | "secrets";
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
  /** Account keys default to all five; identity-scoped keys hold at most read + totp + secrets (default read + totp). */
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
  /** On a message the owner approved: the approval that released it. */
  approval?: Approval;
}

/** A human approval request for a code or link (identities with require_approval). */
export interface Approval {
  approval_id: string;
  status: "pending" | "approved" | "denied" | "expired";
  expires_at: string;
  /** Dashboard page where the owner approves or denies. */
  review_url: string;
}

/**
 * What GET /wait answers (HTTP 202) while a code is held for the owner's approval. code/url/subject are null until
 * the owner approves; the wait methods keep waiting through this and call `onApprovalPending` once per request.
 */
export interface ApprovalPending extends Omit<Message, "code" | "url" | "subject" | "approval"> {
  status: "approval_pending";
  code: null;
  url: null;
  subject: null;
  approval: Approval;
}

export interface TotpCode {
  code: string;
  seconds_remaining: number;
  /** Set when the code came from an imported authenticator. */
  authenticator_id?: string;
  issuer?: string | null;
  next_code?: string;
}

export type AuthenticatorAlgorithm = "SHA1" | "SHA256" | "SHA512";

/** An imported authenticator. Its secret is never returned by the API. */
export interface Authenticator {
  authenticator_id: string;
  identity_id: string;
  issuer: string | null;
  label: string | null;
  algorithm: AuthenticatorAlgorithm;
  digits: number;
  period: number;
  backup_codes_remaining: number;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** Exactly one of otpauthUri, secret or qrImage. */
export interface EnrollAuthenticatorOptions {
  /** otpauth://totp/Issuer:account?secret=...&issuer=... */
  otpauthUri?: string;
  /** Base32 setup key ("can't scan the code?"). */
  secret?: string;
  /** PNG/JPEG of the QR code (at most 2 MB): base64 string, data: URL or raw bytes. */
  qrImage?: string | Uint8Array;
  issuer?: string;
  label?: string;
  /** With `secret` only (a URI/QR code carries its own). */
  algorithm?: AuthenticatorAlgorithm;
  digits?: 6 | 8;
  period?: number;
}

export interface EnrolledAuthenticator {
  authenticator_id: string;
  identity_id: string;
  /** The authenticator ends with its identity: after this no code or backup code can be produced. */
  identity_expires_at: string;
  /** Human-readable version of the above, safe to show an agent. */
  warning: string;
  issuer: string | null;
  label: string | null;
  algorithm: AuthenticatorAlgorithm;
  digits: number;
  period: number;
  /** Type this into the site's "confirm your authenticator" field. */
  current_code: string;
  seconds_remaining: number;
}

export interface AuthenticatorCode {
  authenticator_id: string;
  issuer: string | null;
  code: string;
  seconds_remaining: number;
  /** Present when the current code has 10 seconds or less left. */
  next_code?: string;
}

/** A saved login (GET .../logins lists these; the password is only returned by getLogin / generatePassword). */
export interface SavedLogin {
  identity_id: string;
  /** Canonical site origin, e.g. "https://app.example.com". */
  origin: string;
  username: string | null;
  notes: string | null;
  has_password: boolean;
  /** True when the stored password was generated by Humanless (generatePassword). */
  password_generated: boolean;
  created_at: string;
  updated_at: string;
  last_read_at: string | null;
  /** Saved logins end with their identity. */
  identity_expires_at: string;
}

export interface SavedLoginWithPassword extends SavedLogin {
  password: string | null;
}

/** A just-generated login: the password is always present (returned this once). */
export interface GeneratedLogin extends SavedLogin {
  password: string;
}

/** PUT .../logins/:origin. Omitted fields keep their saved value; null clears them. */
export interface SaveLoginOptions {
  username?: string | null;
  password?: string | null;
  /** Non-secret notes (e.g. "signs in with email + password"). */
  notes?: string | null;
}

export interface GeneratePasswordOptions {
  /** Also save the username used on the site. */
  username?: string;
  /** 12-64, default 24. */
  length?: number;
  /** Include symbols (default true). Pass false for sites that refuse them. */
  symbols?: boolean;
}

/** Playwright's storageState (`await context.storageState()`); other fields are kept as-is. */
export interface StorageState {
  cookies: Array<{
    name: string;
    value: string;
    domain?: string;
    path?: string;
    expires?: number;
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: "Strict" | "Lax" | "None";
    [k: string]: unknown;
  }>;
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }>; [k: string]: unknown }>;
  [k: string]: unknown;
}

/** A saved browser session (metadata; the state itself only comes from getSession / loadSession). */
export interface SavedSession {
  identity_id: string;
  origin: string;
  size_bytes: number;
  cookie_count: number;
  origin_count: number;
  saved_at: string;
  /** The expiry given when it was saved (null = none of its own). */
  expires_at: string | null;
  /** When it stops being served: the earlier of expires_at and the identity's end. */
  available_until: string;
  last_read_at: string | null;
  identity_expires_at: string;
}

export interface SavedSessionWithState extends SavedSession {
  storage_state: StorageState;
}

export interface SaveSessionOptions {
  /** Stop serving the session after this time (e.g. the site's session lifetime). It never outlives the identity. */
  expiresAt?: string | Date | null;
}

/** A site: an origin string ("https://app.example.com"), a full URL (only scheme + host are used) or a URL object. */
export type SiteOrigin = string | URL;

/** `hl.identity(id)`: saved logins and browser sessions of one identity. */
export interface IdentityHandle {
  readonly id: string;
  readonly logins: {
    /** Save (or update) the username / password / notes used on a site. */
    save(origin: SiteOrigin, login: SaveLoginOptions): Promise<SavedLogin>;
    /** Generate a strong password, store it and return it once (type it into the sign-up form). */
    generatePassword(origin: SiteOrigin, opts?: GeneratePasswordOptions): Promise<GeneratedLogin>;
    /** The login with its password (needs the "secrets" permission). */
    get(origin: SiteOrigin): Promise<SavedLoginWithPassword>;
    /** Metadata of every saved login (no passwords). */
    list(): Promise<SavedLogin[]>;
    delete(origin: SiteOrigin): Promise<{ identity_id: string; origin: string; deleted: boolean }>;
  };
  readonly sessions: {
    /** Save a browser session: `await identity.sessions.save(origin, await context.storageState())`. */
    save(origin: SiteOrigin, state: StorageState, opts?: SaveSessionOptions): Promise<SavedSession>;
    /** The saved storageState, or null when none is saved (or it expired). Needs the "secrets" permission. */
    load(origin: SiteOrigin): Promise<StorageState | null>;
    /** The saved session with its metadata (throws 404 session_not_found / 410 session_expired). */
    get(origin: SiteOrigin): Promise<SavedSessionWithState>;
    /** Metadata of every saved session (no state). */
    list(): Promise<SavedSession[]>;
    delete(origin: SiteOrigin): Promise<{ identity_id: string; origin: string; deleted: boolean }>;
  };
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
  /** Hold every code/link until the account owner approves it (where the server has human approval turned on). */
  require_approval?: boolean;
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
  /**
   * Called once per approval request when the identity requires approval and the code is waiting for the owner
   * (e.g. log `pending.approval.review_url`). The wait keeps going until the owner decides: approved returns the
   * message, denied throws HumanlessError code "approval_denied", expired (10 min) throws "approval_expired".
   */
  onApprovalPending?: (pending: ApprovalPending) => void;
}

export interface HumanlessOptions {
  apiKey: string;
  /**
   * Default: process.env.HUMANLESS_BASE_URL or https://api.usehumanless.com. The API origin, without /v1 (a
   * trailing /v1, e.g. a sandbox key's api_base_url, is accepted and stripped).
   */
  baseUrl?: string;
  /** Custom fetch (tests, proxies). Default: global fetch. */
  fetch?: typeof fetch;
}

/** WebAuthn options as JSON (PublicKeyCredentialCreationOptionsJSON / RequestOptionsJSON), or { publicKey: ... }. */
export type PasskeyOptionsJSON = Record<string, unknown>;

/** What navigator.credentials.create() resolves to, as JSON (PublicKeyCredential.toJSON()). */
export interface RegistrationResponseJSON {
  id: string;
  rawId: string;
  type: "public-key";
  response: {
    clientDataJSON: string;
    attestationObject: string;
    authenticatorData: string;
    transports: string[];
    publicKeyAlgorithm: number;
    publicKey: string;
  };
  authenticatorAttachment: "platform" | "cross-platform";
  clientExtensionResults: { credProps?: { rk: boolean } };
}

/** What navigator.credentials.get() resolves to, as JSON. */
export interface AuthenticationResponseJSON {
  id: string;
  rawId: string;
  type: "public-key";
  response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle: string };
  authenticatorAttachment: "platform" | "cross-platform";
  clientExtensionResults: Record<string, never>;
}

/** A passkey held by an identity. The private key never leaves Humanless. */
export interface Passkey {
  passkey_id: string;
  identity_id: string;
  /** base64url credential id (PublicKeyCredential.id). */
  credential_id: string;
  rp_id: string;
  rp_name: string | null;
  /** Origin it was registered on. */
  origin: string;
  user_name: string | null;
  user_display_name: string | null;
  user_handle: string;
  algorithm: "ES256" | "EdDSA" | "RS256";
  cose_algorithm: number;
  /** COSE_Key, base64url. */
  public_key: string;
  authenticator_attachment: "platform" | "cross-platform";
  aaguid: string;
  sign_count: number;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_reason: string | null;
}

export interface RegisteredPasskey extends Omit<Passkey, "last_used_at" | "revoked_at" | "revoked_reason"> {
  identity_expires_at: string;
  warning: string;
  replaced_passkey_ids: string[];
  /** Give this to the page as the result of navigator.credentials.create(). */
  response: RegistrationResponseJSON;
}

export interface PasskeyAssertion {
  passkey_id: string;
  identity_id: string;
  credential_id: string;
  rp_id: string;
  origin: string;
  user_name: string | null;
  sign_count: number;
  /** Give this to the page as the result of navigator.credentials.get(). */
  response: AuthenticationResponseJSON;
}

/** `hl.passkeys(identityId)`: the identity's passkeys (Humanless is the authenticator). */
export interface IdentityPasskeys {
  /** navigator.credentials.create() on behalf of the page at `origin` (its origin or full URL). */
  register(options: PasskeyOptionsJSON, origin: string): Promise<RegisteredPasskey>;
  /** navigator.credentials.get() on behalf of the page at `origin`. `credentialId` picks one of several passkeys for the site. */
  assert(options: PasskeyOptionsJSON, origin: string, opts?: { credentialId?: string }): Promise<PasskeyAssertion>;
  list(opts?: { rpId?: string; includeRevoked?: boolean }): Promise<Passkey[]>;
  /** Destroys the private key. Idempotent. */
  delete(passkeyId: string): Promise<{ passkey_id: string; status: "revoked" }>;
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
   * True for `credits_exhausted` (402): the account has no subscription, no free identities left this month and
   * no credits to pay for another identity. Nothing was created; retrying won't help until the owner tops up
   * credits or subscribes (`details.billing_url`).
   */
  get isCreditsExhausted(): boolean {
    return this.code === "credits_exhausted";
  }

  /**
   * True for `plan_limit` (429): the plan's cap on identities active at the same time is reached. Delete
   * identities you are done with, or upgrade (`details.upgrade_url`). Not a rate limit: waiting only helps
   * once identities expire.
   */
  get isPlanLimit(): boolean {
    return this.code === "plan_limit";
  }

  /**
   * True for `email_quota_exceeded` (402): the plan's included emails are used up and credits can't pay for
   * more. Existing identities keep receiving mail; new identities are refused until a top-up or upgrade.
   */
  get isEmailQuotaExceeded(): boolean {
    return this.code === "email_quota_exceeded";
  }

  /** True for `plan_upgrade_required` (403): a Team / Scale feature (scoped keys, audit log). */
  get isPlanUpgradeRequired(): boolean {
    return this.code === "plan_upgrade_required";
  }

  /**
   * True for `forbidden` (403): this API key lacks a permission (`details.required_permission`) or the route
   * needs an account-wide key (`details.required_scope`). Retrying with the same key won't help.
   */
  get isForbidden(): boolean {
    return this.code === "forbidden";
  }

  /**
   * True for `sandbox_restricted` (403) and `sandbox_identity_limit` (409): a public demo sandbox key asked for
   * something sandbox keys can't do (SMS, a domain, key management, a non-demo authenticator, a 6th identity).
   */
  get isSandboxRestricted(): boolean {
    return this.code === "sandbox_restricted" || this.code === "sandbox_identity_limit";
  }
}

/** A public demo sandbox key from Humanless.createSandboxKey (docs/sandbox.md). */
export interface SandboxKey {
  /** The API key (hl_live_...). Shown once; it stops working at expires_at. */
  key: string;
  api_key_id: string;
  account_id: string;
  expires_at: string;
  /** Everything the key created is deleted after this time. */
  deleted_after: string;
  sandbox: true;
  api_base_url: string;
  mcp_url: string;
  demo_url: string;
  limits: {
    key_ttl_seconds: number;
    max_identities: number;
    channels: IdentityChannel[];
    inbound: string;
    deleted_after_seconds: number;
  };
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

/** Origin without trailing slashes or a trailing /v1 (requests add /v1/... themselves). */
function normalizeBaseUrl(u: string): string {
  return u.replace(/\/+$/, "").replace(/\/v1$/i, "").replace(/\/+$/, "");
}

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
    this.baseUrl = normalizeBaseUrl(opts.baseUrl ?? envBaseUrl() ?? "https://api.usehumanless.com");
    this.#fetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /**
   * POST /v1/sandbox/keys (no API key needed): mint a free 1-hour demo sandbox key, where the server has the demo
   * sandbox turned on. Sandbox identities are email/TOTP only (max 5) and only receive mail from the demo app.
   *
   *   const sb = await Humanless.createSandboxKey();
   *   const hl = new Humanless({ apiKey: sb.key });
   */
  static async createSandboxKey(opts: { baseUrl?: string; fetch?: typeof fetch } = {}): Promise<SandboxKey> {
    const baseUrl = normalizeBaseUrl(opts.baseUrl ?? envBaseUrl() ?? "https://api.usehumanless.com");
    const f = opts.fetch ?? globalThis.fetch.bind(globalThis);
    const res = await f(`${baseUrl}/v1/sandbox/keys`, { method: "POST", headers: { accept: "application/json" } });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON body */
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error;
      const ra = res.headers.get("retry-after");
      throw new HumanlessError(res.status, err?.code ?? `http_${res.status}`, err?.message ?? (text.slice(0, 200) || res.statusText), ra ? Number(ra) : undefined, err?.details);
    }
    return json as SandboxKey;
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

  /**
   * GET /v1/identities/:id/totp — the current code (6 or 8 digits) for the identity's TOTP secret. With authenticators
   * enabled, `authenticatorId` / `issuer` pick an imported authenticator instead.
   */
  getTotp(identityId: string, opts: { authenticatorId?: string; issuer?: string } = {}): Promise<TotpCode> {
    const q = new URLSearchParams();
    if (opts.authenticatorId) q.set("authenticator_id", opts.authenticatorId);
    if (opts.issuer) q.set("issuer", opts.issuer);
    const qs = q.toString();
    return this.#request<TotpCode>("GET", `/v1/identities/${encodeURIComponent(identityId)}/totp${qs ? `?${qs}` : ""}`);
  }

  /**
   * POST /v1/identities/:id/authenticators — enroll a TOTP authenticator (2FA) for an app you own or are
   * authorized to test, from an otpauth:// URI, a base32 secret or a QR image. Returns the current code; the
   * secret is stored encrypted and never returned again. Needs the "totp" permission.
   */
  enrollAuthenticator(identityId: string, opts: EnrollAuthenticatorOptions): Promise<EnrolledAuthenticator> {
    const qr = opts.qrImage instanceof Uint8Array ? bytesToBase64(opts.qrImage) : opts.qrImage;
    const body = {
      otpauth_uri: opts.otpauthUri,
      secret: opts.secret,
      qr_image: qr,
      issuer: opts.issuer,
      label: opts.label,
      algorithm: opts.algorithm,
      digits: opts.digits,
      period: opts.period,
    };
    return this.#request<EnrolledAuthenticator>("POST", `/v1/identities/${encodeURIComponent(identityId)}/authenticators`, body);
  }

  /** GET /v1/identities/:id/authenticators — never includes secrets. */
  async listAuthenticators(identityId: string, opts: { includeRevoked?: boolean } = {}): Promise<Authenticator[]> {
    const qs = opts.includeRevoked ? "?include_revoked=true" : "";
    return (
      await this.#request<{ authenticators: Authenticator[] }>("GET", `/v1/identities/${encodeURIComponent(identityId)}/authenticators${qs}`)
    ).authenticators;
  }

  /** GET /v1/identities/:id/authenticators/:aid/code — the current code (and next_code near the end of a period). */
  getAuthenticatorCode(identityId: string, authenticatorId: string): Promise<AuthenticatorCode> {
    return this.#request<AuthenticatorCode>("GET", `${authPath(identityId, authenticatorId)}/code`);
  }

  /** DELETE /v1/identities/:id/authenticators/:aid — destroys the secret and its backup codes. Idempotent. */
  revokeAuthenticator(identityId: string, authenticatorId: string): Promise<{ authenticator_id: string; status: "revoked" }> {
    return this.#request("DELETE", authPath(identityId, authenticatorId));
  }

  /** GET .../backup_codes — how many backup codes are stored and unused (never the codes). */
  countBackupCodes(identityId: string, authenticatorId: string): Promise<{ authenticator_id: string; total: number; remaining: number }> {
    return this.#request("GET", `${authPath(identityId, authenticatorId)}/backup_codes`);
  }

  /** POST .../backup_codes — store (replace) the recovery codes a site showed when 2FA was enabled. */
  storeBackupCodes(identityId: string, authenticatorId: string, codes: string[]): Promise<{ authenticator_id: string; stored: number; remaining: number }> {
    return this.#request("POST", `${authPath(identityId, authenticatorId)}/backup_codes`, { codes });
  }

  /** POST .../backup_codes/use — the next unused backup code, now marked used. 409 backup_codes_exhausted when none are left. */
  useBackupCode(identityId: string, authenticatorId: string): Promise<{ authenticator_id: string; code: string; remaining: number }> {
    return this.#request("POST", `${authPath(identityId, authenticatorId)}/backup_codes/use`);
  }

  // ---- passkeys (WebAuthn): Humanless acts as the authenticator ----------------------------------------

  /**
   * POST /v1/identities/:id/passkeys/register — create a passkey for a site you own or have permission to test.
   * `options` is what the page passed as `publicKey` to navigator.credentials.create() (JSON form); `origin` the
   * page's origin. Returns the registration response JSON for the page. The origin must match the site's RP ID.
   */
  registerPasskey(identityId: string, options: PasskeyOptionsJSON, origin: string): Promise<RegisteredPasskey> {
    return this.#request<RegisteredPasskey>("POST", `/v1/identities/${encodeURIComponent(identityId)}/passkeys/register`, { options, origin });
  }

  /** POST /v1/identities/:id/passkeys/assert — sign in: the authentication response JSON for navigator.credentials.get(). */
  assertPasskey(identityId: string, options: PasskeyOptionsJSON, origin: string, opts: { credentialId?: string } = {}): Promise<PasskeyAssertion> {
    return this.#request<PasskeyAssertion>("POST", `/v1/identities/${encodeURIComponent(identityId)}/passkeys/assert`, {
      options,
      origin,
      ...(opts.credentialId ? { credential_id: opts.credentialId } : {}),
    });
  }

  /** GET /v1/identities/:id/passkeys — never includes private keys. */
  async listPasskeys(identityId: string, opts: { rpId?: string; includeRevoked?: boolean } = {}): Promise<Passkey[]> {
    const q = new URLSearchParams();
    if (opts.rpId) q.set("rp_id", opts.rpId);
    if (opts.includeRevoked) q.set("include_revoked", "true");
    const qs = q.toString();
    return (await this.#request<{ passkeys: Passkey[] }>("GET", `/v1/identities/${encodeURIComponent(identityId)}/passkeys${qs ? `?${qs}` : ""}`)).passkeys;
  }

  /** DELETE /v1/identities/:id/passkeys/:pid — destroys the private key. Idempotent. */
  deletePasskey(identityId: string, passkeyId: string): Promise<{ passkey_id: string; status: "revoked" }> {
    return this.#request("DELETE", `/v1/identities/${encodeURIComponent(identityId)}/passkeys/${encodeURIComponent(passkeyId)}`);
  }

  /** The passkeys of one identity: `hl.passkeys(id).register(options, origin)`, `.assert(...)`, `.list()`, `.delete(pid)`. */
  passkeys(identityId: string): IdentityPasskeys {
    return {
      register: (options, origin) => this.registerPasskey(identityId, options, origin),
      assert: (options, origin, opts) => this.assertPasskey(identityId, options, origin, opts),
      list: (opts) => this.listPasskeys(identityId, opts),
      delete: (passkeyId) => this.deletePasskey(identityId, passkeyId),
    };
  }

  // ---- saved logins and browser sessions (docs: https://usehumanless.com/docs/saved-logins) ----------

  /**
   * Saved logins and browser sessions of one identity, for your own apps or apps you have permission to test:
   *
   *   const me = hl.identity(id.identity_id);
   *   const { password } = await me.logins.generatePassword("https://app.example.com", { username: id.email! });
   *   // ...sign up / sign in with it...
   *   await me.sessions.save("https://app.example.com", await context.storageState());
   *   // later, in a new browser context:
   *   const state = await me.sessions.load("https://app.example.com");
   *   const ctx = await browser.newContext(state ? { storageState: state } : {});
   */
  identity(identityId: string): IdentityHandle {
    return {
      id: identityId,
      logins: {
        save: (origin, login) => this.saveLogin(identityId, origin, login),
        generatePassword: (origin, opts) => this.generatePassword(identityId, origin, opts),
        get: (origin) => this.getLogin(identityId, origin),
        list: () => this.listLogins(identityId),
        delete: (origin) => this.deleteLogin(identityId, origin),
      },
      sessions: {
        save: (origin, state, opts) => this.saveSession(identityId, origin, state, opts),
        load: (origin) => this.loadSession(identityId, origin),
        get: (origin) => this.getSession(identityId, origin),
        list: () => this.listSessions(identityId),
        delete: (origin) => this.deleteSession(identityId, origin),
      },
    };
  }

  /** PUT /v1/identities/:id/logins/:origin — never echoes the password. */
  saveLogin(identityId: string, origin: SiteOrigin, login: SaveLoginOptions): Promise<SavedLogin> {
    return this.#request<SavedLogin>("PUT", sitePath(identityId, "logins", origin), login);
  }

  /** POST .../logins/:origin/generate-password — a new strong password, stored and returned once. */
  generatePassword(identityId: string, origin: SiteOrigin, opts: GeneratePasswordOptions = {}): Promise<GeneratedLogin> {
    return this.#request<GeneratedLogin>("POST", `${sitePath(identityId, "logins", origin)}/generate-password`, opts);
  }

  /** GET .../logins/:origin — the login with its password (needs the "secrets" permission; audited). */
  getLogin(identityId: string, origin: SiteOrigin): Promise<SavedLoginWithPassword> {
    return this.#request<SavedLoginWithPassword>("GET", sitePath(identityId, "logins", origin));
  }

  /** GET .../logins — metadata only. */
  async listLogins(identityId: string): Promise<SavedLogin[]> {
    return (await this.#request<{ logins: SavedLogin[] }>("GET", `/v1/identities/${encodeURIComponent(identityId)}/logins`)).logins;
  }

  /** DELETE .../logins/:origin — idempotent. */
  deleteLogin(identityId: string, origin: SiteOrigin): Promise<{ identity_id: string; origin: string; deleted: boolean }> {
    return this.#request("DELETE", sitePath(identityId, "logins", origin));
  }

  /** PUT /v1/identities/:id/sessions/:origin — a Playwright storageState, at most 512 KB. */
  saveSession(identityId: string, origin: SiteOrigin, state: StorageState, opts: SaveSessionOptions = {}): Promise<SavedSession> {
    const expires = opts.expiresAt instanceof Date ? opts.expiresAt.toISOString() : opts.expiresAt;
    return this.#request<SavedSession>("PUT", sitePath(identityId, "sessions", origin), {
      storage_state: state,
      ...(expires !== undefined ? { expires_at: expires } : {}),
    });
  }

  /** GET .../sessions/:origin — the session with its storageState (needs the "secrets" permission; audited). */
  getSession(identityId: string, origin: SiteOrigin): Promise<SavedSessionWithState> {
    return this.#request<SavedSessionWithState>("GET", sitePath(identityId, "sessions", origin));
  }

  /** The saved storageState, or null when none is saved or it expired (404 session_not_found / 410 session_expired). */
  async loadSession(identityId: string, origin: SiteOrigin): Promise<StorageState | null> {
    try {
      return (await this.getSession(identityId, origin)).storage_state;
    } catch (e) {
      if (e instanceof HumanlessError && (e.code === "session_not_found" || e.code === "session_expired")) return null;
      throw e;
    }
  }

  /** GET .../sessions — metadata only. */
  async listSessions(identityId: string): Promise<SavedSession[]> {
    return (await this.#request<{ sessions: SavedSession[] }>("GET", `/v1/identities/${encodeURIComponent(identityId)}/sessions`)).sessions;
  }

  /** DELETE .../sessions/:origin — idempotent (e.g. after signing out). */
  deleteSession(identityId: string, origin: SiteOrigin): Promise<{ identity_id: string; origin: string; deleted: boolean }> {
    return this.#request("DELETE", sitePath(identityId, "sessions", origin));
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
    const notified = new Set<string>();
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
      let msg: Message | ApprovalPending;
      try {
        msg = await this.#request<Message | ApprovalPending>(
          "GET",
          `/v1/identities/${encodeURIComponent(opts.identityId)}/wait?${q}`,
          undefined,
          opts.signal,
        );
      } catch (e) {
        if (e instanceof HumanlessError && e.status === 408) continue; // round timed out; deadline check above
        throw e;
      }
      if (isApprovalPending(msg)) {
        // Held for the owner. Keep waiting (the server answers again when they decide) without skipping past it.
        if (!notified.has(msg.approval.approval_id)) {
          notified.add(msg.approval.approval_id);
          opts.onApprovalPending?.(msg);
        }
        continue;
      }
      if (accept(msg)) return msg;
      seenUntil = msg.received_at;
    }
  }
}

/** True for the 202 "approval_pending" answer of GET /wait. */
export function isApprovalPending(m: Message | ApprovalPending): m is ApprovalPending {
  return (m as ApprovalPending).status === "approval_pending";
}
/** Origin for the URL path: a URL object or a full URL keeps only scheme + host (the API normalizes the rest). */
function siteOrigin(origin: SiteOrigin): string {
  if (origin instanceof URL) return origin.origin;
  const s = String(origin).trim();
  if (/^https?:\/\//i.test(s)) {
    try {
      return new URL(s).origin;
    } catch {
      /* let the API answer invalid_origin */
    }
  }
  return s;
}

const sitePath = (identityId: string, kind: "logins" | "sessions", origin: SiteOrigin) =>
  `/v1/identities/${encodeURIComponent(identityId)}/${kind}/${encodeURIComponent(siteOrigin(origin))}`;

const authPath = (identityId: string, authenticatorId: string) =>
  `/v1/identities/${encodeURIComponent(identityId)}/authenticators/${encodeURIComponent(authenticatorId)}`;

/** Base64 without Buffer (works in browsers, Deno, Bun and Node). */
function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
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
