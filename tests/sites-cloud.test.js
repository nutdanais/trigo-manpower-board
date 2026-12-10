// node --test tests/*.test.js
// Sites (migration-2026-12-14) through the real cloud.js and the fake database: no site to begin with (any code in the right
// form works), a site is added in capitals and renamed, the mission number rules follow the list, the database refuses a number
// whose site is not on it and a site that missions use, a role without the right reads the list but cannot change it, and
// without the migration there are no sites. Fixtures are invented.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCloud, FakeDb } = require("./fake/load-cloud");

const ADMIN = { id: "u-a", email: "admin.a@example.com" };
const VIEW = { id: "u-v", email: "viewer.v@example.com" };
function setup(user = ADMIN, opts = {}) {
  const db = new FakeDb(opts);
  db.seed("roles", [{ key: "admin", label: "Admin", rank: 10, protected: true }, { key: "viewer", label: "Viewer", rank: 40, protected: false }]);
  db.seed("profiles", [{ id: ADMIN.id, email: ADMIN.email, role_key: "admin", status: "active" }, { id: VIEW.id, email: VIEW.email, role_key: "viewer", status: "active" }]);
  db.seed("role_permissions", [
    { role_key: "admin", area: "sites", level: "edit" }, { role_key: "viewer", area: "sites", level: "view" },
    { role_key: "admin", area: "board", level: "edit" },
  ]);
  db.seed("boards", [{ id: "b1", name: "Board One" }]);
  return loadCloud({ db, user });
}
const refused = (re) => (e) => { assert.match(String(e && e.message), re); return true; };
const load = async (env) => { await env.cloud._loadFeatures(); await env.cloud.loadSites(); };
const plain = (x) => JSON.parse(JSON.stringify(x));
const MN = (env) => env.context.MissionNumber;
const mission = (number, extra = {}) => ({ board_id: "b1", plan_date: "2026-12-14", number, host: "Host A", customer: "Cust A", shift: "day", ...extra });

test("no site to begin with: any site code in the right form works", async () => {
  const env = setup(); await load(env);
  assert.equal(env.cloud.data.features.sites, true);
  assert.deepEqual(plain(env.cloud.sites()), []);
  assert.equal(MN(env).sitesOn, false);
  assert.equal(MN(env).check("BANGM.26.0001").ok, true);
  const { error } = await env.sb.from("missions").insert(mission("BANGM.26.0001"));
  assert.equal(error, null, "the database does not look at the site either");
});

test("a site is added in capitals and renamed; the mission number rules follow the list", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  await c.addSite("hevmith", "  Hevmith Works  ");
  await c.addSite("BANGN", "Bang Na Plant");
  assert.deepEqual(plain(c.sites().map((s) => [s.code, s.name])), [["BANGN", "Bang Na Plant"], ["HEVMITH", "Hevmith Works"]]);
  assert.equal(c.data.sites.find((s) => s.code === "HEVMITH").createdBy, ADMIN.email, "who made it");
  assert.equal(c.siteName("HEVMITH"), "Hevmith Works");
  assert.equal(MN(env).sitesOn, true);
  assert.equal(MN(env).check("HEVMITH.26.0001").ok, true);
  assert.match(MN(env).check("BANGM.26.0001").error, /BANGM is not in the Sites list/);
  assert.equal(MN(env).kindOf("BANGM.26.0001"), "bad");
  await c.renameSite("HEVMITH", "Hevmith Works Ltd");
  assert.equal(c.siteName("HEVMITH"), "Hevmith Works Ltd");
  assert.ok(env.db.t("sites").find((s) => s.code === "HEVMITH").updated_by, "who renamed it");
});

test("a code that is not 2 to 10 capital letters or digits, or is there already, is refused in words", async () => {
  const env = setup(); await load(env);
  await env.cloud.addSite("BANGN", "Bang Na Plant");
  for (const bad of ["A", "ABCDEFGHIJK", "1ABC", "AB-C"]) await assert.rejects(() => env.cloud.addSite(bad, "x"), refused(/2 to 10 capital letters or digits/), bad);
  await assert.rejects(() => env.cloud.addSite("bangn", "Again"), refused(/BANGN is already a site/));
  assert.deepEqual(plain(env.cloud.sites().map((s) => s.code)), ["BANGN"]);
});

test("the database refuses a number whose site is not on the list, but keeps numbers already in use", async () => {
  const env = setup(); await load(env);
  env.db.seed("missions", [mission("LEGACY.26.0001")]);   // there before the list
  await env.cloud.addSite("BANGN", "Bang Na Plant");
  let r = await env.sb.from("missions").insert(mission("BANGM.26.0002", { plan_date: "2026-12-15" }));
  assert.match(String(r.error && r.error.message), /Site BANGM is not in the Sites list/);
  r = await env.sb.from("missions").insert(mission("bangn.26.0002", { plan_date: "2026-12-15" }));
  assert.equal(r.error, null);
  assert.equal(env.db.t("missions").some((m) => m.number === "BANGN.26.0002"), true, "saved in capitals");
  r = await env.sb.from("missions").insert(mission("LEGACY.26.0001", { plan_date: "2026-12-15" }));
  assert.equal(r.error, null, "a number already in use stays usable (carry over)");
  r = await env.sb.from("missions").update({ number: "NOSITE.26.0009" }).eq("number", "BANGN.26.0002");
  assert.match(String(r.error && r.error.message), /not in the Sites list/);
  r = await env.sb.from("missions").insert(mission("108", { plan_date: "2026-12-16" }));
  assert.equal(r.error, null, "a number not in the form is left to the checks that were there");
});

test("a site that a mission number starts with is not removed; an unused one is", async () => {
  const env = setup(); await load(env);
  await env.cloud.addSite("BANGN", "Bang Na Plant");
  await env.cloud.addSite("EXTRA", "Extra site");
  await env.sb.from("missions").insert(mission("BANGN.26.0001"));
  await assert.rejects(() => env.cloud.removeSite("BANGN"), refused(/in use by mission numbers/));
  assert.equal(env.cloud.sites().some((s) => s.code === "BANGN"), true);
  await env.cloud.removeSite("EXTRA");
  assert.deepEqual(plain(env.cloud.sites().map((s) => s.code)), ["BANGN"]);
  await env.cloud.removeSite("BANGN").catch(() => {});
  await env.db.t("missions").splice(0);
  await env.db.t("mission_register").splice(0);
  await env.cloud.removeSite("BANGN");
  assert.equal(MN(env).sitesOn, false, "no site left: the rule is off again");
});

test("a role without the right reads the list but cannot change it", async () => {
  const boss = setup(); await load(boss);
  await boss.cloud.addSite("BANGN", "Bang Na Plant");
  const viewer = loadCloud({ db: boss.db, user: VIEW });
  await load(viewer);
  assert.deepEqual(plain(viewer.cloud.sites().map((s) => s.code)), ["BANGN"], "everybody reads it (the form needs it)");
  assert.equal(MN(viewer).sitesOn, true);
  await assert.rejects(() => viewer.cloud.addSite("NEWST", "New"), refused(/cannot change the sites/));
  await assert.rejects(() => viewer.cloud.renameSite("BANGN", "X"), refused(/cannot change the sites/));
  await assert.rejects(() => viewer.cloud.removeSite("BANGN"), refused(/cannot change the sites/));
  assert.equal(boss.db.t("sites").find((s) => s.code === "BANGN").name, "Bang Na Plant");
});

test("without the migration there are no sites and the list cannot be changed", async () => {
  const env = setup(ADMIN, { sites: false }); await load(env);
  assert.equal(env.cloud.data.features.sites, false);
  assert.deepEqual(plain(env.cloud.sites()), []);
  assert.equal(MN(env).sitesOn, false);
  await assert.rejects(() => env.cloud.addSite("BANGN", "x"), refused(/one-time database update/));
});
