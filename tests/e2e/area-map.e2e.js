/* Acceptance run for service areas on the map (migration-2026-12-02-area-pins.sql, area-map.js, host-map.js's Manpower
   layer), on the demo's sample data (/?demo):
     - Settings → Service areas: the area as its pill, a Location column, People / Hosts / Open missions as links,
       a quiet ⋯; the location panel reads a pasted link, places the pin by clicking the map, puts it at the middle
       of the area's hosts, removes it, and saves it; a number opens that list filtered to the area;
     - Overview → Map → Manpower: one bubble per area on the map with people on the roster, the side list's total
       and an area's card the same as the rosters, the ring split by contract or today's status, lines to hosts in
       other areas and reach rings, an area on the small map opening the Manpower tab's Map;
     - Today | Period on the Overview map for a role with History (averages over the Period's range), not for one
       without;
     - the Manpower tab's Map: Filters apply, an area lists its people, a name opens the Profile;
     - a host without a pin drawn at its area's base, free people ranked by distance from their base, the board
       Excel's km from Base;
     - no area located (or the migration not run): Settings says so and the layer shows its empty state;
     - Thai shows none of the new text in English; at 390 px nothing scrolls sideways.
   The map tiles come from the internet and are blocked here: the markers, lines and lists do not need them.
     NODE_PATH=$(npm root -g) node tests/e2e/area-map.e2e.js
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
  const open = async (query, { viewport = { width: 1440, height: 950 }, lang = "en", init = null } = {}) => {
    const ctx = await browser.newContext({ viewport });
    await ctx.addInitScript(([l, i]) => { try { localStorage.setItem("manpower.lang", l); if (i) for (const [k, v] of Object.entries(i)) localStorage.setItem(k, v); } catch (e) { /* none */ } }, [lang, init]);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await page.goto(base + query);
    await page.waitForFunction(() => typeof state !== "undefined" && typeof D === "function" && D() && D().employees && D().employees.length, null, { timeout: 20000 });
    return { ctx, page, errors };
  };
  const OV = ".ov-map-sec";
  const goOverviewMap = async (p, prefs) => {
    await p.evaluate((pr) => { localStorage.setItem("manpower.ovMap", JSON.stringify(pr)); D().activeBoardId = OVERVIEW_ID; return refreshAndRender(); }, prefs);
    await p.waitForSelector(`${OV} .leaflet-container`, { timeout: 15000 });
    await p.waitForTimeout(800);
  };
  const tile = (p, scope, i) => p.locator(`${scope} .hmap-side .hmap-tiles > div`).nth(i).locator("b").innerText();
  let failed = false;
  try {
    const a = await open("?demo");
    const p = a.page;

    await step("Settings → Service areas: the area as its pill, its Location, the numbers as links, a quiet ⋯", async () => {
      await p.evaluate(() => openSettingsView("areas"));
      await p.waitForSelector("#settings-areas tr.sv-trow");
      assert.deepEqual((await p.locator("#settings-areas th").allInnerTexts()).map((t) => t.trim()).filter(Boolean), ["Area", "Location", "People", "Hosts", "Open missions"]);
      const lcb = p.locator('#settings-areas tr.sv-trow[data-key="a-lcb"]');
      assert.equal(await lcb.locator(".sv-pill-input").inputValue(), "LCB");
      assert.equal(await lcb.locator(".sv-pill-input").evaluate((e) => getComputedStyle(e).backgroundColor), "rgb(244, 163, 192)", "the name box is the pill, in the area's colour");
      assert.match(await lcb.locator(".sv-loc").innerText(), /On map\s*·\s*from link/);
      assert.match(await p.locator('#settings-areas tr.sv-trow[data-key="a-benz"] .sv-loc').innerText(), /middle of its hosts/);
      assert.match(await p.locator('#settings-areas tr.sv-trow[data-key="a-well"] .sv-loc').innerText(), /Add location/);
      assert.match(await p.locator("#settings-areas .sv-loc-note").innerText(), /7 of 8 areas on the map/);
      assert.equal(await p.locator("#settings-areas .sv-del").count(), 0, "no red Delete in the lines");
      assert.equal(await lcb.locator(".sv-num-link").count(), 3, "People, Hosts and Open missions are links");
      await lcb.locator(".sv-more").click();
      assert.deepEqual((await p.locator("#context-menu .ctx-item").allInnerTexts()).map((t) => t.trim()), ["Change location…", await p.evaluate(() => `Move ${D().employees.filter((e) => e.areaId === "a-lcb").length} people and delete…`)]);
      await p.keyboard.press("Escape");
      await p.evaluate(() => hideContextMenu());
    });

    await step("a pasted link gives the pin; Use the middle of its hosts is off for an area with none on the map; Save stores it", async () => {
      await p.locator('#settings-areas tr.sv-trow[data-key="a-well"] .sv-loc').click();
      await p.waitForSelector("#modal-area-loc:not(.hidden)");
      assert.equal(await p.locator("#area-loc-name").innerText(), "Wellgrow");
      assert.equal(await p.locator("#area-loc-middle").isDisabled(), true);
      await p.locator("#form-area-loc [name=mapUrl]").fill("https://www.google.com/maps/place/Wellgrow/@13.58,101.05,15z/data=!3d13.5801!4d101.0502");
      await p.waitForFunction(() => /Pin read from the link: 13\.58010, 101\.05020/.test(document.querySelector("#area-loc-read").textContent));
      await p.waitForSelector("#area-loc-map .hmap-pin");
      assert.match(await p.locator("#area-loc-open").getAttribute("href"), /query=13\.580100,101\.050200/);
      await p.locator("#area-loc-save").click();
      await p.waitForSelector("#modal-area-loc", { state: "hidden" });
      const row = await p.evaluate(() => D().areas.find((x) => x.id === "a-well"));
      assert.deepEqual([row.lat, row.lng, row.pinSource], [13.5801, 101.0502, "link"]);
      assert.match(await p.locator('#settings-areas tr.sv-trow[data-key="a-well"] .sv-loc').innerText(), /On map\s*·\s*from link/);
      assert.match(await p.locator("#settings-areas .sv-loc-note").innerText(), /Every area is on the map/);
    });

    await step("the middle of its hosts, then Place pin by clicking the map: the pin saved as placed", async () => {
      await p.locator('#settings-areas tr.sv-trow[data-key="a-lcb"] .sv-loc').click();
      await p.waitForSelector("#modal-area-loc:not(.hidden) #area-loc-map .hmap-pin");
      const mid = p.locator("#area-loc-middle");
      assert.match(await mid.innerText(), /Use the middle of its \d+ hosts/);
      await mid.click();
      assert.match(await p.locator("#area-loc-read").innerText(), /At the middle of its hosts/);
      const want = await p.evaluate(() => AreaMap.middleOf(D().hosts.filter((h) => h.areaId === "a-lcb" && !h.archived && h.lat != null)));
      await p.locator("#area-loc-place").click();
      assert.equal(await p.locator("#area-loc-place").getAttribute("aria-pressed"), "true");
      const box = await p.locator("#area-loc-map").boundingBox();
      await p.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.6);
      assert.match(await p.locator("#area-loc-read").innerText(), /Placed on the map/);
      await p.locator("#area-loc-save").click();
      await p.waitForSelector("#modal-area-loc", { state: "hidden" });
      const row = await p.evaluate(() => D().areas.find((x) => x.id === "a-lcb"));
      assert.equal(row.pinSource, "placed");
      assert.ok(Math.abs(row.lat - want.lat) < 0.2 && Math.abs(row.lng - want.lng) < 0.2, "placed near the middle of its hosts");
    });

    await step("an area's own reach rings: shown on the panel's map, a wrong pair refused, saved and listed", async () => {
      await p.locator('#settings-areas tr.sv-trow[data-key="a-lcb"] .sv-loc').click();
      await p.waitForSelector("#modal-area-loc:not(.hidden) #area-loc-map .hmap-pin");
      const f = (n) => p.locator(`#form-area-loc [name=${n}]`);
      assert.equal(await f("ringInner").getAttribute("placeholder"), "10");
      assert.equal(await f("ringOuter").getAttribute("placeholder"), "20");
      const circles = () => p.locator("#area-loc-map path.area-loc-ring").count();
      assert.equal(await circles(), 2, "the default rings around the pin");
      await f("ringInner").fill("30");
      await f("ringOuter").fill("20");
      assert.match(await p.locator("#area-loc-error").innerText(), /inner ring must be smaller/);
      assert.equal(await circles(), 0, "no rings while they make no sense");
      await p.locator("#area-loc-save").click();
      assert.equal(await p.locator("#modal-area-loc").isVisible(), true, "not saved");
      await f("ringInner").fill("10");
      await f("ringOuter").fill("25");
      assert.equal(await circles(), 2);
      await p.locator("#area-loc-save").click();
      await p.waitForSelector("#modal-area-loc", { state: "hidden" });
      const row = await p.evaluate(() => D().areas.find((x) => x.id === "a-lcb"));
      assert.deepEqual([row.ringInner, row.ringOuter], [10, 25]);
      assert.match(await p.locator('#settings-areas tr.sv-trow[data-key="a-lcb"] .sv-loc').innerText(), /10 \/ 25 km/);
      assert.match(await p.locator('#settings-areas tr.sv-trow[data-key="a-npt"] .sv-loc').innerText(), /6 \/ 12 km/, "the demo's NPT sets its own");
      assert.doesNotMatch(await p.locator('#settings-areas tr.sv-trow[data-key="a-amata"] .sv-loc').innerText(), /km/, "the default is not listed");
    });

    await step("Remove location clears it; the area is back to Add location", async () => {
      await p.locator('#settings-areas tr.sv-trow[data-key="a-well"] .sv-loc').click();
      await p.waitForSelector("#modal-area-loc:not(.hidden)");
      await p.locator("#area-loc-clear").click();
      await p.locator("#area-loc-save").click();
      await p.waitForSelector("#modal-area-loc", { state: "hidden" });
      const row = await p.evaluate(() => D().areas.find((x) => x.id === "a-well"));
      assert.deepEqual([row.lat, row.lng, row.pinSource, row.mapUrl], [null, null, null, ""]);
      assert.match(await p.locator('#settings-areas tr.sv-trow[data-key="a-well"] .sv-loc').innerText(), /Add location/);
    });

    await step("People opens the Manpower tab filtered to that area", async () => {
      await p.locator('#settings-areas tr.sv-trow[data-key="a-amata"] .sv-num-link').first().click();
      await p.waitForFunction(() => !state.settingsOpen && D().activeBoardId === EMPLIST_ID);
      assert.deepEqual(await p.evaluate(() => state.emplist.filters.areaId), ["a-amata"]);
      const shown = await p.evaluate(() => emplistFilteredSorted().map((e) => e.areaId));
      assert.ok(shown.length > 0 && shown.every((x) => x === "a-amata"));
      await p.evaluate(() => { state.emplist.filters.areaId = []; return refreshAndRender(); });
    });

    await step("Overview → Map → Manpower: a bubble per located area with people; the totals are the rosters", async () => {
      await goOverviewMap(p, { layer: "manpower", view: "together" });
      assert.equal(await p.locator(`${OV} .ov-map-bar [role=group][aria-label="Map layer"] button`, { hasText: "Manpower" }).getAttribute("aria-pressed"), "true");
      const want = await p.evaluate(() => {
        const recs = mpRecordsToday(D().boards.map((b) => b.id));
        const by = {};
        for (const r of recs) by[r.areaId] = (by[r.areaId] || 0) + 1;
        const located = D().areas.filter((x) => x.lat != null && by[x.id]).length;
        return { total: recs.length, located, by };
      });
      // one bubble per located area with people; areas on one spot (the demo's RYG and MTP share a base) merge into one
      const singles = await p.locator(`${OV} .hmap-mp:not(.hmap-mpg)`).count();
      const merged = (await p.locator(`${OV} .hmap-mpg .hmap-mpg-n`).allInnerTexts()).reduce((t, x) => t + parseInt(x, 10), 0);
      assert.equal(singles + merged, want.located, "one bubble per located area with people, counting those merged");
      assert.ok(await p.locator(`${OV} .hmap-plate`).count() >= 3, "names on white plates");
      await p.click(`${OV} .ov-map-expand`);
      await p.waitForSelector(`${OV}.is-max .hmap-side .hmap-row[data-area]`);
      assert.equal(Number(await tile(p, OV, 0)), want.total, "the people tile is everyone on the rosters");
      await p.locator(`${OV} .hmap-side .hmap-row[data-area="a-lcb"]`).click();
      await p.waitForSelector(`${OV} .hmap-card .hmap-big`);
      assert.equal(Number(await p.locator(`${OV} .hmap-card .hmap-big b`).innerText()), want.by["a-lcb"]);
      const split = await p.evaluate(() => { const r = mpRecordsToday(D().boards.map((b) => b.id)).filter((x) => x.areaId === "a-lcb"); return [r.filter((x) => x.contract !== "oncall").length, r.filter((x) => x.contract === "oncall").length]; });
      const kv = await p.locator(`${OV} .hmap-card .hmap-kv:not(.hmap-facts)`).first().innerText();
      assert.match(kv, new RegExp(`Permanent\\s+${split[0]}`));
      assert.match(kv, new RegExp(`On-call\\s+${split[1]} ·`));
      const card = await p.locator(`${OV} .hmap-card`).innerText();
      assert.match(card, /Asked for at its hosts[\s\S]*Its people/);
      assert.match(card, /Short \d+(\.\d)? people|Enough people/, "the card leads with whether the area has enough people");
      assert.equal(await p.locator(`${OV} .hmap-card .hmap-bal-bar`).count(), 2, "has vs asked for: two bars");
      assert.match(card, /Work done by on-call people[\s\S]*Distance to work/);
      const squeezed = await p.evaluate((ov) => [...document.querySelectorAll(`${ov} .hmap-card .hmap-kv dt`)]
        .filter((dt) => dt.getBoundingClientRect().width < dt.parentElement.getBoundingClientRect().width * 0.45).map((dt) => dt.textContent), OV);
      assert.deepEqual(squeezed, [], "every label keeps at least half the card's width (a long breakdown goes on its own line)");
      assert.match(await p.locator(`${OV} .hmap-card`).innerText(), /Reach rings: 10 and 25 km/, "LCB's own rings");
      await p.locator(`${OV} [data-back-area]`).click();
    });

    await step("areas at one base: one merged bubble with the total; a click lists them; one opens its card", async () => {
      // RYG and MTP share a base in the demo (other bases merge too when the zoom puts them on one spot)
      const g = p.locator(`${OV} .leaflet-marker-icon[title*="RYG"][title*="MTP"] .hmap-mpg`);
      assert.equal(await g.count(), 1, "RYG and MTP in one bubble");
      const want = await p.evaluate(() => { const m = manpowerModel(mpRecordsToday(D().boards.map((b) => b.id)), 1); return ["a-ryg", "a-mtp"].reduce((t, id) => t + m.areas.find((x) => x.id === id).people, 0); });
      assert.equal(Number(await g.locator(".hmap-core").innerText()), want, "the total of both");
      assert.match(await g.locator(".hmap-mpg-n").innerText(), /2 areas/);
      await g.click();
      await p.waitForSelector(`${OV} .hmap-side .hmap-card .hmap-row[data-area="a-mtp"]`);
      assert.match(await p.locator(`${OV} .hmap-side .hmap-card`).innerText(), /At one base · 2 areas[\s\S]*RYG[\s\S]*MTP|At one base · 2 areas[\s\S]*MTP[\s\S]*RYG/i);
      await p.locator(`${OV} .hmap-side .hmap-card .hmap-row[data-area="a-mtp"]`).click();
      await p.waitForSelector(`${OV} .hmap-card .hmap-big`);
      assert.match(await p.locator(`${OV} .hmap-card .hmap-area`).innerText(), /MTP/);
      await p.locator(`${OV} [data-back-area]`).click();
      await p.waitForSelector(`${OV} .hmap-side .hmap-mpsort`);
    });

    await step("the area list sorts by people, short, on-call or travel; Who lends to whom lists the flows", async () => {
      const order = () => p.locator(`${OV} .hmap-side .hmap-rows`).first().locator(".hmap-row[data-area]").evaluateAll((els) => els.map((e) => e.dataset.area));
      const m = await p.evaluate(() => manpowerModel(mpRecordsToday(D().boards.map((b) => b.id)), 1));
      const shown = m.areas.filter((x) => x.people > 0 || x.demand > 0);
      assert.equal(await p.locator(`${OV} [data-mp-sort="people"]`).getAttribute("aria-pressed"), "true", "today: by people");
      await p.click(`${OV} [data-mp-sort="oncall"]`);
      const byOc = shown.slice().sort((x, y) => (y.oncallShare ?? -1) - (x.oncallShare ?? -1) || y.people - x.people || x.name.localeCompare(y.name)).map((x) => x.id);
      assert.deepEqual(await order(), byOc);
      await p.click(`${OV} [data-mp-sort="km"]`);
      assert.equal((await order())[0], shown.slice().sort((x, y) => (y.kmAvg ?? -1) - (x.kmAvg ?? -1) || y.people - x.people)[0].id);
      await p.click(`${OV} [data-mp-sort="people"]`);
      assert.ok(m.lending.length > 0);
      const lend = await p.locator(`${OV} .hmap-lend-row`).first().innerText();
      assert.ok(lend.includes(m.lending[0].fromName) && lend.includes(m.lending[0].toName), "the biggest flow first");
    });

    await step("the ring by today's status; lines to hosts in other areas; reach rings and the far hosts", async () => {
      await p.click(`${OV} [data-mp-split="status"]`);
      await p.waitForTimeout(300);
      assert.match(await p.locator(`${OV} .ov-map-legend`).innerText(), /On mission[\s\S]*Standby[\s\S]*Leave[\s\S]*On-call free/);
      assert.match(await p.locator(`${OV} .hmap-side`).innerText(), /on missions/);
      const paths = () => p.locator(`${OV} .leaflet-overlay-pane path`).count();
      const before = await paths();
      const flows = await p.evaluate(() => manpowerModel(mpRecordsToday(D().boards.map((b) => b.id)), 1).flows.length);
      assert.ok(flows > 0, "the demo has people working in another area");
      await p.click(`${OV} [data-mp-toggle="lines"]`);
      await p.waitForTimeout(300);
      assert.ok(await paths() >= before + flows, "a line per area and host");
      await p.click(`${OV} [data-mp-toggle="rings"]`);
      await p.waitForTimeout(300);
      assert.ok(await paths() > before + flows, "rings around the bases");
      assert.match(await p.locator(`${OV} .ov-map-legend`).innerText(), /reach rings \(10 and 20 km unless the area sets its own\)/i);
      assert.deepEqual(JSON.parse(await p.evaluate(() => localStorage.getItem("manpower.mapMp"))), { split: "status", lines: true, rings: true }, "remembered");
      for (const k of ["lines", "rings"]) await p.click(`${OV} [data-mp-toggle="${k}"]`);
      await p.click(`${OV} [data-mp-split="contract"]`);
      await p.click(`${OV} .ov-map-unmax`);
    });

    await step("an area on the small Overview map opens the Manpower tab's Map on it", async () => {
      await p.waitForTimeout(400);
      await p.evaluate(() => {
        const el = [...document.querySelectorAll(".ov-map-sec .hmap-mp")].find((x) => x.closest(".leaflet-marker-icon").title.startsWith("LCB:"));
        el.closest(".leaflet-marker-icon").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await p.waitForFunction(() => D().activeBoardId === EMPLIST_ID && state.emplist.view === "map");
      await p.waitForSelector("#emplist-map-wrap .hmap-card");
      assert.match(await p.locator("#emplist-map-wrap .hmap-card .hmap-area").innerText(), /LCB/);
    });

    await step("the Manpower tab's Map: List | Map, Filters apply, an area lists its people, a name opens the Profile", async () => {
      assert.deepEqual((await p.locator("#emplist-views button").allInnerTexts()).map((t) => t.trim()), ["List", "Map"]);
      // on the left, where the Host tab has List | Skills matrix | Map
      const empX = (await p.locator("#emplist-views").boundingBox()).x;
      await p.evaluate(() => { D().activeBoardId = HOSTLIST_ID; return refreshAndRender(); });
      const hostX = (await p.locator("#hostlist-views").boundingBox()).x;
      assert.ok(Math.abs(empX - hostX) <= 2, `List | Map starts at ${empX} px, the Host tab's views at ${hostX} px`);
      await p.evaluate(() => { D().activeBoardId = EMPLIST_ID; return refreshAndRender(); });
      await p.waitForSelector("#emplist-map-wrap .hmap-card");
      assert.equal(await p.locator("#emplist-list-wrap").isHidden(), true);
      const lcbPeople = await p.evaluate(() => emplistFilteredSorted().filter((e) => e.areaId === "a-lcb").length);
      assert.equal(await p.locator("#emplist-map-wrap .hmap-card .hmap-row[data-person]").count(), lcbPeople);
      await p.evaluate(() => { state.emplist.filters.contract = ["oncall"]; renderEmplistFilterOptions(); renderEmployeeRows(); });
      await p.waitForTimeout(400);
      const oncall = await p.evaluate(() => emplistFilteredSorted().filter((e) => e.areaId === "a-lcb").length);
      assert.equal(await p.locator("#emplist-map-wrap .hmap-card .hmap-row[data-person]").count(), oncall, "the Filters narrow the map too");
      await p.locator("#emplist-map-wrap .hmap-card .hmap-row[data-person]").first().click();
      await p.waitForSelector("#modal-profile:not(.hidden)");
      await p.evaluate(() => closeModal());
      await p.evaluate(() => { state.emplist.filters.contract = []; state.emplist.view = "list"; localStorage.setItem("manpower.emplistView", "list"); return refreshAndRender(); });
      assert.equal(await p.locator("#emplist-list-wrap").isHidden(), false);
    });

    await step("a host with no pin is drawn at its area's base; free people are ranked by distance from their base; the Excel has km from Base", async () => {
      const m = await p.evaluate(() => { const x = hostMapModel({ boardIds: D().boards.map((b) => b.id), date: state.date }).hosts.find((h) => h.name === "Hirota and Sumida"); const a = D().areas.find((y) => y.id === "a-lcb"); return { x, a }; });
      assert.equal(m.x.approx, true);
      assert.deepEqual([m.x.lat, m.x.lng], [m.a.lat, m.a.lng]);
      const km = await p.evaluate(() => [kmFromBase(D().employees.find((e) => e.areaId === "a-lcb"), "MKTH"), kmFromBase(D().employees.find((e) => e.areaId === "a-ayt"), "MKTH"), kmFromBase(D().employees.find((e) => e.areaId === "a-well"), "MKTH")]);
      assert.ok(km[0] < 15 && km[1] > 100, `LCB about ${km[0]} km from MKTH, AYT about ${km[1]} km`);
      assert.equal(km[2], null, "no base, no distance");
      const rows = await p.evaluate(() => { D().activeBoardId = D().boards[0].id; return xlsxRows().filter((r) => r.mission); });
      assert.ok(rows.length > 0);
      assert.ok(rows.some((r) => typeof r.km === "number"), "a km value on the mission rows");
      assert.ok(rows.every((r) => r.km === "" || r.km >= 0));
      await p.evaluate(() => { D().activeBoardId = OVERVIEW_ID; return refreshAndRender(); });
    });

    await step("Today | Period for a role with History: the map averages over the Period's range", async () => {
      await goOverviewMap(p, { layer: "manpower", view: "together" });
      const timeSeg = p.locator(`${OV} [role=group][aria-label="Map time"]`);
      assert.deepEqual((await timeSeg.locator("button").allInnerTexts()).map((t) => t.trim()), ["Today", "Period"]);
      await timeSeg.locator("button", { hasText: "Period" }).click();
      await p.waitForSelector(`${OV} select.ov-map-period`);
      await p.waitForTimeout(800);
      assert.match(await p.locator(`${OV} .ov-section-sub`).first().innerText(), /working days?\. Averages a working day over the period/);
      assert.equal(await p.locator(`${OV} .ov-map-bar button`, { hasText: "Coverage" }).isDisabled(), true, "Coverage is today only");
      await p.locator(`${OV} select.ov-map-period`).selectOption("last30");
      await p.waitForFunction(() => state.overview.historyPreset === "last30");
      await p.waitForTimeout(1500);
      await p.click(`${OV} .ov-map-expand`);
      await p.waitForSelector(`${OV}.is-max .hmap-side .hmap-tiles`);
      assert.match(await p.locator(`${OV} .hmap-side`).innerText(), /people a day[\s\S]*averages over \d+ working days/);
      const want = await p.evaluate(() => { const bs = ovScopeBoards(); const r = mpRecordsPeriod(bs, historyDates(bs), state.overview.history); return Math.round((r.records.length / Math.max(1, r.days)) * 10) / 10; });
      assert.equal(Number(await tile(p, OV, 0)), want, "people a day over the range");
      // over a period the list puts the most short first, with a square per working day
      assert.equal(await p.locator(`${OV} [data-mp-sort="short"]`).getAttribute("aria-pressed"), "true", "a period: most short first");
      const per = await p.evaluate(() => { const bs = ovScopeBoards(); const r = mpRecordsPeriod(bs, historyDates(bs), state.overview.history); return manpowerModel(r.records, r.days, {}, r.dates); });
      const npt = per.areas.find((x) => x.id === "a-npt");
      assert.equal(npt.daily.length, per.days, "a day in the series for every working day");
      assert.equal(await p.locator(`${OV} .hmap-row[data-area="a-npt"] .hmap-strip i`).count(), per.days);
      await p.locator(`${OV} .hmap-side .hmap-row[data-area="a-npt"]`).click();
      await p.waitForSelector(`${OV} .hmap-card .hmap-daychart`);
      const card = await p.locator(`${OV} .hmap-card`).innerText();
      assert.match(card, new RegExp(`${npt.shortDays}/${per.days}\\s+days short`));
      assert.match(card, new RegExp(`${npt.shortPd}\\s+person-days short`));
      assert.equal(await p.locator(`${OV} .hmap-card .hmap-daychart g`).count(), per.days, "a bar per working day");
      await p.locator(`${OV} [data-back-area]`).click();
      // Engineers over the period: each engineer by people a day, then their hosts
      const eng = p.locator(`${OV} .ov-map-bar [role=group][aria-label="Map layer"] button`, { hasText: "Engineers" });
      assert.equal(await eng.isDisabled(), false, "Engineers works over a period");
      await eng.click();
      await p.waitForSelector(`${OV}.is-max .hmap-side .hmap-row[data-eng]`);
      const engs = await p.evaluate(() => { const bs = ovScopeBoards(); return mpPeriodEngineers(bs, historyDates(bs), state.overview.history); });
      assert.ok(engs.length > 0 && engs.every((e) => e.hosts.length));
      assert.equal(await p.locator(`${OV} .hmap-side .hmap-row[data-eng]`).count(), engs.length);
      assert.equal(Number(await p.locator(`${OV} .hmap-side .hmap-row[data-eng] .hmap-rnum`).first().innerText()), engs[0].avg, "the busiest first, by people a day");
      await p.locator(`${OV} .hmap-side .hmap-row[data-eng]`).first().click();
      await p.waitForSelector(`${OV} .hmap-side .hmap-htable`);
      assert.equal(await p.locator(`${OV} .hmap-side .hmap-htable tbody tr`).count(), engs[0].hosts.length);
      const pdSum = engs[0].hosts.reduce((t, h) => t + h.pd, 0);
      assert.equal(pdSum, engs[0].pd, "the hosts add up to the engineer's person-days");
      await p.locator(`${OV} .hmap-side [data-eng]`).first().click();
      await p.click(`${OV} .ov-map-unmax`);
      await goOverviewMap(p, { layer: "crew", view: "together", when: "period" });
      assert.match(await p.locator(`${OV} .ov-map-legend`).innerText(), /People a day at the host|Sites sized/);
      await goOverviewMap(p, { layer: "crew", view: "together", when: "today" });
    });

    await step("a role without History has no Period on the map, whatever was remembered", async () => {
      await p.evaluate(() => { window.__can = can; can = (area, need) => (area === "ov.history" ? false : window.__can(area, need)); });
      await goOverviewMap(p, { layer: "manpower", view: "together", when: "period" });
      assert.equal(await p.locator(`${OV} [role=group][aria-label="Map time"]`).count(), 0);
      assert.doesNotMatch(await p.locator(`${OV} .ov-section-sub`).first().innerText(), /Averages a working day/);
      await p.evaluate(() => { can = window.__can; });
    });

    await step("no area located: Settings says so, and the Manpower layer shows its empty state with a way to Settings", async () => {
      await p.evaluate(() => { window.__pins = D().areas.map((x) => [x.lat, x.lng]); for (const x of D().areas) { x.lat = null; x.lng = null; } });
      await goOverviewMap(p, { layer: "manpower", view: "together", when: "today" });
      await p.click(`${OV} .ov-map-expand`);
      await p.waitForSelector(`${OV} .hmap-empty:not(.hidden)`);
      assert.match(await p.locator(`${OV} .hmap-empty`).innerText(), /No service area has a location yet/);
      await p.locator(`${OV} .hmap-empty [data-open-areas]`).click();
      await p.waitForFunction(() => state.settingsOpen && state.settingsTab === "areas");
      assert.match(await p.locator("#settings-areas .sv-loc-note").innerText(), /0 of 8 areas on the map/);
      await p.evaluate(() => { D().areaPinsReady = false; renderSettings(); });
      assert.match(await p.locator("#settings-areas .sv-loc").first().innerText(), /Needs a database update/);
      assert.match(await p.locator("#settings-areas .sv-loc-note").innerText(), /migration-2026-12-02-area-pins\.sql/);
      await p.evaluate(() => { D().areaPinsReady = true; D().areas.forEach((x, i) => { [x.lat, x.lng] = window.__pins[i]; }); closeSettingsView(); });
    });

    await step("no errors in the console", async () => { assert.deepEqual(a.errors, []); });
    await a.ctx.close();

    await step("Thai: none of the new text shows in English", async () => {
      const t = await open("?demo", { lang: "th", init: { "manpower.mapMp": JSON.stringify({ split: "contract", lines: true, rings: true }) } });
      const q = t.page;
      await goOverviewMap(q, { layer: "manpower", view: "together", when: "today" });
      await q.click(`${OV} .ov-map-expand`);
      await q.waitForSelector(`${OV}.is-max .hmap-side .hmap-row[data-area]`);
      await q.locator(`${OV} .hmap-side .hmap-row[data-area="a-lcb"]`).click();
      await q.waitForTimeout(300);
      await q.click(`${OV} [data-mp-split="status"]`);
      await q.click(`${OV} .ov-map-unmax`);
      await q.locator(`${OV} .hmap-mpg`).first().click();   // the small map: the areas in a popup
      await q.waitForSelector(`${OV} .hmap-pop`);
      await goOverviewMap(q, { layer: "manpower", view: "together", when: "period" });
      await q.click(`${OV} .ov-map-expand`);
      await q.waitForSelector(`${OV}.is-max .hmap-side .hmap-row[data-area]`);
      await q.locator(`${OV} .hmap-side .hmap-row[data-area="a-npt"]`).click();
      await q.waitForTimeout(300);
      await q.click(`${OV} [data-back-area]`);
      await q.click(`${OV} .ov-map-unmax`);
      await goOverviewMap(q, { layer: "engineers", view: "together", when: "period" });
      await q.click(`${OV} .ov-map-expand`);
      await q.waitForSelector(`${OV}.is-max .hmap-side .hmap-row[data-eng]`);
      await q.locator(`${OV} .hmap-side .hmap-row[data-eng]`).first().click();
      await q.waitForTimeout(300);
      await q.click(`${OV} .ov-map-unmax`);
      await q.evaluate(() => { state.emplist.view = "map"; D().activeBoardId = EMPLIST_ID; return refreshAndRender(); });
      await q.waitForSelector("#emplist-map-wrap .hmap-row[data-area]");
      await q.locator('#emplist-map-wrap .hmap-row[data-area="a-lcb"]').click();
      await q.waitForTimeout(300);
      await q.evaluate(() => openSettingsView("areas"));
      await q.locator('#settings-areas tr.sv-trow[data-key="a-well"] .sv-loc').click();
      await q.waitForTimeout(800);
      // words only this feature uses (the rest of the page has its own checks in language.e2e.js)
      const ours = /\bbase\b|location|roster|reach ring|lines to hosts|asked for|borrowed|a day|its hosts|itself|person-days|split by|far from|days short|at worst|lends|lent\b|own people|enough people|distance to work|on-call people|engineers by|all engineers|pick an engineer|click an engineer|one base|each working day|per working day|its people|sort the areas|steady flow|more than it had|days with work/i;
      const left = (await q.evaluate(() => I18N.missing())).filter((s) => ours.test(s) && !/^(Map Ta Phut|23 with a location|Paste the link from Google Maps \(Share)/.test(s) && !/[฀-๿]/.test(s));
      assert.deepEqual(left, []);
      assert.deepEqual(t.errors, []);
      await t.ctx.close();
    });

    await step("at 390 px nothing scrolls sideways on the Manpower map, the Overview map or Settings → Service areas", async () => {
      const ph = await open("?demo", { viewport: { width: 390, height: 844 } });
      const q = ph.page;
      const wide = () => q.evaluate(() => document.documentElement.scrollWidth);
      await q.evaluate(() => { state.emplist.view = "map"; D().activeBoardId = EMPLIST_ID; return refreshAndRender(); });
      await q.waitForSelector("#emplist-map-wrap .hmap-row[data-area]");
      assert.ok(await wide() <= 390, `Manpower map: ${await wide()} px`);
      await q.evaluate(() => { localStorage.setItem("manpower.ovMap", JSON.stringify({ layer: "manpower", view: "together" })); ovMapPhoneOpen = true; D().activeBoardId = OVERVIEW_ID; return refreshAndRender(); });
      await q.waitForSelector(`${OV} .leaflet-container`);
      assert.ok(await wide() <= 390, `Overview map: ${await wide()} px`);
      await q.evaluate(() => openSettingsView("areas"));
      await q.waitForSelector("#settings-areas tr.sv-trow");
      assert.ok(await wide() <= 390, `Settings: ${await wide()} px`);
      assert.deepEqual(ph.errors, []);
      await ph.ctx.close();
    });
  } catch (e) {
    failed = true;
  } finally {
    await browser.close();
    server.close();
  }
  process.exit(failed ? 1 : 0);
})();
