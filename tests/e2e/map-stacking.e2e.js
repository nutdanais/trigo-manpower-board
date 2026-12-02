/* The map stays under what opens over it (host-map.js on Leaflet, styles.css), on the demo's sample data (/?demo).
   Leaflet gives its layers z-indexes of 200 to 1000; without a stacking context on the map those counted against the
   whole page, so the tiles, pins and zoom buttons painted over the host record, What's new and the other dialogs.
     - the Host tab's Map with a host record open: every point of the record is the record's, not the map's;
     - left on the Host tab's Map, the next start shows What's new in front of the map;
     - Overview's map is boxed in the same way;
     - the board's Map button: Host record opens in front of the map, Escape closes the record and leaves the map,
       a second Escape closes the map.
   The map tiles come from the internet; here every tile request gets a local picture, so the tile layer really paints.
     NODE_PATH=$(npm root -g) node tests/e2e/map-stacking.e2e.js
   Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..", "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".webmanifest": "application/manifest+json" };
const TILE = fs.readFileSync(path.join(ROOT, "logo.png"));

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

async function step(name, fn) {
  try { await fn(); console.log("ok - " + name); }
  catch (e) { console.log("FAIL - " + name + "\n   " + (e && e.stack || e).split("\n").slice(0, 8).join("\n   ")); throw e; }
}

/* points on a grid over the part of `sel` that the map's box also covers; none may land on the map (`behind`, the map
   or the pop-up holding it) */
function coveredBy(page, sel, mapSel, behind = mapSel) {
  return page.evaluate(([sel, mapSel, behind]) => {
    const box = document.querySelector(sel), map = document.querySelector(mapSel), back = document.querySelector(behind);
    if (!box || !map) return { error: `missing ${!box ? sel : mapSel}` };
    const a = box.getBoundingClientRect(), m = map.getBoundingClientRect();
    const l = Math.max(a.left, m.left, 0), r = Math.min(a.right, m.right, innerWidth), t = Math.max(a.top, m.top, 0), b = Math.min(a.bottom, m.bottom, innerHeight);
    if (r - l < 20 || b - t < 20) return { error: "the box and the map do not overlap", a, m };
    const lost = []; let n = 0;
    for (let x = l + 3; x < r - 2; x += (r - l - 6) / 12) for (let y = t + 3; y < b - 2; y += (b - t - 6) / 12) {
      n++;
      const e = document.elementFromPoint(x, y);
      if (!e || back.contains(e)) lost.push(`${Math.round(x)},${Math.round(y)}: ${e ? e.outerHTML.slice(0, 160) : "nothing"}`);
    }
    return { n, lost };
  }, [sel, mapSel, behind]);
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const open = async (query, { before } = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    if (before) await ctx.addInitScript(before);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => /tile\.openstreetmap\.org/.test(r.request().url())
      ? r.fulfill({ status: 200, contentType: "image/png", body: TILE }) : r.abort());
    await page.goto(base + query);
    await page.waitForFunction(() => typeof state !== "undefined" && typeof D === "function" && D() && D().employees && D().employees.length, null, { timeout: 20000 });
    return { ctx, page, errors };
  };
  const W = "#hostlist-map-wrap";
  const tilesIn = (p, sel) => p.waitForFunction((sel) => document.querySelectorAll(`${sel} .leaflet-tile-loaded`).length > 0, sel, { timeout: 15000 });
  let failed = false;
  try {
    const a = await open("?demo");
    const p = a.page;
    await p.evaluate(() => { state.hostlist.view = "map"; D().activeBoardId = HOSTLIST_ID; return refreshAndRender(); });
    await p.waitForSelector(`${W} .hmap-icon`, { timeout: 15000 });
    await tilesIn(p, W);

    await step("the Host tab's map keeps Leaflet's layers inside its own box", async () => {
      const iso = await p.evaluate((W) => getComputedStyle(document.querySelector(`${W} .leaflet-container`)).isolation, W);
      assert.equal(iso, "isolate");
    });

    await step("a host record opened over the Host tab's map is in front of the tiles, pins and buttons", async () => {
      // a narrow window puts the record over the zoom buttons as well
      await p.setViewportSize({ width: 1100, height: 950 });
      await p.evaluate(() => openHostRecord("MKTH"));
      await p.waitForSelector("#modal-host:not(.hidden)");
      await p.waitForTimeout(500);
      const r = await coveredBy(p, "#modal-host", `${W} .leaflet-container`);
      assert.ok(!r.error, r.error);
      assert.deepEqual(r.lost, [], `${r.lost.length} of ${r.n} points showed the map through the record`);
      await p.evaluate(() => closeModal());
      await p.setViewportSize({ width: 1440, height: 950 });
    });

    await step("Overview's map is boxed in the same way", async () => {
      await p.evaluate(() => { D().activeBoardId = OVERVIEW_ID; return refreshAndRender(); });
      await p.waitForSelector(".hmap-mini .leaflet-container, .hmap .leaflet-container", { timeout: 15000 });
      const iso = await p.evaluate(() => [...document.querySelectorAll(".leaflet-container")].map((e) => getComputedStyle(e).isolation));
      assert.ok(iso.length >= 1);
      assert.ok(iso.every((v) => v === "isolate"), iso.join());
    });

    await step("the board's Map: Host record opens in front of the map; Escape closes the record, then the map", async () => {
      await p.evaluate(() => { D().activeBoardId = D().boards[0].id; return refreshAndRender(); });
      await p.waitForSelector("#btn-board-map:not(.hidden)");
      await p.click("#btn-board-map");
      await p.waitForSelector("#board-map-overlay .hmap-icon", { timeout: 15000 });
      await tilesIn(p, "#board-map-overlay");
      const row = p.locator("#board-map-overlay .hmap-side .hmap-row").first();
      await row.click();
      await p.locator("#board-map-overlay .hmap-card [data-record]").click();
      await p.waitForSelector("#modal-host:not(.hidden)");
      await p.waitForTimeout(500);
      const r = await coveredBy(p, "#modal-host", "#board-map-overlay .leaflet-container", "#board-map-overlay");
      assert.ok(!r.error, r.error);
      assert.deepEqual(r.lost, [], `${r.lost.length} of ${r.n} points showed the map through the record`);
      await p.keyboard.press("Escape");
      await p.waitForSelector("#modal-backdrop.hidden", { state: "attached" });
      assert.equal(await p.locator("#board-map-overlay").count(), 1, "the map is still open");
      await p.keyboard.press("Escape");
      await p.waitForSelector("#board-map-overlay", { state: "detached" });
    });
    assert.deepEqual(a.errors, []);
    await a.ctx.close();

    await step("left on the Host tab's Map, the next start shows What's new in front of the map", async () => {
      const b = await open("?demo&whatsnew", { before: () => { try { localStorage.setItem("manpower.hostView", "map"); } catch (e) { /* */ } } });
      const q = b.page;
      await q.waitForSelector("#modal-whatsnew:not(.hidden)", { timeout: 15000 });
      // the app opens on the Host tab's map, as when it was left there
      await q.evaluate(() => { D().activeBoardId = HOSTLIST_ID; return refreshAndRender(); });
      await q.waitForSelector(`${W} .hmap-icon`, { timeout: 15000 });
      await tilesIn(q, W);
      assert.equal(await q.locator("#modal-whatsnew:not(.hidden)").count(), 1, "What's new is still open");
      const r = await coveredBy(q, "#modal-whatsnew", `${W} .leaflet-container`);
      assert.ok(!r.error, r.error);
      assert.deepEqual(r.lost, [], `${r.lost.length} of ${r.n} points showed the map through What's new`);
      assert.deepEqual(b.errors, []);
      await b.ctx.close();
    });
  } catch (e) {
    failed = true;
  } finally {
    await browser.close();
    server.close();
  }
  process.exit(failed ? 1 : 0);
})();
