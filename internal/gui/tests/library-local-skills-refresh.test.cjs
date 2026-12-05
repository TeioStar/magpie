// Run with Node's test runner and Playwright on the module path; see README.md.
// An agent can gain a skill while the Library is already open. The Skills
// page keeps a manual refresh available even when none were found at first,
// and a click reads the Library again without reloading the window.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { chromium, webkit } = require("playwright");

const assets = path.resolve(__dirname, "../assets");
const HOME = "/Users/local-skills-refresh";
const agent = { id: "codex", name: "Codex", icon: "", skills: `${HOME}/.codex/skills` };
const library = (foundSkills = []) => ({
  dir: `${HOME}/.magpie/library`, backups: `${HOME}/.magpie/backups`, home: HOME,
  agents: [agent], instructions: { agents: [], sets: [] },
  foundServers: [], servers: [], projects: [], skills: [], foundSkills,
});

function server(lang, reads) {
  return async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/boot.js") return route.fulfill({ contentType: "text/javascript", body: `window.bootPrefs = {lang:"${lang}",theme:"light",web:true};` });
    if (url.pathname === "/wails/runtime.js") return route.fulfill({ contentType: "text/javascript", body: "export const Window = {};" });
    if (url.pathname === "/api/state") return route.fulfill({ json: { agents: [], profiles: [], settings: { lang, theme: "light" } } });
    if (url.pathname === "/api/library") {
      if (url.searchParams.get("glance") === "1") return route.fulfill({ json: { ...library(), partial: true } });
      reads.push("read");
      const found = reads.length > 1
        ? [{ name: "fresh-skill", description: "Added while Magpie was open", agents: ["codex"] }]
        : [];
      return route.fulfill({ json: library(found) });
    }
    if (url.pathname === "/api/plugins") return route.fulfill({ json: { plugins: [] } });
    if (url.pathname === "/api/usage/quotas") return route.fulfill({ json: [] });
    if (url.pathname === "/api/groups") return route.fulfill({ json: { groups: [] } });
    if (url.pathname === "/api/providers") return route.fulfill({ json: { providers: [], gateway: { running: true } } });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: {} });
    const file = path.join(assets, url.pathname === "/" ? "index.html" : url.pathname);
    const contentType = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" }[path.extname(file)];
    await route.fulfill({ body: await fs.readFile(file), contentType });
  };
}

const words = {
  en: { heading: "In your agents", refresh: "Refresh" },
  zh: { heading: "Agent 中已有", refresh: "刷新" },
};

for (const engine of (process.env.BROWSER ? [process.env.BROWSER] : ["chromium", "webkit"])) {
  for (const width of [980, 420]) {
    test(`${engine} ${width}px: refresh local skills without restarting`, async (t) => {
      const browser = await (engine === "webkit" ? webkit.launch() : chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chromium" }));
      t.after(() => browser.close());
      for (const lang of ["en", "zh"]) {
        await t.test(lang, async () => {
          const reads = [];
          const ctx = await browser.newContext({ viewport: { width, height: 800 } });
          await ctx.addInitScript(() => { try { localStorage.setItem("magpie.libTab", "skills"); } catch {} });
          const page = await ctx.newPage();
          page.setDefaultTimeout(5000);
          page.setDefaultNavigationTimeout(60000);
          const errors = [];
          page.on("pageerror", (e) => errors.push(e.message));
          await page.route("**/*", server(lang, reads));
          await page.goto("http://magpie.test/");
          await page.locator('button[data-view="library"]').click();

          const view = page.locator("#view-library");
          const head = view.locator(".lib-foundhead");
          await head.waitFor();
          assert.match(await head.textContent(), new RegExp(words[lang].heading));
          assert.deepEqual(reads, ["read"]);
          assert.equal(await view.getByText("fresh-skill", { exact: true }).count(), 0);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll before refresh");

          await page.evaluate(() => { window.localSkillsRefreshSentinel = { kept: true }; });
          await head.getByRole("button", { name: words[lang].refresh, exact: true }).click();
          await view.getByText("fresh-skill", { exact: true }).waitFor();
          assert.deepEqual(reads, ["read", "read"]);
          assert.deepEqual(await page.evaluate(() => window.localSkillsRefreshSentinel), { kept: true }, "the window was not reloaded");
          assert.match(await view.locator(".lib-tabs .opt.on").textContent(), lang === "zh" ? /^技能/ : /^Skills/);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll after refresh");
          assert.deepEqual(errors, []);
          await ctx.close();
        });
      }
    });
  }
}
