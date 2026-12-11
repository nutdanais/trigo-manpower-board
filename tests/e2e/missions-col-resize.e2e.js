/* Column widths on the Missions tab, on the browser-only demo (/?demo):
     - dragging a header's right edge makes the column narrower (the room goes to the other columns) or wider,
       and does not sort; the width is remembered on this device and is back after a reload,
     - a column never goes narrower than its content: the mission numbers are not cut,
     - a double click on the handle, and "Reset widths" in the Columns menu, give back the automatic width,
     - the arrow keys step the width of the focused handle,
     - the widths stay when another saved view is chosen,
     - Thai text for the handle and the button; a phone shows cards, without handles.
     NODE_PATH=$(npm root -g) node tests/e2e/missions-col-resize.e2e.js
   Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..", "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".webmanifest": "application/manifest+json" };
const KEY = "manpower.missionsColWidths";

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
  const toMissions = async (page) => {
    await page.waitForSelector("#board-tabs .board-tab", { state: "attached", timeout: 20000 });
    await page.evaluate(() => { D().activeBoardId = MISSIONS_ID; return refreshAndRender(); });
    await page.locator("#missions-panel:not(.hidden)").waitFor();
  };
  const open = async (opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 2000, height: 900 }, ...opts });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await page.goto(base + "?demo&role=siteadmin");
    await toMissions(page);
    return { ctx, page, errors };
  };
  const th = (p, k) => p.locator(`#missions-table thead th[data-col="${k}"]`);
  const width = (p, k) => th(p, k).evaluate((el) => Math.round(el.getBoundingClientRect().width));
  const drag = async (p, k, dx) => {
    const h = th(p, k).locator(".th-resize");
    await th(p, k).hover();
    const b = await h.boundingBox();
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + dx / 2, y, { steps: 4 });
    await p.mouse.move(x + dx, y, { steps: 4 });
    await p.mouse.up();
  };
  const openCols = async (p) => { if (await p.locator("#missions-cols-pop").isHidden()) await p.click("#btn-missions-cols"); await p.locator("#missions-cols-pop:not(.hidden)").waitFor(); };
  let failed = false;
  try {
    await step("drag Mission's edge to the left: Mission is narrower, another column wider, no sort, remembered after a reload", async () => {
      const { ctx, page, errors } = await open();
      assert.equal(await th(page, "check").locator(".th-resize").count(), 0, "the checkbox column has no handle");
      assert.equal(await th(page, "actions").locator(".th-resize").count(), 0, "the actions column has no handle");
      const m0 = await width(page, "mission"), b0 = await width(page, "boardarea");
      const sortBefore = await page.evaluate(() => JSON.stringify(state.missions.sort));
      await drag(page, "mission", -60);
      const m1 = await width(page, "mission"), b1 = await width(page, "boardarea");
      assert.ok(m1 <= m0 - 50, `Mission went from ${m0} to ${m1}`);
      assert.ok(b1 > b0, `the room went to the other columns (Board and area ${b0} → ${b1})`);
      assert.equal(await page.evaluate(() => JSON.stringify(state.missions.sort)), sortBefore, "a drag does not sort");
      const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
      assert.equal(Object.keys(saved).join(), "mission");
      assert.ok(Math.abs(saved.mission - m1) <= 1, `saved ${saved.mission}, shown ${m1}`);
      // a redraw of the rows keeps it
      await page.evaluate(() => renderMissionList());
      assert.ok(Math.abs(await width(page, "mission") - m1) <= 1, "kept after a redraw");
      await page.reload();
      await toMissions(page);
      assert.ok(Math.abs(await width(page, "mission") - m1) <= 1, "back after a reload");
      // dragging right makes it wider again
      await drag(page, "mission", 80);
      assert.ok(await width(page, "mission") >= m1 + 70, "wider");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("a column never goes narrower than its content", async () => {
      const { ctx, page, errors } = await open();
      await drag(page, "mission", -1000);
      await drag(page, "status", -1000);
      const w = await width(page, "mission");
      assert.ok(w >= 56, `at least the minimum (${w})`);
      const cut = await page.evaluate(() => [...document.querySelectorAll('#missions-body td[data-col="mission"], #missions-body td[data-col="status"]')]
        .filter((td) => td.offsetParent && td.scrollWidth > td.clientWidth + 1).length);
      assert.equal(cut, 0, "no mission or status cell overflows");
      const nums = await page.evaluate(() => [...document.querySelectorAll("#missions-body .ml-num")].filter((el) => el.offsetParent).every((el) => el.getClientRects().length === 1));
      assert.ok(nums, "every mission number stays on one line");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("double click gives back the automatic width; Reset widths clears them all", async () => {
      const { ctx, page, errors } = await open();
      const m0 = await width(page, "mission"), s0 = await width(page, "status");
      await openCols(page);
      assert.equal(await page.locator("#missions-cols-pop [data-cols-widths]").isVisible(), false, "no Reset widths while none is set");
      await page.keyboard.press("Escape");
      await drag(page, "mission", -60);
      await drag(page, "status", -80);
      assert.ok(await width(page, "status") < s0 - 40);
      await th(page, "mission").locator(".th-resize").dblclick();
      assert.deepEqual(Object.keys(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY)), ["status"], "only Status keeps a width");
      assert.equal(await th(page, "mission").evaluate((el) => el.style.width), "", "Mission is automatic again");
      await openCols(page);
      await page.click("#missions-cols-pop [data-cols-widths]");
      assert.equal(await page.evaluate((k) => localStorage.getItem(k), KEY), null, "nothing remembered");
      assert.equal(await th(page, "status").evaluate((el) => el.style.width), "");
      assert.ok(Math.abs(await width(page, "status") - s0) <= 2, "Status is back to its first width");
      assert.ok(Math.abs(await width(page, "mission") - m0) <= 2, "and Mission");
      assert.equal(await page.locator("#missions-cols-pop [data-cols-widths]").isVisible(), false, "the button goes");
      assert.equal(await page.locator("#missions-cols-pop").isVisible(), true, "the menu stays open");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("the arrow keys step the width; the widths stay in another saved view", async () => {
      const { ctx, page, errors } = await open();
      const m0 = await width(page, "mission");
      await th(page, "mission").locator(".th-resize").focus();
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      const m1 = await width(page, "mission");
      assert.ok(m1 <= m0 - 30, `${m0} → ${m1}`);
      await page.keyboard.press("ArrowRight");
      assert.ok(await width(page, "mission") >= m1 + 14);
      const m2 = await width(page, "mission");
      await page.locator("#missions-views .mv-chip", { hasText: "Crew & board" }).click();
      await page.locator("#missions-views .mv-wrap.on").waitFor();
      assert.ok(Math.abs(await width(page, "mission") - m2) <= 1, "same width in the view");
      assert.equal(await page.locator("#missions-views .mv-wrap.on .mv-dot").count(), 0, "a width is not a change of the view");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("in Thai: the handle and Reset widths are Thai", async () => {
      const { ctx, page, errors } = await open();
      await page.evaluate(() => I18N.setLang("th"));
      await drag(page, "mission", -60);
      await openCols(page);
      await page.waitForTimeout(300);
      const english = await page.evaluate(() => {
        const out = [], strip = (t) => (t || "").replace(/[^A-Za-z]+/g, " ").trim();
        const els = [document.querySelector('#missions-table th[data-col="host"] .th-resize'), document.querySelector("#missions-cols-pop [data-cols-widths]")];
        for (const el of els) for (const w of strip([el.innerText, el.getAttribute("title"), el.getAttribute("aria-label")].join(" ")).split(/\s+/)) if (w) out.push(w);
        return [...new Set(out)];
      });
      assert.deepEqual(english, [], "English left: " + english.join(" "));
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("on a phone: cards, no handles, and remembered widths change nothing", async () => {
      const opts = { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true };
      const a = await open(opts);
      const cardW = () => a.page.locator("#missions-body tr:visible").first().evaluate((el) => Math.round(el.getBoundingClientRect().width));
      const w0 = await cardW();
      await a.page.evaluate((k) => { localStorage.setItem(k, JSON.stringify({ mission: 900, status: 600 })); state.missions.colW = null; applyMissionColWidths(); renderMissionList(); }, KEY);
      assert.equal(await a.page.locator("#missions-table .th-resize:visible").count(), 0);
      assert.equal(await cardW(), w0, "the cards keep their width");
      assert.equal(await a.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "no sideways scroll");
      assert.deepEqual(a.errors, []);
      await a.ctx.close();
    });
  } catch (e) { failed = true; }
  await browser.close();
  server.close();
  if (failed) process.exit(1);
  console.log("all missions-col-resize checks passed");
})();
