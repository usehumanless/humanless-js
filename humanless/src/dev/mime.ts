/**
 * Minimal RFC 5322 / MIME reader for the local catcher: enough to turn what a transactional mailer sends
 * (nodemailer, SES/SendGrid SDK test transports, Rails/Django/Laravel mailers) into { subject, from, text, html }.
 * Handles header folding, RFC 2047 encoded words, nested multipart, base64 and quoted-printable, and any
 * charset Node's TextDecoder knows. Attachments are skipped. Dependency-free.
 */

export interface ParsedMail {
  subject: string | null;
  /** The From header as written (display name and address). */
  from: string | null;
  /** Just the address from the From header, if one could be found. */
  fromAddress: string | null;
  to: string | null;
  messageId: string | null;
  date: string | null;
  text: string | null;
  html: string | null;
}

type Headers = Map<string, string[]>;

/** Split a raw part into its header block and body (at the first empty line). */
function splitHead(raw: string): { head: string; body: string } {
  const m = /\r?\n\r?\n/.exec(raw);
  if (!m) return { head: raw, body: "" };
  return { head: raw.slice(0, m.index), body: raw.slice(m.index + m[0].length) };
}

export function parseHeaders(head: string): Headers {
  const out: Headers = new Map();
  const unfolded = head.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const name = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    const list = out.get(name) ?? [];
    list.push(value);
    out.set(name, list);
  }
  return out;
}

const first = (h: Headers, name: string): string | null => h.get(name)?.[0] ?? null;

/** `text/html; charset="utf-8"; boundary=x` -> { value: "text/html", params: { charset, boundary } } */
export function parseParams(v: string | null): { value: string; params: Record<string, string> } {
  if (!v) return { value: "", params: {} };
  const parts = v.split(";");
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) {
    const i = p.indexOf("=");
    if (i === -1) continue;
    let val = p.slice(i + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) val = val.slice(1, -1).replace(/\\(.)/g, "$1");
    params[p.slice(0, i).trim().toLowerCase().replace(/\*$/, "")] = val;
  }
  return { value: parts[0]!.trim().toLowerCase(), params };
}

function decodeBytes(bytes: Uint8Array, charset: string | undefined): string {
  const cs = (charset || "utf-8").trim().toLowerCase();
  try {
    return new TextDecoder(cs === "us-ascii" || cs === "ascii" ? "utf-8" : cs).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** The raw message is read as latin1 ("binary") so every byte survives until we know the charset. */
const latin1Bytes = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, "latin1"));

export function decodeQuotedPrintable(s: string): Uint8Array {
  const noSoft = s.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < noSoft.length; i++) {
    const c = noSoft.charCodeAt(i);
    if (c === 0x3d /* = */ && /^[0-9A-Fa-f]{2}$/.test(noSoft.slice(i + 1, i + 3))) {
      out.push(parseInt(noSoft.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(c & 0xff);
  }
  return Uint8Array.from(out);
}

function decodeBody(body: string, encoding: string | null, charset: string | undefined): string {
  const enc = (encoding ?? "").trim().toLowerCase();
  if (enc === "base64") return decodeBytes(Uint8Array.from(Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ""), "base64")), charset);
  if (enc === "quoted-printable") return decodeBytes(decodeQuotedPrintable(body), charset);
  return decodeBytes(latin1Bytes(body), charset);
}

/** RFC 2047: =?utf-8?B?...?= and =?iso-8859-1?Q?...?= (adjacent encoded words are joined without the space). */
export function decodeWords(v: string): string {
  return v
    .replace(/(=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)\s+(?==\?)/g, "$1")
    .replace(/=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g, (_m, charset: string, enc: string, text: string) => {
      const cs = charset.split("*")[0]!; // RFC 2231 language suffix
      if (enc.toUpperCase() === "B") return decodeBytes(Uint8Array.from(Buffer.from(text, "base64")), cs);
      return decodeBytes(decodeQuotedPrintable(text.replace(/_/g, " ")), cs);
    });
}

/** Header values may carry raw 8-bit UTF-8 (SMTPUTF8); we read latin1, so re-decode those bytes. */
function headerText(v: string | null): string | null {
  if (v === null) return null;
  return decodeWords(/[\x80-\xff]/.test(v) ? decodeBytes(latin1Bytes(v), "utf-8") : v);
}

/** First address in a header like `"Acme" <no-reply@acme.test>` or `no-reply@acme.test`. */
export function addressOf(v: string | null): string | null {
  if (!v) return null;
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(v);
  if (angle) return angle[1]!;
  const bare = /[^\s<>"',;:]+@[^\s<>"',;:]+/.exec(v);
  return bare ? bare[0] : null;
}

interface Collected {
  text: string[];
  html: string[];
}

const MAX_DEPTH = 10;

function walk(raw: string, acc: Collected, depth: number): Headers {
  const { head, body } = splitHead(raw);
  const h = parseHeaders(head);
  if (depth > MAX_DEPTH) return h;
  const ct = parseParams(first(h, "content-type") ?? "text/plain");
  const disposition = parseParams(first(h, "content-disposition")).value;
  const encoding = first(h, "content-transfer-encoding");

  if (ct.value.startsWith("multipart/") && ct.params.boundary) {
    const b = "--" + ct.params.boundary;
    // Drop the epilogue after the closing boundary, then split on boundary lines; [0] is the preamble.
    const close = new RegExp(`(?:^|\\r?\\n)${escapeRe(b)}--`).exec(body);
    const inner = close ? body.slice(0, close.index) : body;
    const sections = inner.split(new RegExp(`(?:^|\\r?\\n)${escapeRe(b)}[ \\t]*(?:\\r?\\n|$)`));
    for (const s of sections.slice(1)) if (s.trim()) walk(s, acc, depth + 1);
    return h;
  }
  if (ct.value === "message/rfc822") {
    walk(decodeBody(body, encoding, "latin1"), acc, depth + 1);
    return h;
  }
  if (disposition === "attachment") return h;
  if (ct.value === "text/html") acc.html.push(decodeBody(body, encoding, ct.params.charset));
  else if (ct.value === "text/plain" || ct.value === "") acc.text.push(decodeBody(body, encoding, ct.params.charset));
  return h;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Parse a raw RFC 5322 message (as received over SMTP DATA, already dot-unstuffed). */
export function parseMail(raw: string | Uint8Array): ParsedMail {
  const s = typeof raw === "string" ? raw : Buffer.from(raw).toString("latin1");
  const acc: Collected = { text: [], html: [] };
  const h = walk(s, acc, 0);
  const from = headerText(first(h, "from"));
  return {
    subject: headerText(first(h, "subject")),
    from,
    fromAddress: addressOf(from),
    to: headerText(first(h, "to")),
    messageId: first(h, "message-id"),
    date: first(h, "date"),
    text: acc.text.length ? acc.text.join("\n\n") : null,
    html: acc.html.length ? acc.html.join("\n") : null,
  };
}
