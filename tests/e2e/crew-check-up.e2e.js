/* Crew link check-up (migration-2026-12-19-crew-check-up.sql), on the demo data (/?demo). Checks that
     - someone moved to another board after the day was sent shows in Send again as "Not on the plan", and once it is
       sent their phone no longer has the old board's card (crew_cards_for takes each board's latest send),
     - the crew page gets the next working day and the reminder time for its "not sent yet" banner,
     - a note to Standby reaches nobody on a Saturday, the composer says why, and does not start on Standby there.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/crew-check-up.e2e.js [screenshot-folder]
   Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..", "..");
const SHOTS = process.argv[2] || null;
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
  catch (e) { console.log("FAIL - " + name + "\n   " + (e && e.stack || e).split("\n").slice(0, 40).join("\n   ")); throw e; }
}
const shot = async (page, name, sel) => { if (!SHOTS) return; await page.locator(sel).first().screenshot({ path: path.join(SHOTS, name + ".png") }); };

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  let failed = false;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await page.goto(base + "?demo");
    await page.waitForSelector("#crew-steps", { state: "attached", timeout: 20000 });
    // the next Saturday from tomorrow on
    const sat = await page.evaluate(() => { let d = addDays(todayStr(), 1); while (new Date(d + "T00:00:00").getDay() !== 6) d = addDays(d, 1); return d; });
    const go = (d) => page.evaluate(async (d) => { D().activeBoardId = "b1"; state.date = d; await refreshAndRender(); }, d);
    const next = await page.evaluate(() => window.DemoSeed.NEXT);

    let moved;
    await step("someone moved to another board: Send again lists them as Not on the plan, and their old card goes", async () => {
      moved = await page.evaluate((d) => {
        const db = window.__demo.db;
        const s = db.t("crew_sends").filter((x) => x.board_id === "b1" && x.plan_date === d).sort((a, b) => b.seq - a.seq)[0];
        const c = db.t("crew_cards").find((x) => x.send_id === s.id && x.card.kind === "mission" && (db.t("employees").find((e) => e.id === x.employee_id) || {}).trigo_id
          && db.t("assignments").some((a) => a.employee_id === x.employee_id && a.plan_date === d));
        const e = db.t("employees").find((x) => x.id === c.employee_id);
        const token = db.rpcs.crew_sign_in({ p_ident: e.trigo_id, p_pin: "4821", p_device: "e2e-moved" }).token;
        return { emp: e.id, token, host: c.card.host };
      }, next);
      const cardsOn = () => page.evaluate(([t, d]) => window.__demo.db.rpcs.crew_cards_for({ p_token: t }).cards.filter((c) => c.date === d).map((c) => c.card && c.card.host), [moved.token, next]);
      assert.deepEqual(await cardsOn(), [moved.host], "before: the card from Non-Rayong");
      await page.evaluate(([emp, d]) => {
        const db = window.__demo.db, u = window.__demo.user;
        for (const a of db.t("assignments").filter((x) => x.employee_id === emp && x.plan_date === d)) db.exec({ table: "assignments", op: "delete", filters: [["eq", "id", a.id]] }, u);
        db.exec({ table: "employees", op: "update", values: { board_id: "b2" }, filters: [["eq", "id", emp]] }, u);
      }, [moved.emp, next]);
      await page.evaluate(async () => { await refreshAndRender(); });
      await page.waitForFunction(() => /Changed since sent/.test((document.querySelector('#crew-steps [data-cs="send"]') || {}).innerText || ""), null, { timeout: 10000 });
      await page.click('#crew-steps [data-cs-act="again"]');
      await page.waitForSelector("#modal-crew .cs-pair");
      const pairs = await page.locator("#modal-crew .cs-pair").allInnerTexts();
      assert.ok(pairs.some((p) => /Not on the plan/.test(p)), pairs.join(" | "));
      await shot(page, "1-send-again-moved", "#modal-crew");
      await page.click("#modal-crew #crew-go");
      await page.waitForSelector("#modal-crew.hidden", { state: "attached" });
      await page.waitForFunction(() => !/Changed since sent/.test((document.querySelector('#crew-steps [data-cs="send"]') || {}).innerText || ""), null, { timeout: 10000 });
      assert.deepEqual(await cardsOn(), [], "after Send again: no card from Non-Rayong any more");
      const r = await page.evaluate((t) => window.__demo.db.rpcs.crew_cards_for({ p_token: t }), moved.token);
      assert.ok(r.next_day > r.today && /^\d\d:\d\d$/.test(r.reminder), "the page gets next_day and reminder: " + JSON.stringify([r.next_day, r.reminder]));
    });

    await step("a note to Standby reaches nobody on a Saturday, and the composer says why", async () => {
      await page.evaluate((d) => {
        const db = window.__demo.db, u = window.__demo.user;
        const m = db.t("missions").find((x) => x.board_id === "b1" && x.plan_date === window.DemoSeed.NEXT);
        db.exec({ table: "missions", op: "insert", values: { ...m, id: "e2e-sat-mission", plan_date: d } }, u);
      }, sat);
      await go(sat);
      await page.waitForSelector("#crew-steps", { timeout: 10000 });
      assert.equal(await page.evaluate(() => CrewNotes.reach("b1", { audience: "standby" }).length), 0, "nobody on Standby on a Saturday");
      await page.click('#crew-steps [data-cs="notes"]');
      await page.waitForSelector('#crew-steps [data-cn="new"]');
      await page.click('#crew-steps [data-cn="new"]');
      await page.waitForSelector("#cn-aud");
      assert.notEqual(await page.locator("#cn-aud").inputValue(), "standby", "a Saturday does not start on Standby");
      await page.selectOption("#cn-aud", "standby");
      assert.match(await page.locator("#cn-reach").innerText(), /Nobody is on Standby on .*day off for this board/s);
      await shot(page, "2-note-standby-saturday", "#cn-reach");
      assert.deepEqual(errors, [], "page errors");
    });
    console.log("all crew check-up checks passed");
  } catch (e) {
    failed = true;
    if (!/^AssertionError|FAIL/.test(String(e && e.name))) console.log("FAIL - " + (e && e.stack || e).split("\n").slice(0, 4).join("\n   "));
  } finally {
    await browser.close();
    server.close();
    process.exit(failed ? 1 : 0);
  }
})();
