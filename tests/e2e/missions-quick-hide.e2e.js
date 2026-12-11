/* Quick column hiding on the Missions tab, on the browser-only demo (/?demo):
     - hovering a header shows its hide button; a click hides that column and does not sort,
     - a "N hidden · Show" button beside Columns lists what was hidden and brings it back,
     - the Columns menu: a search box, Show all / Default, and the columns in groups with All / None,
     - in a saved view, hiding a column is an unsaved change of the view,
     - Mission and Status have no hide button, and a phone shows neither the buttons nor the chip.
     NODE_PATH=$(npm root -g) node tests/e2e/missions-quick-hide.e2e.js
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
  catch (e) { console.log("FAIL - " + name + "\n   " + (e && e.stack || e).split("\n").slice(0, 5).join("\n   ")); throw e; }
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const open = async (opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 }, ...opts });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await page.goto(base + "?demo&role=siteadmin");
    await page.waitForSelector("#board-tabs .board-tab", { state: "attached", timeout: 20000 });
    await page.evaluate(() => { D().activeBoardId = MISSIONS_ID; return refreshAndRender(); });
    await page.locator("#missions-panel:not(.hidden)").waitFor();
    return { ctx, page, errors };
  };
  const th = (p, k) => p.locator(`#missions-table thead th[data-col="${k}"]`);
  const colOn = (p, k) => th(p, k).evaluate((el) => getComputedStyle(el).display !== "none");
  const openCols = async (p) => { if (await p.locator("#missions-cols-pop").isHidden()) await p.click("#btn-missions-cols"); await p.locator("#missions-cols-pop:not(.hidden)").waitFor(); };
  let failed = false;
  try {
    await step("hover a header, click its hide button: the column goes, the sort stays, the chip says 1 hidden", async () => {
      const { ctx, page, errors } = await open();
      assert.equal(await th(page, "mission").locator(".th-hide").count(), 0, "Mission cannot be hidden");
      assert.equal(await th(page, "status").locator(".th-hide").count(), 0, "Status cannot be hidden");
      assert.equal(await page.locator("#btn-missions-unhide").isVisible(), false, "no chip while nothing is hidden");
      const sortBefore = await page.evaluate(() => JSON.stringify(state.missions.sort));
      await th(page, "shift").hover();
      const btn = th(page, "shift").locator(".th-hide");
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#missions-table th[data-col="shift"] .th-hide')).opacity === "1");
      await btn.click();
      assert.equal(await colOn(page, "shift"), false, "Shift is hidden");
      assert.equal(await page.locator('#missions-body td[data-col="shift"]:visible').count(), 0, "and its cells");
      assert.equal(await page.evaluate(() => JSON.stringify(state.missions.sort)), sortBefore, "hiding does not sort");
      await page.locator("#btn-missions-unhide").waitFor();
      assert.match(await page.locator("#btn-missions-unhide").innerText(), /1 hidden · Show/);
      assert.match(await page.locator("#btn-missions-unhide").getAttribute("title"), /Shift/);
      // a second one, then the chip brings both back
      await th(page, "crew").hover();
      await th(page, "crew").locator(".th-hide").click();
      assert.match(await page.locator("#btn-missions-unhide").innerText(), /2 hidden/);
      // remembered on this device, like Columns
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("manpower.missionsCols"))), { shift: false, crew: false });
      await page.click("#btn-missions-unhide");
      assert.equal(await colOn(page, "shift"), true);
      assert.equal(await colOn(page, "crew"), true);
      assert.equal(await page.locator("#btn-missions-unhide").isVisible(), false);
      // an optional column that was switched on and then hidden from its header also counts
      await openCols(page);
      await page.locator('#missions-cols-pop input[data-col="customer"]').check();
      await page.keyboard.press("Escape");
      await th(page, "customer").hover();
      await th(page, "customer").locator(".th-hide").click();
      assert.match(await page.locator("#btn-missions-unhide").innerText(), /1 hidden/);
      await page.click("#btn-missions-unhide");
      assert.equal(await colOn(page, "customer"), true);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("the Columns menu: search, groups with All / None, Show all and Default", async () => {
      const { ctx, page, errors } = await open();
      await openCols(page);
      const groups = await page.locator("#missions-cols-pop .mc-group .mc-gh b").allTextContents();
      assert.ok(groups.includes("Mission list") && groups.includes("Job details") && groups.includes("Admin & invoicing"), groups.join("|"));
      // search narrows the list and hides empty groups
      await page.fill("#missions-cols-pop .mc-find", "pace");
      const shown = await page.locator("#missions-cols-pop .ms-opt:visible span").allInnerTexts();
      assert.deepEqual(shown, ["Agreed pace", "Wished pace"]);
      assert.equal(await page.locator("#missions-cols-pop .mc-group:visible").count(), 1);
      assert.equal(await page.locator("#missions-cols-pop .mc-group:visible").evaluate((g) => getComputedStyle(g).borderTopStyle), "none", "no divider above the only group left");
      await page.fill("#missions-cols-pop .mc-find", "zzz");
      assert.equal(await page.locator("#missions-cols-pop .mc-none").isVisible(), true, "says when nothing matches");
      await page.fill("#missions-cols-pop .mc-find", "");
      // a group's All ticks every column of that group, and the menu stays open
      const jd = page.locator('#missions-cols-pop .mc-group[data-group="Job details"]');
      await jd.locator('[data-group-on="1"]').click();
      assert.equal(await page.locator("#missions-cols-pop").isVisible(), true, "the menu stays open");
      const n = await jd.locator("input[data-col]").count();
      assert.equal(await jd.locator("input[data-col]:checked").count(), n);
      assert.equal(await jd.locator(".mc-gn").innerText(), `${n}/${n}`);
      assert.equal(await colOn(page, "system"), true);
      // None on the main group hides its columns; the chip counts them
      await page.locator('#missions-cols-pop .mc-group[data-group="Mission list"] [data-group-on="0"]').click();
      assert.equal(await colOn(page, "boardarea"), false);
      assert.equal(await colOn(page, "note"), false);
      assert.match(await page.locator("#btn-missions-unhide").innerText(), /^\s*6 hidden/);
      // Show all, then Default
      await page.click("#missions-cols-pop [data-cols-all]");
      assert.equal(await page.locator("#missions-cols-pop input[data-col]:not(:checked)").count(), 0);
      await page.click("#missions-cols-pop [data-cols-reset]");
      assert.equal(await colOn(page, "boardarea"), true);
      assert.equal(await colOn(page, "system"), false);
      assert.equal(await page.locator("#btn-missions-unhide").isVisible(), false);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("in a saved view, hiding a column is an unsaved change; Default goes back to the view's columns", async () => {
      const { ctx, page, errors } = await open();
      const chip = page.locator("#missions-views .mv-chip", { hasText: "Crew & board" });
      await chip.click();
      await page.locator("#missions-views .mv-wrap.on").waitFor();
      const k = await page.evaluate(() => mvNorm(cloud.missionViews().find((v) => v.id === state.missions.viewId).definition).cols[0]);
      assert.equal(await colOn(page, k), true);
      await th(page, k).hover();
      await th(page, k).locator(".th-hide").click();
      assert.equal(await colOn(page, k), false);
      assert.equal(await page.locator("#missions-views .mv-wrap.on .mv-dot").count(), 1, "the view shows it is changed");
      assert.match(await page.locator("#btn-missions-unhide").innerText(), /1 hidden/);
      await openCols(page);
      await page.click("#missions-cols-pop [data-cols-reset]");
      assert.equal(await colOn(page, k), true);
      assert.equal(await page.locator("#missions-views .mv-wrap.on .mv-dot").count(), 0, "back to the view as saved");
      // switching views starts with nothing hidden
      await page.keyboard.press("Escape");
      await th(page, k).hover();
      await th(page, k).locator(".th-hide").click();
      await page.locator("#missions-views .mv-chip", { hasText: "All missions" }).click();
      assert.equal(await page.locator("#btn-missions-unhide").isVisible(), false);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("in Thai: the hide button, the chip and the Columns menu are Thai", async () => {
      const { ctx, page, errors } = await open();
      await page.evaluate(() => I18N.setLang("th"));
      await th(page, "shift").hover();
      await th(page, "shift").locator(".th-hide").click();
      await openCols(page);
      await page.waitForTimeout(300);
      const english = await page.evaluate(() => {
        const out = [], strip = (t) => (t || "").replace(/[^A-Za-z]+/g, " ").trim();
        for (const el of [document.querySelector("#btn-missions-unhide"), document.querySelector("#missions-cols-pop"), document.querySelector('#missions-table th[data-col="host"] .th-hide')]) {
          const t = [el.innerText, ...[el, ...el.querySelectorAll("*")].map((x) => [x.getAttribute("title"), x.getAttribute("aria-label"), x.getAttribute("placeholder")].join(" "))].join(" ");
          for (const w of strip(t).split(/\s+/)) if (w && !/^(ETRAQ|MO|PO|QT|PPE|TRIGO|Breakpoint|Work|Instruction)$/.test(w)) out.push(w);   // column names the app shows in English today
        }
        return [...new Set(out)];
      });
      assert.deepEqual(english, [], "English left: " + english.join(" "));
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("on a phone: cards, with no hide buttons and no chip", async () => {
      const { ctx, page, errors } = await open({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
      await page.evaluate(() => { state.listCols.missions = { shift: false }; renderMissionList(); });
      assert.equal(await page.locator("#missions-table .th-hide:visible").count(), 0);
      assert.equal(await page.locator("#btn-missions-unhide").isVisible(), false);
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  } catch (e) { failed = true; }
  await browser.close();
  server.close();
  if (failed) process.exit(1);
  console.log("all missions-quick-hide checks passed");
})();
