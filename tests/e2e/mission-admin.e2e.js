/* Acceptance run for the mission admin and invoicing details (migration-2026-12-10) in the browser-only demo (/?demo): the real
   app against the in-memory sample database. Checks that
     - a mission's Admin & invoicing tab shows the sample status, invoicing, rates and notes,
     - an Engineer sees only the management fee and the transport there (the right "Mission fee and transport" is View for an Engineer
       to begin with), cannot change them, and is sent no rates or notes; a Viewer has no such tab,
     - Edit saves the plain fields and the rates (rate rows with their currency and unit) for every row of the mission,
     - Rate/Piece is asked for only when the invoicing type is Piece price, and a wrong amount is refused,
     - notes are added and deleted, oldest first,
     - Settings → Mission lists has the Invoice timing, Management fee and Rate profile lists,
     - in Thai the tab and its groups are Thai, and a phone does not scroll sideways.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/mission-admin.e2e.js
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
  const openMission = async (page, number) => { await page.evaluate((n) => openMissionFromList(D().register.find((r) => r.number === n)), number); await page.locator("#modal-mission:not(.hidden)").waitFor(); };
  const adminPane = (page) => page.locator('#mission-detail .rp-pane[data-pane="admin"]');
  let failed = false;
  try {
    await step("the Admin & invoicing tab shows the sample status, invoicing, rates and notes", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await openMission(page, `BANGN.${yy}.0090`);
      await page.locator("#modal-mission .rp-tab", { hasText: "Admin & invoicing" }).click();
      const text = await adminPane(page).innerText();
      assert.match(text, /IN USED/, "DATA ENTRY");
      assert.match(text, /MO signed, PO to follow/, "MO status");
      assert.match(text, /QT/, "a document sent to finance");
      assert.match(text, /Hourly/, "invoicing type");
      assert.match(text, /Inspector\s+210 THB per hour/, "a customer rate with its currency and unit");
      assert.match(text, /Fee A/, "management fee");
      assert.match(text, /Taxi 300/, "transport");
      assert.match(text, /Invoice for November sent/, "the note");
      assert.doesNotMatch(text, /Rate\/Piece/, "Rate/Piece is not asked for an hourly mission");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("an Engineer sees only the fee and the transport, and cannot change them; a Viewer has no tab", async () => {
      {
        const { ctx, page, errors } = await open("?demo&role=engineer");
        await toMissions(page);
        await openMission(page, `BANGN.${yy}.0090`);
        await page.locator("#modal-mission .rp-tab", { hasText: "Admin & invoicing" }).click();
        const text = await adminPane(page).innerText();
        assert.match(text, /Fee A/, "the management fee is shown");
        assert.match(text, /Taxi 300/, "the transport is shown");
        assert.doesNotMatch(text, /Inspector|210 THB|Hourly|IN USED|Invoice for November/, "no rates, invoicing details or notes");
        assert.equal(await adminPane(page).getByRole("button", { name: "Edit" }).count(), 0, "View only: no Edit button");
        const sent = await page.evaluate(() => [Object.keys(cloud.data.missionRates || {}).length, (cloud.data.missionNotes || []).length, Object.keys(cloud.data.missionFees || {}).length > 0]);
        assert.deepEqual(sent, [0, 0, true], "the rates and notes were not sent; the fees were");
        assert.deepEqual(errors, []);
        await ctx.close();
      }
      {
        const { ctx, page, errors } = await open("?demo&role=viewer");
        await toMissions(page);
        await openMission(page, `BANGN.${yy}.0090`);
        assert.equal(await page.locator("#modal-mission .rp-tab", { hasText: "Admin & invoicing" }).count(), 0, "viewer: no tab");
        const sent = await page.evaluate(() => [Object.keys(cloud.data.missionRates || {}).length, (cloud.data.missionNotes || []).length, Object.keys(cloud.data.missionFees || {}).length]);
        assert.deepEqual(sent, [0, 0, 0], "viewer: nothing was sent");
        assert.deepEqual(errors, []);
        await ctx.close();
      }
    });

    await step("Edit saves the plain fields and the rates for every row of the mission; Rate/Piece follows the invoicing type", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await openMission(page, `AMATA.${yy}.0020`);
      await page.locator("#modal-mission .rp-tab", { hasText: "Admin & invoicing" }).click();
      const pane = adminPane(page);
      assert.match(await pane.innerText(), /Rate\/Piece/, "Piece price: Rate/Piece is shown");
      assert.match(await pane.innerText(), /82111-0K020\s+1\.8 THB per piece/);
      await pane.getByRole("button", { name: "Edit" }).click();
      // a wrong amount is refused, with the box marked
      await page.locator("#ad-cr .jd-row [data-k=label]").first().fill("Inspector");
      await page.locator("#ad-cr .jd-row [data-k=amount]").first().fill("abc");
      await page.getByRole("button", { name: "Save" }).click();
      assert.match(await page.locator("#ad-cr-err").innerText(), /number/);
      await page.locator("#ad-cr .jd-row [data-k=amount]").first().fill("225");
      await page.locator("#ad-cr .jd-row [data-k=currency]").first().selectOption("USD");
      await page.locator("#ad-cr .jd-row [data-k=unit]").first().selectOption("day");
      await page.selectOption("#ad-de", "UNUSED");
      await page.fill("#ad-mo", "PO received");
      await page.locator(".ad-doc[value=PO]").check();
      await page.fill("#ad-fr", "sent by mail");
      await page.fill("#ad-mf", "Fee B: 2,200 THB / day");
      // Rate/Piece goes away when the type is not Piece price
      await page.selectOption("#ad-it", "Hourly");
      assert.equal(await page.locator("#ad-pr-box").isVisible(), false, "Rate/Piece hidden for an hourly mission");
      await page.selectOption("#ad-it", "Piece price");
      assert.equal(await page.locator("#ad-pr-box").isVisible(), true, "Rate/Piece shown for Piece price");
      await page.getByRole("button", { name: "Save" }).click();
      await adminPane(page).locator(".rp-group").first().waitFor();
      const saved = await page.evaluate((n) => {
        const rows = cloud.data.register.filter((r) => r.number === n);
        return rows.map((r) => [r.dataEntry, r.moStatus, r.financeDocs.join("|"), r.financeRemark, r.invoicingType, (cloud.data.missionFees[r.id] || {}).managementFee,
          JSON.stringify((cloud.data.missionRates[r.id] || {}).customerRates)]);
      }, `AMATA.${yy}.0020`);
      assert.ok(saved.length >= 1);
      for (const s of saved) assert.deepEqual(s, ["UNUSED", "PO received", "PO", "sent by mail", "Piece price", "Fee B: 2,200 THB / day",
        JSON.stringify([{ label: "Inspector", amount: 225, currency: "USD", unit: "day" }])], "every row of the mission has them");
      assert.match(await adminPane(page).innerText(), /Inspector\s+225 USD per day/);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("a role with the fee right only edits the fee and the transport, in a form of their own", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      // the Admin without Mission admin and rates (the screen reads the role's rights; the saving is checked in the SQL and cloud tests)
      await page.evaluate(() => { D().perms.admin.missioncommercial = "none"; });
      await openMission(page, `AMATA.${yy}.0020`);
      await page.locator("#modal-mission .rp-tab", { hasText: "Admin & invoicing" }).click();
      const pane = adminPane(page);
      assert.doesNotMatch(await pane.innerText(), /82111-0K020|Piece price|Hourly/, "only the fee part is shown");
      await pane.getByRole("button", { name: "Edit" }).click();
      assert.equal(await page.locator("#ad-mf").count(), 1, "the fee box is in the form");
      assert.equal(await page.locator("#ad-it, #ad-cr, #ad-de").count(), 0, "the paperwork and the rates are not");
      await page.fill("#ad-mf", "Fee C: 1,800 THB / day");
      await page.fill("#ad-tr", "Taxi 400 THB per trip");
      await page.getByRole("button", { name: "Save" }).click();
      await page.waitForFunction(() => cloud.missionMoneyFor(`AMATA.${new Date().getFullYear().toString().slice(2)}.0020`).transport === "Taxi 400 THB per trip");
      assert.match(await adminPane(page).innerText(), /Fee C: 1,800 THB \/ day/);
      const rates = await page.evaluate(() => JSON.stringify(Object.values(cloud.data.missionRates)));
      assert.match(rates, /82111-0K020/, "the rates were left as they were");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("notes are added oldest first and deleted", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await openMission(page, `BANGN.${yy}.0090`);
      await page.locator("#modal-mission .rp-tab", { hasText: "Admin & invoicing" }).click();
      await page.fill("#ad-note-text", "Second invoice sent 5 Dec");
      await page.click("#btn-ad-note");
      await page.locator(".ad-note-list li", { hasText: "Second invoice" }).waitFor();
      const notes = await page.locator(".ad-note-body").allInnerTexts();
      assert.deepEqual(notes.map((n) => n.slice(0, 7)), ["Invoice", "Second "], "oldest first");
      await page.locator(".ad-note-list li", { hasText: "Second invoice" }).locator(".ad-note-x").click();
      await page.waitForFunction(() => !document.body.innerText.includes("Second invoice sent"));
      assert.equal(await page.locator(".ad-note-list li").count(), 1);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("Settings → Mission lists has Invoice timing, Management fee and Rate profile, and a typed value is offered in the editor", async () => {
      const { ctx, page, errors } = await open("?demo");
      await page.click("#btn-avatar"); await page.click("#btn-settings"); await page.waitForSelector("#settings-view:not(.hidden)");
      await page.locator('#settings-tabs .settings-tab[data-tab="missionlists"]').click();
      const card = (kind) => page.locator(`#missionlists-pane .ml-card[data-kind="${kind}"]`);
      for (const kind of ["invoice_timing", "management_fee", "rate_profile"]) assert.equal(await page.locator(`#missionlists-pane .ml-tab[data-kind="${kind}"]`).count(), 1, kind + " list");
      await page.locator('#missionlists-pane .ml-tab[data-kind="rate_profile"]').click();
      await card("rate_profile").locator(".ml-new").fill("Night shift inspector");
      await card("rate_profile").locator(".ml-add").click();
      await page.waitForFunction(() => cloud.missionListValues("rate_profile").includes("Night shift inspector"));
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("in Thai the tab and its groups are Thai, and the typed values stay as typed", async () => {
      const { ctx, page, errors } = await open("?demo");
      await page.evaluate(() => I18N.setLang("th"));
      await toMissions(page);
      await openMission(page, `BANGN.${yy}.0090`);
      await page.locator("#modal-mission .rp-tab", { hasText: "งานธุรการและการออกใบแจ้งหนี้" }).click();
      const text = await adminPane(page).innerText();
      assert.match(text, /อัตราค่าบริการ/, "the Rates group");
      assert.match(text, /ประเภทการออกใบแจ้งหนี้/, "Invoicing type");
      assert.match(text, /Hourly/, "the invoicing type is data");
      assert.match(text, /Inspector/, "a rate's label is data");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("a phone shows the Admin & invoicing editor without sideways scrolling", async () => {
      const { ctx, page, errors } = await open("?demo", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      await toMissions(page);
      await openMission(page, `AMATA.${yy}.0020`);
      await page.locator("#modal-mission .rp-tab", { hasText: "Admin & invoicing" }).click();
      await adminPane(page).getByRole("button", { name: "Edit" }).click();
      const wide = await page.evaluate(() => { const f = document.querySelector(".jd-form"); return f.scrollWidth > f.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth + 1; });
      assert.equal(wide, false, "no horizontal scroll");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    console.log("ALL MISSION-ADMIN CHECKS PASSED");
  } catch (e) {
    failed = true;
  } finally {
    await browser.close();
    server.close();
  }
  if (failed) process.exit(1);
})();
