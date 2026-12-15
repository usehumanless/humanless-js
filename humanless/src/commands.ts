/**
 * `npx humanless` command implementations. Everything external (argv, env, cwd, home, fetch, prompts,
 * output) comes in through `CliIO`, so the whole CLI is testable without a network or a terminal.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { dirname, delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Humanless, HumanlessError, type Identity, type IdentityChannel, type WaitChannel } from "./index.js";
import {
  ALL_CLIENTS,
  CLIENT_NAMES,
  DASHBOARD_URL,
  DOCS_URL,
  KEY_ENV,
  KEY_PREFIX,
  MCP_URL,
  USE_POLICY,
  claudeAddCommand,
  claudeMcpEntry,
  cursorEntry,
  detectClients,
  ensureGitignore,
  maskKey,
  mergeAgentsMd,
  mergeCodexToml,
  mergeServerJson,
  readEnvKey,
  upsertEnv,
  vscodeEntry,
  vscodeInput,
  windsurfEntry,
  type ClientId,
  type MergeResult,
} from "./setup.js";
import { VERSION } from "./version.js";

export interface CliIO {
  argv: string[];
  env: Record<string, string | undefined>;
  cwd: string;
  home: string;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  /** True when we may ask the user questions. */
  interactive: boolean;
  prompt: (question: string, opts?: { secret?: boolean }) => Promise<string>;
  fetch?: typeof fetch;
  onPath?: (bin: string) => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** `humanless dev` runs until this resolves. Default: SIGINT / SIGTERM. */
  untilStopped?: () => Promise<void>;
}

/** Exit codes: 0 ok, 1 API/other error, 2 usage error, 3 wait timed out. */
export const EXIT = { ok: 0, error: 1, usage: 2, timeout: 3 } as const;

/** What to do next, per error code (same guidance the Humanless MCP server gives agents). */
export const HINTS: Record<string, string> = {
  unauthorized: `Set ${KEY_ENV} to a valid key (hl_live_...). Create one at ${DASHBOARD_URL}.`,
  payment_required:
    "SMS identities aren't available on this account (SMS numbers may still be coming soon: see error.details.sms_waitlist_url). Retry with channels [\"email\"] or [\"totp\"], or ask the account owner.",
  plan_limit:
    "The plan's limit on identities active at the same time is reached. Run `humanless delete <id>` on identities you have finished with, then retry; otherwise stop and tell the user the plan can be upgraded at error.details.upgrade_url.",
  email_quota_exceeded:
    "The plan's included emails are used up and credits can't pay for more. Existing identities keep receiving mail, but no new identity can be created: reuse an existing identity, or stop and tell the user to top up credits or upgrade at error.details.billing_url.",
  plan_upgrade_required:
    "This feature is part of the Team and Scale plans. Do not retry: tell the user it needs an upgrade at error.details.upgrade_url.",
  credits_exhausted:
    "This account has no credits left to pay for new identities. Do not retry: ask the account owner to top up credits (from $10, one-off) or subscribe at error.details.billing_url. Existing identities keep working.",
  sms_quota_exceeded:
    "This account's SMS quota is used up and its credits can't pay for more SMS. Do not retry SMS: use channels [\"email\"] or [\"totp\"], or ask the account owner to top up credits (error.details.billing_url). Existing SMS identities keep receiving messages.",
  not_found: "Check the identity_id (it must come from `humanless create` / the API with the same API key).",
  identity_ended: "This identity was deleted or expired. Run `humanless create` to get a new one.",
  channel_not_enabled: 'This identity does not have that channel. Use --channel any, or create a new identity that includes it.',
  rate_limited: "Too many requests. Wait for the retry-after period, then try again.",
  sms_limit_reached: "Daily SMS identity limit reached. Use an email identity, or try again tomorrow.",
  phone_pool_exhausted: "No phone numbers are free right now. Retry later or use an email identity.",
  all_numbers_busy:
    "Every one of this account's dedicated SMS numbers is held by an active identity. Delete identities you have finished with (or wait for them to expire), then retry; or ask the account owner to upgrade for more numbers.",
  numbers_provisioning:
    "This account's dedicated SMS numbers are still being set up (just after an upgrade). Wait for the retry-after period, then retry; or use an email identity meanwhile.",
  email_domain_not_configured: "The server operator has not configured an email domain. Retrying will not help.",
  invalid_domain: "Omit --domain to use the default domain, or pass a verified domain on this account.",
  invalid_request: "Fix the arguments and try again.",
  sms_not_available_locally: "The local catcher (`humanless dev`) is email + TOTP only. Use --channels email or --channels totp.",
  not_available_locally:
    "This feature is not part of the local catcher (`humanless dev`). Run it against api.usehumanless.com (unset HUMANLESS_BASE_URL and use a real hl_live_ key).",
  timeout: "Nothing arrived before the deadline. Check the app actually sent to this address, then run `humanless wait` again (with the same --since).",
};

const HELP = `humanless ${VERSION} - 2FA and verification codes for your agents and tests, on accounts you own or are authorized to use

Usage: npx humanless <command> [options]

Setup
  init                 Configure MCP for Claude Code, Cursor, VS Code, Codex and Windsurf,
                       save ${KEY_ENV} to .env, install the agent skill, update AGENTS.md
    --key <hl_live_...>  API key (default: $${KEY_ENV}, then .env, then prompt)
    --clients <list>     Comma list of: ${ALL_CLIENTS.join(", ")} (default: auto-detect)
    -y, --yes            Do not ask: also write home-directory configs (Codex, Windsurf) and AGENTS.md
    --dry-run            Show what would change; write nothing
    --no-env --no-skill --no-agents --no-verify
  doctor               Check the key and the API: auth check, then create + delete one email identity
    --no-create          Only the auth check (uses no credits)

Identities (output is one line of JSON; --field <name> prints one bare value)
  create               --channels email[,totp]  --ttl <seconds>  --domain <domain>
  wait <identity_id>   --since <now|unix-ms|-30s>  --timeout <s, default 60>
                       --channel any|email|sms  --type any|code|link (default any)
  totp <identity_id>   Current TOTP code; waits for a fresh window if <= 3 s remain (--no-fresh to skip)
  delete <identity_id> Idempotent

Local development (no account, no network)
  dev                  Local mail catcher with the same API: SMTP on localhost:2525, API + inbox on
                       http://localhost:4010. Point your app's SMTP there and set
                       HUMANLESS_BASE_URL=http://localhost:4010 (any key, e.g. hl_dev_local). Email + TOTP.
    --port <n>           HTTP port (default 4010, env HUMANLESS_DEV_PORT)
    --smtp-port <n>      SMTP port (default 2525, env HUMANLESS_DEV_SMTP_PORT)
    --host <addr>        Bind address (default localhost only; 0.0.0.0 to reach it from Docker)
    --domain <domain>    Domain for new addresses (default humanless.local)

Exit codes: 0 ok, 1 API error (JSON on stderr, with a hint), 2 usage, 3 wait timed out.
Env: ${KEY_ENV} (required), HUMANLESS_BASE_URL (optional).

${USE_POLICY}
Docs: ${DOCS_URL}  MCP: ${MCP_URL}
`;

class UsageError extends Error {}

/** Recommended key prefix for the local catcher (`humanless dev`), which accepts any key. */
const DEV_KEY_PREFIX = "hl_dev_";

const json = (v: unknown) => JSON.stringify(v);

export async function run(io: CliIO): Promise<number> {
  const [cmd, ...rest] = io.argv;
  try {
    switch (cmd) {
      case undefined:
      case "help":
      case "-h":
      case "--help":
        io.stdout(HELP);
        return EXIT.ok;
      case "-v":
      case "--version":
      case "version":
        io.stdout(`${VERSION}\n`);
        return EXIT.ok;
      case "init":
        return await cmdInit(io, rest);
      case "doctor":
        return await cmdDoctor(io, rest);
      case "create":
        return await cmdCreate(io, rest);
      case "wait":
        return await cmdWait(io, rest);
      case "totp":
        return await cmdTotp(io, rest);
      case "delete":
        return await cmdDelete(io, rest);
      case "dev":
        return await cmdDev(io, rest);
      default:
        throw new UsageError(`Unknown command "${cmd}". Run \`npx humanless --help\`.`);
    }
  } catch (e) {
    return reportError(io, e);
  }
}

function reportError(io: CliIO, e: unknown): number {
  if (e instanceof UsageError || (e instanceof TypeError && (e as { code?: string }).code?.startsWith("ERR_PARSE_ARGS"))) {
    io.stderr(`error: ${(e as Error).message}\n`);
    return EXIT.usage;
  }
  if (e instanceof HumanlessError) {
    const out = {
      error: {
        status: e.status,
        code: e.code,
        message: e.message.replace(new RegExp(`^${e.code}: `), ""),
        retry_after_seconds: e.retryAfterSeconds ?? null,
        ...(e.details ? { details: e.details } : {}),
        ...(HINTS[e.code] ? { hint: HINTS[e.code] } : {}),
      },
    };
    io.stderr(json(out) + "\n");
    return e.status === 408 ? EXIT.timeout : EXIT.error;
  }
  const msg = e instanceof Error ? e.message : String(e);
  io.stderr(json({ error: { code: "client_error", message: msg } }) + "\n");
  return EXIT.error;
}

function parse<T extends Record<string, { type: "string" | "boolean"; short?: string }>>(
  args: string[],
  options: T,
) {
  // Let `--since -30s` work: parseArgs would otherwise read "-30s" as short flags.
  args = args.flatMap((a, i) => (i > 0 && args[i - 1] === "--since" && a.startsWith("-") ? [] : a === "--since" && args[i + 1]?.startsWith("-") ? [`--since=${args[i + 1]}`] : [a]));
  return parseArgs({ args, options: { ...options, field: { type: "string" } }, allowPositionals: true, strict: true });
}

function client(io: CliIO): Humanless {
  const apiKey = io.env[KEY_ENV] ?? readEnvKey(readText(join(io.cwd, ".env")));
  if (!apiKey) {
    throw new UsageError(`${KEY_ENV} is not set. Run \`npx humanless init\`, or get a key at ${DASHBOARD_URL}.`);
  }
  return new Humanless({ apiKey, baseUrl: io.env.HUMANLESS_BASE_URL, fetch: io.fetch });
}

function emit(io: CliIO, value: object, field: string | undefined): void {
  if (field === undefined) {
    io.stdout(json(value) + "\n");
    return;
  }
  const v = (value as Record<string, unknown>)[field];
  if (v === undefined) throw new UsageError(`--field ${field}: no such field (have: ${Object.keys(value).join(", ")})`);
  io.stdout((v === null ? "" : typeof v === "object" ? json(v) : String(v)) + "\n");
}

function oneId(positionals: string[], cmd: string): string {
  if (positionals.length !== 1) throw new UsageError(`Usage: humanless ${cmd} <identity_id>`);
  return positionals[0]!;
}

const CHANNELS: IdentityChannel[] = ["email", "sms", "totp"];

async function cmdCreate(io: CliIO, args: string[]): Promise<number> {
  const { values, positionals } = parse(args, {
    channels: { type: "string" },
    ttl: { type: "string" },
    domain: { type: "string" },
  });
  if (positionals.length) throw new UsageError("Usage: humanless create [--channels email,totp] [--ttl s] [--domain d]");
  const channels = (values.channels ?? "email").split(",").map((s) => s.trim()).filter(Boolean) as IdentityChannel[];
  const bad = channels.filter((c) => !CHANNELS.includes(c));
  if (!channels.length || bad.length) throw new UsageError(`--channels must be a comma list of ${CHANNELS.join(", ")}`);
  let ttl: number | undefined;
  if (values.ttl !== undefined) {
    ttl = Number(values.ttl);
    if (!Number.isInteger(ttl) || ttl <= 0) throw new UsageError("--ttl must be a positive whole number of seconds");
  }
  const idn = await client(io).createIdentity({
    channels,
    ...(values.domain ? { domain: values.domain } : {}),
    ...(ttl !== undefined ? { ttl_seconds: ttl } : {}),
  });
  emit(io, idn, values.field);
  return EXIT.ok;
}

/** `now`, a Unix-ms timestamp, a Unix-seconds timestamp, or a relative `-30s` / `-2m`. */
export function parseSince(v: string, now: number): number {
  if (v === "now") return now;
  const rel = /^-(\d+(?:\.\d+)?)(ms|s|m)?$/.exec(v);
  if (rel) {
    const n = Number(rel[1]);
    const mult = rel[2] === "ms" ? 1 : rel[2] === "m" ? 60_000 : 1000;
    return Math.floor(now - n * mult);
  }
  if (/^\d+$/.test(v)) {
    const n = Number(v);
    return n < 1e11 ? n * 1000 : n; // seconds (e.g. `date +%s`) or milliseconds
  }
  throw new UsageError("--since must be now, a Unix timestamp (ms or s), or relative like -30s");
}

async function cmdWait(io: CliIO, args: string[]): Promise<number> {
  const { values, positionals } = parse(args, {
    since: { type: "string" },
    timeout: { type: "string" },
    channel: { type: "string" },
    type: { type: "string" },
  });
  const identityId = oneId(positionals, "wait");
  const timeout = Number(values.timeout ?? "60");
  if (!Number.isFinite(timeout) || timeout <= 0) throw new UsageError("--timeout must be a positive number of seconds");
  const channel = (values.channel ?? "any") as WaitChannel;
  if (!["any", "email", "sms"].includes(channel)) throw new UsageError("--channel must be any, email or sms");
  const type = values.type ?? "any";
  if (!["any", "code", "link"].includes(type)) throw new UsageError("--type must be any, code or link");
  const now = (io.now ?? Date.now)();
  const since = values.since !== undefined ? parseSince(values.since, now) : undefined;
  const hl = client(io);
  const opts = { identityId, timeout, channel, ...(since !== undefined ? { since } : {}) };
  const msg =
    type === "code" ? await hl.waitForCode(opts) : type === "link" ? await hl.waitForLink(opts) : await hl.waitForMessage(opts);
  emit(io, msg, values.field);
  return EXIT.ok;
}

async function cmdTotp(io: CliIO, args: string[]): Promise<number> {
  const { values, positionals } = parse(args, { "no-fresh": { type: "boolean" } });
  const identityId = oneId(positionals, "totp");
  const hl = client(io);
  let t = await hl.getTotp(identityId);
  if (!values["no-fresh"] && t.seconds_remaining <= 3) {
    await (io.sleep ?? defaultSleep)(t.seconds_remaining * 1000 + 250);
    t = await hl.getTotp(identityId);
  }
  emit(io, t, values.field);
  return EXIT.ok;
}

async function cmdDelete(io: CliIO, args: string[]): Promise<number> {
  const { values, positionals } = parse(args, {});
  const res = await client(io).deleteIdentity(oneId(positionals, "delete"));
  emit(io, res, values.field);
  return EXIT.ok;
}

const PROBE_ID = "00000000-0000-0000-0000-000000000000";

/** Auth check that creates nothing: an unknown identity is 404 for a valid key and 401 otherwise. */
async function checkAuth(hl: Humanless): Promise<{ ok: boolean; detail: string }> {
  try {
    await hl.getIdentity(PROBE_ID);
    return { ok: true, detail: "authenticated" };
  } catch (e) {
    if (e instanceof HumanlessError && e.status === 404) return { ok: true, detail: "authenticated" };
    if (e instanceof HumanlessError) return { ok: false, detail: `${e.status} ${e.message}` };
    return { ok: false, detail: `could not reach ${hl.baseUrl}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

async function cmdDoctor(io: CliIO, args: string[]): Promise<number> {
  const { values } = parse(args, { "no-create": { type: "boolean" } });
  const out = (ok: boolean, label: string, detail = "") => io.stdout(`${ok ? "ok  " : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}\n`);
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  out(nodeMajor >= 18, "Node.js >= 18", process.versions.node);
  const fromEnv = io.env[KEY_ENV];
  const fromDotenv = readEnvKey(readText(join(io.cwd, ".env")));
  const key = fromEnv ?? fromDotenv;
  if (!key) {
    out(false, KEY_ENV, `not set (env or ./.env). Run \`npx humanless init\` or get a key at ${DASHBOARD_URL}`);
    return EXIT.error;
  }
  out(key.startsWith(KEY_PREFIX) || key.startsWith(DEV_KEY_PREFIX), KEY_ENV, `${maskKey(key)} from ${fromEnv ? "environment" : ".env"}`);
  const hl = new Humanless({ apiKey: key, baseUrl: io.env.HUMANLESS_BASE_URL, fetch: io.fetch });
  const auth = await checkAuth(hl);
  out(auth.ok, `API ${hl.baseUrl}`, auth.detail);
  if (!auth.ok) return EXIT.error;
  if (values["no-create"]) return EXIT.ok;
  let idn: Identity | undefined;
  try {
    const t0 = (io.now ?? Date.now)();
    idn = await hl.createIdentity({ channels: ["email"], ttl_seconds: 300 });
    out(true, "create email identity", `${idn.email} (${(io.now ?? Date.now)() - t0} ms)`);
  } catch (e) {
    const he = e instanceof HumanlessError ? e : undefined;
    out(false, "create email identity", he ? `${he.message}${HINTS[he.code] ? ` (${HINTS[he.code]})` : ""}` : String(e));
    return EXIT.error;
  } finally {
    if (idn) {
      try {
        await hl.deleteIdentity(idn.identity_id);
        out(true, "delete identity", idn.identity_id);
      } catch (e) {
        out(false, "delete identity", e instanceof Error ? e.message : String(e));
      }
    }
  }
  io.stdout(`\nAll good. MCP endpoint: ${MCP_URL}\n`);
  return EXIT.ok;
}

// ---------------------------------------------------------------- dev

function portArg(v: string | undefined, fallback: number, flag: string): number {
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new UsageError(`${flag} must be a port number (0-65535)`);
  return n;
}

function waitForSignal(): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      process.off("SIGINT", done);
      process.off("SIGTERM", done);
      resolve();
    };
    process.on("SIGINT", done);
    process.on("SIGTERM", done);
  });
}

async function cmdDev(io: CliIO, args: string[]): Promise<number> {
  const { values, positionals } = parse(args, {
    port: { type: "string" },
    "smtp-port": { type: "string" },
    host: { type: "string" },
    domain: { type: "string" },
    quiet: { type: "boolean", short: "q" },
  });
  if (positionals.length) throw new UsageError("Usage: humanless dev [--port 4010] [--smtp-port 2525] [--host 127.0.0.1] [--domain humanless.local]");
  const port = portArg(values.port ?? io.env.HUMANLESS_DEV_PORT, 4010, "--port");
  const smtpPort = portArg(values["smtp-port"] ?? io.env.HUMANLESS_DEV_SMTP_PORT, 2525, "--smtp-port");
  const domain = values.domain?.trim().toLowerCase();
  if (domain !== undefined && !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(domain)) throw new UsageError("--domain must be a domain name like humanless.local");
  const { startDevServer } = await import("./dev/index.js");
  const say = (s = "") => io.stdout(s + "\n");
  let dev;
  try {
    dev = await startDevServer({
      port,
      smtpPort,
      host: values.host,
      domain,
      onMail: values.quiet
        ? undefined
        : (m) => {
            const got = m.code ? `code ${m.code}` : m.url ? `link ${m.url}` : "no code or link";
            const where = m.routed ? "" : " (no identity has this address; kept under All mail)";
            say(`mail  ${m.to.join(", ")}  "${m.subject ?? ""}"  ${got}${where}`);
          },
    });
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { port?: number };
    if (err.code === "EADDRINUSE") {
      io.stderr(`error: port ${err.port ?? ""} is already in use. Is \`humanless dev\` already running? Otherwise pick another with --port / --smtp-port.\n`);
      return EXIT.error;
    }
    throw e;
  }
  const smtpHost = new URL(dev.baseUrl).hostname;
  say(`humanless dev ${VERSION}: local mail catcher, same API as Humanless (email + TOTP)`);
  say();
  say(`  Inbox  ${dev.baseUrl}`);
  say(`  API    ${dev.baseUrl}/v1   (any API key works locally)`);
  say(`  SMTP   ${smtpHost}:${dev.smtpPort}   (no TLS, any AUTH; mail to any address is accepted)`);
  say(`  New addresses: <random>@${dev.store.domain}`);
  say();
  say("  Point your tests at it:");
  say(`    export HUMANLESS_BASE_URL=${dev.baseUrl}`);
  say("    export HUMANLESS_API_KEY=hl_dev_local");
  say("  Point your app's mailer at it:");
  say(`    SMTP_HOST=${smtpHost} SMTP_PORT=${dev.smtpPort}  (no TLS, no auth needed)`);
  say();
  say("  In CI, leave HUMANLESS_BASE_URL unset and use a real hl_live_ key: the same tests run against api.usehumanless.com.");
  say("  Mail is kept in memory until you stop this (Ctrl+C).");
  say();
  await (io.untilStopped ?? waitForSignal)();
  await dev.close();
  say("stopped");
  return EXIT.ok;
}

// ---------------------------------------------------------------- init

function readText(p: string): string | null {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function defaultOnPath(env: Record<string, string | undefined>) {
  return (bin: string): boolean => {
    const exts = process.platform === "win32" ? ["", ".cmd", ".exe", ".bat"] : [""];
    for (const dir of (env.PATH ?? "").split(delimiter)) {
      if (!dir) continue;
      for (const ext of exts) {
        try {
          if (statSync(join(dir, bin + ext)).isFile()) return true;
        } catch {
          /* not here */
        }
      }
    }
    return false;
  };
}

/** The bundled skill, shipped in the package at ./skill/SKILL.md (one level above dist/ and src/). */
export function bundledSkillPath(): string {
  return fileURLToPath(new URL("../skill/SKILL.md", import.meta.url));
}

interface Planned {
  path: string;
  label: string;
  result: MergeResult;
  /** Outside the project (home directory): needs confirmation or --yes. */
  home?: boolean;
  /** Optional project-wide change (AGENTS.md): needs confirmation or --yes. */
  ask?: string;
}

async function confirm(io: CliIO, yes: boolean, question: string): Promise<boolean> {
  if (yes) return true;
  if (!io.interactive) return false;
  const a = (await io.prompt(`${question} [y/N] `)).trim().toLowerCase();
  return a === "y" || a === "yes";
}

async function cmdInit(io: CliIO, args: string[]): Promise<number> {
  const { values, positionals } = parse(args, {
    key: { type: "string" },
    clients: { type: "string" },
    yes: { type: "boolean", short: "y" },
    "dry-run": { type: "boolean" },
    "no-env": { type: "boolean" },
    "no-skill": { type: "boolean" },
    "no-agents": { type: "boolean" },
    "no-verify": { type: "boolean" },
  });
  if (positionals.length) throw new UsageError("Usage: humanless init [options]");
  const yes = !!values.yes;
  const dry = !!values["dry-run"];
  const say = (s = "") => io.stdout(s + "\n");
  const rel = (p: string) => (p.startsWith(io.home + "/") ? "~" + p.slice(io.home.length) : p.startsWith(io.cwd + "/") ? p.slice(io.cwd.length + 1) : p);

  say(`Humanless setup (${io.cwd})`);
  say(USE_POLICY);
  say();

  // 1. API key
  const dotenvPath = join(io.cwd, ".env");
  const dotenv = readText(dotenvPath);
  let key = values.key?.trim();
  let keySource = key ? "--key" : "";
  if (!key && io.env[KEY_ENV]) [key, keySource] = [io.env[KEY_ENV]!.trim(), "environment"];
  if (!key && readEnvKey(dotenv)) [key, keySource] = [readEnvKey(dotenv)!, ".env"];
  if (!key && io.interactive && !yes) {
    say(`Get an API key at ${DASHBOARD_URL} (pay as you go from $10 of credits, or plans from $17/month).`);
    key = (await io.prompt(`Paste your API key (${KEY_PREFIX}...), or press Enter to skip: `, { secret: true })).trim() || undefined;
    if (key) keySource = "prompt";
  }
  if (key) {
    say(`API key: ${maskKey(key)} (from ${keySource})`);
    if (!key.startsWith(KEY_PREFIX) && !key.startsWith(DEV_KEY_PREFIX)) say(`  warning: Humanless keys start with ${KEY_PREFIX}; check you pasted the right value.`);
    if (!values["no-verify"] && !dry) {
      const auth = await checkAuth(new Humanless({ apiKey: key, baseUrl: io.env.HUMANLESS_BASE_URL, fetch: io.fetch }));
      say(auth.ok ? "  key verified against the API" : `  warning: key check failed (${auth.detail})`);
    }
  } else {
    say(`API key: not provided. Configs will still reference $${KEY_ENV}; get a key at ${DASHBOARD_URL}.`);
  }

  // 2. Clients
  let clients: ClientId[];
  if (values.clients) {
    clients = values.clients.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) as ClientId[];
    const bad = clients.filter((c) => !ALL_CLIENTS.includes(c));
    if (bad.length) throw new UsageError(`--clients: unknown ${bad.join(", ")} (use ${ALL_CLIENTS.join(", ")})`);
  } else {
    clients = detectClients({
      exists: (p) => existsSync(isAbsolute(p) ? p : join(io.cwd, p)),
      onPath: io.onPath ?? defaultOnPath(io.env),
      home: io.home,
      env: io.env,
    });
  }
  say(clients.length ? `Agents: ${clients.map((c) => CLIENT_NAMES[c]).join(", ")}` : "Agents: none detected (pass --clients claude,cursor,vscode,codex,windsurf)");
  say();

  // 3. Plan file changes
  const plan: Planned[] = [];
  const add = (path: string, label: string, fn: (existing: string | null) => MergeResult, extra: Partial<Planned> = {}) => {
    plan.push({ path, label, result: fn(readText(path)), ...extra });
  };
  if (clients.includes("claude")) {
    add(join(io.cwd, ".mcp.json"), "Claude Code project MCP server", (t) => mergeServerJson(t, "mcpServers", claudeMcpEntry(), ".mcp.json"));
    if (!values["no-skill"]) {
      const skill = readText(bundledSkillPath());
      if (skill) {
        add(join(io.cwd, ".claude/skills/humanless-verification/SKILL.md"), "Claude Code skill", (t) =>
          t === null ? { text: skill, status: "created" } : t === skill ? { text: t, status: "unchanged" } : { text: skill, status: "updated" },
        );
      }
    }
  }
  if (clients.includes("cursor"))
    add(join(io.cwd, ".cursor/mcp.json"), "Cursor MCP server", (t) => mergeServerJson(t, "mcpServers", cursorEntry(), ".cursor/mcp.json"));
  if (clients.includes("vscode"))
    add(join(io.cwd, ".vscode/mcp.json"), "VS Code MCP server (prompts for the key)", (t) =>
      mergeServerJson(t, "servers", vscodeEntry(), ".vscode/mcp.json", { inputs: [vscodeInput()] }),
    );
  if (clients.includes("codex")) add(join(io.home, ".codex/config.toml"), "Codex MCP server", mergeCodexToml, { home: true });
  if (clients.includes("windsurf"))
    add(join(io.home, ".codeium/windsurf/mcp_config.json"), "Windsurf MCP server", (t) =>
      mergeServerJson(t, "mcpServers", windsurfEntry(), "mcp_config.json"), { home: true });
  const writeKey = key && !values["no-env"] && (keySource === "--key" || keySource === "prompt");
  if (writeKey) {
    add(dotenvPath, `${KEY_ENV} in .env`, (t) => upsertEnv(t, key!));
    if (existsSync(join(io.cwd, ".git")) || existsSync(join(io.cwd, ".gitignore")))
      add(join(io.cwd, ".gitignore"), ".env is git-ignored", ensureGitignore);
  }
  if (!values["no-agents"]) add(join(io.cwd, "AGENTS.md"), "AGENTS.md section for coding agents", mergeAgentsMd, { ask: "Add a Humanless section to AGENTS.md?" });

  // 4. Apply
  for (const p of plan) {
    const shown = rel(p.path);
    if (p.result.status === "unchanged") {
      say(`  unchanged  ${shown}  (${p.label})`);
      continue;
    }
    if (dry) {
      say(`  would ${p.result.status === "created" ? "create" : "update"}  ${shown}  (${p.label})`);
      continue;
    }
    if (p.home && !(await confirm(io, yes, `Write ${p.label} to ${shown}?`))) {
      say(`  skipped    ${shown}  (${p.label}; rerun with --yes or add it yourself)`);
      continue;
    }
    if (p.ask && !(await confirm(io, yes, p.ask))) {
      say(`  skipped    ${shown}  (${p.label}; rerun with --yes to add it)`);
      continue;
    }
    mkdirSync(dirname(p.path), { recursive: true });
    writeFileSync(p.path, p.result.text, p.path === dotenvPath ? { mode: 0o600 } : undefined);
    say(`  ${p.result.status.padEnd(9)}  ${shown}  (${p.label})`);
  }

  // 5. Next steps
  say();
  say("Next steps:");
  if (clients.includes("claude")) {
    say(`  Claude Code: restart it in this folder and approve the "humanless" server from .mcp.json.`);
    say(`    Or add it for all your projects:  ${claudeAddCommand()}`);
  }
  if (clients.some((c) => c === "claude" || c === "cursor" || c === "codex" || c === "windsurf")) {
    say(`  Export ${KEY_ENV} in your shell profile so editors launched from it can read the key (.env is for your tests).`);
  }
  if (clients.includes("vscode")) say(`  VS Code: open .vscode/mcp.json, click Start on "humanless" and paste the key when prompted.`);
  if (!clients.includes("claude")) say(`  Claude Code: ${claudeAddCommand()}`);
  say(`  Check everything:  npx humanless doctor`);
  say(`  In tests:  import { Humanless, withIdentity } from "humanless"   (Playwright: npm i -D @usehumanless/playwright)`);
  say(`  Docs: ${DOCS_URL}`);
  return EXIT.ok;
}
