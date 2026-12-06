/** The inbox page served at / by `humanless dev`. One self-contained HTML document (no external requests). */
export const INBOX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>humanless dev · local inbox</title>
<style>
  :root {
    --bg: #000; --bg-1: #0a0a0a; --bg-2: #121212; --line: rgba(255,255,255,.12); --line-2: rgba(255,255,255,.22);
    --fg: #fff; --fg-2: #c8c8c8; --fg-3: #8a8a8a; --accent: #2f5bff;
    --mono: ui-monospace, "JetBrains Mono", SFMono-Regular, Menlo, Consolas, monospace;
    --sans: Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif;
  }
  * { box-sizing: border-box; border-radius: 0 !important; }
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--fg); font: 14px/1.5 var(--sans); }
  a { color: var(--fg); text-decoration-color: var(--accent); text-underline-offset: 3px; }
  .label { font: 500 11px/1 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--fg-3); }
  .mono { font-family: var(--mono); }
  #mail-title { text-transform: none; letter-spacing: 0; font-size: 12px; }
  header { display: flex; align-items: center; gap: 24px; padding: 14px 20px; border-bottom: 1px solid var(--line); }
  header .brand { font: 600 15px/1 var(--sans); letter-spacing: -.01em; }
  header .brand b { display: inline-block; width: 9px; height: 9px; background: var(--accent); margin-right: 9px; vertical-align: 1px; }
  header .meta { display: flex; gap: 20px; flex-wrap: wrap; }
  header .meta span { color: var(--fg-2); font: 12px var(--mono); }
  header .spacer { flex: 1; }
  button { font: 500 11px/1 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--fg); background: transparent;
    border: 1px solid var(--line-2); padding: 8px 12px; cursor: pointer; }
  button:hover { border-color: var(--accent); }
  button.primary { background: var(--accent); border-color: var(--accent); }
  main { display: grid; grid-template-columns: 300px 380px 1fr; height: calc(100% - 50px); }
  section { border-right: 1px solid var(--line); overflow: auto; min-width: 0; }
  section:last-child { border-right: 0; }
  .head { position: sticky; top: 0; background: var(--bg); padding: 12px 16px; border-bottom: 1px solid var(--line); display: flex; justify-content: space-between; align-items: center; }
  .row { padding: 12px 16px; border-bottom: 1px solid var(--line); cursor: pointer; border-left: 2px solid transparent; }
  .row:hover { background: var(--bg-1); }
  .row.sel { background: var(--bg-2); border-left-color: var(--accent); }
  .row .addr { font: 12.5px var(--mono); color: var(--fg); word-break: break-all; }
  .row .sub { color: var(--fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row .small { font: 11.5px var(--mono); color: var(--fg-3); margin-top: 4px; display: flex; gap: 10px; flex-wrap: wrap; }
  .tag { font: 500 10.5px/1 var(--mono); letter-spacing: .06em; text-transform: uppercase; padding: 3px 5px; border: 1px solid var(--line-2); color: var(--fg-2); }
  .tag.code { border-color: var(--accent); color: var(--fg); }
  .tag.off { color: var(--fg-3); }
  .empty { padding: 28px 16px; color: var(--fg-3); }
  .empty code, .detail code { font: 12px var(--mono); color: var(--fg); background: var(--bg-2); padding: 1px 5px; }
  .detail { padding: 20px 24px; }
  .detail h1 { font: 600 20px/1.3 var(--sans); letter-spacing: -.02em; margin: 6px 0 18px; }
  .kv { display: grid; grid-template-columns: 110px 1fr; gap: 8px 16px; margin-bottom: 20px; }
  .kv div:nth-child(odd) { padding-top: 3px; }
  .kv div:nth-child(even) { font: 12.5px var(--mono); color: var(--fg-2); word-break: break-all; }
  .extract { border: 1px solid var(--accent); padding: 16px; margin-bottom: 20px; display: flex; gap: 24px; align-items: center; flex-wrap: wrap; }
  .extract .big { font: 600 30px/1 var(--mono); letter-spacing: .12em; }
  .extract .url { font: 12.5px var(--mono); word-break: break-all; }
  .tabs { display: flex; gap: 0; border-bottom: 1px solid var(--line); margin-bottom: 0; }
  .tabs button { border: 0; border-bottom: 2px solid transparent; color: var(--fg-3); padding: 10px 14px; }
  .tabs button.on { color: var(--fg); border-bottom-color: var(--accent); }
  iframe { width: 100%; height: 60vh; border: 1px solid var(--line); background: #fff; }
  pre { white-space: pre-wrap; word-break: break-word; font: 12.5px/1.6 var(--mono); color: var(--fg-2); border: 1px solid var(--line); padding: 14px; margin: 0; }
  .tabpane { padding-top: 14px; }
  @media (max-width: 1000px) { main { grid-template-columns: 1fr; height: auto; } section { border-right: 0; border-bottom: 1px solid var(--line); max-height: none; } }
</style>
</head>
<body>
<header>
  <div class="brand"><b></b>humanless dev</div>
  <div class="meta">
    <span id="m-smtp">smtp</span>
    <span id="m-api">api</span>
    <span id="m-domain">domain</span>
  </div>
  <div class="spacer"></div>
  <button id="new-id" class="primary" title="Create an email identity, like POST /v1/identities">New identity</button>
  <button id="clear" title="Delete all caught mail (identities stay)">Clear mail</button>
</header>
<main>
  <section>
    <div class="head"><span class="label">Inboxes</span><span class="label" id="n-ids"></span></div>
    <div id="ids"></div>
  </section>
  <section>
    <div class="head"><span class="label" id="mail-title">All mail</span><span class="label" id="n-mail"></span></div>
    <div id="mails"></div>
  </section>
  <section id="detail"><div class="empty">Select a message.</div></section>
</main>
<script>
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const ago = (iso) => { const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000)); return s < 60 ? s + "s ago" : s < 3600 ? Math.floor(s / 60) + "m ago" : Math.floor(s / 3600) + "h ago"; };
  let state = null, selId = "all", selMail = null, tab = "html";

  async function load() {
    const r = await fetch("/_dev/state");
    state = await r.json();
    render();
  }

  function render() {
    $("#m-smtp").textContent = "smtp " + state.smtp;
    $("#m-api").textContent = "api " + state.api;
    $("#m-domain").textContent = "@" + state.domain;
    const ids = state.identities;
    $("#n-ids").textContent = ids.length;
    const all = '<div class="row ' + (selId === "all" ? "sel" : "") + '" data-id="all"><div class="addr">All mail</div><div class="small"><span>any address</span><span>' + state.mails.length + ' msg</span></div></div>';
    $("#ids").innerHTML = all + (ids.length ? ids.map((i) => {
      const st = i.status !== "active" ? '<span class="tag off">' + esc(i.status) + "</span>" : "";
      const totp = i.channels.includes("totp") ? '<span class="tag">totp</span>' : "";
      return '<div class="row ' + (selId === i.identity_id ? "sel" : "") + '" data-id="' + esc(i.identity_id) + '"><div class="addr">' + esc(i.email ?? "(totp only)") + '</div><div class="small"><span>' + i.message_count + " msg</span>" + totp + st + "<span>" + ago(i.created_at) + "</span></div></div>";
    }).join("") : '<div class="empty">No identities yet. Create one with the SDK (<code>createIdentity</code>) or the button above. Mail to any other address still shows under All mail.</div>');

    const mails = state.mails.filter((m) => selId === "all" || m.identity_ids.includes(selId)).slice().reverse();
    const sel = ids.find((i) => i.identity_id === selId);
    $("#mail-title").textContent = sel ? sel.email ?? sel.identity_id : "All mail";
    $("#n-mail").textContent = mails.length;
    $("#mails").innerHTML = mails.length ? mails.map((m) => {
      const ex = m.code ? '<span class="tag code">' + esc(m.code) + "</span>" : m.url ? '<span class="tag code">link</span>' : '<span class="tag off">raw</span>';
      return '<div class="row ' + (selMail === m.id ? "sel" : "") + '" data-mail="' + esc(m.id) + '"><div class="sub">' + esc(m.subject || "(no subject)") + '</div><div class="small">' + ex + "<span>" + esc(m.sender) + "</span><span>" + ago(m.received_at) + "</span></div></div>";
    }).join("") : '<div class="empty">Nothing yet. Point your app\\'s SMTP at <code>localhost:' + esc(state.smtp.split(":").pop()) + "</code> and send something.</div>";
  }

  async function showMail(id) {
    selMail = id;
    render();
    const r = await fetch("/_dev/mails/" + encodeURIComponent(id));
    if (!r.ok) { $("#detail").innerHTML = '<div class="empty">Message not found.</div>'; return; }
    const m = await r.json();
    if (!m.html && tab === "html") tab = "text";
    const ex = m.code || m.url ? '<div class="extract">' + (m.code ? '<div><div class="label">Code</div><div class="big">' + esc(m.code) + "</div></div>" : "") + (m.url ? '<div style="flex:1;min-width:0"><div class="label">Link</div><div class="url"><a href="' + esc(m.url) + '" target="_blank" rel="noopener noreferrer">' + esc(m.url) + "</a></div></div>" : "") + "</div>" : "";
    const pane = tab === "html" && m.html ? '<iframe sandbox="" referrerpolicy="no-referrer" src="/_dev/mails/' + encodeURIComponent(m.id) + '/html"></iframe>'
      : tab === "json" ? "<pre>" + esc(JSON.stringify(m.message, null, 2)) + "</pre>"
      : "<pre>" + esc(m.text ?? "(no text part)") + "</pre>";
    $("#detail").innerHTML = '<div class="detail"><div class="label">Type: ' + esc(m.type) + "</div><h1>" + esc(m.subject || "(no subject)") + "</h1>" + ex +
      '<div class="kv"><div class="label">From</div><div>' + esc(m.from ?? m.sender) + '</div><div class="label">To</div><div>' + esc(m.recipients.join(", ")) + '</div><div class="label">Received</div><div>' + esc(m.received_at) + '</div><div class="label">Identity</div><div>' + esc(m.identity_ids.join(", ") || "none (no identity has this address)") + "</div></div>" +
      '<div class="tabs">' + (m.html ? '<button data-tab="html" class="' + (tab === "html" ? "on" : "") + '">HTML</button>' : "") + '<button data-tab="text" class="' + (tab === "text" ? "on" : "") + '">Text</button><button data-tab="json" class="' + (tab === "json" ? "on" : "") + '">API response</button></div><div class="tabpane">' + pane + "</div></div>";
  }

  document.addEventListener("click", async (e) => {
    const row = e.target.closest("[data-id]");
    if (row) { selId = row.dataset.id; render(); return; }
    const mr = e.target.closest("[data-mail]");
    if (mr) { showMail(mr.dataset.mail); return; }
    const t = e.target.closest("[data-tab]");
    if (t) { tab = t.dataset.tab; if (selMail) showMail(selMail); }
  });
  $("#clear").onclick = async () => { await fetch("/_dev/reset", { method: "POST" }); selMail = null; $("#detail").innerHTML = '<div class="empty">Select a message.</div>'; load(); };
  $("#new-id").onclick = async () => { const r = await fetch("/_dev/identities", { method: "POST" }); const i = await r.json(); selId = i.identity_id; load(); };

  const es = new EventSource("/_dev/events");
  es.onmessage = () => load();
  load();
  setInterval(() => state && render(), 15000);
})();
</script>
</body>
</html>
`;
