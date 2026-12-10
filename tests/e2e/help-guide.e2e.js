/* Help & fixes: the user guide (design/user-guide/) opened from the app, with its Fixing problems section.
   On the demo data (/?demo) it checks that
     - the desktop account menu has Help & fixes, linking to the guide in the app's language (?lang=en),
     - on a phone, Me has it (Thai: วิธีใช้และแก้ปัญหา) and it opens the guide in Thai in a new tab,
     - the guide has the crew link chapter and the fixes, each with 🔗 Copy link, every #anchor in it
       leads somewhere, and a link to one fix opens with that fix at the top,
     - /help/ is a short address for it that keeps ?lang= and the fix's anchor,
     - Save as PDF loads the shown language's screenshots, then prints,
     - the search box keeps only the sections with the words, in the language shown (Thai and English),
       highlights them, says when nothing is found, and Escape brings every section back.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/help-guide.e2e.js
   Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..", "..");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".webmanifest": "application/manifest+json" };
function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split("?")[0]);
      let file = path.join(ROOT, url);
      if (file.startsWith(ROOT) && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
      if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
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
  const errors = [];
  const ctxOf = async (opts) => {
    const ctx = await browser.newContext(opts);
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    ctx.on("page", (p) => p.on("pageerror", (e) => errors.push(String(e))));
    return ctx;
  };
  let failed = false;
  try {
    await step("the desktop account menu has Help & fixes, opening the guide in English in a new tab", async () => {
      const ctx = await ctxOf({ viewport: { width: 1400, height: 860 } });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.goto(base + "?demo");
      await page.waitForSelector("#btn-avatar");
      await page.click("#btn-avatar");
      assert.equal((await page.innerText("#btn-help")).trim(), "Help & fixes");
      assert.match(await page.getAttribute("#btn-help", "href"), /\/design\/user-guide\/\?lang=en$/);
      const [guide] = await Promise.all([ctx.waitForEvent("page"), page.click("#btn-help")]);
      await guide.waitForLoadState();
      assert.match(guide.url(), /\/design\/user-guide\/\?lang=en$/);
      assert.equal(await guide.evaluate(() => document.documentElement.classList.contains("ui-en")), true, "shown in English");
      await ctx.close();
    });

    await step("on a phone in Thai, Me has วิธีใช้และแก้ปัญหา and it opens the guide in Thai", async () => {
      const ctx = await ctxOf({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
      const page = await ctx.newPage();
      await page.addInitScript(() => localStorage.setItem("manpower.lang", "th"));
      await page.goto(base + "?demo");
      await page.waitForSelector("#btn-bn-more");
      await page.click("#btn-bn-more");
      const item = page.locator("#more-menu .tb-item", { hasText: "วิธีใช้และแก้ปัญหา" });
      assert.equal(await item.count(), 1);
      const [guide] = await Promise.all([ctx.waitForEvent("page"), item.click()]);
      await guide.waitForLoadState();
      assert.match(guide.url(), /\?lang=th$/);
      assert.equal(await guide.evaluate(() => document.documentElement.classList.contains("ui-th")), true, "shown in Thai");
      await ctx.close();
    });

    await step("the guide has the crew link chapter and the fixes, each with Copy link, and every #anchor leads somewhere", async () => {
      const ctx = await ctxOf({ viewport: { width: 1200, height: 860 } });
      const page = await ctx.newPage();
      await page.goto(base + "design/user-guide/?lang=en");
      for (const id of ["crew", "fix", "fix-clear-phone", "fix-crew-nomatch", "fix-crew-locked", "fix-crew-cannot", "fix-crew-old-plan",
        "fix-crew-asked-again", "fix-crew-pin-out", "fix-add-user", "fix-approve", "fix-reset-password", "fix-disable-user",
        "fix-mission-missing", "fix-locked-day", "fix-save-failed", "fix-lent"]) {
        assert.equal(await page.locator("#" + id).count(), 1, "#" + id);
      }
      const fixes = await page.locator("section.fix").count();
      assert.equal(await page.locator("section.fix .fix-copy").count(), fixes, "a Copy link per fix");
      const broken = await page.evaluate(() => [...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute("href").slice(1)).filter((id) => id && !document.getElementById(id)));
      assert.deepEqual(broken, [], "anchors with no target");
      const dup = await page.evaluate(() => { const seen = {}; return [...document.querySelectorAll("[id]")].map((e) => e.id).filter((id) => (seen[id] = (seen[id] || 0) + 1) === 2); });
      assert.deepEqual(dup, [], "ids used twice");
      // Copy link copies the guide's address with that fix's anchor, without ?lang=
      await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.click("#fix-reset-password .fix-copy");
      await page.waitForFunction(() => /Copied/.test(document.querySelector("#fix-reset-password .fix-copy").textContent));
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), base + "design/user-guide/#fix-reset-password");
      // every word on the page has both languages: a section's Thai and English blocks come in pairs
      const onlyOne = await page.evaluate(() => [...document.querySelectorAll("section")].filter((s) => !s.querySelector(".th") || !s.querySelector(".en")).map((s) => s.id));
      assert.deepEqual(onlyOne, [], "sections missing a language");
      await ctx.close();
    });

    await step("/help/ keeps ?lang= and the fix's anchor, and the fix opens at the top of a phone screen", async () => {
      const ctx = await ctxOf({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
      const page = await ctx.newPage();
      await page.goto(base + "help/?lang=th#fix-clear-phone");
      await page.waitForURL(/design\/user-guide\/\?lang=th#fix-clear-phone$/);
      await page.waitForLoadState("load");
      await page.waitForTimeout(700);
      const top = await page.evaluate(() => document.getElementById("fix-clear-phone").getBoundingClientRect().top);
      assert.ok(top >= 0 && top < 80, `the fix is at the top (${top})`);
      await ctx.close();
    });

    await step("Save as PDF loads the shown language's screenshots, then prints", async () => {
      const ctx = await ctxOf({ viewport: { width: 1200, height: 860 } });
      const page = await ctx.newPage();
      await page.goto(base + "design/user-guide/?lang=th");
      await page.evaluate(() => { window.print = () => { window.__printed = true; }; });
      await page.click("#pdf-btn");
      await page.waitForFunction(() => window.__printed === true, null, { timeout: 8000 });
      const r = await page.evaluate(() => { const imgs = [...document.querySelectorAll("figure.shot img.th")]; return { all: imgs.length, loaded: imgs.filter((i) => i.complete && i.naturalWidth > 0).length }; });
      assert.ok(r.all > 0 && r.loaded === r.all, `screenshots loaded ${r.loaded}/${r.all}`);
      await ctx.close();
    });

    await step("the search box finds a section in English and in Thai, highlights the words, and Escape clears it", async () => {
      const ctx = await ctxOf({ viewport: { width: 1200, height: 860 } });
      const page = await ctx.newPage();
      await page.goto(base + "design/user-guide/?lang=en");
      const all = await page.locator("main section").count();
      const shown = () => page.evaluate(() => [...document.querySelectorAll("main section:not(.s-hide)")].map((s) => s.id));
      await page.fill("#gsearch", "forgot password");
      await page.waitForFunction(() => document.getElementById("gsearch-status").textContent !== "");
      let ids = await shown();
      assert.ok(ids.includes("forgot") && ids.length < all, `English search keeps Forgotten password (${ids})`);
      assert.ok(await page.locator("#forgot mark.hit").count() > 0, "the words are highlighted");
      assert.equal(await page.locator("mark.hit").filter({ has: page.locator("xpath=ancestor::*[contains(concat(' ', @class, ' '), ' th ')]") }).count(), 0, "no Thai text is marked in English");
      await page.click("#lang-th");
      await page.fill("#gsearch", "ซัฟฟิกซ์");
      await page.waitForFunction(() => /หัวข้อ/.test(document.getElementById("gsearch-status").textContent));
      ids = await shown();
      assert.ok(ids.includes("missiontab"), `Thai search keeps the Missions tab (${ids})`);
      assert.equal(await page.locator("#settings.s-hide").count(), 1, "a section without the word is hidden");
      await page.fill("#gsearch", "zzqx");
      await page.waitForFunction(() => /ไม่พบ/.test(document.getElementById("gsearch-status").textContent));
      assert.deepEqual(await shown(), [], "nothing found hides every section");
      await page.press("#gsearch", "Escape");
      assert.equal((await shown()).length, all, "Escape shows every section again");
      assert.equal(await page.locator("mark.hit").count(), 0, "and takes the highlights away");
      await ctx.close();
    });

    assert.deepEqual(errors, [], "page errors");
    console.log("all help guide checks passed");
  } catch (e) {
    failed = true;
  } finally {
    await browser.close();
    server.close();
    process.exit(failed ? 1 : 0);
  }
})();
