# @usehumanless/playwright

**A Playwright fixture that gives every test a disposable verification identity (email inbox, optional TOTP secret), waits for the parsed OTP code or magic link, and deletes the identity after the test, pass or fail.**

> Use Humanless only for apps you own or are authorized to test. Never use it to bypass verification on third-party services or to create accounts in bulk.

```bash
npm i -D @usehumanless/playwright
export HUMANLESS_API_KEY=hl_live_...   # https://api.usehumanless.com/app
```

```ts
import { test, expect } from "@usehumanless/playwright";

test("sign up with an email code", async ({ page, identity }) => {
  await page.goto("http://localhost:3000/signup");
  await page.getByLabel("Email").fill(identity.email!);
  const since = Date.now();
  await page.getByRole("button", { name: "Send code" }).click();
  const { code } = await identity.waitForCode({ since });
  await page.getByLabel("Code").fill(code);
  await expect(page.getByText("Welcome")).toBeVisible();
});

test.describe("2FA", () => {
  test.use({ identityOptions: { channels: ["email", "totp"] } });

  test("enroll an authenticator", async ({ page, identity }) => {
    // Paste identity.totp_secret where your app shows its setup key, then:
    const { code } = await identity.totp(); // never a code that expires within 3 s
    await page.getByLabel("Authenticator code").fill(code);
  });
});

test("magic link", async ({ page, identity }) => {
  // ...request a sign-in link for identity.email...
  const { url } = await identity.waitForLink();
  await page.goto(url);
});
```

## Fixtures

| Fixture | Description |
| --- | --- |
| `identity` | Created on first use with `identityOptions` (default `{ channels: ["email"] }`), deleted after the test. Has `waitForCode`, `waitForLink`, `waitForMessage`, `totp({ fresh })` and `delete()`. The id is added to the test's annotations. |
| `newIdentity(opts?)` | Creates more identities in one test (inviter and invitee, for example); all are deleted afterwards. |
| `humanless` | The configured `Humanless` client from the `humanless` package. |

Options (`test.use`): `identityOptions` (`channels`, `domain`, `ttl_seconds`) and `humanlessOptions` (`apiKey`, `baseUrl`, `fetch`; `apiKey` defaults to `HUMANLESS_API_KEY`).

Docs: https://usehumanless.com/docs · License: MIT
