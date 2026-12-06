/** A tiny SMTP client for tests (raw socket, no dependencies). Returns the server's replies in order. */
import { connect } from "node:net";

export interface SendOptions {
  port: number;
  host?: string;
  from: string;
  to: string[];
  /** Full RFC 5322 message (headers + body). Lines starting with "." are dot-stuffed here. */
  data: string;
  auth?: "plain" | "login";
}

export async function smtpSend(o: SendOptions): Promise<string[]> {
  const sock = connect(o.port, o.host ?? "127.0.0.1");
  sock.setEncoding("utf8");
  const replies: string[] = [];
  let buf = "";
  const waiters: ((line: string) => void)[] = [];
  sock.on("data", (c: string) => {
    buf += c;
    let i: number;
    while ((i = buf.indexOf("\r\n")) !== -1) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      replies.push(line);
      if (/^\d{3} /.test(line)) waiters.shift()?.(line); // final line of a (multi-line) reply
    }
  });
  const next = () => new Promise<string>((r) => waiters.push(r));
  const cmd = async (line: string, expect: RegExp) => {
    sock.write(line + "\r\n");
    const r = await next();
    if (!expect.test(r)) throw new Error(`SMTP "${line.split(" ")[0]}" got: ${r}`);
    return r;
  };
  await new Promise<void>((r, j) => {
    sock.once("connect", () => r());
    sock.once("error", j);
  });
  const greeting = await next();
  if (!greeting.startsWith("220")) throw new Error(`greeting: ${greeting}`);
  await cmd("EHLO test.local", /^250 /);
  if (o.auth === "plain") await cmd(`AUTH PLAIN ${Buffer.from("\0user\0pass").toString("base64")}`, /^235 /);
  if (o.auth === "login") {
    await cmd("AUTH LOGIN", /^334 /);
    await cmd(Buffer.from("user").toString("base64"), /^334 /);
    await cmd(Buffer.from("pass").toString("base64"), /^235 /);
  }
  await cmd(`MAIL FROM:<${o.from}>`, /^250 /);
  for (const t of o.to) await cmd(`RCPT TO:<${t}>`, /^250 /);
  await cmd("DATA", /^354 /);
  const body = o.data.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
  await cmd(body + (body.endsWith("\r\n") ? "" : "\r\n") + ".", /^250 /);
  await cmd("QUIT", /^221 /);
  sock.end();
  return replies;
}

/** A plain-text + HTML email like a typical transactional mailer sends. */
export function verificationEmail(to: string, opts: { code?: string; link?: string; subject?: string } = {}): string {
  const text = [opts.code ? `Your verification code is ${opts.code}.` : "", opts.link ? `Sign in: ${opts.link}` : "", "Thanks, Acme"].filter(Boolean).join("\n");
  const html = `<p>${opts.code ? `Your verification code is <b>${opts.code}</b>.` : ""}</p>${opts.link ? `<a href="${opts.link}">Sign in to Acme</a>` : ""}`;
  return [
    `From: "Acme" <no-reply@acme.test>`,
    `To: ${to}`,
    `Subject: ${opts.subject ?? "Your Acme code"}`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="b1"',
    "",
    "--b1",
    "Content-Type: text/plain; charset=utf-8",
    "",
    text,
    "--b1",
    "Content-Type: text/html; charset=utf-8",
    "",
    html,
    "--b1--",
    "",
  ].join("\r\n");
}
