/**
 * The local stand-in for https://api.usehumanless.com: the email + TOTP subset of /v1 with the same routes,
 * status codes and JSON shapes (see https://usehumanless.com/openapi.json), plus the inbox page at / and its
 * helper routes under /_dev (not part of the real API; don't call them from tests you also run in CI).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { DevApiError, type DevStore } from "./store.js";
import { INBOX_HTML } from "./ui.js";

export const WAIT_DEFAULT_TIMEOUT_S = 30;
export const WAIT_MAX_TIMEOUT_S = 60;
export const SSE_PING_INTERVAL_MS = 15_000;

export interface HttpOptions {
  port: number;
  host: string;
  store: DevStore;
  /** Shown on the inbox page. */
  smtpLabel: string;
}

export interface HttpServer {
  server: Server;
  port: number;
  close(): Promise<void>;
}

const NOT_LOCAL: [RegExp, string][] = [
  [/^\/v1\/identities\/[^/]+\/authenticators(?:\/|$)/, "Imported authenticators"],
  [/^\/v1\/identities\/[^/]+\/(?:logins|sessions)(?:\/|$)/, "Saved logins and browser sessions"],
  [/^\/v1\/keys(?:\/|$)/, "API key management"],
  [/^\/v1\/audit$/, "The audit log"],
  [/^\/v1\/sandbox\/keys$/, "Sandbox keys"],
];

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = body === null ? "" : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(text);
}

function sendError(res: ServerResponse, e: DevApiError) {
  send(res, e.status, { error: { code: e.code, message: e.message } }, e.status === 401 ? { "www-authenticate": 'Bearer realm="humanless"' } : {});
}

async function readBody(req: IncomingMessage, max = 1_000_000): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new DevApiError(413, "payload_too_large", "Request body is too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const text = await readBody(req);
  if (!text.trim()) return {};
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new DevApiError(400, "invalid_json", "Request body must be valid JSON");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new DevApiError(400, "invalid_request", "Request body must be a JSON object");
  return v as Record<string, unknown>;
}

function parseWaitQuery(q: URLSearchParams): { channel: "any" | "email" | "sms"; timeout: number; since?: number } {
  const channel = q.get("channel") ?? "any";
  if (channel !== "any" && channel !== "email" && channel !== "sms") {
    throw new DevApiError(400, "invalid_request", 'channel: Invalid option: expected one of "any"|"email"|"sms"');
  }
  const t = q.get("timeout");
  const timeout = t === null || t === "" ? WAIT_DEFAULT_TIMEOUT_S : Number(t);
  if (!Number.isFinite(timeout) || timeout < 0 || timeout > WAIT_MAX_TIMEOUT_S) {
    throw new DevApiError(400, "invalid_request", `timeout: must be a number from 0 to ${WAIT_MAX_TIMEOUT_S}`);
  }
  const s = q.get("since");
  let since: number | undefined;
  if (s !== null && s !== "") {
    since = Number(s);
    if (!Number.isInteger(since) || since < 0) throw new DevApiError(400, "invalid_request", "since: must be a non-negative integer (Unix ms)");
  }
  return { channel, timeout, ...(since !== undefined ? { since } : {}) };
}

function requireKey(req: IncomingMessage) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? "");
  if (!m) {
    throw new DevApiError(401, "unauthorized", "Missing API key. Send `Authorization: Bearer hl_dev_...` (any key works on the local catcher).");
  }
}

export function startHttp(opts: HttpOptions): Promise<HttpServer> {
  const { store } = opts;
  const open = new Set<ServerResponse>();

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = (req.method ?? "GET").toUpperCase();
    // Browsers (SDK in a web page, Playwright component tests) may call the local API cross-origin.
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "authorization, content-type, accept");
    res.setHeader("access-control-allow-methods", "GET, POST, DELETE, PATCH, OPTIONS");
    res.setHeader("access-control-expose-headers", "retry-after, www-authenticate");
    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    // ---------------- inbox page + its helpers (local only, no key) ----------------
    if (path === "/" && method === "GET") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; img-src 'self' data:",
      });
      res.end(INBOX_HTML);
      return;
    }
    if (path === "/healthz") return send(res, 200, { ok: true, service: "humanless-dev" });
    if (path.startsWith("/_dev/")) return handleDev(req, res, path, method);

    // ---------------- /v1 ----------------
    if (!path.startsWith("/v1/")) throw new DevApiError(404, "route_not_found", "No such API route");
    requireKey(req);
    for (const [re, what] of NOT_LOCAL) {
      if (re.test(path)) {
        throw new DevApiError(
          501,
          "not_available_locally",
          `${what} is not part of the local catcher (humanless dev covers identities, email, wait and TOTP). Use api.usehumanless.com for it.`,
        );
      }
    }
    let seg: string[]; // ["identities", id?, sub?]
    try {
      seg = path.split("/").slice(2).map(decodeURIComponent);
    } catch {
      throw new DevApiError(404, "not_found", "Identity not found");
    }
    if (seg[0] !== "identities" || seg.length > 3) throw new DevApiError(404, "route_not_found", "No such API route");
    const [, id, sub] = seg;

    if (id === undefined) {
      if (method === "POST") return send(res, 201, store.createIdentity(await readJson(req)));
      if (method === "GET") {
        return send(res, 200, store.listIdentities({
          status: url.searchParams.get("status") ?? undefined,
          limit: url.searchParams.get("limit") ?? undefined,
          cursor: url.searchParams.get("cursor") ?? undefined,
        }));
      }
    } else if (sub === undefined) {
      if (method === "GET") return send(res, 200, store.getIdentity(id));
      if (method === "DELETE") return send(res, 200, store.deleteIdentity(id));
    } else if (sub === "totp" && method === "GET") {
      return send(res, 200, store.getTotp(id));
    } else if (sub === "wait" && method === "GET") {
      return wait(req, res, id, parseWaitQuery(url.searchParams));
    }
    throw new DevApiError(404, "route_not_found", "No such API route");
  };

  const wait = async (req: IncomingMessage, res: ServerResponse, id: string, q: ReturnType<typeof parseWaitQuery>) => {
    const ac = new AbortController();
    res.on("close", () => ac.abort());
    const opts = { channel: q.channel, timeoutMs: Math.round(q.timeout * 1000), sinceMs: q.since, signal: ac.signal };
    if ((req.headers.accept ?? "").includes("text/event-stream")) {
      store.assertWaitable(id, q.channel); // 404/409/410 stay real HTTP statuses
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.flushHeaders();
      const ping = setInterval(() => res.write(": ping\n\n"), SSE_PING_INTERVAL_MS);
      try {
        const msg = await store.waitForMessage(id, opts);
        if (ac.signal.aborted) return;
        if (msg) res.write(`event: message\ndata: ${JSON.stringify(msg)}\n\n`);
        else {
          const body = { error: { code: "timeout", message: "No matching message arrived before the timeout. Nothing is lost: call wait again to keep waiting." } };
          res.write(`event: timeout\ndata: ${JSON.stringify(body)}\n\n`);
        }
      } catch (e) {
        const err = e instanceof DevApiError ? e : new DevApiError(500, "internal_error", "Internal server error");
        res.write(`event: error\ndata: ${JSON.stringify({ error: { code: err.code, message: err.message } })}\n\n`);
      } finally {
        clearInterval(ping);
        res.end();
      }
      return;
    }
    const msg = await store.waitForMessage(id, opts);
    if (ac.signal.aborted) return;
    if (!msg) {
      throw new DevApiError(408, "timeout", "No matching message arrived before the timeout. Nothing is lost: call wait again to keep waiting.");
    }
    send(res, 200, msg);
  };

  const handleDev = async (req: IncomingMessage, res: ServerResponse, path: string, method: string) => {
    if (path === "/_dev/state" && method === "GET") {
      return send(res, 200, {
        smtp: opts.smtpLabel,
        api: req.headers.host ?? "",
        domain: store.domain,
        version: store.version,
        identities: [...store.identities.values()].reverse().map((r) => ({ ...store.view(r), message_count: store.mailsFor(r.identity_id).length })),
        mails: store.mails.map((m) => ({
          id: m.id,
          identity_ids: m.identityIds,
          recipients: m.recipients,
          sender: m.sender,
          subject: m.subject,
          type: m.parsed.type,
          code: m.parsed.code,
          url: m.parsed.url,
          received_at: new Date(m.receivedAt).toISOString(),
        })),
      });
    }
    if (path === "/_dev/events" && method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": connected\n\n");
      open.add(res);
      const off = store.onChange(() => res.write(`data: ${store.version}\n\n`));
      const ping = setInterval(() => res.write(": ping\n\n"), SSE_PING_INTERVAL_MS);
      res.on("close", () => {
        off();
        clearInterval(ping);
        open.delete(res);
      });
      return;
    }
    if (path === "/_dev/reset" && method === "POST") {
      store.reset();
      return send(res, 200, { ok: true });
    }
    if (path === "/_dev/identities" && method === "POST") {
      return send(res, 201, store.createIdentity(await readJson(req)));
    }
    const mm = /^\/_dev\/mails\/([^/]+)(\/html)?$/.exec(path);
    if (mm && method === "GET") {
      const m = store.mails.find((x) => x.id === mm[1]);
      if (!m) throw new DevApiError(404, "not_found", "Message not found");
      if (mm[2]) {
        // Rendered inside a sandboxed iframe; the CSP blocks scripts and remote loads (tracking pixels).
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
          "cache-control": "no-store",
        });
        res.end(m.html ?? "");
        return;
      }
      return send(res, 200, {
        id: m.id,
        identity_ids: m.identityIds,
        recipients: m.recipients,
        envelope_from: m.envelopeFrom,
        from: m.from,
        sender: m.sender,
        to: m.to,
        subject: m.subject,
        type: m.parsed.type,
        code: m.parsed.code,
        url: m.parsed.url,
        text: m.text,
        html: m.html,
        received_at: new Date(m.receivedAt).toISOString(),
        message: store.messageView(m),
      });
    }
    throw new DevApiError(404, "route_not_found", "No such route");
  };

  const server = createServer((req, res) => {
    open.add(res);
    res.on("close", () => open.delete(res));
    handle(req, res).catch((e) => {
      if (res.headersSent) return void res.end();
      if (e instanceof DevApiError) return sendError(res, e);
      console.error("[humanless dev] internal error", e);
      sendError(res, new DevApiError(500, "internal_error", "Internal server error"));
    });
  });
  server.requestTimeout = 0; // long-polls may stay open for up to 60 s
  server.headersTimeout = 30_000;

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, () => {
      server.off("error", reject);
      const addr = server.address();
      resolve({
        server,
        port: typeof addr === "object" && addr ? addr.port : opts.port,
        close: () =>
          new Promise<void>((r) => {
            for (const res of open) res.destroy();
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      });
    });
  });
}
