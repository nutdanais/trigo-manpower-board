/* Acceptance run for the workbook import (Missions -> Import workbook) in the browser-only demo (/?demo): the real app against the
   in-memory sample database. Checks that
     - the button is there for an Admin and not for an Engineer or a Viewer,
     - a workbook made by Workbook export (with new missions, one already in the app, a bad row and an unknown host) shows a preview
       that counts them, asks for the board and shift of the new missions and names what it cannot use,
     - Import puts the new missions on the Missions list of the chosen board (on no day), keeps what the app already has on the
       mission that was there, adds the suffixes and last year's number, and a second import adds nothing,
     - a file that is not the workbook is refused in plain words, and
     - in Thai nothing is left in English in the dialog.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/mission-import.e2e.js
   Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { chromium } = require("playwright");
const ExcelJS = require("../../vendor/exceljs.min.js");
const W = require("../../mission-workbook.js");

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
  catch (e) { console.log("FAIL - " + name + "\n   " + (e && e.stack || e).split("\n").slice(0, 30).join("\n   ")); throw e; }
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const open = async (query, opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, ...opts });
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
  const yy = String(new Date().getFullYear()).slice(2);
  const N = (k) => `BANGN.${yy}.${k}`;
  const mission = (number, o = {}) => ({
    number, previousNumber: "", customer: "Import Cust", hosts: ["Nowhere Plant"], hostContacts: [], engineer: "", openedOn: `20${yy}-01-05`, closedOn: "", status: "open",
    dataEntry: "IN USED", customerCode: "123456", description: "Sort the parts", prescriber: "QA", parts: [{ no: "P-1", name: "Housing", note: "" }], system: "Engine", subSystem: "",
    missionType: "", operation: "Sort", breakpoint: { qty: null, unit: "", tbc: true }, agreedPace: [], wishedPace: [], customerContacts: [], wiStatus: "Uploaded", moStatus: "Received",
    financeDocs: ["PO"], financeRemark: "", invoicingType: "Hourly", rateProfile: "", riskAnalysis: "", customerRates: [{ label: "", amount: 210, currency: "THB", unit: "hour" }],
    pieceRates: [], managementFee: "", transport: "", invoiceTiming: "", notes: [{ body: "From the workbook", createdAt: `20${yy}-02-03T09:00:00Z`, createdBy: "Nok" }],
    periods: [{ suffix: "AA", month: `20${yy}-01-01`, plan: "continue" }, { suffix: "AB", month: `20${yy}-02-01`, plan: "continue" }], ...o,
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wbi-"));
  const writeBook = async (file, missions, extra) => {
    const { workbook } = await W.buildWorkbook(ExcelJS, { missions, have: { details: true, admin: true, suffix: true, rates: true, fees: true }, generated: "x" });
    if (extra) extra(workbook.getWorksheet("Missions"));
    fs.writeFileSync(file, Buffer.from(await workbook.xlsx.writeBuffer()));
    return file;
  };
  let failed = false;
  try {
    const admin = await open("?demo");
    const A = admin.page;
    await toMissions(A);
    const existing = await A.evaluate(() => { const r = D().register.find((x) => x.status === "open"); return { number: r.number, customer: r.customer, id: r.id }; });
    const book = await writeBook(path.join(dir, "book.xlsx"), [
      mission(N("9001"), { previousNumber: `BANGN.${String(+yy - 1)}.0301` }),
      mission(N("9002"), { status: "closed", closedOn: `20${yy}-02-20`, notes: [] }),
      mission(existing.number, { customer: "Should Not Overwrite", notes: [] }),
    ], (ws) => { ws.addRow([]); ws.addRow(["", "", "NOT-A-NUMBER"]); });

    await step("the Import workbook button is for the Admin only", async () => {
      assert.equal(await A.locator("#btn-missions-import").isVisible(), true);
      for (const role of ["engineer", "viewer"]) {
        const o = await open("?demo&role=" + role);
        await toMissions(o.page);
        assert.equal(await o.page.locator("#btn-missions-import").isVisible(), false, role + " has no import");
        assert.deepEqual(o.errors, []);
        await o.ctx.close();
      }
    });

    await step("the preview counts new, finished and filled missions, asks for the board and shift, and names what it cannot use", async () => {
      await A.click("#btn-missions-import");
      await A.locator("#modal-wbimport:not(.hidden)").waitFor();
      await A.setInputFiles("#wbi-file", book);
      await A.locator("#wbi-preview .bulk-chips").waitFor();
      const chips = await A.locator("#wbi-preview .stat-chip").allInnerTexts();
      assert.deepEqual(chips.map((c) => c.replace(/\s+/g, " ")), ["New missions: 2", "To fill in: 1", "Nothing to add: 0"]);
      const text = await A.locator("#wbi-preview").innerText();
      assert.match(text, /Suffixes:\s*6/, "two suffixes for each of the three missions");
      assert.match(text, /Numbers of last year:\s*1/);
      assert.match(text, /New missions that come in Closed:\s*1/);
      assert.match(text, /Nowhere Plant/, "the host that is not in the Host list is named");
      assert.match(text, /NOT-A-NUMBER/, "the bad row is named");
      assert.equal(await A.locator("#wbi-board option").count() > 0, true, "the board of the new missions is asked for");
      assert.equal(await A.locator("input[name=wbi-place][value=list]").isChecked(), true, "the Missions list only is the default");
      assert.equal(await A.locator("input[name=wbi-place][value=board]").count(), 1, "putting them straight on the board is offered");
      assert.doesNotMatch(text, /two suffixes in one month/i, "two suffixes in one month is normal: not flagged");
      assert.equal(await A.locator("input[name=wbi-mode][value=fill]").isChecked(), true, "fill empty fields only is the default");
      assert.equal(await A.locator("#wbi-copy").count(), 1, "adding a mission of another board as a duplicate is offered");
      assert.equal(await A.locator("#btn-wbi-apply").isEnabled(), true);
    });

    await step("Import adds the new missions to the Missions list (on no day), fills the old one without overwriting, and a second import adds nothing", async () => {
      const board = await A.locator("#wbi-board").inputValue();
      await A.selectOption("#wbi-shift", "night");
      const daysBefore = await A.evaluate(() => Object.values(cloud.data.plans || {}).reduce((n, b) => n + Object.keys(b).length, 0));
      await A.click("#btn-wbi-apply");
      await A.locator("#wbi-preview", { hasText: "Imported." }).waitFor();
      const r = await A.evaluate((a) => {
        const rows = (n) => D().register.filter((x) => x.number === n);
        return {
          n1: rows(a.n1).map((x) => [x.boardId, x.shift, x.source, x.status, x.customerCode, x.customer]),
          n2: rows(a.n2).map((x) => [x.status, x.closedOn]),
          sx1: cloud.suffixesOf(a.n1).map((x) => [x.suffix, x.endsOn]),
          sx2: cloud.suffixesOf(a.n2).map((x) => [x.suffix, x.endsOn, x.plan]),
          hist: (cloud.data.numberHistory || []).filter((h) => h.newNumber === a.n1).map((h) => h.oldNumber),
          old: rows(a.old).map((x) => [x.customer, x.customerCode]),
          money: cloud.missionMoneyFor(a.n1).customerRates.length,
          notes: cloud.missionMoneyFor(a.n1).notes.length,
        };
      }, { n1: N("9001"), n2: N("9002"), old: existing.number });
      assert.deepEqual(r.n1, [[board, "night", "list", "open", "123456", "Import Cust"]], "on the chosen board and shift, on the list");
      assert.deepEqual(r.n2, [["closed", `20${yy}-02-20`]]);
      assert.equal(r.sx1.length, 2);
      assert.equal(r.sx1[1][1], null, "the last suffix of an open mission stays open");
      assert.deepEqual(r.sx2.map((x) => x[2]), ["continue", "close"], "the finished mission's last suffix says Close");
      assert.deepEqual(r.hist, [`BANGN.${String(+yy - 1)}.0301`]);
      assert.equal(r.old[0][0], existing.customer, "the customer the app had is kept");
      assert.equal(r.old[0][1], "123456", "an empty field is filled");
      assert.equal(r.money, 1);
      assert.equal(r.notes, 1);
      assert.equal(await A.evaluate(() => Object.values(cloud.data.plans || {}).reduce((n, b) => n + Object.keys(b).length, 0)), daysBefore, "no board day was touched");
      // the second import: the same dialog, the same file again
      await A.setInputFiles("#wbi-file", []);
      await A.setInputFiles("#wbi-file", book);
      await A.locator("#wbi-preview .bulk-chips").waitFor();
      const chips = (await A.locator("#wbi-preview .stat-chip").allInnerTexts()).map((c) => c.replace(/\s+/g, " "));
      assert.deepEqual(chips, ["New missions: 0", "To fill in: 0", "Nothing to add: 3"], "everything is there now");
      assert.equal(await A.locator("#btn-wbi-apply").isEnabled(), false, "nothing to import");
    });

    await step("Put them straight on the board: a new open mission goes on the chosen day, with no crew", async () => {
      const book2 = await writeBook(path.join(dir, "book2.xlsx"), [mission(N("9003"), { notes: [] })]);
      await A.setInputFiles("#wbi-file", []);
      await A.setInputFiles("#wbi-file", book2);
      await A.locator("#wbi-preview .bulk-chips").waitFor();
      await A.check("input[name=wbi-place][value=board]");
      const board = await A.locator("#wbi-board").inputValue();
      const day = await A.locator("#wbi-date").inputValue();
      await A.click("#btn-wbi-apply");
      await A.locator("#wbi-preview", { hasText: "Imported." }).waitFor();
      assert.match(await A.locator("#wbi-preview").innerText(), /Put on the board:\s*1/);
      const on = await A.evaluate(async (a) => (await cloud.getMissionsForDate(a.board, a.day)).filter((m) => m.number === a.n).length, { board, day, n: N("9003") });
      assert.equal(on, 1, "the mission is on the board on the chosen day");
    });

    await step("Update from the file lists each change as old -> new and replaces the app's value", async () => {
      const book3 = await writeBook(path.join(dir, "book3.xlsx"), [mission(existing.number, { customer: "Changed By Update", notes: [] })]);
      await A.setInputFiles("#wbi-file", []);
      await A.setInputFiles("#wbi-file", book3);
      await A.locator("#wbi-preview .bulk-chips").waitFor();
      await A.check("input[name=wbi-mode][value=update]");
      await A.locator("#wbi-preview", { hasText: "What would change" }).waitFor();
      const text = await A.locator("#wbi-preview").innerText();
      assert.match(text, /Customer:[^\n]*Changed By Update/, "the change is listed old to new");
      assert.match(text, /To update:\s*1/);
      await A.click("#btn-wbi-apply");
      await A.locator("#wbi-preview", { hasText: "Imported." }).waitFor();
      assert.equal(await A.evaluate((n) => D().register.find((x) => x.number === n).customer, existing.number), "Changed By Update");
    });

    await step("a file that is not the workbook is refused in plain words", async () => {
      const wb = new ExcelJS.Workbook(); wb.addWorksheet("Other").addRow(["Name", "Phone"]);
      const f = path.join(dir, "other.xlsx"); fs.writeFileSync(f, Buffer.from(await wb.xlsx.writeBuffer()));
      await A.setInputFiles("#wbi-file", f);
      await A.locator("#wbi-preview .bulk-fatal").waitFor();
      assert.match(await A.locator("#wbi-preview").innerText(), /no column called Mission No\./);
      assert.equal(await A.locator("#btn-wbi-apply").isEnabled(), false);
      const txt = path.join(dir, "x.txt"); fs.writeFileSync(txt, "hello");
      await A.setInputFiles("#wbi-file", txt);
      assert.match(await A.locator("#wbi-preview").innerText(), /\.xlsx/);
    });

    await step("in Thai the dialog leaves no English behind", async () => {
      await A.setInputFiles("#wbi-file", book);
      await A.evaluate(() => I18N.setLang("th"));
      await A.waitForTimeout(300);
      const left = await A.evaluate(() => {
        const out = [];
        const root = document.querySelector("#modal-wbimport");
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walker.nextNode())) {
          const el = n.parentElement;
          if (!el || el.closest("[data-no-i18n]") || /^(SCRIPT|STYLE|OPTION)$/.test(el.tagName)) continue;
          // the skipped row quotes the cell as typed (NOT-A-NUMBER) and the example number: data, not interface
          const t = n.textContent.replace(/\s+/g, " ").trim().replace(/NOT-A-NUMBER|[A-Z]{2,10}\.\d{2}\.\d{4}/g, "");
          if (/[A-Za-z]{4,}/.test(t) && !/\.xlsx$/.test(t)) out.push(t);
        }
        return out;
      });
      assert.deepEqual(left, [], "English left in the Thai dialog");
      assert.match(await A.locator("#wbi-preview .bulk-problems li").last().innerText(), /^แถว \d+: NOT-A-NUMBER ไม่ใช่หมายเลขมิชชั่นในรูปแบบ /, "the skipped row reads in Thai");
      assert.match(await A.locator("#wbi-preview .stat-chip").first().innerText(), /^มิชชั่นใหม่:/, "the New missions chip in Thai");
      await A.evaluate(() => I18N.setLang("en"));
    });

    assert.deepEqual(admin.errors, [], "no page errors");
    console.log("all mission import checks passed");
  } catch (e) { failed = true; }
  await browser.close();
  server.close();
  process.exit(failed ? 1 : 0);
})();
