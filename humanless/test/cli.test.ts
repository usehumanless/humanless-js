import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { EXIT, parseSince, run, type CliIO } from "../src/commands.js";
import { FakeApi } from "./fake-api.js";

function harness(api: FakeApi, over: Partial<CliIO> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const sleeps: number[] = [];
  const cwd = mkdtempSync(join(tmpdir(), "hl-proj-"));
  const home = mkdtempSync(join(tmpdir(), "hl-home-"));
  const io: CliIO = {
    argv: [],
    env: { HUMANLESS_API_KEY: api.key, HUMANLESS_BASE_URL: "http://api.test" },
    cwd,
    home,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    interactive: false,
    prompt: async () => "",
    fetch: api.fetch,
    onPath: () => false,
    sleep: async (ms) => void sleeps.push(ms),
    ...over,
  };
  const exec = (...argv: string[]) => run({ ...io, argv });
  return { io, out, err, sleeps, exec, text: () => out.join(""), errText: () => err.join("") };
}

describe("identity commands", () => {
  let api: FakeApi;
  beforeEach(() => (api = new FakeApi()));

  it("create prints one JSON line, or a bare field", async () => {
    const h = harness(api);
    expect(await h.exec("create", "--channels", "email,totp", "--ttl", "600")).toBe(EXIT.ok);
    const idn = JSON.parse(h.text());
    expect(idn.totp_secret).toBeTruthy();
    expect(api.calls[0]!.body).toEqual({ channels: ["email", "totp"], ttl_seconds: 600 });
    const h2 = harness(api);
    await h2.exec("create", "--field", "email");
    expect(h2.text()).toMatch(/^t\d+@inbox\.usehumanless\.com\n$/);
  });

  it("validates arguments with exit 2", async () => {
    const h = harness(api);
    expect(await h.exec("create", "--channels", "fax")).toBe(EXIT.usage);
    expect(await h.exec("wait")).toBe(EXIT.usage);
    expect(await h.exec("wait", "x", "--type", "pdf")).toBe(EXIT.usage);
    expect(await h.exec("nope")).toBe(EXIT.usage);
    expect(await h.exec("create", "--bogus")).toBe(EXIT.usage);
    expect(api.calls).toHaveLength(0);
  });

  it("explains a missing key", async () => {
    const h = harness(api, { env: {} });
    expect(await h.exec("create")).toBe(EXIT.usage);
    expect(h.errText()).toMatch(/HUMANLESS_API_KEY is not set/);
  });

  it("reads the key from ./.env when the env var is absent", async () => {
    const h = harness(api, { env: { HUMANLESS_BASE_URL: "http://api.test" } });
    writeFileSync(join(h.io.cwd, ".env"), `FOO=1\nHUMANLESS_API_KEY="${api.key}"\n`);
    expect(await h.exec("create")).toBe(EXIT.ok);
  });

  it("wait --type code --since passes since and prints the code", async () => {
    const h = harness(api, { now: () => 1_700_000_000_000 });
    await h.exec("create");
    const id = JSON.parse(h.text()).identity_id;
    api.deliver(id, { code: "987654", received_at: new Date(1_700_000_000_500).toISOString() });
    const h2 = harness(api, { now: () => 1_700_000_000_000 });
    expect(await h2.exec("wait", id, "--type", "code", "--since", "-30s", "--field", "code", "--timeout", "5")).toBe(EXIT.ok);
    expect(h2.text()).toBe("987654\n");
    const w = api.calls.find((c) => c.path.endsWith("/wait"))!;
    expect(w.query.since).toBe(String(1_700_000_000_000 - 30_000));
  });

  it("wait exits 3 with a JSON error and hint on timeout", async () => {
    const h = harness(api);
    await h.exec("create");
    const id = JSON.parse(h.text()).identity_id;
    const h2 = harness(api);
    expect(await h2.exec("wait", id, "--timeout", "0.05")).toBe(EXIT.timeout);
    const e = JSON.parse(h2.errText());
    expect(e.error).toMatchObject({ status: 408, code: "timeout" });
    expect(e.error.hint).toMatch(/wait/);
  });

  it("API errors exit 1 with code, details and the next action", async () => {
    const h = harness(api);
    api.failNext = { status: 402, code: "credits_exhausted", message: "No credits left", details: { billing_url: "https://x/billing" } };
    expect(await h.exec("create")).toBe(EXIT.error);
    const e = JSON.parse(h.errText()).error;
    expect(e).toMatchObject({ status: 402, code: "credits_exhausted", message: "No credits left", details: { billing_url: "https://x/billing" } });
    expect(e.hint).toMatch(/Do not retry/);
  });

  it("totp waits for a fresh window when <= 3 s remain", async () => {
    const h = harness(api);
    await h.exec("create", "--channels", "totp");
    const id = JSON.parse(h.text()).identity_id;
    api.totpQueue.push({ code: "111111", seconds_remaining: 2 }, { code: "222222", seconds_remaining: 30 });
    const h2 = harness(api);
    expect(await h2.exec("totp", id)).toBe(EXIT.ok);
    expect(JSON.parse(h2.text())).toEqual({ code: "222222", seconds_remaining: 30 });
    expect(h2.sleeps).toEqual([2250]);
    api.totpQueue.push({ code: "333333", seconds_remaining: 1 });
    const h3 = harness(api);
    await h3.exec("totp", id, "--no-fresh", "--field", "code");
    expect(h3.text()).toBe("333333\n");
  });

  it("delete is idempotent", async () => {
    const h = harness(api);
    await h.exec("create");
    const id = JSON.parse(h.text()).identity_id;
    for (let i = 0; i < 2; i++) {
      const h2 = harness(api);
      expect(await h2.exec("delete", id)).toBe(EXIT.ok);
      expect(JSON.parse(h2.text())).toEqual({ identity_id: id, status: "deleted" });
    }
  });

  it("doctor checks auth without creating, then creates and deletes", async () => {
    const h = harness(api);
    expect(await h.exec("doctor", "--no-create")).toBe(EXIT.ok);
    expect(api.calls.map((c) => c.method)).toEqual(["GET"]);
    expect(h.text()).not.toContain(api.key);
    const h2 = harness(api);
    expect(await h2.exec("doctor")).toBe(EXIT.ok);
    expect(api.calls.map((c) => c.method)).toEqual(["GET", "GET", "POST", "DELETE"]);
    expect(h2.text()).toMatch(/All good/);
    const bad = harness(api, { env: { HUMANLESS_API_KEY: "hl_live_wrong", HUMANLESS_BASE_URL: "http://api.test" } });
    expect(await bad.exec("doctor")).toBe(EXIT.error);
    expect(bad.text()).toMatch(/FAIL.*401/);
  });

  it("prints help and version", async () => {
    const h = harness(api);
    expect(await h.exec("--help")).toBe(EXIT.ok);
    expect(h.text()).toMatch(/authorized to test/);
    const v = harness(api);
    await v.exec("--version");
    expect(v.text()).toMatch(/^\d+\.\d+\.\d+\n$/);
  });
});

describe("parseSince", () => {
  const now = 1_700_000_000_000;
  it("accepts now, ms, seconds and relative values", () => {
    expect(parseSince("now", now)).toBe(now);
    expect(parseSince("1700000000123", now)).toBe(1_700_000_000_123);
    expect(parseSince("1700000000", now)).toBe(1_700_000_000_000);
    expect(parseSince("-30s", now)).toBe(now - 30_000);
    expect(parseSince("-2m", now)).toBe(now - 120_000);
    expect(parseSince("-500ms", now)).toBe(now - 500);
    expect(() => parseSince("yesterday", now)).toThrow();
  });
});

describe("init", () => {
  let api: FakeApi;
  beforeEach(() => (api = new FakeApi()));
  const read = (p: string) => readFileSync(p, "utf8");

  it("writes every client config with env/prompt references, never the key itself", async () => {
    const h = harness(api, { env: { HUMANLESS_BASE_URL: "http://api.test" } });
    mkdirSync(join(h.io.cwd, ".git"));
    mkdirSync(join(h.io.cwd, ".cursor"));
    writeFileSync(
      join(h.io.cwd, ".cursor/mcp.json"),
      `// mine\n{ "mcpServers": { "other": { "url": "https://other.example/mcp" } } }\n`,
    );
    const code = await h.exec("init", "--key", api.key, "--clients", "claude,cursor,vscode,codex,windsurf", "--yes");
    expect(code).toBe(EXIT.ok);
    const c = h.io.cwd;

    const mcp = JSON.parse(read(join(c, ".mcp.json")));
    expect(mcp.mcpServers.humanless).toEqual({
      type: "http",
      url: "https://api.usehumanless.com/mcp",
      headers: { Authorization: "Bearer ${HUMANLESS_API_KEY}" },
    });
    const cursor = JSON.parse(read(join(c, ".cursor/mcp.json")));
    expect(cursor.mcpServers.other.url).toBe("https://other.example/mcp");
    expect(cursor.mcpServers.humanless.headers.Authorization).toBe("Bearer ${env:HUMANLESS_API_KEY}");
    const vs = JSON.parse(read(join(c, ".vscode/mcp.json")));
    expect(vs.servers.humanless).toMatchObject({ type: "http", headers: { Authorization: "Bearer ${input:humanless-api-key}" } });
    expect(vs.inputs[0]).toMatchObject({ type: "promptString", id: "humanless-api-key", password: true });
    expect(read(join(h.io.home, ".codex/config.toml"))).toBe(
      '[mcp_servers.humanless]\nurl = "https://api.usehumanless.com/mcp"\nbearer_token_env_var = "HUMANLESS_API_KEY"\n',
    );
    const ws = JSON.parse(read(join(h.io.home, ".codeium/windsurf/mcp_config.json")));
    expect(ws.mcpServers.humanless.serverUrl).toBe("https://api.usehumanless.com/mcp");
    expect(read(join(c, ".claude/skills/humanless-verification/SKILL.md"))).toMatch(/^---\nname: humanless-verification\n/);
    expect(read(join(c, "AGENTS.md"))).toMatch(/humanless:start[\s\S]*authorized to test[\s\S]*humanless:end/);
    expect(read(join(c, ".env"))).toBe(`HUMANLESS_API_KEY=${api.key}\n`);
    expect(statSync(join(c, ".env")).mode & 0o777).toBe(0o600);
    expect(read(join(c, ".gitignore"))).toBe(".env\n");

    // The key only ever lands in .env.
    for (const f of [".mcp.json", ".cursor/mcp.json", ".vscode/mcp.json", "AGENTS.md", ".claude/skills/humanless-verification/SKILL.md"])
      expect(read(join(c, f))).not.toContain(api.key);
    expect(h.text()).not.toContain(api.key);
    expect(h.text()).toContain("key verified");
    expect(h.text()).toContain('claude mcp add --transport http humanless https://api.usehumanless.com/mcp --header "Authorization: Bearer $HUMANLESS_API_KEY"');

    // Idempotent: a second run changes nothing.
    const h2 = harness(api, { cwd: c, home: h.io.home, env: { HUMANLESS_BASE_URL: "http://api.test" } });
    await h2.exec("init", "--key", api.key, "--clients", "claude,cursor,vscode,codex,windsurf", "--yes");
    expect(h2.text()).not.toMatch(/ (created|added|updated) /);
  });

  it("non-interactive without --yes skips home-directory files and AGENTS.md", async () => {
    const h = harness(api);
    expect(await h.exec("init", "--clients", "codex,cursor", "--no-verify")).toBe(EXIT.ok);
    expect(existsSync(join(h.io.home, ".codex/config.toml"))).toBe(false);
    expect(existsSync(join(h.io.cwd, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(h.io.cwd, ".cursor/mcp.json"))).toBe(true);
    // Key came from the environment, so .env is left alone.
    expect(existsSync(join(h.io.cwd, ".env"))).toBe(false);
    expect(h.text()).toMatch(/skipped .*config\.toml/);
  });

  it("asks before home-directory writes when interactive", async () => {
    const asked: string[] = [];
    const h = harness(api, { interactive: true, prompt: async (q) => (asked.push(q), "y") });
    await h.exec("init", "--clients", "codex", "--no-verify");
    expect(asked.some((q) => q.includes("config.toml"))).toBe(true);
    expect(existsSync(join(h.io.home, ".codex/config.toml"))).toBe(true);
  });

  it("prompts for the key (secret) when none is configured", async () => {
    const prompts: { q: string; secret?: boolean }[] = [];
    const h = harness(api, {
      env: { HUMANLESS_BASE_URL: "http://api.test" },
      interactive: true,
      prompt: async (q, o) => (prompts.push({ q, secret: o?.secret }), q.includes("API key") ? api.key : "n"),
    });
    await h.exec("init", "--clients", "cursor");
    expect(prompts[0]).toMatchObject({ secret: true });
    expect(read(join(h.io.cwd, ".env"))).toContain(api.key);
    expect(existsSync(join(h.io.cwd, "AGENTS.md"))).toBe(false); // answered "n"
  });

  it("--dry-run writes nothing", async () => {
    const h = harness(api);
    await h.exec("init", "--key", api.key, "--clients", "claude,cursor,vscode", "--dry-run", "--yes");
    expect(h.text()).toMatch(/would create\s+\.mcp\.json/);
    expect(existsSync(join(h.io.cwd, ".mcp.json"))).toBe(false);
    expect(existsSync(join(h.io.cwd, ".env"))).toBe(false);
    expect(api.calls).toHaveLength(0);
  });

  it("auto-detects clients from the project and PATH", async () => {
    const h = harness(api, { onPath: (b) => b === "codex" });
    mkdirSync(join(h.io.cwd, ".vscode"));
    await h.exec("init", "--no-verify", "--dry-run");
    expect(h.text()).toMatch(/Agents: VS Code \(Copilot agent mode\), OpenAI Codex CLI/);
  });

  it("rejects unknown clients", async () => {
    const h = harness(api);
    expect(await h.exec("init", "--clients", "emacs")).toBe(EXIT.usage);
  });
});
