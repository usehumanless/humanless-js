/**
 * @usehumanless/playwright: a disposable email inbox per Playwright test, deleted automatically.
 *
 *   import { test, expect } from "@usehumanless/playwright";
 *
 *   test("signup", async ({ page, inbox }) => {
 *     await page.goto("http://localhost:3000/signup");
 *     await page.fill("#email", inbox.email);
 *     await page.click("text=Send code");
 *     await page.fill("#code", await inbox.code());
 *   });
 *
 * Passkeys: `await inbox.passkeys.install(page)` answers the page's navigator.credentials.create()/get() with the
 * identity's passkey (src/passkeys.ts).
 *
 * Zero config: reads HUMANLESS_API_KEY. For your own apps, or apps you have permission to test.
 */
import { appendFileSync } from "node:fs";
import {
  test as base,
  expect,
  type BrowserContext,
  type Page,
  type Fixtures,
  type PlaywrightTestArgs,
  type PlaywrightTestOptions,
  type PlaywrightWorkerArgs,
  type PlaywrightWorkerOptions,
} from "@playwright/test";
import {
  Humanless,
  type CreateIdentityOptions,
  type EnrollAuthenticatorOptions,
  type HumanlessOptions,
  type Identity,
  type IdentityHandle,
  type IdentityPasskeys,
  type Message,
  type SavedSession,
  type SaveSessionOptions,
  type SiteOrigin,
  type StorageState,
  type TotpCode,
  type WaitOptions,
} from "humanless";
import { installPasskeys, type InstallPasskeysOptions, type PasskeyBridge } from "./passkeys.js";

export { expect };
export { installPasskeys, passkeyInitScript, PASSKEY_BINDING } from "./passkeys.js";
export type { InstallPasskeysOptions, PasskeyBridge, PasskeyCeremony } from "./passkeys.js";
export { Humanless, HumanlessError, HumanlessTimeoutError, withIdentity } from "humanless";
export type {
  AuthenticationResponseJSON,
  CreateIdentityOptions,
  EnrollAuthenticatorOptions,
  Identity,
  GeneratedLogin,
  IdentityHandle,
  IdentityPasskeys,
  Message,
  Passkey,
  PasskeyAssertion,
  PasskeyOptionsJSON,
  RegisteredPasskey,
  RegistrationResponseJSON,
  SavedLogin,
  SavedLoginWithPassword,
  SavedSession,
  SaveSessionOptions,
  SiteOrigin,
  StorageState,
  TotpCode,
  WaitOptions,
} from "humanless";

/** Playwright's own storageState type, for `browser.newContext({ storageState })`. */
export type PlaywrightStorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

/**
 * An identity's passkeys (Humanless is the authenticator and keeps the private keys): call the API directly with
 * `register(options, origin)` / `assert(options, origin)`, or `install(page)` so the page's own
 * navigator.credentials.create()/get() calls are answered by this identity.
 */
export interface TestPasskeys extends IdentityPasskeys {
  install(target: Page | BrowserContext, opts?: Omit<InstallPasskeysOptions, "humanless" | "identityId">): Promise<PasskeyBridge>;
}

/** Wait options for a fixture identity (the identity id is filled in for you). `timeout` is in seconds (default 60). */
export type IdentityWaitOptions = Omit<WaitOptions, "identityId">;

export interface TestIdentity extends Identity {
  /** Next message that contains an OTP code. Pass `since: Date.now()` taken just before you trigger the send. */
  waitForCode(opts?: IdentityWaitOptions): Promise<Message & { code: string }>;
  /** Next message that contains a magic link. */
  waitForLink(opts?: IdentityWaitOptions): Promise<Message & { url: string }>;
  /** Next message of any type (check `type`, `code`, `url`, `raw_snippet`). */
  waitForMessage(opts?: IdentityWaitOptions): Promise<Message>;
  /**
   * Current TOTP code (identity must include the "totp" channel). By default, when 3 s or less remain in
   * the 30 s window, waits for the next code so it is still valid when the app checks it.
   */
  totp(opts?: { fresh?: boolean }): Promise<TotpCode>;
  /** Saved logins of this identity (username + password per site): save, generatePassword, get, list, delete. */
  logins: IdentityHandle["logins"];
  /** Saved browser sessions of this identity (Playwright storageState per site): save, load, get, list, delete. */
  sessions: IdentityHandle["sessions"];
  /** This identity's passkeys: `identity.passkeys.install(page)`, or `.register(options, origin)` / `.assert(...)`. */
  passkeys: TestPasskeys;
  /** Deletes the identity now (idempotent; the fixture also deletes it after the test). */
  delete(): Promise<void>;
}

/** An authenticator enrolled from the setup key / otpauth URI / QR code your app shows when turning on 2FA. */
export interface TotpAuthenticator {
  readonly id: string;
  readonly issuer: string | null;
  /** Current code. By default skips a code with 3 s or less left so it is still valid when the app checks it. */
  code(opts?: { fresh?: boolean }): Promise<string>;
}

/**
 * The zero-config view of a test identity: `inbox.email`, `await inbox.code()`, `await inbox.link()`.
 * Each wait returns the next message that has not been returned yet, so call it after (or while) your app sends.
 */
export interface Inbox {
  /** The identity id (for logs and the API). */
  readonly id: string;
  /** The inbox address. Throws if the identity was created without the "email" channel. */
  readonly email: string;
  /** The identity's own TOTP secret (base32), or null without the "totp" channel. */
  readonly totpSecret: string | null;
  /** The underlying identity with the lower-level helpers (waitForCode, waitForMessage, ...). */
  readonly identity: TestIdentity;
  /** Waits for the next email with an OTP code and returns the code, e.g. "482913". */
  code(opts?: IdentityWaitOptions): Promise<string>;
  /** Waits for the next email with a magic link and returns the URL. */
  link(opts?: IdentityWaitOptions): Promise<string>;
  /** Waits for the next message of any type. */
  message(opts?: IdentityWaitOptions): Promise<Message>;
  /**
   * Current code for the identity's own TOTP secret (needs `channels: ["email", "totp"]`, see `totpSecret`).
   * Skips a code with 3 s or less left unless `fresh: false`.
   */
  totp(opts?: { fresh?: boolean }): Promise<string>;
  /**
   * Enrolls the authenticator your app shows during 2FA setup and returns a handle for its codes.
   * Pass the setup key (base32), an `otpauth://` URI, a QR image (data: URL / base64 / bytes) or full options.
   */
  enrollTotp(source: string | Uint8Array | EnrollAuthenticatorOptions): Promise<TotpAuthenticator & { firstCode: string }>;
  /** Saved logins (username + password per site), e.g. `const { password } = await inbox.logins.generatePassword(origin)`. */
  readonly logins: IdentityHandle["logins"];
  /** Saved browser sessions (Playwright storageState per site). */
  readonly sessions: IdentityHandle["sessions"];
  /**
   * Saves the browser session of `context` (cookies + localStorage, `context.storageState()`) for `origin`, so a later
   * test or run can skip signing in. Call it right after signing in.
   */
  saveSession(context: BrowserContext, origin: SiteOrigin, opts?: SaveSessionOptions): Promise<SavedSession>;
  /**
   * Loads the session saved for `origin` into `context`: adds its cookies and restores its localStorage on the first
   * page load of each saved origin. Returns false (and changes nothing) when no session is saved or it expired.
   * For a brand-new context, `browser.newContext({ storageState: await inbox.storageState(origin) })` is equivalent.
   */
  restoreSession(context: BrowserContext, origin: SiteOrigin): Promise<boolean>;
  /** The saved storageState for `origin`, or undefined (pass straight to `browser.newContext({ storageState })`). */
  storageState(origin: SiteOrigin): Promise<PlaywrightStorageState | undefined>;
  /** Passkeys: `await inbox.passkeys.install(page)` before page.goto, then the site's passkey buttons just work. */
  readonly passkeys: TestPasskeys;
  /** Deletes the identity now (idempotent; the fixture deletes it after the test anyway). */
  delete(): Promise<void>;
}

export interface HumanlessFixtureOptions {
  /** Client options. `apiKey` defaults to process.env.HUMANLESS_API_KEY. */
  humanlessOptions: Partial<HumanlessOptions>;
  /** Options for the `identity` / `inbox` fixtures. Default `{ channels: ["email"] }`. Override with `test.use({ identityOptions: ... })`. */
  identityOptions: CreateIdentityOptions;
}

export interface HumanlessFixtures {
  /** A configured client. */
  humanless: Humanless;
  /** A fresh identity for this test, deleted after it (pass or fail). */
  identity: TestIdentity;
  /** The same identity as `identity`, with the zero-config helpers: `inbox.email`, `inbox.code()`, `inbox.link()`, `inbox.totp()`. */
  inbox: Inbox;
  /** Creates extra identities (e.g. inviter + invitee); every one is deleted after the test. */
  newIdentity: (opts?: CreateIdentityOptions) => Promise<TestIdentity>;
  /** Creates extra inboxes (e.g. inviter + invitee); every one is deleted after the test. */
  newInbox: (opts?: CreateIdentityOptions) => Promise<Inbox>;
}

const TOTP_MIN_SECONDS = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Re-reads a TOTP code once the current one has 3 s or less left. */
async function freshCode<T extends { code: string; seconds_remaining: number }>(read: () => Promise<T>, fresh: boolean): Promise<T> {
  const t = await read();
  if (!fresh || t.seconds_remaining > TOTP_MIN_SECONDS) return t;
  await sleep(t.seconds_remaining * 1000 + 250);
  return read();
}

/** Wraps a plain identity with helpers bound to its id. */
export function bindIdentity(hl: Humanless, idn: Identity): TestIdentity {
  const id = idn.identity_id;
  const handle = hl.identity(id);
  return {
    ...idn,
    logins: handle.logins,
    sessions: handle.sessions,
    waitForCode: (o = {}) => hl.waitForCode({ ...o, identityId: id }),
    waitForLink: (o = {}) => hl.waitForLink({ ...o, identityId: id }),
    waitForMessage: (o = {}) => hl.waitForMessage({ ...o, identityId: id }),
    totp: ({ fresh = true } = {}) => freshCode(() => hl.getTotp(id), fresh),
    passkeys: passkeysFor(hl, id),
    async delete() {
      await hl.deleteIdentity(id);
    },
  };
}

function enrollOptions(source: string | Uint8Array | EnrollAuthenticatorOptions): EnrollAuthenticatorOptions {
  if (source instanceof Uint8Array) return { qrImage: source };
  if (typeof source !== "string") return source;
  const s = source.trim();
  if (/^otpauth:\/\//i.test(s)) return { otpauthUri: s };
  if (/^data:image\//i.test(s)) return { qrImage: s };
  return { secret: s.replace(/[\s-]/g, "").toUpperCase() };
}

/** Wraps an identity in the zero-config `Inbox` API. */
export function toInbox(hl: Humanless, idn: Identity | TestIdentity): Inbox {
  const identity = "waitForCode" in idn ? (idn as TestIdentity) : bindIdentity(hl, idn);
  const id = identity.identity_id;
  return {
    id,
    get email(): string {
      if (!identity.email) {
        throw new Error(
          `@usehumanless/playwright: identity ${id} has no email channel. Use test.use({ identityOptions: { channels: ["email", ...] } }).`,
        );
      }
      return identity.email;
    },
    totpSecret: identity.totp_secret,
    identity,
    code: async (o) => (await identity.waitForCode(o)).code,
    link: async (o) => (await identity.waitForLink(o)).url,
    message: (o) => identity.waitForMessage(o),
    async totp({ fresh = true } = {}) {
      if (!identity.channels.includes("totp")) {
        throw new Error(
          '@usehumanless/playwright: inbox.totp() needs the "totp" channel: test.use({ identityOptions: { channels: ["email", "totp"] } }). ' +
            "For the secret your app shows during 2FA setup, use inbox.enrollTotp(setupKey) instead.",
        );
      }
      return (await identity.totp({ fresh })).code;
    },
    async enrollTotp(source) {
      const e = await hl.enrollAuthenticator(id, enrollOptions(source));
      const aid = e.authenticator_id;
      return {
        id: aid,
        issuer: e.issuer,
        firstCode: e.current_code,
        code: async ({ fresh = true } = {}) => (await freshCode(() => hl.getAuthenticatorCode(id, aid), fresh)).code,
      };
    },
    logins: identity.logins,
    sessions: identity.sessions,
    saveSession: async (context, origin, opts) => identity.sessions.save(origin, (await context.storageState()) as StorageState, opts),
    restoreSession: (context, origin) => restoreSession(context, identity.sessions, origin),
    storageState: async (origin) => ((await identity.sessions.load(origin)) as PlaywrightStorageState | null) ?? undefined,
    passkeys: identity.passkeys ?? passkeysFor(hl, id),
    delete: () => identity.delete(),
  };
}

/**
 * Loads a saved storageState into an existing context. Cookies go in directly; localStorage is written by an init
 * script on the first load of each saved origin in this context (later loads keep whatever the app changed).
 */
export async function restoreSession(context: BrowserContext, sessions: IdentityHandle["sessions"], origin: SiteOrigin): Promise<boolean> {
  const state = await sessions.load(origin);
  if (!state) return false;
  if (state.cookies.length) await context.addCookies(state.cookies as Parameters<BrowserContext["addCookies"]>[0]);
  const origins = state.origins.filter((o) => o.localStorage?.length);
  if (origins.length) {
    await context.addInitScript((saved: { origin: string; localStorage: { name: string; value: string }[] }[]) => {
      const mine = saved.find((o) => o.origin === location.origin);
      if (!mine) return;
      const flag = "__humanless_session_restored";
      try {
        if (localStorage.getItem(flag)) return;
        for (const { name, value } of mine.localStorage) localStorage.setItem(name, value);
        localStorage.setItem(flag, "1");
      } catch {
        /* storage blocked (e.g. opaque origin) */
      }
    }, origins);
  }
  return true;
}

/** `identity.passkeys` / `inbox.passkeys`. */
export function passkeysFor(hl: Humanless, identityId: string): TestPasskeys {
  return {
    ...hl.passkeys(identityId),
    install: (target, opts = {}) => installPasskeys(target, { ...opts, humanless: hl, identityId }),
  };
}

/** Appends an identity id to $HUMANLESS_CLEANUP_FILE (set by usehumanless/setup-humanless) as a crash-proof backstop. */
export function recordForCleanup(identityId: string): void {
  const file = process.env.HUMANLESS_CLEANUP_FILE;
  if (!file) return;
  try {
    appendFileSync(file, `${identityId}\n`);
  } catch {
    /* best effort: the fixture deletes the identity itself */
  }
}

async function createTracked(hl: Humanless, opts: CreateIdentityOptions): Promise<Identity> {
  const idn = await hl.createIdentity(opts);
  recordForCleanup(idn.identity_id);
  return idn;
}

type BaseTestArgs = PlaywrightTestArgs & PlaywrightTestOptions;
type BaseWorkerArgs = PlaywrightWorkerArgs & PlaywrightWorkerOptions;

/**
 * The fixture definitions, for adding Humanless to a `test` you already extend:
 *
 *   import { test as base } from "@playwright/test"; // or your own extended test
 *   import { humanlessFixtures } from "@usehumanless/playwright";
 *   export const test = base.extend(humanlessFixtures);
 */
export const humanlessFixtures: Fixtures<HumanlessFixtures & HumanlessFixtureOptions, {}, BaseTestArgs, BaseWorkerArgs> = {
  humanlessOptions: [{}, { option: true }],
  identityOptions: [{ channels: ["email"] }, { option: true }],

  humanless: async ({ humanlessOptions }, use) => {
    const apiKey = humanlessOptions.apiKey ?? process.env.HUMANLESS_API_KEY;
    if (!apiKey) {
      throw new Error(
        "@usehumanless/playwright: set HUMANLESS_API_KEY (or test.use({ humanlessOptions: { apiKey } })). " +
          "Get a key at https://api.usehumanless.com/app, or a free 1-hour sandbox key: curl -s -X POST https://api.usehumanless.com/v1/sandbox/keys",
      );
    }
    await use(new Humanless({ ...humanlessOptions, apiKey }));
  },

  newIdentity: async ({ humanless }, use) => {
    const created: string[] = [];
    try {
      await use(async (opts = { channels: ["email"] }) => {
        const idn = await createTracked(humanless, opts);
        created.push(idn.identity_id);
        return bindIdentity(humanless, idn);
      });
    } finally {
      await Promise.all(created.map((id) => humanless.deleteIdentity(id).catch(() => {})));
    }
  },

  newInbox: async ({ humanless, newIdentity }, use) => {
    await use(async (opts) => toInbox(humanless, await newIdentity(opts)));
  },

  identity: async ({ humanless, identityOptions }, use, testInfo) => {
    const idn = await createTracked(humanless, identityOptions);
    testInfo.annotations.push({ type: "humanless.identity", description: idn.identity_id });
    try {
      await use(bindIdentity(humanless, idn));
    } finally {
      await humanless.deleteIdentity(idn.identity_id).catch(() => {});
    }
  },

  inbox: async ({ humanless, identity }, use) => {
    await use(toInbox(humanless, identity));
  },
};

/** Playwright's `test` with the Humanless fixtures. Extend it further with `test.extend({...})` as usual. */
export const test = base.extend<HumanlessFixtures & HumanlessFixtureOptions>(humanlessFixtures);
