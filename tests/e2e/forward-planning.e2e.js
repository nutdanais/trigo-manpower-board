/* Acceptance run for the forward-planning release (brief §4.4, §5.4, §6.6),
   driving the real app in Chromium against the shared fake backend.
     NODE_PATH=$(npm root -g) node tests/e2e/forward-planning.e2e.js
   Each scenario starts from a fresh database. Exits non-zero on the first
   failed check. */
"use strict";

const assert = require("node:assert/strict");
const h = require("./harness");
const ExcelJS = require("../../vendor/exceljs.min.js");

const T = h.iso(new Date());
const SRC = h.isWeekend(T) ? h.prevWorking(T) : T;   // the day carried from
const H = h.nextWorking(T);                          // horizon end: last confirmed day
const F = h.nextWorking(H);                          // first forecast working day

let failures = 0;
async function step(name, fn) {
  try { await fn(); console.log("ok - " + name); }
  catch (e) { failures++; console.log("FAIL - " + name + "\n   " + (e && e.stack || e).split("\n").slice(0, 4).join("\n   ")); throw e; }
}
async function until(fn, what, ms = 8000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("timed out waiting for: " + what + (last instanceof Error ? " (" + last.message + ")" : ""));
}
async function gotoDate(page, date) {
  await page.evaluate((d) => { state.date = d; clearSelection(); return refreshAndRender(); }, date);
}
async function gotoBoard(page, id) {
  await page.evaluate((b) => { D().activeBoardId = b; return refreshAndRender(); }, id);
}
const missionCard = (page, number) => page.locator("#missions-grid .mission-card", { has: page.locator(".m-number", { hasText: new RegExp("^" + number + "$") }) });
function placeOf(db, table, empId, date) {
  const a = db.t(table).find((r) => r.employee_id === empId && r.plan_date === date);
  if (!a) return "standby";
  if (a.zone) return "zone:" + a.zone;
  const m = db.t(table === "assignments" ? "missions" : "forecast_missions").find((x) => x.id === (a.mission_id || a.forecast_mission_id));
  return m ? m.number : "?";
}
function asUser(db, user) { return (q) => { const r = db.exec(q, user); if (r.error) throw new Error(r.error.message); return r; }; }

(async () => {
  const env = await h.launch();
  try {
    /* ================= Part A: staleness + Review changes ================= */
    {
      const db = new h.FakeDb();
      h.seedBase(db, { src: SRC });
      const a = await env.openAs(db, h.USERS.a);
      const pa = a.page;
      await gotoDate(pa, H);

      await step("A: Carry over copies the source day and stamps the carry", async () => {
        await pa.click("#btn-reset-board");
        await until(async () => (await pa.locator("#missions-grid .mission-card").count()) === 3, "3 carried missions");
        const s = db.t("plan_day_stamps").find((x) => x.board_id === "b1" && x.plan_date === H);
        assert.equal(s.carried_from, SRC);
        assert.equal(await pa.locator(".plan-banner-stale").count(), 0, "no banner straight after a carry");
      });

      await step("A1: another engineer moving one person and deleting one assignment on the source day raises the banner (live)", async () => {
        const exec = asUser(db, h.USERS.b);
        exec({ table: "assignments", op: "update", values: { mission_id: "s102" }, filters: [["eq", "employee_id", "e1"], ["eq", "plan_date", SRC]] });
        exec({ table: "assignments", op: "delete", filters: [["eq", "employee_id", "e4"], ["eq", "plan_date", SRC]] });
        await until(async () => (await pa.locator(".plan-banner-stale").count()) === 1, "stale banner");
        const text = await pa.textContent(".plan-banner-stale");
        assert.match(text, /has been edited since/);
        assert.match(text, /by eng\.b/);
      });

      await step("A1b: a delete alone is enough to trigger the banner", async () => {
        const db2 = new h.FakeDb();
        h.seedBase(db2, { src: SRC });
        const c = (q) => db2.exec(q, h.USERS.a);
        // replay the stamp a carry leaves (after the seed's own edits), then
        // delete one source row — nothing else
        c({ op: "rpc", fn: "stamp_carry", args: { p_board_id: "b1", p_plan_date: H, p_carried_from: SRC } });
        c({ table: "assignments", op: "delete", filters: [["eq", "employee_id", "e3"], ["eq", "plan_date", SRC]] });
        const src = db2.t("plan_day_stamps").find((x) => x.plan_date === SRC);
        const dest = db2.t("plan_day_stamps").find((x) => x.plan_date === H);
        assert.ok(src.last_edited_at > dest.carried_at, "delete bumped the source stamp past the carry");
      });

      await step("A2: Review changes lists exactly those two differences; applying one changes only that one", async () => {
        await pa.click(".plan-banner-stale >> text=Review changes");
        await until(() => pa.isVisible("#modal-plandiff"), "review panel");
        const items = await pa.$$eval("#plandiff-body .pd-item .pd-text", (els) => els.map((e) => e.textContent));
        assert.deepEqual(items.sort(), ["Move Person A: mission 101 → mission 102", "Move Person D: mission 103 (night) → Standby"]);
        await pa.click("#btn-plandiff-none");
        await pa.locator("#plandiff-body .pd-item", { hasText: "Person A" }).locator("input").check();
        assert.equal((await pa.textContent("#btn-plandiff-apply")).trim(), "Apply 1 change");
        await pa.click("#btn-plandiff-apply");
        await until(async () => !(await pa.isVisible("#modal-plandiff")), "panel closes");
        assert.equal(placeOf(db, "assignments", "e1", H), "102", "ticked move applied");
        assert.equal(placeOf(db, "assignments", "e4", H), "103", "unticked move left alone");
        await until(async () => (await pa.locator(".plan-banner-stale").count()) === 0, "banner cleared by the re-sync stamp");
      });

      await step("A3: no banner on a locked day, a past day, a weekend, or a day with no carry record", async () => {
        asUser(db, h.USERS.b)({ table: "assignments", op: "update", values: { zone: "sick", mission_id: null }, filters: [["eq", "employee_id", "e2"], ["eq", "plan_date", SRC]] });
        await until(async () => (await pa.locator(".plan-banner-stale").count()) === 1, "stale again");
        await pa.click("#btn-lock");
        await until(async () => (await pa.locator(".plan-banner-stale").count()) === 0, "locked day: no banner");
        await gotoDate(pa, h.addDays(T, -1));
        assert.equal(await pa.locator(".plan-banner").count(), 0, "past day");
        let sat = T; while (new Date(sat + "T00:00:00").getDay() !== 6) sat = h.addDays(sat, 1);
        await gotoDate(pa, sat);
        assert.equal(await pa.locator(".plan-banner-stale").count(), 0, "weekend");
        await gotoBoard(pa, "b2");
        await gotoDate(pa, H);
        assert.equal(await pa.locator(".plan-banner-stale").count(), 0, "board with no carry record");
      });

      await step("A5: editing a day never writes plan_days (no lock-reload traffic)", async () => {
        const locks = db.t("plan_days").filter((r) => r.plan_date === H);
        assert.equal(locks.length, 1, "only the explicit lock above wrote plan_days");
        assert.equal(db.t("plan_days").length, 1);
      });
      assert.deepEqual(a.errors, [], "no console errors");
      await a.close();
    }

    /* ================= Part C: forecast mode, holds (D3) ================= */
    {
      const db = new h.FakeDb();
      h.seedBase(db, { src: SRC });
      const a = await env.openAs(db, h.USERS.a);
      const pa = a.page;
      await gotoDate(pa, F);

      await step("C1: a date beyond the horizon opens in Forecast mode — no export, no PDF, no lock", async () => {
        assert.equal((await pa.textContent("#mode-pill")).trim(), "Forecast");
        assert.ok(await pa.evaluate(() => document.body.classList.contains("forecast-mode")));
        for (const sel of ["#btn-export", "#btn-lock"]) assert.equal(await pa.isVisible(sel), false, sel + " hidden");
        assert.equal((await pa.textContent("#btn-reset-board")).trim(), "Start from confirmed");
      });

      await step("C1b: Start from confirmed writes only forecast rows — nothing confirmed, no Host Record", async () => {
        await pa.click("#btn-reset-board");
        await until(async () => (await pa.locator("#missions-grid .mission-card").count()) === 3, "3 forecast missions");
        assert.equal(db.t("forecast_missions").filter((m) => m.plan_date === F).length, 3);
        assert.equal(db.t("missions").filter((m) => m.plan_date === F).length, 0, "no confirmed missions");
        assert.equal(db.t("assignments").filter((m) => m.plan_date === F).length, 0, "no confirmed assignments");
        assert.equal(db.t("deployment_history").filter((m) => m.plan_date === F).length, 0, "no deployment history");
        assert.ok(db.t("forecast_assignments").filter((r) => r.plan_date === F).every((r) => r.held_by === "eng.a@example.com"));
        const refused = await pa.evaluate(async () => { await exportBoard(); return document.querySelector("#toast-stack").textContent; });
        assert.match(refused, /never exported/);
      });

      await step("C1c: the forecast never shows on Overview or Org Chart", async () => {
        await pa.evaluate(() => { D().activeBoardId = "__orgchart__"; return refreshAndRender(); });
        const crew = await pa.textContent("#stats-bar");
        assert.match(crew, /Missions: 0/);
        await gotoBoard(pa, "b1");
      });

      const b = await env.openAs(db, h.USERS.b);
      const pb = b.page;
      await gotoDate(pb, F);

      await step("C2: B placing a person A holds must confirm, and records the loss", async () => {
        await until(async () => (await pb.locator("#missions-grid .mission-card").count()) === 3, "B sees A's forecast live");
        await pb.click('#missions-grid .emp-card[data-emp-id="e1"]');
        await missionCard(pb, "102").locator(".mission-body").evaluate((el) => el.click());
        await until(() => pb.isVisible("#modal-take-held"), "Take held people dialog");
        const row = pb.locator('#take-held-list .sg-row[data-emp-id="e1"]');
        assert.match(await row.textContent(), /Person A[\s\S]*Held by\s*eng\.a@example\.com · 101/);
        assert.ok(await row.locator(".sg-check").isChecked(), "ticked to start");
        assert.equal((await pb.textContent("#btn-take-held-yes")).trim(), "Take 1 person");
        await row.locator(".sg-check").uncheck();
        assert.ok(await pb.isDisabled("#btn-take-held-yes"), "nothing to take at 0");
        await row.locator(".sg-check").check();
        await pb.click("#btn-take-held-yes");
        await until(() => db.t("forecast_hold_events").length === 1, "event recorded");
        const ev = db.t("forecast_hold_events")[0];
        assert.equal(ev.from_held_by, "eng.a@example.com");
        assert.equal(ev.taken_by, "eng.b@example.com");
        assert.equal(placeOf(db, "forecast_assignments", "e1", F), "102");
      });

      await step("C2b / D3 toast: only A gets the live toast; A's mission shows the red flag and the board-bar counter", async () => {
        await until(async () => /eng\.b moved Person A from your mission 101/.test(await pa.textContent("#toast-stack")), "toast for A");
        assert.doesNotMatch(await pb.textContent("#toast-stack"), /from your mission/, "no toast for B");
        await until(async () => (await missionCard(pa, "101").locator(".hold-badge").count()) === 1, "badge on A's mission");
        assert.equal((await missionCard(pa, "101").locator(".hold-badge").textContent()).trim(), "1 person taken by eng.b");
        assert.match(await pa.textContent("#btn-hold-alerts"), /1 hold taken from you/);
        assert.equal(await pb.isVisible("#btn-hold-alerts"), false, "B lost nothing");
      });

      await step("C2c: moving your own hold records no event", async () => {
        await pb.click('#missions-grid .emp-card[data-emp-id="e1"]');
        await missionCard(pb, "103").locator(".mission-body").evaluate((el) => el.click());
        await until(() => placeOf(db, "forecast_assignments", "e1", F) === "103", "B moved own hold");
        assert.equal(await pb.isVisible("#modal-confirm"), false);
        assert.equal(db.t("forecast_hold_events").length, 1);
      });

      await step("C7 / D3: the flag survives a reload and clears only on Acknowledge, recording who", async () => {
        await pa.reload();
        await pa.waitForSelector("#board-tabs .board-tab");
        await gotoDate(pa, F);
        await until(async () => (await missionCard(pa, "101").locator(".hold-badge").count()) === 1, "badge after reload");
        await missionCard(pa, "101").locator(".hold-badge").click();
        await until(() => pa.isVisible("#modal-holds"), "details");
        assert.match(await pa.textContent("#holds-list"), /eng\.b moved Person A from your mission 101/);
        await pa.click("#holds-list >> text=Acknowledge");
        await until(() => !!db.t("forecast_hold_events")[0].acknowledged_at, "acknowledged");
        assert.equal(db.t("forecast_hold_events")[0].acknowledged_by, "eng.a@example.com");
        await pa.click("#modal-holds [data-close].btn");
        await until(async () => (await pa.locator(".hold-badge").count()) === 0, "badge cleared");
        assert.equal(await pa.isVisible("#btn-hold-alerts"), false);
      });

      await step("C: Copy forecast to the next working days skips days that already have one", async () => {
        const next = h.nextWorking(F);
        asUser(db, h.USERS.b)({ table: "forecast_missions", op: "insert", values: { board_id: "b1", plan_date: next, number: "900", host: "Host Beta", customer: "Cust Beta", shift: "day" } });
        await pa.click("#btn-forecast-copy");
        await pa.fill("#forecast-copy-n", "2");
        await pa.click("#btn-forecast-copy-confirm");
        const after = h.nextWorking(next);
        await until(() => db.t("forecast_missions").filter((m) => m.plan_date === after).length === 3, "copied onto the empty day");
        assert.equal(db.t("forecast_missions").filter((m) => m.plan_date === next).length, 1, "non-empty day untouched");
      });
      assert.deepEqual(a.errors, [], "no console errors (A)");
      assert.deepEqual(b.errors, [], "no console errors (B)");
      await a.close();
      await b.close();
    }

    /* ================= Part C: merge a forecast into the confirmed day ================= */
    {
      const db = new h.FakeDb();
      h.seedBase(db, { src: SRC });
      db.seed("forecast_missions", [
        { id: "f101", board_id: "b1", plan_date: H, number: "101", host: "Host Alpha", customer: "Cust Alpha", shift: "day", engineer_id: "eng-1", created_by: "eng.b@example.com" },
        { id: "f201", board_id: "b1", plan_date: H, number: "201", host: "Host Beta", customer: "Cust Beta", shift: "day", engineer_id: "eng-2", created_by: "eng.b@example.com" },
      ]);
      db.seed("forecast_assignments", [
        { employee_id: "e1", plan_date: H, forecast_mission_id: "f101", zone: null, held_by: "eng.b@example.com" },
        { employee_id: "e3", plan_date: H, forecast_mission_id: "f101", zone: null, held_by: "eng.b@example.com" },
        { employee_id: "e6", plan_date: H, forecast_mission_id: "f201", zone: null, held_by: "eng.b@example.com" },
        { employee_id: "e7", plan_date: H, forecast_mission_id: null, zone: "sick", held_by: "eng.b@example.com" },
      ]);
      const a = await env.openAs(db, h.USERS.a);
      const b = await env.openAs(db, h.USERS.b);
      const pa = a.page, pb = b.page;
      await gotoDate(pa, H);
      await step("C4: a confirmed day with an unmerged forecast shows the merge banner", async () => {
        await until(async () => (await pa.locator(".plan-banner-forecast").count()) === 1, "forecast banner");
        assert.match(await pa.textContent(".plan-banner-forecast"), /Forecast for this day by eng\.b: 2 missions, 4 people/);
      });

      await step("C4b: Carry over opens the card stack: one card per clash, the rest goes in on its own", async () => {
        await pa.click("#btn-reset-board");
        await until(() => pa.isVisible("#modal-merge"), "merge review opens after the carry");
        assert.match(await pa.textContent("#merge-title"), /Merge forecast/);
        await until(() => pa.isVisible("#merge-body .mc-card"), "a card");
        // e2 (101, left out of the forecast's 101), e3 (102 -> 101), keep/remove 102 and 103
        assert.match(await pa.textContent("#merge-progress"), /Clash 1 of 4/);
        assert.match(await pa.textContent("#merge-body .mc-auto"), /1 new mission/, "201 goes in without a card");
        assert.equal(await pa.isVisible("#btn-merge-apply"), false, "no apply while cards are open");
        assert.equal(await pa.locator("#merge-body .mc-op").count(), 2, "two sides");
        // choosing moves on; Backspace comes back to the card
        await pa.click('#merge-body .mc-op[data-side="forecast"]');
        await until(async () => /Clash 2 of 4/.test(await pa.textContent("#merge-progress")), "next card");
        await pa.keyboard.press("Backspace");
        await until(async () => /Clash 1 of 4/.test(await pa.textContent("#merge-progress")), "back");
        assert.equal(await pa.getAttribute('#merge-body .mc-op[data-side="forecast"]', "aria-pressed"), "true", "the choice is remembered");
        assert.equal(db.t("forecast_merge_decisions").length, 0, "nothing written");
      });

      await step("C4c: decide each clash, give a reason, confirm, and only the chosen side is written", async () => {
        // keep the carry-over on every card (1 = keep), with the person card for Person C checked on the way
        for (let n = 0; n < 4; n++) {
          await until(() => pa.isVisible("#merge-body .mc-card"), "card " + (n + 1));
          const q = await pa.textContent("#merge-body .mc-q");
          if (/Person C/.test(q)) {
            assert.match(await pa.textContent('#merge-body .mc-op[data-side="carry"]'), /102/);
            assert.match(await pa.textContent('#merge-body .mc-op[data-side="forecast"]'), /101/);
          }
          await pa.keyboard.press("1");
        }
        // one carry choice over eng.b's forecast: one reason card
        await until(() => pa.isVisible("#merge-body .mc-reasons"), "reasons step");
        assert.equal(await pa.locator("#merge-body .mc-reasons .mc-card").count(), 1);
        assert.match(await pa.textContent("#merge-body .mc-reasons"), /Person C kept on 102 Day/);
        await pa.fill("#merge-body .mc-reason-input", "Needed on Beta");
        await pa.click("#btn-merge-apply");
        await until(() => pa.isVisible(".merge-confirm"), "confirm step");
        assert.match(await pa.textContent(".merge-callout"), /eng\.b: 1 part of their forecast not used/);
        assert.match(await pa.textContent(".merge-confirm"), /201 Day: new, 1 person/);
        await pa.click("#btn-merge-apply");
        await until(async () => !(await pa.isVisible("#modal-merge")), "applied");
        assert.equal(placeOf(db, "assignments", "e6", H), "201");
        assert.equal(placeOf(db, "assignments", "e7", H), "zone:sick");
        assert.equal(placeOf(db, "assignments", "e2", H), "101", "kept on the carry-over");
        assert.equal(placeOf(db, "assignments", "e3", H), "102", "kept on the carry-over, not the forecast");
        assert.ok(["102", "103"].every((n) => db.t("missions").some((m) => m.plan_date === H && m.number === n)), "kept missions stay");
        const hist = db.t("deployment_history").filter((r) => r.plan_date === H).map((r) => r.employee_id).sort();
        assert.ok(hist.includes("e6"), "history for the applied placement");
        assert.ok(!hist.includes("e7"), "no history for leave");
        const stamp = db.t("plan_day_stamps").find((s) => s.plan_date === H);
        assert.ok(stamp.forecast_merged_at, "merge stamped");
        assert.equal(db.t("forecast_missions").filter((m) => m.plan_date === H).length, 2, "D6: forecast kept");
        assert.equal(db.t("forecast_merge_decisions").length, 7, "every decision logged");
        const ev = db.t("forecast_hold_events").filter((e) => e.kind === "merge");
        assert.deepEqual(ev.map((e) => [e.employee_id, e.from_held_by, e.taken_by, e.reason]), [["e3", "eng.b@example.com", "eng.a@example.com", "Needed on Beta"]]);
      });

      await step("C4d / D2: the merged note counts what was not used and opens the decision log", async () => {
        await until(async () => (await pa.locator(".plan-banner-merged").count()) === 1, "merged note replaces the banner");
        assert.match(await pa.textContent(".plan-banner-merged"), /7 decisions\. 1 of eng\.b's not used\./);
        await pa.locator(".plan-banner-merged button", { hasText: "Decisions" }).click();
        await until(() => pa.isVisible("#modal-merge-log"), "log opens");
        assert.equal(await pa.locator("#merge-log-body tbody tr").count(), 7);
        const nu = await pa.locator("#merge-log-body tr.not-used").textContent();
        assert.match(nu, /Person C/); assert.match(nu, /Needed on Beta/); assert.match(nu, /eng\.b/);
        await pa.check("#merge-log-only");
        assert.equal(await pa.locator("#merge-log-body tbody tr").count(), 1, "filter to what was not used");
        await pa.click("#modal-merge-log [data-close]");
      });

      await step("C4e / D1: the forecaster gets one live toast, a header alert, and the visual breakdown", async () => {
        await until(async () => /merged|kept Person C/.test(await pb.textContent("#toast-stack")), "live toast for eng.b");
        assert.match(await pb.textContent("#toast-stack"), /eng\.a kept Person C on 102 Day · Host Beta → Cust Beta instead of your mission 101/);
        await until(async () => /1 not used at merge/.test(await pb.textContent("#btn-hold-alerts")), "header alert");
        await pb.click("#btn-hold-alerts");
        await until(async () => (await pb.locator("#holds-list .alert-group").count()) === 1, "one mission card");
        await until(async () => (await pb.locator("#holds-list .alert-score-big").count()) === 1, "scorecard loaded");
        assert.equal(await pb.textContent("#holds-list .alert-score-big"), "3/4", "e3 not used; e1, e6, e7 as forecast");
        assert.equal(await pb.locator("#holds-list .alert-lane.plan .mini-emp.lost").count(), 1, "Person C struck out of the forecast lane");
        assert.match(await pb.textContent("#holds-list .alert-pill.board"), /102 Day/);
        assert.match(await pb.textContent("#holds-list .alert-quote"), /Needed on Beta/);
        await pb.locator("#holds-list .alert-change button", { hasText: "Acknowledge" }).click();
        await until(() => db.t("forecast_hold_events").every((e) => e.kind !== "merge" || e.acknowledged_by === "eng.b@example.com"), "acknowledged by eng.b");
        await until(async () => !(await pb.isVisible("#btn-hold-alerts")), "header alert clears");
      });
      assert.deepEqual(a.errors, [], "no console errors (a)");
      assert.deepEqual(b.errors, [], "no console errors (b)");
      await a.close();
      await b.close();
    }

    /* ================= Part C: Add Mission on a forecast day ================= */
    {
      const db = new h.FakeDb();
      h.seedBase(db, { src: SRC });
      const a = await env.openAs(db, h.USERS.a);
      const b = await env.openAs(db, h.USERS.b);
      const pa = a.page, pb = b.page;
      await gotoDate(pa, F);
      await gotoDate(pb, F);
      const fm = (n, shift = "day") => db.t("forecast_missions").find((m) => m.plan_date === F && m.number === n && m.shift === shift);
      const fa = (emp) => db.t("forecast_assignments").find((r) => r.employee_id === emp && r.plan_date === F);
      const pick = async (p, numbers, withCrew) => {
        await p.click("#btn-import-mission");
        await until(async () => (await p.locator("#import-list .hm-row").count()) === 3, "three missions to pick from");
        for (const n of numbers) await p.locator("#import-list .hm-row", { has: p.locator(".hm-no", { hasText: new RegExp("^" + n + "$") }) }).locator("input").check();
        await p.locator("#import-with-crew").setChecked(withCrew);
        await p.click("#btn-import-confirm");
        await until(async () => !(await p.isVisible("#modal-import")), "picker closes");
      };

      await step("C8: a forecast day offers Copy from confirmed… (left of New Mission); it adds only the picked missions, with their crew held by the engineer", async () => {
        assert.ok(await pa.isVisible("#btn-import-mission"), "Copy from confirmed… in the toolbar");
        assert.equal((await pa.textContent("#btn-import-mission")).trim(), "Copy from confirmed…");
        const copy = await pa.locator("#btn-import-mission").boundingBox(), add = await pa.locator("#btn-new-mission").boundingBox();
        assert.ok(copy.x + copy.width <= add.x, "left of + New Mission");
        assert.ok(await pa.isVisible("#board-empty >> text=Copy from confirmed…"), "and on the empty-forecast prompt");
        await pick(pa, ["102"], true);
        await until(() => !!fm("102"), "102 added to the forecast");
        assert.equal(db.t("forecast_missions").filter((m) => m.plan_date === F).length, 1, "only the picked mission");
        assert.equal(fa("e3").forecast_mission_id, fm("102").id, "its crew came along");
        assert.equal(fa("e3").held_by, "eng.a@example.com", "held by the engineer who added it");
        assert.equal(db.t("missions").filter((m) => m.plan_date === F).length, 0, "nothing confirmed");
        assert.equal(db.t("deployment_history").filter((r) => r.plan_date === F).length, 0, "no Host Record");
        await until(async () => (await pa.locator("#missions-grid .mission-card").count()) === 1, "one card on A's board");
      });

      await step("C8b: missions already on the forecast can't be picked again; someone another engineer holds stays with them", async () => {
        // B adds 103 without crew and puts Person A (crew of 101 on the confirmed day) on it
        await until(async () => (await pb.locator("#missions-grid .mission-card").count()) === 1, "B sees A's mission live");
        await pick(pb, ["103"], false);
        await until(() => !!fm("103", "night"), "103 added");
        assert.equal(fa("e4"), undefined, "no crew when unticked");
        asUser(db, h.USERS.b)({ op: "rpc", fn: "set_forecast_assignment", args: { p_employee_id: "e1", p_plan_date: F, p_mission_id: fm("103", "night").id, p_zone: null } });
        // A picks 101 with crew: Person B joins, Person A stays on B's 103
        await pa.click("#btn-import-mission");
        await until(async () => (await pa.locator("#import-list .hm-row").count()) === 3, "list");
        const disabled = await pa.$$eval("#import-list .hm-row", (els) => els.filter((e) => e.querySelector("input").disabled).map((e) => e.querySelector(".hm-no").textContent));
        assert.deepEqual(disabled.sort(), ["102", "103"], "already on the forecast");
        await pa.locator("#import-list .hm-row", { has: pa.locator(".hm-no", { hasText: /^101$/ }) }).locator("input").check();
        await pa.click("#btn-import-confirm");
        await until(() => !!fm("101"), "101 added");
        await until(() => fa("e2") && fa("e2").forecast_mission_id === fm("101").id, "Person B placed on 101");
        assert.equal(fa("e2").held_by, "eng.a@example.com");
        assert.equal(fa("e1").forecast_mission_id, fm("103", "night").id, "Person A stays where B put them");
        assert.equal(fa("e1").held_by, "eng.b@example.com");
        assert.equal(db.t("forecast_hold_events").length, 0, "nobody's hold was taken");
        await until(async () => /1 person was already placed elsewhere on this day and stayed there/.test(await pa.textContent("#toast-stack")), "A is told");
      });

      await step("C8d: a mission at two hosts on the confirmed day is two rows: the forecast's own host is already added, the other is picked on its own", async () => {
        // 101 is also done at Host Beta on the confirmed day (a second card: one mission, several hosts)
        db.seed("missions", [{ id: "s101b", board_id: "b1", plan_date: SRC, number: "101", host: "Host Beta", customer: "Cust Alpha", shift: "day", engineer_id: "eng-1" }]);
        await pa.click("#btn-import-mission");
        await until(async () => (await pa.locator("#import-list .hm-row").count()) === 4, "four cards to pick from");
        const rows101 = () => pa.$$eval("#import-list .hm-row", (els) => els.filter((e) => e.querySelector(".hm-no").textContent === "101")
          .map((e) => ({ route: e.querySelector(".hm-route").textContent.replace(/\s+/g, " ").trim(), disabled: e.querySelector("input").disabled, checked: e.querySelector("input").checked, label: e.querySelector("input").getAttribute("aria-label") })));
        const before = await rows101();
        assert.deepEqual(before.map((r) => [r.route.split(" ")[0] + " " + r.route.split(" ")[1], r.disabled]).sort(),
          [["Host Alpha", true], ["Host Beta", false]], "Host Alpha is already on the forecast, Host Beta is not");
        assert.deepEqual(before.map((r) => r.label).sort(), ["Add 101 at Host Alpha", "Add 101 at Host Beta"], "the two rows say which host");
        await pa.locator(`#import-list input[aria-label="Add 101 at Host Beta"]`).check();
        const after = await rows101();
        assert.equal(after.find((r) => r.route.startsWith("Host Alpha")).disabled, true, "ticking Host Beta leaves Host Alpha's row as it was");
        assert.equal(await pa.locator("#import-list .hm-tag.will-unhide").count(), 1, "one row will be added, not two");
        await pa.click("#btn-import-confirm");
        await until(() => db.t("forecast_missions").filter((m) => m.plan_date === F && m.number === "101").length === 2, "101 at Host Beta added");
        assert.deepEqual(db.t("forecast_missions").filter((m) => m.plan_date === F && m.number === "101").map((m) => m.host).sort(), ["Host Alpha", "Host Beta"]);
      });

      await step("C8c: on a confirmed working day the button stays hidden; a weekend past the horizon still offers it", async () => {
        await gotoDate(pa, H);
        assert.equal(await pa.isVisible("#btn-import-mission"), false);
        let sat = T; while (new Date(sat + "T00:00:00").getDay() !== 6) sat = h.addDays(sat, 1);
        if (sat > H) {
          await gotoDate(pa, sat);
          // a Saturday past the horizon is a forecast day too, so it gets the forecast picker
          assert.equal(await pa.isVisible("#btn-import-mission"), true);
        }
      });
      for (const p of [a, b]) assert.deepEqual(p.errors, [], "no console errors");
      await a.close(); await b.close();
    }

    /* ================= Part B: Capacity, a private sandbox =================
       The tab only reads the board: demand starts from the crew on the running
       board (101: 2 people, 102: 1, 103 night: 1 = 4 a day against a roster of
       8) and each person's requests stay in their own browser. */
    {
      const db = new h.FakeDb();
      h.seedBase(db, { src: SRC });
      const a = await env.openAs(db, h.USERS.a);
      const b = await env.openAs(db, h.USERS.b);
      const v = await env.openAs(db, h.USERS.v);
      for (const p of [a.page, b.page, v.page]) { await p.click("#board-tabs .tab-capacity"); await p.waitForSelector(".cap-gapchip"); }
      const pa = a.page, pb = b.page;
      const cell = (p, date, number, shift = "day") => p.locator(`input[data-cap-key="b1\u0001${date}\u0001m\u0001${number}\u0001${shift}"]`);
      const gapChip = async (p, date) => ((await p.textContent(`.cap-gaprow .cap-gapchip[data-date="${date}"]`)) || "").trim();
      const requests = (p) => p.$$eval(".cap-req .cap-req-text b", (els) => els.map((e) => e.textContent));
      const untouched = () => assert.equal(db.t("capacity_demand").length, 0, "nothing is written to the database");
      const addRequest = async (p, fill) => {
        await p.click("#btn-cap-add");
        await until(() => p.isVisible("#modal-cap-request"), "request dialog");
        await fill();
        await p.click("#btn-cap-req-save");
      };

      await step("B0: the board to plan is picked in the toolbar: one board, or all of them", async () => {
        assert.ok(await pa.isVisible("#capacity-toolbar #btn-cap-board"));
        assert.equal((await pa.textContent("#btn-cap-board .ovb-label")).trim(), "Board One");
        const items = await pa.$$eval("#cap-board-menu .tb-item", (els) => els.map((e) => [e.querySelector(".ovb-name").textContent, e.getAttribute("aria-current")]));
        assert.deepEqual(items, [["All boards", "false"], ["Board One", "true"], ["Board Two", "false"]]);
        assert.equal(await pa.locator("#capacity-toolbar .cap-board-badge:not(.hidden)").count(), 0, "no short days yet, so no badges");
        assert.match(await pa.textContent(".cap-card-title"), /Board One · my sandbox/);
      });

      await step("B1: the grid opens already filled from the running board, hosts opening to their missions", async () => {
        assert.deepEqual(await pa.$$eval(".cap-grouprow .cap-hostname", (els) => els.map((e) => e.textContent)), ["Host Alpha", "Host Beta", "Host Gamma"]);
        assert.deepEqual(await pa.$$eval(".cap-msrow .cap-msno", (els) => els.map((e) => e.textContent)), ["101", "102", "103"]);
        assert.equal(await cell(pa, H, "101").inputValue(), "2");
        assert.equal(await cell(pa, F, "103", "night").inputValue(), "1", "a day with nobody placed yet repeats the latest confirmed day");
        assert.equal(await gapChip(pa, H), "▲ +4", "8 on the roster, 4 on missions");
        assert.match(await pa.textContent(".cap-base"), /Starting point: the Board One board/);
        assert.match(await pa.textContent(".cap-base"), /3 running missions/);
        assert.match(await pa.textContent(".cap-reqs"), /No requests yet/);
        assert.equal(await pa.locator(".cap-chg").count(), 0, "nothing of mine yet");
      });

      await step("B2: a typed number changes my sandbox only: the gap follows, the board's number stays visible, nobody else sees it", async () => {
        await cell(pa, H, "101").fill("12");
        await cell(pa, H, "101").press("Enter");
        // 8 people, 12 + 1 + 1 demand
        await until(async () => (await gapChip(pa, H)) === "▼ −6", "gap for A");
        assert.ok(await pa.$eval(`.cap-gaprow .cap-gapchip[data-date="${H}"]`, (el) => el.classList.contains("short") && el.classList.contains("crit")), "6 short is flagged as critical");
        assert.equal(await pa.locator(".cap-strip .cap-gb.dn").count(), 1, "the shortfall hangs below the zero line");
        assert.match(await pa.textContent("#stats-bar"), /1 short day\b/);
        assert.match(await pa.textContent("#stats-bar"), /Worst.*−6/);
        assert.match(await pa.textContent("#stats-bar"), /Without my requests: no short days/);
        assert.equal(await pa.textContent("#btn-cap-board .cap-board-badge"), "1", "the dropdown counts Board One's short day");
        const mine = pa.locator(`.cap-cell.cap-chg:has(input[data-cap-key="b1\u0001${H}\u0001m\u0001101\u0001day"])`);
        assert.equal((await mine.locator(".cap-was").textContent()).trim(), "2", "the board's number sits under mine");
        assert.match(await pa.textContent(".cap-demrow"), /14/, "Demand row sums the missions");
        assert.deepEqual(await requests(pa), ["101: 1 typed number"]);
        untouched();
        assert.equal(await gapChip(pb, H), "▲ +4", "user B's sandbox is their own");
        assert.equal(await pb.locator(".cap-chg").count(), 0);
      });

      await step("B3: a new mission is a request: a host from the Host list, people and dates; it can be switched off and on", async () => {
        await addRequest(pa, async () => {
          await pa.fill("#cap-req-host", "Nowhere Site");
          await pa.fill("#cap-req-people", "3");
        });
        await until(async () => /not in the Host list/.test(await pa.textContent("#toast-stack")), "refusal toast");
        assert.ok(await pa.isVisible("#modal-cap-request"), "the dialog stays open");
        assert.equal(await pa.inputValue("#cap-req-from"), F, "a request starts on the first forecast day unless changed");
        await pa.fill("#cap-req-host", "Host Beta");
        await pa.selectOption("#cap-req-shift", "night");
        await pa.click("#btn-cap-req-save");
        await until(async () => (await pa.locator(".cap-msrow.cap-new").count()) === 1, "new row on the grid");
        // F: 8 people, 4 running + 3 new
        assert.equal(await gapChip(pa, F), "● +1");
        assert.equal(await gapChip(pa, H), "▼ −6", "days before it starts are unchanged");
        assert.deepEqual(await requests(pa), ["101: 1 typed number", "New mission at Host Beta · crew of 3"]);
        assert.match(await pa.locator(".cap-req", { hasText: "New mission at Host Beta" }).textContent(), /Night · starts /);
        await pa.locator(".cap-req", { hasText: "New mission at Host Beta" }).locator('input[type="checkbox"]').uncheck();
        await until(async () => (await gapChip(pa, F)) === "▲ +4", "switched off");
        assert.equal(await pa.locator(".cap-msrow.cap-new").count(), 0);
        await pa.locator(".cap-req", { hasText: "New mission at Host Beta" }).locator('input[type="checkbox"]').check();
        await until(async () => (await gapChip(pa, F)) === "● +1", "switched on again");
        untouched();
      });

      await step("B4: a running mission can get a different crew or an end date, and a request can be edited", async () => {
        await pa.click('.cap-row-menu[aria-label="Row actions for 102"]');
        await pa.click("#context-menu >> text=Change crew…");
        await until(() => pa.isVisible("#modal-cap-request"), "dialog");
        assert.equal(await pa.isChecked('input[name="cap-req-kind"][value="change"]'), true);
        assert.match(await pa.textContent("#cap-req-mission option:checked"), /^102 · Host Beta/);
        assert.equal(await pa.inputValue("#cap-req-people"), "1", "starts from the crew it has");
        await pa.fill("#cap-req-people", "4");
        await pa.click("#btn-cap-req-save");
        // F: 2 + 4 + 1 + 3 new = 10 against 8
        await until(async () => (await gapChip(pa, F)) === "▼ −2", "crew change counted");
        assert.equal(await cell(pa, F, "102").inputValue(), "4");
        assert.equal(await cell(pa, H, "102").inputValue(), "1", "not before its From date");

        await pa.click('.cap-row-menu[aria-label="Row actions for 103"]');
        await pa.click("#context-menu >> text=Mission ends…");
        await until(() => pa.isVisible("#modal-cap-request"), "dialog");
        assert.equal(await pa.isVisible("#cap-req-people"), false, "an end date needs no people");
        await pa.fill("#cap-req-from", H);
        await pa.click("#btn-cap-req-save");
        await until(async () => (await gapChip(pa, F)) === "▼ −1", "the night mission's person is free from the day after");
        assert.equal(await cell(pa, H, "103", "night").inputValue(), "1", "its last day still has the crew");
        assert.deepEqual((await requests(pa)).slice(2), ["102: crew of 4", "103 · mission ends"]);

        await pa.locator(".cap-req", { hasText: "102: crew of 4" }).locator("button", { hasText: "Edit" }).click();
        await until(() => pa.isVisible("#modal-cap-request"), "edit dialog");
        assert.equal(await pa.inputValue("#cap-req-people"), "4");
        await pa.fill("#cap-req-people", "2");
        await pa.click("#btn-cap-req-save");
        await until(async () => (await gapChip(pa, F)) === "● +1", "edited");
        assert.ok((await requests(pa)).includes("102: crew of 2"));
        untouched();
      });

      await step("B5: Refresh reads the board again and keeps my requests (leave on that date reduces Available by 1)", async () => {
        asUser(db, h.USERS.b)({ table: "assignments", op: "insert", values: { employee_id: "e8", plan_date: H, mission_id: null, zone: "annual" } });
        await pa.click(".cap-base .cap-linkbtn");
        await until(async () => (await gapChip(pa, H)) === "▼ −7", "gap after leave");
        assert.equal((await requests(pa)).length, 4, "requests kept");
      });

      await step("B6: the sandbox is kept on this device: a reload brings it back", async () => {
        await pa.reload();
        await pa.click("#board-tabs .tab-capacity");
        await until(async () => (await gapChip(pa, H)) === "▼ −7", "sandbox back after a reload");
        assert.equal((await requests(pa)).length, 4);
        assert.equal(await cell(pa, H, "101").inputValue(), "12");
      });

      await step("B7: each board has its own sandbox; All boards shows every board's gap with my requests on it", async () => {
        await pa.click("#btn-cap-board");
        await pa.click('#cap-board-menu .tb-item:has-text("Board Two")');
        await until(async () => /Board Two/.test(await pa.textContent(".cap-card-title")), "board two");
        assert.equal(await pa.locator(".cap-cell input").count(), 0, "Board One's missions are not shown");
        assert.equal((await requests(pa)).length, 0, "nor are its requests");
        assert.equal(await gapChip(pa, H), "▲ +2", "Board Two's own roster of 2");
        await pa.click("#btn-cap-board");
        await pa.click('#cap-board-menu .tb-item:has-text("All boards")');
        await until(() => pa.isVisible(".cap-all"), "all boards");
        assert.deepEqual(await pa.$$eval(".cap-boardrow .cap-boardopen", (els) => els.map((e) => e.textContent)), ["Board One", "Board Two"]);
        const rowOf = async (name) => pa.locator(".cap-boardrow", { has: pa.locator(".cap-boardopen", { hasText: name }) });
        assert.equal(((await (await rowOf("Board One")).locator(`.cap-gapchip[data-date="${H}"]`).textContent()) || "").trim(), "▼ −7");
        assert.equal(((await (await rowOf("Board Two")).locator(`.cap-gapchip[data-date="${H}"]`).textContent()) || "").trim(), "▲ +2");
        // together: 7 + 2 available against 14 + 0 demand
        assert.equal(await gapChip(pa, H), "▼ −5", "the boards added up");
        assert.match(await pa.textContent("#stats-bar"), /1 board is short/);
        assert.equal(await pa.isVisible("#btn-cap-add"), false, "requests are added on one board");
        await (await rowOf("Board One")).locator(".cap-boardopen").click();
        await until(async () => /Board One · my sandbox/.test(await pa.textContent(".cap-card-title")), "a board opens from the list");
      });

      await step("B8: a viewer can play too: their numbers stay in their own browser", async () => {
        const pv = v.page;
        await cell(pv, H, "102").fill("5");
        await cell(pv, H, "102").press("Enter");
        // the board is followed live, so the viewer has the leave too: 7 people, 2 + 5 + 1
        await until(async () => (await gapChip(pv, H)) === "▼ −1", "viewer's own gap");
        assert.ok(await pv.isVisible("#btn-cap-add"));
        untouched();
        assert.equal(await cell(pa, H, "102").inputValue(), "1", "A does not see it");
      });

      await step("B9: Reset my sandbox removes my requests on this board, after a confirmation", async () => {
        await pa.click("#btn-cap-more");
        await pa.click("#context-menu >> text=Reset my sandbox…");
        await until(() => pa.isVisible("#modal-confirm"), "confirmation");
        assert.match(await pa.textContent("#confirm-message"), /The board itself is not changed/);
        await pa.click("#btn-confirm-yes");
        await until(async () => (await gapChip(pa, H)) === "▲ +3", "back to the running board");
        assert.equal((await requests(pa)).length, 0);
        assert.equal(await pa.locator(".cap-chg").count(), 0);
        assert.equal(await pa.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("manpower.capSandbox")).length), 0, "nothing left on the device");
      });

      await step("B5 / layout: the wide grid scrolls in its own container, not the page", async () => {
        await pa.selectOption("#cap-range", "8");
        await until(async () => (await pa.locator(".cap-dayhead .cap-day").count()) > 30, "8 weeks of columns");
        const m = await pa.evaluate(() => {
          const s = document.querySelector(".cap-scroll");
          return { scrollW: s.scrollWidth, clientW: s.clientWidth, docW: document.documentElement.scrollWidth, winW: document.documentElement.clientWidth };
        });
        assert.ok(m.scrollW > m.clientW, "grid overflows its container");
        assert.ok(m.docW <= m.winW, "page itself has no horizontal scroll");
        // the pinned rows (dates .. Gap) stay at the top of the grid while it scrolls
        const pin = await pa.evaluate(() => {
          const s = document.querySelector(".cap-scroll"), p = document.querySelector(".cap-pinned");
          s.scrollTop = 0; const before = p.getBoundingClientRect().top - s.getBoundingClientRect().top;
          s.scrollTop = 200; const after = p.getBoundingClientRect().top - s.getBoundingClientRect().top;
          return { before, after, pos: getComputedStyle(p).position };
        });
        assert.equal(pin.pos, "sticky");
        assert.equal(pin.before, pin.after, "pinned rows do not scroll away");
      });
      for (const p of [a, b, v]) assert.deepEqual(p.errors, [], "no console errors");
      await a.close(); await b.close(); await v.close();
    }

    /* ================= Part B: chips, the Available popover, select / copy / paste, export ================= */
    {
      const db = new h.FakeDb();
      h.seedBase(db, { src: SRC });
      // Host Alpha has a location and map link in the Host list (for the export's host columns)
      Object.assign(db.t("hosts").find((x) => x.name === "Host Alpha"), { location: "Rayong Plant 2", map_url: "https://maps.example.com/alpha" });
      const a = await env.openAs(db, h.USERS.a);
      const pa = a.page;
      await pa.click("#board-tabs .tab-capacity");
      await pa.waitForSelector(".cap-gapchip");

      await step("B6: every day is marked confirmed or forecast, under one band", async () => {
        const modes = await pa.$$eval(".cap-dayhead .cap-day", (els) => els.map((e) => e.dataset.mode));
        const dates = await pa.$$eval(".cap-gaprow .cap-gapchip", (els) => els.map((e) => e.dataset.date));
        dates.forEach((d, i) => assert.equal(modes[i], d <= H ? "confirmed" : "forecast", d));
        const band = await pa.$$eval(".cap-band .cap-band-seg", (els) => els.map((e) => e.textContent));
        assert.deepEqual(band, ["CONFIRMED", "FORECAST · tentative"], "one segment each, not a chip per day");
        assert.ok(await pa.locator(".cap-dayhead .cap-repeat").count() > 0, "days that repeat the latest confirmed day are marked");
      });

      await step("B8: clicking an Available number explains it (permanent, on-call, leave, named)", async () => {
        await pa.click(".cap-availrow .cap-avail-btn");
        await until(() => pa.isVisible(".cap-pop"), "popover");
        const t = await pa.textContent(".cap-pop");
        assert.match(t, /Permanent/); assert.match(t, /On-call/); assert.match(t, /Available/); assert.match(t, /already named on a mission/);
        await pa.keyboard.press("Escape");
        assert.equal(await pa.locator(".cap-pop").count(), 0, "Escape closes it");
      });

      // rows: 0 Host Alpha 101 (2 people), 1 Host Beta 102 (1), 2 Host Gamma 103 night (1)
      const dates = await pa.$$eval(".cap-gaprow .cap-gapchip", (els) => els.map((e) => e.dataset.date));
      const cellAt = (i, j) => pa.locator(`.cap-cell[data-r="${i}"][data-c="${j}"]`);
      const val = (i, j) => cellAt(i, j).locator("input").inputValue();
      const stored = () => pa.evaluate(() => JSON.stringify(Object.keys(localStorage).filter((k) => k.startsWith("manpower.capSandbox")).map((k) => localStorage.getItem(k))));
      // a save redraws the grid, so a cell can be swapped out between lookups: retry
      const centre = async (i, j) => {
        let b = null;
        await until(async () => (b = await cellAt(i, j).boundingBox().catch(() => null)) != null, "cell on screen");
        return [b.x + b.width / 2, b.y + b.height / 2];
      };
      const dispatchClip = (type, text) => pa.evaluate(([type, text]) => {
        const dt = new DataTransfer();
        if (text != null) dt.setData("text/plain", text);
        const ev = new ClipboardEvent(type, { clipboardData: dt, bubbles: true, cancelable: true });
        document.activeElement.dispatchEvent(ev);
        return { data: dt.getData("text/plain"), handled: ev.defaultPrevented };
      }, [type, text]);

      await step("B1b: Fill right to end of week writes the following working days only", async () => {
        const j = dates.findIndex((d) => new Date(d + "T00:00:00").getDay() === 1);   // a Monday on the grid
        await cellAt(2, j).locator("input").fill("6");
        await cellAt(2, j).locator("input").press("Tab");
        await until(async () => (await val(2, j)) === "6", "typed");
        await cellAt(2, j).click({ button: "right" });
        await pa.click("#context-menu >> text=Fill right to end of week");
        const week = dates.filter((d) => d >= dates[j] && d <= h.addDays(dates[j], 6));
        await until(async () => (await Promise.all(week.map((d) => val(2, dates.indexOf(d))))).every((x) => x === "6"), "filled to the end of the week");
        const next = dates.indexOf(week[week.length - 1]) + 1;
        if (next < dates.length) assert.equal(await val(2, next), "1", "not into the next week");
        await pa.click('.cap-row-menu[aria-label="Row actions for 103"]');
        await pa.click("#context-menu >> text=Take my typed numbers out of this row");
        await until(async () => (await val(2, j)) === "1", "the row is back to the board's numbers");
      });

      await step("B9: drag across cells selects a block; Ctrl+C copies it as tab-separated text", async () => {
        await cellAt(0, 0).locator("input").fill("5");
        await cellAt(0, 0).locator("input").press("Tab");
        await until(async () => (await cellAt(0, 0).getAttribute("class")).includes("cap-chg"), "typed value kept");
        const [x0, y0] = await centre(0, 0), [x1, y1] = await centre(1, 1);
        await pa.mouse.move(x0, y0);
        await pa.mouse.down();
        await pa.mouse.move(x1, y1, { steps: 6 });
        await pa.mouse.up();
        assert.equal(await pa.locator(".cap-cell.cap-sel").count(), 4, "2 x 2 block selected");
        assert.equal(await pa.evaluate(() => document.activeElement.id), "cap-clip", "keyboard sits on the clipboard proxy");
        const c = await dispatchClip("copy");
        assert.ok(c.handled);
        assert.equal(c.data, "5\t2\n1\t1");
      });

      await step("B10: Ctrl+V pastes the block with its top-left at the clicked cell, on later days", async () => {
        const text = (await dispatchClip("copy")).data;
        await cellAt(0, 3).locator("input").click();
        const p = await dispatchClip("paste", text);
        assert.ok(p.handled);
        await until(async () => (await val(0, 3)) === "5", "pasted top-left");
        assert.equal(await val(0, 4), "2");
        assert.equal(await val(1, 3), "1");
        assert.equal(await val(0, 5), "2", "nothing written outside the block");
        await until(async () => (await pa.locator(".cap-cell.cap-sel").count()) === 4, "the pasted block is selected");
        assert.equal(await pa.locator(".cap-msrow .cap-cell.cap-chg").count(), 2, "only the numbers that differ from the board are mine");
      });

      await step("B10b: pasting from Excel works too; a single number fills the whole selection; text is refused", async () => {
        const last = dates.length - 1;
        await cellAt(2, last).locator("input").click();
        await dispatchClip("paste", "7\t8\r\n9\t10\r\n");        // Excel's line endings; 2 x 2 at the bottom-right corner
        await until(async () => (await val(2, last)) === "7", "corner pasted");
        await until(async () => /1 did not fit|3 did not fit/.test(await pa.textContent("#toast-stack")), "overflow reported");
        // shift+click extends the selection: rows 0-1, days 6-7
        await cellAt(0, 6).locator("input").click();
        await cellAt(1, 7).click({ modifiers: ["Shift"] });
        assert.equal(await pa.locator(".cap-cell.cap-sel").count(), 4);
        await dispatchClip("paste", "4");
        await until(async () => (await Promise.all([val(0, 6), val(0, 7), val(1, 6), val(1, 7)])).every((x) => x === "4"), "filled with 4");
        const before = await stored();
        await dispatchClip("paste", "Host Alpha\t3");
        await until(async () => /Only whole numbers/.test(await pa.textContent("#toast-stack")), "refused");
        assert.equal(await stored(), before, "nothing changed");
      });

      await step("B10c: Delete takes my numbers out of the selected block", async () => {
        await pa.keyboard.press("Delete");
        await until(async () => (await Promise.all([val(0, 6), val(0, 7), val(1, 6), val(1, 7)])).join() === "2,2,1,1", "back to the board's numbers");
        assert.equal(await val(0, 3), "5", "cells outside the selection kept");
        await pa.keyboard.press("Escape");
        assert.equal(await pa.locator(".cap-cell.cap-sel").count(), 0, "Escape drops the selection");
      });

      await step("B11: a host folds to its total; its missions come back when opened", async () => {
        const total = () => pa.$eval(".cap-grouprow:has(.cap-hostname:text-is('Host Alpha')) .cap-groupcell", (el) => el.firstChild.textContent);
        assert.equal(await total(), "5");
        await pa.click('.cap-fold[aria-label="Hide the missions at Host Alpha"]');
        await until(async () => (await pa.locator(".cap-msrow").count()) === 2, "folded");
        assert.equal(await total(), "5", "the host's total stays");
        await pa.click('.cap-fold[aria-label="Show the missions at Host Alpha"]');
        await until(async () => (await pa.locator(".cap-msrow").count()) === 3, "open again");
      });

      await step("B12: nothing of all this reached the database", async () => {
        assert.equal(db.t("capacity_demand").length, 0);
        // the export below starts from the running board
        await pa.evaluate(() => capSaveSandbox("b1", []));
        await until(async () => (await pa.locator(".cap-chg").count()) === 0, "sandbox emptied");
      });

      await step("B13: Export: Excel for all boards with host columns, a JPG, and a one-page PDF", async () => {
        await pa.click("#btn-export");
        await until(() => pa.isVisible("#modal-cap-export"), "export dialog");
        assert.deepEqual(await pa.$$eval("#cap-export-boards input:checked", (els) => els.map((e) => e.value)), ["b1"], "this board to begin with");
        await pa.click("#btn-cap-export-all");
        await pa.check('#cap-export-extras input[value="location"]');
        await pa.check('#cap-export-extras input[value="mapUrl"]');
        await pa.check('#cap-export-type input[value="xlsx"]');
        const [dl] = await Promise.all([pa.waitForEvent("download"), pa.click("#btn-cap-export-go")]);
        assert.match(dl.suggestedFilename(), /^Capacity_All_boards_.*\.xlsx$/);
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(require("node:fs").readFileSync(await dl.path()));
        assert.deepEqual(wb.worksheets.map((w) => w.name), ["Board One", "Board Two"]);
        const ws = wb.getWorksheet("Board One");
        const header = ws.getRow(3).values.slice(1);
        assert.deepEqual(header.slice(0, 5), ["Host", "Service area", "Location", "Google Maps link", "Shift"]);
        let alpha = null;
        ws.eachRow((row) => { if (row.getCell(1).value === "Host Alpha") alpha = row; });
        assert.ok(alpha, "Host Alpha row");
        assert.equal(alpha.getCell(3).value, "Rayong Plant 2");
        assert.equal(alpha.getCell(4).value.hyperlink, "https://maps.example.com/alpha");
        assert.equal(alpha.getCell(7).value, 2, "numbers stay numbers");
        let said = "";
        ws.eachRow((row) => row.eachCell((c) => { if (typeof c.value === "string" && /Personal what-if by/.test(c.value)) said = c.value; }));
        assert.match(said, /Board One: no requests, the running board as it is/, "the file says whose what-if it is and what was assumed");
        // a working file: Demand is a formula over the host rows, and each sheet has a native chart
        assert.match(ws.getCell(6, 7).value.formula, /^SUM\(G10:G\d+\)$/);
        const zip = await require("../../vendor/jszip.min.js").loadAsync(require("node:fs").readFileSync(await dl.path()));
        assert.ok(zip.file("xl/charts/capchart1.xml") && zip.file("xl/charts/capchart2.xml"), "a chart per board");
        assert.match(await zip.file("xl/charts/capchart1.xml").async("string"), /'Board One'!\$F\$6:/, "the chart reads the Demand row");
        // remembered on this device
        await pa.click("#btn-export");
        assert.equal(await pa.isChecked('#cap-export-extras input[value="location"]'), true);
        assert.equal(await pa.isChecked('#cap-export-type input[value="xlsx"]'), true);
        // JPG
        await pa.check('#cap-export-type input[value="jpg"]');
        const [jpg] = await Promise.all([pa.waitForEvent("download"), pa.click("#btn-cap-export-go")]);
        assert.match(jpg.suggestedFilename(), /^Capacity_Board_One_.*\.jpg$/);
        assert.ok(require("node:fs").statSync(await jpg.path()).size > 5000, "a real image");
        assert.equal(await pa.locator("#cap-export-sheet").count(), 0, "sheet cleaned up");
        // PDF: window.print is the browser's; stand in for its dialog
        await pa.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; window.dispatchEvent(new Event("beforeprint")); }; });
        await pa.click("#btn-export");
        await pa.check('#cap-export-type input[value="pdf"]');
        await pa.click("#btn-cap-export-go");
        await until(() => pa.evaluate(() => window.__printed === 1), "print called");
        assert.equal(await pa.evaluate(() => document.title), await pa.evaluate(() => "Capacity_Board_One_" + document.querySelector(".cap-gaprow .cap-gapchip").dataset.date));
        assert.match(await pa.evaluate(() => document.getElementById("print-page-size").textContent), /@page \{ size: [\d.]+mm [\d.]+mm/);
        await pa.emulateMedia({ media: "print" });
        const pdf = await pa.pdf({ preferCSSPageSize: true, printBackground: true });
        await pa.emulateMedia({ media: "screen" });
        assert.equal((pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) || []).length, 1, "one page");
        await pa.evaluate(() => window.dispatchEvent(new Event("afterprint")));
        assert.equal(await pa.locator("#cap-export-sheet").count(), 0, "sheet removed after printing");
        assert.equal(await pa.evaluate(() => document.body.classList.contains("printing-cap")), false);
        // Ctrl+P on the grid itself is still the notice, not the tentative plan
        await pa.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
        assert.equal(await pa.evaluate(() => document.body.classList.contains("print-blocked")), true);
        await pa.evaluate(() => window.dispatchEvent(new Event("afterprint")));
      });
      assert.deepEqual(a.errors, [], "no console errors");
      await a.close();
    }

    /* ================= Part B: Capacity on a phone ================= */
    {
      const db = new h.FakeDb();
      h.seedBase(db, { src: SRC });
      const phone = { viewport: { width: 390, height: 844 } };
      const a = await env.openAs(db, h.USERS.a, phone);
      const v = await env.openAs(db, h.USERS.v, phone);
      const pa = a.page;
      // on a phone the header tabs give way to the bottom bar; Capacity is under Me
      for (const p of [pa, v.page]) {
        await p.click("#btn-bn-more");
        await p.locator("#more-menu .tb-item", { hasText: "Capacity" }).first().click();
        await p.waitForSelector(".cap-phone");
      }
      const stepIn = (date) => pa.locator(`.cap-stepper input[data-cap-key^="b1\u0001${date}\u0001"]`);
      // the phone shows one week at a time, opening on this week; on a Friday the
      // next working day (H) is in the week after, so page forward until it shows
      const showWeekOf = async (date) => {
        for (let i = 0; i < 4 && !(await stepIn(date).count()); i++) await pa.click('[data-cap-step="cap-ph-weekbar1"]');
      };
      const key101 = `b1\u0001${H}\u0001m\u0001101\u0001day`;

      await step("B14: a phone shows my requests, then one mission at a time with a stepper per day, not the grid", async () => {
        assert.equal(await pa.locator(".cap-grid2").count(), 0, "no grid");
        assert.match(await pa.inputValue(".cap-ph-host"), /^0$/);
        assert.match(await pa.textContent(".cap-ph-host option:checked"), /Host Alpha · 101 · Day/);
        await showWeekOf(H);
        assert.equal(await stepIn(H).inputValue(), "2", "the running board's crew");
        assert.ok(await pa.isVisible(".cap-reqs"), "the requests list sits above the days");
        assert.equal(await pa.isVisible("#btn-cap-add"), false, "+ Add request is in the list, not the toolbar");
        assert.ok(await pa.isVisible(".cap-reqs-add"));
        assert.ok(await pa.isVisible("#btn-cap-more"));
        assert.equal(await pa.isVisible("#btn-toolbar-more"), false, "no empty app-wide More next to it");
        const m = await pa.evaluate(() => ({ docW: document.documentElement.scrollWidth, winW: document.documentElement.clientWidth }));
        assert.ok(m.docW <= m.winW, "no sideways scroll on the page");
      });

      await step("B15: + and − change my number; the gap chip follows and the board is not written", async () => {
        const chip = async () => ((await pa.textContent(`.cap-ph-day .cap-gapchip[data-date="${H}"]`)) || "").trim();
        await pa.click(`[data-cap-step="${key101}\u00011"]`);
        // 8 people, 3 + 1 + 1 demand
        await until(async () => (await chip()) === "▲ +3", "plus counted");
        assert.match(await pa.textContent(".cap-ph-day.cap-chg"), /The board has 2/);
        await pa.click(`[data-cap-step="${key101}\u0001-1"]`);
        await pa.click(`[data-cap-step="${key101}\u0001-1"]`);
        await until(async () => (await chip()) === "▲ +5", "minus counted");
        assert.match(await pa.textContent(".cap-reqs"), /101: 1 typed number/);
        assert.equal(db.t("capacity_demand").length, 0, "nothing is written to the database");
      });

      await step("B16: next mission and the week pager move through the plan", async () => {
        await pa.click(".cap-ph-next");
        await until(async () => /Host Beta · 102 · Day/.test(await pa.textContent(".cap-ph-host option:checked")), "next mission");
        assert.equal(await stepIn(H).inputValue(), "1");
        // which week is "next" depends on the weekday the test runs (see showWeekOf)
        const weekNo = async () => Number((await pa.textContent(".cap-ph-weeklabel")).match(/(\d+) of \d+/)[1]);
        const before = await weekNo();
        await pa.click('.cap-ph-weekbar [aria-label="Next week"]');
        await until(async () => (await weekNo()) === before + 1, "the next week");
        await pa.click("#btn-cap-more");
        assert.ok(await pa.isVisible("#context-menu >> text=Refresh from the board"), "Refresh in the menu");
        await pa.keyboard.press("Escape");
      });

      await step("B17: a request is added from the list on a phone; a viewer has the same sandbox tools", async () => {
        await pa.click(".cap-reqs-add");
        await until(() => pa.isVisible("#modal-cap-request"), "request dialog");
        await pa.fill("#cap-req-host", "Host Gamma");
        await pa.fill("#cap-req-people", "2");
        await pa.click("#btn-cap-req-save");
        await until(async () => /New mission at Host Gamma · crew of 2/.test(await pa.textContent(".cap-reqs")), "request listed");
        assert.ok(await v.page.locator(".cap-stepper").count() > 0, "a viewer may play in their own sandbox");
        assert.ok(await v.page.isVisible(".cap-reqs-add"));
      });
      for (const p of [a, v]) assert.deepEqual(p.errors, [], "no console errors");
      await a.close(); await v.close();
    }

    /* ================= Missing-migration tolerance ================= */
    {
      const db = new h.FakeDb({ forwardPlanning: false });
      h.seedBase(db, { src: SRC });
      const a = await env.openAs(db, h.USERS.a);
      await step("no migration: the app works as before, the new features stay hidden", async () => {
        const tabs = await a.page.$$eval("#board-tabs .board-tab", (els) => els.map((e) => e.textContent.trim()));
        assert.ok(!tabs.includes("Capacity"));
        assert.equal(await a.page.isVisible("#mode-pill"), false);
        await gotoDate(a.page, F);
        assert.equal(await a.page.evaluate(() => isForecastView()), false, "no forecast mode without the tables");
        await gotoDate(a.page, H);
        await a.page.click("#btn-reset-board");
        await until(async () => (await a.page.locator("#missions-grid .mission-card").count()) === 3, "carry over still works");
        assert.deepEqual(a.errors, []);
      });
      await a.close();
    }
  } finally {
    await env.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL END-TO-END CHECKS PASSED");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
