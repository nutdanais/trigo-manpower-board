/* Acceptance run for fields required within N days (migration-2026-12-21) in the browser-only demo (/?demo): the real app
   against the in-memory sample database. Checks that
     - the Engineer's To do bell counts their own missions that are overdue or due soon, lists them with the missing fields
       (never a rate they cannot see), and Fill in opens the mission on the right tab,
     - the Missions tab has a banner, Show mine and the Needs details filter, and filling the details clears the bell at once,
     - Settings -> Required fields changes the days, a field newly made Within starts from today until Also check older
       missions, and a wrong number is not saved,
     - a Manager's Overview has one line for them and a Viewer's has none,
     - a phone shows the count on Me and To do in its menu, and nothing is left in English in Thai.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/required-later.e2e.js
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
  const toSettings = async (page) => { await page.click("#btn-avatar"); await page.click("#btn-settings"); await page.waitForSelector("#settings-view:not(.hidden)"); };
  const lastToast = (page) => page.evaluate(() => { const t = [...document.querySelectorAll("#toast-stack .toast-msg")]; return t.length ? t[t.length - 1].textContent : ""; });
  const todoNums = (page) => page.locator("#todo-pop .todo-it .todo-num").allInnerTexts();
  let failed = false;
  try {
    const eng = await open("?demo&role=engineer");
    const E = eng.page;
    // the demo's Engineer (eng-1): one mission overdue, one due tomorrow, one due in 4 days (demo/seed.js seedRequiredLater)
    const mine = await E.evaluate(() => missionsNeedingDetails().filter((x) => x.engineerIds.includes(myEngineer().id)).map((x) => ({ n: x.number, s: x.state, left: x.left })));

    await step("the Engineer's bell counts their missions that are overdue or due soon, and lists them", async () => {
      assert.deepEqual(mine.map((x) => x.s), ["late", "soon", "later"], "the seed's three");
      assert.equal(await E.locator("#todo-dd").isVisible(), true, "the bell is in the top bar");
      assert.equal(await E.locator("#todo-count").innerText(), "2", "overdue + due soon; the one due in 4 days is not counted yet");
      assert.equal(await E.locator("#todo-count").evaluate((el) => el.classList.contains("todo-late")), true, "red while one is late");
      await E.click("#btn-todo");
      await E.locator("#todo-pop:not(.hidden)").waitFor();
      assert.deepEqual(await todoNums(E), [mine[0].n, mine[1].n], "overdue first, then due soon");
      assert.deepEqual(await E.locator("#todo-pop .todo-grp").allInnerTexts(), ["Overdue · 1", "Due soon · 1"]);
      assert.match(await E.locator("#todo-pop .todo-it").first().innerText(), /\d+ days late/);
      assert.match(await E.locator("#todo-pop .todo-it").nth(1).innerText(), /Due tomorrow/);
      assert.match(await E.locator("#todo-pop .todo-it").first().innerText(), /Customer contact, Part number, Management fee/, "the missing fields, by name");
      assert.doesNotMatch(await E.locator("#todo-pop").innerText(), /Rate for customer/, "an Engineer cannot see the rates, so they are not asked of them");
      assert.match(await E.locator("#todo-pop .todo-note").innerText(), /^1 more of your missions needs details later\.$/);
    });

    await step("Fill in opens the mission on the Missions tab, on the tab where the first missing field is, with the alert and its Fill in", async () => {
      await E.locator("#todo-pop .todo-it").first().click();
      await E.locator("#modal-mission:not(.hidden)").waitFor();
      await E.waitForFunction(() => mdState.tab === "job");
      assert.equal(await E.evaluate(() => missionFromList.open === true), true, "opened from the Missions tab");
      await E.evaluate(() => missionPickTab("overview"));
      const alert = E.locator("#mission-detail .rp-alert, #mission-detail .rp-alerts").first();
      assert.match(await alert.innerText(), /Details \d+ days late/);
      await E.locator("#mission-detail button", { hasText: "Fill in" }).first().click();
      await E.waitForFunction(() => mdState.tab === "job");
      await E.evaluate(() => closeModal());
    });

    await step("the Missions tab: a banner with Show mine, the Needs details filter, and the deadline on each row", async () => {
      const banner = E.locator("#missions-reqfix");
      await banner.waitFor();
      assert.match(await banner.innerText(), /missions are missing details the team made required\. \d+ are past their deadline\./);
      await banner.locator("button", { hasText: "Show mine" }).click();
      await E.waitForFunction(() => state.missions.filters.alerts.join() === "needsDetails");
      const rows = await E.locator("#missions-body tr[data-id] .ml-first b.ml-num").allInnerTexts();
      assert.deepEqual(rows.sort(), mine.map((x) => x.n).sort(), "only the Engineer's own, the one due later too");
      assert.match(await E.locator("#missions-body tr[data-id]").first().innerText(), /Details/);
      await banner.locator("button", { hasText: "Show all" }).click();
      await E.waitForFunction(() => !state.missions.filters.alerts.length);
    });

    await step("filling the missing details takes the mission off the bell at once", async () => {
      const n = mine[1].n;
      await E.evaluate(async (num) => {
        // the job details as the Engineer saves them; the fee as a Site Admin would (the Engineer only reads it)
        await cloud.saveMissionDetails(num, { parts: [{ no: "73100-0K050", name: "", note: "" }], customerContacts: [{ name: "Khun Mali", email: "" }] });
        for (const r of __demo.db.t("mission_register").filter((x) => x.number === num)) __demo.db.seed("mission_fees", [{ register_id: r.id, management_fee: "Fee A: 1,500 THB / day", transport: null }]);
        await cloud.loadMissionMoney();
        render();
      }, n);
      await E.waitForFunction(() => document.querySelector("#todo-count").textContent === "1");
      assert.equal(await E.evaluate((num) => !!reqNeedsOf(num), n), false, "it needs nothing now");
      assert.deepEqual(eng.errors, []);
    });

    await step("in Thai the bell's list and the banner leave no English behind", async () => {
      await E.evaluate(() => I18N.setLang("th"));
      await E.waitForTimeout(400);
      await E.click("#btn-todo");
      const left = await E.evaluate(() => {
        const out = [];
        for (const el of document.querySelectorAll("#todo-pop *, #missions-reqfix *")) {
          for (const n of el.childNodes) if (n.nodeType === 3 && /[A-Za-z]{3}/.test(n.textContent) && !n.parentElement.closest("[data-no-i18n]")) out.push(n.textContent.trim());
        }
        return out;
      });
      assert.deepEqual(left, [], "English left: " + left.join(" | "));
      await E.evaluate(() => I18N.setLang("en"));
    });
    await eng.ctx.close();

    await step("Settings: the Admin changes the days, and a field newly made Within starts from today until Also check older missions", async () => {
      const o = await open("?demo");
      const A = o.page;
      await toSettings(A);
      await A.locator('#settings-tabs .settings-tab[data-tab="missionrequired"]').click();
      await A.locator("#rq-days").waitFor();
      assert.equal(await A.inputValue("#rq-days"), "7");
      assert.equal(await A.locator("#rq-older").count(), 0, "the demo checks every open mission already");
      await A.fill("#rq-days", "40");
      await A.press("#rq-days", "Enter");
      await A.locator("#rq-days").evaluate((el) => el.dispatchEvent(new Event("change", { bubbles: true })));
      await A.waitForFunction(() => cloud.requiredLaterDays() === 40);
      assert.match(await lastToast(A), /due 40 days after a mission's first day/);
      assert.equal(await A.locator('#missionrequired-pane .rq-pick[data-key="partNumber"][data-stage="later"]').innerText(), "Within 40 days");
      assert.equal(await A.evaluate(() => missionsNeedingDetails().some((x) => x.state === "late")), false, "nothing is late with 40 days");
      await A.locator('#missionrequired-pane .rq-pick[data-key="prescriber"][data-stage="later"]').click();
      await A.waitForFunction(() => cloud.requiredStage("prescriber") === "later");
      assert.equal(await A.evaluate(() => cloud.laterFields().find((f) => f.field === "prescriber").since), await A.evaluate(() => todayStr()));
      assert.equal(await A.evaluate(() => missionsNeedingDetails().some((x) => x.missing.includes("prescriber"))), false, "older missions are not checked for it");
      await A.locator("#rq-older").click();
      await A.waitForFunction(() => cloud.laterFields().every((f) => !f.since));
      assert.equal(await A.evaluate(() => missionsNeedingDetails().some((x) => x.missing.includes("prescriber"))), true, "now they are");
      assert.equal(await A.locator("#rq-older").count(), 0);
      await A.fill("#rq-days", "0");
      await A.locator("#rq-days").evaluate((el) => el.dispatchEvent(new Event("change", { bubbles: true })));
      assert.match(await A.locator("#rq-days-note").innerText(), /1 to 90/);
      assert.equal(await A.evaluate(() => cloud.requiredLaterDays()), 40, "a wrong number is not saved");
      assert.deepEqual(o.errors, []);
      await o.ctx.close();
    });

    await step("Overview: a Manager sees one line for the missions that need details, and it opens them", async () => {
      const o = await open("?demo&role=manager");
      const M = o.page;
      await M.evaluate(() => { D().activeBoardId = OVERVIEW_ID; return refreshAndRender(); });
      const line = M.locator(".ov-attn-req");
      await line.waitFor();
      assert.match(await line.innerText(), /missions need details soon or are overdue\. \d+ overdue\./);
      await line.locator("button").click();
      await M.waitForFunction(() => isMissionList() && state.missions.filters.alerts.join() === "needsDetails");
      assert.ok(await M.locator("#missions-body tr[data-id]").count() > 0);
      assert.equal(await M.locator("#todo-dd").isVisible(), true, "the Manager has the bell too");
      assert.deepEqual(o.errors, []);
      await o.ctx.close();
      const v = await open("?demo&role=viewer");
      await v.page.evaluate(() => { D().activeBoardId = OVERVIEW_ID; return refreshAndRender(); });
      await v.page.waitForTimeout(300);
      assert.equal(await v.page.locator(".ov-attn-req").count(), 0, "a Viewer has no such line");
      await v.ctx.close();
    });

    await step("a phone: the count is on Me, its menu has To do, which opens the Engineer's own list; nothing scrolls sideways", async () => {
      const o = await open("?demo&role=engineer", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      const P = o.page;
      assert.equal(await P.locator("#todo-dd").isVisible(), false, "no bell in the phone header");
      assert.equal(await P.locator("#btn-bn-more .bn-todo").innerText(), "2");
      await P.click("#btn-bn-more");
      const item = P.locator("#more-menu .tb-item", { hasText: "To do" });
      assert.equal(await item.locator(".tb-count").innerText(), "2");
      await item.click();
      await P.waitForFunction(() => isMissionList() && state.missions.filters.alerts.join() === "needsDetails" && state.missions.filters.engineerId.length === 1);
      const wide = await P.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(wide, false);
      await P.evaluate(() => openSettingsView("missionrequired")).catch(() => {});
      assert.deepEqual(o.errors, []);
      await o.ctx.close();
      const a = await open("?demo", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      await a.page.evaluate(() => openSettingsView("missionrequired"));
      await a.page.locator("#missionrequired-pane .rq-pick").first().waitFor();
      const wide2 = await a.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1 || document.querySelector("#missionrequired-pane").scrollWidth > document.querySelector("#missionrequired-pane").clientWidth + 1);
      assert.equal(wide2, false, "the three choices fit a phone");
      await a.ctx.close();
    });

    console.log("ALL REQUIRED-LATER CHECKS PASSED");
  } catch (e) {
    failed = true;
  } finally {
    await browser.close();
    server.close();
  }
  if (failed) process.exit(1);
})();
