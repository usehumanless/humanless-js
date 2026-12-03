import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { run } from "./commands.js";

/** Reads one line from the terminal; with `secret`, typed characters are not echoed. */
function prompt(question: string, opts: { secret?: boolean } = {}): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (opts.secret) {
      const w = (rl as unknown as { _writeToOutput: (s: string) => void });
      const orig = w._writeToOutput.bind(rl);
      w._writeToOutput = (s: string) => orig(s.startsWith(question) ? s : s.includes("\n") || s.includes("\r") ? s : "");
    }
    rl.question(question, (answer) => {
      if (opts.secret) process.stdout.write("\n");
      rl.close();
      resolve(answer);
    });
  });
}

run({
  argv: process.argv.slice(2),
  env: process.env,
  cwd: process.cwd(),
  home: homedir(),
  stdout: (s) => process.stdout.write(s),
  stderr: (s) => process.stderr.write(s),
  interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY) && !process.env.CI,
  prompt,
}).then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    process.stderr.write(`${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
);
