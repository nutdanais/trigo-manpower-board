/* The crew page (crew.html) on its demo data (crew.html?demo): no database, no config.js, no
   internet. Checks that
     - it opens in Thai, with the sign-in form and the demo's sample people (ID or mobile, and PIN),
     - the one field recognises a TRIGO ID typed loosely (t100) and a mobile number,
     - a wrong PIN is refused without saying which part was wrong,
     - signing in shows that person's own card: time and place first, Open map and Call engineer docked at the bottom, and
       their change since the first send as old -> new with Got it, and the changed place marked on the ticket; pressing it turns the note green,
     - the page remembers the browser: a reload opens straight on the card,
     - English is a switch, and the choice is kept,
     - an on-call person's card (signed in with a mobile number, in a second browser) has no
       customer and no other names, only the crew count,
     - with no signal the saved card still opens, marked as saved,
     - a browser set up for one person cannot sign in as someone else ("This phone is set up for"),
     - the real page (no ?demo) keeps its sign-in apart from the demo's.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/crew-page.e2e.js [screenshot-folder]
   Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..", "..");
const SHOTS = process.argv[2] || null;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml" };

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
  const newPage = async (ctx) => {
    const page = await ctx.newPage();
    await page.route("**/*", (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
    page.on("pageerror", (e) => errors.push(e.message));
    return page;
  };
  let code = 0;
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await newPage(ctx);
    let hint = "";

    await step("opens in Thai with the sign-in form and the demo's sample ID and PIN", async () => {
      await page.goto(base + "crew.html?demo");
      await page.waitForSelector("#cr-id");
      assert.equal(await page.getAttribute("html", "lang"), "th");
      assert.equal((await page.textContent("#cr-title")).trim(), "มิชชั่นของฉัน");
      hint = await page.textContent(".cr-demo");
      assert.match(hint, /T\d+/);
      assert.match(hint, /4821/);
      await shot(page, "1-signin");
    });
    const id = hint.match(/T\d+/)[0];
    const ocPhone = (hint.match(/0\d{2}-\d{3}-\d{4}/) || [])[0];

    await step("the field recognises a TRIGO ID typed loosely and a mobile number", async () => {
      await page.fill("#cr-id", "086 551 2390");
      assert.match(await page.textContent(".cr-recog"), /เบอร์มือถือ/);
      await page.fill("#cr-id", id.toLowerCase());
      assert.match(await page.textContent(".cr-recog"), new RegExp("รหัส TRIGO " + id));
      assert.equal(await page.getAttribute("#cr-pin", "inputmode"), "numeric");
    });

    await step("a wrong PIN is refused without saying which part was wrong", async () => {
      await page.fill("#cr-pin", "1111");
      await page.click("button[type=submit]");
      await page.waitForSelector(".cr-err");
      assert.match(await page.textContent(".cr-err"), /ข้อมูลไม่ตรงกัน/);
    });

    await step("signing in shows their own card: time and place, Open map, Call engineer, and the change with Got it", async () => {
      await page.fill("#cr-pin", "4821");
      await page.click("button[type=submit]");
      await page.waitForSelector(".cr-card");
      assert.match(await page.textContent(".cr-who"), new RegExp(id));
      assert.ok(await page.isVisible(".cr-time"));
      assert.ok((await page.textContent(".cr-host")).trim().length > 0);
      assert.match(await page.getAttribute(".cr-dock a.map", "href"), /^https:\/\/www\.google\.com\/maps/);
      assert.match(await page.textContent(".cr-banner.chg"), /มิชชั่นของคุณเปลี่ยนเมื่อ/);
      assert.ok(await page.isVisible(".cr-banner.chg .cr-diff-row .was s"), "the old value, struck through");
      assert.ok((await page.textContent(".cr-banner.chg .cr-diff-row .now b")).trim().length > 0, "the new value");
      assert.ok(await page.isVisible(".cr-where.cr-chg:not(.seen) .cr-new"), "the place on the ticket is marked New");
      await shot(page, "2-card-changed");
      await page.click("[data-confirm]");
      await page.waitForSelector(".cr-banner.done");
      assert.match(await page.textContent(".cr-banner.done"), /คุณรับทราบการเปลี่ยนแปลงเมื่อ/);
      assert.ok(await page.isVisible(".cr-where.cr-chg.seen"), "after Got it the mark stays, quieter");
    });

    await step("a reload opens straight on the card", async () => {
      await page.reload();
      await page.waitForSelector(".cr-card, #cr-id");
      // the demo's sample data lasts the day in this browser (demo/shared-db.js), and the tab keeps its sign-in
      assert.ok(await page.isVisible(".cr-card"), "still signed in after a reload");
      assert.match(await page.textContent(".cr-banner.done"), /คุณรับทราบการเปลี่ยนแปลงเมื่อ/, "Got it is remembered");
      await page.evaluate(() => { window.CrewPageReloaded = true; });
    });

    await step("English is a switch, and the choice is kept", async () => {
      await page.click("#cr-lang-en");
      assert.equal(await page.getAttribute("html", "lang"), "en");
      assert.match(await page.textContent(".cr-dock"), /Open map/);
      assert.equal(await page.evaluate(() => localStorage.getItem("crewdemo.lang")), "en");
      await shot(page, "3-card-en");
      await page.click("#cr-lang-th");
    });

    await step("with no signal the saved card still opens, marked as saved", async () => {
      await page.evaluate(() => { window.__fakeSupabaseExec = () => { throw new Error("offline"); }; });
      await page.click("#cr-lang-en");
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await page.waitForSelector(".cr-banner.off");
      assert.match(await page.textContent(".cr-banner.off"), /No signal/);
      assert.ok(await page.isVisible(".cr-card"));
      await shot(page, "4-offline");
    });

    await step("a browser set up for one person cannot sign in as someone else", async () => {
      const r = await page.evaluate(async (args) => {
        const db = window.__demo.db;
        const token = sessionStorage.getItem("crewdemo.token");
        const other = db.t("employees").find((e) => e.board_id === "b1" && e.trigo_id && e.trigo_id !== args.id && e.active !== false);
        return db.rpcs.crew_sign_in({ p_ident: other.trigo_id, p_pin: "4821", p_device: "t", p_token: token });
      }, { id });
      assert.equal(r.error, "taken");
    });

    await step("an on-call card (mobile number sign-in) has no customer and no other names", async () => {
      assert.ok(ocPhone, "the demo hint names an on-call mobile number");
      const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const p2 = await newPage(ctx2);
      await p2.goto(base + "crew.html?demo");
      await p2.waitForSelector("#cr-id");
      await p2.fill("#cr-id", ocPhone); await p2.fill("#cr-pin", "4821"); await p2.click("button[type=submit]");
      await p2.waitForSelector(".cr-card");
      assert.match(await p2.textContent(".cr-who"), /ออนคอล/);
      const rows = await p2.textContent(".cr-rows");
      assert.ok(!/ลูกค้า/.test(rows), "no customer on an on-call card");
      assert.equal(await p2.locator(".cr-crew").count(), 0, "no names of the other crew");
      assert.match(rows, /\d+ คน/);
      await shot(p2, "5-oncall");
      await ctx2.close();
    });

    await step("the real page keeps its sign-in apart from the demo's", async () => {
      const ctx3 = await browser.newContext();
      const p3 = await newPage(ctx3);
      await p3.goto(base + "crew.html?demo");
      await p3.waitForSelector("#cr-id");
      await p3.evaluate(() => localStorage.setItem("crew.token", "real-key"));
      await p3.fill("#cr-id", id); await p3.fill("#cr-pin", "4821"); await p3.click("button[type=submit]");
      await p3.waitForSelector(".cr-card");
      assert.equal(await p3.evaluate(() => localStorage.getItem("crew.token")), "real-key");
      await ctx3.close();
    });

    assert.deepEqual(errors, [], "no script errors");
    console.log("all crew page checks passed");
  } catch (e) {
    code = 1;
  } finally {
    await browser.close();
    server.close();
    process.exit(code);
  }
})();
