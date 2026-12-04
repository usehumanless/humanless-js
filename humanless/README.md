# humanless

**Humanless is a verification inbox API for E2E tests and AI agents: it gives each test a disposable email inbox (and TOTP secret) and returns the parsed OTP code or magic link the moment it arrives.**

> Use Humanless only for apps you own or are authorized to test. Never use it to bypass verification on third-party services or to create accounts in bulk.

Zero dependencies. Node 18+, Deno, Bun and browsers (anything with `fetch`). Includes the `humanless` CLI.

```bash
npm i -D humanless
npx humanless init      # MCP config for Claude Code, Cursor, VS Code, Codex, Windsurf + .env + agent skill
```

Get an API key at https://api.usehumanless.com/app (credits from $20, no subscription) and set `HUMANLESS_API_KEY`.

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

Errors throw `HumanlessError` with `status`, `code` (for example `unauthorized`, `credits_exhausted`, `rate_limited`, `identity_ended`), `retryAfterSeconds` and `details`. `err.isForbidden` is true when the key lacks a permission (`details.required_permission`); don't retry with the same key. A wait that runs out of time throws `HumanlessTimeoutError` (status 408).

Pass `since` (Unix ms, taken just before you trigger the send) so the wait is race-free and repeatable.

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

## MCP (for agents driving a browser)

Remote MCP server: `https://api.usehumanless.com/mcp` (streamable HTTP, `Authorization: Bearer $HUMANLESS_API_KEY`). Tools: `create_verification_identity`, `wait_for_verification_code`, `get_totp_code`, `delete_verification_identity`.

```bash
claude mcp add --transport http humanless https://api.usehumanless.com/mcp --header "Authorization: Bearer $HUMANLESS_API_KEY"
```

`npx humanless init` writes the equivalent config for Cursor (`.cursor/mcp.json`), VS Code (`.vscode/mcp.json`, prompts for the key), Codex (`~/.codex/config.toml`) and Windsurf. Configs reference the environment variable; the key itself is only written to `.env`, which is added to `.gitignore`.

SMS (dedicated US numbers) is coming soon; email and TOTP work today.

Docs: https://usehumanless.com/docs · LLM-readable docs: https://usehumanless.com/llms.txt · License: MIT
