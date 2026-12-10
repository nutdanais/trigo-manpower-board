/* Acceptance run for Sites (migration-2026-12-14) in the browser-only demo (/?demo): the real app against the in-memory sample
   database. Checks that
     - Settings -> Sites lists the sites with their full names and how many missions use each; a site in use cannot be deleted,
       one that is not can (asked twice); a new site is added in capitals with its full name, a rename is saved at once, and
       a bad code, a missing name and a duplicate are refused in words,
     - the New mission form picks the site first (a drop-down with the code and the full name), starts the number with it,
       refuses a number of another site, a site that is not on the list and a typo, saves a good number, and gives a temporary
       number from the picked site,
     - Settings -> Mission numbers says the list decides now,
     - an Engineer and a Site Admin have the Sites section, a Viewer has none,
     - in Thai nothing is left in English in the section, and a phone shows it without sideways scrolling.
   It serves the repo itself and blocks every request that is not local.
     NODE_PATH=$(npm root -g) node tests/e2e/sites.e2e.js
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
      const file = path.join(ROOT, url === "/" ? "index.html" : url);   // config.js is deliberately not served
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
  const yy = String(new Date().getFullYear()).slice(2);
  const toSettings = async (page) => { await page.click("#btn-avatar"); await page.click("#btn-settings"); await page.waitForSelector("#settings-view:not(.hidden)"); };
  const tab = (page, name = "sites") => page.locator(`#settings-tabs .settings-tab[data-tab="${name}"]`);
  const item = (page, code) => page.locator(`#sites-pane .site-item[data-code="${code}"]`);
  /* a site opens in place to name or delete it; open() leaves it open */
  const openSite = async (page, code) => { if (!(await item(page, code).locator(".site-edit").count())) await item(page, code).locator(".site-row").click(); await item(page, code).locator(".site-edit").waitFor(); };
  const lastToast = (page) => page.evaluate(() => { const t = [...document.querySelectorAll("#toast-stack .toast-msg")]; return t.length ? t[t.length - 1].textContent : ""; });
  const toMissions = async (page) => { await page.evaluate(() => { if (state.settingsOpen) closeSettingsView(); D().activeBoardId = MISSIONS_ID; return refreshAndRender(); }); await page.locator("#btn-add-mission-list").waitFor(); };
  const newMissionForm = async (page) => {
    await toMissions(page);
    await page.click("#btn-add-mission-list");
    await page.locator("#modal-mission:not(.hidden)").waitFor();
    await page.selectOption("#mission-board", { index: 0 });
    const host = await page.evaluate(() => D().hosts[0].name);
    const eng = await page.evaluate(() => engineerLabelFor(D().engineers[0].id));
    await page.fill("#form-mission [name=host]", host);
    await page.fill("#form-mission [name=customer]", "Cust Fresh");
    await page.fill("#form-mission [name=engineer]", eng);
  };
  const save = async (page) => { await page.click("#form-mission button[type=submit]"); await page.waitForTimeout(300); };
  const addSite = async (page, code, name) => {
    await page.fill("#sites-pane .site-new-code", code);
    await page.fill("#sites-pane .site-new-name", name);
    await page.click("#sites-pane .site-add");
  };
  let failed = false;
  try {
    const admin = await open("?demo");
    const A = admin.page;

    await step("Settings → Sites lists the sites with their names and the missions using each; one in use cannot be deleted", async () => {
      await toSettings(A);
      await tab(A).waitFor();
      await tab(A).click();
      await A.locator("#sites-pane .site-item").first().waitFor();
      assert.deepEqual(await A.locator("#sites-pane .site-code").allInnerTexts(), ["AMATA", "BANGM", "BANGN", "HEVMITH", "LCBTH", "RYGTH", "WELGR"]);
      assert.match(await item(A, "BANGN").locator(".site-full").innerText(), /Bang Na Plant/);
      assert.match(await item(A, "BANGN").locator(".site-n").innerText(), /\d+ missions?/, "BANGN has missions");
      assert.equal(await item(A, "HEVMITH").locator(".site-n").innerText(), "No mission yet");
      assert.equal(await A.locator("#sites-pane .site-del").count(), 0, "no Delete until a site is opened");
      await openSite(A, "BANGN");
      assert.equal(await item(A, "BANGN").locator(".site-name").inputValue(), "Bang Na Plant (sample)");
      assert.equal(await item(A, "BANGN").locator(".site-del").count(), 0, "a site in use cannot be deleted");
      assert.match(await item(A, "BANGN").locator(".site-inuse").innerText(), /Used by \d+ missions, so it can't be deleted/);
      await openSite(A, "HEVMITH");
      assert.equal(await item(A, "BANGN").locator(".site-edit").count(), 0, "one site open at a time");
      assert.equal(await item(A, "HEVMITH").locator(".site-del").isDisabled(), false);
      await item(A, "HEVMITH").locator(".site-cancel").click();
      assert.match(await A.locator("#sites-pane .site-all").innerText(), /All\s*7/, "the count");
      assert.equal((await A.evaluate(() => svHomeMeta("sites"))).sub, "7 sites", "the section's line on the Settings home");
    });

    await step("sites to check: no full name, and a code only one mission uses; the rail and a chip find them", async () => {
      assert.deepEqual(await A.locator("#sites-pane .site-item.site-look").evaluateAll((els) => els.map((e) => e.dataset.code)), ["BANGM", "WELGR"]);
      assert.match(await item(A, "WELGR").locator(".site-full.site-noname").innerText(), /No full name/, "no name: said where the name would be");
      assert.match(await item(A, "BANGM").locator(".site-flag").innerText(), /1 mission only/);
      assert.equal(await item(A, "BANGN").locator(".site-flag").count(), 0, "a site many missions use is not flagged");
      assert.equal(await item(A, "HEVMITH").locator(".site-flag").count(), 0, "a site no mission uses yet is new, not flagged");
      assert.match(await A.locator("#sites-pane .site-tocheck").innerText(), /To check\s*2/);
      assert.equal(await tab(A).locator(".st-n.st-badge").innerText(), "2", "the rail flags them");
      await A.click("#sites-pane .site-only");
      assert.deepEqual(await A.locator("#sites-pane .site-code").allInnerTexts(), ["BANGM", "WELGR"], "Show only these");
      // a full name takes WELGR off the list
      await openSite(A, "WELGR");
      await item(A, "WELGR").locator(".site-name").fill("Wellgrow Estate (sample)");
      await item(A, "WELGR").locator(".site-name").press("Enter");
      await A.waitForFunction(() => document.querySelectorAll("#sites-pane .site-item.site-look").length === 1);
      assert.equal(await tab(A).locator(".st-n").innerText(), "1");
      assert.equal(await A.locator("#sites-pane .site-tocheck").innerText().then((t) => /1/.test(t)), true, "To check counts 1");
      await A.click("#sites-pane .site-all");
      assert.equal(await A.locator("#sites-pane .site-item").count(), 7, "every site again");
      assert.equal(await A.locator("#sv-foot").isVisible(), false, "a section that saves at once has no Save bar");
    });

    await step("a site is added in capitals with its full name; a bad code, no name and a duplicate are refused in words", async () => {
      await addSite(A, "x", "Too short");
      assert.match(await lastToast(A), /2 to 10 capital letters or digits/);
      await addSite(A, "newst", "");
      assert.match(await lastToast(A), /full name too/);
      await addSite(A, "bangn", "Again");
      assert.match(await lastToast(A), /BANGN is already a site/);
      await addSite(A, "newst", "  New Site Works  ");
      await item(A, "NEWST").waitFor();
      assert.equal(await item(A, "NEWST").locator(".site-full").innerText(), "New Site Works", "the name trimmed");
      assert.equal(await A.evaluate(() => cloud.sites().some((s) => s.code === "NEWST")), true);
      assert.equal(await A.evaluate(() => MissionNumber.check("NEWST.26.0001").ok), true, "the number rules take it at once");
      assert.equal(await A.locator("#sites-pane .site-new-code").inputValue(), "", "the box is empty again");
    });

    await step("a full name is renamed at once; an unused site is deleted after asking twice; a used one stays", async () => {
      await openSite(A, "NEWST");
      await item(A, "NEWST").locator(".site-name").fill("New Site Works Ltd");
      await item(A, "NEWST").locator(".site-save").click();
      await A.waitForFunction(() => cloud.siteName("NEWST") === "New Site Works Ltd");
      await openSite(A, "NEWST");
      await item(A, "NEWST").locator(".site-del").click();
      assert.match(await item(A, "NEWST").locator(".site-del").innerText(), /Really delete/);
      await item(A, "NEWST").locator(".site-del").click();
      await item(A, "NEWST").waitFor({ state: "detached" });
      assert.equal(await A.evaluate(() => cloud.sites().some((s) => s.code === "NEWST")), false);
      assert.equal(await A.evaluate(() => MissionNumber.check("NEWST.26.0001").ok), false, "and its numbers are refused again");
    });

    await step("Settings → Mission numbers leaves the rail while there are sites: the list decides now", async () => {
      assert.equal(await tab(A, "missionnum").isVisible(), false, "nothing to set there while there is a site");
      assert.match(await A.locator("#sites-pane .sv-how").textContent(), /Mission numbers is not shown/);
      assert.equal(await A.evaluate(() => { goSettingsTab("missionnum"); return state.settingsTab; }) === "missionnum", false, "and it cannot be opened");
    });

    await step("the New mission form picks the site first and starts the number with it", async () => {
      await newMissionForm(A);
      assert.equal(await A.locator("#mission-prefix-row").isVisible(), true, "the site row is there for an Etraq number too");
      assert.equal(await A.locator("#form-mission [name=sitepick]").isVisible(), true);
      assert.equal(await A.locator("#form-mission [name=sitecode]").isVisible(), false, "no free-text site code");
      const opts = await A.locator("#form-mission [name=sitepick] option").allInnerTexts();
      assert.deepEqual(opts.slice(0, 2), ["Pick the site…", "AMATA — Amata City Industrial Estate (sample)"]);
      assert.ok(opts.some((o) => /^HEVMITH — Hevmith Works/.test(o)), "a 7-character site is there");
      assert.match(await A.locator("#mission-number-note").innerText(), /Pick the site first/);
      await A.selectOption("#form-mission [name=sitepick]", "HEVMITH");
      assert.equal(await A.inputValue("#form-mission [name=number]"), "HEVMITH.", "the number starts with the site");
      assert.equal(await A.getAttribute("#form-mission [name=number]", "placeholder"), `e.g. HEVMITH.${yy}.0007`);
    });

    await step("a number of another site, a site not on the list and a typo are refused; a good number is saved", async () => {
      await A.fill("#form-mission [name=number]", `BANGN.${yy}.0707`);
      assert.match(await A.locator("#mission-number-note").innerText(), /starts with BANGN, but the site picked is HEVMITH/);
      await save(A);
      assert.match(await lastToast(A), /starts with BANGN, but the site picked is HEVMITH/);
      await A.selectOption("#form-mission [name=sitepick]", "");
      await A.fill("#form-mission [name=number]", `NOSIT.${yy}.0707`);
      await save(A);
      assert.match(await lastToast(A), /NOSIT is not in the Sites list/);
      await A.fill("#form-mission [name=number]", `HEVMIT.${yy}.0707`);
      await save(A);
      assert.match(await lastToast(A), /HEVMIT is not in the Sites list/, "a typo of HEVMITH");
      await A.selectOption("#form-mission [name=sitepick]", "HEVMITH");
      await A.fill("#form-mission [name=number]", `HEVMITH.${yy}.0707`);
      await save(A);
      await A.waitForFunction((n) => (D().register || []).some((r) => r.number === n), `HEVMITH.${yy}.0707`);
      assert.equal(await A.evaluate(() => cloud.sites().find((s) => s.code === "HEVMITH").name), "Hevmith Works (sample, no mission yet)");
      await toSettings(A); await tab(A).click();
      assert.match(await item(A, "HEVMITH").locator(".site-flag").innerText(), /1 mission only/, "and the site now has a mission");
      await openSite(A, "HEVMITH");
      assert.equal(await item(A, "HEVMITH").locator(".site-del").count(), 0, "so it cannot be deleted any more");
      await item(A, "HEVMITH").locator(".site-cancel").click();
    });

    await step("a temporary number comes from the picked site; the site must be picked", async () => {
      await newMissionForm(A);
      await A.check("#form-mission [name=numMode][value=temp]");
      assert.match(await A.locator("#mission-number-note").innerText(), /Pick the site the mission is at/);
      await A.selectOption("#form-mission [name=sitepick]", "AMATA");
      assert.match(await A.locator("#mission-number-note").innerText(), new RegExp(`temporary number AMATA\\.${yy}\\.TMP\\d{3}`));
      await save(A);
      await A.waitForFunction((y) => (D().register || []).some((r) => new RegExp("^AMATA\\." + y + "\\.TMP\\d{3}$").test(r.number)), yy);
    });

    await step("a number whose site is not on the list is a wrong number on the board", async () => {
      const bad = await A.evaluate(() => MissionNumber.kindOf("OLDST.26.0001"));
      assert.equal(bad, "bad");
      assert.equal(await A.evaluate(() => MissionNumber.unlistedSite("OLDST.26.0001")), "OLDST");
    });

    await step("an Engineer and a Site Admin have the Sites section, a Viewer has none", async () => {
      for (const [role, has] of [["engineer", true], ["siteadmin", true], ["viewer", false]]) {
        const o = await open("?demo&role=" + role);
        await toSettings(o.page).catch(() => {});
        assert.equal(await tab(o.page).isVisible().catch(() => false), has, role + (has ? " has" : " has no") + " Sites section");
        if (has) {
          await tab(o.page).click();
          await addSite(o.page, "ZZTEST", "Test site");
          await item(o.page, "ZZTEST").waitFor();
        }
        assert.deepEqual(o.errors, []);
        await o.ctx.close();
      }
    });

    await step("in Thai, the Sites section leaves no English behind", async () => {
      await A.evaluate(() => I18N.setLang("th"));
      const english = (txt) => (txt.replace(/AMATA|BANGN|BANGM|WELGR|LCBTH|RYGTH|HEVMITH|\(sample[^)]*\)|[A-Za-z ]+ (Plant|Works|Terminal|Hub|Estate)|TRIGO|undefined|null/g, "").match(/[A-Za-z]{2,}/g) || []);
      const shownIn = (sel) => A.evaluate((q) => {
        const el = document.querySelector(q).cloneNode(true);
        el.querySelectorAll("[data-no-i18n]").forEach((x) => x.remove());
        const attrs = [...el.querySelectorAll("[title],[aria-label],[placeholder]")].map((x) => [x.title, x.getAttribute("aria-label"), x.placeholder].join(" "));
        return el.textContent.replace(/\s+/g, " ") + "\n" + attrs.join("\n");
      }, sel);
      await A.evaluate(() => { if (!state.settingsOpen) openSettingsView("sites"); else goSettingsTab("sites"); });
      await A.waitForTimeout(400);
      const pane = await shownIn("#sites-pane");
      if (english(pane).length) console.log(pane);
      assert.deepEqual(english(pane), [], "the section");
      await A.evaluate(() => closeSettingsView());
      await A.evaluate(() => I18N.setLang("en"));
      await newMissionForm(A);
      await A.evaluate(() => I18N.setLang("th"));
      await A.waitForTimeout(300);
      const note = await A.locator("#mission-number-note").innerText();
      assert.deepEqual(english(note), [], "the note under the number: " + note);
      await A.evaluate(() => closeModal());
      await A.evaluate(() => I18N.setLang("en"));
      assert.deepEqual(admin.errors, []);
    });

    await step("a phone shows the Sites section without sideways scrolling", async () => {
      const o = await open("?demo", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      await o.page.evaluate(() => openSettingsView("sites"));
      await o.page.locator("#sites-pane .site-item").first().waitFor();
      const wide = await o.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1 || document.querySelector("#sites-pane").scrollWidth > document.querySelector("#sites-pane").clientWidth + 1);
      assert.equal(wide, false, "no horizontal scroll");
      assert.deepEqual(o.errors, []);
      await o.ctx.close();
    });

    await admin.ctx.close();
    console.log("ALL SITES CHECKS PASSED");
  } catch (e) {
    failed = true;
  } finally {
    await browser.close();
    server.close();
  }
  if (failed) process.exit(1);
})();
