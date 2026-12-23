# humanless

Manage an AI agent's identity across browser runs. Use email, SMS, TOTP or passkeys for sign-in, then reuse saved sessions for recurring work.

[Try the sandbox without an account](https://api.usehumanless.com/demo?via=npm-humanless) · [Get an API key](https://app.usehumanless.com/signup?utm_source=npm-humanless&utm_medium=readme) · [Read the SDK guide](https://usehumanless.com/docs/sdk?utm_source=npm-humanless&utm_medium=readme)

> Use Humanless only for accounts you own or are authorized to use. Never use it on accounts that aren't yours, to get around a site's verification, or to create accounts in bulk.

Zero dependencies. Node 18+, Deno, Bun and browsers (anything with `fetch`). Includes the `humanless` CLI.

```bash
npm i humanless
npx humanless init      # MCP config for Claude Code, Cursor, VS Code, Codex, Windsurf + .env + agent skill
```

Set `HUMANLESS_API_KEY` in your server environment. [Free accounts](https://usehumanless.com/pricing.md) include 25 email or TOTP identities per month. Dedicated SMS numbers are billed separately.

## Does this job need a new sign-in?

For a scheduled invoice export, check for a saved session on the exact portal origin. The SDK lists session metadata without loading cookies.

```ts
import { Humanless } from "humanless";

const hl = new Humanless({ apiKey: process.env.HUMANLESS_API_KEY! });
const sessions = await hl.listSessions(process.env.HUMANLESS_IDENTITY_ID!);
const saved = sessions.some(s => s.origin === "https://portal.example.org");
console.log(saved ? "Check saved session" : "Ask owner to connect");
```

The portal may have revoked an existing session. Verify the signed-in state before doing work. [Session handling](https://usehumanless.com/docs/saved-logins) · [Owner approval](https://usehumanless.com/docs/approvals)

## Playwright example (your app on localhost)

```ts
import { test, expect } from "@playwright/test";
import { Humanless, withIdentity } from "humanless";

const hl = new Humanless({ apiKey: process.env.HUMANLESS_API_KEY! });

test("sign up with an email code", async ({ page }) => {
  await withIdentity(hl, { channels: ["email"] }, async (id) => {
    await page.goto("http://localhost:3000/signup");
    await page.getByLabel("Email").fill(id.email!);
    const since = Date.now(); // just before the app sends the code
    await page.getByRole("button", { name: "Send code" }).click();
    const { code } = await hl.waitForCode({ identityId: id.identity_id, since });
    await page.getByLabel("Code").fill(code);
    await expect(page.getByText("Welcome")).toBeVisible();
  }); // the identity is deleted here, pass or fail
});
```

Prefer a fixture? `npm i -D @usehumanless/playwright` gives every test an auto-deleted `identity`.

## API

| Method | What it does |
| --- | --- |
| `new Humanless({ apiKey, baseUrl?, fetch? })` | Client. `baseUrl` defaults to `HUMANLESS_BASE_URL` or `https://api.usehumanless.com`. |
| `createIdentity({ channels?, domain?, ttl_seconds? })` | `POST /v1/identities`. `channels` defaults to `["email"]`; add `"totp"` for 2FA. Lifetime defaults to 1 hour. |
| `waitForCode({ identityId, since?, timeout?, channel?, signal? })` | Next message with an OTP `code`. Long-polls (push-based); re-polls on 408 until `timeout` (default 60 s). |
| `waitForLink(...)` | Next message with a magic-link `url`. |
| `waitForMessage(...)` | Next message of any `type` (`otp`, `magic_link`, `raw`). Read `raw_snippet` when nothing was parsed. |
| `getTotp(identityId)` | `{ code, seconds_remaining }` for the identity's TOTP secret (30 s period). |
| `getIdentity(identityId)` / `deleteIdentity(identityId)` | Read / delete (idempotent). |
| `withIdentity(hl, opts, fn)` | Create, run `fn`, always delete. |
| `listIdentities({ status?, limit?, cursor? })` | `GET /v1/identities`: the identities this key can use, newest first. |
| `createKey({ agent_name?, scope?, identity_ids?, permissions?, expires_at? })` / `listKeys()` / `revokeKey(id)` | Scoped keys for agents: limit a key to specific identities and to `read` + `totp`. Needs your full account key. The new `key` is shown once. |
| `audit({ identityId?, action?, since?, until?, limit?, cursor? })` | `GET /v1/audit`: who read which code, when, over REST/MCP/dashboard. Codes and bodies are never logged. |
| `identity(id).logins.save(origin, { username?, password?, notes? })` / `.generatePassword(origin)` / `.get(origin)` / `.list()` / `.delete(origin)` | Saved logins: the username and password an identity uses on a site. `generatePassword` stores a strong password and returns it once. `get` returns the password and needs the `secrets` permission. |
| `identity(id).sessions.save(origin, await context.storageState())` / `.load(origin)` / `.get(origin)` / `.list()` / `.delete(origin)` | Saved browser sessions (Playwright `storageState`, at most 512 KB). `load` returns the state or `null`, for `browser.newContext({ storageState })`; it needs the `secrets` permission. Saved logins and sessions end with their identity. |
| `passkeys(identityId).register(options, origin)` / `.assert(options, origin, { credentialId? })` / `.list()` / `.delete(passkeyId)` | Passkeys (WebAuthn) for accounts you own or are authorized to use: Humanless is the authenticator and keeps the private key. `options` is what the page passes to `navigator.credentials.create/get` (JSON form), `origin` the page origin; `.response` is what the page gets back. Same as `registerPasskey` / `assertPasskey` / `listPasskeys` / `deletePasskey`. |

Errors throw `HumanlessError` with `status`, `code` (for example `unauthorized`, `credits_exhausted`, `rate_limited`, `identity_ended`), `retryAfterSeconds` and `details`. `err.isForbidden` is true when the key lacks a permission (`details.required_permission`); don't retry with the same key. A wait that runs out of time throws `HumanlessTimeoutError` (status 408).

Pass `since` (Unix ms, taken just before you trigger the send) so the wait is race-free and repeatable.

## Webhooks

Team and Scale plans can get a signed HTTPS request when a code arrives, an identity is created or deleted, or a code
needs the owner's approval. Verify each request with the endpoint's signing secret (shown once when you add it). Pass
the raw body, not a re-serialized object:

```ts
import express from "express";
import { verifyWebhook, WebhookVerificationError } from "humanless";

app.post("/humanless", express.raw({ type: "application/json" }), (req, res) => {
  try {
    const event = verifyWebhook(req.body, req.get("Humanless-Signature"), process.env.HUMANLESS_WEBHOOK_SECRET!);
    if (event.type === "message.received") console.log(event.data.code);
    res.sendStatus(200);
  } catch (e) {
    if (e instanceof WebhookVerificationError) return res.status(400).send(e.reason);
    throw e;
  }
});
```

`verifyWebhook` is synchronous and has no dependencies, so it works the same in Node, Deno, Bun and edge runtimes.
Retries reuse the event `id`: use it to de-duplicate. Docs: https://usehumanless.com/docs/webhooks?utm_source=npm-humanless&utm_medium=readme

## Human approval

Identities created with `require_approval: true` hold every code and link until the account owner approves it in the
dashboard (or from Slack). The wait methods keep waiting through it:

```ts
const id = await hl.createIdentity({ require_approval: true });
const { code } = await hl.waitForCode({
  identityId: id.identity_id,
  timeout: 600,
  onApprovalPending: (p) => console.log(`Waiting for the owner: ${p.approval.review_url}`),
});
```

A denial throws `HumanlessError` with code `approval_denied`; a request nobody answers within 10 minutes throws
`approval_expired`. Docs: https://usehumanless.com/docs/approvals?utm_source=npm-humanless&utm_medium=readme

## CLI

Every command prints one line of JSON (or one bare value with `--field`), so agents and shell scripts can use it cheaply.

```bash
npx humanless init                 # set up MCP + key + skill (asks before touching files in ~)
npx humanless doctor               # auth check, then create + delete one email identity
ID=$(npx humanless create --channels email,totp --field identity_id)
SINCE=$(date +%s)   # take before submitting the form (Unix seconds or ms both work)
npx humanless wait "$ID" --since "$SINCE" --type code --field code   # exit 3 on timeout
npx humanless totp "$ID" --field code   # waits for a fresh code if <= 3 s remain
npx humanless delete "$ID"
```

`--since` accepts `now`, Unix ms or seconds, or a relative value like `-30s`. Errors go to stderr as JSON with a `hint` field that says what to do next. Exit codes: 0 ok, 1 API error, 2 usage, 3 timeout.

## Local development: `npx humanless dev`

A local mail catcher with the same API as Humanless, so you can use Humanless from day one without an account or network, and run the same tests against the real service in CI.

```bash
npx humanless dev
#   Inbox  http://localhost:4010        (web view of every caught email)
#   API    http://localhost:4010/v1     (any API key works locally)
#   SMTP   localhost:2525               (no TLS, any AUTH; mail to any address is accepted)
```

1. **Point your app's SMTP at `localhost:2525`** (for example `SMTP_HOST=localhost SMTP_PORT=2525`, no TLS, no credentials needed; any user/password is accepted if your mailer insists).
2. **Point the SDK at the catcher** with two environment variables. Your test code does not change:

```bash
export HUMANLESS_BASE_URL=http://localhost:4010
export HUMANLESS_API_KEY=hl_dev_local   # any value works locally; hl_dev_ keeps it obviously fake
```

```ts
const hl = new Humanless({ apiKey: process.env.HUMANLESS_API_KEY! }); // reads HUMANLESS_BASE_URL
const id = await hl.createIdentity();          // { email: "hl-k3j9x2m1qa@humanless.local", ... }
// ...your app sends its verification email to id.email over SMTP...
const { code } = await hl.waitForCode({ identityId: id.identity_id, since });
```

In CI, leave `HUMANLESS_BASE_URL` unset and set `HUMANLESS_API_KEY` to a real `hl_live_` key: the same test hits api.usehumanless.com. The Python SDK (`HUMANLESS_BASE_URL`), the CLI and `@usehumanless/playwright` honour the same variables.

What it covers: `POST/GET /v1/identities`, `GET/DELETE /v1/identities/:id`, `GET /v1/identities/:id/wait` (long-poll with `408` rounds, `since`, and the SSE variant) and `GET /v1/identities/:id/totp`, with the same status codes and JSON shapes. Codes and magic links are extracted by the same parser the hosted API uses. Email and TOTP only: there are no phone numbers locally (`channels: ["sms"]` answers `400 sms_not_available_locally`), and API keys, the audit log and imported authenticators answer `501 not_available_locally`. Everything is kept in memory until you stop it.

Options: `--port 4010`, `--smtp-port 2525`, `--domain humanless.local` (addresses for new identities; mail to any domain is accepted), `--host 0.0.0.0` (reach it from Docker containers; default is localhost only), `-q` (don't log each email). `HUMANLESS_DEV_PORT` and `HUMANLESS_DEV_SMTP_PORT` work too.

## MCP (for agents driving a browser)

Remote MCP server: `https://api.usehumanless.com/mcp` (streamable HTTP, `Authorization: Bearer $HUMANLESS_API_KEY`). Tools: `create_verification_identity`, `wait_for_verification_code`, `get_totp_code`, `delete_verification_identity`.

```bash
claude mcp add --transport http humanless https://api.usehumanless.com/mcp --header "Authorization: Bearer $HUMANLESS_API_KEY"
```

`npx humanless init` writes the equivalent config for Cursor (`.cursor/mcp.json`), VS Code (`.vscode/mcp.json`, prompts for the key), Codex (`~/.codex/config.toml`) and Windsurf. Configs reference the environment variable; the key itself is only written to `.env`, which is added to `.gitignore`.

Email, TOTP and dedicated receive-only US SMS numbers ($5/number/30 days + $0.10/SMS PAYG, or Builder $49/month) are live today. You can also forward SMS from a number you own.

## How it compares

Humanless focuses on the verification step: parsed OTP codes and magic links from one wait call, TOTP (including importing an existing authenticator), and dedicated US SMS numbers. It's free for 25 email/TOTP identities a month.

- Need sending, email previews or deliverability? MailSlurp or Mailosaur fit better. See [Humanless vs MailSlurp](https://usehumanless.com/compare/mailslurp-alternative?utm_source=npm-humanless&utm_medium=readme) and [Humanless vs Mailosaur](https://usehumanless.com/compare/mailosaur-alternative?utm_source=npm-humanless&utm_medium=readme).
- Only capturing your own app's mail locally? Mailpit is free (or run `npx humanless dev`).
- All tools side by side: https://usehumanless.com/compare/email-testing-tools?utm_source=npm-humanless&utm_medium=readme

Docs: https://usehumanless.com/docs?utm_source=npm-humanless&utm_medium=readme · LLM-readable docs: https://usehumanless.com/llms.txt · License: MIT
