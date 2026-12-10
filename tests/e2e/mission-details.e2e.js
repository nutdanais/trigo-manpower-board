/* Acceptance run for the mission job details (migration-2026-12-09) in the browser-only demo (/?demo): the real app against
   the in-memory sample database. Checks that
     - the Missions tab offers Customer code, Part numbers and Type of operation as optional columns and the search reads the details,
     - a mission's Job details tab shows them, refuses a wrong customer code, and saves for every row of the mission,
     - Settings → Mission lists adds, pastes, switches off, renames and deletes (twice to confirm), and a Viewer does not see it,
     - the editor does not scroll sideways on a phone.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/mission-details.e2e.js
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
      const file = path.join(ROOT, url === "/" ? "index.html" : url);   // config.js is deliberately not served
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
  const yy = String(new Date().getFullYear()).slice(2);
  const toMissions = async (page) => { await page.evaluate(() => { D().activeBoardId = MISSIONS_ID; return refreshAndRender(); }); await page.locator("#missions-panel:not(.hidden)").waitFor(); };
  let failed = false;
  try {
    await step("the Missions tab offers Customer code, Part numbers and Type of operation as columns, and shows the sample details", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.selectOption("#missions-status", "closed");
      await page.click("#btn-missions-cols");
      const labels = await page.locator("#missions-cols-pop .ms-opt span").allInnerTexts();
      for (const l of ["Customer code", "Part numbers", "Type of operation"]) assert.ok(labels.includes(l), l + " is a column");
      for (const l of ["Customer code", "Part numbers", "Type of operation"]) await page.locator("#missions-cols-pop .ms-opt", { hasText: l }).locator("input").check();
      const row = page.locator("#missions-body tr", { hasText: `BANGN.${yy}.0090` });
      assert.match(await row.innerText(), /100234/, "customer code");
      assert.match(await row.innerText(), /73210-0K010/, "first part number");
      assert.match(await row.innerText(), /Sort/, "type of operation");
      // the search finds a mission by what is in its details
      await page.fill("#missions-search", "buckle");
      assert.equal(await page.locator("#missions-body tr").count(), 1, "searching a part name finds it");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("a mission's Job details tab shows the details, and Edit saves them for the whole mission", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.evaluate((n) => openMissionFromList(D().register.find((r) => r.number === n)), `AMATA.${yy}.0020`);
      await page.locator("#modal-mission:not(.hidden) .rp-tab", { hasText: "Job details" }).click();
      const pane = page.locator('#mission-detail .rp-pane[data-pane="job"]');
      assert.match(await pane.innerText(), /P000012345/, "customer code");
      assert.match(await pane.innerText(), /82111-0K021/, "second part");
      assert.match(await pane.innerText(), /Cylinder|Wiring harness/, "sub-system");
      assert.match(await pane.innerText(), /TBC/, "breakpoint is to be confirmed");
      await pane.getByRole("button", { name: "Edit" }).click();
      // a wrong code and a wrong pace are refused, with the boxes marked
      await page.fill("#jd-code", "12345");
      await page.getByRole("button", { name: "Save" }).click();
      assert.match(await page.locator("#jd-code-err").innerText(), /6 digits/);
      await page.fill("#jd-code", "100999");
      await page.fill("#jd-presc", "Nattaya K.");
      await page.selectOption("#jd-wi", "Uploaded");
      await page.getByRole("button", { name: "Save" }).click();
      await page.locator('#mission-detail .rp-pane[data-pane="job"] .rp-rows, #mission-detail .rp-pane[data-pane="job"] .rp-group').first().waitFor();
      const saved = await page.evaluate((n) => cloud.data.register.filter((r) => r.number === n).map((r) => [r.customerCode, r.prescriber, r.wiStatus]), `AMATA.${yy}.0020`);
      assert.ok(saved.length >= 1);
      for (const s of saved) assert.deepEqual(s, ["100999", "Nattaya K.", "Uploaded"], "every row of the mission has them");
      assert.match(await page.locator('#mission-detail .rp-pane[data-pane="job"]').innerText(), /100999/);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("Settings → Mission lists: add, paste, switch off, rename and a two-step delete; a Viewer has no such section", async () => {
      const { ctx, page, errors } = await open("?demo");
      await page.click("#btn-avatar"); await page.click("#btn-settings"); await page.waitForSelector("#settings-view:not(.hidden)");
      await page.locator('#settings-tabs .settings-tab[data-tab="missionlists"]').click();
      // one list at a time: card() picks its tab first (the tabs carry every list's count)
      const tabOf = (kind) => page.locator(`#missionlists-pane .ml-tab[data-kind="${kind}"]`);
      const card = (kind) => page.locator(`#missionlists-pane .ml-card[data-kind="${kind}"]`);
      const show = async (kind) => { if (!(await card(kind).count())) { await tabOf(kind).click(); await card(kind).waitFor(); } };
      const item = (kind, value) => card(kind).locator(".ml-item").filter({ has: page.locator(".ml-name", { hasText: new RegExp(`^${value}$`) }) });
      assert.equal(await page.locator("#missionlists-pane .ml-card").count(), 1, "one list on screen");
      assert.match(await tabOf("subsystem").innerText(), /Sub-systems\s*11/, "a tab names its list and its count");
      await show("system");
      assert.ok(await item("system", "Engine").count(), "the sample systems are there");
      assert.equal(await card("system").locator(".ml-del").count(), 0, "no Delete until a row is opened");
      await card("system").locator(".ml-new").fill("Hydraulics");
      await card("system").locator(".ml-add").click();
      await item("system", "Hydraulics").waitFor();
      // a sub-system needs its System
      await show("subsystem");
      await card("subsystem").locator(".ml-new").fill("Pump");
      await card("subsystem").locator(".ml-add").click();
      assert.equal(await item("subsystem", "Pump").count(), 0, "no system picked, nothing added");
      await card("subsystem").locator(".ml-parent-pick").selectOption("Hydraulics");
      await card("subsystem").locator(".ml-add").click();
      await item("subsystem", "Pump").waitFor();
      // paste a list: System > Sub-system, one per line, a new System comes with it
      await card("subsystem").locator(".ml-paste-open").click();
      await card("subsystem").locator(".ml-paste-text").fill("Cooling > Radiator\nCooling > Fan\nHydraulics > Pump");
      await card("subsystem").locator(".ml-paste-add").click();
      await item("subsystem", "Fan").waitFor();
      assert.equal(await item("subsystem", "Pump").count(), 1, "Pump is not added twice");
      await show("system");
      await item("system", "Cooling").waitFor();
      // switch off: no longer offered, greyed, one tap on its switch
      await item("system", "Hydraulics").locator(".ml-act").uncheck();
      await card("system").locator(".ml-item.ml-off").waitFor();
      assert.equal(await page.evaluate(() => cloud.missionListValues("system").includes("Hydraulics")), false, "no longer offered");
      // rename: the row opens in place, Save writes it
      await item("system", "Cooling").locator(".ml-row").first().click();
      await card("system").locator(".ml-open .ml-val").fill("Cooling system");
      await card("system").locator(".ml-open .ml-save").click();
      await page.waitForFunction(() => cloud.data.missionLists.some((l) => l.value === "Cooling system"));
      await item("system", "Cooling system").waitFor();
      assert.equal(await card("system").locator(".ml-open").count(), 0, "the row closes after Save");
      // Cancel leaves it as it was
      await item("system", "Cooling system").locator(".ml-row").first().click();
      await card("system").locator(".ml-open .ml-val").fill("Something else");
      await card("system").locator(".ml-open .ml-cancel").click();
      assert.equal(await page.evaluate(() => cloud.data.missionLists.some((l) => l.value === "Something else")), false);
      // delete asks twice
      await item("system", "Hydraulics").locator(".ml-row").first().click();
      const del = card("system").locator(".ml-open .ml-del");
      await del.click();
      assert.match(await del.innerText(), /Really delete/);
      await del.click();
      await page.waitForFunction(() => !cloud.data.missionLists.some((l) => l.kind === "system" && l.value === "Hydraulics"));
      assert.deepEqual(errors, []);
      await ctx.close();
      const v = await open("?demo&role=viewer");
      await v.page.click("#btn-avatar"); await v.page.click("#btn-settings"); await v.page.waitForSelector("#settings-view:not(.hidden)");
      assert.equal(await v.page.locator('#settings-tabs .settings-tab[data-tab="missionlists"]').isVisible(), false, "a Viewer cannot change the lists");
      await v.ctx.close();
    });

    await step("in Thai the tab, the groups and the Work Instruction words are Thai, and the typed values stay as typed", async () => {
      const { ctx, page, errors } = await open("?demo");
      await page.evaluate(() => I18N.setLang("th"));
      await toMissions(page);
      await page.evaluate((n) => openMissionFromList(D().register.find((r) => r.number === n)), `AMATA.${yy}.0020`);
      await page.locator("#modal-mission:not(.hidden) .rp-tab", { hasText: "รายละเอียดงาน" }).click();
      const pane = page.locator('#mission-detail .rp-pane[data-pane="job"]');
      const text = await pane.innerText();
      assert.match(text, /รหัสลูกค้า/, "Customer code");
      assert.match(text, /หมายเลขชิ้นส่วน/, "Part numbers");
      assert.match(text, /รอดำเนินการ/, "Work Instruction: Waiting, not the approval word");
      assert.doesNotMatch(text, /รออนุมัติ/);
      assert.match(text, /P000012345/, "the code is data");
      assert.match(text, /Cable assembly/, "part names are data");
      await page.evaluate(() => closeModal());
      await page.click("#btn-avatar"); await page.click("#btn-settings"); await page.waitForSelector("#settings-view:not(.hidden)");
      await page.locator('#settings-tabs .settings-tab[data-tab="missionlists"]').click();
      assert.match(await page.locator("#missionlists-pane").innerText(), /ระบบย่อย/);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("a phone shows the Job details tab without sideways scrolling", async () => {
      const { ctx, page, errors } = await open("?demo", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      await toMissions(page);
      await page.evaluate((n) => openMissionFromList(D().register.find((r) => r.number === n)), `AMATA.${yy}.0020`);
      await page.locator("#modal-mission:not(.hidden) .rp-tab", { hasText: "Job details" }).click();
      await page.locator('#mission-detail .rp-pane[data-pane="job"]').getByRole("button", { name: "Edit" }).click();
      const wide = await page.evaluate(() => { const f = document.querySelector(".jd-form"); return f.scrollWidth > f.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth + 1; });
      assert.equal(wide, false, "no horizontal scroll");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    console.log("ALL MISSION-DETAILS CHECKS PASSED");
  } catch (e) {
    failed = true;
  } finally {
    await browser.close();
    server.close();
  }
  if (failed) process.exit(1);
})();
