/* Crew notes (crew-notes.js, crew.js; migration-2026-12-14) on the demo's data: no database, no internet.
   Checks that
     - the crew-link strip has a fifth step, Notes, with how many notes the day has and how many people read them,
     - its list shows each note with who it is for and Opened / Got it counts, and the names on request,
     - a mission with a note to its crew carries a note tag on its card,
     - a person's right-click menu offers "Note to …", and the composer says whom the note reaches,
     - posting adds the note to the list,
     - on the phone (crew.html?demo, the same browser, so the same demo data) the notes show as slips above the ticket,
       must read first, and Got it turns the slip green,
     - in Thai nothing of the board side is left in English.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/crew-notes.e2e.js [screenshot-folder]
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
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + ".png") }); };
// the English words left in an element's text, outside the parts that are names and codes (data-no-i18n)
const english = (sel) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return ["(missing ${sel})"];
  const c = el.cloneNode(true); c.querySelectorAll("[data-no-i18n], option, select, input, textarea").forEach((x) => x.remove());
  return (c.innerText || "").split(/\\n+/).map((s) => s.trim()).filter((s) => /[A-Za-z]{3,}/.test(s.replace(/[A-Z]{2,}[A-Z0-9.]*|T\\d+|Toolbox|PPE|Safety Passport/g, ""))); })()`;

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
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await ctx.addInitScript(() => { if (!localStorage.getItem("manpower.lang")) localStorage.setItem("manpower.lang", "en"); });
    const page = await newPage(ctx);
    await page.goto(base + "?demo");
    await page.waitForSelector(".mission-card");

    let before = 0;
    await step("the crew-link strip has a fifth step, Notes, with the day's notes and who read them", async () => {
      await page.waitForSelector('#crew-steps [data-cs="notes"]');
      const t = await page.innerText('#crew-steps [data-cs="notes"]');
      assert.match(t, /Notes/);
      assert.match(t, /(\d+) notes? · \d+ of \d+ read · Got it \d+ of \d+/);
      before = Number(t.match(/(\d+) notes?/)[1]);
      // each person counts once: a note to everyone plus one to a mission is still one person, so the step never
      // shows more people than the board has (it read "60 of 123" beside a board of 121)
      const of = Number(t.match(/\d+ of (\d+) read/)[1]);
      const total = await page.evaluate(() => boardStats(D().activeBoardId).total);
      assert.ok(of <= total, `"of ${of}" is at most the board's ${total} people`);
      assert.ok(before >= 3, "the demo's sample notes");
    });

    await step("its list shows each note, whom it is for, and Opened / Got it, with the names on request", async () => {
      await page.click('#crew-steps [data-cs="notes"]');
      await page.waitForSelector("#crew-steps .cs-pop .cn-item");
      assert.equal(await page.locator("#crew-steps .cs-pop .cn-item").count(), before);
      const pop = await page.innerText("#crew-steps .cs-pop");
      assert.match(pop, /Must read/);
      assert.match(pop, /Opened \d+ of \d+/);
      assert.match(pop, /Got it \d+ of \d+/);
      await page.click('#crew-steps [data-cn="who"]');
      await page.waitForSelector("#crew-steps .cs-pop .cn-who");
      await shot(page, "1-notes-step");
      await page.keyboard.press("Escape");
    });

    await step("a mission with a note to its crew carries a note tag", async () => {
      const tag = page.locator(".mission-card .m-note-tag").first();
      await tag.waitFor();
      assert.match(await tag.getAttribute("title"), /crew note/);
    });

    await step("a person's menu offers Note to …, and the composer says whom it reaches", async () => {
      await page.locator(".mission-card .emp-card").first().click({ button: "right" });
      const item = page.locator("#context-menu").getByText(/^Note to .+…$/);
      await item.waitFor();
      await item.click();
      await page.waitForSelector("#modal-crew-note:not(.hidden)");
      assert.equal(await page.inputValue("#cn-aud"), "people");
      assert.match(await page.textContent("#cn-reach"), /Reaches 1 person on/);
      await page.click("#cn-post");
      assert.match(await page.textContent("#cn-err"), /Write the note first/);
    });

    await step("posting adds the note to the list", async () => {
      await page.fill("#cn-body", "Bring the torque wrench from the store, please.");
      assert.match(await page.textContent("#cn-count"), /^\d+$/);
      await page.click("#cn-post");
      await page.waitForSelector("#modal-crew-note", { state: "hidden" });
      await page.waitForFunction((n) => /(\d+) notes?/.test(document.querySelector('#crew-steps [data-cs="notes"]').innerText)
        && Number(document.querySelector('#crew-steps [data-cs="notes"]').innerText.match(/(\d+) notes?/)[1]) === n + 1, before);
    });

    await step("in Thai nothing of the step, its list, the composer or the menus is left in English", async () => {
      await page.evaluate(() => localStorage.setItem("manpower.lang", "th"));
      await page.reload();
      await page.waitForSelector('#crew-steps [data-cs="notes"]');
      assert.match(await page.innerText('#crew-steps [data-cs="notes"]'), /โน้ต · อ่านแล้ว \d+ จาก \d+ · รับทราบ/);
      await page.click('#crew-steps [data-cs="notes"]');
      await page.click('#crew-steps [data-cn="who"]');
      assert.deepEqual(await page.evaluate(english("#crew-steps .cs-pop")), []);
      await page.click('#crew-steps [data-cn="new"]');
      await page.waitForSelector("#modal-crew-note:not(.hidden)");
      assert.deepEqual(await page.evaluate(english("#modal-crew-note")), []);
      await shot(page, "2-composer-th");
      await page.evaluate(() => closeModal());
      await page.waitForSelector("#modal-crew-note", { state: "hidden" });
      await page.keyboard.press("Escape");   // and the Notes list
      await page.waitForTimeout(200);
      await page.locator(".mission-card .emp-card").first().click({ button: "right" });
      await page.locator("#context-menu").getByText(/^โน้ตถึง .+…$/).waitFor();
      assert.equal(await page.locator("#context-menu").getByText(/Note to/).count(), 0);
      await page.keyboard.press("Escape");
      await page.locator(".mission-card .mission-header").first().click({ button: "right" });
      await page.locator("#context-menu").getByText("โน้ตถึงทีม…").waitFor();
      assert.equal(await page.locator("#context-menu").getByText(/Note to/).count(), 0);
      await page.keyboard.press("Escape");
    });

    await step("on the phone the notes show above the ticket, must read first, and Got it turns the slip green", async () => {
      const ph = await newPage(ctx);
      await ph.setViewportSize({ width: 390, height: 844 });
      await ph.goto(base + "crew.html?demo");
      await ph.waitForSelector("#cr-id");
      // the page's own small grey notes (under the sign-in form, on a Leave or Standby card) are not note slips
      assert.equal(await ph.evaluate(() => getComputedStyle(document.querySelector(".cr-note")).backgroundColor), "rgba(0, 0, 0, 0)");
      const id = (await ph.textContent(".cr-demo")).match(/T\d+/)[0];
      await ph.fill("#cr-id", id);
      await ph.fill("#cr-pin", "4821");
      await ph.click("button[type=submit]");
      await ph.waitForSelector(".cr-slip");
      const slips = ph.locator(".cr-slip");
      assert.ok(await slips.count() >= 1);
      assert.match(await slips.first().getAttribute("class"), /\bmust\b/, "the must-read note comes first");
      const all = await ph.innerText("body");
      assert.ok(/โน้ตอีก|Bring the torque wrench/.test(all) || (await ph.locator(".cr-more").count()) > 0, "the note just posted is there, or folded under the rest");
      await shot(ph, "3-phone");
      await ph.click("[data-note-ok]");
      await ph.waitForSelector(".cr-slip.done");
      assert.match(await ph.innerText(".cr-slip.done"), /รับทราบแล้ว \d{2}:\d{2}/);
      await ph.close();
    });

    await step("no page errors", async () => assert.deepEqual(errors, []));
  } catch (e) {
    code = 1;
  } finally {
    await browser.close();
    server.close();
    process.exit(code);
  }
})();
