/* Split days on the board (migration-2026-12-13, design/split-day-options.html: route A, board designs 2 and 3),
   in the browser-only demo (/?demo), whose sample data has one Non-Rayong person on a morning and an afternoon
   mission. Checks that
     - the person shows on both missions, with an AM and a PM mark and each half's hours, and the crew counts read
       "N + 1 half";
     - right-click → Split day… opens the dialog with both halves filled in; changing the afternoon to Annual Leave
       saves an 'am' mission row and a 'pm' leave row, and the leave tab shows the person with a PM mark;
     - Undo puts the morning and afternoon missions back;
     - dragging the PM card to Standby frees that half only (a "PM free" card in the pool, the morning stays), and
       dragging the "PM free" card onto another mission fills the afternoon there;
     - the dialog refuses an afternoon that ends before it starts;
     - Overview's numbers count the person once.
   It serves the repo itself and blocks every request that is not local, like demo-mode.e2e.js.
     NODE_PATH=$(npm root -g) node tests/e2e/split-day.e2e.js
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
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
  await page.goto(base + "?demo");
  await page.waitForSelector("#board-tabs .board-tab", { state: "attached", timeout: 20000 });
  await page.waitForSelector(".emp-card.half-am", { timeout: 10000 });

  // the split person, their two missions and today's rows for them
  const who = await page.evaluate(() => {
    const [id, h] = Object.entries(getPlan().halves)[0];
    return { id, am: h.am.missionId, pm: h.pm.missionId, date: state.date };
  });
  const rows = () => page.evaluate(({ id, date }) => window.__demo.db.t("assignments")
    .filter((a) => a.employee_id === id && a.plan_date === date)
    .map((a) => [a.part, a.mission_id || a.zone]).sort(), who);
  const card = (missionId, part) => page.locator(`.mission-body[data-drop="mission:${missionId}"] .emp-card[data-emp-id="${who.id}"]${part ? `.half-${part}` : ""}`);
  // HTML5 drag and drop, as the board's own handlers see it: dragstart on the card (which says which half it is),
  // then drop on the target with the same DataTransfer (headless Chromium doesn't carry a mouse drag between them)
  const drag = (from, to) => page.evaluate(([from, to]) => {
    const dt = new DataTransfer();
    const src = document.querySelector(from), dst = document.querySelector(to);
    src.dispatchEvent(new DragEvent("dragstart", { dataTransfer: dt, bubbles: true, cancelable: true }));
    dst.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    src.dispatchEvent(new DragEvent("dragend", { dataTransfer: dt, bubbles: true }));
  }, [from, to]);
  let failed = false;
  try {
    await step("the split person is on both missions with AM and PM marks and hours; the counts say + 1 half", async () => {
      assert.equal(await card(who.am, "am").count(), 1, "AM card on the morning mission");
      assert.equal(await card(who.pm, "pm").count(), 1, "PM card on the afternoon mission");
      assert.match(await card(who.am, "am").locator(".emp-half").innerText(), /AM\s*08:00–12:00/);
      assert.match(await card(who.pm, "pm").locator(".emp-half").innerText(), /PM\s*13:00–17:00/);
      const counts = await page.locator(".m-count-split").allInnerTexts();
      assert.equal(counts.length, 2, "two missions with a half: " + counts);
      for (const c of counts) assert.match(c, /^\d+ \+ 1 half$/);
      assert.deepEqual(await rows(), [["am", who.am], ["pm", who.pm]]);
    });

    await step("Split day…: the dialog has both halves; an afternoon on Annual Leave saves an am mission row and a pm leave row", async () => {
      await card(who.am, "am").click({ button: "right" });
      await page.locator("#context-menu .ctx-item", { hasText: "Split day…" }).click();
      await page.locator("#modal-split:not(.hidden)").waitFor();
      assert.equal(await page.inputValue("#split-am"), "m:" + who.am);
      assert.equal(await page.inputValue("#split-pm"), "m:" + who.pm);
      assert.equal(await page.inputValue("#split-pm-start"), "13:00");
      // an afternoon that ends before it starts can't be saved
      await page.fill("#split-pm-end", "12:30");
      assert.equal(await page.locator("#btn-split-save").isDisabled(), true, "Save is off");
      assert.match(await page.locator("#split-note").innerText(), /ends before it starts/);
      await page.selectOption("#split-pm", "z:annual");
      assert.equal(await page.locator("#split-pm-start").isDisabled(), true, "a leave half has no hours");
      await page.click("#btn-split-save");
      await page.locator("#modal-split.hidden").waitFor({ state: "attached" });
      await page.waitForFunction(({ id }) => document.querySelector(`[data-drop="zone:annual"] .emp-card[data-emp-id="${id}"]`), who);
      assert.deepEqual(await rows(), [["am", who.am], ["pm", "annual"]]);
      assert.equal(await page.locator(`[data-drop="zone:annual"] .emp-card[data-emp-id="${who.id}"].half-pm`).count(), 1, "PM mark on the leave tab");
      assert.equal(await card(who.pm).count(), 0, "gone from the afternoon mission");
    });

    await step("Undo puts the morning and afternoon missions back", async () => {
      await page.click("#btn-undo");
      await card(who.pm, "pm").waitFor();
      assert.deepEqual(await rows(), [["am", who.am], ["pm", who.pm]]);
    });

    await step("dragging the PM card to Standby frees the afternoon only; the PM free card fills it on another mission", async () => {
      await drag(`.mission-body[data-drop="mission:${who.pm}"] .emp-card[data-emp-id="${who.id}"].half-pm`, '[data-drop="pool"][data-pool="standby"]');
      const free = page.locator(`[data-pool="standby"] .emp-card[data-emp-id="${who.id}"].half-free`);
      await free.waitFor();
      assert.match(await free.locator(".emp-half").innerText(), /PM free/);
      assert.deepEqual(await rows(), [["am", who.am]]);
      assert.equal(await card(who.am, "am").count(), 1, "the morning stays");
      // another day mission of this board
      const other = await page.evaluate(({ am, pm }) => getPlan().missions.find((m) => !m.hidden && m.shift !== "night" && m.id !== am && m.id !== pm).id, who);
      await drag(`[data-pool="standby"] .emp-card[data-emp-id="${who.id}"].half-free`, `.mission-body[data-drop="mission:${other}"]`);
      await card(other, "pm").waitFor();
      assert.deepEqual(await rows(), [["am", who.am], ["pm", other]]);
      assert.equal(await page.locator(`[data-pool="standby"] .emp-card[data-emp-id="${who.id}"]`).count(), 0, "no longer free");
    });

    await step("the board's numbers count the split person once", async () => {
      const s = await page.evaluate(() => {
        const st = boardStats(D().activeBoardId);
        return { sum: st.assigned + st.leave + st.standby + st.onHoliday + st.oncallAvailable, total: st.total };
      });
      assert.equal(s.sum, s.total, "assigned + leave + standby + free on-call = total");
    });

    await step("in Thai the half marks, the count and the Split day dialog are Thai", async () => {
      await page.evaluate(() => I18N.setLang("th"));
      await page.waitForFunction(() => document.documentElement.lang === "th");
      await page.waitForTimeout(400);
      assert.match(await card(who.am, "am").locator(".emp-half").innerText(), /^เช้า/);
      assert.match((await page.locator(".m-count-split").allInnerTexts()).join(" "), /ครึ่งวัน/);
      await card(who.am, "am").click({ button: "right" });
      await page.locator("#context-menu .ctx-item", { hasText: "แบ่งครึ่งวัน…" }).click();
      await page.locator("#modal-split:not(.hidden)").waitFor();
      await page.waitForTimeout(400);
      const mine = /Split day|Morning|Afternoon|\bAM\b|\bPM\b|\bhalf\b|Free \(/;
      const left = await page.evaluate(() => I18N.missing());
      assert.deepEqual(left.filter((s) => mine.test(s)), [], "English left in Thai");
      assert.equal(await page.locator("#modal-split .split-am .split-tag").innerText(), "ช่วงเช้า");
      await page.locator("#modal-split [data-close]").first().click();
      await page.evaluate(() => I18N.setLang("en"));
      assert.deepEqual(errors, [], "page errors");
    });

    await step("the crew page shows the split day as one ticket in two parts, with the move between them", async () => {
      const tid = await page.evaluate((id) => D().employees.find((e) => e.id === id).trigoId, who.id);
      // a context of its own: the seed again, with the copy the planner sent (the board's changes above are not sent)
      const c2 = await browser.newContext({ viewport: { width: 390, height: 900 } });
      const ph = await c2.newPage();
      await ph.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
      await ph.goto(base + "crew.html?demo");
      await ph.click("#cr-lang-en");
      await ph.fill("#cr-id", tid);
      await ph.fill("#cr-pin", "4821");
      await ph.click("#cr-form button[type=submit]");
      await ph.waitForSelector(".cr-card.cr-split", { timeout: 10000 });
      assert.deepEqual(await ph.locator(".cr-part .cr-part-tag").allInnerTexts(), ["Morning", "Afternoon"]);
      assert.deepEqual(await ph.locator(".cr-part-time").allInnerTexts(), ["08:00–12:00", "13:00–17:00"]);
      assert.match(await ph.locator(".cr-move").innerText(), /Afternoon: move to .+\s+Lunch 12:00–13:00/);
      assert.equal(await ph.locator(".cr-part .cr-btn.map").count(), 2, "a map for each half");
      await ph.click("#cr-lang-th");
      assert.deepEqual(await ph.locator(".cr-part .cr-part-tag").allInnerTexts(), ["ช่วงเช้า", "ช่วงบ่าย"]);
      await c2.close();
    });
  } catch (e) {
    failed = true;
  }
  await browser.close();
  server.close();
  if (failed) process.exit(1);
  console.log("ALL SPLIT-DAY CHECKS PASSED");
})();
