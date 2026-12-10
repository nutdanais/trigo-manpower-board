/* Acceptance run for the saved Missions views (migration-2026-12-16), in the browser-only demo (/?demo): a button for each
   saved view, the editor (name, columns in order, site, open / closed, group, sort, opens first), the changed bar (Reset, Save as
   new, Save view), Duplicate and Delete, a refused duplicate name, a role without the rate right, and a phone. (A database without the table cannot be switched on from the address in the demo, so that case is not tested here.)
     NODE_PATH=$(npm root -g) node tests/e2e/mission-views.e2e.js
   Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..", "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".webmanifest": "application/manifest+json" };
function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split("?")[0]);
      const file = path.join(ROOT, url === "/" ? "index.html" : url);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}
async function step(name, fn) {
  try { await fn(); console.log("ok - " + name); }
  catch (e) { console.log("FAIL - " + name + "\n   " + (e && e.stack || e).split("\n").slice(0, 6).join("\n   ")); throw e; }
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const open = async (query, opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 }, ...opts });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await page.goto(base + query);
    await page.waitForSelector("#board-tabs .board-tab", { state: "attached", timeout: 20000 });
    await page.waitForTimeout(500);
    return { ctx, page, errors };
  };
  const toMissions = async (page) => { await page.evaluate(() => { D().activeBoardId = MISSIONS_ID; return refreshAndRender(); }); await page.locator("#missions-panel:not(.hidden)").waitFor(); };
  const colsOf = (page) => page.locator("#missions-cols-pop .ms-opt span").allInnerTexts();
  try {
    await step("the tab has All missions and + New view; a new view is made in the editor and becomes a button", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      assert.ok(await page.locator("#missions-views").isVisible());
      assert.equal(await page.locator("#missions-views .mv-chip.on").innerText(), "All missions");
      await page.selectOption("#missions-status", "all");
      const total = await page.locator("#missions-body tr[data-id]").count();
      await page.click("#missions-views [data-view-new]");
      await page.locator("#modal-mission-view:not(.hidden)").waitFor();
      await page.fill("#mv-name", "Invoicing BANGN");
      await page.click("#mv-sets [data-set='*none']");
      await page.click("#mv-sets [data-set='Admin & invoicing']");
      assert.equal(await page.locator("#mv-sets [data-set='Admin & invoicing']").getAttribute("aria-pressed"), "true", "the pill shows it is on");
      assert.ok(/\d+\/\d+/.test(await page.locator("#mv-sets [data-set='Admin & invoicing']").innerText()), "and how many");
      assert.equal(await page.locator("#mv-sets [data-set='Job details']").getAttribute("aria-pressed"), "false");
      assert.equal(await page.locator("#mv-sets [data-set='*none']").getAttribute("aria-pressed"), "false");
      await page.locator("#mv-cols .mv-col[data-k=system] input").check();
      assert.equal(await page.locator("#mv-sets [data-set='Job details']").getAttribute("aria-pressed"), "mixed", "one column: half");
      await page.locator("#mv-cols .mv-col[data-k=system] input").uncheck();
      const ticked = await page.locator("#mv-cols .mv-col.on").count();
      assert.ok(ticked >= 5, "admin columns ticked: " + ticked);
      // move Invoicing type to the top of the list
      const first = await page.locator("#mv-cols .mv-col.on").first().getAttribute("data-k");
      for (let i = 0; i < 6; i++) await page.locator("#mv-cols .mv-col[data-k=invoicingType] [data-move='-1']").click();
      const order = await page.locator("#mv-cols .mv-col").evaluateAll((els) => els.map((e) => e.dataset.k));
      assert.ok(order.indexOf("invoicingType") < order.indexOf("dataEntry"), order.slice(0, 30).join(","));
      await page.locator("#mv-sites input[value=BANGN]").check();
      await page.selectOption("#mv-group", "site");
      await page.selectOption("#mv-status", "all");
      await page.click("#mv-save");
      await page.locator("#modal-mission-view").waitFor({ state: "hidden" });
      assert.equal(await page.locator("#missions-views .mv-chip.on").innerText(), "Invoicing BANGN");
      // the tab follows the view: only BANGN, under a site header, with the admin columns in the chosen order
      const nums = await page.locator("#missions-body tr[data-id] .ml-num").allInnerTexts();
      assert.ok(nums.length > 0 && nums.length < total && nums.every((n) => n.startsWith("BANGN.")), nums.join(","));
      assert.equal(await page.locator("#missions-body tr.ml-group").count(), 1);
      const headers = await page.locator("#missions-table thead th:visible").allInnerTexts();
      const clean = headers.map((h) => h.trim()).filter(Boolean);
      assert.ok(clean.indexOf("Invoicing type") < clean.indexOf("Data entry"), "header order: " + clean.join("|"));
      assert.ok(!clean.includes("Crew"), "columns not in the view are off: " + clean.join("|"));
      assert.equal(await page.locator("#missions-views .mv-mod").count(), 0, "not marked changed");
      // All missions brings back the whole tab
      await page.click("#missions-views [data-view='']");
      assert.equal(await page.locator("#missions-body tr[data-id]").count(), await page.evaluate(() => missionRows().length));
      assert.equal(await page.locator("#missions-body tr.ml-group").count(), 0);
      const all = (await page.locator("#missions-table thead th:visible").allInnerTexts()).map((h) => h.trim());
      assert.ok(all.some((h) => h.startsWith("Crew")), "Crew is back: " + all.join("|"));
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("changing the tab marks the view changed; Reset undoes it and Save view keeps it", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.evaluate(() => cloud.saveMissionView({ name: "Crew only", definition: { cols: ["crew", "boardarea"], status: "open", group: "", sort: { key: "number", dir: 1 }, filters: { shift: ["night"] } } }));
      await page.evaluate(() => renderMissionList());
      await page.click("#missions-views [data-view]:not([data-view=''])");
      const nights = await page.evaluate(() => missionRows().map((r) => r.shift));
      assert.ok(nights.length && nights.every((t) => t === "night"), "only night missions: " + nights.join("|"));
      assert.equal(await page.locator("#missions-views .mv-mod").count(), 0);
      await page.evaluate(() => { state.missions.filters.shift = []; renderMissionList(); });
      assert.equal(await page.locator("#missions-views .mv-mod").count(), 1, "changed bar");
      await page.click("#missions-views [data-mv=reset]");
      assert.equal(await page.locator("#missions-views .mv-mod").count(), 0);
      await page.evaluate(() => { state.missions.filters.shift = []; renderMissionList(); });
      await page.click("#missions-views [data-mv=save]");
      assert.equal(await page.locator("#missions-views .mv-mod").count(), 0, "saved: no longer changed");
      const saved = await page.evaluate(() => cloud.missionViews()[0].definition.filters.shift);
      assert.deepEqual(saved, []);
      // Save as new asks for a name and keeps the first view
      await page.evaluate(() => { state.missions.group = "site"; renderMissionList(); });
      await page.click("#missions-views [data-mv=saveas]");
      await page.fill("#mv-name", "Crew by site");
      await page.click("#mv-save");
      await page.locator("#modal-mission-view").waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => cloud.missionViews().length), 2);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("a second view with the same name is refused in words; Duplicate, default and Delete work", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.evaluate(() => cloud.saveMissionView({ name: "Mine", definition: { cols: ["crew"] } }));
      await page.evaluate(() => renderMissionList());
      await page.click("#missions-views [data-view-new]");
      await page.fill("#mv-name", "mine");
      await page.click("#mv-save");
      assert.match(await page.locator("#mv-error").innerText(), /already have a view called/);
      await page.click("#modal-mission-view [data-close].btn");
      await page.click("#missions-views [data-view]:not([data-view=''])");
      await page.click("#missions-views [data-view-menu]");
      await page.click("#missions-views [data-mv=duplicate]");
      assert.equal(await page.evaluate(() => cloud.missionViews().map((v) => v.name).sort().join("|")), "Mine|Mine copy");
      await page.click("#missions-views [data-view-menu]");
      await page.click("#missions-views [data-mv=default]");
      assert.equal(await page.evaluate(() => cloud.missionViews().filter((v) => v.isDefault).length), 1);
      // the default opens first
      await page.evaluate(() => { state.missions.viewInit = false; state.missions.viewId = ""; mvInit(); });
      assert.ok(await page.evaluate(() => !!state.missions.viewId));
      await page.click("#missions-views [data-view-menu]");
      await page.click("#missions-views [data-mv=delete]");
      assert.equal(await page.evaluate(() => cloud.missionViews().length), 2, "the first click only asks");
      await page.click("#missions-views [data-mv=delete]");
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => cloud.missionViews().length), 1);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("a role without the rates right is not offered the rate, fee or invoicing columns in the editor", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      const labels = await page.evaluate(() => {
        const keep = window.can;
        window.can = (area, level) => (area === "missioncommercial" || area === "missionfees" ? false : keep(area, level));
        openMissionViewEditor();
        const out = [...document.querySelectorAll("#mv-cols .mv-col span")].map((e) => e.textContent.trim());
        const sets = [...document.querySelectorAll("#mv-sets .mv-set")].map((e) => e.textContent.trim());
        window.can = keep;
        return { out, sets };
      });
      for (const l of ["Rate for customer", "Management fee", "Invoicing type"]) assert.ok(!labels.out.includes(l), "not offered: " + l);
      assert.ok(labels.out.includes("System"));
      assert.ok(!labels.sets.includes("Admin & invoicing") && !labels.sets.includes("Fee and transport"), labels.sets.join("|"));
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("on a phone the view buttons scroll sideways in their own row and the page does not", async () => {
      const { ctx, page, errors } = await open("?demo", { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
      await toMissions(page);
      for (const n of ["Alpha view", "Bravo view", "Charlie view", "Delta view"]) await page.evaluate((x) => cloud.saveMissionView({ name: x, definition: { cols: ["crew"] } }), n);
      await page.evaluate(() => renderMissionList());
      assert.ok(await page.locator("#missions-views").isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1, "no sideways scroll");
      assert.ok(await page.evaluate(() => { const r = document.querySelector("#missions-views .mv-row"); return r.scrollWidth > r.clientWidth; }), "the row scrolls");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    console.log("all mission-views checks passed");
  } catch (e) { process.exitCode = 1; } finally { await browser.close(); server.close(); }
})();
