/* The crew link on a holiday (crew-planner.js stepsOn, migration-2026-12-18-crew-holiday.sql), on the demo data
   (/?demo), where Non-Rayong has the crew link on and Saturdays are its weekend. Checks that
     - an empty Saturday shows no crew steps,
     - once the Saturday has a mission the steps show, with Send to crew, but not before the database has the
       migration (crew_status without day_off),
     - the Send dialog counts the people who are off as Day off, apart from the total, and Send works,
     - only the people with something on count in Crew opened (the people who are off get a day-off card),
     - taking someone off the Saturday mission and sending again shows them as -> Day off, a change to confirm,
     - the reminder covers the Saturday when it is tomorrow (dueDates), and never an empty one.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/crew-holiday.e2e.js [screenshot-folder]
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
    const sendText = () => page.locator('#crew-steps [data-cs="send"]').innerText();

    await step("an empty Saturday shows no crew steps, and the reminder leaves it out", async () => {
      await go(sat);
      assert.equal(await page.evaluate((d) => isNonWorkingDate(d, "b1"), sat), true, "Saturday is the demo board's weekend");
      assert.equal(await page.locator("#crew-steps").count(), 0);
      assert.equal(await page.evaluate((d) => CrewPlanner.dueDates("b1").includes(d), sat), false);
    });

    let crew;
    await step("a Saturday with a mission shows the steps, with Send to crew", async () => {
      crew = await page.evaluate((d) => {
        const db = window.__demo.db, u = window.__demo.user;
        const m = db.t("missions").find((x) => x.board_id === "b1" && x.plan_date === window.DemoSeed.NEXT);
        const id = "e2e-sat-mission";
        db.exec({ table: "missions", op: "insert", values: { ...m, id, plan_date: d, number: m.number } }, u);
        const people = db.t("employees").filter((e) => e.board_id === "b1" && e.trigo_id && e.contract === "permanent").slice(0, 3).map((e) => e.id);
        for (const emp of people) db.exec({ table: "assignments", op: "insert", values: { employee_id: emp, plan_date: d, mission_id: id, part: "day" } }, u);
        return people;
      }, sat);
      await go(sat);
      await page.waitForSelector("#crew-steps", { timeout: 10000 });
      assert.match(await sendText(), /not sent yet|Ready to send/i);
      assert.equal(await page.locator('#crew-steps [data-cs-act="send"]').count(), 1);
      await shot(page, "1-saturday-steps", "#toolbar-row2");
    });

    await step("before migration-2026-12-18 (no day_off from crew_status) a holiday shows no steps, so nobody is sent Standby", async () => {
      await page.evaluate(async (d) => {
        const db = window.__demo.db, real = db.rpcs.crew_status;
        db.rpcs.crew_status = (a, u) => { const r = real(a, u); if (r) delete r.day_off; return r; };
        delete cloud.data.crew["b1|" + d];
        await refreshAndRender();
        db.rpcs.crew_status = real;
      }, sat);
      assert.equal(await page.locator("#crew-steps").count(), 0);
      await page.evaluate(async (d) => { delete cloud.data.crew["b1|" + d]; await refreshAndRender(); }, sat);
      await page.waitForSelector("#crew-steps", { timeout: 10000 });
    });

    await step("the Send dialog counts the people who are off as Day off, not in the total; Send works", async () => {
      await page.click('#crew-steps [data-cs-act="send"]');
      await page.waitForSelector("#modal-crew .cs-legend");
      const legend = await page.locator("#modal-crew .cs-legend").innerText();
      assert.match(legend, /Day off \d+/, legend);
      assert.match(legend, /Standby 0/, "nobody is told to stand by: " + legend);
      assert.match(await page.locator("#modal-crew").innerText(), new RegExp(`· ${crew.length} people`));
      await shot(page, "2-send-saturday", "#modal-crew");
      await page.click("#modal-crew #crew-go");
      await page.waitForSelector("#modal-crew.hidden", { state: "attached" });
      await page.waitForFunction(() => /Sent/.test((document.querySelector('#crew-steps [data-cs="send"]') || {}).innerText || ""));
    });

    await step("Crew opened counts only the people with something on; the others got a day-off card", async () => {
      const r = await page.evaluate((d) => {
        const db = window.__demo.db;
        const s = db.t("crew_sends").find((x) => x.board_id === "b1" && x.plan_date === d);
        const kinds = {};
        for (const c of db.t("crew_cards").filter((x) => x.send_id === s.id)) kinds[c.card.kind] = (kinds[c.card.kind] || 0) + 1;
        return { kinds, reach: CrewPlanner.model("b1", d).reach.length, people: cloud.crewStatusOn("b1", d).sends[0].people };
      }, sat);
      assert.equal(r.kinds.mission, crew.length);
      assert.ok(r.kinds.off > 0, "the rest are off");
      assert.equal(r.kinds.none || 0, 0, "no Standby cards on a Saturday");
      assert.equal(r.reach, crew.length - 0 - (await page.evaluate((ids) => ids.filter((id) => { const e = window.__demo.db.t("employees").find((x) => x.id === id); return !e.trigo_id && !e.phone; }).length, crew)));
      assert.equal(r.people, crew.length, "the Sent line counts the crew");
      assert.match(await page.locator('#crew-steps [data-cs="opened"]').innerText(), new RegExp(`of ${r.reach}`));
    });

    await step("taken off the Saturday and sent again: -> Day off, and a change to confirm", async () => {
      await page.evaluate(([d, emp]) => {
        const db = window.__demo.db, u = window.__demo.user;
        const a = db.t("assignments").find((x) => x.employee_id === emp && x.plan_date === d);
        db.exec({ table: "assignments", op: "delete", filters: [["eq", "id", a.id]] }, u);
      }, [sat, crew[0]]);
      await page.waitForFunction(() => /Changed since sent/.test((document.querySelector('#crew-steps [data-cs="send"]') || {}).innerText || ""), null, { timeout: 10000 });
      await page.click('#crew-steps [data-cs-act="again"]');
      await page.waitForSelector("#modal-crew .cs-pair");
      assert.match(await page.locator("#modal-crew .cs-pair").first().innerText(), /Day off/);
      await shot(page, "3-send-again-day-off", "#modal-crew");
      await page.click("#modal-crew #crew-go");
      await page.waitForSelector("#modal-crew.hidden", { state: "attached" });
      await page.waitForFunction(() => /0 of 1 confirmed/.test((document.querySelector('#crew-steps [data-cs="changes"]') || {}).innerText || ""), null, { timeout: 10000 });
      const sent = await page.evaluate(([d, emp]) => {
        const db = window.__demo.db;
        const s = db.t("crew_sends").filter((x) => x.board_id === "b1" && x.plan_date === d).sort((a, b) => b.seq - a.seq)[0];
        const c = db.t("crew_cards").find((x) => x.send_id === s.id && x.employee_id === emp);
        return c.change + " " + c.card.kind;
      }, [sat, crew[0]]);
      assert.equal(sent, "major off");
    });

    await step("the reminder covers the planned Saturday when it is tomorrow", async () => {
      const r = await page.evaluate((d) => ({ due: CrewPlanner.dueDates("b1"), tomorrow: addDays(todayStr(), 1) }), sat);
      assert.equal(r.due.includes(sat), r.tomorrow === sat, JSON.stringify(r));
      assert.deepEqual(errors, [], "page errors");
    });
    console.log("all crew holiday checks passed");
  } catch (e) {
    failed = true;
    if (!/^AssertionError|FAIL/.test(String(e && e.name))) console.log("FAIL - " + (e && e.stack || e).split("\n").slice(0, 4).join("\n   "));
  } finally {
    await browser.close();
    server.close();
    process.exit(failed ? 1 : 0);
  }
})();
