/* The board's demo (/?demo) and the crew page's demo (crew.html?demo) on one sample database in one
   browser (demo/shared-db.js). Checks that
     - the crew page lists sample people from both boards, each with their sign-in and their board's PIN
       (Non-Rayong 4821, Rayong 3690), and tapping one signs in as them,
     - a change made on the board tab and sent to the crew shows on the open crew tab by itself,
     - Got it pressed on the crew tab reaches the board tab's database,
     - two crew tabs can be two people at once (the sign-in is per tab): Rayong's person sees nothing sent until
       the board sends Rayong's day, and Switch person goes back to the list,
     - the sample data survives a reload of either page, and
     - Reset on the crew page starts both pages again from the seed.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/crew-demo-link.e2e.js [screenshot-folder]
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
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + ".png"), fullPage: true }); };

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const errors = [];
  let code = 0;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const open = async (q, viewport) => {
      const page = await ctx.newPage();
      if (viewport) await page.setViewportSize(viewport);
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(base + q);
      return page;
    };
    const phone = { width: 390, height: 844 };

    const board = await open("?demo");
    await board.locator(".mission-card").first().waitFor();
    const crew = await open("crew.html?demo", phone);
    await crew.waitForSelector("#cr-demo");

    let first = null;
    await step("the crew page lists sample people from both boards, with their sign-in and their board's PIN", async () => {
      const text = await crew.textContent("#cr-demo");
      assert.match(text, /Non-Rayong 4821/);
      assert.match(text, /Rayong 3690/);
      const rows = await crew.$$eval("#cr-demo > .cr-demo-list [data-demo-as]", (bs) => bs.map((b) => ({ id: b.dataset.demoAs, pin: b.dataset.demoPin, text: b.textContent })));
      assert.ok(rows.length >= 6, "a handful of people to try: " + rows.length);
      assert.ok(rows.some((r) => r.pin === "3690"), "someone from Rayong");
      assert.ok(rows.some((r) => /^0\d{2}-\d{3}-\d{4}$/.test(r.id)), "an on-call person, by mobile number");
      first = rows[0];
      assert.match(first.id, /^T\d+$/);
      await shot(crew, "1-crew-people");
    });

    await step("tapping a person signs in as them", async () => {
      await crew.click(`#cr-demo > .cr-demo-list [data-demo-as="${first.id}"]`);
      await crew.waitForSelector(".cr-card");
      assert.match(await crew.textContent(".cr-who"), new RegExp(first.id));
      assert.ok(await crew.isVisible(".cr-demo-bar"), "the demo bar, with Switch person");
    });

    await step("Got it on the crew tab reaches the board tab", async () => {
      await crew.click("[data-confirm]");   // the seed's change between the two sends, not pressed yet
      await crew.waitForSelector(".cr-banner.done");
      await board.waitForFunction((id) => {
        const db = window.__demo.db;
        const e = db.t("employees").find((x) => x.trigo_id === id);
        return db.t("crew_views").some((v) => v.employee_id === e.id && v.kind === "confirm");
      }, first.id, { timeout: 5000 });
    });

    const remark = "Bring the torque wrench (demo link check)";
    await step("a change made on the board tab and sent shows on the crew tab by itself", async () => {
      await board.evaluate(async ({ id, remark }) => {
        const { db, shared, user } = window.__demo;
        const next = window.DemoSeed.NEXT;
        const e = db.t("employees").find((x) => x.trigo_id === id);
        const a = db.t("assignments").find((x) => x.employee_id === e.id && x.plan_date === next);
        const q = (o) => Object.assign({ filters: [], order: [], select: null, returning: false }, o);
        let r = shared.exec(q({ table: "missions", op: "update", values: { remark }, filters: [["eq", "id", a.mission_id]] }), user);
        if (r.error) throw new Error(r.error.message);
        r = shared.exec({ op: "rpc", fn: "crew_send", args: { p_board: "b1", p_date: next } }, user);
        if (r.error) throw new Error(r.error.message);
      }, { id: first.id, remark });
      await crew.waitForFunction((t) => (document.querySelector(".cr-rows") || {}).textContent?.includes(t), remark, { timeout: 5000 });
      await shot(crew, "2-crew-after-send");
    });

    await step("a second crew tab is a second person; the first tab keeps its own", async () => {
      const crew2 = await open("crew.html?demo", phone);
      await crew2.waitForSelector("#cr-demo");
      const rayong = await crew2.$eval('#cr-demo > .cr-demo-list [data-demo-pin="3690"]', (b) => b.dataset.demoAs);
      await crew2.click(`#cr-demo > .cr-demo-list [data-demo-as="${rayong}"]`);
      await crew2.waitForSelector(".cr-who");
      assert.match(await crew2.textContent(".cr-who"), /Rayong/);
      assert.equal(await crew2.locator(".cr-card").count(), 0, "Rayong's day is not sent yet");
      // the board sends Rayong's day: the card turns up on the open crew tab
      await board.evaluate(() => { const { shared, user } = window.__demo;
        const r = shared.exec({ op: "rpc", fn: "crew_send", args: { p_board: "b2", p_date: window.DemoSeed.NEXT } }, user);
        if (r.error) throw new Error(r.error.message); });
      await crew2.waitForSelector(".cr-card, .cr-plain", { timeout: 5000 });
      await shot(crew2, "3-rayong-after-send");
      await crew.reload();
      await crew.waitForSelector(".cr-card");
      assert.match(await crew.textContent(".cr-who"), new RegExp(first.id), "the first tab is still the first person");
      assert.match(await crew.textContent(".cr-rows"), new RegExp(remark.replace(/[()]/g, "\\$&")), "and the sent change survived the reload");
      await crew2.click("[data-demo-switch]");
      await crew2.waitForSelector("#cr-id");
      assert.ok(await crew2.isVisible("#cr-demo .cr-demo-list"), "Switch person goes back to the list");
      await crew2.close();
    });

    await step("a reload of the board keeps the sample data", async () => {
      await board.reload();
      await board.locator(".mission-card").first().waitFor();
      assert.ok(await board.evaluate((t) => window.__demo.db.t("missions").some((m) => m.remark === t), remark));
    });

    await step("Reset on the crew page starts both pages again from the seed", async () => {
      await crew.click("[data-demo-switch]");
      await crew.waitForSelector("[data-demo-reset]");
      await Promise.all([board.waitForEvent("load"), crew.click("[data-demo-reset]")]);
      await board.locator(".mission-card").first().waitFor();
      assert.ok(!(await board.evaluate((t) => window.__demo.db.t("missions").some((m) => m.remark === t), remark)), "the change is gone on the board");
      await crew.waitForSelector("#cr-demo");
    });

    assert.deepEqual(errors, [], "no script errors");
    console.log("all crew demo link checks passed");
  } catch (e) {
    code = 1;
  } finally {
    await browser.close();
    server.close();
    process.exit(code);
  }
})();
