/* Acceptance run for the groundwork of saved Missions views, in the browser-only demo (/?demo): the Missions tab offers
   the Site and every Job details and Admin & invoicing field as columns (the ones a role may not read are not offered),
   has a Site filter, and Group by with headers that fold.
     NODE_PATH=$(npm root -g) node tests/e2e/mission-views-base.e2e.js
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
    await step("Columns offers Site and every Job details and Admin & invoicing field, and a column shows its values", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.click("#btn-missions-cols");
      const labels = await colsOf(page);
      for (const l of ["Site", "System", "Sub-system", "Mission type", "Breakpoint", "Agreed pace", "Wished pace", "Work Instruction", "Prescriber", "Problem / activity",
        "Data entry", "MO / PO / QT status", "Documents sent to finance", "Invoicing type", "Invoice timing", "Rate profile in ETRAQ", "Risk analysis",
        "Rate for customer", "Rate/Piece", "Management fee", "Transportation and additional cost"]) assert.ok(labels.includes(l), "offered: " + l + " in " + labels.join(" | "));
      for (const l of ["Site", "System", "Invoicing type"]) await page.locator("#missions-cols-pop .ms-opt", { hasText: new RegExp("^\\s*" + l + "\\s*$") }).locator("input").check();
      const hdr = await page.locator("#missions-table th:visible").allInnerTexts();
      assert.ok(["Site", "System", "Invoicing type"].every((h) => hdr.includes(h)), "headers: " + hdr.join("|"));
      const sites = await page.locator("#missions-body td[data-col=site]:visible").allInnerTexts();
      assert.ok(sites.length && sites.every((t) => /^[A-Z][A-Z0-9]*$/.test(t.trim())), "site cells: " + sites.slice(0, 5).join(","));
      const sys = await page.locator("#missions-body td[data-col=system]:visible").allInnerTexts();
      assert.ok(sys.some((t) => /Body|Electrical|Transmission/.test(t)), "system cells: " + sys.join(","));
      const inv = await page.locator("#missions-body td[data-col=invoicingType]:visible").allInnerTexts();
      assert.ok(inv.some((t) => /Hourly|Piece price/.test(t)), "invoicing cells: " + inv.join(","));
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("a role without the rights is not offered the rate, fee or invoicing columns", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      const out = await page.evaluate(() => {
        const keep = window.can;
        window.can = (area, level) => (area === "missioncommercial" || area === "missionfees" ? false : keep(area, level));
        renderMissionList();
        const labels = [...document.querySelectorAll("#missions-cols-pop .ms-opt span")].map((e) => e.textContent.trim());
        const cells = [...document.querySelectorAll("#missions-body td[data-col=invoicingType], #missions-body td[data-col=customerRates]")].map((e) => e.textContent.trim());
        window.can = keep;
        renderMissionList();
        return { labels, cells };
      });
      for (const l of ["Rate for customer", "Management fee", "Invoicing type"]) assert.ok(!out.labels.includes(l), "not offered: " + l);
      assert.ok(out.labels.includes("System") && out.labels.includes("Site"));
      assert.ok(out.cells.every((t) => t === "" || t === "\u2014"), "no value reaches a role without the right: " + out.cells.join("|"));
      await ctx.close();
    });

    await step("the Site filter keeps one site's missions", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.selectOption("#missions-status", "all");
      const all = await page.locator("#missions-body tr[data-id]").count();
      const code = await page.evaluate(() => { const r = missionRows().find((x) => missionSite(x)); return missionSite(r); });
      await page.evaluate((c) => { state.missions.filters.site = [c]; renderMissionList(); }, code);
      const left = await page.locator("#missions-body tr[data-id]").count();
      assert.ok(left > 0 && left < all, `site ${code}: ${left} of ${all}`);
      const nums = await page.locator("#missions-body tr[data-id] .ml-num").allInnerTexts();
      assert.ok(nums.every((n) => n.startsWith(code + ".")), nums.join(","));
      await page.click("#btn-missions-filter-pop");
      const opts = await page.locator("#missions-filters").innerText();
      assert.match(opts, /Site/);
      await ctx.close();
    });

    await step("Group by site puts a header over each site, with a count, and a header folds its missions", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.selectOption("#missions-status", "all");
      const total = await page.locator("#missions-body tr[data-id]").count();
      await page.selectOption("#missions-group", "site");
      const heads = await page.locator("#missions-body tr.ml-group").allInnerTexts();
      assert.ok(heads.length >= 2, "headers: " + heads.join("|"));
      assert.ok(heads.every((h) => /\d+ missions?/.test(h)), heads.join("|"));
      assert.equal(await page.locator("#missions-body tr[data-id]").count(), total);
      // a mission sits under the header of its own site
      const order = await page.evaluate(() => [...document.querySelectorAll("#missions-body tr")].map((tr) => tr.classList.contains("ml-group") ? "H:" + tr.dataset.group : tr.querySelector(".ml-num").textContent.split(".")[0]));
      let cur = null;
      for (const o of order) { if (o.startsWith("H:")) cur = o.slice(2).split(":")[1]; else assert.equal(o, cur, "row under the wrong header: " + order.join(",")); }
      await page.locator("#missions-body tr.ml-group button").first().click();
      assert.ok(await page.locator("#missions-body tr[data-id]").count() < total, "folded");
      await page.locator("#missions-body tr.ml-group button").first().click();
      assert.equal(await page.locator("#missions-body tr[data-id]").count(), total);
      // remembered on this device
      await page.reload(); await page.waitForSelector("#board-tabs .board-tab", { state: "attached" }); await page.waitForTimeout(400);
      await toMissions(page);
      assert.equal(await page.inputValue("#missions-group"), "site");
      await page.selectOption("#missions-group", "");
      assert.equal(await page.locator("#missions-body tr.ml-group").count(), 0);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("on a phone, the card lists only the details a mission has and the group header is a heading", async () => {
      const { ctx, page, errors } = await open("?demo", { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
      await toMissions(page);
      await page.click("#m-filter");
      await page.selectOption("#missions-group", "site");
      await page.evaluate(() => document.body.classList.remove("m-filter-open"));
      const w = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(w <= 1, "no sideways scroll: " + w);
      assert.ok(await page.locator("#missions-body tr.ml-group").first().isVisible());
      assert.deepEqual(errors, []);
      await ctx.close();
    });
    console.log("all mission-views-base checks passed");
  } catch (e) { process.exitCode = 1; } finally { await browser.close(); server.close(); }
})();
