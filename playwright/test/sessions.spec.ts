import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { FakeApi } from "./fake-api.js";
import { test, expect } from "../src/index.js";

// Real browser, tiny local site, in-memory Humanless API: sign up with a generated password, save the session,
// restore it in a new browser context (signed in without the form), then sign in again from the saved login.
const api = new FakeApi();
test.use({ humanlessOptions: { apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch } });

let server: Server;
let SITE = "";
const accounts = new Map<string, string>(); // email -> password
const sessions = new Map<string, string>(); // sid -> email

const page = (body: string) => `<!doctype html><meta charset="utf-8"><title>Tiny</title><body>${body}</body>`;
const form = (action: string, button: string) =>
  page(`<form method="post" action="${action}"><input id="email" name="email"><input id="password" name="password" type="password"><button>${button}</button></form>`);

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    const signedIn = sid ? sessions.get(sid) : undefined;
    const html = (s: string, status = 200, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
      res.end(s);
    };
    if (req.method === "POST") {
      let raw = "";
      for await (const c of req) raw += c;
      const f = new URLSearchParams(raw);
      const email = f.get("email") ?? "";
      const password = f.get("password") ?? "";
      if (url.pathname === "/signup") accounts.set(email, password);
      if (accounts.get(email) !== password) return html(page("Wrong email or password"), 401);
      const newSid = randomBytes(16).toString("hex");
      sessions.set(newSid, email);
      return html("", 303, { location: "/account", "set-cookie": `sid=${newSid}; HttpOnly; Path=/; SameSite=Lax; Max-Age=3600` });
    }
    if (url.pathname === "/signup") return html(form("/signup", "Sign up"));
    if (url.pathname === "/login") return html(form("/login", "Sign in"));
    if (url.pathname === "/account") {
      if (!signedIn) return html("", 302, { location: "/login" });
      // The app keeps a client-side preference in localStorage (restored with the session).
      return html(
        page(
          `<p id="who">Signed in as ${signedIn}</p><p id="pref"></p>` +
            `<script>if (!localStorage.getItem("theme")) localStorage.setItem("theme", "set-on-first-visit");` +
            `document.getElementById("pref").textContent = "theme: " + localStorage.getItem("theme");</script>`,
        ),
      );
    }
    return html(page("not found"), 404);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  SITE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => new Promise<void>((r) => server.close(() => r())));

test("sign up once, save the session, restore it in a new context, sign in again from the saved login", async ({ browser, inbox }) => {
  // 1. Generated password, stored on the identity.
  const { password } = await inbox.logins.generatePassword(SITE, { username: inbox.email });
  expect(password.length).toBeGreaterThanOrEqual(12);

  // 2. Sign up in a first context and save its session.
  const first = await browser.newContext();
  const p1 = await first.newPage();
  await p1.goto(`${SITE}/signup`);
  await p1.fill("#email", inbox.email);
  await p1.fill("#password", password);
  await p1.click("button");
  await expect(p1.locator("#who")).toHaveText(`Signed in as ${inbox.email}`);
  await p1.evaluate(() => localStorage.setItem("theme", "dark"));
  const saved = await inbox.saveSession(first, SITE);
  expect(saved.cookie_count).toBe(1);
  await first.close();

  // 3. A fresh context is signed out...
  const cold = await browser.newContext();
  const p0 = await cold.newPage();
  await p0.goto(`${SITE}/account`);
  await expect(p0).toHaveURL(`${SITE}/login`);
  await cold.close();

  // 4. ...until the saved session is restored into it: cookies and localStorage come back.
  const second = await browser.newContext();
  expect(await inbox.restoreSession(second, SITE)).toBe(true);
  const p2 = await second.newPage();
  await p2.goto(`${SITE}/account`);
  await expect(p2.locator("#who")).toHaveText(`Signed in as ${inbox.email}`);
  await expect(p2.locator("#pref")).toHaveText("theme: dark");
  // The app's own later changes are kept across reloads (localStorage is restored once per context).
  await p2.evaluate(() => localStorage.setItem("theme", "light"));
  await p2.reload();
  await expect(p2.locator("#pref")).toHaveText("theme: light");
  await second.close();

  // 5. Same thing through newContext({ storageState }).
  const third = await browser.newContext({ storageState: await inbox.storageState(SITE) });
  const p3 = await third.newPage();
  await p3.goto(`${SITE}/account`);
  await expect(p3.locator("#who")).toHaveText(`Signed in as ${inbox.email}`);
  await expect(p3.locator("#pref")).toHaveText("theme: dark");
  await third.close();

  // 6. Session gone (e.g. signed out): restore reports false and sign-in uses the saved login instead.
  await inbox.sessions.delete(SITE);
  const fourth = await browser.newContext();
  expect(await inbox.restoreSession(fourth, SITE)).toBe(false);
  const login = await inbox.logins.get(SITE);
  expect(login.username).toBe(inbox.email);
  const p4 = await fourth.newPage();
  await p4.goto(`${SITE}/login`);
  await p4.fill("#email", login.username!);
  await p4.fill("#password", login.password!);
  await p4.click("button");
  await expect(p4.locator("#who")).toHaveText(`Signed in as ${inbox.email}`);
  await fourth.close();
});

test("restoreSession needs the secrets permission and says so", async ({ browser, inbox }) => {
  await inbox.sessions.save(SITE, { cookies: [], origins: [] });
  api.vault.secrets = false;
  try {
    const ctx = await browser.newContext();
    await expect(inbox.restoreSession(ctx, SITE)).rejects.toMatchObject({ code: "forbidden", details: { required_permission: "secrets" } });
    await ctx.close();
  } finally {
    api.vault.secrets = true;
  }
});
