# @usehumanless/playwright

Give each Playwright worker an isolated identity for email, SMS, TOTP and passkey workflows. The default inbox is temporary and cleaned up after the run.

[Try the free sandbox](https://api.usehumanless.com/demo?via=npm-playwright) · [Set up a browser workflow](https://usehumanless.com/docs/playwright?utm_source=npm-playwright&utm_medium=readme) · [Reuse a saved session](#saved-logins-and-sessions)

> For test accounts you own or are authorized to use. Never use Humanless on accounts that aren't yours, to get around a site's verification, or to create accounts in bulk.

```bash
npm i -D @usehumanless/playwright
export HUMANLESS_API_KEY=hl_live_...   # https://app.usehumanless.com/signup?utm_source=npm-playwright&utm_medium=readme
```

No key yet? A free 1-hour sandbox key (no account) works with the [Acme demo app](https://api.usehumanless.com/demo/acme):
`curl -s -X POST https://api.usehumanless.com/v1/sandbox/keys`.

## Zero-config quickstart

Change one import. Nothing else to configure:

```ts
import { test, expect } from "@usehumanless/playwright";

test("signup", async ({ page, inbox }) => {
  await page.goto("http://localhost:3000/signup");
  await page.fill("#email", inbox.email);
  await page.click("text=Send code");
  const code = await inbox.code();          // e.g. "482913"
  await page.fill("#code", code);
  await expect(page.getByText("Welcome")).toBeVisible();
});

test("magic link", async ({ page, inbox }) => {
  await page.goto("http://localhost:3000/login");
  await page.fill("#email", inbox.email);
  await page.click("text=Email me a link");
  await page.goto(await inbox.link());
});
```

- The inbox is created only when a test asks for `inbox` (or `identity`), and deleted after the test, pass or fail.
- `inbox.code()` / `inbox.link()` / `inbox.message()` wait for the next message that has not been returned yet. A fresh inbox is empty, so there is no race with your app's send. Waits default to 60 s (`inbox.code({ timeout: 90 })` for longer); keep Playwright's test timeout above it (`test.setTimeout(90_000)`).

## TOTP (authenticator 2FA)

Two helpers, for the two ways 2FA shows up in a test:

```ts
// 1. Your app shows a setup key / otpauth URI / QR code: enroll it, then read codes.
test("turn on 2FA", async ({ page, inbox }) => {
  // ...sign up with inbox.email, open the 2FA settings...
  const setupKey = await page.locator("#setup-key").textContent();
  const authenticator = await inbox.enrollTotp(setupKey!);   // or an otpauth:// URI, or a QR image
  await page.fill("#totp", await authenticator.code());
});

// 2. Your test seeds the user with a known secret: use the identity's own TOTP secret.
test.describe("2FA login", () => {
  test.use({ identityOptions: { channels: ["email", "totp"] } });
  test("log in with a code", async ({ page, inbox }) => {
    // ...store inbox.totpSecret as the user's authenticator secret...
    await page.fill("#totp", await inbox.totp());
  });
});
```

Both skip a code with 3 s or less left in its window, so the code is still valid when your app checks it (`{ fresh: false }` turns that off).

## Saved logins and sessions

Sign in once, then skip the sign-in form (for accounts you own or are authorized to use):

```ts
test("sign up, then come back signed in", async ({ browser, context, page, inbox }) => {
  const { password } = await inbox.logins.generatePassword("http://localhost:3000", { username: inbox.email });
  // ...sign up with inbox.email + password, confirm the code...
  await inbox.saveSession(context, "http://localhost:3000");

  const later = await browser.newContext();
  await inbox.restoreSession(later, "http://localhost:3000"); // false when nothing is saved
  // or: browser.newContext({ storageState: await inbox.storageState("http://localhost:3000") })
});
```

`restoreSession` adds the saved cookies and restores localStorage on the first load of each saved origin (it leaves a
`__humanless_session_restored` marker key there). Reading a password or session back needs an API key with the
`secrets` permission (your account's default keys have it). Saved logins and sessions end with their identity.

## Passkeys

`inbox.passkeys.install(page)` answers your app's own `navigator.credentials.create()` / `get()` calls with a passkey held by the test identity. Humanless is the authenticator: the private key stays on its server, never in the browser or the test process.

```ts
test("sign up and sign in with a passkey", async ({ page, inbox }) => {
  const passkeys = await inbox.passkeys.install(page); // before page.goto
  await page.goto("http://localhost:3000/signup");
  await page.fill("#email", inbox.email);
  await page.click("text=Create a passkey");
  await page.click("text=Sign out");
  await page.click("text=Sign in with a passkey");
  await expect(page.getByText("Welcome back")).toBeVisible();
  expect(passkeys.ceremonies.map((c) => c.kind)).toEqual(["create", "get"]);
});
```

- Works in Chromium, Firefox and WebKit: an init script forwards passkey requests to a Playwright binding, which takes the origin from Playwright's view of the frame (the page can't choose it) and calls the Humanless API. The page gets a normal `PublicKeyCredential` (`toJSON()`, `getAuthenticatorData()`, `getPublicKey()`, ...), and failures are the `DOMException` a browser throws (`SecurityError` for another site's RP ID, `InvalidStateError` for `excludeCredentials`, ...).
- Not the Chrome DevTools virtual authenticator: that one keeps private keys in the browser and is Chromium-only.
- Passkey autofill (`mediation: "conditional"`) stays pending like an unused autofill list; `install(page, { autofill: true })` answers it at once.
- `installPasskeys(pageOrContext, { humanless, identityId })` outside the fixture; `bridge.use(otherIdentityId)` switches users. Direct API calls: `inbox.passkeys.register(options, origin)` / `.assert(options, origin)`.
- `localhost` works as the RP ID over plain `http://localhost`. Cross-origin iframes are not supported.

For accounts you own or are authorized to use.

## Using your own `test.extend`

The fixtures compose with yours. Use whichever fits your setup:

```ts
// a) extend the Humanless test further
import { test as base } from "@usehumanless/playwright";
export const test = base.extend<{ signupPage: SignupPage }>({
  signupPage: async ({ page, inbox }, use) => use(new SignupPage(page, inbox.email)),
});

// b) add Humanless to a test you already extend
import { test as myTest } from "./my-fixtures";
import { humanlessFixtures, type HumanlessFixtures, type HumanlessFixtureOptions } from "@usehumanless/playwright";
export const test = myTest.extend<HumanlessFixtures & HumanlessFixtureOptions>(humanlessFixtures);

// c) merge
import { mergeTests } from "@playwright/test";
import { test as humanlessTest } from "@usehumanless/playwright";
export const test = mergeTests(myTest, humanlessTest);
```

## Fixtures

| Fixture | Description |
| --- | --- |
| `inbox` | Zero-config view of the test's identity: `email`, `code()`, `link()`, `message()`, `totp()`, `enrollTotp(source)`, `totpSecret`, `id`, `delete()`. Same identity as `identity`. |
| `identity` | The test's identity, created on first use with `identityOptions` (default `{ channels: ["email"] }`) and deleted after the test. Lower-level helpers: `waitForCode`, `waitForLink`, `waitForMessage` (full `Message` objects, `since` support), `totp({ fresh })` and `delete()`. The id is added to the test's annotations. |
| `newInbox(opts?)` / `newIdentity(opts?)` | More inboxes in one test (inviter and invitee, for example); all are deleted afterwards. |
| `humanless` | The configured `Humanless` client from the `humanless` package. |

Options (`test.use`, or `use` in `playwright.config.ts`): `identityOptions` (`channels`, `domain`, `ttl_seconds`) and `humanlessOptions` (`apiKey`, `baseUrl`, `fetch`; `apiKey` defaults to `HUMANLESS_API_KEY`).

Outside fixtures (for example in `beforeAll`), `toInbox(client, await client.createIdentity())` gives you the same API; delete it yourself.

## CI

With the [`usehumanless/setup-humanless`](https://github.com/usehumanless/setup-humanless) GitHub Action, the key is checked once and exported to later steps, and every identity the fixture creates is also written to `$HUMANLESS_CLEANUP_FILE`, so the action's post step deletes it even if the runner kills Playwright mid-test.

```yaml
- uses: usehumanless/setup-humanless@v1
  with:
    api-key: ${{ secrets.HUMANLESS_API_KEY }}
- run: npx playwright test
```

## Upgrading from 0.1

Nothing breaks: `identity`, `newIdentity`, `bindIdentity` and the options work as before. `inbox`, `newInbox`, `toInbox`, `humanlessFixtures` and the TOTP helpers are new.

Email, TOTP and dedicated receive-only US SMS numbers ($5/number/30 days + $0.10/SMS PAYG, or Builder $49/month) are live today. Pass `identityOptions: { channels: ["sms"] }` or use the `humanless` client fixture for SMS tests.

## How it compares

Humanless focuses on the verification step: parsed OTP codes and magic links from one wait call, TOTP (including importing an existing authenticator), and dedicated US SMS numbers. It's free for 25 email/TOTP identities a month.

- Need sending, email previews or deliverability? MailSlurp or Mailosaur fit better. See [Humanless vs MailSlurp](https://usehumanless.com/compare/mailslurp-alternative?utm_source=npm-humanless-playwright&utm_medium=readme) and [Humanless vs Mailosaur](https://usehumanless.com/compare/mailosaur-alternative?utm_source=npm-humanless-playwright&utm_medium=readme).
- Only capturing your own app's mail locally? Mailpit is free.
- All tools side by side: https://usehumanless.com/compare/email-testing-tools?utm_source=npm-humanless-playwright&utm_medium=readme

Docs: https://usehumanless.com/docs/playwright?utm_source=npm-humanless-playwright&utm_medium=readme · License: MIT
