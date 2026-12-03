/* Takes the install guide's screenshots (design/crew-install/index.html) from the real crew page.

   crew.html runs unmodified from this repo on its demo (crew.html?demo: invented sample data, no
   database), in Thai, at an iPhone and an Android phone's size. The demo's own panel and bar are hidden
   so the shots show what a crew member sees. The browser's menus around them (Safari's Share sheet,
   Chrome's ⋮ menu) are drawn in the guide itself: they can't be shot from here.

     node design/crew-install/capture.js

   Writes design/crew-install/img/*.jpg and copies the crew icon there. Retake after a visible change to
   the crew page. Needs Playwright + Chromium (preinstalled in the dev container). */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..", "..");
const OUT = path.join(__dirname, "img");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".webmanifest": "application/manifest+json" };
// the page area each frame in the guide shows: the phone's screen less the browser's bars
const SHOTS = [
  { name: "ios-signin", w: 390, h: 664, who: null },
  { name: "ios-card", w: 390, h: 664, who: "first" },
  { name: "ios-app", w: 390, h: 800, who: "first", standalone: true },
  { name: "android-signin", w: 412, h: 760, who: null },
  { name: "android-card", w: 412, h: 760, who: "first" },
  { name: "android-app", w: 412, h: 840, who: "first", standalone: true },
];
const HIDE = "#cr-demo,.cr-demo,.cr-demo-foot{display:none!important}";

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

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  try {
    for (const s of SHOTS) {
      const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "th-TH" });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)(?!fonts\.)/, (r) => r.abort());
      await page.goto(base + "crew.html?demo");
      if (s.who) {
        await page.locator("[data-demo-as]").first().click();
        await page.locator(".cr-who").waitFor();
      } else {
        await page.locator("#cr-form").waitFor();
      }
      await page.addStyleTag({ content: HIDE });
      if (s.standalone) await page.evaluate(() => document.documentElement.classList.add("standalone"));
      await page.evaluate(() => document.fonts && document.fonts.ready);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(OUT, s.name + ".jpg"), type: "jpeg", quality: 82 });
      if (errors.length) throw new Error(s.name + ": " + errors.join("; "));
      console.log("wrote", s.name + ".jpg");
      await ctx.close();
    }
    fs.copyFileSync(path.join(ROOT, "icons", "crew-apple-touch-180.png"), path.join(OUT, "crew-icon.png"));
    fs.copyFileSync(path.join(ROOT, "icons", "crew-maskable-512.png"), path.join(OUT, "crew-maskable.png"));
    console.log("copied the icons");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
