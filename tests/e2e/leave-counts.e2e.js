/* Acceptance run for the leave headcounts on a board and the Standby / Leave
   filter on the Org Chart, driving the real app in Chromium against the shared
   fake backend.
     NODE_PATH=$(npm root -g) node tests/e2e/leave-counts.e2e.js
   Seed (harness.seedBase): Board One has four people on missions, one on annual
   leave, one permanent and two on-call people unplaced; Board Two has two
   unplaced. Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const h = require("./harness");

const T = h.iso(new Date());
const SRC = h.isWeekend(T) ? h.prevWorking(T) : T;

async function step(name, fn) {
  try { await fn(); console.log("ok - " + name); }
  catch (e) { console.log("FAIL - " + name + "\n   " + (e && e.stack || e).split("\n").slice(0, 5).join("\n   ")); throw e; }
}

(async () => {
  const env = await h.launch();
  let failed = false;
  try {
    const db = new h.FakeDb();
    h.seedBase(db, { src: SRC });
    const a = await env.openAs(db, h.USERS.a);
    const p = a.page;
    await p.evaluate((d) => { state.date = d; return refreshAndRender(); }, SRC);

    const zoneCount = (z) => p.locator(`.zone[data-zone="${z}"] .zone-count`).innerText();

    await step("each leave zone shows its headcount, like a mission card", async () => {
      assert.equal(await zoneCount("annual"), "1");
      for (const z of ["sick", "business", "unpaid", "exchange"]) assert.equal(await zoneCount(z), "0", z);
      const missionCounts = await p.locator("#missions-grid .m-count").allInnerTexts();
      assert.deepEqual(missionCounts.map(Number).sort(), [1, 1, 2]);
    });

    await step("the count follows a move into a leave zone", async () => {
      await p.evaluate(() => assignEmployeesTo(["e6"], { zone: "sick" }));
      await p.waitForFunction(() => document.querySelector('.zone[data-zone="sick"] .zone-count').textContent === "1");
      assert.equal(await zoneCount("annual"), "1");
    });

    // Org Chart, everything expanded so every person is a row in the outline
    await p.click(".tab-orgchart");
    await p.waitForSelector("#oc-outline .oc-ol-row");
    // "Show to" sits in the Filters drawer, under the filters
    const showTo = (v) => p.evaluate((x) => { const s = document.querySelector("#oc-level"); s.value = x; s.dispatchEvent(new Event("change")); }, v);
    await showTo("all");
    const people = () => p.locator("#oc-outline .oc-ol-row.l-employee").count();
    const pools = () => p.locator("#oc-outline .oc-ol-row.l-bucket").count();
    const sec = p.locator('#orgchart-filters .lf-sec[data-filter="statuses"]');
    const openDrawer = async () => { if (!(await p.isVisible("#orgchart-filter-pop"))) await p.click("#btn-orgchart-filter-pop"); };
    const pick = async (key) => { await openDrawer(); await sec.locator(`.lf-opt[data-v="${key}"]`).click(); };

    await step("by default the chart includes everyone on standby and leave", async () => {
      // 4 on missions + Board One's pool (annual, sick, 2 on-call standby) + Board Two's 2 standby
      assert.equal(await people(), 10);
      assert.equal(await pools(), 2);
      assert.equal(await p.isVisible("#orgchart-filter-count"), false, "no filter on");
    });

    await step("the Filters drawer lists standby and every leave type with today's count", async () => {
      await openDrawer();
      const labels = await sec.locator(".lf-opt").evaluateAll((bs) => bs.map((b) => b.querySelector("span").textContent + " " + b.querySelector("small").textContent));
      assert.deepEqual(labels, [
        "Standby 4", "Annual Leave 1", "Sick Leave 1", "Business Leave 0", "Unpaid Leave 0", "Exchange Working Day 0", "None, missions only 0",
      ]);
    });

    await step("keeping only the leave types leaves out standby", async () => {
      await pick("annual");
      await pick("sick");
      assert.equal(await people(), 6);
      assert.equal(await pools(), 1, "Board Two's pool was all standby, so it goes");
      assert.match(await sec.locator(".lf-on").innerText(), /^2 on/);
      assert.equal((await p.innerText("#orgchart-filter-count")).trim(), "1");
    });

    await step("None, missions only shows only the people on missions", async () => {
      await sec.locator(".lf-sec-head [data-rm]").click();
      await pick("__none__");
      assert.equal(await people(), 4);
      assert.equal(await pools(), 0);
      // the root's crew count follows what is shown
      assert.match(await p.locator("#oc-outline .oc-ol-row.l-root .oc-cnt").innerText(), /· 4 crew$/);
    });

    await step("Clear brings everyone back", async () => {
      await sec.locator(".lf-sec-head [data-rm]").click();
      assert.equal(await people(), 10);
      assert.equal(await pools(), 2);
    });

    await step("the choice survives a change of day", async () => {
      await pick("__none__");
      assert.equal(await people(), 4);
      await p.keyboard.press("Escape");
      await p.evaluate((d) => { state.date = d; return refreshAndRender(); }, h.nextWorking(SRC));
      await p.evaluate((d) => { state.date = d; return refreshAndRender(); }, SRC);
      await p.waitForSelector("#oc-outline .oc-ol-row");
      await showTo("all");
      assert.equal(await people(), 4);
      assert.equal(await pools(), 0);
    });

    assert.deepEqual(a.errors, [], "no console errors");
    console.log("all leave-count checks passed");
  } catch (e) {
    failed = true;
  } finally {
    await env.close();
  }
  process.exit(failed ? 1 : 0);
})();
