/* Acceptance run for the Map (host-map.js, host-pin.js), on the demo's sample data (/?demo):
     - the Host tab's third view, Map: Crew today by default, then Coverage and Engineers, remembered;
     - Crew today counts the same people as the day's plans, hosts close together merge into a group that zooms in;
     - Coverage's at-risk count is the Skills matrix's for the same hosts; the short ones are listed;
     - Engineers: the engineer whose hosts are farthest apart comes first, a click shows only theirs;
     - Not on map: Place pin by clicking the map, or by pasting a position; the host leaves the list;
     - the host form: a link with a position moves the pin, a search link clears a pin read from the old link;
     - Filters → Location → Not on map; More → Show on the map;
     - the board's Map button shows only that board's hosts and closes with Escape;
     - Overview → Map, after the KPI tiles and before By board: a card per board in scope (a click shows only that
       board), Combined / Side by side / A vs B, the three layers (remembered), a site opening the Host tab's Map; no
       map left in Host coverage; Expand filling the window, the wheel zooming it there, Escape and Close; expanded, a side panel (board chips, a board card narrowing only the map, search, a site's card, fold, Open on Host tab);
     - a viewer gets no Place pin; Thai shows no new English; at 390 px nothing scrolls sideways, and Overview's
       map is one folded line until tapped.
   The map tiles come from the internet and are blocked here: the pins, lines and lists do not need them.
     NODE_PATH=$(npm root -g) node tests/e2e/host-map.e2e.js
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

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const open = async (query, viewport = { width: 1440, height: 950 }) => {
    const ctx = await browser.newContext({ viewport });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await page.goto(base + query);
    await page.waitForFunction(() => typeof state !== "undefined" && typeof D === "function" && D() && D().employees && D().employees.length, null, { timeout: 20000 });
    return { ctx, page, errors };
  };
  const W = "#hostlist-map-wrap";
  const goMap = async (p) => {
    await p.evaluate(() => { state.hostlist.view = "map"; D().activeBoardId = HOSTLIST_ID; return refreshAndRender(); });
    await p.waitForSelector(`${W} .hmap-icon`, { timeout: 15000 });
    await p.waitForTimeout(500);
  };
  const tile = (p, i) => p.locator(`${W} .hmap-side .hmap-tiles > div`).nth(i).locator("b").innerText();
  const layer = async (p, k) => { await p.click(`${W} [data-layer="${k}"]`); await p.waitForTimeout(400); };
  let failed = false;
  try {
    const a = await open("?demo");
    const p = a.page;
    await goMap(p);

    await step("Map is the Host tab's third view; Crew today is the first layer", async () => {
      const views = await p.locator("#hostlist-views button").allInnerTexts();
      assert.deepEqual(views.map((t) => t.trim()), ["List", "Skills matrix", "Map"]);
      assert.equal(await p.locator("#hostlist-list-wrap").isHidden(), true);
      const layers = await p.locator(`${W} [data-layer]`).allInnerTexts();
      assert.deepEqual(layers.map((t) => t.trim()), ["Crew today", "Coverage", "Engineers"]);
      assert.equal(await p.locator(`${W} [data-layer="crew"]`).getAttribute("aria-pressed"), "true");
      assert.equal(await p.locator(`${W} .leaflet-container`).count(), 1, "Leaflet started from vendor/");
    });

    await step("Crew today counts the people of the day's plans, at the hosts the list shows", async () => {
      const expected = await p.evaluate(() => D().boards.reduce((n, b) => n + mapPlanOf(b.id, state.date).missions.filter((m) => !m.hidden && String(m.host || "").trim()).reduce((s, m) => s + m.members.length, 0), 0));
      assert.ok(expected > 0);
      assert.equal(Number(await tile(p, 0)), expected);
      const rows = await p.locator(`${W} .hmap-side .hmap-rows`).first().locator(".hmap-row").count();
      assert.ok(rows > 10, `${rows} hosts listed`);
      // the biggest site first
      assert.match(await p.locator(`${W} .hmap-side .hmap-row`).first().innerText(), /MKTH/);
    });

    await step("Day and Night split the count; the night count matches the plans", async () => {
      const night = await p.evaluate(() => D().boards.reduce((n, b) => n + mapPlanOf(b.id, state.date).missions.filter((m) => !m.hidden && m.shift === "night").reduce((s, m) => s + m.members.length, 0), 0));
      assert.equal(Number(await tile(p, 2)), night);
      await p.click(`${W} [data-shift="night"]`);
      await p.waitForTimeout(300);
      assert.equal(Number(await tile(p, 0)), night);
      await p.click(`${W} [data-shift="all"]`);
      await p.waitForTimeout(300);
    });

    await step("hosts close together merge into a group, and a click on it zooms in", async () => {
      await p.evaluate(() => { const v = document.querySelector("#hostlist-map-wrap .leaflet-container"); return v && v._leaflet_id; });
      const groups = p.locator(`${W} .hmap-group`);
      assert.ok(await groups.count() >= 1, "at least one group at the first view");
      assert.match(await groups.first().locator(".hmap-count").innerText(), /^\d+ hosts$/);
      const before = await p.locator(`${W} .hmap-bub`).count();
      await groups.first().click();
      await p.waitForTimeout(700);
      assert.ok(await p.locator(`${W} .hmap-bub`).count() > before, "more single hosts after zooming in");
      await p.locator(`${W} .hmap-fit a`).click();
      await p.waitForTimeout(500);
    });

    await step("a row opens the host's card: missions, Open in Google Maps (the pasted link), Host record", async () => {
      await p.locator(`${W} .hmap-side .hmap-row`, { hasText: "MKTH" }).first().click();
      await p.waitForSelector(`${W} .hmap-card h4`);
      assert.equal((await p.locator(`${W} .hmap-card h4`).innerText()).trim(), "MKTH");
      const missions = await p.locator(`${W} .hmap-card .hmap-mrow`).count();
      assert.ok(missions >= 10, `${missions} missions at MKTH`);
      const href = await p.locator(`${W} .hmap-card a.btn`, { hasText: "Open in Google Maps" }).getAttribute("href");
      assert.match(href, /^https:\/\/www\.google\.com\/maps\/place\/MKTH/);
      assert.equal(await p.locator(`${W} .hmap-card [data-record="MKTH"]`).count(), 1);
      await p.locator(`${W} [data-back]`).click();
    });

    await step("Coverage: the at-risk count is the Skills matrix's for the same hosts; short hosts are listed", async () => {
      await layer(p, "coverage");
      const matrixRisk = await p.evaluate(() => hostMatrixRows().filter((m) => m.x.atRisk).length);
      assert.equal(Number(await tile(p, 0)), matrixRisk);
      assert.ok(matrixRisk > 0);
      assert.ok(await p.locator(`${W} .hmap-dia`).count() >= 1, "a red diamond on the map");
      assert.ok(Number(await tile(p, 1)) >= 1, "short today");
      assert.ok(await p.locator(`${W} .hmap-area-lbl`).count() >= 3, "service areas are labelled");
      assert.match(await p.locator(`${W} .hmap-side`).innerText(), /between boards/i, "the loan between boards");
      assert.equal(await p.evaluate(() => localStorage.getItem("manpower.mapLayer")), "coverage", "the layer is remembered");
    });

    await step("Engineers: the farthest apart first, with the distance; a click shows only theirs", async () => {
      await layer(p, "engineers");
      const first = p.locator(`${W} .hmap-side [data-eng]`).first();
      assert.match(await first.innerText(), /Jirayu\.S[\s\S]*\b10[0-9] km/);
      const kms = await p.locator(`${W} .hmap-side [data-eng] .hmap-rnum`).allInnerTexts();
      const nums = kms.map((t) => parseInt(t, 10)).filter((n) => !Number.isNaN(n));
      assert.deepEqual(nums, nums.slice().sort((x, y) => y - x), "sorted by distance");
      await first.click();
      await p.waitForTimeout(500);
      assert.equal(await p.locator(`${W} .hmap-side [data-eng][aria-pressed="true"]`).count(), 1);
      assert.ok(await p.locator(`${W} .hmap-eng.is-dim`).count() > 0, "other engineers' hosts are dimmed");
      assert.match(await p.locator(`${W} .hmap-side`).innerText(), /RYGTH\.\d\d\.0107/, "one mission at several hosts is listed");
      await p.locator(`${W} .hmap-side .hmap-sec [data-eng]`).click();
      await layer(p, "crew");
    });

    await step("Not on map lists the hosts without a pin; Place pin by clicking the map saves a placed pin", async () => {
      const side = await p.locator(`${W} .hmap-side`).innerText();
      assert.match(side, /not on map/i);
      assert.match(side, /Hirota and Sumida/);
      assert.match(side, /Alpha Industry/);
      // Hirota and Sumida has no pin of its own: it is drawn at LCB's base (approximate) and listed under Not on map as that
      const notOnMap = p.locator(`${W} .hmap-side .hmap-row`, { hasText: "Hirota and Sumida" }).filter({ hasText: "Shown at its area's base" });
      assert.equal(await notOnMap.count(), 1, "listed under Not on map, shown at its area's base");
      await notOnMap.click();
      await p.locator(`${W} .hmap-card [data-place]`, { hasText: "Place pin" }).click();
      await p.waitForSelector(`${W} .hmap-place:not(.hidden)`);
      assert.equal(await p.locator(`${W} [data-save-place]`).isDisabled(), true, "nothing to save before a click");
      const box = await p.locator(`${W} .hmap-map`).boundingBox();
      await p.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.6);
      await p.waitForTimeout(200);
      assert.equal(await p.locator(`${W} .hmap-place-text .hmap-coords`).count(), 1, "the position is shown");
      await p.locator(`${W} [data-save-place]`).click();
      await p.waitForFunction(() => { const h = D().hosts.find((x) => x.name === "Hirota and Sumida"); return h && h.lat != null; });
      const rec = await p.evaluate(() => D().hosts.find((x) => x.name === "Hirota and Sumida"));
      assert.equal(rec.pinSource, "placed");
      assert.ok(rec.lat > 5 && rec.lat < 21 && rec.lng > 97 && rec.lng < 106, `${rec.lat}, ${rec.lng} is in Thailand`);
      await p.waitForTimeout(400);
      assert.doesNotMatch(await p.locator(`${W} .hmap-side`).innerText(), /Hirota and Sumida[\s\S]*Link has no position/);
      assert.equal(await p.locator(`${W} .hmap-side .hmap-row`, { hasText: "Hirota and Sumida" }).filter({ hasText: "Shown at its area's base" }).count(), 0, "off the Not on map list");
    });

    await step("Place pin also takes a pasted position", async () => {
      await p.evaluate(() => openHostMapAt("Alpha Industry", { place: true }));
      await p.waitForSelector(`${W} .hmap-place:not(.hidden)`);
      await p.locator(`${W} .hmap-paste`).fill("13.4402, 101.0105");
      await p.locator(`${W} .hmap-paste`).press("Enter");
      await p.locator(`${W} [data-save-place]`).click();
      await p.waitForFunction(() => { const h = D().hosts.find((x) => x.name === "Alpha Industry"); return h && h.lat === 13.4402 && h.lng === 101.0105; });
    });

    await step("the host form: a new link with a position moves the pin; a search link clears a pin read from a link", async () => {
      const save = async (url) => {
        await p.evaluate(() => openHostModal("Sakuda"));
        await p.locator("#form-host [name=mapUrl]").fill(url);
        await p.locator("#form-host button[type=submit]").click();
        await p.waitForTimeout(600);
        await p.evaluate(() => closeModal());
        return p.evaluate(() => { const h = D().hosts.find((x) => x.name === "Sakuda"); return [h.lat, h.lng, h.pinSource]; });
      };
      assert.deepEqual(await save("https://www.google.com/maps/place/Sakuda/@13.07,100.93,17z/data=!3d13.0712!4d100.9321"), [13.0712, 100.9321, "link"]);
      assert.deepEqual(await save("https://www.google.com/maps/search/?api=1&query=Sakuda"), [null, null, null]);
      // Kodama's pin was placed by hand: a new link without a position keeps it
      await p.evaluate(() => openHostModal("Kodama คลองส่งน้ำ (6)"));
      await p.locator("#form-host [name=mapUrl]").fill("https://www.google.com/maps/search/?api=1&query=Kodama");
      await p.locator("#form-host button[type=submit]").click();
      await p.waitForTimeout(600);
      await p.evaluate(() => closeModal());
      assert.deepEqual(await p.evaluate(() => { const h = D().hosts.find((x) => x.name.startsWith("Kodama")); return [h.lat, h.pinSource]; }), [13.711, "placed"]);
    });

    await step("Filters → Location → Not on map; the host record's More has Show on the map / Place pin", async () => {
      await p.evaluate(() => { state.hostlist.filters.location = ["nopin"]; state.hostlist.view = "list"; renderHostRows(); });
      const names = await p.locator("#hostlist-body tr").evaluateAll((rs) => rs.map((r) => r.dataset.host));
      assert.ok(names.includes("Sakuda"), names.join(", "));
      assert.ok(!names.includes("MKTH"));
      await p.evaluate(() => { state.hostlist.filters.location = []; renderHostRows(); return openHostRecord("MKTH"); });
      await p.locator("#btn-hr-more").click();
      await p.locator("#btn-hr-onmap").click();
      await p.waitForSelector(`${W}:not(.hidden) .hmap-card h4`);
      assert.equal((await p.locator(`${W} .hmap-card h4`).innerText()).trim(), "MKTH");
    });

    await step("the board's Map button: that board's hosts only, on the day on screen; Escape closes it", async () => {
      await p.evaluate(() => { D().activeBoardId = "b2"; return refreshAndRender(); });
      await p.waitForSelector("#btn-board-map:not(.hidden)");
      await p.click("#btn-board-map");
      await p.waitForSelector("#board-map-overlay .hmap-icon", { timeout: 15000 });
      await p.waitForTimeout(400);
      assert.match(await p.locator("#board-map-title").innerText(), /^Map · Rayong · /);
      const names = await p.evaluate(() => boardMapModel.hosts.map((h) => h.name));
      const rayong = await p.evaluate(() => [...new Set(mapPlanOf("b2", state.date).missions.filter((m) => !m.hidden).map((m) => (hostRecordOf(m.host) || { name: m.host }).name))]);
      assert.deepEqual(names.slice().sort(), rayong.slice().sort());
      assert.ok(!names.includes("MKTH"), "no Non-Rayong host");
      await p.keyboard.press("Escape");
      await p.waitForSelector("#board-map-overlay", { state: "detached" });
    });

    const ovOpen = async () => {
      await p.evaluate(() => { setOvBoard([]); D().activeBoardId = OVERVIEW_ID; return refreshAndRender(); });
      await p.waitForSelector(".ov-map-sec .hmap-bcard, .ov-map-sec .hmap-icon", { timeout: 15000 });
      await p.waitForTimeout(500);
    };
    await step("Overview → Map sits after the KPI tiles and before By board; Host coverage has no map of its own", async () => {
      await ovOpen();
      const order = await p.evaluate(() => [...document.querySelectorAll("#overview-panel > *")].map((e) => e.classList.contains("ov-kpi-row") ? "KPI" : (e.querySelector(":scope > h3") || {}).textContent || ""));
      const kpi = order.indexOf("KPI"), map = order.findIndex((t) => t.trim() === "Map"), byBoard = order.findIndex((t) => /^By board/.test(t.trim()));
      assert.ok(kpi > -1 && map === kpi + 1 && byBoard === map + 1, JSON.stringify(order));
      assert.equal(await p.locator(".ov-host-map").count(), 0);
      assert.equal(await p.locator(".ov-section", { hasText: "Host coverage" }).locator(".hmap").count(), 0);
    });

    await step("Overview → Map: a card per board with its numbers; a card shows only that board", async () => {
      const cards = await p.locator(".ov-map-sec .hmap-bcard > b").allInnerTexts();
      assert.deepEqual(cards.map((t) => t.trim()).sort(), ["Non-Rayong", "Rayong"]);
      const card = p.locator(".ov-map-sec .hmap-bcard", { hasText: "Rayong" }).filter({ hasNotText: "Non-Rayong" });
      const out = await p.evaluate(() => boardStats("b2").assigned);
      assert.match(await card.innerText(), new RegExp(`\\b${out}\\s+out`), "the card's people out is the board's Deployed");
      await card.click();
      await p.waitForFunction(() => (state.overview.boardIds || []).join() === "b2");
      await p.waitForTimeout(500);
      assert.deepEqual((await p.locator(".ov-map-sec .hmap-bcard > b").allInnerTexts()).map((t) => t.trim()), ["Rayong"]);
      assert.equal(await p.locator('.ov-map-sec [aria-label="Map view"]').count(), 0, "no view switch for one board");
    });

    await step("Overview → Map: Side by side is one map per board; A vs B adds the differences; the view is remembered", async () => {
      await ovOpen();
      await p.locator('.ov-map-sec [data-k="side"]').click();
      await p.waitForSelector(".ov-map-sec .ov-map-cell .hmap-icon", { timeout: 15000 });
      assert.equal(await p.locator(".ov-map-sec .ov-map-cell").count(), 2);
      assert.match(await p.locator(".ov-map-sec .ov-map-cellhead").first().innerText(), /utilized[\s\S]*out[\s\S]*missions/);
      assert.equal(await p.locator(".ov-map-sec .ov-map-cmp:not(.hidden)").count(), 0);
      await p.locator('.ov-map-sec [data-k="vs"]').click();
      await p.waitForSelector(".ov-map-sec .ov-map-cmp:not(.hidden)");
      assert.match(await p.locator(".ov-map-sec .ov-map-cmp").innerText(), /utilized[\s\S]*vs/i);
      assert.equal(JSON.parse(await p.evaluate(() => localStorage.getItem("manpower.ovMap"))).view, "vs");
      await p.locator('.ov-map-sec [data-k="together"]').click();
      await p.waitForTimeout(500);
      assert.equal(await p.locator(".ov-map-sec .ov-map-cell").count(), 0);
    });

    await step("Overview → Map: the Host tab's layers; a site opens the Host tab's Map on it (by keyboard)", async () => {
      const layers = await p.locator('.ov-map-sec [aria-label="Map layer"] button').allInnerTexts();
      assert.deepEqual(layers.map((t) => t.trim()), ["Crew today", "Coverage", "Engineers", "Manpower"], "the Overview adds Manpower (area-map.e2e.js)");
      await p.locator('.ov-map-sec [data-k="coverage"]').click();
      await p.waitForSelector(".ov-map-sec .hmap-mark");
      assert.ok(await p.locator(".ov-map-sec .hmap-dia").count() >= 1, "at-risk sites are marked");
      await p.locator('.ov-map-sec [data-k="engineers"]').click();
      await p.waitForSelector(".ov-map-sec .hmap-eng");
      await p.locator('.ov-map-sec [data-k="crew"]').click();
      await p.waitForSelector(".ov-map-sec .hmap-bub, .ov-map-sec .hmap-group");
      await p.locator(".ov-map-sec .hmap-fit a").click();
      await p.waitForTimeout(400);
      await p.locator('.ov-map-sec [data-k="coverage"]').click();
      await p.waitForSelector(".ov-map-sec .hmap-mark");
      const mk = p.locator(".ov-map-sec .leaflet-marker-icon").filter({ has: p.locator(".hmap-mark") }).first();
      const title = await mk.getAttribute("title");
      await mk.focus();
      await p.keyboard.press("Enter");
      await p.waitForSelector(`${W}:not(.hidden) .hmap-card h4`, { timeout: 15000 });
      assert.ok(title.startsWith((await p.locator(`${W} .hmap-card h4`).innerText()).trim()), title);
      await p.evaluate(() => { localStorage.removeItem("manpower.ovMap"); });
    });

    await step("Thai: nothing new in English on the map", async () => {
      await p.evaluate(() => I18N.setLang("th"));
      await p.waitForTimeout(300);
      const before = await p.evaluate(() => I18N.missing());
      if (await p.locator(`${W} [data-back]`).count()) await p.locator(`${W} [data-back]`).click();
      for (const k of ["crew", "coverage", "engineers"]) { await layer(p, k); await p.waitForTimeout(300); }
      await layer(p, "crew");
      await p.locator(`${W} .hmap-side .hmap-row`).first().click();
      await p.waitForTimeout(300);
      // Overview's map too, with each view
      await p.evaluate(() => { D().activeBoardId = OVERVIEW_ID; return refreshAndRender(); });
      await p.waitForSelector(".ov-map-sec .hmap-bcard", { timeout: 15000 });
      for (const k of ["side", "vs", "together"]) { await p.locator(`.ov-map-sec [data-k="${k}"]`).click(); await p.waitForTimeout(500); }
      await p.locator(".ov-map-sec .ov-map-expand").click(); await p.waitForSelector(".ov-map-sec .hmap-sidebox .hmap-row");
      await p.locator(".ov-map-sec .hmap-bcard").first().click(); await p.waitForTimeout(300);
      await p.locator(".ov-map-sec .hmap-sidebox .hmap-row").first().click(); await p.waitForTimeout(300);
      await p.keyboard.press("Escape"); await p.waitForTimeout(300);
      const mine = (await p.evaluate(() => I18N.missing())).filter((m) => !before.includes(m));
      assert.deepEqual(mine, [], mine.join(" | "));
      await p.evaluate(() => { I18N.setLang("en"); localStorage.removeItem("manpower.ovMap"); });
    });

    await step("Overview → Map: Expand fills the window, the wheel zooms it there, and Escape puts it back", async () => {
      await p.evaluate(() => { D().activeBoardId = OVERVIEW_ID; return refreshAndRender(); });
      await p.waitForSelector(".ov-map-sec .hmap-icon", { timeout: 15000 });
      const spread = () => p.evaluate(() => { const m = [...document.querySelectorAll(".ov-map-sec .leaflet-marker-icon")].map((e) => e.getBoundingClientRect()); let d = 0; for (const a of m) for (const b of m) d = Math.max(d, Math.hypot(a.x - b.x, a.y - b.y)); return Math.round(d); });
      const centre = async () => { const bb = await p.locator(".ov-map-sec .hmap-map").boundingBox(); await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); };
      // in the Overview the wheel is the page's
      let before = await spread(); await centre(); await p.mouse.wheel(0, -300); await p.waitForTimeout(600);
      assert.equal(await spread(), before, "the wheel does not zoom the map in the Overview");
      await p.locator(".ov-map-sec .ov-map-expand").click();
      await p.waitForSelector(".ov-map-sec.is-max");
      await p.waitForTimeout(500);
      const r = await p.evaluate(() => { const s = document.querySelector(".ov-map-sec").getBoundingClientRect(), m = document.querySelector(".ov-map-sec .hmap-map").getBoundingClientRect(); return { w: s.width, h: s.height, x: s.x, y: s.y, mh: m.height, vw: innerWidth, vh: innerHeight }; });
      assert.deepEqual([r.x, r.y, r.w, r.h], [0, 0, r.vw, r.vh], "the section fills the window");
      assert.ok(r.mh > r.vh * 0.6, `the map takes most of the height (${r.mh} of ${r.vh})`);
      assert.deepEqual((await p.locator(".ov-map-sec .ov-map-size button").allInnerTexts()).map((t) => t.trim()), ["Full screen", "Close"]);
      before = await spread(); await centre(); await p.mouse.wheel(0, -400); await p.waitForTimeout(800);
      assert.notEqual(await spread(), before, "the wheel zooms the expanded map");
      await p.keyboard.press("Escape");
      await p.waitForSelector(".ov-map-sec:not(.is-max) .ov-map-expand");
      await p.locator(".ov-map-sec .ov-map-expand").click();
      await p.locator(".ov-map-sec .ov-map-unmax").click();
      await p.waitForSelector(".ov-map-sec:not(.is-max) .ov-map-expand");
    });

    await step("Overview → Map expanded: a side panel to explore; a board card narrows only the map; a site's card opens in the panel", async () => {
      await p.locator(".ov-map-sec .ov-map-expand").click();
      const S = ".ov-map-sec .hmap-sidebox";
      await p.waitForSelector(`${S} .hmap-row`);
      assert.deepEqual((await p.locator(`${S} .hmap-chip`).allInnerTexts()).map((t) => t.trim()), ["Non-Rayong", "Rayong"]);
      const all = await p.locator(`${S} .hmap-row`).count();
      // a board's card shows only that board on this map; the Overview's boards are not changed
      await p.locator(".ov-map-sec .hmap-bcard", { hasText: "Rayong" }).filter({ hasNotText: "Non-Rayong" }).click();
      await p.waitForSelector(`${S} .hmap-chip-all`);
      assert.deepEqual(await p.evaluate(() => state.overview.boardIds), [], "the page's boards are untouched");
      assert.equal(await p.locator(".ov-map-sec.is-max").count(), 1);
      assert.equal(await p.locator('.ov-map-sec [aria-label="Map view"]').count(), 1, "Combined / Side by side / A vs B stay");
      assert.deepEqual((await p.locator(`${S} .hmap-chip.is-on`).allInnerTexts()).map((t) => t.trim()), ["Rayong"]);
      const few = await p.locator(`${S} .hmap-row`).count();
      assert.ok(few > 0 && few < all, `${few} of ${all} hosts`);
      await p.locator(`${S} .hmap-chip-all`).click();
      await p.waitForFunction((n) => document.querySelectorAll(".ov-map-sec .hmap-sidebox .hmap-row").length === n, all);
      // a chip hides a board; the last one stays on
      await p.locator(`${S} .hmap-chip`, { hasText: "Non-Rayong" }).click();
      await p.locator(`${S} .hmap-chip`, { hasText: "Rayong" }).filter({ hasNotText: "Non-Rayong" }).click();
      assert.deepEqual((await p.locator(`${S} .hmap-chip.is-on`).allInnerTexts()).map((t) => t.trim()), ["Rayong"], "one board stays on");
      await p.locator(`${S} .hmap-chip-all`).click();
      // search narrows the list
      const name = (await p.locator(`${S} .hmap-row .hmap-rname > span`).first().innerText()).trim();
      await p.locator(`${S} .hmap-search input`).fill(name.slice(0, 4).toLowerCase());
      assert.ok(await p.locator(`${S} .hmap-row`).count() < all, "search narrows the list");
      await p.locator(`${S} .hmap-search input`).fill("");
      // a site opens its card in the panel, the map stays; ← All hosts goes back
      const mk = p.locator(".ov-map-sec .leaflet-marker-icon").filter({ has: p.locator(".hmap-bub") }).first();
      const title = await mk.getAttribute("title");
      await mk.focus(); await p.keyboard.press("Enter");
      await p.waitForSelector(`${S} .hmap-card h4`);
      assert.ok(title.startsWith((await p.locator(`${S} .hmap-card h4`).innerText()).trim()), title);
      assert.equal(await p.locator(".ov-map-sec.is-max").count(), 1, "still expanded");
      assert.equal(await p.locator(`${S} [data-open-host]`).count(), 1, "Open on Host tab is offered");
      await p.locator(`${S} [data-back]`).click();
      await p.waitForSelector(`${S} .hmap-row`);
      // the panel folds away for the whole map
      const w = async () => (await p.locator(".ov-map-sec .hmap-map").boundingBox()).width;
      const w0 = await w();
      await p.locator(".ov-map-sec .hmap-fold").click(); await p.waitForTimeout(300);
      assert.ok(await w() > w0 + 200, "folded: the map is wider");
      await p.locator(".ov-map-sec .hmap-fold").click();
      // Open on Host tab leaves the expanded map
      await p.locator(`${S} .hmap-row`).first().click();
      await p.locator(`${S} [data-open-host]`).click();
      await p.waitForSelector(`${W}:not(.hidden) .hmap-card h4`, { timeout: 15000 });
      assert.equal(await p.locator(".ov-map-sec.is-max").count(), 0);
      await p.evaluate(() => { D().activeBoardId = OVERVIEW_ID; return refreshAndRender(); });
      await p.waitForSelector(".ov-map-sec:not(.is-max) .ov-map-expand", { timeout: 15000 });
    });

    await step("no page errors", async () => { assert.deepEqual(a.errors, []); });
    await a.ctx.close();

    await step("a viewer sees the map and the cards, but no Place pin and no Read pins", async () => {
      const v = await open("?demo&role=viewer");
      await goMap(v.page);
      await v.page.locator(`${W} .hmap-side .hmap-row`).first().click();
      await v.page.waitForSelector(`${W} .hmap-card`);
      assert.equal(await v.page.locator(`${W} [data-place]`).count(), 0);
      assert.equal(await v.page.locator(`${W} [data-read-links]`).count(), 0);
      assert.equal(await v.page.locator(`${W} .hmap-card a.btn`, { hasText: "Open in Google Maps" }).count(), 1);
      await v.ctx.close();
    });

    await step("at 390 px the map and its list stack, and nothing scrolls sideways", async () => {
      const m = await open("?demo", { width: 390, height: 844 });
      await goMap(m.page);
      const { sw, cw } = await m.page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      assert.ok(sw <= cw, `page ${sw}px wide in a ${cw}px window`);
      const mapBox = await m.page.locator(`${W} .hmap-map`).boundingBox(), side = await m.page.locator(`${W} .hmap-side`).boundingBox();
      assert.ok(side.y >= mapBox.y + mapBox.height - 1, "the list is under the map");
      // Overview: the map is one line until tapped, and nothing of it is made before
      await m.page.evaluate(() => { D().activeBoardId = OVERVIEW_ID; return refreshAndRender(); });
      await m.page.waitForSelector(".ov-map-sec .ov-map-fold");
      const out = await m.page.evaluate(() => D().boards.reduce((n, b) => n + boardStats(b.id).assigned, 0));
      assert.equal((await m.page.locator(".ov-map-fold").innerText()).replace(/\s+/g, " ").replace("›", "").trim(), `Map · 2 boards · ${out} out`);
      assert.equal(await m.page.locator(".ov-map-sec .hmap").count(), 0, "no map made while folded");
      await m.page.locator(".ov-map-fold").click();
      await m.page.waitForSelector(".ov-map-sec .hmap-icon", { timeout: 15000 });
      const { sw2, cw2 } = await m.page.evaluate(() => ({ sw2: document.documentElement.scrollWidth, cw2: document.documentElement.clientWidth }));
      assert.ok(sw2 <= cw2, `Overview ${sw2}px wide in a ${cw2}px window`);
      await m.page.locator(".ov-map-hide").click();
      await m.page.waitForSelector(".ov-map-sec .ov-map-fold");
      await m.ctx.close();
    });
  } catch (e) {
    failed = true;
  } finally {
    await browser.close();
    server.close();
  }
  process.exit(failed ? 1 : 0);
})();
