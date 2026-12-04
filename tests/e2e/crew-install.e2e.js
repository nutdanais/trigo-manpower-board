/* The crew page as a home-screen app (crew.html?demo, a phone-sized browser). Checks that
     - the quiet link at the bottom of the page opens the Thai install guide (design/crew-install/),
       on the sign-in page and under a card, and is gone once the page runs from the icon,
     - the guide shows the iPhone steps, switches to Android, and every picture in it loads,
     - the manifest the page links is served and names the crew app,
     - the service worker keeps the page: after one visit, it opens with no signal and shows the card.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/crew-install.e2e.js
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
      let url = decodeURIComponent(req.url.split("?")[0]);
      if (url.endsWith("/")) url += "index.html";
      const file = path.join(ROOT, url);   // config.js is deliberately not served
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
  const errors = [];
  let code = 0;
  try {
    const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
    const ctx = await browser.newContext(phone);
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "crew.html?demo");
    await page.locator("#cr-form").waitFor();

    await step("the sign-in page ends with a quiet link to the install guide, with the crew icon", async () => {
      const a = page.locator(".cr-install a");
      assert.equal(await a.count(), 1);
      assert.match(await a.textContent(), /เพิ่มไว้บนหน้าจอโฮม/);
      assert.equal(await a.getAttribute("href"), "design/crew-install/");
      assert.equal(await page.locator(".cr-install img").getAttribute("src"), "icons/crew-favicon.svg");
      const last = await page.evaluate(() => document.getElementById("cr-main").lastElementChild.className);
      assert.equal(last, "cr-install", "last on the page");
    });

    await step("the link is under a card too, and reads in English with the EN switch", async () => {
      await page.locator("[data-demo-as]").first().click();
      await page.locator(".cr-who").waitFor();
      assert.equal(await page.locator(".cr-install a").count(), 1);
      await page.click("#cr-lang-en");
      assert.match(await page.locator(".cr-install a").textContent(), /Add to your home screen/);
      await page.click("#cr-lang-th");
    });

    await step("from the home-screen icon (standalone) the link is gone", async () => {
      await page.evaluate(() => document.documentElement.classList.add("standalone"));
      assert.equal(await page.locator(".cr-install").isVisible(), false);
      await page.evaluate(() => document.documentElement.classList.remove("standalone"));
      assert.equal(await page.locator(".cr-install").isVisible(), true);
    });

    await step("the manifest crew.html links is served and names the crew app", async () => {
      const man = await page.evaluate(async () => {
        const href = document.querySelector('link[rel="manifest"]').href;
        return (await fetch(href)).json();
      });
      assert.equal(man.name, "มิชชั่นของฉัน");
      assert.equal(man.short_name, "มิชชั่น");
    });

    await step("the guide opens from the link: iPhone first, five steps, every picture loads", async () => {
      await page.click(".cr-install a");
      await page.waitForURL(/design\/crew-install\/$/);
      await page.locator("#steps-iphone .step").first().waitFor();
      assert.equal(await page.locator("#steps-iphone .step").count(), 5);
      assert.equal(await page.locator("#steps-iphone").isVisible(), true);
      assert.equal(await page.locator("#steps-android").isVisible(), false);
      assert.match(await page.textContent("h1"), /มิชชั่นของฉัน/);
      await page.evaluate(() => Promise.all([...document.images].map((i) => { i.loading = "eager"; return i.decode().catch(() => {}); })));
      const broken = await page.$$eval("img", (imgs) => imgs.filter((i) => !i.naturalWidth).map((i) => i.getAttribute("src")));
      assert.deepEqual(broken, [], "pictures that did not load");
    });

    await step("the Android switch shows the Chrome steps, and its pictures load", async () => {
      await page.click("#pick-android");
      assert.equal(await page.locator("#steps-android").isVisible(), true);
      assert.equal(await page.locator("#steps-iphone").isVisible(), false);
      assert.equal(await page.locator("#steps-android .step").count(), 5);
      assert.match(await page.locator("#steps-android").textContent(), /ติดตั้งแอป/);
      assert.equal(await page.getAttribute("#pick-android", "aria-pressed"), "true");
      await page.evaluate(() => Promise.all([...document.images].map((i) => { i.loading = "eager"; return i.decode().catch(() => {}); })));
      const broken = await page.$$eval("img", (imgs) => imgs.filter((i) => !i.naturalWidth).map((i) => i.getAttribute("src")));
      assert.deepEqual(broken, []);
    });

    await step("the guide's way back goes to the crew page", async () => {
      await page.click("a.back");
      await page.waitForURL(/crew\.html$/);
    });
    await ctx.close();

    // the service worker: crew.html leaves it off under automation (so other tests' mocks hold); turn it on here
    const sw = await browser.newContext(phone);
    await sw.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await sw.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
    const p2 = await sw.newPage();
    p2.on("pageerror", (e) => errors.push(e.message));
    await step("after one visit, the page opens with no signal and shows the saved card", async () => {
      await p2.goto(base + "crew.html?demo");
      const ready = await p2.evaluate(() => Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise((r) => setTimeout(() => r(false), 5000))]));
      assert.ok(ready, "crew.html registered its service worker");
      await p2.reload();   // now under the service worker: every file it loads is kept
      await p2.locator("[data-demo-as]").first().click();
      await p2.locator(".cr-who").waitFor();
      await p2.waitForTimeout(300);
      await sw.setOffline(true);
      await p2.reload();
      await p2.locator(".cr-who").waitFor({ timeout: 8000 });
      assert.match(await p2.textContent("#cr-title"), /มิชชั่นของฉัน/);
      await sw.setOffline(false);
    });
    await sw.close();

    await step("no script errors", async () => assert.deepEqual(errors, []));
  } catch (e) {
    code = 1;
  } finally {
    await browser.close();
    server.close();
    process.exit(code);
  }
})();
