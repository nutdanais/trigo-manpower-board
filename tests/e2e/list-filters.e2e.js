/* The Filters drawer (design/filter-panel-a-variants.html, A4 with A3's button groups) and the
   Settings tables for Engineers and Service areas (design/filters-and-settings-options.html,
   Settings A), on the browser-only demo (/?demo):
     - Manpower and Host open on Status: Active, and the Filters button says one filter is on;
     - the drawer has every filter open at once: a short topic is a button group, a longer one
       chips, a long list of names a search over tick boxes; each choice shows how many rows it
       would leave, and the list follows each click;
     - the chips above the list say what is on; × drops one; Reset to default and Clear all;
     - the board's Filter & sort is the same drawer, and its filters fade cards rather than hide them;
     - so is the Org Chart's, where a choice counts the people in it, with "Show to" below the filters;
     - Settings → Service areas and Engineers are tables edited where they stand; a colour from
       the palette is staged and saved; the palette marks the colours the others use;
     - two areas with nearly the same colour get a warning;
     - on a phone the drawer's sections are the Filter sheet.
     NODE_PATH=$(npm root -g) node tests/e2e/list-filters.e2e.js
   Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium, devices } = require("playwright");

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
  catch (e) { console.log("FAIL - " + name + "\n   " + (e && e.stack || e).split("\n").slice(0, 5).join("\n   ")); throw e; }
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  let failed = false;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 } });
    const p = await ctx.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await p.goto(base + "?demo");
    await p.waitForFunction(() => { try { return D().employees.length > 0; } catch (e) { return false; } });
    const go = (id) => p.evaluate((x) => { D().activeBoardId = x; return refreshAndRender(); }, id);
    const rows = (body) => p.locator(`${body} tr`).count();

    await step("Manpower opens on Status: Active; the drawer shows every filter at once, with counts", async () => {
      await go("__emplist__");
      assert.equal((await p.innerText("#emplist-filter-count")).trim(), "1", "one filter on: Status");
      assert.match(await p.innerText("#emplist-active-filters"), /Status:\s*Active/);
      await p.click("#btn-emplist-filter-pop");
      await p.locator("#emplist-filter-pop:not(.hidden)").waitFor();
      const box = await p.locator("#emplist-filter-pop").boundingBox();
      assert.ok(box.x + box.width >= 1395 && box.height > 500, "a full-height drawer at the right edge");
      assert.equal(await p.locator("#emplist-filters .lf-sec").count(), 7, "seven topics, all open");
      assert.equal(await p.locator('#emplist-filters .lf-sec[data-filter=status] .lf-seg .lf-opt').count(), 3, "Status is a button group");
      assert.equal(await p.locator('#emplist-filters .lf-sec[data-filter=status] .lf-opt[data-v=active]').getAttribute("aria-pressed"), "true");
      assert.ok(await p.locator('#emplist-filters .lf-sec[data-filter=areaId] .lf-chips .lf-opt').count() >= 3, "Service area is chips");
      // a choice's count is what the list shows once it is picked
      const perm = p.locator('#emplist-filters .lf-sec[data-filter=contract] .lf-opt[data-v=permanent]');
      const n = Number(await perm.locator("small").innerText());
      await perm.click();
      await p.waitForFunction((k) => document.querySelectorAll("#emplist-body tr").length === k, n);
      assert.equal(await perm.getAttribute("aria-pressed"), "true");
      assert.match(await p.innerText("#emplist-filter-pop .lf-show"), new RegExp(`^Show ${n} (people|person)$`));
      assert.equal((await p.innerText("#emplist-filter-count")).trim(), "2");
      // the drawer stays open while you click, and Show closes it
      assert.equal(await p.isVisible("#emplist-filter-pop"), true);
      await p.click("#emplist-filter-pop .lf-show");
      assert.equal(await p.isVisible("#emplist-filter-pop"), false);
    });

    await step("the chips above the list: × drops one, Reset to default and Clear all", async () => {
      assert.match(await p.innerText("#emplist-active-filters"), /Contract:\s*Permanent/);
      await p.locator('#emplist-active-filters .lf-pill-x[data-rm=contract]').click();
      assert.equal((await p.innerText("#emplist-filter-count")).trim(), "1");
      await p.locator("#emplist-active-filters [data-clear]").click();
      assert.equal(await p.isVisible("#emplist-filter-count"), false, "nothing on");
      assert.equal(await p.isVisible("#emplist-active-filters"), false, "no chip row");
      assert.equal(await rows("#emplist-body"), await p.evaluate(() => D().employees.length), "everyone, inactive and resigned too");
      await p.evaluate(() => { const f = state.emplist.filters; f.status = []; f.position = ["inspector"]; renderEmplistFilterOptions(); renderEmployeeRows(); });
      await p.locator("#emplist-active-filters [data-reset]").click();
      assert.deepEqual(await p.evaluate(() => state.emplist.filters.status), ["active"], "back to Status: Active");
      assert.deepEqual(await p.evaluate(() => state.emplist.filters.position), []);
    });

    await step("Host: Status: Active by default; Inspector is a search over tick boxes", async () => {
      await go("__hostlist__");
      await p.waitForFunction(() => !!state.hostlist.dir);
      assert.deepEqual(await p.evaluate(() => state.hostlist.filters.status), ["active"]);
      await p.click("#btn-hostlist-filter-pop");
      const sec = p.locator("#hostlist-filters .lf-sec[data-filter=empId]");
      const all = await sec.locator(".lf-cb").count();
      assert.ok(all > 3, "a tick list of inspectors");
      const first = (await sec.locator(".lf-cb span").first().innerText()).trim();
      await sec.locator(".lf-search").fill(first.slice(0, 4));
      assert.ok(await sec.locator(".lf-cb").count() < all, "the search narrows the list");
      assert.equal(await p.evaluate(() => document.activeElement.classList.contains("lf-search")), true, "typing keeps the caret in the box");
      await sec.locator(".lf-cb").first().locator("input").check();
      assert.equal((await p.innerText("#hostlist-filter-count")).trim(), "2");
      await p.click("#hostlist-filter-pop .lf-reset");
      assert.equal((await p.innerText("#hostlist-filter-count")).trim(), "1", "Reset to default keeps Status: Active");
      await p.keyboard.press("Escape");
    });

    await step("the board's Filter & sort is the same drawer; its filters fade the cards", async () => {
      await p.evaluate(() => { D().activeBoardId = D().boards[0].id; return refreshAndRender(); });
      await p.click("#btn-filter-pop");
      await p.locator("#filter-pop:not(.hidden)").waitFor();
      assert.equal(await p.locator("#board-filters .lf-sec[data-filter=shift] .lf-seg").count(), 1, "Shift is a button group");
      const box = await p.locator("#filter-pop").boundingBox();
      const pool = await p.locator("#float-pool").boundingBox();
      assert.ok(box.x + box.width >= 1395, "at the right edge");
      if (pool) {
        const top = await p.evaluate(([x, y]) => document.elementFromPoint(x, y).closest("#filter-pop") !== null, [pool.x + 20, pool.y + 200]);
        assert.ok(top, "over the people panel");
      }
      const night = p.locator('#board-filters .lf-opt[data-v=night]');
      const n = Number(await night.locator("small").innerText());
      await night.click();
      assert.match(await p.innerText("#filter-pop .lf-show"), new RegExp(`^Done · ${n} match$`));
      assert.ok(await p.locator("#missions-grid .mission-card.dimmed").count() > 0, "the day missions are faded");
      await p.click("#filter-pop .lf-reset");
      assert.equal(await p.isVisible("#filter-count"), false);
      await p.keyboard.press("Escape");
    });

    await step("the board's Filter & sort: Names, Sort by, Site, Engineer, Host, Customer, Highlighted only, Shift; Host and Customer folded", async () => {
      await p.click("#btn-filter-pop");
      await p.locator("#filter-pop:not(.hidden)").waitFor();
      const order = await p.locator("#board-filters > .lf-sec").evaluateAll((ss) => ss.map((x) => x.dataset.slot || x.dataset.filter));
      assert.deepEqual(order, ["names", "sort", "site", "engineer", "host", "customer", "highlight", "shift"]);
      assert.equal(await p.locator('#board-filters .lf-slot[data-slot="sort"] #sort-by').count(), 1, "Sort by sits in its place");
      assert.equal(await p.locator('#board-filters .lf-slot[data-slot="highlight"] #filter-hl').count(), 1, "Highlighted only sits in its place");
      // Site: the start of the mission numbers, named from Settings -> Sites; a choice fades the other sites' cards
      const site = p.locator('#board-filters .lf-sec[data-filter="site"] .lf-opt').first();
      assert.match(await site.innerText(), /^[A-Z][A-Z0-9]* · /, "the code and the site's name");
      const code = (await site.getAttribute("data-v"));
      const n = Number(await site.locator("small").innerText());
      await site.click();
      assert.match(await p.innerText("#filter-pop .lf-show"), new RegExp(`^Done · ${n} match$`));
      const wrong = await p.evaluate((c) => getPlan().missions.filter((m) => !m.hidden && missionMatchesFilters(m) && missionSite(m) !== c).length, code);
      assert.equal(wrong, 0, "only that site's missions match");
      await p.click("#filter-pop .lf-reset");
      // Host and Customer: one line each until clicked
      for (const k of ["host", "customer"]) {
        const sec = p.locator(`#board-filters .lf-sec[data-filter="${k}"]`);
        assert.equal(await sec.locator(".lf-search").count(), 0, `${k} starts folded`);
        assert.match(await sec.locator(".lf-sum").innerText(), /^All · \d+$/);
        await sec.locator("[data-fold]").click();
        assert.equal(await sec.locator(".lf-search").count(), 1, `${k} opens on a click`);
        assert.equal(await sec.locator("[data-fold]").getAttribute("aria-expanded"), "true");
      }
      const host = p.locator('#board-filters .lf-sec[data-filter="host"] .lf-cb').first();
      const name = (await host.locator("span").innerText()).trim();
      await host.locator("input").check();
      await p.locator('#board-filters .lf-sec[data-filter="host"] [data-fold]').click();
      assert.equal((await p.innerText('#board-filters .lf-sec[data-filter="host"] .lf-sum')).trim(), name, "folded, it names what is ticked");
      await p.locator('#board-filters .lf-sec[data-filter="host"] [data-rm="host"]').click();
      assert.deepEqual(await p.evaluate(() => state.filters.host), [], "Clear works on the folded line");
      await p.locator('#board-filters .lf-sec[data-filter="customer"] [data-fold]').click();
      await p.keyboard.press("Escape");
    });

    await step("the Org Chart has the same drawer: a choice counts the people in it, and Show to sits below", async () => {
      await go("__orgchart__");
      await p.waitForSelector("#oc-outline .oc-ol-row");
      assert.equal(await p.isVisible("#btn-orgchart-filter-pop"), true, "a Filters button next to the board picker");
      await p.click("#btn-orgchart-filter-pop");
      assert.deepEqual(await p.locator("#orgchart-filters .lf-sec").evaluateAll((ss) => ss.map((x) => x.dataset.filter)), ["statuses", "engineers", "areas"]);
      assert.equal(await p.isVisible("#orgchart-filter-pop #oc-level"), true, "Show to is in the drawer");
      const eng = p.locator('#orgchart-filters .lf-sec[data-filter="engineers"] .lf-opt').first();
      const n = Number(await eng.locator("small").innerText());
      await eng.click();
      const crew = await p.evaluate(() => { let k = 0; (function w(x) { if (x.type === "engineer") (function c(y) { if (y.type === "employee") k++; y.children.forEach(c); })(x); else x.children.forEach(w); })(org.tree); return k; });
      assert.equal(crew, n, "the count is the people under that engineer");
      assert.equal((await p.innerText("#orgchart-filter-count")).trim(), "1");
      await p.click("#orgchart-filter-pop .lf-reset");
      assert.equal(await p.isVisible("#orgchart-filter-count"), false);
      await p.keyboard.press("Escape");
    });

    await step("Settings → Service areas: a table edited where it stands; the palette marks colours in use", async () => {
      await p.click("#btn-avatar");
      await p.click("#btn-settings");
      await p.waitForSelector("#settings-view:not(.hidden)");
      await p.click("#settings-tabs [data-tab=areas]");
      const lines = p.locator("#settings-areas tr.sv-trow");
      assert.equal(await lines.count(), await p.evaluate(() => D().areas.length));
      assert.deepEqual((await p.locator("#settings-areas th").allInnerTexts()).map((t) => t.trim()).filter(Boolean), ["Area", "Location", "People", "Hosts", "Open missions"]);
      await lines.nth(0).locator("input[type=color]").click();
      await p.locator(".cf-pop").waitFor();
      assert.ok(await p.locator(".cf-pop .cf-sw.cf-taken").count() > 0, "the colours other areas use carry a dot");
      assert.match(await p.locator(".cf-pop .cf-sw.cf-taken").first().getAttribute("title"), /used by /);
      await p.keyboard.press("Escape");
      // two areas with nearly the same colour: a warning above the table, whose button opens the palette
      const second = await lines.nth(1).getAttribute("data-key");
      const firstColour = await lines.nth(0).locator("input[type=color]").inputValue();
      await lines.nth(1).locator("input[type=color]").fill(firstColour);
      assert.equal(await p.isVisible("#settings-areas .sv-clash"), true);
      assert.match(await p.innerText("#settings-areas .sv-clash"), /look almost the same colour on cards/);
      assert.equal(await lines.nth(1).evaluate((e) => e.classList.contains("st-dirty")), true, "the changed line is marked");
      await p.click("#btn-sv-save");
      await p.waitForFunction(() => /All changes saved/.test(document.querySelector("#sv-status").textContent));
      assert.equal(await p.evaluate((id) => D().areas.find((a) => a.id === id).color, second), firstColour, "saved");
      await p.locator("#settings-areas .sv-clash button").click();
      await p.locator(".cf-pop").waitFor();
      await p.locator(".cf-pop .cf-sw:not(.cf-taken):not(.on)").first().click();
      assert.equal(await p.isVisible("#settings-areas .sv-clash"), false, "a different colour clears the warning");
      await p.click("#btn-sv-save");
      await p.waitForFunction(() => /All changes saved/.test(document.querySelector("#sv-status").textContent));
    });

    await step("Settings → Engineers: one line each, with its open missions and no stranded accounts in the demo", async () => {
      await p.click("#settings-tabs [data-tab=engineers]");
      const lines = p.locator("#settings-engineers tr.sv-trow");
      assert.ok(await lines.count() > 0);
      assert.equal(await p.locator("#settings-engineers", { hasText: "no longer an engineer" }).count(), 0, "the demo's engineers are linked to their accounts");
      const open = await p.evaluate(() => { const e = D().engineers[0]; return { name: e.name, n: D().register.filter((r) => r.status === "open" && r.engineerId === e.id).length }; });
      const line = p.locator("#settings-engineers tr.sv-trow", { hasText: open.name });
      assert.equal((await line.locator("td.sv-c-num").innerText()).trim(), String(open.n));
      await p.click("#btn-settings-back");
    });

    await step("on a phone the drawer's sections are the Filter sheet", async () => {
      const m = await browser.newContext({ ...devices["iPhone 13"] });
      const mp = await m.newPage();
      await mp.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
      await mp.goto(base + "?demo");
      await mp.waitForFunction(() => { try { return D().employees.length > 0; } catch (e) { return false; } });
      await mp.evaluate(() => { D().activeBoardId = EMPLIST_ID; return refreshAndRender(); });
      await mp.click("#m-filter");
      await mp.locator("#emplist-filters .lf-sec[data-filter=status]").waitFor({ state: "visible" });
      assert.equal(await mp.isVisible("#emplist-filter-pop .lf-head"), false, "the sheet has its own head");
      await mp.locator('#emplist-filters .lf-opt[data-v=oncall]').click();
      assert.equal(await mp.evaluate(() => state.emplist.filters.contract.join()), "oncall");
      await m.close();
    });

    assert.deepEqual(errors, [], "no page errors");
  } catch (e) {
    failed = true;
  } finally {
    await browser.close();
    server.close();
  }
  if (failed) process.exit(1);
  console.log("all list filter checks passed");
})();
