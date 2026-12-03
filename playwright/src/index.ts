/**
 * @usehumanless/playwright: a disposable verification identity per Playwright test, deleted automatically.
 *
 *   import { test, expect } from "@usehumanless/playwright";
 *
 *   test("sign up with an email code", async ({ page, identity }) => {
 *     await page.goto("http://localhost:3000/signup");
 *     await page.getByLabel("Email").fill(identity.email!);
 *     const since = Date.now();
 *     await page.getByRole("button", { name: "Send code" }).click();
 *     const { code } = await identity.waitForCode({ since });
 *     await page.getByLabel("Code").fill(code);
 *   });
 *
 * Needs HUMANLESS_API_KEY. Use only for apps you own or are authorized to test.
 */
import { test as base, expect } from "@playwright/test";
import {
  Humanless,
  type CreateIdentityOptions,
  type HumanlessOptions,
  type Identity,
  type Message,
  type TotpCode,
  type WaitOptions,
} from "humanless";

export { expect };
export { Humanless, HumanlessError, HumanlessTimeoutError, withIdentity } from "humanless";
export type { CreateIdentityOptions, Identity, Message, TotpCode, WaitOptions } from "humanless";

/** Wait options for a fixture identity (the identity id is filled in for you). */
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
  /** Deletes the identity now (idempotent; the fixture also deletes it after the test). */
  delete(): Promise<void>;
}

export interface HumanlessFixtureOptions {
  /** Client options. `apiKey` defaults to process.env.HUMANLESS_API_KEY. */
  humanlessOptions: Partial<HumanlessOptions>;
  /** Options for the `identity` fixture. Default `{ channels: ["email"] }`. Override with `test.use({ identityOptions: ... })`. */
  identityOptions: CreateIdentityOptions;
}

export interface HumanlessFixtures {
  /** A configured client. */
  humanless: Humanless;
  /** A fresh identity for this test, deleted after it (pass or fail). */
  identity: TestIdentity;
  /** Creates extra identities (e.g. inviter + invitee); every one is deleted after the test. */
  newIdentity: (opts?: CreateIdentityOptions) => Promise<TestIdentity>;
}

const TOTP_MIN_SECONDS = 3;

/** Wraps a plain identity with helpers bound to its id. */
export function bindIdentity(hl: Humanless, idn: Identity): TestIdentity {
  const id = idn.identity_id;
  return {
    ...idn,
    waitForCode: (o = {}) => hl.waitForCode({ ...o, identityId: id }),
    waitForLink: (o = {}) => hl.waitForLink({ ...o, identityId: id }),
    waitForMessage: (o = {}) => hl.waitForMessage({ ...o, identityId: id }),
    async totp({ fresh = true } = {}) {
      const t = await hl.getTotp(id);
      if (!fresh || t.seconds_remaining > TOTP_MIN_SECONDS) return t;
      await new Promise((r) => setTimeout(r, t.seconds_remaining * 1000 + 250));
      return hl.getTotp(id);
    },
    async delete() {
      await hl.deleteIdentity(id);
    },
  };
}

export const test = base.extend<HumanlessFixtures & HumanlessFixtureOptions>({
  humanlessOptions: [{}, { option: true }],
  identityOptions: [{ channels: ["email"] }, { option: true }],

  humanless: async ({ humanlessOptions }, use) => {
    const apiKey = humanlessOptions.apiKey ?? process.env.HUMANLESS_API_KEY;
    if (!apiKey) {
      throw new Error(
        "@usehumanless/playwright: set HUMANLESS_API_KEY (or test.use({ humanlessOptions: { apiKey } })). Get a key at https://api.usehumanless.com/app",
      );
    }
    await use(new Humanless({ ...humanlessOptions, apiKey }));
  },

  newIdentity: async ({ humanless }, use) => {
    const created: string[] = [];
    try {
      await use(async (opts = { channels: ["email"] }) => {
        const idn = await humanless.createIdentity(opts);
        created.push(idn.identity_id);
        return bindIdentity(humanless, idn);
      });
    } finally {
      await Promise.all(created.map((id) => humanless.deleteIdentity(id).catch(() => {})));
    }
  },

  identity: async ({ humanless, identityOptions }, use, testInfo) => {
    const idn = await humanless.createIdentity(identityOptions);
    testInfo.annotations.push({ type: "humanless.identity", description: idn.identity_id });
    try {
      await use(bindIdentity(humanless, idn));
    } finally {
      await humanless.deleteIdentity(idn.identity_id).catch(() => {});
    }
  },
});
