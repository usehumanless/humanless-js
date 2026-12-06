/**
 * A small, permissive SMTP receiver for local development (RFC 5321 subset). It accepts mail for ANY
 * recipient, accepts any AUTH credentials (PLAIN / LOGIN), and never relays anything anywhere. No TLS:
 * it listens on localhost only by default and is meant for `SMTP_HOST=localhost SMTP_PORT=2525`.
 */
import { createServer, type Server, type Socket } from "node:net";

export interface Envelope {
  /** MAIL FROM (may be "" for a null sender). */
  from: string;
  /** RCPT TO addresses, lowercased. */
  recipients: string[];
  /** The message as received (dot-unstuffed), read as latin1 so every byte is preserved. */
  raw: string;
}

export interface SmtpOptions {
  port: number;
  host: string;
  hostname?: string;
  /** Bytes; larger messages are refused with 552. Default 25 MB. */
  maxSize?: number;
  onMessage: (env: Envelope) => void;
  onError?: (e: Error) => void;
}

export interface SmtpServer {
  server: Server;
  port: number;
  close(): Promise<void>;
}

const DEFAULT_MAX = 25 * 1024 * 1024;

/** `<a@b.c> SIZE=123` or `a@b.c` -> "a@b.c" (null sender `<>` -> ""). */
export function pathArg(rest: string): string | null {
  const s = rest.trim();
  const angle = /^<([^>]*)>/.exec(s);
  if (angle) return angle[1]!.trim();
  const bare = /^(\S+)/.exec(s);
  return bare ? bare[1]! : null;
}

export function startSmtp(opts: SmtpOptions): Promise<SmtpServer> {
  const name = opts.hostname ?? "humanless.local";
  const maxSize = opts.maxSize ?? DEFAULT_MAX;
  const sockets = new Set<Socket>();

  const server = createServer((sock) => {
    sockets.add(sock);
    sock.setEncoding("latin1");
    sock.setTimeout(5 * 60_000, () => sock.destroy());
    sock.on("close", () => sockets.delete(sock));
    sock.on("error", () => sock.destroy());

    const reply = (s: string) => {
      if (!sock.destroyed) sock.write(s + "\r\n");
    };
    let buf = "";
    let mode: "cmd" | "data" | "auth-plain" | "auth-login-user" | "auth-login-pass" = "cmd";
    let from: string | null = null;
    let rcpts: string[] = [];
    let data: string[] = [];
    let size = 0;
    let tooBig = false;
    const reset = () => {
      from = null;
      rcpts = [];
      data = [];
      size = 0;
      tooBig = false;
    };

    const onLine = (line: string) => {
      if (mode === "data") {
        if (line === ".") {
          mode = "cmd";
          if (tooBig) reply(`552 5.3.4 Message exceeds ${maxSize} bytes`);
          else {
            try {
              opts.onMessage({ from: from ?? "", recipients: rcpts, raw: data.join("\r\n") + "\r\n" });
              reply("250 2.0.0 OK: queued");
            } catch (e) {
              opts.onError?.(e as Error);
              reply("451 4.3.0 Local error while storing the message");
            }
          }
          reset();
          return;
        }
        const l = line.startsWith(".") ? line.slice(1) : line; // dot-unstuffing
        size += l.length + 2;
        if (size > maxSize) tooBig = true;
        else data.push(l);
        return;
      }
      if (mode === "auth-plain" || mode === "auth-login-pass") {
        mode = "cmd";
        reply("235 2.7.0 Authentication successful (any credentials are accepted locally)");
        return;
      }
      if (mode === "auth-login-user") {
        mode = "auth-login-pass";
        reply("334 UGFzc3dvcmQ6"); // "Password:"
        return;
      }

      const m = /^([A-Za-z]+)(?:\s+(.*))?$/.exec(line.trim());
      const verb = m?.[1]?.toUpperCase() ?? "";
      const arg = m?.[2] ?? "";
      switch (verb) {
        case "EHLO":
          reset();
          reply(`250-${name} Humanless local mail catcher`);
          reply(`250-SIZE ${maxSize}`);
          reply("250-8BITMIME");
          reply("250-SMTPUTF8");
          reply("250-PIPELINING");
          reply("250-AUTH PLAIN LOGIN");
          reply("250 ENHANCEDSTATUSCODES");
          return;
        case "HELO":
          reset();
          reply(`250 ${name}`);
          return;
        case "AUTH": {
          const [mech, initial] = arg.split(/\s+/);
          const mu = (mech ?? "").toUpperCase();
          if (mu === "PLAIN") {
            if (initial) reply("235 2.7.0 Authentication successful (any credentials are accepted locally)");
            else {
              mode = "auth-plain";
              reply("334 ");
            }
          } else if (mu === "LOGIN") {
            if (initial) {
              mode = "auth-login-pass";
              reply("334 UGFzc3dvcmQ6");
            } else {
              mode = "auth-login-user";
              reply("334 VXNlcm5hbWU6"); // "Username:"
            }
          } else reply("504 5.5.4 Use AUTH PLAIN or AUTH LOGIN");
          return;
        }
        case "MAIL": {
          const pm = /^FROM:\s*(.*)$/i.exec(arg);
          const p = pm ? pathArg(pm[1]!) : null;
          if (p === null) return reply("501 5.5.4 Syntax: MAIL FROM:<address>");
          reset();
          from = p;
          reply("250 2.1.0 OK");
          return;
        }
        case "RCPT": {
          if (from === null) return reply("503 5.5.1 MAIL FROM first");
          const pm = /^TO:\s*(.*)$/i.exec(arg);
          const p = pm ? pathArg(pm[1]!) : null;
          if (!p || !p.includes("@")) return reply("501 5.5.4 Syntax: RCPT TO:<address>");
          if (rcpts.length >= 1000) return reply("452 4.5.3 Too many recipients");
          rcpts.push(p.toLowerCase());
          reply("250 2.1.5 OK");
          return;
        }
        case "DATA":
          if (from === null) return reply("503 5.5.1 MAIL FROM first");
          if (!rcpts.length) return reply("503 5.5.1 RCPT TO first");
          mode = "data";
          reply("354 End data with <CR><LF>.<CR><LF>");
          return;
        case "RSET":
          reset();
          reply("250 2.0.0 OK");
          return;
        case "NOOP":
          reply("250 2.0.0 OK");
          return;
        case "VRFY":
          reply("252 2.1.5 Cannot verify, but will accept the message");
          return;
        case "QUIT":
          reply("221 2.0.0 Bye");
          sock.end();
          return;
        case "STARTTLS":
          reply("454 4.7.0 TLS is not available on the local catcher (use a plain connection)");
          return;
        default:
          reply("502 5.5.2 Command not recognized");
      }
    };

    sock.on("data", (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        onLine(line);
      }
      if (buf.length > 1_000_000 && mode !== "data") sock.destroy(); // no line that long in command mode
    });
    reply(`220 ${name} ESMTP Humanless local mail catcher`);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, () => {
      server.off("error", reject);
      if (opts.onError) server.on("error", opts.onError);
      const addr = server.address();
      resolve({
        server,
        port: typeof addr === "object" && addr ? addr.port : opts.port,
        close: () =>
          new Promise<void>((r) => {
            for (const s of sockets) s.destroy();
            server.close(() => r());
          }),
      });
    });
  });
}
