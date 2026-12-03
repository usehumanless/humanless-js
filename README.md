# Humanless for JavaScript and TypeScript

[![npm: humanless](https://img.shields.io/npm/v/humanless?label=humanless)](https://www.npmjs.com/package/humanless)
[![npm: @usehumanless/playwright](https://img.shields.io/npm/v/@usehumanless/playwright?label=%40usehumanless%2Fplaywright)](https://www.npmjs.com/package/@usehumanless/playwright)
[![CI](https://github.com/usehumanless/humanless-js/actions/workflows/ci.yml/badge.svg)](https://github.com/usehumanless/humanless-js/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Humanless](https://usehumanless.com) is a verification inbox API for E2E tests and AI agents. Each test gets a disposable email inbox (and, if you want, a TOTP secret). Humanless returns the parsed OTP code or magic link as soon as the message arrives. The wait is push-based, so there are no sleep loops.

> **Use policy.** Use Humanless only for apps you own or are authorized to test. Never use it to bypass verification on third-party services or to create accounts in bulk. See the [Terms](https://usehumanless.com/terms).

| Package | What it is |
| --- | --- |
| [`humanless`](humanless/) | Zero-dependency TypeScript SDK (Node 18+, Deno, Bun, browsers) and the `npx humanless` CLI (`init`, `doctor`, `create`, `wait`, `totp`, `delete`) |
| [`@usehumanless/playwright`](playwright/) | Playwright fixture: every test gets an auto-deleted `identity` with `waitForCode`, `waitForLink` and `totp()` |

Python? `pip install humanless`, see [usehumanless/humanless-python](https://github.com/usehumanless/humanless-python).

## Install

```bash
npm i -D humanless                    # SDK + CLI
npm i -D @usehumanless/playwright     # optional Playwright fixture
```

Get an API key (`hl_live_...`) at https://api.usehumanless.com/app and set it as `HUMANLESS_API_KEY`. Identities are paid from prepaid credits (from $20, no subscription) or covered by a Builder/Pro plan. See [pricing](https://usehumanless.com/pricing.md).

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
```

### CLI and MCP

```bash
npx humanless init     # MCP config for Claude Code, Cursor, VS Code, Codex, Windsurf + .env + agent skill
npx humanless doctor   # checks the key, then creates and deletes one email identity
```

Agents that drive a browser can use the remote MCP server at `https://api.usehumanless.com/mcp`. See [usehumanless/mcp](https://github.com/usehumanless/mcp) and the [MCP docs](https://usehumanless.com/docs/mcp).

Email and TOTP work today. SMS (dedicated receive-only US numbers) is coming soon.

## Develop

```bash
npm ci
npm run check   # build, typecheck, unit tests (vitest + Playwright, mocked API, no network), npm pack --dry-run
```

To release, bump `version` in the package's `package.json` and in `humanless/src/version.ts` (a test checks that they match), run `npm run check`, then publish `humanless` before `@usehumanless/playwright`, which depends on it.

## Links

- Docs: https://usehumanless.com/docs
- SDK reference: https://usehumanless.com/docs/sdk
- Playwright guide: https://usehumanless.com/docs/playwright
- LLM-readable docs: https://usehumanless.com/llms.txt
- Agent skill: [usehumanless/skills](https://github.com/usehumanless/skills)
- Support: hello@usehumanless.com

MIT licensed. Built by Ninety Nine Oranges.
