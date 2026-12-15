# Humanless for JavaScript and TypeScript

[![npm: humanless](https://img.shields.io/npm/v/humanless?label=humanless)](https://www.npmjs.com/package/humanless)
[![npm: @usehumanless/playwright](https://img.shields.io/npm/v/@usehumanless/playwright?label=%40usehumanless%2Fplaywright)](https://www.npmjs.com/package/@usehumanless/playwright)
[![CI](https://github.com/usehumanless/humanless-js/actions/workflows/ci.yml/badge.svg)](https://github.com/usehumanless/humanless-js/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Humanless](https://usehumanless.com/?utm_source=gh-humanless-js&utm_medium=readme) gets your agents past 2FA on your accounts, on any site: give an agent its own authenticator (TOTP), inbox and forwarded SMS for the logins it uses. It also gives each E2E test a disposable email inbox (and, if you want, a TOTP secret). Humanless returns the parsed OTP code or magic link as soon as the message arrives. The wait is push-based, so there are no sleep loops.

> **Use policy.** Use Humanless only for accounts you own or are authorized to use. Never use it on accounts that aren't yours, to get around a site's verification, or to create accounts in bulk. See the [Terms](https://usehumanless.com/terms).

| Package | What it is |
| --- | --- |
| [`humanless`](humanless/) | Zero-dependency TypeScript SDK (Node 18+, Deno, Bun, browsers) and the `npx humanless` CLI (`init`, `doctor`, `create`, `wait`, `totp`, `delete`, `dev`) |
| [`@usehumanless/playwright`](playwright/) | Zero-config Playwright fixture: every test gets an auto-deleted `inbox` with `inbox.email`, `await inbox.code()`, `await inbox.link()` and TOTP helpers |

Python? `pip install humanless`, see [usehumanless/humanless-python](https://github.com/usehumanless/humanless-python).

## Install

```bash
npm i -D humanless                    # SDK + CLI
npm i -D @usehumanless/playwright     # optional Playwright fixture
```

Get an API key (`hl_live_...`) at https://app.usehumanless.com/?utm_source=gh-humanless-js&utm_medium=readme and set it as `HUMANLESS_API_KEY`. Pay as you go from prepaid credits ($0.06 per identity, $0.75 per 1,000 emails, top-ups from $10) or a Starter / Team / Scale plan from $17/month. See [pricing](https://usehumanless.com/pricing.md).

## Quickstart

### SDK

```ts
import { Humanless, withIdentity } from "humanless";

const hl = new Humanless({ apiKey: process.env.HUMANLESS_API_KEY! });

await withIdentity(hl, { channels: ["email"] }, async (id) => {
  const since = Date.now(); // just before your app sends the code
  // ...type id.email into your app's sign-up form and submit it...
  const { code } = await hl.waitForCode({ identityId: id.identity_id, since });
  // ...enter the code in your app...
}); // the identity is deleted here, pass or fail
```

### Playwright fixture

Zero config: set `HUMANLESS_API_KEY` and swap the import.

```ts
import { test, expect } from "@usehumanless/playwright";

test("signup", async ({ page, inbox }) => {
  await page.goto("http://localhost:3000/signup");
  await page.fill("#email", inbox.email);
  await page.click("text=Send code");
  await page.fill("#code", await inbox.code());
  await expect(page.getByText("Welcome")).toBeVisible();
}); // the inbox is deleted here, pass or fail
```

Already extending `test`? `base.extend(humanlessFixtures)` or `mergeTests(yourTest, test)`. See [playwright/README.md](playwright/README.md).

### CLI and MCP

```bash
npx humanless init     # MCP config for Claude Code, Cursor, VS Code, Codex, Windsurf + .env + agent skill
npx humanless doctor   # checks the key, then creates and deletes one email identity
```

Agents that drive a browser can use the remote MCP server at `https://api.usehumanless.com/mcp`. See [usehumanless/mcp](https://github.com/usehumanless/mcp) and the [MCP docs](https://usehumanless.com/docs/mcp?utm_source=gh-humanless-js&utm_medium=readme).

Email, TOTP (including imported authenticators) and dedicated US SMS numbers ($5/number/30 days + $0.10/SMS, or Builder $49/month) all work today.

### Local development

`npx humanless dev` starts a local mail catcher with the same API (SMTP on `localhost:2525`, API and inbox page on `http://localhost:4010`; email and TOTP). Point your app's SMTP at `localhost:2525`, set `HUMANLESS_BASE_URL=http://localhost:4010` and any `HUMANLESS_API_KEY` (for example `hl_dev_local`), and your tests run locally without an account. In CI, leave `HUMANLESS_BASE_URL` unset and use a real key: the same tests hit the hosted API. See [humanless/README.md](humanless/README.md#local-development-npx-humanless-dev).

## Develop

```bash
npm ci
npm run check   # build, typecheck, unit tests (vitest + Playwright, mocked API, no network), npm pack --dry-run
```

To release, bump `version` in the package's `package.json` and in `humanless/src/version.ts` (a test checks that they match), run `npm run check`, then publish `humanless` before `@usehumanless/playwright`, which depends on it.

## Links

- Docs: https://usehumanless.com/docs?utm_source=gh-humanless-js&utm_medium=readme
- SDK reference: https://usehumanless.com/docs/sdk?utm_source=gh-humanless-js&utm_medium=readme
- Playwright guide: https://usehumanless.com/docs/playwright?utm_source=gh-humanless-js&utm_medium=readme
- LLM-readable docs: https://usehumanless.com/llms.txt
- Agent skill: [usehumanless/skills](https://github.com/usehumanless/skills)
- Support: hello@usehumanless.com

MIT licensed. Built by Ninety Nine Oranges.
