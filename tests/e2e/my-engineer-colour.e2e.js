/* Acceptance run for "engineers choose their own colour" (Settings -> My account, set_my_engineer_color,
   migration-2026-12-20) and the order of Settings -> Board setup, driving the real app in Chromium against the shared
   fake backend.
     NODE_PATH=$(npm root -g) node tests/e2e/my-engineer-colour.e2e.js
   It covers: the Board setup order in the rail; an Engineer whose role may NOT edit Settings picking their colour in
   My account, the "looks almost the same as" note, Save changes, their cards and an Admin's board following; an
   Engineer with no engineer record yet getting one; a Viewer and a Manager who is not on the Engineers list not seeing
   the card. Exits non-zero on the first failed check. */
"use strict";

const assert = require("node:assert/strict");
const h = require("./harness");

const T = h.iso(new Date());
const SRC = h.isWeekend(T) ? h.prevWorking(T) : T;
const ADMIN = { id: "00000000-0000-0000-0000-0000000000ad", email: "admin.z@example.com", role: "admin" };
const MANAGER = { id: "00000000-0000-0000-0000-0000000000ae", email: "mgr.m@example.com", role: "manager" };

async function step(name, fn) {
  try { await fn(); console.log("ok - " + name); }
  catch (e) { console.log("FAIL - " + name + "\n   " + (e && e.stack || e).split("\n").slice(0, 6).join("\n   ")); throw e; }
}

(async () => {
  const env = await h.launch();
  try {
    const db = new h.FakeDb();
    h.seedBase(db, { src: SRC });
    db.seed("profiles", [
      { id: ADMIN.id, email: ADMIN.email, full_name: "Admin Z", display_name: "Admin.Z", role_key: "admin", status: "active" },
      { id: MANAGER.id, email: MANAGER.email, full_name: "Mgr M", display_name: "Mgr.M", role_key: "manager", status: "active" },
    ]);
    // Eng One is eng.a's record; eng.b has the Engineer role but no record yet
    db.t("engineers").find((e) => e.id === "eng-1").profile_id = h.USERS.a.id;
    // the Engineer role may look at Settings but not change it: picking their own colour must not need it
    db.t("role_permissions").find((r) => r.role_key === "engineer" && r.area === "settings").level = "view";
    const rec = (id) => db.t("engineers").find((e) => e.id === id);

    const openSettings = async (p) => { await p.click("#btn-avatar"); await p.click("#btn-settings"); await p.waitForSelector("#settings-view:not(.hidden)"); };
    const tab = async (p, t) => { await p.click(`#settings-tabs [data-tab=${t}]`); await p.waitForFunction((x) => state.settingsTab === x, t); };
    const typeHex = async (p, hex) => {
      await p.click("#account-colour-pick .sw-pick input[type=color]");
      await p.waitForSelector(".cf-pop");
      await p.fill(".cf-pop .cf-hex input", hex);
      await p.press(".cf-pop .cf-hex input", "Enter");
      await p.waitForSelector(".cf-pop", { state: "detached" });
    };
    const cardTop = (p, id) => p.evaluate((m) => {
      const el = document.querySelector(`.mission-card[data-mission-id="${m}"]`);
      return el ? getComputedStyle(el).borderTopColor : null;
    }, id);

    const admin = await env.openAs(db, ADMIN);
    await admin.page.evaluate((d) => { state.date = d; return refreshAndRender(); }, SRC);

    await step("Board setup lists places, then missions, then people", async () => {
      const p = admin.page;
      await openSettings(p);
      const tabs = await p.$$eval('#settings-tabs .settings-tab[data-group="board"]:not(.hidden)', (bs) => bs.map((b) => b.dataset.tab));
      // Mission numbers shows only while there are no sites; Sites, Mission lists, Required fields and Crew link only once their migration has run
      const want = ["boards", "areas", "sites", "missionnum", "missionlists", "missionrequired", "engineers", "hostexp", "crew"].filter((t) => tabs.includes(t));
      assert.deepEqual(tabs, want);
      for (const t of ["boards", "areas", "engineers", "hostexp"]) assert.ok(tabs.includes(t), t + " is offered");
      assert.ok(tabs.indexOf("boards") < tabs.indexOf("engineers"));
      // an Admin who is not an engineer has no colour of their own
      await tab(p, "account");
      assert.equal(await p.locator("#account-colour").isVisible(), false, "an Admin with no engineer record has no colour card");
      await p.click("#btn-settings-back");
    });

    const a = await env.openAs(db, h.USERS.a);
    await a.page.evaluate((d) => { state.date = d; return refreshAndRender(); }, SRC);

    await step("an Engineer without Settings edit picks their own colour in My account", async () => {
      const p = a.page;
      await openSettings(p);
      assert.equal(await p.locator('#settings-tabs [data-tab="engineers"]').isVisible(), false, "Settings -> Engineers is not theirs to change");
      await tab(p, "account");
      await p.waitForSelector("#account-colour:not(.hidden)");
      assert.equal(await p.locator("#account-colour-pick .sw-pick b").innerText(), "A8D98A", "it starts at their saved colour");
      // close to Eng Two's #f6a06b: the note names them
      await typeHex(p, "F6A06C");
      await p.waitForSelector("#account-colour-clash:not(.hidden)");
      assert.match(await p.locator("#account-colour-clash").innerText(), /Eng Two/);
      await typeHex(p, "123456");
      await p.waitForSelector("#account-colour-clash.hidden", { state: "attached" });
      assert.equal(rec("eng-1").color, "#a8d98a", "nothing is saved before Save changes");
      await p.click("#btn-sv-save");
      await p.waitForFunction(() => !anySettingsDirty());
      assert.equal(rec("eng-1").color, "#123456", "Save changes writes it");
      assert.equal(rec("eng-2").color, "#f6a06b", "nobody else's colour changes");
      assert.equal(await p.locator("#account-colour-pick .sw-pick b").innerText(), "123456");
      await p.click("#btn-settings-back");
      await p.waitForFunction(() => D().engineers.find((e) => e.id === "eng-1").color === "#123456");
      assert.equal(await cardTop(p, "s101"), "rgb(18, 52, 86)", "their mission card takes the colour");
      assert.deepEqual(a.errors, [], "no errors in the console");
    });

    await step("an Admin's board follows without a reload", async () => {
      const p = admin.page;
      await p.waitForFunction(() => D().engineers.find((e) => e.id === "eng-1").color === "#123456", null, { timeout: 5000 });
      await p.evaluate(() => refreshAndRender());
      assert.equal(await cardTop(p, "s101"), "rgb(18, 52, 86)");
    });

    await step("an Engineer with no record yet gets one when they save", async () => {
      const b = await env.openAs(db, h.USERS.b);
      const p = b.page;
      await openSettings(p);
      await tab(p, "account");
      await p.waitForSelector("#account-colour:not(.hidden)");
      const before = db.t("engineers").length;
      await typeHex(p, "7B3FC4");
      await p.click("#btn-sv-save");
      await p.waitForFunction(() => !anySettingsDirty());
      const mine = db.t("engineers").filter((e) => e.profile_id === h.USERS.b.id);
      assert.equal(db.t("engineers").length, before + 1);
      assert.equal(mine.length, 1);
      assert.equal(mine[0].color, "#7b3fc4");
      assert.equal(await p.locator("#account-colour-pick .sw-pick b").innerText(), "7B3FC4", "the card shows the saved colour");
      assert.deepEqual(b.errors, []);
    });

    await step("a Viewer and a Manager who is not on the Engineers list see no colour card", async () => {
      for (const u of [h.USERS.v, MANAGER]) {
        const x = await env.openAs(db, u);
        await openSettings(x.page);
        await tab(x.page, "account");
        assert.equal(await x.page.locator("#account-colour").isVisible(), false, u.email);
        assert.deepEqual(x.errors, []);
      }
    });

    console.log("all ok");
  } finally {
    await env.close();
  }
})().catch(() => process.exit(1));
