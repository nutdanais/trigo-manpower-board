/* Acceptance run for the required fields of a new mission (migration-2026-12-12) in the browser-only demo (/?demo): the real
   app against the in-memory sample database. Checks that
     - Settings -> Required fields lets the Admin make details required When opening (saved at once, with a count), and an
       Engineer and a Viewer have no such section,
     - the New mission form then shows a box for each ticked job detail (a Sub-system brings its System along), takes the
       "optional" off PPE and Remark when they are ticked, says what is missing, refuses a wrong customer code, and saves the
       job details on the new mission,
     - editing a mission never asks for them, and a copy of a mission starts with its values,
     - an Engineer is held to the same list, and
     - in Thai nothing is left in English, and a phone shows the Settings section without sideways scrolling.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/mission-required.e2e.js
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
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, ...opts });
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
  const NEWM = `BANGN.${yy}.0777`;
  const toSettings = async (page) => { await page.click("#btn-avatar"); await page.click("#btn-settings"); await page.waitForSelector("#settings-view:not(.hidden)"); };
  const tab = (page) => page.locator('#settings-tabs .settings-tab[data-tab="missionrequired"]');
  const box = (page, key) => page.locator(`#missionrequired-pane .rq-pick[data-key="${key}"][data-stage="open"]`);
  const lastToast = (page) => page.evaluate(() => { const t = [...document.querySelectorAll("#toast-stack .toast-msg")]; return t.length ? t[t.length - 1].textContent : ""; });
  const toMissions = async (page) => { await page.evaluate(() => { if (state.settingsOpen) closeSettingsView(); D().activeBoardId = MISSIONS_ID; return refreshAndRender(); }); await page.locator("#missions-panel:not(.hidden)").waitFor(); };
  const newMissionForm = async (page) => {
    await toMissions(page);
    await page.click("#btn-add-mission-list");
    await page.locator("#modal-mission:not(.hidden)").waitFor();
    await page.selectOption("#mission-board", { index: 0 });
    const host = await page.evaluate(() => D().hosts[0].name);
    const eng = await page.evaluate(() => engineerLabelFor(D().engineers[0].id));
    await page.fill("#form-mission [name=number]", NEWM);
    await page.fill("#form-mission [name=host]", host);
    await page.fill("#form-mission [name=customer]", "Cust Fresh");
    await page.fill("#form-mission [name=engineer]", eng);
  };
  const save = async (page) => { await page.click("#form-mission button[type=submit]"); await page.waitForTimeout(250); };
  const group = (page) => page.locator("#mission-jd-group");
  const missionOf = (page, n) => page.evaluate(async (num) => {
    const b = document.querySelector("#mission-board").value;
    await cloud.ensurePlanLoaded(b, state.date);
    const m = ((cloud.data.plans[b] || {})[state.date] || { missions: [] }).missions.find((x) => x.number === num);
    return m ? { id: m.id, ppe: m.ppe } : null;
  }, n);
  let failed = false;
  try {
    // one page for the Admin steps: the ticks are kept in this page's sample database
    const admin = await open("?demo");
    const A = admin.page;

    await step("Settings → Required fields: the Admin ticks fields, each saved at once, with a count; nothing is ticked to begin with", async () => {
      await toSettings(A);
      await tab(A).waitFor();
      await tab(A).click();
      // three choices per field (migration-2026-12-21): Optional, When opening, Within 7 days; the demo starts with four Within
      assert.equal(await A.locator("#missionrequired-pane .rq-row3").count(), 19, "2 on the form, 13 job details and 4 rates and fee");
      assert.equal(await A.locator('#missionrequired-pane .rq-pick[data-stage="open"][aria-pressed="true"]').count(), 0, "nothing is required when opening to begin with");
      assert.equal(await A.locator('#missionrequired-pane .rq-pick[data-stage="later"][aria-pressed="true"]').count(), 4, "the demo's four Within fields");
      assert.deepEqual(await A.locator("#missionrequired-pane .rq-of").allInnerTexts(), ["0 when opening · 0 within", "0 when opening · 2 within", "0 when opening · 2 within"], "each card counts what it requires");
      assert.equal(await A.locator('#missionrequired-pane .rq-pick[data-key="customerRates"][data-stage="open"]').isDisabled(), true, "a rate cannot be asked when opening");
      for (const k of ["ppe", "customerCode", "subSystem", "operation", "breakpoint"]) await box(A, k).click();
      await A.waitForFunction(() => cloud.requiredFields().length === 5);
      assert.deepEqual((await A.evaluate(() => cloud.requiredFields())).sort(), ["breakpoint", "customerCode", "operation", "ppe", "subSystem"]);
      assert.match(await A.locator("#missionrequired-pane .settings-count").innerText(), /^5 when opening · 4 within 7 days$/, "the count");
      assert.equal(await A.locator(`#settings-tabs .settings-tab[data-tab="missionrequired"] .st-n`).innerText(), "9", "and the rail");
      assert.equal(await box(A, "ppe").getAttribute("aria-pressed"), "true");
      assert.deepEqual(await A.locator("#missionrequired-pane .rq-of").allInnerTexts(), ["1 when opening · 0 within", "4 when opening · 2 within", "0 when opening · 2 within"]);
      await A.locator('#missionrequired-pane .rq-pick[data-key="breakpoint"][data-stage=""]').click();
      await A.waitForFunction(() => cloud.requiredFields().length === 4);
      assert.equal(await A.evaluate(() => cloud.isRequiredField("breakpoint")), false, "made optional again");
      assert.equal((await A.evaluate(() => svHomeMeta("missionrequired"))).sub, "4 when opening · 4 within 7 days", "the section's line on the Settings home");
    });

    await step("an Engineer and a Viewer have no Required fields section", async () => {
      for (const role of ["engineer", "viewer"]) {
        const o = await open("?demo&role=" + role);
        await toSettings(o.page).catch(() => {});
        assert.equal(await tab(o.page).isVisible().catch(() => false), false, role + " has no Required fields section");
        assert.deepEqual(o.errors, []);
        await o.ctx.close();
      }
    });

    await step("the New mission form asks for the ticked details: boxes for the job details, a star on PPE, and what is missing is named", async () => {
      await newMissionForm(A);
      assert.equal(await group(A).isVisible(), true, "the Job details group is there");
      const labels = (await A.locator("#mission-jd-fields .jd-lbl").allInnerTexts()).map((t) => t.replace(/\s*\*\s*$/, "").trim());
      assert.deepEqual(labels, ["Customer code", "System", "Sub-system", "Type of operation"], "a Sub-system brings its System along");
      assert.deepEqual(await A.locator("#mission-jd-fields .jd-lbl").evaluateAll((els) => els.map((e) => !!e.querySelector(".req"))), [true, false, true, true], "starred: all but the System, which is only there to choose a Sub-system from")
      assert.equal(await A.locator('[data-req="ppe"]').isVisible(), true, "PPE has a star");
      assert.equal(await A.locator('label:has([name=ppe]) .opt').isVisible(), false, "and is not optional any more");
      assert.equal(await A.locator('[data-req="remark"]').isVisible(), false, "Remark is still optional");
      await save(A);
      assert.match(await lastToast(A), /PPE \(required equipment\) is required\./);
      assert.equal(await A.locator("#modal-mission").isVisible(), true, "the form stays open");
      await A.fill("#form-mission [name=ppe]", "Helmet");
      await save(A);
      assert.match(await lastToast(A), /Customer code is required\./);
      await A.fill("#mission-jd-fields input[maxlength='10']", "12345");
      await save(A);
      assert.match(await A.locator("#mission-jd-fields .jd-err").first().innerText(), /6 digits/, "a wrong code is said on the box");
      await A.fill("#mission-jd-fields input[maxlength='10']", "123456");
      await save(A);
      assert.match(await lastToast(A), /Sub-system is required\./, "the next thing missing: " + await lastToast(A));
    });

    await step("a complete form saves the mission and its job details; the register has them", async () => {
      const sel = A.locator("#mission-jd-fields select");
      assert.equal(await sel.count(), 3, "System, Sub-system, Type of operation");
      const sys = await A.evaluate(() => cloud.missionListValues("system").find((s) => cloud.missionListValues("subsystem", { parent: s }).length));
      await sel.nth(0).selectOption(sys);
      const sub = await A.evaluate((s) => cloud.missionListValues("subsystem", { parent: s })[0], sys);
      await sel.nth(1).selectOption(sub);
      await save(A);
      assert.match(await lastToast(A), /Type of operation is required\./);
      const op = await A.evaluate(() => cloud.missionListValues("operation")[0]);
      await sel.nth(2).selectOption(op);
      await save(A);
      await A.waitForFunction(() => document.querySelector("#modal-mission").classList.contains("hidden"));
      await A.waitForFunction((n) => (D().register || []).some((r) => r.number === n && r.customerCode === "123456"), NEWM);
      const r = await A.evaluate((n) => { const x = D().register.find((y) => y.number === n); return { code: x.customerCode, system: x.system, sub: x.subSystem, op: x.operation }; }, NEWM);
      assert.deepEqual(r, { code: "123456", system: sys, sub, op });
      assert.equal((await missionOf(A, NEWM)).ppe, "Helmet", "the mission has its PPE");
    });

    await step("editing a mission never asks for them, and a copy of a mission starts with its values", async () => {
      const id = (await missionOf(A, NEWM) || {}).id;
      assert.ok(id, "the new mission is on a board");
      {
        await A.evaluate((i) => openMissionModal(i, { edit: true }), id);
        await A.locator("#modal-mission:not(.hidden)").waitFor();
        assert.equal(await group(A).isVisible(), false, "no Job details group on an edit");
        assert.equal(await A.locator('[data-req="ppe"]').isVisible(), false, "and PPE is optional again");
        await A.evaluate(() => closeModal());
      }
      // a copy: the details of the source are in the boxes
      await A.evaluate((n) => { const reg = D().register.find((x) => x.number === n); openMissionModal(null, { number: n, from: { number: n, shift: reg.shift } }); }, NEWM);
      await A.locator("#modal-mission:not(.hidden)").waitFor();
      assert.equal(await A.locator("#mission-jd-fields input[maxlength='10']").inputValue(), "123456", "the customer code is copied");
      await A.evaluate(() => closeModal());
    });

    await step("an Engineer is held to the same list", async () => {
      const o = await open("?demo&role=engineer");
      await o.page.evaluate(() => { cloud.data.missionRequired = ["customerCode", "ppe"]; });
      await newMissionForm(o.page);
      assert.equal(await group(o.page).isVisible(), true);
      await save(o.page);
      assert.match(await lastToast(o.page), /PPE \(required equipment\) is required\./);
      await o.page.fill("#form-mission [name=ppe]", "Gloves");
      await save(o.page);
      assert.match(await lastToast(o.page), /Customer code is required\./);
      await o.page.fill("#mission-jd-fields input[maxlength='10']", "P123456789");
      await save(o.page);
      await o.page.waitForFunction(() => document.querySelector("#modal-mission").classList.contains("hidden"));
      assert.equal(await o.page.evaluate((n) => D().register.find((r) => r.number === n).customerCode, NEWM), "P123456789");
      assert.deepEqual(o.errors, []);
      await o.ctx.close();
    });

    await step("in Thai, the Required fields section and the form's job details leave no English behind", async () => {
      await A.evaluate(() => I18N.setLang("th"));
      const english = (txt) => (txt.replace(/BANGN\.[0-9.]+|Board (One|Two)|Cust [A-Za-z ]+|PPE|TH|Breakpoint|TRIGO|undefined|null/g, "").match(/[A-Za-z]{2,}/g) || []);
      const shownIn = (sel) => A.evaluate((q) => {
        const el = document.querySelector(q).cloneNode(true);
        el.querySelectorAll("[data-no-i18n]").forEach((x) => x.remove());
        const attrs = [...el.querySelectorAll("[title],[aria-label],[placeholder]")].map((x) => [x.title, x.getAttribute("aria-label"), x.placeholder].join(" "));
        return el.textContent.replace(/\s+/g, " ") + "\n" + attrs.join("\n");
      }, sel);
      await toSettings(A);
      await tab(A).click();
      await A.waitForTimeout(300);
      const pane = await shownIn("#missionrequired-pane");
      if (english(pane).length) console.log(pane);
      assert.deepEqual(english(pane), [], "the section");
      await A.evaluate(() => closeSettingsView());
      await A.evaluate(() => I18N.setLang("en"));
      await newMissionForm(A);
      await A.evaluate(() => I18N.setLang("th"));
      await save(A);
      const thToast = await lastToast(A);
      assert.doesNotMatch(thToast, /is required/, "the toast is in Thai: " + thToast);
      await A.waitForTimeout(300);
      const form = await shownIn("#mission-jd-group");
      if (english(form).length) console.log(form);
      assert.deepEqual(english(form), [], "the Job details group of the form");
      await A.evaluate(() => closeModal());
      await A.evaluate(() => I18N.setLang("en"));
      assert.deepEqual(admin.errors, []);
    });

    await step("a phone shows the Required fields section without sideways scrolling", async () => {
      const o = await open("?demo", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      await o.page.evaluate(() => openSettingsView("missionrequired"));
      await o.page.locator("#missionrequired-pane .rq-pick").first().waitFor();
      const wide = await o.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1 || document.querySelector("#missionrequired-pane").scrollWidth > document.querySelector("#missionrequired-pane").clientWidth + 1);
      assert.equal(wide, false, "no horizontal scroll");
      assert.deepEqual(o.errors, []);
      await o.ctx.close();
    });

    await admin.ctx.close();
    console.log("ALL MISSION-REQUIRED CHECKS PASSED");
  } catch (e) {
    failed = true;
  } finally {
    await browser.close();
    server.close();
  }
  if (failed) process.exit(1);
})();
