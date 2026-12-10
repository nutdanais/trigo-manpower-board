/* Shared Missions views (migration-2026-12-17), in /?demo: the three starter views, who may share (the "Share mission views" right),
   a role without the right using a shared view and saving its own copy, columns a role cannot see staying hidden (and staying in
   the view when someone with more rights saves it), and stopping sharing. (The real SQL and row level security are not tested here.) */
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
  try {
    await step("the three starter views are shared buttons, first in the row, and Invoicing sets the tab", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      const names = await page.locator("#missions-views .mv-wrap [data-view] span[data-no-i18n]").allInnerTexts();
      assert.deepEqual(names.slice(0, 3), ["Invoicing", "Job details", "Crew & board"]);
      assert.equal(await page.locator("#missions-views .mv-wrap.shared .mv-sh").count(), 3, "each has the Shared tag");
      await page.click("#missions-views [data-view]:has-text('Invoicing')");
      const heads = (await page.locator("#missions-table thead th:visible").allInnerTexts()).map((h) => h.trim());
      assert.ok(heads.includes("Invoicing type") && heads.includes("Rate profile in ETRAQ"), heads.join("|"));
      assert.ok(!heads.some((h) => h.startsWith("Crew")), "only the view's columns: " + heads.join("|"));
      assert.ok(await page.locator("#missions-body tr.ml-group").count() >= 1, "grouped by site");
      assert.equal(await page.locator("#missions-views .mv-mod").count(), 0);
      assert.equal(await page.locator("#missions-views .mv-hidden-note").count(), 0, "an Admin sees every column");
      await page.click("#missions-views [data-view-menu]");
      const menu = await page.locator("#missions-views .mv-menu button").allInnerTexts();
      assert.deepEqual(menu.map((x) => x.trim()), ["Edit view…", "Save as my copy", "Delete view"], "a sharer edits or deletes it; a shared view is not an 'open first' view");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("a sharer ticks Share in the editor; a shared view is never 'open first'; it can be made personal again", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.click("#missions-views [data-view-new]");
      await page.locator("#modal-mission-view:not(.hidden)").waitFor();
      assert.ok(await page.locator("#mv-share-row").isVisible());
      await page.fill("#mv-name", "Night crews");
      await page.check("#mv-default");
      await page.check("#mv-share");
      assert.ok(!(await page.locator("#mv-default-row").isVisible()), "open-first is hidden for a shared view");
      await page.click("#mv-save");
      await page.locator("#modal-mission-view").waitFor({ state: "hidden" });
      let v = await page.evaluate(() => cloud.missionViews().find((x) => x.name === "Night crews"));
      assert.ok(v.shared && !v.isDefault, JSON.stringify(v));
      assert.equal(await page.locator("#missions-views .mv-wrap.shared").count(), 4);
      // a second shared view with the same name is refused in words
      await page.click("#missions-views [data-view-new]");
      await page.locator("#modal-mission-view:not(.hidden)").waitFor();
      await page.fill("#mv-name", "night crews");
      await page.check("#mv-share");
      await page.click("#mv-save");
      assert.match(await page.locator("#mv-error").innerText(), /shared view is already called/);
      await page.click("#modal-mission-view .modal-actions [data-close]");
      // stop sharing: a starter view (nobody's) becomes the person's own
      await page.click("#missions-views [data-view]:has-text('Job details')");
      await page.click("#missions-views [data-view-menu]");
      await page.click("#missions-views [data-mv=edit]");
      assert.ok(await page.locator("#mv-share").isChecked());
      await page.uncheck("#mv-share");
      await page.click("#mv-save");
      await page.locator("#modal-mission-view").waitFor({ state: "hidden" });
      v = await page.evaluate(() => ({ ...cloud.missionViews().find((x) => x.name === "Job details"), me: cloud.myId() }));
      assert.ok(!v.shared && v.ownerId && v.ownerId === v.me, JSON.stringify(v));
      assert.equal(await page.locator("#missions-views .mv-wrap.shared").count(), 3);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("an Engineer (no right to share) uses a shared view, sees no Share box, and saves a copy of their own", async () => {
      const { ctx, page, errors } = await open("?demo&role=engineer");
      await toMissions(page);
      assert.equal(await page.locator("#missions-views .mv-wrap.shared").count(), 3, "the Engineer sees the shared views");
      await page.click("#missions-views [data-view]:has-text('Invoicing')");
      // the paper columns are for another role: not drawn, and the view says so
      const heads = (await page.locator("#missions-table thead th:visible").allInnerTexts()).map((h) => h.trim());
      assert.ok(!heads.includes("Invoicing type") && !heads.includes("Rate for customer"), heads.join("|"));
      assert.match(await page.locator("#missions-views .mv-hidden-note").innerText(), /Hidden for your role: 8 of this view's columns/);
      await page.click("#missions-views [data-view-menu]");
      assert.deepEqual((await page.locator("#missions-views .mv-menu button").allInnerTexts()).map((x) => x.trim()), ["Save as my copy"]);
      await page.evaluate(() => { state.missions.group = "board"; renderMissionList(); });
      const bar = await page.locator("#missions-views .mv-mod").innerText();
      assert.match(bar, /Group by/);
      assert.equal(await page.locator("#missions-views .mv-mod [data-mv=save]").count(), 0, "no Save view on a shared view");
      assert.equal(await page.locator("#missions-views .mv-mod [data-mv=saveas]").count(), 1);
      await page.click("#missions-views .mv-mod [data-mv=saveas]");
      await page.locator("#modal-mission-view:not(.hidden)").waitFor();
      assert.ok(!(await page.locator("#mv-share-row").isVisible()), "no Share box without the right");
      await page.fill("#mv-name", "My invoicing");
      await page.click("#mv-save");
      await page.locator("#modal-mission-view").waitFor({ state: "hidden" });
      const mine = await page.evaluate(() => cloud.missionViews().find((x) => x.name === "My invoicing"));
      assert.ok(mine && !mine.shared);
      // she cannot share or change a shared view (the database refuses; the app does not offer it)
      const err = await page.evaluate(async () => { try { await cloud.saveMissionView({ name: "Sneaky", definition: {}, shared: true }); return ""; } catch (e) { return e.message; } });
      assert.match(err, /cannot save or share/);
      const err2 = await page.evaluate(async () => { const s = cloud.missionViews().find((x) => x.shared); try { await cloud.saveMissionView({ id: s.id, name: "Renamed", definition: s.definition }); return ""; } catch (e) { return e.message; } });
      assert.ok(err2 || (await page.evaluate(() => cloud.missionViews().filter((x) => x.shared).every((x) => x.name !== "Renamed"))), "the shared view is not renamed");
      // the copy of a shared view: Save as my copy
      await page.click("#missions-views [data-view]:has-text('Crew & board')");
      await page.click("#missions-views [data-view-menu]");
      await page.click("#missions-views [data-mv=duplicate]");
      assert.ok(await page.evaluate(() => cloud.missionViews().some((x) => x.name === "Crew & board" && !x.shared)), "a personal copy with the same name");
      assert.equal(await page.locator("#missions-views .mv-wrap.shared").count(), 3);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("a sharer who cannot see the money columns saves a shared view without losing them", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      const out = await page.evaluate(async () => {
        const inv = cloud.missionViews().find((x) => x.name === "Invoicing");
        const keep = window.can;
        window.can = (area, level) => (area === "missioncommercial" || area === "missionfees" ? false : keep(area, level));
        try {
          mvSelect(inv.id);
          state.missions.group = "board";
          renderMissionList();
          await mvSaveActive();
        } finally { window.can = keep; }
        const after = cloud.missionViews().find((x) => x.id === inv.id);
        return { cols: after.definition.cols, group: after.definition.group };
      });
      assert.equal(out.group, "board", "the change was saved");
      for (const k of ["invoicingType", "customerRates", "managementFee", "transport"]) assert.ok(out.cols.includes(k), "still in the view: " + k);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("the Share mission views right is in Users & roles (Admin, Manager, Site Admin allowed to begin with)", async () => {
      const { ctx, page, errors } = await open("?demo");
      const row = await page.evaluate(() => PERM_AREAS.flatMap((g) => g.items).find((i) => i.key === "missionviewshare"));
      assert.ok(row && row.allowOnly && row.label === "Share mission views");
      const levels = await page.evaluate(() => Object.fromEntries(["admin", "manager", "siteadmin", "engineer", "viewer"].map((r) => [r, cloud.data.perms[r].missionviewshare])));
      assert.deepEqual(levels, { admin: "edit", manager: "edit", siteadmin: "edit", engineer: "none", viewer: "none" });
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    console.log("all mission-views-share checks passed");
  } catch (e) { process.exitCode = 1; } finally { await browser.close(); server.close(); }
})();
