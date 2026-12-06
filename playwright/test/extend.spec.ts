import { test as base, mergeTests } from "@playwright/test";
import { FakeApi } from "./fake-api.js";
import { humanlessFixtures, test as humanlessTest, expect, type HumanlessFixtures, type HumanlessFixtureOptions } from "../src/index.js";

// Humanless composes with your own fixtures: base.extend(humanlessFixtures), test.extend(...) and mergeTests(...).
const api = new FakeApi();
const opts = { apiKey: api.key, baseUrl: "http://api.test", fetch: api.fetch };

const appTest = base.extend<{ appUrl: string }>({ appUrl: "http://localhost:3000" });

const viaExtend = appTest.extend<HumanlessFixtures & HumanlessFixtureOptions>(humanlessFixtures);
viaExtend.use({ humanlessOptions: opts });
viaExtend("your extended test + humanlessFixtures", async ({ appUrl, inbox }) => {
  expect(appUrl).toBe("http://localhost:3000");
  api.deliver(inbox.id, { code: "111222" });
  expect(await inbox.code({ timeout: 5 })).toBe("111222");
});

const layered = humanlessTest.extend<{ signupEmail: string }>({
  signupEmail: async ({ inbox }, use) => use(inbox.email),
});
layered.use({ humanlessOptions: opts });
layered("humanless test.extend with a fixture that depends on inbox", async ({ signupEmail, inbox }) => {
  expect(signupEmail).toBe(inbox.email);
});

const merged = mergeTests(appTest, humanlessTest);
merged.use({ humanlessOptions: opts });
merged("mergeTests(yourTest, humanless test)", async ({ appUrl, inbox }) => {
  expect(appUrl).toContain("localhost");
  expect(inbox.email).toContain("@");
});

base.afterAll(() => {
  expect([...api.identities.values()].every((i) => i.status === "deleted")).toBe(true);
  expect(api.identities.size).toBe(3);
});
