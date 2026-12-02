/* What's new: after sign-in the month's updates page opens in a popup, in the app's language. The tick box
   "Don't show this again" unlocks at the end of the page; ticked, the popup stays away for that person; not
   ticked, it shows once per browser session. Runs the real app against the shared fake backend:
     NODE_PATH=$(npm root -g) node tests/e2e/whats-new.e2e.js
   A browser driven by a test never sees the popup on its own (navigator.webdriver) unless the address has
   ?whatsnew, so every other test runs without it; this one turns it on with ?whatsnew. */
"use strict";

const assert = require("node:assert/strict");
const h = require("./harness");

const T = h.iso(new Date());
const SRC = h.isWeekend(T) ? h.prevWorking(T) : T;

async function step(name, fn) {
  try { await fn(); console.log("ok - " + name); }
  catch (e) { console.log("FAIL - " + name + "\n   " + (e && e.stack || e).split("\n").slice(0, 5).join("\n   ")); throw e; }
}

(async () => {
  const env = await h.launch();
  let failed = false;
  try {
    const db = new h.FakeDb();
    h.seedBase(db, { src: SRC });
    const a = await env.openAs(db, h.USERS.a);
    const p = a.page;
    const shown = () => p.locator("#modal-whatsnew:not(.hidden)").count().then((n) => n === 1);
    const frame = () => p.frameLocator("#whatsnew-frame");
    const scrollToEnd = () => frame().locator("footer").scrollIntoViewIfNeeded();
    const resetStores = () => p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("manpower.whatsnew")) localStorage.removeItem(k); sessionStorage.removeItem("manpower.whatsnew.shown"); });

    await step("a test browser does not get the popup on its own, so the other tests run without it", async () => {
      await p.waitForTimeout(500);
      assert.equal(await shown(), false);
    });

    await p.evaluate(() => history.replaceState(null, "", location.pathname + "?whatsnew"));

    await step("it opens the month's page in English; the tick box is locked until the end of the page", async () => {
      await resetStores();
      await p.evaluate(() => maybeShowWhatsNew());
      await p.waitForSelector("#modal-whatsnew:not(.hidden)");
      assert.match(await p.getAttribute("#whatsnew-frame", "src"), /december-2026-updates\/index\.html\?lang=en#en$/);
      await frame().locator("h1").waitFor();
      assert.equal(await frame().locator("html").getAttribute("lang"), "en");
      assert.equal(await p.isDisabled("#whatsnew-hide"), true, "locked before the end");
      assert.equal(await p.isVisible("#whatsnew-hint"), true, "it says why");
      await scrollToEnd();
      await p.waitForFunction(() => !document.querySelector("#whatsnew-hide").disabled);
      assert.equal(await p.isVisible("#whatsnew-hint"), false);
    });

    await step("closed without the tick: not again in this session, again in the next one", async () => {
      await p.click("#btn-whatsnew-close");
      assert.equal(await shown(), false);
      await p.evaluate(() => maybeShowWhatsNew());
      assert.equal(await shown(), false, "once per session");
      await p.evaluate(() => sessionStorage.removeItem("manpower.whatsnew.shown"));
      await p.evaluate(() => maybeShowWhatsNew());
      assert.equal(await shown(), true, "a new session shows it again");
    });

    await step("ticked: kept for this person, even when closed with the ×, and it stays away in a new session", async () => {
      await scrollToEnd();
      await p.waitForFunction(() => !document.querySelector("#whatsnew-hide").disabled);
      await p.check("#whatsnew-hide");
      await p.click("#modal-whatsnew .modal-close");
      const kept = await p.evaluate(() => localStorage.getItem("manpower.whatsnew." + state.myEmail.toLowerCase()));
      assert.equal(kept, "2026-12b");
      await p.evaluate(() => sessionStorage.removeItem("manpower.whatsnew.shown"));
      await p.evaluate(() => maybeShowWhatsNew());
      assert.equal(await shown(), false);
    });

    await step("in Thai the popup and the page are in Thai", async () => {
      await resetStores();
      await p.evaluate(() => I18N.setLang("th"));
      await p.evaluate(() => maybeShowWhatsNew());
      await p.waitForSelector("#modal-whatsnew:not(.hidden)");
      assert.match(await p.getAttribute("#whatsnew-frame", "src"), /#th$/);
      await frame().locator("h1").waitFor();
      assert.equal(await frame().locator("html").getAttribute("lang"), "th");
      assert.equal((await p.locator("#whatsnew-title").innerText()).trim(), "มีอะไรใหม่");
      assert.equal((await p.locator("#whatsnew-hide-row").innerText()).trim(), "ไม่ต้องแสดงอีก");
      await p.click("#btn-whatsnew-close");
      await p.evaluate(() => I18N.setLang("en"));
    });

    await step("the title bar sits inside the popup, with the page right under it", async () => {
      // the shared .modal h3 rule's top: -20px once lifted it 20px out of the popup and left a gap above the page
      await resetStores();
      await p.evaluate(() => maybeShowWhatsNew());
      await p.waitForSelector("#modal-whatsnew:not(.hidden)");
      await frame().locator("h1").waitFor();
      await p.waitForTimeout(400);   // the popup's opening animation
      const box = await p.evaluate(() => { const m = document.querySelector("#modal-whatsnew"), h = m.querySelector("h3"), f = m.querySelector("#whatsnew-frame");
        return { modal: m.getBoundingClientRect().top, title: h.getBoundingClientRect().top, titleEnd: h.getBoundingClientRect().bottom, frame: f.getBoundingClientRect().top }; });
      assert.ok(Math.abs(box.title - box.modal) < 1, `title at ${box.title}, popup at ${box.modal}`);
      assert.ok(Math.abs(box.frame - box.titleEnd) < 2, `page at ${box.frame}, title ends at ${box.titleEnd}`);
      await p.click("#modal-whatsnew .modal-close");
    });

    await step("no page errors", async () => { assert.deepEqual(a.errors, []); });
  } catch (e) {
    failed = true;
  } finally {
    await env.close();
  }
  if (failed) process.exit(1);
  console.log("\nwhats-new: all checks passed");
})();
