/* The crew link's four steps on the board (crew-planner.js), on the demo data (/?demo), where
   Non-Rayong has the crew link on and its next working day was already sent twice, and Rayong has it on
   and not sent yet (demo/seed.js seedCrew). Checks that
     - the board's day shows Plan -> Sent -> Crew opened -> Changes in place of the Planned line,
       Rayong's says not sent, and a board with the link off keeps the Planned line,
     - Plan opens the engineers' ticks, and a tick still works from there,
     - Crew opened opens the crew flow with a dot per person and the early starters to call,
     - Changes shows 1 of 2 confirmed, with a number to call for the one who has not,
     - an edit on the board makes Send say "Changed since sent" with Send again,
     - Send again lists the change as before -> after, sends, and the crew sees the new copy,
     - Preview message shows the group message as Copy message copies it, with Copy only once the day is sent,
     - the PIN is hidden until Show, and Change PIN refuses 1234 and saves another,
     - Withdraw asks first, and the crew then sees the plan as being revised,
     - the Profile has a Crew link row with Clear phone and When to clear? (the guide's fix),
     - Settings -> Boards has the crew link switch and the reminder time,
     - a Viewer sees the steps with no buttons,
     - in Thai, the steps and the dialog have no English left.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/crew-steps.e2e.js [screenshot-folder]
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
const shot = async (page, name, sel) => { if (!SHOTS) return; if (sel) await page.locator(sel).first().screenshot({ path: path.join(SHOTS, name + ".png") }); else await page.screenshot({ path: path.join(SHOTS, name + ".png") }); };

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const open = async (query, opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, ...opts });
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await page.goto(base + query);
    await page.waitForSelector("#board-tabs .board-tab", { state: "attached", timeout: 20000 });
    await page.waitForSelector("#crew-steps", { state: "attached", timeout: 20000 });
    return { ctx, page, errors };
  };
  const stepText = (page, key) => page.locator(`#crew-steps [data-cs="${key}"]`).innerText();
  let failed = false;
  try {
    const { ctx, page, errors } = await open("?demo");
    const next = await page.evaluate(() => window.DemoSeed.NEXT);

    await step("Non-Rayong's day shows the steps (four, and Notes) in place of the Planned line; with the link off, Rayong keeps the Planned line", async () => {
      assert.equal(await page.evaluate(() => state.date), next);
      assert.equal(await page.locator("#crew-steps .cs-st").count(), 5, "Plan, Send, Crew opened, Changes, and Notes (crew-notes.e2e.js)");
      assert.equal(await page.locator("#ready-bar").count(), 0, "no Planned line beside the steps");
      assert.match(await stepText(page, "send"), /Sent|\d{2}:\d{2}/);
      await shot(page, "1-steps", "#toolbar-row2");
      await page.evaluate(() => { D().activeBoardId = "b2"; return refreshAndRender(); });
      await page.waitForSelector("#crew-steps");
      // not sent: "Not sent yet" (or "Ready to send" once everyone ticked), and after the board's reminder time
      // "17:00 · not sent yet" (crew-planner.js), so the time alone does not mean it was sent
      const rayongSend = await stepText(page, "send");
      assert.match(rayongSend, /not sent yet|Ready to send/i, "Rayong is on and not sent yet: " + rayongSend);
      assert.doesNotMatch(rayongSend, /\bSent\b|\d{2}:\d{2}(?! · not sent yet)/, "Rayong is on and not sent yet: " + rayongSend);
      const off = (v) => page.evaluate(async (v) => { const db = window.__demo.db, u = window.__demo.user;
        db.exec({ table: "boards", op: "update", values: { crew_link: v }, filters: [["eq", "id", "b2"]] }, u);
        await new Promise((r) => setTimeout(r, 300)); await refreshAndRender(); }, v);
      await off(false);
      assert.equal(await page.locator("#crew-steps").count(), 0, "with the link off, no steps");
      await off(true);
      await page.evaluate(() => { D().activeBoardId = "b1"; return refreshAndRender(); });
      await page.waitForSelector("#crew-steps");
    });

    await step("Plan opens the engineers' ticks, and a tick works from there", async () => {
      await page.click('#crew-steps [data-cs="plan"]');
      await page.waitForSelector("#crew-steps .cs-pop .rd-tk");
      // as many columns as the mission cards below (the board's masonry rule)
      const cols = await page.evaluate(() => ({
        ticks: getComputedStyle(document.querySelector("#crew-steps .cs-ticks")).gridTemplateColumns.split(" ").length,
        cards: new Set([...document.querySelectorAll("#missions-grid .mission-card")].map((c) => c.style.left)).size }));
      assert.equal(cols.ticks, cols.cards, "the ticks have the mission cards' column count");
      await shot(page, "0-plan", "#crew-steps");
      const before = await page.evaluate((d) => cloud.data.ready && Object.keys(cloud.readyOn("b1", d) || {}).length, next);
      await page.locator("#crew-steps .cs-pop .rd-tk:not(.on):not([disabled])").first().click();
      await page.waitForFunction(([d, n]) => Object.keys(cloud.readyOn("b1", d) || {}).length === n + 1, [next, before]);
    });

    await step("Crew opened shows the crew flow, a dot per person and the early starters to call", async () => {
      await page.click('#crew-steps [data-cs="opened"]');
      await page.waitForSelector("#crew-steps .cs-flow");
      const m = await page.evaluate((d) => { const x = CrewPlanner.model("b1", d); return { reach: x.reach.length, opened: x.opened.length, early: x.early.length, toCall: x.toCall }; }, next);
      assert.ok(m.opened > 0 && m.opened < m.reach, "some opened, some not");
      assert.equal(await page.locator("#crew-steps .cs-dots i").count(), m.reach, "one dot per person who can sign in");
      assert.match(await stepText(page, "opened"), new RegExp(`${m.opened} of ${m.reach}`));
      if (m.early) assert.equal(await page.locator("#cs-g-early .cs-call").count(), m.early);
      await shot(page, "2-opened", "#crew-steps");
    });

    await step("Changes: 1 of 2 confirmed, with a number to call for the one who has not", async () => {
      await page.click('#crew-steps [data-cs="changes"]');
      await page.waitForSelector("#crew-steps .cs-ring");
      assert.match(await stepText(page, "changes"), /1 of 2 confirmed/);
      assert.equal(await page.locator("#crew-steps .cs-pop .cs-ok").count(), 1, "one confirmed");
      assert.equal(await page.locator("#crew-steps .cs-pop .cs-tel").count(), 1, "one to call");
    });

    let moved;
    await step("an edit on the board makes Send say Changed since sent, with Send again", async () => {
      moved = await page.evaluate(async (d) => {
        const db = window.__demo.db, u = window.__demo.user;
        const day = db.t("assignments").filter((a) => a.plan_date === d && a.mission_id && db.t("missions").find((m) => m.id === a.mission_id && m.board_id === "b1"));
        const a = day[0];
        const other = db.t("missions").find((m) => m.board_id === "b1" && m.plan_date === d && m.id !== a.mission_id && m.host !== db.t("missions").find((x) => x.id === a.mission_id).host);
        db.exec({ table: "assignments", op: "update", values: { mission_id: other.id }, filters: [["eq", "id", a.id]] }, u);
        return { emp: a.employee_id, host: other.host };
      }, next);
      await page.waitForFunction(() => /Changed since sent/.test((document.querySelector('#crew-steps [data-cs="send"]') || {}).innerText || ""), null, { timeout: 10000 });
      assert.equal(await page.locator('#crew-steps [data-cs-act="again"]').count(), 1);
    });

    await step("Send again lists the change as before -> after, sends, and the crew sees the new copy", async () => {
      await page.click('#crew-steps [data-cs-act="again"]');
      await page.waitForSelector("#modal-crew .cs-pair");
      assert.match(await page.locator("#modal-crew .cs-pair").first().innerText(), new RegExp(moved.host.replace(/[()]/g, ".")));
      await shot(page, "3-send-again", "#modal-crew");
      await page.click("#modal-crew #crew-go");
      await page.waitForSelector("#modal-crew.hidden", { state: "attached" });
      const card = await page.evaluate(([emp, d]) => {
        const db = window.__demo.db;
        const s = db.t("crew_sends").filter((x) => x.board_id === "b1" && x.plan_date === d).sort((a, b) => b.seq - a.seq)[0];
        const c = db.t("crew_cards").find((x) => x.send_id === s.id && x.employee_id === emp);
        return { seq: s.seq, host: c.card.host, change: c.change };
      }, [moved.emp, next]);
      assert.equal(card.seq, 3);
      assert.equal(card.host, moved.host);
      assert.equal(card.change, "major");
      await page.waitForFunction(() => !/Changed since sent/.test((document.querySelector('#crew-steps [data-cs="send"]') || {}).innerText || ""));
    });

    await step("the PIN is hidden until Show; Change PIN refuses 1234 and saves another", async () => {
      await page.click('#crew-steps [data-cs="send"]');
      await page.waitForSelector("#crew-steps .cs-pin");
      assert.equal(await page.locator("#crew-steps .cs-pin").innerText(), "••••");
      await page.click('#crew-steps [data-cs-do="showpin"]');
      await page.waitForFunction(() => document.querySelector("#crew-steps .cs-pin") && /^\d{4}$/.test(document.querySelector("#crew-steps .cs-pin").innerText));
      assert.equal(await page.locator("#crew-steps .cs-pin").innerText(), "4821");
      await page.click('#crew-steps [data-cs-do="pin"]');
      await page.waitForSelector("#modal-crew #crew-newpin");
      await page.fill("#modal-crew #crew-newpin", "1234");
      await page.click("#modal-crew #crew-pin-go");
      await page.waitForSelector("#crew-pin-err:not(.hidden)");
      await page.fill("#modal-crew #crew-newpin", "5039");
      await page.click("#modal-crew #crew-pin-go");
      await page.waitForFunction(() => window.__demo.db.t("crew_board_pins").find((p) => p.board_id === "b1").pin === "5039");
    });

    await step("Withdraw asks first, and the crew then sees the plan as being revised", async () => {
      if (!(await page.locator('#crew-steps [data-cs-do="withdraw"]').count())) await page.click('#crew-steps [data-cs="send"]');
      await page.click('#crew-steps [data-cs-do="withdraw"]');
      await page.waitForSelector("#modal-confirm:not(.hidden)");
      assert.match(await page.locator("#confirm-title").innerText(), /^Withdraw /);
      await page.click("#btn-confirm-yes");
      await page.waitForFunction(() => /Withdrawn/.test((document.querySelector('#crew-steps [data-cs="send"]') || {}).innerText || ""));
      const r = await page.evaluate(() => {
        const db = window.__demo.db;
        const e = db.t("employees").find((x) => x.trigo_id === "T100");
        const s = db.rpcs.crew_sign_in({ p_ident: "T100", p_pin: "5039", p_device: "e2e" });
        return db.rpcs.crew_cards_for({ p_token: s.token }).cards.find((c) => c.withdrawn) ? true : (e ? false : null);
      });
      assert.equal(r, true);
    });

    await step("the Profile's Overview has a Crew link fact with Clear phone", async () => {
      await page.evaluate(() => openProfile(window.__demo.db.t("employees").find((e) => e.trigo_id === "T100").id));
      await page.waitForSelector("#modal-profile:not(.hidden) [data-crew-prof]");
      await page.waitForFunction(() => /phone/.test(document.querySelector("[data-crew-prof]").innerText));
      assert.equal(await page.locator("[data-crew-prof] [data-crew-clear]").count(), 1);
      assert.match(await page.locator("[data-crew-prof] .cs-how").getAttribute("href"), /design\/user-guide\/\?lang=en#fix-clear-phone$/, "When to clear? opens the guide's fix");
      await page.click("[data-crew-prof] [data-crew-clear]");
      await page.waitForFunction(() => /No phone set up/.test(document.querySelector("[data-crew-prof]").innerText));
      await page.evaluate(() => closeModal());
    });

    await step("Send's details: three tiles, and the Sent tile lists every send of the day", async () => {
      if (!(await page.locator("#crew-steps .cs-tiles").count())) await page.click('#crew-steps [data-cs="send"]');
      await page.waitForSelector("#crew-steps .cs-tiles");
      assert.equal(await page.locator("#crew-steps .cs-tile").count(), 3);
      const sends = await page.evaluate((d) => (cloud.crewStatusOn("b1", d).sends || []).length, next);
      assert.ok(sends >= 3, "three sends by now");
      assert.ok(await page.locator("#crew-steps .cs-tl li").count() >= sends, "every send on the timeline");
      await shot(page, "6-send-tiles", "#crew-steps");
    });

    await step("Settings -> Boards: the crew link switch, the reminder time and the board's own group message", async () => {
      const has = await page.evaluate(async () => { openSettingsView("boards"); await new Promise((r) => setTimeout(r, 300)); return document.querySelectorAll("#settings-boards .sv-crew").length; });
      assert.equal(has, 2, "one per board");
      const row = page.locator("#settings-boards .sv-row", { hasText: "Non-Rayong" }).first();
      if (!(await row.locator(".sv-crew-msg textarea").first().isVisible())) await row.locator(".sv-crew-fold > summary").click();
      const ta = row.locator(".sv-crew-msg textarea").first();
      await ta.waitFor();
      await ta.fill("ไม่มีลิงก์");
      await page.click("#btn-sv-save");
      await page.waitForFunction(() => /\{link\}/.test(document.querySelector("#settings-view").innerText), null, { timeout: 5000 });
      await ta.fill("ทีม {board} แผน {day}\nเปิดที่ {link}");
      await page.click("#btn-sv-save");
      await page.waitForFunction(() => /ทีม \{board\}/.test(D().boards.find((b) => b.id === "b1").crewMessage || ""));
      await page.evaluate(() => closeSettingsView());
      const msg = await page.evaluate((d) => CrewPlanner.groupMessage("b1", d, "first", {}), next);
      assert.match(msg, /^ทีม Non-Rayong แผน วัน/);
      assert.match(msg, /crew\.html/);
    });

    await step("Settings -> Boards has an Off / On switch for the crew link on each board", async () => {
      await page.evaluate(async () => { openSettingsView("boards"); await new Promise((r) => setTimeout(r, 300)); });
      assert.equal(await page.locator("#settings-boards .sv-seg").count(), 2, "one switch per board");
      const ray = page.locator("#settings-boards .sv-row", { hasText: "Rayong" }).filter({ hasNotText: "Non-Rayong" }).first();
      assert.equal(await ray.locator('[data-crew-v="1"]').getAttribute("aria-pressed"), "true", "Rayong is on");
      await page.evaluate(() => closeSettingsView());
    });

    await step("Settings -> Crew link: the try limit, the days a phone stays signed in and what on-call cards show", async () => {
      await page.evaluate(async () => { openSettingsView("crew"); await new Promise((r) => setTimeout(r, 300)); });
      assert.equal(await page.inputValue("#crewset-crew_tries_browser"), "5");
      assert.equal(await page.inputValue("#crewset-crew_session_days"), "30", "30 days to begin with");
      assert.equal(await page.isChecked("#crewset-crew_oc_customer"), false, "on-call cards leave out the customer to begin with");
      await page.fill("#crewset-crew_tries_browser", "3");
      await page.check("#crewset-crew_oc_customer");
      await page.click("#btn-sv-save");
      await page.waitForFunction(() => D().settings.crewTriesBrowser === 3 && D().settings.crewOcCustomer === 1);
      await page.evaluate(() => closeSettingsView());
      const r = await page.evaluate((d) => {
        const db = window.__demo.db, u = window.__demo.user;
        for (let i = 0; i < 3; i++) db.rpcs.crew_sign_in({ p_ident: "T100", p_pin: "0000", p_device: "e2e-lock" });
        const locked = db.rpcs.crew_sign_in({ p_ident: "T100", p_pin: "0000", p_device: "e2e-lock" }).error;
        db.rpcs.crew_send({ p_board: "b1", p_date: d }, u);
        const s = db.t("crew_sends").filter((x) => x.board_id === "b1" && x.plan_date === d).sort((a, b) => b.seq - a.seq)[0];
        const oc = db.t("crew_cards").find((c) => c.send_id === s.id && c.card.contract === "oncall" && c.card.kind === "mission");
        return { locked, customer: oc ? oc.card.customer : null };
      }, next);
      assert.equal(r.locked, "locked", "3 wrong tries lock the browser");
      assert.ok(r.customer, "the next send's on-call cards show the customer");
    });

    await step("Manpower flags a mobile number two people share, and the form says so as it is typed", async () => {
      const pair = await page.evaluate(async () => {
        const db = window.__demo.db, u = window.__demo.user;
        const [a, b] = db.t("employees").filter((e) => e.active !== false && e.phone).slice(0, 2);
        db.exec({ table: "employees", op: "update", values: { phone: "+66 " + a.phone.replace(/^0/, "").replace(/-/g, " ") }, filters: [["eq", "id", b.id]] }, u);
        await new Promise((r) => setTimeout(r, 400));
        D().activeBoardId = EMPLIST_ID;
        await refreshAndRender();
        return { a: a.id, b: b.id, phone: a.phone };
      });
      await page.waitForFunction(() => /2\s*shared mobile number/.test(document.querySelector("#board-status").innerText));
      await page.evaluate((id) => openProfile(id), pair.a);
      await page.waitForFunction(() => /Shared mobile number/.test(document.querySelector("#modal-profile").innerText));
      await page.evaluate(() => closeModal());
      await page.evaluate(() => openEmployeeModal(null));
      await page.fill("#form-employee [name=phone]", pair.phone);
      await page.waitForSelector("#form-employee .phone-dup-note:not(.hidden)");
      assert.match(await page.locator("#form-employee .phone-dup-note").innerText(), /same mobile number/);
      await page.evaluate(() => closeModal());
      await page.evaluate(async () => { D().activeBoardId = "b1"; await refreshAndRender(); });
      await page.waitForSelector("#crew-steps", { state: "attached" });
    });

    await step("Overview's attention card names a board whose next working day is not sent by its reminder time", async () => {
      await page.evaluate(async () => {
        const db = window.__demo.db, u = window.__demo.user;
        db.exec({ table: "boards", op: "update", values: { crew_link: true, crew_reminder: "00:00:00" }, filters: [["eq", "id", "b2"]] }, u);
        await new Promise((r) => setTimeout(r, 300));
        D().activeBoardId = OVERVIEW_ID;
        await refreshAndRender();
      });
      await page.waitForSelector(".ov-attn");
      await page.waitForFunction(() => /Rayong[\s\S]*not sent to the crew yet/.test(document.querySelector(".ov-attn").innerText));
      assert.ok(!/Non-Rayong:[^\n]*not sent/.test(await page.locator(".ov-attn").innerText()), "Non-Rayong was sent");
      await page.locator(".ov-attn button", { hasText: "Open board" }).last().click();
      await page.waitForFunction(() => D().activeBoardId === "b2");
      await page.evaluate(async () => { const db = window.__demo.db, u = window.__demo.user;
        db.exec({ table: "boards", op: "update", values: { crew_link: false }, filters: [["eq", "id", "b2"]] }, u);
        await new Promise((r) => setTimeout(r, 300)); D().activeBoardId = "b1"; await refreshAndRender(); });
      await page.waitForSelector("#crew-steps");
    });

    await step("in Thai, the steps, their details and the dialogs have no English left", async () => {
      await page.evaluate(() => { localStorage.setItem("manpower.lang", "th"); });
      await page.reload();
      await page.waitForSelector("#crew-steps");
      const left = new Set();
      const collect = async (sel) => {
        await page.waitForTimeout(250);
        const found = await page.evaluate((s) => { const txt = [...document.querySelectorAll(s)].map((x) => x.innerText + " " + [...x.querySelectorAll("[aria-label],[title]")].map((y) => y.getAttribute("aria-label") || y.getAttribute("title")).join(" ")).join(" ");
          // names, hosts, boards and areas are data, never translated
          const db = window.__demo.db, data = new Set();
          for (const e of db.t("employees")) { data.add(e.name_th); if (e.name_en) data.add(e.name_en); }
          for (const x of db.t("engineers")) data.add(x.name);
          for (const x of db.t("profiles")) { data.add(x.display_name); data.add(String(x.email || "").split("@")[0]); }
          for (const x of db.t("hosts")) data.add(x.name);
          for (const x of [...db.t("boards"), ...db.t("service_areas")]) data.add(x.name);
          const isData = (m) => [...data].some((d) => d && (d === m || d.includes(m) || m.includes(d)));
          return I18N.missing().filter((m) => txt.includes(m) && !isData(m) && /[A-Za-z]{2,}/.test(m)); }, sel);
        for (const f of found) left.add(f);
      };
      await collect("#crew-steps");
      for (const k of ["plan", "send", "opened", "changes"]) { await page.click(`#crew-steps [data-cs="${k}"]`); await page.waitForSelector("#crew-steps .cs-pop"); await collect("#crew-steps"); }
      await shot(page, "4-thai", "#crew-steps");
      await page.click('#crew-steps [data-cs="send"]').catch(() => {});
      await page.evaluate((d) => CrewPlanner.openSend("b1", "send"), next);
      await page.waitForSelector("#modal-crew .cs-stack");
      await collect("#modal-crew");
      await shot(page, "5-thai-send", "#modal-crew");
      await page.click('#modal-crew [data-cs-do="pin"]');
      await page.waitForSelector("#modal-crew #crew-newpin");
      await collect("#modal-crew");
      await page.evaluate(() => CrewPlanner.openPreview("b1"));
      await page.waitForSelector("#modal-crew .cs-msg");
      await collect("#modal-crew");
      await page.evaluate(() => closeModal());
      await page.evaluate(() => openProfile(window.__demo.db.t("employees").find((e) => e.trigo_id === "T100").id));
      await page.waitForSelector("#modal-profile:not(.hidden) [data-crew-prof]");
      await page.waitForTimeout(400);
      await collect("#modal-profile .rp-facts, [data-crew-prof]");
      await page.evaluate(() => closeModal());
      await page.evaluate(async () => { openSettingsView("crew"); await new Promise((r) => setTimeout(r, 400)); });
      await collect("#settings-view .settings-pane[data-pane=crew]");
      await shot(page, "8-thai-settings-crew", "#settings-view");
      await page.evaluate(async () => { goSettingsTab("boards"); await new Promise((r) => setTimeout(r, 400)); });
      await collect("#settings-boards .sv-crew");
      await page.evaluate(() => closeSettingsView());
      await page.evaluate(() => { localStorage.setItem("manpower.lang", "en"); });
      assert.deepEqual([...left], [], "English left in Thai mode");
    });

    assert.deepEqual(errors, [], "page errors");
    await ctx.close();

    await step("on a phone the Sent tile shows the latest send, and a tap unfolds the timeline", async () => {
      const p = await open("?demo", { viewport: { width: 390, height: 844 } });
      await p.page.waitForSelector("#m-ready .cs-bar", { state: "attached" });
      await p.page.click('#m-ready [data-cs="send"]');
      await p.page.waitForSelector("#m-ready .cs-tiles");
      assert.equal(await p.page.locator("#m-ready .cs-tl li").count(), 1, "folded to the latest");
      await p.page.click('#m-ready [data-cs-do="timeline"]');
      await p.page.waitForFunction(() => document.querySelectorAll("#m-ready .cs-tl li").length >= 2);
      if (SHOTS) await p.page.locator("#m-ready").screenshot({ path: path.join(SHOTS, "7-phone-send.png") });
      await p.ctx.close();
    }).catch((e) => { throw e; });

    await step("on a short phone the open Send details scroll on their own, down to Board PIN above the Standby sheet", async () => {
      const p = await open("?demo", { viewport: { width: 390, height: 740 } });
      await p.page.waitForSelector("#m-ready .cs-bar", { state: "attached" });
      await p.page.click('#m-ready [data-cs="send"]');
      await p.page.waitForSelector("#m-ready .cs-tiles");
      await p.page.waitForTimeout(200);
      const sheetTop = await p.page.evaluate(() => Math.round(document.querySelector("#fp-drawer-handle").getBoundingClientRect().top));
      const box = await p.page.evaluate(() => { const m = document.querySelector("#m-ready"); return { h: m.clientHeight, sh: m.scrollHeight, bottom: Math.round(m.getBoundingClientRect().bottom) }; });
      assert.ok(box.sh > box.h, "the details are taller than the room, so the panel scrolls");
      assert.ok(box.bottom <= sheetTop, `the panel ends above the Standby sheet (${box.bottom} > ${sheetTop})`);
      await p.page.mouse.move(195, box.bottom - 40);
      await p.page.mouse.wheel(0, 2000);
      await p.page.waitForFunction(() => document.querySelector("#m-ready").scrollTop > 0);
      const pin = await p.page.evaluate(() => Math.round([...document.querySelectorAll("#m-ready .cs-tile")].pop().getBoundingClientRect().bottom));
      assert.ok(pin <= sheetTop, `Board PIN is on screen once scrolled (${pin} > ${sheetTop})`);
      assert.equal(await p.page.evaluate(() => scrollY), 0, "the page itself stays put");
      await p.ctx.close();
    });

    await step("Preview message shows the group message as it will be pasted, with Copy once the day is sent", async () => {
      const p = await open("?demo");
      await p.page.waitForSelector("#crew-steps");
      await p.page.click('#crew-steps [data-cs="send"]');
      await p.page.click('#crew-steps [data-cs-do="preview"]');
      await p.page.waitForSelector("#modal-crew:not(.hidden) .cs-msg");
      const want = await p.page.evaluate(() => CrewPlanner.groupMessage("b1", state.date, "first", {}));
      assert.equal(await p.page.locator("#modal-crew .cs-msg").innerText(), want, "the same text Copy message copies");
      assert.match(want, /Non-Rayong/);
      assert.match(want, /crew\.html\?demo/);
      assert.equal(await p.page.locator("#modal-crew #crew-preview-copy").count(), 1, "sent: Copy is offered");
      await shot(p.page, "9-preview-message", "#modal-crew");
      await p.page.evaluate(() => closeModal());
      // a day that has not been sent: the preview, but nothing to copy yet
      await p.page.evaluate(() => { const d = new Date(DemoSeed.NEXT + "T00:00:00"); d.setDate(d.getDate() + 7); state.date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; });
      assert.ok(!(await p.page.evaluate(() => (cloud.crewStatusOn("b1", state.date) || {}).sent)), "that day is not sent");
      await p.page.evaluate(() => CrewPlanner.openPreview("b1"));
      await p.page.waitForSelector("#modal-crew:not(.hidden) .cs-msg");
      assert.equal(await p.page.locator("#modal-crew #crew-preview-copy").count(), 0, "not sent: nothing to copy");
      assert.match(await p.page.locator("#modal-crew .cs-body").innerText(), /once this day is sent/);
      assert.deepEqual(p.errors, [], "page errors");
      await p.ctx.close();
    });

    await step("a Viewer sees the steps with no buttons", async () => {
      const v = await open("?demo&role=viewer");
      assert.equal(await v.page.locator("#crew-steps .cs-st").count(), 5);
      assert.equal(await v.page.locator("#crew-steps [data-cs-act]").count(), 0);
      // the notes and who read them, but no New note and no Edit
      await v.page.click('#crew-steps [data-cs="notes"]');
      await v.page.waitForSelector("#crew-steps .cs-pop .cn-item");
      assert.equal(await v.page.locator('#crew-steps [data-cn="new"], #crew-steps [data-cn="edit"]').count(), 0);
      await v.ctx.close();
    });
    console.log("all crew steps checks passed");
  } catch (e) {
    failed = true;
    if (!/^AssertionError|FAIL/.test(String(e && e.name))) console.log("FAIL - " + (e && e.stack || e).split("\n").slice(0, 4).join("\n   "));
  } finally {
    await browser.close();
    server.close();
    process.exit(failed ? 1 : 0);
  }
})();
