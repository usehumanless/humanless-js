/**
 * Pure helpers behind `npx humanless init`: the exact MCP config each coding agent expects, and
 * non-destructive merges into files that may already exist. No I/O here, so it is unit-testable.
 *
 * Secrets policy: every config written to the project references the key through an environment
 * variable or an editor prompt, never inline. Only `.env` (git-ignored) ever holds the key itself.
 */

export const MCP_URL = "https://api.usehumanless.com/mcp";
export const KEY_ENV = "HUMANLESS_API_KEY";
export const KEY_PREFIX = "hl_live_";
export const DASHBOARD_URL = "https://api.usehumanless.com/app";
export const DOCS_URL = "https://usehumanless.com/docs";
export const USE_POLICY =
  "Use Humanless only for accounts you own or are authorized to use (including test accounts on apps you build). Never use it on accounts that aren't yours, to get around a site's verification, or to create accounts in bulk.";

export type ClientId = "claude" | "cursor" | "vscode" | "codex" | "windsurf";
export const ALL_CLIENTS: ClientId[] = ["claude", "cursor", "vscode", "codex", "windsurf"];
export const CLIENT_NAMES: Record<ClientId, string> = {
  claude: "Claude Code",
  cursor: "Cursor",
  vscode: "VS Code (Copilot agent mode)",
  codex: "OpenAI Codex CLI",
  windsurf: "Windsurf",
};

type Json = Record<string, unknown>;

/** Project `.mcp.json` entry (Claude Code expands ${VAR} from the environment at launch). */
export function claudeMcpEntry(): Json {
  return { type: "http", url: MCP_URL, headers: { Authorization: `Bearer \${${KEY_ENV}}` } };
}

/** The one-liner for a user-scoped Claude Code install. The shell expands the variable, not Claude. */
export function claudeAddCommand(): string {
  return `claude mcp add --transport http humanless ${MCP_URL} --header "Authorization: Bearer $${KEY_ENV}"`;
}

/** `.cursor/mcp.json` entry (Cursor interpolates ${env:VAR}). */
export function cursorEntry(): Json {
  return { url: MCP_URL, headers: { Authorization: `Bearer \${env:${KEY_ENV}}` } };
}

export const VSCODE_INPUT_ID = "humanless-api-key";

/** `.vscode/mcp.json` pieces: VS Code prompts once for the key and stores it in its secret storage. */
export function vscodeInput(): Json {
  return {
    type: "promptString",
    id: VSCODE_INPUT_ID,
    description: "Humanless API key (hl_live_...)",
    password: true,
  };
}
export function vscodeEntry(): Json {
  return { type: "http", url: MCP_URL, headers: { Authorization: `Bearer \${input:${VSCODE_INPUT_ID}}` } };
}

/** `~/.codeium/windsurf/mcp_config.json` entry (Windsurf interpolates ${env:VAR}). */
export function windsurfEntry(): Json {
  return { serverUrl: MCP_URL, headers: { Authorization: `Bearer \${env:${KEY_ENV}}` } };
}

/** `~/.codex/config.toml` table. Codex reads the bearer token from the named env var. */
export function codexToml(): string {
  return `[mcp_servers.humanless]\nurl = "${MCP_URL}"\nbearer_token_env_var = "${KEY_ENV}"\n`;
}

export interface MergeResult {
  text: string;
  /** "created": file did not exist; "added": entry inserted; "updated": entry replaced; "unchanged". */
  status: "created" | "added" | "updated" | "unchanged";
}

function parseJsonObject(existing: string, file: string): Json {
  // Tolerate // and /* */ comments (VS Code and Cursor allow JSONC); trailing commas are not handled.
  const stripped = existing.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str) => str ?? "");
  const v = stripped.trim() ? JSON.parse(stripped) : {};
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${file} is not a JSON object`);
  return v as Json;
}

/**
 * Sets `root[key].humanless = entry` in a JSON config, keeping every other server and setting.
 * `extra` lets VS Code also upsert its `inputs` entry by id.
 */
export function mergeServerJson(
  existing: string | null,
  key: "mcpServers" | "servers",
  entry: Json,
  file: string,
  extra?: { inputs?: Json[] },
): MergeResult {
  const root = existing === null ? {} : parseJsonObject(existing, file);
  const before = JSON.stringify(root);
  const servers = (root[key] && typeof root[key] === "object" ? root[key] : {}) as Json;
  const had = "humanless" in servers;
  servers.humanless = entry;
  root[key] = servers;
  if (extra?.inputs) {
    const inputs = Array.isArray(root.inputs) ? (root.inputs as Json[]) : [];
    for (const inp of extra.inputs) {
      const i = inputs.findIndex((x) => x && x.id === inp.id);
      if (i >= 0) inputs[i] = inp;
      else inputs.push(inp);
    }
    root.inputs = inputs;
  }
  const text = JSON.stringify(root, null, 2) + "\n";
  if (existing === null) return { text, status: "created" };
  if (JSON.stringify(root) === before) return { text: existing, status: "unchanged" };
  return { text, status: had ? "updated" : "added" };
}

/** Appends the Codex table unless a `[mcp_servers.humanless]` table already exists. */
export function mergeCodexToml(existing: string | null): MergeResult {
  if (existing === null) return { text: codexToml(), status: "created" };
  if (/^\s*\[mcp_servers\.(humanless|"humanless")\]\s*$/m.test(existing)) return { text: existing, status: "unchanged" };
  const sep = existing.length === 0 || existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
  return { text: existing + sep + codexToml(), status: "added" };
}

/** Adds `HUMANLESS_API_KEY=<key>` to a dotenv file unless the variable is already set there. */
export function upsertEnv(existing: string | null, key: string): MergeResult {
  const line = `${KEY_ENV}=${key}\n`;
  if (existing === null) return { text: line, status: "created" };
  if (new RegExp(`^\\s*(export\\s+)?${KEY_ENV}\\s*=`, "m").test(existing)) return { text: existing, status: "unchanged" };
  const sep = existing === "" || existing.endsWith("\n") ? "" : "\n";
  return { text: existing + sep + line, status: "added" };
}

/** Makes sure `.env` is git-ignored. */
export function ensureGitignore(existing: string | null): MergeResult {
  if (existing !== null && /^\s*\/?\.env(\*|\.\*)?\s*$/m.test(existing)) return { text: existing, status: "unchanged" };
  if (existing === null) return { text: ".env\n", status: "created" };
  const sep = existing === "" || existing.endsWith("\n") ? "" : "\n";
  return { text: existing + sep + ".env\n", status: "added" };
}

export const AGENTS_START = "<!-- humanless:start -->";
export const AGENTS_END = "<!-- humanless:end -->";

/** Short AGENTS.md section so any coding agent in this repo uses Humanless correctly. */
export function agentsSnippet(): string {
  return `${AGENTS_START}
## Verification codes in tests (Humanless)

Use Humanless (https://usehumanless.com) when a test or a browser task on **this app** needs an email OTP, a magic link or a TOTP 2FA code. ${USE_POLICY}

- Key: \`${KEY_ENV}\` (in \`.env\`; never commit it). MCP server: \`${MCP_URL}\` (Bearer auth).
- Writing tests: use the \`humanless\` npm package (\`withIdentity\`, \`waitForCode\`, \`waitForLink\`, \`getTotp\`). Driving a browser yourself: use the MCP tools (\`create_verification_identity\`, \`wait_for_verification_code\`, \`get_totp_code\`, \`delete_verification_identity\`).
- Take \`since = Date.now()\` just before submitting the form, then wait. Never sleep-and-poll.
- A 408 \`timeout\` from \`/wait\` means "nothing yet": call it again.
- If a message has no code or link (\`type: "raw"\`), read \`raw_snippet\`.
- For TOTP, if \`seconds_remaining <= 3\`, wait for the next code before submitting.
- Always delete identities when done (\`withIdentity\` and the \`@usehumanless/playwright\` fixture do this for you).
${AGENTS_END}
`;
}

/** Appends or refreshes the marked section in AGENTS.md. */
export function mergeAgentsMd(existing: string | null): MergeResult {
  const snip = agentsSnippet();
  if (existing === null) return { text: `# AGENTS.md\n\n${snip}`, status: "created" };
  const s = existing.indexOf(AGENTS_START);
  const e = existing.indexOf(AGENTS_END);
  if (s >= 0 && e > s) {
    const next = existing.slice(0, s) + snip.trimEnd() + existing.slice(e + AGENTS_END.length);
    return next === existing ? { text: existing, status: "unchanged" } : { text: next, status: "updated" };
  }
  const sep = existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
  return { text: existing + sep + snip, status: "added" };
}

/** "hl_live_abcd…wxyz": enough to recognise a key, never enough to use it. */
export function maskKey(key: string): string {
  if (key.length <= 16) return `${key.slice(0, 8)}…`;
  return `${key.slice(0, 12)}…${key.slice(-4)}`;
}

/** Reads `HUMANLESS_API_KEY` out of dotenv text (quotes stripped). */
export function readEnvKey(dotenv: string | null): string | undefined {
  if (!dotenv) return undefined;
  const m = new RegExp(`^\\s*(?:export\\s+)?${KEY_ENV}\\s*=\\s*(.*)$`, "m").exec(dotenv);
  if (!m) return undefined;
  const v = m[1]!.trim().replace(/^(['"])(.*)\1$/, "$2");
  return v || undefined;
}

export interface DetectInput {
  /** Paths (relative to the project, or absolute for home ones) that exist. */
  exists: (p: string) => boolean;
  /** Executables found on PATH. */
  onPath: (bin: string) => boolean;
  home: string;
  env: Record<string, string | undefined>;
}

/** Best-effort guess at which agents/editors this developer uses. */
export function detectClients({ exists, onPath, home, env }: DetectInput): ClientId[] {
  const found: ClientId[] = [];
  if (exists(".claude") || exists(".mcp.json") || exists("CLAUDE.md") || exists(`${home}/.claude`) || onPath("claude") || env.CLAUDECODE === "1")
    found.push("claude");
  if (exists(".cursor") || exists(`${home}/.cursor`) || onPath("cursor") || env.CURSOR_TRACE_ID) found.push("cursor");
  if (exists(".vscode") || onPath("code") || env.TERM_PROGRAM === "vscode") found.push("vscode");
  if (exists(`${home}/.codex`) || onPath("codex")) found.push("codex");
  if (exists(`${home}/.codeium/windsurf`) || onPath("windsurf")) found.push("windsurf");
  return found;
}
