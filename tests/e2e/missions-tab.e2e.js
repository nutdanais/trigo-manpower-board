/* Acceptance run for the Missions tab (phase 1, migration-2026-11-09): the list, Close (and carry
   over skipping a closed mission), Reopen for a Site Admin only, the new-year numbers (the alert,
   the list with a pasted column, the rename from 1 January on every board, "was …"), the mission
   number rules in the mission form (format, suffix, same mission at another location), Start
   from the Missions list on an empty day, Bulk edit by Excel, the phone's Me menu and Thai.
   Real app in Chromium against the shared fake backend.
     NODE_PATH=$(npm root -g) node tests/e2e/missions-tab.e2e.js
   Seed: harness.seedBase plus mission numbers in the PREFIX.YY.NNNN form: TSTTH.<last year>.0005
   on both boards (one mission, two locations, waiting for its new-year number), TSTTH.<this
   year>.0007 on Board One and .0090 on Board Two. Fixtures are fake. Exits non-zero on the first
   failed check. */
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const h = require("./harness");
const ExcelJS = require("../../vendor/exceljs.min.js");

const T = h.iso(new Date());
const SRC = h.isWeekend(T) ? h.prevWorking(T) : T;
const NEXT = h.nextWorking(T);
const YY = String(new Date().getFullYear()).slice(2);
const LY = String(new Date().getFullYear() - 1).slice(2);
// the Status-and-alerts fixtures, in Etraq's form so the only alerts are the ones each checks
const Q108 = `TSTTH.${YY}.0108`, Q109 = `TSTTH.${YY}.0109`, Q110 = `TSTTH.${YY}.0110`, Q112 = `TSTTH.${YY}.0112`;
const OLD = `TSTTH.${LY}.0005`, NEW = `TSTTH.${YY}.0050`, M7 = `TSTTH.${YY}.0007`, M90 = `TSTTH.${YY}.0090`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "missions-"));
const SITE = { id: "00000000-0000-0000-0000-00000000000d", email: "site.d@example.com", role: "siteadmin" };

async function step(name, fn) {
  try { await fn(); console.log("ok - " + name); }
  catch (e) { console.log("FAIL - " + name + "\n   " + (e && e.stack || e).split("\n").slice(0, 6).join("\n   ")); throw e; }
}

(async () => {
  const env = await h.launch();
  let failed = false;
  try {
    const db = new h.FakeDb();
    h.seedBase(db, { src: SRC });
    // the migration's role and areas
    db.seed("roles", [{ key: "siteadmin", label: "Site Admin", rank: 35, protected: false }]);
    const viewer = db.t("role_permissions").filter((r) => r.role_key === "viewer");
    db.seed("role_permissions", viewer.map((r) => ({ role_key: "siteadmin", area: r.area, level: r.level })));
    db.seed("role_permissions", [
      ["admin", "edit", "edit"], ["manager", "edit", "edit"], ["engineer", "edit", "none"], ["siteadmin", "edit", "edit"], ["viewer", "view", "none"],
    ].flatMap(([role, m, ma]) => [{ role_key: role, area: "missions", level: m }, { role_key: role, area: "missionadmin", level: ma }]));
    db.seed("profiles", [{ id: SITE.id, email: SITE.email, full_name: "site.d", display_name: "site.d", role_key: "siteadmin", status: "active" }]);
    db.seed("missions", [
      { id: "s5", board_id: "b1", plan_date: SRC, number: OLD, host: "Host Alpha", customer: "Cust Old", shift: "day", engineer_id: "eng-1" },
      { id: "s7", board_id: "b1", plan_date: SRC, number: M7, host: "Host Beta", customer: "Cust Seven", shift: "day", engineer_id: "eng-2" },
      { id: "t5", board_id: "b2", plan_date: SRC, number: OLD, host: "Host Gamma", customer: "Cust Old", shift: "day", engineer_id: "eng-1" },
      { id: "t90", board_id: "b2", plan_date: SRC, number: M90, host: "Host Gamma", customer: "Cust Ninety", shift: "day", engineer_id: "eng-2" },
    ]);
    db.seed("deployment_history", [{ employee_id: "e9", plan_date: SRC, mission_number: OLD, host: "Host Gamma", customer: "Cust Old", board_id: "b2" }]);
    assert.equal(db.t("mission_register").length, 7, "saving the days registered every board + number + shift");

    const a = await env.openAs(db, h.USERS.a);
    const p = a.page;
    const goMissions = (pg) => pg.evaluate(() => { D().activeBoardId = MISSIONS_ID; return refreshAndRender(); });
    const row = (pg, num, board) => pg.locator("#missions-body tr", { has: pg.locator(".ml-num", { hasText: new RegExp("^" + num.replace(/\./g, "\\.") + "$") }) })
      .filter(board ? { hasText: board } : {});
    const reg = (num, board) => db.t("mission_register").find((r) => r.number === num && (!board || r.board_id === board));

    await step("the Missions tab lists every open mission once per board and shift", async () => {
      assert.equal(await p.locator("#board-tabs .tab-missions").count(), 1);
      await goMissions(p);
      assert.equal(await p.locator("#missions-panel").isVisible(), true);
      assert.equal(await p.locator("#missions-body tr").count(), 7);
      assert.equal(await row(p, OLD).count(), 2, "one mission, two locations");
      assert.match(await p.locator("#stats-bar").innerText(), /Open\s*7/);
      // two-line cells: the number with its customer, the board with its area, the host with its responsible, the shift
      const text = await row(p, M7).innerText();
      for (const t of ["Board One", "Day", "Cust Seven", "Host Beta", "Eng Two"]) assert.ok(text.includes(t), `the row shows ${t}: ${JSON.stringify(text)}`);
      assert.equal((await row(p, M7).locator("td.ml-first .lt-l2").innerText()).trim(), "Cust Seven", "the customer is under the number");
      assert.equal((await row(p, M7).locator("td.ml-host-cell .lt-l2").innerText()).trim(), "Eng Two", "the responsible is under the host");
    });

    await step("a mission still on last year's number is flagged; an engineer cannot enter the new one", async () => {
      assert.match(await row(p, OLD, "Board One").locator(".ml-alerts").innerText(), new RegExp(`Needs 20${YY} number`), "the new-year number is an alert");
      assert.equal(await p.locator("#missions-alert").isVisible(), true);
      assert.equal(await p.locator("#missions-alert button").count(), 0, "no button for an engineer");
      assert.equal(await p.locator("#btn-missions-newyear").isVisible(), false);
      assert.equal(await p.locator("#board-tabs .tab-missions .tab-badge").count(), 0, "the alert badge is for whoever enters the numbers");
    });

    await step("search finds a mission by customer and by board", async () => {
      await p.fill("#missions-search", "ninety");
      await p.waitForFunction(() => document.querySelectorAll("#missions-body tr").length === 1);
      await p.fill("#missions-search", "");
      await p.selectOption("#missions-board", "b2");
      await p.waitForFunction(() => document.querySelectorAll("#missions-body tr").length === 2);
      await p.selectOption("#missions-board", "");
    });

    await step("the Filters button narrows the list by customer, Trigo responsible, shift and whether it is on the board", async () => {
      const openRows = () => db.t("mission_register").filter((r) => r.status === "open");
      const rowsShown = () => p.locator("#missions-body tr").count();
      // the Filters drawer: every topic open at once; a button group or chips, or tick boxes for a long list
      const ms = (key) => p.locator(`#missions-filters .lf-sec[data-filter=${key}]`);
      const tick = async (key, text) => {
        const cb = ms(key).locator(".lf-cb", { hasText: text });
        if (await cb.count()) await cb.locator("input").check();
        else await ms(key).locator(".lf-opt", { hasText: text }).click();
      };
      const clear = (key) => ms(key).locator(".lf-sec-head [data-rm]").click();
      const shown = async (n) => p.waitForFunction((k) => document.querySelectorAll("#missions-body tr").length === k, n);
      assert.equal(await p.locator("#btn-missions-filter-pop").isVisible(), true, "a Filters button, like Host's");
      assert.equal(await p.locator("#missions-filter-count").isVisible(), false, "no count while nothing is filtered");
      await p.click("#btn-missions-filter-pop");
      await p.locator("#missions-filter-pop:not(.hidden)").waitFor();
      assert.equal(await p.locator("#missions-filters .lf-sec").count(), 8, "Service area joins the filters");
      // Customer: one ticked customer leaves its rows; the button and the count say so
      await tick("customer", "Cust Ninety");
      await shown(1);
      assert.match(await ms("customer").locator(".lf-on").innerText(), /^1 on/);
      assert.match(await p.locator("#missions-active-filters").innerText(), /Customer:\s*Cust Ninety/, "the chip above the list says what is on");
      assert.equal((await p.locator("#missions-filter-count").innerText()).trim(), "1");
      assert.match(await p.locator("#missions-count").innerText(), /^1 mission\b/);
      await clear("customer");
      await shown(openRows().length);
      assert.equal(await p.locator("#missions-filter-count").isVisible(), false);
      // Trigo responsible
      await tick("engineerId", "Eng Two");
      await shown(openRows().filter((r) => r.engineer_id === "eng-2").length);
      assert.equal(await row(p, M7).count(), 1);
      assert.equal(await row(p, OLD).count(), 0, "the shared mission belongs to Eng One");
      await clear("engineerId");
      // Shift
      await tick("shift", "Night");
      await shown(openRows().filter((r) => r.shift === "night").length);
      await clear("shift");
      // Board status: every mission is on its board on the latest working day, so "Off the board" leaves none
      await tick("placement", "Off the board");
      await shown(0);
      assert.equal(await p.locator("#missions-empty").isVisible(), true);
      await clear("placement");
      await shown(openRows().length);
      // Alerts: the missions nobody is on
      await ms("alerts").locator('.lf-opt[data-v="noCrew"]').click();
      const noCrew = await p.locator("#missions-body tr").evaluateAll((trs) => trs.length);
      assert.ok(noCrew > 0 && noCrew <= openRows().length);
      await clear("alerts");
      await shown(openRows().length);
      // a filter stays with the Board picker and the search
      await tick("engineerId", "Eng Two");
      await p.selectOption("#missions-board", "b2");
      await shown(openRows().filter((r) => r.engineer_id === "eng-2" && r.board_id === "b2").length);
      assert.equal(await rowsShown(), 1);
      await p.selectOption("#missions-board", "");
      await clear("engineerId");
      await shown(openRows().length);
      await p.keyboard.press("Escape");
      assert.equal(await p.locator("#missions-filter-pop").isVisible(), false, "Esc closes the Filters list");
    });

    await step("each row says where its mission is and what needs a look: status, average crew, alert pills, the Host link", async () => {
      // working days back from SRC: 108 on Board Two with nobody on it for 8 of them, 109 hidden for 8, 110 last on the board
      // 7 working days ago, 112 with a crew of 2, 1 and none
      const wd = [SRC];
      for (let i = 0; i < 7; i++) wd.push(h.prevWorking(wd[wd.length - 1]));
      const mk = (id, num, day, extra = {}) => ({ id: `${id}-${day}`, board_id: "b2", plan_date: day, number: num, host: "Host Delta", customer: "Cust " + num, shift: "day", engineer_id: "eng-1", ...extra });
      db.seed("missions", [
        ...wd.map((d) => mk("q8", Q108, d)),
        ...wd.map((d) => mk("q9", Q109, d, { hidden: true })),
        mk("q10", Q110, wd[7]), mk("q10", Q110, wd[6]),
        ...[0, 1, 2].map((i) => mk("q12", Q112, wd[i], { ppe: "Helmet and gloves", remark: "Check the labels", start_time: "07:30:00", end_time: "16:30:00" })),
      ]);
      db.seed("assignments", [
        { employee_id: "e1", plan_date: wd[1], mission_id: `q12-${wd[1]}`, zone: null },
        { employee_id: "e1", plan_date: wd[2], mission_id: `q12-${wd[2]}`, zone: null },
        { employee_id: "e2", plan_date: wd[2], mission_id: `q12-${wd[2]}`, zone: null },
      ]);
      await p.evaluate(() => { state.missions.activityKey = null; return cloud.loadMissionRegister().then(refreshAndRender); });
      const alerts = (n) => row(p, n).locator(".ml-alerts").innerText();
      // on the board, nobody on it for 8 working days in a row: a red alert with the short text; Close… is the row's own action
      assert.match(await row(p, Q108).innerText(), /On board/);
      assert.match(await alerts(Q108), /^No crew, 8 days$/);
      assert.doesNotMatch(await alerts(Q108), /Close\?/, "the alert states the problem and asks nothing");
      assert.equal(await row(p, Q108).locator(".lt-st").count(), 1, "exactly one status pill");
      assert.equal(await row(p, Q108).locator(".lt-al").count(), 1, "exactly one alert");
      assert.equal(await row(p, Q108).locator(".lt-al").evaluate((el) => !el.closest("button") && el.tagName !== "BUTTON"), true, "the alert is not a button");
      assert.equal(await row(p, Q108).locator(".ml-alerts button, .ml-alerts .ml-tag").count(), 0, "no pill, no button in the alert");
      assert.equal(await row(p, Q108).locator(".lt-al-bad").count(), 1, "over 5 working days is red");
      assert.equal(await row(p, Q108).locator("button[data-act=close]").count(), 1, "Close… stays on the row");
      assert.match(await row(p, Q108).locator("td.ml-status").innerText(), /On board[\s\S]*No crew/, "the state and the alert share one cell, the pill on line 1 and the alert under it");
      assert.equal(await row(p, Q108).locator("td.ml-status .lt-l1 .lt-st").count(), 1);
      assert.equal(await row(p, Q108).locator("td.ml-status .lt-l2 .lt-al").count(), 1);
      assert.equal(await row(p, Q108).locator("td.ml-board-cell .lt-bd").count(), 1, "the board is the square tag, in the Board and area cell");
      assert.equal(await p.locator("#missions-table th", { hasText: /^Alerts$/ }).count(), 0, "no separate Alerts column");
      // one day with nobody on it is amber and has no Close
      assert.match(await alerts(M7), /No crew, 1 day\b/);
      assert.equal(await row(p, M7).locator(".lt-al-warn").count(), 1);
      assert.equal(await row(p, M7).locator(".ml-alerts button").count(), 0);
      // hidden on every one of its days
      assert.match(await row(p, Q109).locator("td.ml-status").innerText(), /Hidden/);
      assert.match(await alerts(Q109), /^Hidden 8 days$/);
      // off the board: it had days and has none on the latest working day
      assert.match(await row(p, Q110).locator("td.ml-status").innerText(), /Off the board/);
      assert.match(await alerts(Q110), /^Off 6 days$/);
      assert.equal(await row(p, Q110).locator("button.lt-act[data-act=add]").count(), 1, "Add to board is only offered off the board, as a text action");
      assert.equal(await row(p, Q108).locator("button[data-act=add]").count(), 0, "not for a mission already on its board");
      // the average crew: (0 + 1 + 2) / 3 people a day on its three days
      assert.equal((await row(p, Q112).locator(".ml-avg").innerText()).trim(), "1.0");
      assert.equal((await row(p, Q112).locator(".ml-crew .lt-l2").innerText()).trim(), "avg 1.0", "the average is under the crew");
      // the Crew column: the people on it on the day on screen, from its own board
      const original = await p.evaluate(() => state.date);
      const crewOn = async (day, num) => { await p.evaluate((d) => { state.date = d; return refreshAndRender(); }, day); return (await row(p, num).locator(".ml-crew .lt-l1").innerText()).trim(); };
      assert.equal(await crewOn(wd[2], Q112), "2");
      assert.equal(await crewOn(wd[1], Q112), "1");
      assert.equal(await crewOn(wd[2], Q108), "0", "on the board with nobody on it");
      assert.equal(await crewOn(wd[2], Q110), "\u2014", "not on its board that day");
      assert.match(await crewOn(wd[2], Q109), /Hidden/i);
      assert.equal(await crewOn(NEXT, Q112), "\u2014", "a day with no plan yet, outside the six weeks, is read on its own");
      assert.match(await p.locator("#missions-crew-date").innerText(), /\d/, "the header names the day");
      await p.evaluate((d) => { state.date = d; return refreshAndRender(); }, original);
      // the Time, PPE and Remark columns come from the mission's latest day; search finds a remark
      const cell = async (num, label) => (await row(p, num).locator(`td[data-label="${label}"]`).innerText()).trim();
      assert.equal(await cell(Q112, "Time"), "07:30\u201316:30");
      assert.equal(await cell(Q112, "PPE"), "Helmet and gloves");
      assert.equal(await cell(Q112, "Remark"), "Check the labels");
      await p.fill("#missions-search", "check the labels");
      await p.waitForFunction(() => document.querySelectorAll("#missions-body tr").length === 1);
      await p.fill("#missions-search", "");
      await p.waitForFunction(() => document.querySelectorAll("#missions-body tr").length > 1);
      // the tile counts the missions on their board with nobody on them
      assert.match(await p.locator("#stats-bar").innerText(), /No crew\s*\d/);
      // the Filters button finds them
      await p.click("#btn-missions-filter-pop");
      await p.locator('#missions-filters .lf-sec[data-filter=alerts] .lf-opt[data-v="noCrewLong"]').click();
      await p.waitForFunction(() => document.querySelectorAll("#missions-body tr").length === 1);
      assert.equal(await row(p, Q108).count(), 1);
      await p.locator("#missions-filters .lf-sec[data-filter=alerts] .lf-sec-head [data-rm]").click();
      await p.locator('#missions-filters .lf-sec[data-filter=placement] .lf-opt[data-v="hidden"]').click();
      await p.waitForFunction(() => document.querySelectorAll("#missions-body tr").length === 1);
      assert.equal(await row(p, Q109).count(), 1);
      await p.locator("#missions-filters .lf-sec[data-filter=placement] .lf-sec-head [data-rm]").click();
      await p.keyboard.press("Escape");
      // Close… on the row opens the close dialog for that mission
      await row(p, Q108).locator("button[data-act=close]").click();
      await p.locator("#modal-close-mission:not(.hidden)").waitFor();
      assert.match(await p.locator("#close-mission-title").innerText(), new RegExp(`Close mission ${Q108.replace(/\./g, "\\.")}`));
      await p.evaluate(() => closeModal());
      // the Host name opens that host's record (Batch D), over the Missions tab: the Host tab is not switched to
      await row(p, M7).locator(".ml-host-link").click();
      await p.locator("#modal-host:not(.hidden) #host-detail:not(.hidden) .rp-facts").waitFor();
      assert.equal((await p.locator("#host-modal-title").innerText()).trim(), "Host Beta");
      assert.equal(await p.locator("#hostlist-panel:not(.hidden)").count(), 0, "still on the Missions tab");
      await p.evaluate(() => closeModal());
      // put the sample missions away again
      const drop = (t, f) => { const a = db.t(t); for (let i = a.length - 1; i >= 0; i--) if (f(a[i])) a.splice(i, 1); };
      drop("assignments", (x) => String(x.mission_id || "").startsWith("q12-"));
      drop("missions", (x) => /^q\d+-/.test(x.id));
      drop("mission_register", (x) => [Q108, Q109, Q110, Q112].includes(x.number));
      await p.evaluate(() => { state.missions.activityKey = null; return cloud.loadMissionRegister().then(() => { D().activeBoardId = MISSIONS_ID; return refreshAndRender(); }); });
      assert.equal(await p.locator("#missions-body tr").count(), 7);
    });

    await step("+ Mission on the Missions tab opens the board's New Mission form with a Board box, and returns to the list", async () => {
      await goMissions(p);
      const btn = p.locator("#btn-add-mission-list");
      assert.equal(await btn.isVisible(), true, "the main action, like + Host");
      assert.match(await btn.innerText(), /Mission/);
      // cancelling puts the Missions tab back
      await btn.click();
      await p.locator("#modal-mission:not(.hidden)").waitFor();
      assert.equal(await p.locator("#mission-board-row").isVisible(), true);
      assert.match(await p.locator("#mission-day-note").innerText(), /the day shown at the top/);
      await p.evaluate(() => closeModal());
      assert.equal(await p.evaluate(() => isMissionList()), true, "back on the Missions tab after Cancel");
      assert.equal(await p.locator("#missions-panel").isVisible(), true);
      // saving adds the mission to the chosen board
      const NEWM = `TSTTH.${YY}.0777`;
      const host = await p.evaluate(() => D().hosts[0].name);
      const eng = await p.evaluate(() => engineerLabelFor(D().engineers[0].id));
      await btn.click();
      await p.locator("#modal-mission:not(.hidden)").waitFor();
      await p.selectOption("#mission-board", "b2");
      await p.fill("#form-mission [name=number]", NEWM);
      await p.fill("#form-mission [name=host]", host);
      await p.fill("#form-mission [name=customer]", "Cust Fresh");
      await p.fill("#form-mission [name=engineer]", eng);
      await p.click("#form-mission button[type=submit]");
      await p.waitForFunction(() => document.querySelector("#modal-mission").classList.contains("hidden"));
      await p.waitForFunction((n) => [...document.querySelectorAll("#missions-body .ml-num")].some((e) => e.textContent === n), NEWM);
      assert.ok(reg(NEWM, "b2"), "registered on Board Two");
      assert.equal(reg(NEWM, "b1"), undefined, "not on Board One");
      assert.equal(await p.evaluate(() => isMissionList()), true, "still on the Missions tab");
      assert.match(await row(p, NEWM).innerText(), /Board Two/);
      // put it away again
      const drop = (t, f) => { const a = db.t(t); for (let i = a.length - 1; i >= 0; i--) if (f(a[i])) a.splice(i, 1); };
      drop("missions", (x) => x.number === NEWM);
      drop("mission_register", (x) => x.number === NEWM);
      await p.evaluate(() => { state.missions.activityKey = null; return cloud.loadMissionRegister().then(refreshAndRender); });
    });

    await step("double-clicking a Missions row opens the mission's detail, read first, with Edit details, Hide and Close mission inside; the board needs a double click too", async () => {
      await goMissions(p);
      const dateBefore = await p.evaluate(() => state.date);
      const sure = async () => { const c = p.locator("#modal-confirm:not(.hidden)"); if (await c.waitFor({ timeout: 2000 }).then(() => true, () => false)) { assert.match(await p.locator("#confirm-title").innerText(), /Edit today's board/); await p.click("#btn-confirm-yes"); } };
      const open = async (num) => { await row(p, num).locator("td.ml-first").dblclick(); await p.locator("#mission-detail:not(.hidden)").waitFor(); await p.locator("#btn-md-edit").waitFor(); };
      // no Edit button on the row, as on Manpower and Host
      assert.equal(await row(p, M7).locator("[data-act=edit], .ml-edit").count(), 0);
      // the detail: facts, flags, tiles, crew, a chart
      await open(M7);
      assert.equal(await p.locator("#form-mission").isVisible(), false, "read first, the form is behind Edit details");
      assert.equal((await p.locator("#mission-modal-title").innerText()).trim(), M7);
      const text = await p.locator("#mission-detail").innerText();
      assert.match(text, /Host Beta/);
      assert.match(text, /Cust Seven/);
      assert.match(text, /No crew/, "the flags say nobody is on it");
      assert.equal(await p.locator("#mission-detail .ov-htile").count(), 4);
      assert.equal(await p.locator("#mission-detail .md-bar").count() > 0, true, "crew per working day");
      // the header: Edit and Move or copy… are buttons, the rest is behind More; at most two buttons and More
      assert.deepEqual(await p.locator("#mission-modal-acts > button").evaluateAll((b) => b.map((x) => x.id)), ["btn-md-edit", "btn-md-move", "btn-md-more"]);
      assert.equal(await p.locator("#btn-md-hide").count(), 0, "Hide is not a header button");
      await p.click("#btn-md-more");
      assert.deepEqual((await p.locator(".rp-more .rp-more-item").allInnerTexts()).map((t) => t.trim()), ["Duplicate", "Highlight", "Hide", "Close mission…", "Delete"]);
      assert.equal(await p.locator("#btn-md-hide").isVisible(), true);
      assert.equal(await p.locator("#btn-md-close").isVisible(), true);
      // Close mission… opens the last-working-day dialog for this mission, and closing it comes back to the list
      await p.click("#btn-md-close");
      await p.locator("#modal-close-mission:not(.hidden)").waitFor();
      assert.match(await p.locator("#close-mission-title").innerText(), new RegExp("Close mission " + M7.replace(/\./g, "\\.")));
      await p.evaluate(() => closeModal());
      assert.equal(await p.evaluate(() => isMissionList()), true, "back on the Missions tab");
      assert.equal(await p.evaluate(() => state.date), dateBefore, "the day on screen is back too");
      // Hide takes it off the board; the list says so, and the detail then offers Unhide
      await open(M7);
      await p.click("#btn-md-more");
      await p.click("#btn-md-hide");
      await sure();
      await p.waitForFunction(() => document.querySelector("#modal-mission").classList.contains("hidden") && document.querySelector("#modal-confirm").classList.contains("hidden"));
      assert.equal(db.t("missions").find((m) => m.id === "s7").hidden, true);
      await p.waitForFunction((n) => [...document.querySelectorAll("#missions-body tr")].some((tr) => tr.querySelector(".ml-num").textContent === n && /Hidden/.test(tr.innerText)), M7);
      await open(M7);
      await p.click("#btn-md-more");
      assert.match(await p.locator("#btn-md-hide").innerText(), /Unhide/);
      await p.click("#btn-md-hide");
      await sure();
      await p.waitForFunction(() => document.querySelector("#modal-mission").classList.contains("hidden") && document.querySelector("#modal-confirm").classList.contains("hidden"));
      assert.equal(db.t("missions").find((m) => m.id === "s7").hidden, false);
      // Edit details swaps the form in; Cancel comes back to the detail; Save saves and comes back too
      await open(M7);
      await p.click("#btn-md-edit");
      await sure();
      await p.locator("#form-mission").waitFor();
      assert.equal(await p.locator("#form-mission").isVisible(), true);
      assert.equal(await p.inputValue("#form-mission [name=number]"), M7);
      assert.equal((await p.locator("#mission-modal-title").innerText()).trim(), M7, "the form has the read view's header: the mission number");
      assert.equal((await p.locator("#mission-modal-status").innerText()).trim().length > 0, true, "its status pill");
      assert.match(await p.locator("#mission-modal-sub").innerText(), /Cust Seven at Host Beta/, "and what it is on line 2");
      assert.equal(await p.locator("#mission-modal-acts:not(.hidden)").count(), 0, "no action row in the form");
      await p.click("#btn-mission-cancel");
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      await p.click("#btn-md-edit");
      await sure();
      await p.locator("#form-mission").waitFor();
      await p.fill("#form-mission [name=ppe]", "H-2");
      await p.click("#form-mission button[type=submit]");
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      await p.waitForFunction(() => /H-2/.test(document.querySelector("#mission-detail").innerText));
      assert.equal(db.t("missions").find((m) => m.id === "s7").ppe, "H-2");
      await p.evaluate(() => closeModal());
      // a mission registered in Bulk edit with no day yet opens as a New Mission, filled in
      db.seed("mission_register", [{ board_id: "b1", number: `TSTTH.${YY}.0888`, shift: "day", source: "list", status: "open", host: "Host Beta", customer: "Cust Registered", engineer_id: "eng-2" }]);
      await p.evaluate(() => cloud.loadMissionRegister().then(refreshAndRender));
      await row(p, `TSTTH.${YY}.0888`).locator("td.ml-first").dblclick();
      await p.locator("#modal-mission:not(.hidden)").waitFor();
      assert.match(await p.locator("#mission-modal-title").innerText(), /New mission/);
      assert.equal(await p.inputValue("#form-mission [name=number]"), `TSTTH.${YY}.0888`);
      assert.equal(await p.inputValue("#form-mission [name=customer]"), "Cust Registered");
      assert.equal(await p.locator("#mission-board").inputValue(), "b1");
      await p.evaluate(() => closeModal());
      db.t("mission_register").splice(db.t("mission_register").findIndex((x) => x.number === `TSTTH.${YY}.0888`), 1);
      await p.evaluate(() => cloud.loadMissionRegister().then(refreshAndRender));
      await goMissions(p);
    });

    await step("the record panel: the alert box and its fix, no Flags line without an alert, one width, a pinned footer", async () => {
      await goMissions(p);
      // M7 has no crew: one alert box, the alert on the left; a short gap of days has no fix to press
      await row(p, M7).locator("td.ml-first").dblclick();
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      await p.locator("#mission-detail .rp-alert").waitFor();
      assert.match(await p.locator("#mission-detail .rp-alert").innerText(), /No crew/);
      assert.equal(await p.locator("#mission-detail .rp-alert .lt-al").count(), 1);
      assert.equal(await p.locator("#mission-detail .rp-alert .rp-al-fix").count(), 0, "no crew for a day has no fix");
      assert.equal(await p.locator("#mission-detail .ov-prof-flags").count(), 0, "the Flags line is gone");
      await p.evaluate(() => closeModal());
      // no Trigo responsible: the fix is + Add responsible, which opens the form on that field
      await p.evaluate((n) => { D().register.filter((r) => r.number === n).forEach((r) => { r.engineerId = null; }); }, M7);
      await row(p, M7).locator("td.ml-first").dblclick();
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      await p.locator("#mission-detail .rp-alert .rp-al-fix").waitFor();
      assert.equal((await p.locator("#mission-detail .rp-alert .rp-al-fix").innerText()).trim(), "+ Add responsible");
      assert.equal(await p.locator("#mission-detail .rp-alert .rp-al-fix").evaluate((b) => b.className.includes("lt-act")), true, "the fix is a text button");
      await p.click("#mission-detail .rp-alert .rp-al-fix");
      const guard = p.locator("#modal-confirm:not(.hidden)");
      if (await guard.waitFor({ timeout: 1500 }).then(() => true, () => false)) await p.click("#btn-confirm-yes");
      await p.waitForFunction(() => document.activeElement && document.activeElement.name === "engineer");
      await p.evaluate(() => closeModal());
      // a long gap with no crew: Close mission… is the one fix, and it opens the closing dialog
      await p.evaluate(() => { window.__alerts = window.missionAlerts; window.missionAlerts = (r) => (r.status === "open" ? [{ kinds: ["noCrew", "noCrewLong"], level: 2, close: true, text: "No crew, 9 days", title: "Nobody has been on it for more than 5 working days in a row (9). If the job has ended, close it." }] : []); });
      await row(p, M7).locator("td.ml-first").dblclick();
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      await p.locator("#mission-detail .rp-alert").waitFor();
      assert.equal((await p.locator("#mission-detail .rp-alert .rp-al-fix").innerText()).trim(), "Close mission…");
      await p.click("#mission-detail .rp-alert .rp-al-fix");
      await p.locator("#modal-close-mission:not(.hidden)").waitFor();
      await p.evaluate(() => { window.missionAlerts = window.__alerts; closeModal(); });
      await row(p, M7).locator("td.ml-first").dblclick();
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      // the action row: at most two buttons and More
      assert.equal(await p.locator("#mission-modal-acts > *").count() <= 3, true);
      // the same width as the employee profile, in read and in edit
      const widthOf = (sel) => p.locator(sel).evaluate((m) => Math.round(m.getBoundingClientRect().width));
      assert.equal(await widthOf("#modal-mission"), 760);
      await p.click("#btn-md-edit");
      const sure = p.locator("#modal-confirm:not(.hidden)");
      if (await sure.waitFor({ timeout: 1500 }).then(() => true, () => false)) await p.click("#btn-confirm-yes");
      await p.locator("#form-mission").waitFor();
      assert.equal(await widthOf("#modal-mission"), 760, "the form has the panel's width too");
      await p.evaluate(() => openProfile(D().employees[0].id));
      await p.locator("#modal-profile:not(.hidden) .rp-facts").first().waitFor();
      assert.equal(await widthOf("#modal-profile"), 760, "the profile and the mission panel are one width");
      await p.evaluate(() => closeModal());
      // a mission with no alert has no box and no Flags line. The seed's 101-103 now carry a Wrong number alert, so a clean
      // one (an Etraq number, a crew, a responsible) is put on the day for this check and taken off after it
      const CLEAN = `TSTTH.${YY}.0444`;
      if (!db.t("assignments").some((x) => x.employee_id === "e6" && x.plan_date === SRC)) {
        db.seed("missions", [{ id: "clean1", board_id: "b1", plan_date: SRC, number: CLEAN, host: "Host Beta", customer: "Cust Clean", shift: "day", engineer_id: "eng-1" }]);
        db.seed("assignments", [{ employee_id: "e6", plan_date: SRC, mission_id: "clean1", zone: null }]);
      }
      await p.evaluate(() => { state.missions.activityKey = null; return cloud.loadMissionRegister(); });
      await goMissions(p);
      const clean = await p.evaluate(() => { const r = D().register.find((x) => x.status === "open" && missionAlerts(x, missionPlacement(x)).length === 0 && missionPlacement(x).kind === "on"); return r && r.number; });
      assert.ok(clean, "some open mission has no alert");
      await row(p, clean).locator("td.ml-first").dblclick();
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      await p.locator("#mission-detail .ov-htile").first().waitFor({ state: "attached" });
      assert.equal(await p.locator("#mission-detail .rp-alert").count(), 0, "no alert, no box: " + clean + " " + await p.locator("#mission-detail .rp-alert").allInnerTexts());
      assert.equal(await p.locator("#mission-detail").innerText().then((t) => /Flags/.test(t)), false);
      await p.evaluate(() => closeModal());
      db.tables.assignments = db.t("assignments").filter((x) => x.mission_id !== "clean1");
      db.tables.missions = db.t("missions").filter((x) => x.id !== "clean1");
      db.tables.mission_register = db.t("mission_register").filter((x) => x.number !== CLEAN);
      await p.evaluate(() => { state.missions.activityKey = null; cloud.data.plans = {}; return cloud.loadMissionRegister().then(refreshAndRender); });
      // the form's footer stays in view with the fields scrolled to the end, on a desktop and at 390px
      const footer = () => p.evaluate(() => {
        const f = document.querySelector("#form-mission .rp-foot").getBoundingClientRect(), m = document.querySelector("#modal-mission").getBoundingClientRect();
        const save = document.querySelector('#form-mission .rp-foot button[type=submit]').getBoundingClientRect();
        return { fBottom: Math.round(f.bottom), mBottom: Math.round(m.bottom), vh: innerHeight, saveIn: save.top >= 0 && save.bottom <= innerHeight };
      });
      for (const [w, h] of [[1400, 700], [390, 600]]) {
        await p.setViewportSize({ width: w, height: h });
        await p.evaluate(() => openNewMissionFromList());
        await p.locator("#form-mission").waitFor();
        await p.waitForTimeout(450);
        await p.locator("#form-mission .rp-fields").evaluate((el) => { el.scrollTop = el.scrollHeight; });
        const r = await footer();
        assert.ok(r.saveIn && r.fBottom >= r.mBottom - 2 && r.fBottom <= r.vh, `the footer is pinned at ${w}px: ` + JSON.stringify(r));
        assert.equal(await p.locator("#form-mission .rp-foot #btn-delete-mission").isVisible(), false, "a new mission has no Delete");
        await p.evaluate(() => closeModal());
      }
      await p.setViewportSize({ width: 1400, height: 860 });
    });

    await step("By area chips in the top bar filter the missions by their host's service area", async () => {
      await goMissions(p);
      await p.evaluate(() => {
        D().areas.push({ id: "ar-t1", name: "Area One", color: "#7fb2ea" }, { id: "ar-t2", name: "Area Two", color: "#ec9a64" });
        D().hosts.find((x) => x.name === "Host Beta").areaId = "ar-t1";
        D().hosts.find((x) => x.name === "Host Gamma").areaId = "ar-t2";
        return refreshAndRender();
      });
      const chips = p.locator("#area-bar .ac-btn");
      assert.ok(await chips.count() >= 2, "a chip for each area with missions, like Host and Manpower");
      assert.match(await p.locator("#area-bar").innerText(), /By area/);
      const all = await p.locator("#missions-body tr").count();
      await p.locator("#area-bar .ac-btn", { hasText: "Area One" }).click();
      await p.waitForFunction((n) => document.querySelectorAll("#missions-body tr").length < n, all);
      const hosts = await p.locator("#missions-body tr td.ml-host-cell .lt-l1").allInnerTexts();
      assert.ok(hosts.length > 0 && hosts.every((t) => t.trim() === "Host Beta"), "only the hosts in that area: " + hosts.join(","));
      assert.match(await p.locator("#btn-missions-filter-pop").innerText(), /1/, "the Filters count says one is on");
      // several at once: a second chip adds its area
      await p.locator("#area-bar .ac-btn", { hasText: "Area Two" }).click();
      await p.waitForFunction(() => document.querySelectorAll("#area-bar .ac-btn.ac-on").length === 2);
      const both = (await p.locator("#missions-body tr td.ml-host-cell .lt-l1").allInnerTexts()).map((t) => t.trim());
      assert.ok(both.includes("Host Beta") && both.includes("Host Gamma"), "both areas are shown: " + both.join(","));
      assert.match(await p.locator("#btn-missions-filter-pop").innerText(), /1/, "the Filters count counts the Service area filter once");
      await p.locator("#area-bar .ac-btn", { hasText: "Area Two" }).click();   // off again
      await p.waitForFunction(() => document.querySelectorAll("#area-bar .ac-btn.ac-on").length === 1);
      await p.locator("#area-bar .ac-btn", { hasText: "Area One" }).click();   // and the last one: every area
      await p.waitForFunction((n) => document.querySelectorAll("#missions-body tr").length === n, all);
      // the same filter is inside Filters
      await p.click("#btn-missions-filter-pop");
      assert.equal(await p.locator('#missions-filters .lf-sec[data-filter="areaId"]').count(), 1);
      await p.evaluate(() => closeFilterPops());
      await p.keyboard.press("Escape");
      // chips: the service area is one drawing on the three tabs and the mission panel; an empty cell is a muted dash
      const e1Area = await p.evaluate(() => { const e = D().employees.find((x) => x.id === "e1"), was = e.areaId; e.areaId = "ar-t1"; return was; });
      await p.evaluate(() => refreshAndRender());
      // Missions: a row with no customer / responsible shows a dash, not a blank
      await goMissions(p);
      const dashes = await p.locator("#missions-body td .lt-empty").count();
      assert.ok(dashes > 0, "an empty cell in the Missions table shows a muted dash");
      assert.equal((await p.locator("#missions-body td .lt-empty").first().innerText()).trim(), "\u2014");
      // the mission panel
      await row(p, M7).locator("td.ml-first").dblclick();
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      // the board, the service area and the status are in the panel's header
      const panelArea = p.locator("#modal-mission .rp-head .lt-ar");
      assert.equal(await panelArea.count(), 1, "the panel draws the service area with lt-ar");
      assert.match(await panelArea.innerText(), /Area One/);
      assert.equal(await p.locator("#modal-mission .rp-head .lt-bd").count(), 1, "and the board as the square tag");
      assert.equal(await p.locator("#modal-mission .area-pill, #modal-mission .ml-tag").count(), 0, "no solid pill left");
      assert.equal(await p.locator("#modal-mission .rp-head .lt-st").count(), 1, "the status is the pill with a dot");
      await p.evaluate(() => closeModal());
      // Host and Manpower tables draw it the same way
      await p.evaluate(() => { D().activeBoardId = HOSTLIST_ID; return refreshAndRender(); });
      assert.ok(await p.locator('#hostlist-body tr[data-host="Host Beta"] td.hl-area-cell .lt-ar').count() === 1, "Host table: lt-ar");
      await p.evaluate(() => { D().activeBoardId = EMPLIST_ID; return refreshAndRender(); });
      assert.ok(await p.locator("#emplist-body td .lt-ar").count() > 0, "Manpower table: lt-ar");
      assert.equal(await p.locator("#emplist-body .area-pill").count(), 0);
      await goMissions(p);
      await p.evaluate(() => {
        D().areas = D().areas.filter((a) => !a.id.startsWith("ar-t"));
        for (const n of ["Host Beta", "Host Gamma"]) D().hosts.find((x) => x.name === n).areaId = null;
        return refreshAndRender();
      });
      await p.evaluate((was) => { D().employees.find((x) => x.id === "e1").areaId = was; }, e1Area);
    });

    await step("the detail panel shows who last edited it, Duplicate, Move or copy, and who has worked on it", async () => {
      await goMissions(p);
      const sure = async () => { const c = p.locator("#modal-confirm:not(.hidden)"); if (await c.waitFor({ timeout: 2000 }).then(() => true, () => false)) await p.click("#btn-confirm-yes"); };
      const back = (d, n) => { const x = new Date(d + "T00:00:00"); x.setDate(x.getDate() - n); return h.iso(x); };
      db.t("missions").find((m) => m.id === "s7").updated_by = "eng.a@example.com";
      db.t("missions").find((m) => m.id === "s7").updated_at = new Date().toISOString();
      db.seed("deployment_history", [
        ...[30, 31, 32].map((n) => ({ employee_id: "e3", plan_date: back(SRC, n), mission_number: M7, host: "Host Beta", customer: "Cust Seven", board_id: "b1" })),
        { employee_id: "e4", plan_date: back(SRC, 30), mission_number: M7, host: "Host Beta", customer: "Cust Seven", board_id: "b1" },
      ]);
      await p.evaluate(() => { cloud._invalidatePlans(); return refreshAndRender(); });
      await row(p, M7).locator("td.ml-first").dblclick();
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      await p.locator("#btn-md-edit").waitFor();
      // who last edited it, and when (the History tab)
      await p.locator("#mission-modal-tab-history").click();
      await p.locator("#mission-detail .rp-pane[data-pane=history]:not(.hidden) .rp-rows").waitFor();
      assert.match(await p.locator("#mission-detail").innerText(), /Last edited[\s\S]*eng\.a/);
      // the people who have worked on it, with their days (the Crew tab)
      await p.locator("#mission-modal-tab-crew").click();
      await p.locator("#mission-detail .md-ct-bar [data-f=all]").click();
      await p.locator("#mission-detail .md-ct tbody tr").first().waitFor();
      const rows = (await p.locator("#mission-detail .md-ct tbody tr").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
      assert.ok(rows.length >= 2, "both people are listed: " + rows.join(" | "));
      const heads = (await p.locator("#mission-detail .md-ct thead th").allInnerTexts()).map((t) => t.replace(/[▲▼]/g, "").trim());
      for (const h of ["Person", "Position", "Area", "Days here", "First day", "Last day"]) assert.ok(heads.includes(h), h + " column: " + heads.join(", "));
      const daysCol = heads.indexOf("Days here");
      const days = await p.locator("#mission-detail .md-ct tbody tr").evaluateAll((trs, i) => trs.map((tr) => Number(tr.children[i].innerText.replace(/\D+/g, ""))), daysCol);
      assert.equal(days[0], 3, "most days first, the busiest one has 3: " + days.join(","));
      // a heading sorts: Days here again turns the order round
      await p.locator('#mission-detail .md-ct-sort[data-sort="days"]').click();
      const after = await p.locator("#mission-detail .md-ct tbody tr").evaluateAll((trs, i) => trs.map((tr) => Number(tr.children[i].innerText.replace(/\D+/g, ""))), daysCol);
      assert.deepEqual(after, days.slice().sort((a, b) => a - b), "fewest days first");
      assert.match(await p.locator("#mission-detail").innerText(), /Everyone who worked on it/);
      // the History tab: crew over time with a range, a bar opens who was on that day, the months as a table
      await p.locator("#mission-modal-tab-history").click();
      await p.locator("#mission-detail .md-hist .md-hbar").first().waitFor();
      assert.deepEqual((await p.locator("#mission-detail .md-hist-bar [data-r]").allInnerTexts()).map((t) => t.trim()), ["6W", "3M", "6M", "1Y", "All"]);
      await p.locator("#mission-detail .md-hist-bar [data-r=all]").click();
      assert.equal(await p.locator("#mission-detail .md-hist-bar [data-r=all][aria-pressed=true]").count(), 1);
      const staffed = p.locator("#mission-detail .md-hbar:not(.none):not(.zero)");
      assert.ok(await staffed.count() >= 1, "a bar for a day with crew");
      await staffed.first().click();
      await p.locator("#mission-detail .md-hsel .md-exp-p").first().waitFor();
      assert.ok(await p.locator("#mission-detail .md-hm-row").count() >= 1, "a row per month");
      await p.locator("#mission-detail .md-hm-row").first().click();
      assert.match(await p.locator("#mission-detail .md-hsel-h").innerText(), /\d{4}/, "the month's people");
      // Move or copy… lists the other boards, as the card menu does
      await p.click("#btn-md-move");
      await p.locator("#context-menu:not(.hidden)").waitFor();
      assert.match(await p.locator("#context-menu").innerText(), /Board Two/);
      await p.evaluate(() => hideContextMenu());   // not Escape: that closes the panel too
      // Duplicate opens a New Mission filled in from it, with the number blank
      await p.click("#btn-md-more");
      await p.click("#btn-md-dup");
      await sure();
      await p.locator("#form-mission").waitFor();
      assert.match(await p.locator("#mission-modal-title").innerText(), /New mission/);
      assert.equal(await p.inputValue("#form-mission [name=number]"), "");
      assert.equal(await p.inputValue("#form-mission [name=customer]"), "Cust Seven");
      await p.evaluate(() => closeModal());
      assert.equal(await p.evaluate(() => isMissionList()), true, "back on the Missions tab");
      await goMissions(p);
    });

    await step("a proportion bar under the tiles; a highlighted mission shows its reason in Status and alerts, can be filtered, and the panel has a Highlight button", async () => {
      await goMissions(p);
      const sure = async () => { const c = p.locator("#modal-confirm:not(.hidden)"); if (await c.waitFor({ timeout: 2000 }).then(() => true, () => false)) await p.click("#btn-confirm-yes"); };
      // the bar under the tiles, as on Manpower and Host
      assert.equal(await p.locator("#stats-bar .st-split").count(), 1);
      assert.ok(await p.locator("#stats-bar .st-split i").count() >= 1);
      // the board's highlight, read for the day on screen
      db.t("missions").find((m) => m.id === "s7").highlight = "focus";
      // the chip reads the day on screen: put the page on the day the seed's mission is on
      await p.evaluate((d) => { state.date = d; state.missions.activityKey = null; cloud._invalidatePlans(); return refreshAndRender(); }, SRC);
      assert.match(await row(p, M7).locator(".ml-first .ml-star").getAttribute("title"), /Focus activity/, "a gold star before the number; its tooltip is the highlight's label");
      assert.equal(await row(p, M90).locator(".ml-hl").count(), 0, "only the highlighted one");
      // Filters > Alerts > Highlighted on the board
      await p.click("#btn-missions-filter-pop");
      await p.locator('#missions-filters .lf-sec[data-filter="alerts"] .lf-opt[data-v="highlighted"]').click();
      await p.waitForFunction(() => document.querySelectorAll("#missions-body tr").length === 1);
      assert.equal(await row(p, M7).count(), 1);
      await p.locator('#missions-filters .lf-sec[data-filter="alerts"] .lf-sec-head [data-rm]').click();
      await p.keyboard.press("Escape");
      await p.waitForFunction(() => document.querySelectorAll("#missions-body tr").length > 1);
      // the panel shows it and offers the board's Highlight menu
      await row(p, M7).locator("td.ml-first").dblclick();
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      await p.locator("#btn-md-more").waitFor();
      assert.match(await p.locator("#mission-detail").innerText(), /Highlight[\s\S]*Focus activity/);
      await p.click("#btn-md-more");
      await p.click("#btn-md-hl");
      await p.locator("#context-menu:not(.hidden)").waitFor();
      const items = (await p.locator("#context-menu .ctx-item").allInnerTexts()).map((t) => t.trim());
      assert.ok(items.includes("New customer") && items.includes("Not enough manpower") && items.includes("Remove highlight"), items.join(" | "));
      await p.locator("#context-menu .ctx-item", { hasText: "Not enough manpower" }).click();
      await sure();
      await p.waitForFunction(() => document.querySelector("#modal-confirm").classList.contains("hidden"));
      await p.waitForFunction(() => (window.__demo ? true : true));
      assert.equal(db.t("missions").find((m) => m.id === "s7").highlight, "short");
      await p.waitForFunction((n) => [...document.querySelectorAll("#missions-body tr")].some((tr) => tr.querySelector(".ml-num").textContent === n && /Not enough manpower/.test((tr.querySelector(".ml-star") || {}).title || "")), M7);
      // put it away again
      db.t("missions").find((m) => m.id === "s7").highlight = null;
      await p.evaluate(() => { state.missions.activityKey = null; cloud._invalidatePlans(); return refreshAndRender(); });
      await p.evaluate(() => closeModal());
      await goMissions(p);
    });

    await step("the Columns button hides and shows columns and remembers them; row actions show on hover, with a ⋯ menu", async () => {
      await goMissions(p);
      const sure = async () => { const c = p.locator("#modal-confirm:not(.hidden)"); if (await c.waitFor({ timeout: 2000 }).then(() => true, () => false)) await p.click("#btn-confirm-yes"); };
      const heads = async () => (await p.locator("#missions-table thead th:visible").allInnerTexts()).map((t) => t.trim());
      const has = async (re) => (await heads()).some((t) => re.test(t));
      assert.ok(await has(/^Mission$/) && await has(/^Status$/) && await has(/^Board and area$/) && await has(/^Crew/), "the default columns: " + (await heads()).join("|"));
      assert.ok(!(await has(/^PPE$/)) && !(await has(/^Start date$/)) && !(await has(/^Customer$/)), "the facts that sit on a second line are columns of their own only when chosen");
      // Columns: PPE and Customer on, as columns of their own (a column with nothing in it stays out of the way, as on Host)
      await p.click("#btn-missions-cols");
      await p.locator("#missions-cols-pop:not(.hidden)").waitFor();
      assert.equal(await p.locator('#missions-cols-pop input[data-col]').count(), 29, "every column but Mission and Status can be switched (the job details and the two suffix columns included)");
      assert.equal(await p.locator('#missions-cols-pop input[data-col="ppe"]').isChecked(), false);
      await p.locator('#missions-cols-pop input[data-col="ppe"]').check();
      await p.locator('#missions-cols-pop input[data-col="customer"]').check();
      assert.ok(await has(/^PPE$/) && await has(/^Customer$/), "the two columns are shown: " + (await heads()).join("|"));
      assert.equal(await p.locator("#missions-body td[data-col=ppe]:visible").count() > 0, true);
      assert.match(await p.locator("#btn-missions-cols").innerText(), /2/, "the button says how many differ from the default");
      assert.deepEqual(JSON.parse(await p.evaluate(() => localStorage.getItem("manpower.missionsCols"))), { ppe: true, customer: true }, "kept on this device");
      // an optional column sorts on its own, with its old key (the Columns menu, which can cover the header, closed first)
      await p.evaluate(() => closeTopbarMenus());
      await p.locator('#missions-table th[data-sort="ppe"][data-col="ppe"]').click({ position: { x: 14, y: 12 } });   // on its name, not on its hide button
      await p.waitForFunction(() => document.querySelector('#missions-table th[data-col="ppe"]').classList.contains("sorted"));
      // a default column can be hidden too, except Mission and Status
      await p.evaluate(() => closeTopbarMenus());
      await p.click("#btn-missions-cols");
      await p.locator("#missions-cols-pop:not(.hidden)").waitFor();
      await p.locator('#missions-cols-pop input[data-col="shift"]').uncheck();
      assert.ok(!(await has(/^Shift$/)));
      // a reload: the choice is read back from the device
      await p.evaluate(() => { state.listCols = { emplist: {}, hostlist: {}, missions: {} }; loadListColumns(); return refreshAndRender(); });
      assert.ok(await has(/^PPE$/) && !(await has(/^Shift$/)), "the choice survives a reload");
      await p.evaluate(() => closeTopbarMenus());
      await p.click("#btn-missions-cols");
      await p.locator("#missions-cols-pop:not(.hidden)").waitFor();
      await p.locator("#missions-cols-pop [data-cols-reset]").click();
      assert.ok(!(await has(/^PPE$/)) && await has(/^Shift$/), "Reset columns brings back the default");
      await p.keyboard.press("Escape");
      await p.evaluate(() => closeTopbarMenus());

      // the row's actions are quiet until the row is hovered; Close… needs no menu
      const r7 = row(p, M7);
      await p.mouse.move(2, 2);
      assert.equal(await r7.locator("button[data-act=close]").evaluate((b) => getComputedStyle(b).opacity), "0", "Close… is out of sight until the row is hovered");
      await r7.hover();
      await p.waitForFunction((n) => { const tr = [...document.querySelectorAll("#missions-body tr")].find((x) => x.querySelector(".ml-num").textContent === n); return getComputedStyle(tr.querySelector("button[data-act=close]")).opacity === "1"; }, M7);

      // the ⋯ menu: the panel's own actions
      await r7.locator("button[data-act=more]").click();
      await p.locator("#context-menu:not(.hidden)").waitFor();
      const items = (await p.locator("#context-menu .ctx-item").allInnerTexts()).map((t) => t.trim());
      for (const want of ["Mission details", "Highlight…", "Duplicate", "Move or copy…", "Hide"]) assert.ok(items.includes(want), want + " | " + items.join(" | "));
      assert.ok(!items.includes("Close mission…"), "Close is on the row, not in the menu");
      // Mission details opens the panel
      await p.locator("#context-menu .ctx-item", { hasText: "Mission details" }).click();
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      await p.evaluate(() => closeModal());
      await goMissions(p);
      // Highlight… opens the panel with the board's list of reasons already open
      await row(p, M7).locator("button[data-act=more]").click();
      await p.locator("#context-menu .ctx-item", { hasText: "Highlight…" }).click();
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      await p.locator("#context-menu .ctx-item", { hasText: "Remove highlight" }).or(p.locator("#context-menu .ctx-item", { hasText: "Focus activity" })).first().waitFor();
      assert.match(await p.locator("#context-menu").innerText(), /New customer[\s\S]*Not enough manpower/);
      await p.evaluate(() => { hideContextMenu(); closeModal(); });
      await goMissions(p);
      // Duplicate opens a New Mission filled in from it
      await row(p, M7).locator("button[data-act=more]").click();
      await p.locator("#context-menu .ctx-item", { hasText: "Duplicate" }).click();
      await sure();
      await p.locator("#form-mission").waitFor();
      assert.match(await p.locator("#mission-modal-title").innerText(), /New mission/);
      assert.equal(await p.inputValue("#form-mission [name=customer]"), "Cust Seven");
      await p.evaluate(() => closeModal());
      await goMissions(p);
    });

    await step("an engineer closes a mission: the days after lose it and carry over skips it", async () => {
      db.seed("missions", [{ id: "n102", board_id: "b1", plan_date: NEXT, number: "102", host: "Host Beta", customer: "Cust Beta", shift: "day", engineer_id: "eng-2" }]);
      db.seed("assignments", [{ employee_id: "e3", plan_date: NEXT, mission_id: "n102", zone: null }]);
      await p.evaluate(() => cloud.loadMissionRegister().then(render));
      await row(p, "102").locator("button[data-act=close]").click();
      await p.locator("#modal-close-mission:not(.hidden)").waitFor();
      assert.match(await p.locator("#close-mission-title").innerText(), /Close mission 102/);
      await p.fill("#close-mission-date", SRC);
      assert.match(await p.locator("#close-mission-effect").innerText(), /comes off the board/);
      await p.fill("#close-mission-note", "Contract ended");
      await p.click("#btn-close-mission-go");
      await p.waitForFunction(() => document.querySelector("#modal-close-mission").classList.contains("hidden"));
      const r = reg("102");
      assert.equal(r.status, "closed");
      assert.equal(r.closed_on, SRC);
      assert.equal(r.close_note, "Contract ended");
      assert.equal(db.t("missions").some((m) => m.number === "102" && m.plan_date > SRC), false, "the next day lost it");
      assert.equal(db.t("assignments").some((x) => x.employee_id === "e3" && x.plan_date === NEXT), false, "its crew went back to Standby");
      // carry over onto the next working day brings everything but 102
      await p.evaluate((d) => cloud.resetBoardFromLastWorkingDay("b1", d), NEXT);
      const next = db.t("missions").filter((m) => m.board_id === "b1" && m.plan_date === NEXT).map((m) => m.number).sort();
      assert.deepEqual(next, ["101", "103", M7, OLD].sort());
      assert.equal(await row(p, "102").count(), 0, "closed missions are not in the Open view");
      await p.selectOption("#missions-status", "closed");
      assert.match(await row(p, "102").innerText(), /Closed/);
      assert.equal(await row(p, "102").locator("button[data-act=reopen]").count(), 1, "an engineer can reopen a mission, as they close one");
      await p.selectOption("#missions-status", "open");
    });

    await step("Open and Closed are the filter: counts on the switch, clickable tiles, a solid Closed pill", async () => {
      await goMissions(p);
      const rows = () => p.locator("#missions-body tr").count();
      const seg = (v) => p.locator(`#missions-status + .seg-pick button[data-v=${v}]`);
      const segN = async (v) => Number(await seg(v).locator(".seg-n").innerText());
      const tile = (v) => p.locator(`#stats-bar .st-click[data-status=${v}]`);
      assert.equal(await p.evaluate(() => state.missions.status), "open", "the tab opens on Open");
      // the switch carries its counts and they equal what each view lists
      const open = await segN("open"), closed = await segN("closed");
      assert.ok(closed >= 1, "the mission closed above is counted");
      assert.equal(await segN("all"), open + closed);
      assert.equal(await rows(), open);
      assert.equal(await tile("open").getAttribute("aria-pressed"), "true");
      assert.equal(await tile("closed").getAttribute("aria-pressed"), "false");
      // the Closed tile filters, like the switch
      await tile("closed").click();
      assert.equal(await p.evaluate(() => state.missions.status), "closed");
      assert.equal(await rows(), closed);
      assert.equal(await seg("closed").getAttribute("aria-pressed"), "true", "the switch follows the tile");
      assert.equal(await tile("closed").getAttribute("aria-pressed"), "true");
      // a closed row has the solid Closed pill, not the hollow grey one of Hidden or Not started
      const pill = row(p, "102").locator(".ml-status .lt-st");
      assert.match(await pill.getAttribute("class"), /lt-st-closed/);
      assert.doesNotMatch(await pill.getAttribute("class"), /lt-st-off/);
      // the pressed tile again shows every mission
      await tile("closed").click();
      assert.equal(await p.evaluate(() => state.missions.status), "all");
      assert.equal(await rows(), open + closed);
      assert.equal(await tile("open").getAttribute("aria-pressed"), "false");
      assert.equal(await tile("closed").getAttribute("aria-pressed"), "false");
      // the Open tile and the switch both come back to Open
      await tile("open").click();
      assert.equal(await rows(), open);
      await seg("all").click();
      assert.equal(await rows(), open + closed);
      await seg("open").click();
      assert.equal(await rows(), open);
      // the phone's summary names the dots
      await p.setViewportSize({ width: 390, height: 844 });
      await p.waitForTimeout(200);
      assert.match(await p.locator("#m-summary").innerText(), new RegExp(`${closed}\\s*Closed`), "the Closed dot says what it counts");
      await p.setViewportSize({ width: 1366, height: 800 });
    });

    await step("the mission card's quick panel offers Close mission…", async () => {
      await p.evaluate((d) => { D().activeBoardId = "b1"; state.date = d; return refreshAndRender(); }, NEXT);
      const card = p.locator("#missions-grid .mission-card", { has: p.locator(".m-number", { hasText: /^101$/ }) });
      // on the board a single click opens nothing; a double click opens the same detail as a Missions row
      await card.locator(".mission-header .m-line2").click();
      await p.waitForTimeout(400);
      assert.equal(await p.locator("#modal-mission:not(.hidden)").count(), 0, "one click opens nothing");
      await card.locator(".mission-header .m-line2").dblclick();
      await p.locator("#mission-detail:not(.hidden)").waitFor();
      assert.equal((await p.locator("#mission-modal-title").innerText()).trim(), "101");
      await p.evaluate(() => closeModal());
      await card.locator(".mission-header .m-line2").click({ button: "right" });
      await p.locator("#context-menu:not(.hidden)").waitFor();
      await p.locator("#context-menu .ctx-item", { hasText: "Close mission…" }).click();
      await p.locator("#modal-close-mission:not(.hidden)").waitFor();
      assert.equal(await p.inputValue("#close-mission-date"), NEXT, "the day on screen is the default last working day");
      await p.evaluate(() => closeModal());
    });

    await step("the mission form checks the number: its form, the suffix, a closed one", async () => {
      const card = p.locator("#missions-grid .mission-card", { has: p.locator(".m-number", { hasText: /^101$/ }) });
      const dup = async (num) => {
        await card.locator(".mission-header .m-line2").click({ button: "right" });
        await p.locator("#context-menu .ctx-item", { hasText: "Duplicate mission" }).click();
        await p.locator("#modal-mission:not(.hidden)").waitFor();
        await p.fill("#form-mission [name=number]", num);
        await p.click("#form-mission button[type=submit]");
      };
      await dup("102B");
      await p.locator(".toast", { hasText: "looks like BANGN.26.0007" }).waitFor();
      await p.fill("#form-mission [name=number]", `${M7}.AA`);
      await p.click("#form-mission button[type=submit]");
      await p.locator(".toast", { hasText: `Leave the monthly suffix off: type ${M7}` }).waitFor();
      await p.evaluate(() => closeModal());
    });

    await step("a number used on another board asks: same mission at another location?", async () => {
      const card = p.locator("#missions-grid .mission-card", { has: p.locator(".m-number", { hasText: /^101$/ }) });
      await card.locator(".mission-header .m-line2").click({ button: "right" });
      await p.locator("#context-menu .ctx-item", { hasText: "Duplicate mission" }).click();
      await p.fill("#form-mission [name=number]", M90.toLowerCase());
      await p.click("#form-mission button[type=submit]");
      await p.locator("#modal-confirm:not(.hidden)").waitFor();
      assert.match(await p.locator("#confirm-title").innerText(), /Same mission at another location/);
      assert.match(await p.locator("#confirm-message").innerText(), /already used on Board Two/);
      await p.click("#btn-confirm-yes");
      await p.waitForFunction((n) => [...document.querySelectorAll("#missions-grid .m-number")].some((e) => e.textContent === n), M90);
      assert.ok(db.t("missions").some((m) => m.board_id === "b1" && m.number === M90 && m.plan_date === NEXT), "saved upper case on Board One");
      assert.ok(reg(M90, "b1"), "registered on Board One too");
    });

    await step("an empty day can start from the Missions list", async () => {
      await p.evaluate((d) => { D().activeBoardId = "b2"; state.date = d; return refreshAndRender(); }, NEXT);
      const btn = p.locator("#board-empty button", { hasText: "Start from the Missions list (2)" });
      await btn.click();
      await p.waitForFunction(() => document.querySelectorAll("#missions-grid .mission-card").length === 2);
      const nums = db.t("missions").filter((m) => m.board_id === "b2" && m.plan_date === NEXT).map((m) => m.number).sort();
      assert.deepEqual(nums, [M90, OLD].sort());
      assert.equal(db.t("missions").find((m) => m.board_id === "b2" && m.plan_date === NEXT && m.number === M90).host, "Host Gamma");
    });

    const s = await env.openAs(db, SITE);
    const sp = s.page;
    await step("a Site Admin sees the alert: a badge on the tab and a banner with the way in", async () => {
      assert.equal(await sp.locator("#board-tabs .tab-missions .tab-badge").innerText(), "1");
      await goMissions(sp);
      assert.match(await sp.locator("#missions-alert").innerText(), new RegExp(`1 mission is (still on last year's number|waiting for 20${YY} numbers)`));
      assert.equal(await sp.locator("#btn-missions-newyear").isVisible(), true);
    });

    await step("the New-year numbers list: checks each number, then renames every board and shift from 1 January", async () => {
      await sp.click("#btn-missions-newyear");
      await sp.locator("#modal-newyear:not(.hidden)").waitFor();
      const tr = sp.locator("#newyear-body tr[data-old]");
      assert.equal(await tr.count(), 1, "one mission, whatever its boards");
      assert.match(await tr.innerText(), /Board One, Board Two/);
      const box = tr.locator(".ny-input");
      await box.fill(`TSTTH.${LY}.0009`);
      assert.match(await tr.locator(".ny-err").innerText(), /not a newer year/);
      assert.equal(await sp.locator("#btn-newyear-save").isDisabled(), true);
      await box.fill(M7);
      assert.match(await tr.locator(".ny-err").innerText(), /already used/);
      await box.fill(NEW.toLowerCase() + " ");
      assert.equal(await tr.locator(".ny-err").innerText(), "");
      await sp.click("#btn-newyear-save");
      await sp.waitForFunction(() => document.querySelector("#modal-newyear").classList.contains("hidden"));
      assert.equal(db.t("mission_register").filter((r) => r.number === NEW).length, 2, "both boards take the new number");
      assert.equal(db.t("missions").some((m) => m.number === OLD), false, `every day from 1 January 20${YY} is renamed`);
      assert.equal(db.t("deployment_history").find((x) => x.employee_id === "e9").mission_number, NEW);
      assert.deepEqual(db.t("mission_number_history").map((x) => [x.old_number, x.new_number, x.valid_from]), [[OLD, NEW, `20${YY}-01-01`]]);
      await row(sp, NEW, "Board One").waitFor();
      assert.match(await row(sp, NEW, "Board One").locator(".ml-was").innerText(), new RegExp("was " + OLD.replace(/\./g, "\\.")));
      assert.equal(await sp.locator("#missions-alert").isVisible(), false, "nothing is waiting any more");
      assert.equal(await sp.locator("#board-tabs .tab-missions .tab-badge").count(), 0);
      await sp.fill("#missions-search", OLD.toLowerCase());
      await sp.waitForFunction(() => document.querySelectorAll("#missions-body tr").length === 2);
      await sp.fill("#missions-search", "");
    });

    await step("for two weeks after the change, the mission card shows the old number beside the new one", async () => {
      await sp.evaluate((d) => { D().activeBoardId = "b1"; state.date = d; return refreshAndRender(); }, SRC);
      const card = sp.locator("#missions-grid .mission-card", { has: sp.locator(".m-number", { hasText: NEW }) });
      assert.match(await card.locator(".m-was-line").innerText(), new RegExp("New number\\s+was\\s+" + OLD.replace(/\./g, "\\."), "i"));
      assert.match(await sp.evaluate((n) => missionAsText(getPlan().missions.find((m) => m.number === n)), NEW), new RegExp(NEW.replace(/\./g, "\\.") + " \\(was " + OLD.replace(/\./g, "\\.") + "\\)"));
      // fifteen days on, it is gone
      db.t("mission_number_history")[0].entered_at = new Date(Date.now() - 15 * 86400000).toISOString();
      await sp.evaluate(() => cloud.loadMissionRegister().then(render));
      assert.equal(await card.locator(".m-was-line").count(), 0);
      assert.doesNotMatch(await sp.evaluate((n) => missionAsText(getPlan().missions.find((m) => m.number === n)), NEW), /was/);
      db.t("mission_number_history")[0].entered_at = new Date().toISOString();
      await sp.evaluate(() => cloud.loadMissionRegister());
      await goMissions(sp);
    });

    await step("a Site Admin reopens a closed mission; the board stays view-only for them", async () => {
      await sp.selectOption("#missions-status", "closed");
      await row(sp, "102").locator("button[data-act=reopen]").click();
      await sp.click("#btn-confirm-yes");
      await sp.waitForFunction(() => !document.querySelector("#missions-body button[data-act=reopen]"));
      assert.equal(reg("102").status, "open");
      assert.equal(reg("102").closed_on, null);
      await sp.selectOption("#missions-status", "open");
      assert.equal(await row(sp, "102").locator("button[data-act=add]").count(), 0, "no Add to board without board edit");
      assert.equal(await row(sp, "102").locator("button[data-act=close]").count(), 1);
    });

    await step("Bulk edit → Change existing: the list, a changed customer and a close; a new number is Not found", async () => {
      await goMissions(p);
      await p.click("#btn-missions-bulk");
      await p.waitForSelector("#modal-bulk:not(.hidden)");
      assert.match(await p.locator("#bulk-title").innerText(), /Bulk edit missions/);
      await p.click(".bulk-choice[data-mode=change]");
      const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#btn-bulk-dl-xlsx")]);
      assert.match(dl.suggestedFilename(), /^missions_edit_\d{4}-\d{2}-\d{2}\.xlsx$/);
      const file = path.join(TMP, "missions.xlsx");
      await dl.saveAs(file);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(fs.readFileSync(file));
      assert.deepEqual(wb.worksheets.map((w) => w.name), ["Missions", "Lists", "Read me"]);
      const ws = wb.getWorksheet("Missions");
      const head = ws.getRow(1).values.slice(1);
      assert.deepEqual(head.slice(0, 4), ["ID", "Board", "Mission number", "Shift"]);
      const col = (label) => head.indexOf(label) + 1;
      const rowOf = (num, board) => { for (let r = 2; r <= ws.rowCount; r++) if (ws.getCell(r, col("Mission number")).value === num && (!board || ws.getCell(r, col("Board")).value === board)) return r; throw new Error("no row " + num); };
      assert.equal(ws.getCell(rowOf(NEW, "Board One"), col("Last year's number")).value, OLD);
      ws.getCell(rowOf(M90, "Board Two"), col("Customer")).value = "Cust Ninety Two";
      const r7 = rowOf(M7);
      ws.getCell(r7, col("Status")).value = "Closed";
      ws.getCell(r7, col("Finish date")).value = new Date(Date.UTC(+NEXT.slice(0, 4), +NEXT.slice(5, 7) - 1, +NEXT.slice(8, 10)));
      let blank = 2; while (ws.getCell(blank, col("Mission number")).value) blank++;
      ws.getCell(blank, col("Board")).value = "Board Two";
      ws.getCell(blank, col("Mission number")).value = `TSTTH.${YY}.0101`;
      ws.getCell(blank, col("Shift")).value = "Night";
      ws.getCell(blank, col("Customer")).value = "Cust New";
      ws.getCell(blank, col("Host")).value = "Host Beta";
      ws.getCell(blank + 1, col("Board")).value = "Board Two";
      ws.getCell(blank + 1, col("Mission number")).value = `TSTTH.${YY}.0102.AB`;
      ws.getCell(blank + 1, col("Shift")).value = "Day";
      const edited = path.join(TMP, "missions-edited.xlsx");
      fs.writeFileSync(edited, Buffer.from(await wb.xlsx.writeBuffer()));
      await p.setInputFiles("#bulk-file", edited);
      await p.locator("#bulk-preview:not(.hidden)").waitFor();
      const chip = (k) => p.evaluate((key) => { const c = document.querySelector(`#bulk-preview .bulk-filter-${key} b`); return c ? Number(c.textContent) : 0; }, k);
      assert.equal(await chip("update"), 2);
      assert.equal(await chip("notfound"), 1);
      assert.equal(await chip("error"), 1);
      assert.match((await p.locator("#bulk-preview tr[data-kind=error]").allInnerTexts()).join("\n"), /Leave the monthly suffix off/);
      await p.locator("#bulk-backup").uncheck();
      await p.click("#btn-bulk-apply");
      await p.waitForFunction(() => document.querySelector("#modal-bulk").classList.contains("hidden"));
      assert.equal(reg(M90, "b2").customer, "Cust Ninety Two");
      assert.equal(reg(M7).status, "closed");
      assert.equal(reg(M7).closed_on, NEXT);
      assert.equal(reg(`TSTTH.${YY}.0101`), undefined, "Change existing never adds a mission");
    });

    await step("Bulk edit → Add new missions: the blank template, temporary numbers, a missing host added from the review, a fixed re-upload, straight onto the board", async () => {
      await goMissions(p);
      await p.click("#btn-missions-bulk");
      await p.waitForSelector("#modal-bulk:not(.hidden)");
      await p.click(".bulk-choice[data-mode=add]");
      assert.equal(await p.locator("#bulk-place").isVisible(), true, "missions offer list or board");
      assert.equal(await p.locator("input[name=bulk-place][value=list]").isChecked(), true, "the Missions list by default");
      // a role that can add missions but not plan the board (a Site Admin to begin with) is not offered the board
      await p.evaluate(() => { D().perms[D().me.roleKey].board = "view"; bulkChooseMode("add"); });
      assert.equal(await p.locator("#bulk-place").isVisible(), false, "no board option without Edit on the Board");
      await p.evaluate(() => { D().perms[D().me.roleKey].board = "edit"; bulkChooseMode("add"); });
      assert.equal(await p.locator("#bulk-place").isVisible(), true);
      const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#btn-bulk-dl-xlsx")]);
      assert.match(dl.suggestedFilename(), /^new_missions_template_\d{4}-\d{2}-\d{2}\.xlsx$/);
      const file = path.join(TMP, "new-missions.xlsx");
      await dl.saveAs(file);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(fs.readFileSync(file));
      const ws = wb.getWorksheet("Missions");
      const head = ws.getRow(1).values.slice(1).map(String);
      assert.deepEqual(head.slice(0, 6), ["Board *", "Etraq number? *", "Mission number", "Site code", "Same mission as row", "Shift *"]);
      assert.equal(head.includes("ID"), false);
      assert.equal(head.includes("Status"), false);
      // the Etraq number? cell is a dropdown of the two answers
      const dv = ws.getCell(2, 2).dataValidation;
      assert.ok(dv && dv.type === "list", "Etraq number? is a dropdown");
      const lists = wb.getWorksheet("Lists");
      const listText = []; lists.eachRow((r) => r.eachCell((c) => listText.push(String(c.value))));
      assert.ok(listText.includes("I have it") && listText.includes("Not in Etraq yet"));
      const col = (label) => head.indexOf(label) + 1;
      const put = (r, vals) => { for (const [k, v] of Object.entries(vals)) ws.getCell(r, col(k)).value = v; };
      const NUM = `TSTTH.${YY}.0201`;
      put(2, { "Board *": "Board Two", "Etraq number? *": "I have it", "Mission number": NUM, "Shift *": "Day", "Customer *": "Cust New", "Host *": "Host Beta" });
      put(3, { "Board *": "Board Two", "Etraq number? *": "Not in Etraq yet", "Site code": "TSTTH", "Shift *": "Day", "Customer *": "Cust Pending", "Host *": "Host Delta" });
      put(4, { "Board *": "Board Two", "Etraq number? *": "Not in Etraq yet", "Same mission as row": 3, "Shift *": "Night", "Customer *": "Cust Pending", "Host *": "Host Delta" });
      put(5, { "Board *": "Board Two", "Etraq number? *": "I have it", "Mission number": M90, "Shift *": "Day", "Customer *": "Whatever", "Host *": "Host Gamma" });
      put(6, { "Board *": "Board Two", "Etraq number? *": "I have it", "Mission number": `TSTTH.${YY}.0202`, "Customer *": "Cust No Shift", "Host *": "Host Beta" });
      const filled = path.join(TMP, "new-missions-filled.xlsx");
      fs.writeFileSync(filled, Buffer.from(await wb.xlsx.writeBuffer()));
      await p.setInputFiles("#bulk-file", filled);
      await p.locator("#bulk-preview:not(.hidden)").waitFor();
      const chip = (k) => p.evaluate((key) => { const c = document.querySelector(`#bulk-preview .bulk-filter-${key} b`); return c ? Number(c.textContent) : 0; }, k);
      assert.equal(await chip("create"), 1);
      assert.equal(await chip("waithost"), 2);
      assert.equal(await chip("exists"), 1);
      assert.equal(await chip("error"), 1);
      const verdict = await p.locator("#bulk-preview .bulk-verdict").innerText();
      assert.match(verdict, /1 mission is ready to add\. 2 wait for a host\. 1 row needs a fix\./);
      const todo = await p.locator("#bulk-preview .bulk-todo").innerText();
      assert.match(todo, /1 host is not in the Host list[\s\S]*Host Delta/);
      const TMP1 = `TSTTH.${YY}.TMP001`;
      assert.match(todo, new RegExp(`no Etraq number yet[\\s\\S]*${TMP1.replace(/\./g, "\\.")}`));
      assert.match((await p.locator("#bulk-preview tr[data-kind=waithost]").allInnerTexts()).join("\n"), /Same mission as row 3/);
      assert.equal(await p.textContent("#btn-bulk-apply"), "Add 1 mission");
      // fix the shift in Excel and upload again: the review says so
      ws.getCell(6, col("Shift *")).value = "Day";
      fs.writeFileSync(filled, Buffer.from(await wb.xlsx.writeBuffer()));
      await p.setInputFiles("#bulk-file", filled);
      await p.waitForFunction(() => document.querySelector("#bulk-preview .bulk-compare"));
      assert.match(await p.locator("#bulk-preview .bulk-compare").innerText(), /Since the last upload: 1 fixed, 2 left to fix/);
      assert.equal(await chip("create"), 2);
      // add the missing host from the review: its rows become ready
      await p.click("#btn-bulk-add-hosts");
      await p.waitForFunction(() => !document.querySelector("#bulk-preview .bulk-filter-waithost"));
      assert.ok(db.t("hosts").some((x) => x.name === "Host Delta"), "the host is in the Host list");
      assert.equal(await chip("create"), 4);
      assert.match(await p.locator("#bulk-preview .bulk-verdict").innerText(), /All 4 missions are ready to add\./);
      // straight onto the board, on the day picked
      await p.check("input[name=bulk-place][value=board]");
      await p.fill("#bulk-place-date", SRC >= T ? SRC : T);
      const DAY = await p.inputValue("#bulk-place-date");
      assert.equal(await p.textContent("#btn-bulk-apply"), "Add 4 missions");
      await p.click("#btn-bulk-apply");
      await p.waitForFunction(() => document.querySelector("#modal-bulk").classList.contains("hidden"));
      const r1 = reg(NUM, "b2");
      assert.ok(r1 && r1.source === "list" && r1.shift === "day" && r1.host === "Host Beta");
      const tmps = db.t("mission_register").filter((r) => r.number === TMP1).map((r) => r.shift).sort();
      assert.deepEqual(tmps, ["day", "night"], "the two rows of the same mission share one temporary number");
      assert.equal(reg(M90, "b2").customer, "Cust Ninety Two", "a mission already in the app is left alone");
      const onDay = db.t("missions").filter((m) => m.board_id === "b2" && m.plan_date === DAY).map((m) => m.number + "/" + m.shift);
      for (const want of [NUM + "/day", TMP1 + "/day", TMP1 + "/night", `TSTTH.${YY}.0202/day`]) assert.ok(onDay.includes(want), want + " is on the board: " + onDay.join(", "));
      await p.waitForFunction(() => /Added 4 missions\..*on the board/.test(document.querySelector("#toast-stack").textContent));
    });

    await step("on a phone the Missions tab is in the Me menu", async () => {
      const ph = await env.openAs(db, h.USERS.a, { viewport: { width: 390, height: 800 } });
      await ph.page.click("#btn-bn-more");
      const item = ph.page.locator("#more-menu .tb-item", { hasText: "Missions" });
      await item.click();
      await ph.page.locator("#missions-panel:not(.hidden)").waitFor();
      assert.equal(await ph.page.locator("#m-title").innerText(), "Missions");
      assert.equal(await ph.page.evaluate(() => document.documentElement.scrollWidth), 390, "no sideways scroll");
      assert.deepEqual(ph.errors, []);
      await ph.close();
    });

    await step("in Thai, the Missions tab and its dialogs leave no English behind", async () => {
      await goMissions(sp);
      await sp.selectOption("#missions-status", "all");
      await sp.evaluate(() => I18N.setLang("th"));
      // every word shown (text, tooltips, labels, placeholders) is Thai, except data people typed
      // (mission numbers, boards, hosts, customers, engineers) and Etraq / Excel
      const shownIn = (sel) => sp.evaluate((q) => {
        const el = document.querySelector(q);
        const attrs = [...el.querySelectorAll("[title],[aria-label],[placeholder]")].map((x) => [x.title, x.getAttribute("aria-label"), x.placeholder].join(" "));
        return el.innerText + "\n" + attrs.join("\n");
      }, sel);
      // also the Site column (TSTTH), the examples in the Thai column tooltips (TH + 6 digits, the BANGN site, TBC)
      // and the seeded mission type, a list value people keep in English
      const english = (txt) => (txt.replace(/TSTTH\.\d+\.TMP\d+|TSTTH\.[0-9.]+|\bTSTTH\b|\bBANGN\b|\bTH\b|\bTBC\b|INSPECTION - corrective sorting & basic rework \/ containment|Board (One|Two)|Host (Alpha|Beta|Gamma|Delta)|Cust [A-Za-z ]+|Eng (One|Two)|Etraq|Excel|PPE|TRIGO|BANGN\.26\.0007|A[AB]|site\.d|eng\.a(@example\.com)?|undefined|null/g, "").match(/[A-Za-z]{2,}/g) || []);
      await sp.waitForTimeout(300);
      const listText = await shownIn("#missions-panel");
      if (english(listText).length) console.log(listText.split("\n").filter((l) => english(l).length).join("\n"));
      assert.deepEqual(english(listText), [], "the list");
      assert.match(listText, /รอดำเนินการ/, "the Work Instruction column says Waiting in Thai, as the mission's panel does");
      assert.deepEqual(english(await shownIn("#missions-toolbar")), [], "its toolbar");
      await sp.evaluate(() => openCloseMissionModal(D().register.find((r) => r.status === "open" && r.number === "101")));
      await sp.waitForTimeout(300);
      assert.deepEqual(english(await shownIn("#modal-close-mission")), [], "the Close dialog");
      await sp.evaluate(() => closeModal());
      // something waiting for the new-year list
      await sp.evaluate((n) => { D().register.find((r) => r.number === "101").number = n; }, `TSTTH.${LY}.0101`);
      await sp.evaluate(() => openNewYearModal());
      await sp.locator("#newyear-body .ny-input").fill("x");
      await sp.waitForTimeout(300);
      assert.deepEqual(english(await shownIn("#modal-newyear")), [], "the New-year numbers dialog");
      await sp.evaluate(() => closeModal());
      await sp.evaluate(() => I18N.setLang("en"));
      await sp.evaluate(() => cloud.loadMissionRegister().then(render));
    });

    await step("the tiles, the switch and the list show this year's missions; one that ended last year is behind the \"from earlier years\" chip", async () => {
      await goMissions(p);
      await p.selectOption("#missions-status", "all");
      const tiles = () => p.evaluate(() => {
        const n = (k) => { const el = document.querySelector(`#stats-bar [data-stat="${k}"] b`); return el ? Number(el.textContent) : null; };
        const lead = document.querySelector('#stats-bar [data-stat="Total"]');
        const seg = Object.fromEntries([...document.querySelector("#missions-status")._seg.children].map((b) => [b.dataset.v, Number(b.querySelector(".seg-n").textContent)]));
        const chip = document.querySelector('#board-status [data-chip="earlier"]');
        return { total: n("Total"), open: n("Open"), closed: n("Closed"), year: lead.querySelector(".st-year").textContent, title: lead.title, seg,
          rows: document.querySelectorAll("#missions-body tr").length, chip: chip ? chip.textContent.trim() : null, on: chip ? chip.getAttribute("aria-pressed") : null };
      });
      const before = await tiles();
      const year = String(new Date().getFullYear());
      assert.equal(before.year, `in ${year}`, "the tiles say which year they count");
      assert.equal(before.total, before.open + before.closed);
      assert.equal(before.rows, before.total, "under All the list has as many rows as Total");
      assert.deepEqual(before.seg, { open: before.open, closed: before.closed, all: before.total }, "the switch carries the same counts");
      assert.ok(before.closed >= 1, "there is a closed mission to move back a year");
      assert.equal(before.chip, null, "no chip while nothing is from an earlier year");
      // a mission that ended on 20 December last year
      const moved = await p.evaluate((day) => { const r = D().register.find((x) => x.status === "closed"); r.closedOn = day; r.lastOn = day; render(); return r.id; }, `${Number(year) - 1}-12-20`);
      const after = await tiles();
      assert.equal(after.total, before.total - 1, "Total leaves it out");
      assert.equal(after.closed, before.closed - 1, "Closed leaves it out");
      assert.equal(after.open, before.open, "open missions are all counted");
      assert.equal(after.rows, after.total, "and the list leaves it out too");
      assert.equal(await p.locator(`#missions-body tr[data-id="${moved}"]`).count(), 0);
      assert.deepEqual(after.seg, { open: after.open, closed: after.closed, all: after.total });
      assert.match(after.title, new RegExp(`1 mission that ended before ${year} is not shown`));
      assert.equal(after.chip, "1 from earlier years");
      assert.equal(after.on, "false");
      // the Closed tile lists exactly its number
      await p.locator('#stats-bar [data-stat="Closed"]').click();
      assert.equal(await p.locator("#missions-body tr").count(), after.closed);
      await p.selectOption("#missions-status", "all");
      // the chip brings the earlier years back: the row, the counts and the label follow
      await p.locator('#board-status [data-chip="earlier"]').click();
      const withOld = await tiles();
      assert.equal(withOld.on, "true");
      assert.equal(withOld.year, "all years");
      assert.equal(withOld.total, before.total);
      assert.equal(withOld.closed, before.closed);
      assert.equal(withOld.rows, withOld.total);
      assert.equal(await p.locator(`#missions-body tr[data-id="${moved}"]`).count(), 1);
      assert.deepEqual(withOld.seg, { open: withOld.open, closed: withOld.closed, all: withOld.total });
      await p.locator('#board-status [data-chip="earlier"]').click();
      assert.equal((await tiles()).rows, after.total, "a second click hides them again");
      // an open mission still on last year's number is running, so it is listed and counted (the weeks before its new number is entered)
      const waiting = await p.evaluate(() => { const r = D().register.find((x) => x.status === "open"); r.number = r.number.replace(/\.\d{2}\./, ".01."); r.lastOn = "2001-12-30"; render();
        return Number(document.querySelector('#stats-bar [data-stat="Open"] b').textContent); });
      assert.equal(waiting, before.open, "an open mission on an old number still counts as open");
      await p.evaluate(() => cloud.loadMissionRegister().then(render));
      await p.selectOption("#missions-status", "open");
    });

    await step("at 1024px every module tab, Missions included, is in full view (the app's name gives way)", async () => {
      await p.setViewportSize({ width: 1024, height: 900 });
      await p.evaluate(() => { D().activeBoardId = "b1"; return refreshAndRender(); });
      const r = await p.evaluate(() => {
        const strip = document.querySelector("#board-tabs").getBoundingClientRect();
        return { titles: [...document.querySelectorAll("#board-tabs .board-tab")].map((t) => t.title),
          hidden: [...document.querySelectorAll("#board-tabs .board-tab")].filter((t) => { const b = t.getBoundingClientRect(); return b.left < strip.left - 1 || b.right > strip.right + 1; }).map((t) => t.title) };
      });
      assert.ok(r.titles.includes("Missions"));
      assert.deepEqual(r.hidden, []);
      await p.setViewportSize({ width: 1400, height: 900 });
      await p.evaluate(() => fitTopbar());
      assert.equal(await p.locator("#app-title").isVisible(), true, "the name is back on a wide screen");
    });

    await step("no page errors", async () => {
      assert.deepEqual(a.errors, []);
      assert.deepEqual(s.errors, []);
    });
  } catch (e) {
    failed = true;
  } finally {
    await env.close();
  }
  process.exit(failed ? 1 : 0);
})();
