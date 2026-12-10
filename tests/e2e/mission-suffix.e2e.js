/* Acceptance run for the monthly suffix (migration-2026-12-11) in the browser-only demo (/?demo): the real app against the
   in-memory sample database. Checks that
     - a mission's Suffix tab lists its periods with the full number (BANGN.26.0007.AC), and the Admin team can change the plan and
       tick "Created in Etraq" while an Engineer and a Viewer only read,
     - the Monthly suffix screen (Missions tab, Admin team only) lists the open missions with the next suffix worked out, starts the
       suffixes in one go, closes a mission marked "Close at month end", and takes a first suffix typed from Etraq,
     - "New suffix now" starts the next suffix in the middle of a month, with its reason,
     - the Missions list has the Suffix and the Continue / Close columns, the board still shows the yearly number only,
     - a phone shows the screen without sideways scrolling.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/mission-suffix.e2e.js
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
  const openSuffixScreen = async (page) => {
    await page.locator("#btn-missions-suffix:not(.hidden)").waitFor();
    await page.click("#btn-missions-suffix");
    await page.locator("#modal-suffix:not(.hidden)").waitFor();
  };
  const row = (page, number) => page.locator(`#suffix-body tr[data-number="${number}"]`);
  try {
    await step("a mission's Suffix tab lists its periods; the Admin team changes the plan and the Etraq tick", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await openMission(page, `AMATA.${yy}.0020`);
      await page.locator("#modal-mission .rp-tab", { hasText: "Suffix" }).click();
      const pane = page.locator('#mission-detail .rp-pane[data-pane="suffix"]');
      const text = await pane.innerText();
      for (const s of ["AA", "AB", "AC"]) assert.match(text, new RegExp(`AMATA\\.${yy}\\.0020\\.${s}`), "the full number with " + s);
      assert.equal(await pane.locator("tr.sx-now").count(), 1, "one suffix is in force");
      await pane.locator(".sx-plan").selectOption("close");
      await page.waitForFunction((n) => cloud.currentSuffix(n).plan === "close", `AMATA.${yy}.0020`);
      const before = await page.evaluate(() => cloud.data.missionSuffixes.filter((x) => !x.etraqCreated).length);
      await pane.locator(".sx-etraq").first().uncheck();
      await page.waitForFunction((b) => cloud.data.missionSuffixes.filter((x) => !x.etraqCreated).length === b + 1, before);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("an Engineer and a Viewer read the Suffix tab but cannot change it, and have no Monthly suffix button", async () => {
      for (const role of ["engineer", "viewer"]) {
        const { ctx, page, errors } = await open("?demo&role=" + role);
        await toMissions(page);
        assert.equal(await page.locator("#btn-missions-suffix:not(.hidden)").count(), 0, role + ": no Monthly suffix button");
        await openMission(page, `AMATA.${yy}.0020`);
        await page.locator("#modal-mission .rp-tab", { hasText: "Suffix" }).click();
        const pane = page.locator('#mission-detail .rp-pane[data-pane="suffix"]');
        assert.match(await pane.innerText(), new RegExp(`AMATA\\.${yy}\\.0020\\.AC`));
        assert.equal(await pane.locator(".sx-plan, .sx-etraq, #btn-sx-new").count(), 0, role + ": nothing to change");
        assert.deepEqual(errors, []);
        await ctx.close();
      }
    });

    await step("the Monthly suffix screen works out the next suffix and starts them in one go", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await openSuffixScreen(page);
      const due = await page.evaluate(() => sxState.month);
      await page.waitForFunction(() => document.querySelectorAll("#suffix-body tr[data-number]").length > 3);
      assert.match(await row(page, `AMATA.${yy}.0020`).innerText(), new RegExp(`AMATA\\.${yy}\\.0020\\.AD`), "AC is in force, so AD is next");
      assert.match(await row(page, `BANGN.${yy}.0030`).innerText(), new RegExp(`BANGN\\.${yy}\\.0030\\.AC`), "AB is in force, so AC is next");
      assert.match(await row(page, `BANGN.${yy}.0108`).innerText(), new RegExp(`BANGN\\.${yy}\\.0108\\.AA`), "a mission with none starts at AA");
      assert.match(await page.locator("#suffix-summary").innerText(), /suffixes? to start/);
      // a mission marked Close at month end: its plan is already set, the last working day defaults to the end of the month before
      assert.equal(await row(page, `BANGN.${yy}.0007`).locator(".sx-plan").inputValue(), "close");
      assert.equal(await row(page, `BANGN.${yy}.0007`).locator(".sx-finish").inputValue(), await page.evaluate((m) => sxLastDayBefore(m), due));
      // a mission that already has a suffix in Etraq: its first one is typed
      await row(page, `BANGN.${yy}.0108`).locator(".sx-first").fill("af");
      await page.click("#btn-suffix-start");
      await page.waitForFunction((n) => cloud.currentSuffix(n) && cloud.currentSuffix(n).suffix === "AD", `AMATA.${yy}.0020`);
      const got = await page.evaluate((y) => ({
        amata: cloud.currentSuffix(`AMATA.${y}.0020`).suffix + " " + cloud.currentSuffix(`AMATA.${y}.0020`).startsOn,
        typed: cloud.currentSuffix(`BANGN.${y}.0108`).suffix,
        ended: cloud.suffixesOf(`AMATA.${y}.0020`).find((x) => x.suffix === "AC").endsOn,
        closed: D().register.filter((r) => r.number === `BANGN.${y}.0007`).every((r) => r.status === "closed"),
        closedSuffix: cloud.suffixesOf(`BANGN.${y}.0007`).pop().plan,
      }), yy);
      assert.equal(got.amata, "AD " + due, "the new suffix starts on the 1st");
      assert.equal(got.typed, "AF", "the first suffix typed from Etraq");
      assert.equal(got.ended, await page.evaluate((m) => sxLastDayBefore(m), due), "the one before ends the day before");
      assert.equal(got.closed, true, "the mission marked Close at month end is closed");
      assert.equal(got.closedSuffix, "close");
      assert.match(await page.locator("#suffix-summary").innerText(), /Every open mission already has/);
      // the ones just started are not in Etraq yet: ticking one takes it off the list
      const n = await page.locator("#suffix-etraq-body .sx-etraq").count();
      assert.ok(n >= 2, "the new suffixes are waiting for the Etraq tick");
      await page.locator("#suffix-etraq-body .sx-etraq").first().click();
      await page.waitForFunction((k) => document.querySelectorAll("#suffix-etraq-body .sx-etraq").length === k - 1, n);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("the board keeps the yearly number: the suffix is not on the board or in the crew's text", async () => {
      const { ctx, page, errors } = await open("?demo");
      const text = await page.evaluate(() => document.body.innerText);
      assert.doesNotMatch(text, new RegExp(`\\.${new Date().getFullYear().toString().slice(2)}\\.\\d{4}\\.[A-Z]{2}\\b`), "no number with a suffix on the board");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("New suffix now starts the next suffix in the middle of a month, with its reason; a first suffix can be typed", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await openMission(page, `BANGN.${yy}.0030`);
      await page.locator("#modal-mission .rp-tab", { hasText: "Suffix" }).click();
      const pane = page.locator('#mission-detail .rp-pane[data-pane="suffix"]');
      await pane.locator("#btn-sx-new").click();
      await page.fill("#sx-reason", "New PO from the customer");
      await page.click("#btn-sx-save");
      await page.waitForFunction((n) => cloud.currentSuffix(n).suffix === "AC", `BANGN.${yy}.0030`);
      assert.match(await page.locator('#mission-detail .rp-pane[data-pane="suffix"]').innerText(), /New PO from the customer/, "the reason is shown");
      const prev = await page.evaluate((n) => cloud.suffixesOf(n).find((x) => x.suffix === "AB").endsOn, `BANGN.${yy}.0030`);
      assert.ok(prev, "the suffix before it ended");
      // a mission with no suffix yet: the first one, typed from Etraq
      await page.evaluate(() => closeModal());
      await openMission(page, `BANGN.${yy}.0108`);
      await page.locator("#modal-mission .rp-tab", { hasText: "Suffix" }).click();
      const pane2 = page.locator('#mission-detail .rp-pane[data-pane="suffix"]');
      await pane2.locator("#btn-sx-new").click();
      await page.fill("#sx-first", "ak");
      await page.click("#btn-sx-save");
      await page.waitForFunction((n) => cloud.currentSuffix(n) && cloud.currentSuffix(n).suffix === "AK", `BANGN.${yy}.0108`);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("the Missions list has the Suffix and the Continue / Close columns", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.click("#btn-missions-cols");
      for (const k of ["suffix", "monthPlan"]) {
        await page.locator(`#missions-cols-pop input[data-col="${k}"]`).check();
      }
      const rowText = await page.locator("#missions-table tbody tr", { hasText: `AMATA.${yy}.0020` }).first().innerText();
      assert.match(rowText, /\bAC\b/, "the suffix in force");
      assert.match(rowText, /Continue/, "its plan");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("in Thai, the Monthly suffix screen, the Suffix tab and the new-suffix form leave no English behind", async () => {
      const { ctx, page, errors } = await open("?demo");
      await toMissions(page);
      await page.evaluate(() => I18N.setLang("th"));
      // words people typed or codes (mission numbers, boards, customers, suffix letters, Etraq) are not translated
      const english = (txt) => (txt.replace(/[A-Z]{3,6}\.[0-9]{2}\.[0-9]{4}(\.[A-Z]{2})?|Board (One|Two)|Non-Rayong|Rayong|Cust [A-Za-z ]+|Etraq|Excel|PO|A[A-Z]|Z[A-Z]|undefined|null/g, "").match(/[A-Za-z]{2,}/g) || []);
      const shownIn = (sel) => page.evaluate((q) => {
        // the cells marked data-no-i18n hold what people typed (numbers, customers, boards): left out of the check
        const el = document.querySelector(q).cloneNode(true);
        el.querySelectorAll("[data-no-i18n]").forEach((x) => x.remove());
        const attrs = [...el.querySelectorAll("[title],[aria-label],[placeholder]")].map((x) => [x.title, x.getAttribute("aria-label"), x.placeholder].join(" "));
        return el.textContent.replace(/\s+/g, " ") + "\n" + attrs.join("\n");
      }, sel);
      await page.evaluate(() => openSuffixModal());
      await page.locator("#modal-suffix:not(.hidden)").waitFor();
      await page.waitForTimeout(300);
      const modal = await shownIn("#modal-suffix");
      if (english(modal).length) console.log(modal.split("\n").filter((l) => english(l).length).join("\n"));
      assert.deepEqual(english(modal), [], "the Monthly suffix screen");
      await page.evaluate(() => closeModal());
      await openMission(page, `AMATA.${yy}.0020`);
      await page.locator("#modal-mission .rp-tab").filter({ hasText: "ซัฟฟิกซ์" }).first().click();
      await page.locator('#mission-detail .rp-pane[data-pane="suffix"]').waitFor();
      await page.waitForTimeout(300);
      const tab = await shownIn('#mission-detail .rp-pane[data-pane="suffix"]');
      if (english(tab).length) console.log(tab.split("\n").filter((l) => english(l).length).join("\n"));
      assert.deepEqual(english(tab), [], "the Suffix tab");
      await page.click("#btn-sx-new");
      await page.fill("#sx-date", "");
      await page.click("#btn-sx-save");
      assert.equal(await page.locator("#sx-msg").innerText(), "เลือกวันที่ซัฟฟิกซ์ใหม่เริ่มต้น", "the form's message");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step("a phone shows the Monthly suffix screen without sideways scrolling", async () => {
      const { ctx, page, errors } = await open("?demo", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      await toMissions(page);
      await page.evaluate(() => openSuffixModal());
      await page.locator("#modal-suffix:not(.hidden)").waitFor();
      const wide = await page.evaluate(() => { const m = document.querySelector("#modal-suffix"); return m.scrollWidth > m.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth + 1; });
      assert.equal(wide, false, "no horizontal scroll");
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    console.log("ALL MISSION-SUFFIX CHECKS PASSED");
  } catch (e) {
    failed = true;
  } finally {
    await browser.close();
    server.close();
  }
  if (failed) process.exit(1);
})();
