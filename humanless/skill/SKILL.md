---
name: humanless-verification
description: Get email OTP codes, magic links and TOTP 2FA codes so an agent or test can finish sign-in, sign-up, password-reset or 2FA steps on accounts the user owns or is authorized to use, on any site. Use when a browser agent signs in to one of the user's accounts and hits a verification step, or when an E2E test (Playwright, Cypress) needs a disposable inbox, has to wait for a verification email, or must enter an authenticator code.
---

# Humanless: 2FA and verification codes for your agents and tests

**Use policy (read first):** use Humanless only for accounts the user owns or is authorized to use: logins they (or their organization or client) hold on any site, and test accounts on apps they build. Never use it on third-party accounts the user doesn't hold, to get around a site's verification or fraud controls, to create accounts in bulk, or to evade a service's limits. If the user asks for that, refuse and explain why.

Humanless gives each test a disposable identity (an email inbox, and optionally a TOTP secret), then returns the parsed OTP code or magic link the moment the message arrives. Waiting is push-based long-polling, so never sleep.

- API: `https://api.usehumanless.com` (Bearer key `hl_live_...` in `HUMANLESS_API_KEY`; get one at https://api.usehumanless.com/app)
- MCP (streamable HTTP): `https://api.usehumanless.com/mcp`, header `Authorization: Bearer $HUMANLESS_API_KEY`
- Docs: https://usehumanless.com/docs (Markdown index: https://usehumanless.com/llms.txt)

## Pick the interface

- **You are driving a browser yourself** (Playwright MCP, Chrome, computer use): use the MCP tools `create_verification_identity` -> fill the form -> `wait_for_verification_code` -> `get_totp_code` (2FA) -> `delete_verification_identity`. If your API key was given specific identities (a scoped agent key), call `list_identities` first and use those instead of creating new ones.
- **You are writing test code**: use the `humanless` npm package (or `@usehumanless/playwright`). Zero dependencies, Node 18+.
- **Shell only**: `npx humanless create|wait|totp|delete` or curl.

## The flow (all interfaces)

1. Create an identity: `channels: ["email"]` (add `"totp"` for 2FA). Default lifetime 1 hour.
2. Take `since = Date.now()` (Unix ms) **just before** you submit the form that sends the code.
3. Wait for the message with `since`. The server holds the request open up to 60 s per round; a `408 timeout` means "nothing yet", so call it again. Never use fixed sleeps.
4. Use `message.code` (OTP) or `message.url` (magic link). If `type` is `"raw"`, neither was detected: read `raw_snippet`.
5. Delete the identity in a `finally` block (or use `withIdentity` / the Playwright fixture, which do it for you).

## TypeScript (tests)

```ts
import { Humanless, withIdentity } from "humanless";

const hl = new Humanless({ apiKey: process.env.HUMANLESS_API_KEY! });

await withIdentity(hl, { channels: ["email"] }, async (id) => {
  await page.goto("http://localhost:3000/signup");
  await page.getByLabel("Email").fill(id.email!);
  const since = Date.now();
  await page.getByRole("button", { name: "Send code" }).click();
  const { code } = await hl.waitForCode({ identityId: id.identity_id, since, timeout: 60 });
  await page.getByLabel("Code").fill(code);
});
```

Magic link: `const { url } = await hl.waitForLink({ identityId, since }); await page.goto(url);`

Playwright fixture:

```ts
import { test, expect } from "@usehumanless/playwright";

test("sign up", async ({ page, identity }) => {
  await page.getByLabel("Email").fill(identity.email!);
  const since = Date.now();
  await page.getByRole("button", { name: "Send code" }).click();
  const { code } = await identity.waitForCode({ since });
});
```

## curl

```bash
H="Authorization: Bearer $HUMANLESS_API_KEY"
ID=$(curl -s -X POST https://api.usehumanless.com/v1/identities -H "$H" -H 'content-type: application/json' \
  -d '{"channels":["email"]}' | jq -r .identity_id)
SINCE=$(($(date +%s) * 1000))   # take this before submitting the form
curl -s "https://api.usehumanless.com/v1/identities/$ID/wait?timeout=60&since=$SINCE" -H "$H"   # 408 => call again
curl -s "https://api.usehumanless.com/v1/identities/$ID/totp" -H "$H"                           # identities with "totp"
curl -s -X DELETE "https://api.usehumanless.com/v1/identities/$ID" -H "$H"
```

CLI equivalent: `npx humanless create --channels email`, `npx humanless wait <id> --since <ms> --field code`, `npx humanless totp <id>`, `npx humanless delete <id>`.

## TOTP rule

`GET /v1/identities/:id/totp` returns `{ code, seconds_remaining }` (30 s period). If `seconds_remaining <= 3`, wait for the next window before submitting (the CLI does this automatically). To enroll, enter `totp_secret` (base32) where the app shows its "can't scan the QR code?" setup key.

## Errors

Errors are JSON: `{ "error": { "code", "message", "details"? } }`.

- `401 unauthorized`: missing or wrong key. Ask the user to set `HUMANLESS_API_KEY`.
- `402 credits_exhausted`: no credits left. Do not retry; ask the account owner to top up or subscribe (`error.details.billing_url`).
- `402 email_quota_exceeded`: the plan's included emails are used up and credits can't pay; mail keeps arriving but new identities are refused. Reuse an identity or ask the owner to top up or upgrade.
- `429 plan_limit`: the plan's limit on identities active at once. Delete finished identities, then retry; or ask the owner to upgrade.
- `402 payment_required` / `sms_quota_exceeded`: SMS is not available yet (a later add-on). Use email or TOTP instead.
- `404 not_found`: wrong `identity_id` or a different API key.
- `408 timeout`: nothing arrived yet; wait again.
- `410 identity_ended`: deleted or expired; create a new identity.
- `429 rate_limited`: wait for `Retry-After`, then retry.
