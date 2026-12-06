/**
 * In-memory saved logins + browser sessions for the fake APIs (humanless and @usehumanless/playwright tests), mirroring
 * the app repo's src/api/savedLoginsRoutes.ts: origin URL-encoded in the path, passwords/states only returned by the
 * single-item GET (403 forbidden + required_permission "secrets" when `secrets` is false), 404 login_not_found /
 * session_not_found, 410 session_expired.
 */
import type { Identity } from "../src/index.js";

const ok = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const err = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
  new Response(JSON.stringify({ error: { code, message, ...(details ? { details } : {}) } }), { status, headers: { "content-type": "application/json" } });

export class FakeVault {
  /** By `${identityId} ${origin}` (origin as decoded from the path). */
  logins = new Map<string, { username: string | null; password: string | null; notes: string | null; generated: boolean }>();
  sessions = new Map<string, { state: unknown; expires_at: string | null }>();
  /** false = the key lacks the "secrets" permission (GET of one login / session answers 403). */
  secrets = true;

  /** Answers a /v1/identities/:id/(logins|sessions)... request, or null for any other path. */
  handle(path: string, method: string, body: any, identities: Map<string, Identity>): Response | null {
    const m = /^\/v1\/identities\/([^/]+)\/(logins|sessions)(?:\/([^/]+)(\/generate-password)?)?$/.exec(path);
    if (!m) return null;
    const [, id, kind, enc, gen] = m;
    const idn = identities.get(id!);
    if (!idn) return err(404, "not_found", "Identity not found");
    if (idn.status !== "active") return err(410, "identity_ended", "Identity has been deleted or has expired");
    const origin = enc ? decodeURIComponent(enc) : undefined;
    const k = `${id} ${origin}`;
    const base = { identity_id: id, origin, identity_expires_at: idn.expires_at };
    const forbidden = () => err(403, "forbidden", "missing secrets", { required_permission: "secrets" });
    if (kind === "logins") {
      const view = (l: { username: string | null; notes: string | null; password: string | null; generated: boolean }) => ({
        ...base,
        username: l.username,
        notes: l.notes,
        has_password: l.password !== null,
        password_generated: l.generated,
      });
      if (!origin) return ok({ logins: [...this.logins].filter(([key]) => key.startsWith(`${id} `)).map(([key, l]) => ({ ...view(l), origin: key.slice(id!.length + 1) })) });
      if (gen && method === "POST") {
        const password = "fake-generated-passw0rd!";
        const l = { username: body?.username ?? this.logins.get(k)?.username ?? null, notes: this.logins.get(k)?.notes ?? null, password, generated: true };
        this.logins.set(k, l);
        return ok({ ...view(l), password }, 201);
      }
      if (method === "PUT") {
        const prev = this.logins.get(k) ?? { username: null, notes: null, password: null, generated: false };
        const l = {
          username: body.username !== undefined ? body.username : prev.username,
          notes: body.notes !== undefined ? body.notes : prev.notes,
          password: body.password !== undefined ? body.password : prev.password,
          generated: body.password !== undefined ? false : prev.generated,
        };
        this.logins.set(k, l);
        return ok(view(l));
      }
      if (method === "DELETE") return ok({ identity_id: id, origin, deleted: this.logins.delete(k) });
      if (!this.secrets) return forbidden();
      const l = this.logins.get(k);
      return l ? ok({ ...view(l), password: l.password }) : err(404, "login_not_found", "No saved login");
    }
    const sview = (s: { state: any; expires_at: string | null }) => ({
      ...base,
      size_bytes: JSON.stringify(s.state).length,
      cookie_count: s.state.cookies.length,
      origin_count: s.state.origins.length,
      saved_at: new Date().toISOString(),
      expires_at: s.expires_at,
      available_until: s.expires_at ?? idn.expires_at,
      last_read_at: null,
    });
    if (!origin) return ok({ sessions: [...this.sessions].filter(([key]) => key.startsWith(`${id} `)).map(([key, s]) => ({ ...sview(s), origin: key.slice(id!.length + 1) })) });
    if (method === "PUT") {
      const s = { state: body.storage_state, expires_at: body.expires_at ?? null };
      this.sessions.set(k, s);
      return ok(sview(s));
    }
    if (method === "DELETE") return ok({ identity_id: id, origin, deleted: this.sessions.delete(k) });
    if (!this.secrets) return forbidden();
    const s = this.sessions.get(k);
    if (!s) return err(404, "session_not_found", "No saved session");
    if (s.expires_at && Date.parse(s.expires_at) <= Date.now()) {
      this.sessions.delete(k);
      return err(410, "session_expired", "Session expired");
    }
    return ok({ ...sview(s), storage_state: s.state });
  }
}
