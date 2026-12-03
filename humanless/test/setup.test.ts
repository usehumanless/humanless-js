import { describe, expect, it } from "vitest";
import {
  ensureGitignore,
  maskKey,
  mergeAgentsMd,
  mergeCodexToml,
  mergeServerJson,
  readEnvKey,
  upsertEnv,
  cursorEntry,
} from "../src/setup.js";

describe("setup helpers", () => {
  it("merges into JSONC without losing other servers or URL strings containing //", () => {
    const src = `{\n  // comment\n  "mcpServers": { "a": { "url": "https://a.example/mcp" } } /* block */\n}`;
    const r = mergeServerJson(src, "mcpServers", cursorEntry(), "x");
    expect(r.status).toBe("added");
    const v = JSON.parse(r.text);
    expect(v.mcpServers.a.url).toBe("https://a.example/mcp");
    expect(mergeServerJson(r.text, "mcpServers", cursorEntry(), "x").status).toBe("unchanged");
    expect(() => mergeServerJson("[1]", "mcpServers", {}, "x")).toThrow(/not a JSON object/);
  });

  it("codex toml is appended once", () => {
    const r = mergeCodexToml('model = "o3"');
    expect(r.text).toBe('model = "o3"\n\n[mcp_servers.humanless]\nurl = "https://api.usehumanless.com/mcp"\nbearer_token_env_var = "HUMANLESS_API_KEY"\n');
    expect(mergeCodexToml(r.text).status).toBe("unchanged");
  });

  it(".env and .gitignore", () => {
    expect(upsertEnv("A=1", "k").text).toBe("A=1\nHUMANLESS_API_KEY=k\n");
    expect(upsertEnv("export HUMANLESS_API_KEY=old\n", "k").status).toBe("unchanged");
    expect(readEnvKey("X=1\nexport HUMANLESS_API_KEY='abc'\n")).toBe("abc");
    expect(readEnvKey("HUMANLESS_API_KEY=\n")).toBeUndefined();
    expect(ensureGitignore("node_modules\n.env*\n").status).toBe("unchanged");
    expect(ensureGitignore("node_modules").text).toBe("node_modules\n.env\n");
  });

  it("AGENTS.md section is refreshed in place", () => {
    const first = mergeAgentsMd("# Repo\n");
    expect(first.status).toBe("added");
    const stale = first.text.replace("Never sleep-and-poll.", "old text");
    const again = mergeAgentsMd(stale + "\n## After\n");
    expect(again.status).toBe("updated");
    expect(again.text).toContain("Never sleep-and-poll.");
    expect(again.text).toContain("## After");
    expect(again.text.match(/humanless:start/g)).toHaveLength(1);
  });

  it("masks keys", () => {
    expect(maskKey("hl_live_abcdefghijklmnopqrstuvwxyz")).toBe("hl_live_abcd…wxyz");
    expect(maskKey("short")).toBe("short…");
  });
});
