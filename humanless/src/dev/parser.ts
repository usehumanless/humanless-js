/*
 * VENDORED from the Humanless API repo: humanless/src/parser.ts (commit 36442c1). Keep in sync by copying
 * the file verbatim; do not edit here. The local catcher (`humanless dev`) runs the exact same extractor as
 * api.usehumanless.com, so codes and links parsed locally match production.
 */
/**
 * Deterministic OTP / magic-link extractor. CONTRACT (other modules depend on this exact shape):
 *   parseMessage(input) -> { type, code, url }
 *
 * Regex-first, dependency-free, synchronous. Every regex here is linear (no nested quantifiers,
 * no unbounded lazy scans across the document); HTML structure is walked with indexOf.
 * Input is capped (MAX_HTML / MAX_TEXT) so worst-case work is bounded for 1MB bodies.
 */
export interface ParseInput {
  channel: "email" | "sms";
  sender?: string;
  subject?: string | null;
  text?: string | null;
  html?: string | null;
}

export interface ParseResult {
  type: "otp" | "magic_link" | "raw";
  code: string | null;
  url: string | null;
}

const MAX_HTML = 1_000_000;
const MAX_TEXT = 200_000;
const MAX_LINKS = 500;

// ───────────────────────────── entities / html → text ─────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", trade: "™",
  middot: "·", bull: "•", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”",
  ldquo: "“", zwnj: "", zwj: "", shy: "", ensp: " ", emsp: " ", thinsp: " ", laquo: "«", raquo: "»",
};

export function decodeEntities(s: string): string {
  if (s.indexOf("&") === -1) return s;
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (m, body: string) => {
    if (body[0] === "#") {
      const cp = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return m;
      try {
        return String.fromCodePoint(cp);
      } catch {
        return m;
      }
    }
    const v = NAMED_ENTITIES[body.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** Remove <tag ...>...</tag> blocks (script/style/head/comments) using indexOf: linear time. */
function stripBlocks(html: string): string {
  const lower = html.toLowerCase();
  let out = "";
  let i = 0;
  const openers: [string, string][] = [
    ["<!--", "-->"],
    ["<script", "</script"],
    ["<style", "</style"],
    ["<head", "</head"],
    ["<title", "</title"],
  ];
  const next = new Map<string, number>();
  const findNext = (needle: string, from: number): number => {
    const cached = next.get(needle);
    if (cached !== undefined && (cached === -1 || cached >= from)) return cached;
    const idx = lower.indexOf(needle, from);
    next.set(needle, idx);
    return idx;
  };
  while (i < html.length) {
    let best = -1;
    let close = "";
    let open = "";
    for (const [o, c] of openers) {
      let idx = findNext(o, i);
      // "<head" must not match "<header"
      while (idx !== -1 && o === "<head" && /[a-z]/.test(lower[idx + 5] ?? "")) idx = findNext(o, idx + 1);
      if (idx !== -1 && (best === -1 || idx < best)) {
        best = idx;
        close = c;
        open = o;
      }
    }
    if (best === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, best) + " ";
    const end = lower.indexOf(close, best + open.length);
    if (end === -1) break; // unclosed block: drop the rest
    const gt = close === "-->" ? end + 2 : lower.indexOf(">", end);
    i = gt === -1 ? html.length : gt + 1;
  }
  return out;
}

/** Zero-width / soft-hyphen characters that are sometimes injected inside codes ("48\u200b2910"). */
const INVISIBLE = /[\u00ad\u200b-\u200d\u2060\ufeff]/g;

function collapse(s: string): string {
  return s
    .replace(INVISIBLE, "")
    .replace(/[ \t\f\v\u00a0\u2007\u202f\u2000-\u200a]+/g, " ")
    .replace(/ ?\r?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Convert an HTML body to readable text (block tags become newlines, entities decoded). */
export function htmlToText(html: string): string {
  let s = stripBlocks(html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html);
  s = s.replace(/\s+/g, " ");
  s = s.replace(/<(?:br|\/p|\/div|\/tr|\/h[1-6]|\/li|\/table|\/center|hr|p|div|tr|h[1-6]|li|table)\b[^<>]*>/gi, "\n");
  s = s.replace(/<[^<>]*>/g, " ");
  return collapse(decodeEntities(s));
}

// ───────────────────────────── links ─────────────────────────────

export interface LinkCandidate {
  url: string;
  text: string;
  source: "html" | "text";
  index: number;
}

/** Extract <a href> links with their anchor text (entity-decoded) using indexOf scanning. */
export function extractHtmlLinks(html: string): LinkCandidate[] {
  const src = html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html;
  const lower = src.toLowerCase();
  const out: LinkCandidate[] = [];
  let pos = 0;
  let noMoreClose = false;
  while (out.length < MAX_LINKS) {
    const start = lower.indexOf("<a", pos);
    if (start === -1) break;
    const c = lower[start + 2];
    if (c !== " " && c !== "\t" && c !== "\n" && c !== "\r") {
      pos = start + 2;
      continue;
    }
    const gt = lower.indexOf(">", start);
    if (gt === -1) break;
    const attrs = src.slice(start + 2, gt);
    let inner = "";
    let after = gt + 1;
    if (!noMoreClose) {
      const close = lower.indexOf("</a", gt);
      if (close === -1) noMoreClose = true;
      else {
        inner = src.slice(gt + 1, close);
        after = close + 3;
      }
    }
    pos = after;
    const m = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrs);
    if (!m) continue;
    const url = decodeEntities((m[1] ?? m[2] ?? m[3] ?? "").trim());
    if (!/^https?:\/\//i.test(url)) continue;
    let text = collapse(decodeEntities(inner.replace(/<[^<>]*>/g, " "))).replace(/\n/g, " ");
    const title = /\btitle\s*=\s*"([^"]*)"/i.exec(attrs);
    if (!text && title) text = decodeEntities(title[1]!);
    out.push({ url, text, source: "html", index: start });
  }
  return out;
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;

function trimUrl(u: string): string {
  return u.replace(/[.,;:!?)\]}'"]+$/, "");
}

/** Bare URLs in plain text; the label is the text before the URL on its line (or the previous line). */
export function extractTextLinks(text: string): LinkCandidate[] {
  const out: LinkCandidate[] = [];
  URL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = URL_RE.exec(text)) !== null && out.length < MAX_LINKS) {
    const url = trimUrl(m[0]);
    const lineStart = text.lastIndexOf("\n", m.index - 1) + 1;
    let label = text.slice(lineStart, m.index).trim();
    if (!label && lineStart > 0) {
      // previous non-empty line
      let end = lineStart - 1;
      while (end > 0 && text[end - 1] === "\n") end--;
      const prevStart = text.lastIndexOf("\n", end - 1) + 1;
      label = text.slice(prevStart, end).trim();
    }
    if (label.length > 40) label = label.slice(-40);
    out.push({ url, text: label, source: "text", index: m.index });
  }
  return out;
}

const TEXT_POS = /\b(?:verify|verification|confirm|confirmation|magic link|log ?in|login|sign ?in|sign-in|authenticate|activate|validate)\b/i;
const TEXT_NEG =
  /\b(?:unsubscribe|opt[ -]?out|preferences|privacy|terms|help|support|view (?:this email )?in (?:your )?browser|view online|blog|password|remove|report|policy|policies|legal|community|download)\b/i;
const URL_POS = /verify|verification|confirm|magic|login|log-in|signin|sign-in|sign_in|\/auth(?=[\/?#=&]|$)|token=|activate|callback|[?&]otp=/i;
/** Password-reset actions are actionable links even though "password" is otherwise a footer word. */
const TEXT_RESET = /\breset (?:your |my )?password\b|\bpassword reset\b|\b(?:choose|set) (?:a )?new password\b/i;
const URL_RESET = /reset[-_]?password|password[-_/]?reset|\/reset(?=[\/?#]|$)/i;
const URL_NEG =
  /unsubscribe|\/download|apps\.apple\.com|play\.google\.com|optout|opt-out|preferences|\/profile\?|privacy|\/terms|\/legal|help\.|\/help|support\.|\/support|campaign-archive|\/blog|\/wf\/open|track\/open|\/settings|docs\.|\/articles\/|facebook\.com|twitter\.com|x\.com\/|instagram\.com|linkedin\.com|youtube\.com|tiktok\.com|\.(?:png|gif|jpe?g|svg|webp)(?:\?|$)/i;
/** ESP click-trackers whose wrapped URL carries no readable destination: rely on anchor text only. */
const OPAQUE_TRACKER = /\/ls\/click\b|list-manage\.com\/track\/click|\/track\/click\?|mandrillapp\.com\/track|\/c\/[A-Za-z0-9_-]{20,}/i;
const AWSTRACK = /awstrack\.me\/L\d\/([^/]+)/i;

function destinationOf(url: string): string | null {
  if (OPAQUE_TRACKER.test(url)) return null;
  const aws = AWSTRACK.exec(url);
  if (aws) {
    try {
      return decodeURIComponent(aws[1]!);
    } catch {
      return aws[1]!;
    }
  }
  return url;
}

export function scoreLink(link: LinkCandidate): number {
  let score = 0;
  const dest = destinationOf(link.url);
  if (dest !== null) {
    if (URL_NEG.test(dest)) score -= 10;
    else if (URL_POS.test(dest) || URL_RESET.test(dest)) score += 2;
  }
  if (link.text) {
    if (TEXT_RESET.test(link.text)) score += 4;
    else if (TEXT_NEG.test(link.text)) score -= 10;
    else if (TEXT_POS.test(link.text)) score += 4;
  }
  return score;
}

const LINK_THRESHOLD = 2;

function bestLink(links: LinkCandidate[]): string | null {
  let best: LinkCandidate | null = null;
  let bestScore = -Infinity;
  for (const l of links) {
    const s = scoreLink(l);
    if (s > bestScore) {
      best = l;
      bestScore = s;
    }
  }
  return best && bestScore >= LINK_THRESHOLD ? best.url : null;
}

// ───────────────────────────── codes ─────────────────────────────

// Localized: es/pt "código", it "codice", de compounds ("Bestätigungscode"), fr/nl "code" already covered.
const STRONG_KW =
  /\b(?:code|codes|otp|passcode|pin|one[- ]time|2fa|mfa|c[oó]digo|codice|(?:best[aä]tigungs|sicherheits|anmelde|verifizierungs|zugangs|einmal|login|bevestigings|verificatie)code)(?![\p{L}\p{N}_])/giu;
/** "code" used for promotions / addresses, not authentication. */
const NON_AUTH_CODE = /\b(?:promo|promotional|discount|coupon|voucher|gift ?card|referral|invite|invitation|offer|zip|postal|area|bar|qr|source|tracking|redeem)[ \t]*$/i;
const WEAK_KW = /\b(?:verify|verification|verifying|confirm|confirmation|verificaci[oó]n|verifica[cç][aã]o|v[eé]rification|best[aä]tigung)(?![\p{L}\p{N}_])/giu;
const CODE_RE = /(?<!\d)(?:\d{3}[- ]\d{3}|\d{4}[- ]\d{4}|\d{4,8})(?!\d)/g;
const STRONG_BEFORE = 160;
const STRONG_AFTER = 60;
const WEAK_WINDOW = 30;

const REJECT_PREFIX =
  /(?:\bending(?: in)?|\blast ?(?:4|four)|\b(?:order|ticket|invoice|case|policy|acct|account|ref|reference|tracking|suite|ste|apt|unit|box|pmb|no\.?|number|issue)[ \t]*[#:]?|©|\bcopyright(?: ©)?|\bport|\$|€|£)[ \t]*$/i;

const UNIT_SUFFIX = /^[ \t]?(?:min(?:ute)?s?|sec(?:ond)?s?|hours?|hrs?|days?|weeks?|months?|years?|yen|usd|eur|gbp|dollars?|euros?|points?|pts|miles?|km|kg|mb|gb|ms)\b/i;

function isWordChar(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9_]/.test(c);
}

interface Kw {
  start: number;
  end: number;
  strong: boolean;
}

/** Remove URLs and e-mail addresses so digits inside them are never candidates. */
function blankUrls(t: string): string {
  return t.replace(URL_RE, (m) => " ".repeat(m.length)).replace(/[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g, (m) => " ".repeat(m.length));
}

const MAX_KWS = 20_000;
const MAX_CANDIDATES = 50_000;

function firstKwAtOrAfter(kws: Kw[], pos: number): number {
  let lo = 0;
  let hi = kws.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (kws[mid]!.start < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Codes rendered one digit per cell/span ("4 8 2 9 1 0") become a line of single spaced digits after
 * html→text. Join such a line (4-8 digits, nothing else on the line) into one token, keeping length.
 */
function joinSpacedDigits(t: string): string {
  return t.replace(/(^|\n)([ \t]*)(\d(?:[ \t]\d){3,7})(?=[ \t]*(?:\n|$))/g, (_m, nl: string, ws: string, run: string) => {
    const digits = run.replace(/[ \t]/g, "");
    return nl + ws + digits + " ".repeat(run.length - digits.length);
  });
}

/** Find the most likely one-time code in plain text. Returns digits only, or null. */
export function findCode(rawText: string): string | null {
  const clipped = rawText.length > MAX_TEXT ? rawText.slice(0, MAX_TEXT) : rawText;
  const t = joinSpacedDigits(blankUrls(clipped.replace(INVISIBLE, "").replace(/[\u00a0\u2007\u202f]/g, " ")));
  const kws: Kw[] = [];
  for (const [re, strong] of [[STRONG_KW, true], [WEAK_KW, false]] as const) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(t)) !== null && kws.length < MAX_KWS) {
      if (strong && /^codes?$/i.test(m[0]) && NON_AUTH_CODE.test(t.slice(Math.max(0, m.index - 24), m.index))) continue;
      kws.push({ start: m.index, end: m.index + m[0].length, strong });
    }
  }
  if (kws.length === 0) return null;
  kws.sort((a, b) => a.start - b.start);

  let best: string | null = null;
  let bestScore = Infinity;
  CODE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = CODE_RE.exec(t)) !== null && n++ < MAX_CANDIDATES) {
    const start = m.index;
    const end = start + m[0].length;
    const prev = t[start - 1];
    const next = t[end];
    if (isWordChar(prev) || isWordChar(next)) continue;
    if (prev === "-") {
      // allow a single-letter prefix like "G-123456"
      if (!(/[A-Z]/.test(t[start - 2] ?? "") && !isWordChar(t[start - 3]))) continue;
    } else if (prev === "#") {
      // Apple origin-bound format "@domain.com #123456"
      if (!/@[\w.-]+ #$/.test(t.slice(Math.max(0, start - 80), start))) continue;
    } else if (prev !== undefined && /[.,/:+%$€£=&?]/.test(prev)) continue;
    if (next !== undefined && /[/%]/.test(next)) continue;
    if (next !== undefined && /[-:.,]/.test(next) && /\d/.test(t[end + 1] ?? "")) continue;
    const before = t.slice(Math.max(0, start - 30), start);
    if (REJECT_PREFIX.test(before)) continue;
    if (/\([0-9]{3}\)\s?$/.test(before)) continue; // "(415) 555..." phone
    if (/\+\d{1,4}(?:[ .-]\d{1,5}){0,3}[ .-]$/.test(before)) continue; // "+44 7700 900123" intl phone
    if (UNIT_SUFFIX.test(t.slice(end, end + 12))) continue; // "1440 minutes", "5000 yen"
    const digits = m[0].replace(/[- ]/g, "");
    if (digits.length === 5 && /\b[A-Z]{2} $/.test(before)) continue; // "CA 94107" zip
    if (/\b[A-Z]{2} \d{5}-$/.test(before)) continue; // zip+4 suffix

    let dist = Infinity;
    // kws is sorted by start: only keywords starting within [start - STRONG_BEFORE - 40, end + STRONG_AFTER] can qualify.
    for (let i = firstKwAtOrAfter(kws, start - STRONG_BEFORE - 40); i < kws.length && kws[i]!.start <= end + STRONG_AFTER; i++) {
      const k = kws[i]!;
      let d: number;
      if (k.end <= start) {
        d = start - k.end;
        if (d > (k.strong ? STRONG_BEFORE : WEAK_WINDOW)) continue;
      } else if (k.start >= end) {
        d = k.start - end;
        if (d > (k.strong ? STRONG_AFTER : WEAK_WINDOW)) continue;
      } else continue;
      if (!k.strong) d += 10;
      if (d < dist) dist = d;
    }
    if (dist === Infinity) continue;
    if (digits.length === 4) {
      const v = Number(digits);
      // looks like a year: only accept when glued to a keyword ("code is 2031")
      if (v >= 1900 && v <= 2099) {
        if (dist > 20) continue;
        dist += 80;
      }
    }
    if (dist < bestScore) {
      bestScore = dist;
      best = digits;
    }
  }
  return best;
}

// ───────────────────────────── entry point ─────────────────────────────

export function parseMessage(input: ParseInput): ParseResult {
  const subject = (input.subject ?? "").slice(0, 1000);
  const text = input.text ? (input.text.length > MAX_TEXT ? input.text.slice(0, MAX_TEXT) : input.text) : "";
  const html = input.html ?? "";

  let htmlText: string | null = null;
  const getHtmlText = () => (htmlText ??= html ? htmlToText(html) : "");

  let code = findCode(`${subject}\n\n${text}`);
  if (code === null && html) code = findCode(`${subject}\n\n${getHtmlText()}`);

  const links: LinkCandidate[] = [];
  if (html) links.push(...extractHtmlLinks(html));
  if (text) links.push(...extractTextLinks(text));
  else if (html && links.length === 0) links.push(...extractTextLinks(getHtmlText()));
  const url = bestLink(links);

  if (code !== null) return { type: "otp", code, url };
  if (url !== null) return { type: "magic_link", code: null, url };
  return { type: "raw", code: null, url: null };
}
