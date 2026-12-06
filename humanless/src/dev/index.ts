/**
 * `npx humanless dev`: a local mail catcher with the same API as Humanless.
 *
 *   SMTP  localhost:2525  - point your app's mailer here; mail to ANY address is accepted
 *   HTTP  localhost:4010  - the /v1 email + TOTP API (any API key), and the inbox page at /
 *
 * Tests switch to it with HUMANLESS_BASE_URL=http://localhost:4010 and run unchanged against the real
 * service in CI (where HUMANLESS_BASE_URL is unset and HUMANLESS_API_KEY is a real hl_live_ key).
 */
import { startHttp, type HttpServer } from "./http.js";
import { startSmtp, type SmtpServer } from "./smtp.js";
import { DevStore } from "./store.js";

export { DevStore, DevApiError } from "./store.js";
export { parseMail } from "./mime.js";

export interface DevServerOptions {
  /** HTTP API + inbox page. Default 4010; 0 picks a free port. */
  port?: number;
  /** SMTP listener. Default 2525; 0 picks a free port. */
  smtpPort?: number;
  /** Interface to bind. Default: the loopback interfaces only (127.0.0.1 and ::1). Use 0.0.0.0 to reach it from Docker. */
  host?: string;
  /** Domain of new identities' addresses. Default humanless.local. */
  domain?: string;
  /** Called for every mail received (the CLI logs a line). */
  onMail?: (info: { to: string[]; subject: string | null; code: string | null; url: string | null; routed: number }) => void;
}

export interface DevServer {
  store: DevStore;
  host: string;
  port: number;
  smtpPort: number;
  /** http://<host>:<port>, the value for HUMANLESS_BASE_URL. */
  baseUrl: string;
  close(): Promise<void>;
}

export const DEFAULT_PORT = 4010;
export const DEFAULT_SMTP_PORT = 2525;
export const DEFAULT_DOMAIN = "humanless.local";

/**
 * Start a listener on the primary host and, by default, also on ::1 with the same port, so both
 * http://localhost (which Node may resolve to ::1) and http://127.0.0.1 work. A missing IPv6 stack is fine.
 */
async function listenAll<T extends { port: number; close(): Promise<void> }>(
  hosts: string[],
  port: number,
  start: (host: string, port: number) => Promise<T>,
): Promise<T[]> {
  const first = await start(hosts[0]!, port);
  const all = [first];
  for (const h of hosts.slice(1)) {
    try {
      all.push(await start(h, first.port));
    } catch {
      /* no IPv6 loopback, or something else owns it: 127.0.0.1 still works */
    }
  }
  return all;
}

export async function startDevServer(opts: DevServerOptions = {}): Promise<DevServer> {
  const hosts = opts.host ? [opts.host] : ["127.0.0.1", "::1"];
  const store = new DevStore({ domain: opts.domain ?? DEFAULT_DOMAIN });
  const shown = !opts.host || opts.host === "0.0.0.0" || opts.host === "::" ? "localhost" : opts.host;
  const smtp: SmtpServer[] = await listenAll(hosts, opts.smtpPort ?? DEFAULT_SMTP_PORT, (host, port) =>
    startSmtp({
      port,
      host,
      hostname: store.domain,
      onMessage: (env) => {
        const m = store.ingest(env);
        opts.onMail?.({ to: m.recipients, subject: m.subject, code: m.parsed.code, url: m.parsed.url, routed: m.identityIds.length });
      },
    }),
  );
  const smtpPort = smtp[0]!.port;
  let http: HttpServer[];
  try {
    http = await listenAll(hosts, opts.port ?? DEFAULT_PORT, (host, port) =>
      startHttp({ port, host, store, smtpLabel: `${shown}:${smtpPort}` }),
    );
  } catch (e) {
    await Promise.all(smtp.map((s) => s.close()));
    throw e;
  }
  const port = http[0]!.port;
  return {
    store,
    host: hosts[0]!,
    port,
    smtpPort,
    baseUrl: `http://${shown}:${port}`,
    close: async () => {
      await Promise.all([...http, ...smtp].map((s) => s.close()));
    },
  };
}
