/* Acceptance run for the Export in the workbook's column order (Missions tab -> Workbook export) in the browser-only demo
   (/?demo): the real app against the in-memory sample database. Checks that
     - the button downloads an .xlsx with the Missions sheet in the workbook's order (A, B, C ...), the five dropped columns left
       out, the yearly number carrying its suffix, one row per suffix, and a Read me sheet,
     - an Admin gets the rates and notes columns, an Engineer gets the fee and transport columns but not the rates, and a
       Viewer gets neither, and
     - in Thai the button and its message are translated, and nothing is left in English on the toolbar.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/mission-workbook.e2e.js
   Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium, devices } = require("playwright");
const ExcelJS = require("../../vendor/exceljs.min.js");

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
  const open = async (query, opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true, ...opts });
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
  const toMissions = async (page) => { await page.evaluate(() => { D().activeBoardId = MISSIONS_ID; return refreshAndRender(); }); await page.locator("#missions-panel:not(.hidden)").waitFor(); };
  const lastToast = (page) => page.evaluate(() => { const t = [...document.querySelectorAll("#toast-stack .toast-msg")]; return t.length ? t[t.length - 1].textContent : ""; });
  const download = async (page) => {
    const [dl] = await Promise.all([page.waitForEvent("download"), (async () => { await page.click("#btn-export"); await page.locator("#modal-missions-export:not(.hidden)").waitFor(); await page.check("input[name=missions-export-layout][value=workbook]"); await page.click("#btn-missions-export-go"); })()]);
    const file = await dl.path();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(fs.readFileSync(file));
    return { name: dl.suggestedFilename(), wb, ws: wb.getWorksheet("Missions"), readme: wb.getWorksheet("Read me") };
  };
  const headers = (ws) => ws.getRow(1).values.slice(1);
  let failed = false;
  try {
    const admin = await open("?demo");
    const A = admin.page;
    await toMissions(A);
    let adminHeaders;

    await step("Workbook export downloads the missions in the workbook's order, the dropped columns left out, with a Read me", async () => {
      assert.equal(await A.locator("#btn-missions-workbook").count(), 0, "no separate Workbook export button any more");
      assert.equal(await A.locator("#btn-export").isVisible(), true, "the one Export button is on the Missions toolbar");
      const { name, ws, readme } = await download(A);
      assert.match(name, /^missions_workbook_\d{4}-\d{2}-\d{2}\.xlsx$/);
      adminHeaders = headers(ws);
      assert.equal(adminHeaders[0], "Month");
      assert.equal(adminHeaders[1], "Mission No. (Last year)");
      assert.equal(adminHeaders[2], "Mission No. (Current year)");
      for (const gone of ["Defect category", "MO/PO/QT (Type)", "Work Instruction (Rev.)", "PO Status", "PO Number"]) assert.ok(!adminHeaders.includes(gone), `${gone} is dropped`);
      assert.equal(adminHeaders.length, 36, "all 36 kept columns for an Admin");
      assert.ok(ws.rowCount > 1, "at least one mission");
      const nums = []; ws.eachRow((r, i) => { if (i > 1) nums.push(String(r.getCell(3).value || "")); });
      assert.ok(nums.every((n) => /^[A-Z]+\.\d{2}\.[A-Z0-9]+(\.[A-Z]{2})?$/.test(n)), "the yearly number as it stands (a temporary or odd one too), with the suffix when it has one: " + nums.filter((n) => !/^[A-Z]+\.\d{2}\./.test(n)));
      assert.ok(readme && readme.rowCount > 8, "a Read me sheet");
      assert.match(await lastToast(A), /^Exported \d+ missions? in \d+ rows?\.$/);
    });

    await step("one row per suffix: a mission with suffixes in the sample database comes out once per suffix", async () => {
      const num = await A.evaluate(async () => {
        const n = D().register[0].number;
        await cloud.startMissionSuffix(n, state.date, "", "AA").catch(() => {});
        await cloud.startMissionSuffix(n, state.date.slice(0, 8) + "28", "test", "AB").catch(() => {});
        await refreshAndRender();
        return n;
      });
      const { ws } = await download(A);
      const mine = []; ws.eachRow((r, i) => { if (i > 1 && String(r.getCell(3).value || "").startsWith(num)) mine.push(String(r.getCell(3).value)); });
      const periods = await A.evaluate((n) => cloud.suffixesOf(n).map((x) => x.suffix), num);
      assert.deepEqual(mine, periods.map((s) => `${num}.${s}`), "one row per suffix, oldest first");
    });

    await step("an Admin has the rates and the notes; an Engineer has the fee and transport but not the rates; a Viewer has neither", async () => {
      assert.ok(adminHeaders.includes("Rate for Customer (rate/hour)") && adminHeaders.includes("Rate/Piece") && adminHeaders.includes("Remark"));
      assert.ok(adminHeaders.includes("Management Fee / Day") && adminHeaders.includes("Transportation and additional cost"));
      const eng = await open("?demo&role=engineer");
      await toMissions(eng.page);
      const e = await download(eng.page);
      const eh = headers(e.ws);
      assert.ok(eh.includes("Management Fee / Day") && eh.includes("Transportation and additional cost"), "an Engineer reads the fee and transport");
      assert.ok(!eh.includes("Rate for Customer (rate/hour)") && !eh.includes("Rate/Piece") && !eh.includes("Remark"), "an Engineer does not get the rates or the notes");
      assert.deepEqual(eng.errors, []);
      await eng.ctx.close();
      const view = await open("?demo&role=viewer");
      await toMissions(view.page);
      const v = await download(view.page);
      const vh = headers(v.ws);
      assert.ok(!vh.includes("Management Fee / Day") && !vh.includes("Rate/Piece"), "a Viewer gets neither");
      assert.ok(vh.includes("Customer Name") && vh.includes("Mission No. (Current year)"));
      assert.deepEqual(view.errors, []);
      await view.ctx.close();
    });

    await step("the same Export button also offers the editable list (Bulk edit's template), and remembers the choice", async () => {
      await A.click("#btn-export");
      await A.locator("#modal-missions-export:not(.hidden)").waitFor();
      assert.equal(await A.locator("input[name=missions-export-layout]:checked").getAttribute("value"), "workbook", "the workbook layout is the first choice");
      await A.check("input[name=missions-export-layout][value=edit]");
      const [dl] = await Promise.all([A.waitForEvent("download"), A.click("#btn-missions-export-go")]);
      assert.match(dl.suggestedFilename(), /^missions_\d{4}-\d{2}-\d{2}\.xlsx$/, "the editable list keeps its old file name");
      const wb = new ExcelJS.Workbook(); await wb.xlsx.load(fs.readFileSync(await dl.path()));
      const h = wb.worksheets[0].getRow(1).values.slice(1).map(String);
      assert.ok(h.some((x) => /^ID$/i.test(x)) || h.some((x) => /board/i.test(x)), "it is the Bulk edit layout: " + h.slice(0, 6));
      await A.click("#btn-export");
      await A.locator("#modal-missions-export:not(.hidden)").waitFor();
      assert.equal(await A.locator("input[name=missions-export-layout]:checked").getAttribute("value"), "edit", "the last choice is remembered");
      await A.check("input[name=missions-export-layout][value=workbook]");
      await A.click("#modal-missions-export [data-close].btn");
    });

    await step("both layouts are fully inside the dialog, on desktop and on a phone, and a click on the text picks one", async () => {
      const check = async (page, where, openIt = () => page.click("#btn-export")) => {
        await openIt();
        await page.locator("#modal-missions-export:not(.hidden)").waitFor();
        await page.waitForTimeout(300);   // the side panel slides in
        const m = await page.evaluate(() => {
          const dlg = document.querySelector("#modal-missions-export"), body = dlg.querySelector(".modal-body"), d = dlg.getBoundingClientRect();
          return { vw: innerWidth, d: [d.left, d.right], sw: body.scrollWidth, cw: body.clientWidth,
            opts: [...dlg.querySelectorAll("#missions-export-layout label")].map((l) => { const r = l.getBoundingClientRect(); return [r.left, r.right]; }) };
        });
        assert.equal(m.opts.length, 2, where + ": two layouts");
        assert.ok(m.d[0] >= 0 && m.d[1] <= m.vw + 0.5, where + ": the dialog fits the window " + JSON.stringify(m));
        assert.ok(m.sw <= m.cw + 1, where + ": nothing runs past the dialog's edge " + JSON.stringify(m));
        for (const [l, r] of m.opts) assert.ok(l >= m.d[0] && r <= m.d[1] + 0.5, where + ": each layout is inside the dialog " + JSON.stringify(m));
        await page.locator("#missions-export-layout label", { hasText: "Editable list" }).click();   // a real click on the card
        assert.equal(await page.locator("input[name=missions-export-layout]:checked").getAttribute("value"), "edit", where + ": Editable list picked");
        await page.locator("#missions-export-layout label", { hasText: "Admins' workbook layout" }).click();
        assert.equal(await page.locator("input[name=missions-export-layout]:checked").getAttribute("value"), "workbook", where + ": workbook layout picked");
        await page.click("#modal-missions-export [data-close].btn");
      };
      await check(A, "desktop");
      const phone = await open("?demo", { ...devices["iPhone 13"] });
      await toMissions(phone.page);
      await check(phone.page, "phone", async () => {   // on a phone Export sits in the ⋯ menu
        await phone.page.click("#m-more");
        await phone.page.locator("#m-more-menu .tb-item", { hasText: "Export" }).click();
      });
      assert.deepEqual(phone.errors, []);
      await phone.ctx.close();
    });

    await step("in Thai the button and its message are translated", async () => {
      await A.evaluate(() => I18N.setLang("th"));
      await A.click("#btn-export");
      await A.locator("#modal-missions-export:not(.hidden)").waitFor();
      const dlg = (await A.locator("#modal-missions-export").innerText()).replace(/Export|Read me|ID|Etraq|Bulk edit|Excel|\(|\)/g, "");
      assert.ok(/[\u0E00-\u0E7F]/.test(dlg) && !/[A-Za-z]{3}/.test(dlg), "the dialog is in Thai: " + dlg);
      await A.click("#modal-missions-export [data-close].btn");
      await download(A);
      const t = await lastToast(A);
      assert.ok(/[\u0E00-\u0E7F]/.test(t) && !/Exported/.test(t), "the message is in Thai: " + t);
      await A.evaluate(() => I18N.setLang("en"));
    });

    assert.deepEqual(admin.errors, [], "no page errors");
    console.log("all mission workbook export checks passed");
  } catch (e) { failed = true; }
  await browser.close();
  server.close();
  process.exit(failed ? 1 : 0);
})();
