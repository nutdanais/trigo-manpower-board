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
      await page.locator("#mv-sets [data-set='Fee and transport']").click();
      assert.match(await page.locator("#mv-sets-note").innerText(), /\d+ switched on/, "says what the pill did");
      assert.ok(await page.locator("#mv-cols .mv-col.flash").count() >= 1, "the switched rows flash");
      await page.locator("#mv-sets [data-set='Fee and transport']").click();
      assert.match(await page.locator("#mv-sets-note").innerText(), /switched off/);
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
      await page.selectOption("#mv-addfilter", "site");
      await page.locator("#mv-conds [data-key=site] input[value=BANGN]").check();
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

    await step("columns are reordered by dragging a row's grip (mouse), and ▲ ▼ still work", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.click("#missions-views [data-view-new]");
      await page.locator("#modal-mission-view:not(.hidden)").waitFor();
      const keys = () => page.locator("#mv-cols .mv-col").evaluateAll((els) => els.map((e) => e.dataset.k));
      await page.fill("#mv-find", "invoic");
      const visible = await page.locator("#mv-cols .mv-col:not(.hidden)").allInnerTexts();
      assert.ok(visible.length >= 1 && visible.length < 15 && visible.every((x) => /invoic/i.test(x)), "find narrows the list: " + visible.join("|"));
      await page.fill("#mv-find", "");
      assert.ok((await page.locator("#mv-cols .mv-col:not(.hidden)").count()) > 20);
      const before = await keys();
      const from = await page.locator("#mv-cols .mv-col").nth(0).locator(".mv-grip").boundingBox();
      const to = await page.locator("#mv-cols .mv-col").nth(3).boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + 5, to.y + to.height - 2, { steps: 8 });
      await page.mouse.up();
      const after = await keys();
      assert.notDeepEqual(after, before, "the order changed");
      assert.equal(after.indexOf(before[0]), 3, `the first row is now fourth: ${before.slice(0, 5)} -> ${after.slice(0, 5)}`);
      assert.deepEqual([...after].sort(), [...before].sort(), "no column lost");
      // the new order is what the view keeps
      await page.fill("#mv-name", "Dragged");
      await page.click("#mv-save");
      await page.locator("#modal-mission-view").waitFor({ state: "hidden" });
      const kept = await page.evaluate(() => cloud.missionViews().filter((v) => !v.shared)[0].definition.cols);
      assert.equal(kept.indexOf(before[0]), 3, "kept: " + kept.slice(0, 6));
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("the Site buttons sit on top of any view: they filter, keep their pick across views, and do not make a view 'changed'", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.evaluate(() => cloud.saveMissionView({ name: "Crew", definition: { cols: ["crew", "boardarea"], status: "open" } }));
      await page.evaluate(() => renderMissionList());
      const chips = await page.locator("#missions-views .mv-site-chip").allInnerTexts();
      assert.ok(chips.length >= 3 && /All sites/.test(chips[0]), chips.join("|"));
      assert.equal(await page.locator("#missions-views .mv-site-chip.on").innerText(), "All sites");
      const total = await page.locator("#missions-body tr[data-id]").count();
      await page.locator("#missions-views .mv-site-chip[data-site]:not([data-site=''])").first().click();
      const code = await page.locator("#missions-views .mv-site-chip.on").getAttribute("data-site");
      const left = await page.locator("#missions-body tr[data-id]").count();
      assert.ok(left > 0 && left < total, `${code}: ${left} of ${total}`);
      assert.match(await page.locator("#missions-views .mv-site-chip.on").innerText(), new RegExp("^" + code));
      // a view that pins no site leaves the pick as it is, and the pick is not a change to it
      await page.click("#missions-views .mv-wrap:not(.shared) [data-view]");
      assert.equal(await page.locator("#missions-views .mv-site-chip.on").getAttribute("data-site"), code, "the site stays");
      assert.equal(await page.locator("#missions-views .mv-mod").count(), 0, "not marked changed by the site");
      assert.equal(await page.locator("#missions-body tr[data-id]").count(), left);
      await page.click("#missions-views [data-view='']");
      assert.equal(await page.locator("#missions-views .mv-site-chip.on").getAttribute("data-site"), code, "All missions keeps it too");
      // the same chip again, or All sites, clears it
      await page.locator("#missions-views .mv-site-chip.on").click();
      assert.equal(await page.locator("#missions-body tr[data-id]").count(), total);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("changing the tab marks the view changed; Reset undoes it and Save view keeps it", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.evaluate(() => cloud.saveMissionView({ name: "Crew only", definition: { cols: ["crew", "boardarea"], status: "open", group: "", sort: { key: "number", dir: 1 }, filters: { shift: ["night"] } } }));
      await page.evaluate(() => renderMissionList());
      await page.click("#missions-views .mv-wrap:not(.shared) [data-view]");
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
      const saved = await page.evaluate(() => cloud.missionViews().filter((v) => !v.shared)[0].definition.filters.shift);
      assert.deepEqual(saved, []);
      // Save as new asks for a name and keeps the first view
      await page.evaluate(() => { state.missions.group = "site"; renderMissionList(); });
      await page.click("#missions-views [data-mv=saveas]");
      await page.fill("#mv-name", "Crew by site");
      await page.click("#mv-save");
      await page.locator("#modal-mission-view").waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => cloud.missionViews().filter((v) => !v.shared).length), 2);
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
      await page.click("#missions-views .mv-wrap:not(.shared) [data-view]");
      await page.click("#missions-views [data-view-menu]");
      await page.click("#missions-views [data-mv=duplicate]");
      assert.equal(await page.evaluate(() => cloud.missionViews().filter((v) => !v.shared).map((v) => v.name).sort().join("|")), "Mine|Mine copy");
      await page.click("#missions-views [data-view-menu]");
      await page.click("#missions-views [data-mv=default]");
      assert.equal(await page.evaluate(() => cloud.missionViews().filter((v) => !v.shared).filter((v) => v.isDefault).length), 1);
      // the default opens first
      await page.evaluate(() => { state.missions.viewInit = false; state.missions.viewId = ""; mvInit(); });
      assert.ok(await page.evaluate(() => !!state.missions.viewId));
      await page.click("#missions-views [data-view-menu]");
      await page.click("#missions-views [data-mv=delete]");
      assert.equal(await page.evaluate(() => cloud.missionViews().filter((v) => !v.shared).length), 2, "the first click only asks");
      await page.click("#missions-views [data-mv=delete]");
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => cloud.missionViews().filter((v) => !v.shared).length), 1);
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

    await step("the editor's conditions: + Filter adds a row, ticks narrow the list, × removes it; the changed bar lists what changed", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.click("#missions-views [data-view-new]");
      await page.locator("#modal-mission-view:not(.hidden)").waitFor();
      assert.equal(await page.locator("#mv-conds .mv-cond").count(), 0, "a new view has no condition");
      await page.selectOption("#mv-addfilter", "shift");
      assert.equal(await page.locator("#mv-conds .mv-cond[data-key=shift]").count(), 1);
      assert.ok(!(await page.locator("#mv-addfilter option[value=shift]").count()), "a used filter is no longer offered");
      await page.locator("#mv-conds [data-key=shift] input[value=night]").check();
      await page.selectOption("#mv-addfilter", "customer");
      await page.locator("#mv-conds [data-key=customer] .mv-cond-x").click();
      assert.equal(await page.locator("#mv-conds .mv-cond[data-key=customer]").count(), 0, "× removes the row");
      await page.fill("#mv-name", "Nights");
      await page.click("#mv-save");
      await page.locator("#modal-mission-view").waitFor({ state: "hidden" });
      const nights = await page.evaluate(() => missionRows().map((r) => r.shift));
      assert.ok(nights.length && nights.every((t) => t === "night"), "the condition filters the list");
      assert.deepEqual(await page.evaluate(() => cloud.missionViews().filter((v) => !v.shared)[0].definition.filters.shift), ["night"]);
      await page.click("#missions-views [data-view-menu]");
      await page.click("#missions-views [data-mv=edit]");
      await page.locator("#mv-conds [data-key=shift] input[value=night]:checked").waitFor();
      await page.click("#modal-mission-view .modal-actions [data-close]");
      await page.evaluate(() => { state.missions.filters.shift = []; state.missions.group = "site"; state.listCols.missions.crew = false; renderMissionList(); });
      const bar = await page.locator("#missions-views .mv-mod").innerText();
      assert.match(bar, /Conditions: Shift/, bar);
      assert.match(bar, /Group by/, bar);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("on a phone the editor fills the screen and Save stays in view while the form scrolls", async () => {
      const { ctx, page, errors } = await open("?demo", { viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
      await toMissions(page);
      await page.evaluate(() => openMissionViewEditor());
      await page.locator("#modal-mission-view:not(.hidden)").waitFor();
      const box = await page.locator("#modal-mission-view").boundingBox();
      assert.ok(box.width >= 389 && box.height >= 699, "full screen: " + JSON.stringify(box));
      await page.evaluate(() => { document.querySelector("#modal-mission-view").scrollTop = 0; });
      const save = await page.locator("#mv-save").boundingBox();
      assert.ok(save.y + save.height <= 701 && save.y > 400, "Save pinned at the bottom before scrolling: " + JSON.stringify(save));
      await page.evaluate(() => { document.querySelector("#modal-mission-view").scrollTop = 99999; });
      const end = await page.locator("#mv-save").boundingBox();
      assert.ok(end.y + end.height <= 701 && end.y > 400, "and at the end: " + JSON.stringify(end));
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    console.log("all mission-views checks passed");
  } catch (e) { process.exitCode = 1; } finally { await browser.close(); server.close(); }
})();
