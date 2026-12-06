import { test, expect } from "../src/index.js";

// Live end-to-end run against the public Humanless sandbox and its "Acme" demo app (real browser, real API).
// Skipped unless HUMANLESS_LIVE=1. Uses HUMANLESS_API_KEY, e.g. a free 1-hour sandbox key:
//   export HUMANLESS_API_KEY=$(curl -s -X POST https://api.usehumanless.com/v1/sandbox/keys | jq -r .key)
//   HUMANLESS_LIVE=1 npx playwright test test/live.spec.ts
test.skip(!process.env.HUMANLESS_LIVE, "set HUMANLESS_LIVE=1 to run against the live sandbox");
test.setTimeout(120_000);

const ACME = `${process.env.HUMANLESS_BASE_URL ?? "https://api.usehumanless.com"}/demo/acme`;

test("sign up with an email code, then turn on authenticator 2FA", async ({ page, inbox }) => {
  await page.goto(ACME);
  await page.fill("#email", inbox.email);
  await page.getByRole("button", { name: /send verification code/i }).click();

  await page.fill("#code", await inbox.code());
  await page.getByRole("button", { name: /verify email/i }).click();
  await expect(page.getByText("Email verified.")).toBeVisible();

  const setupKey = (await page.locator("#setup-key").textContent())!.trim();
  const authenticator = await inbox.enrollTotp(setupKey);
  await page.fill("#totp", await authenticator.code());
  await page.getByRole("button", { name: /turn on 2fa/i }).click();
  await expect(page.getByText("You’re all set")).toBeVisible();
});

test.describe("identity TOTP", () => {
  test.use({ identityOptions: { channels: ["email", "totp"] } });
  test("inbox.totp() returns a 6-digit code", async ({ inbox }) => {
    expect(inbox.totpSecret).toBeTruthy();
    expect(await inbox.totp()).toMatch(/^\d{6}$/);
  });
});
