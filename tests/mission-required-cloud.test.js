// node --test tests/*.test.js
// The fields a new mission must have (migration-2026-12-12) through the real cloud.js and the fake database: nothing is required
// to begin with, a field is made required and not required again, an unknown name is refused, a role without the right cannot
// change the list but reads it, and without the migration nothing is required. Fixtures are invented.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCloud, FakeDb } = require("./fake/load-cloud");

const ADMIN = { id: "u-a", email: "admin.a@example.com" };
const ENG = { id: "u-e", email: "eng.e@example.com" };
function setup(user = ADMIN, opts = {}) {
  const db = new FakeDb(opts);
  db.seed("roles", [{ key: "admin", label: "Admin", rank: 10, protected: true }, { key: "engineer", label: "Engineer", rank: 30, protected: false }]);
  db.seed("profiles", [{ id: ADMIN.id, email: ADMIN.email, role_key: "admin", status: "active" }, { id: ENG.id, email: ENG.email, role_key: "engineer", status: "active" }]);
  db.seed("role_permissions", [
    { role_key: "admin", area: "missionrequired", level: "edit" }, { role_key: "engineer", area: "missionrequired", level: "view" },
  ]);
  return loadCloud({ db, user });
}
const refused = (re) => (e) => { assert.match(String(e && e.message), re); return true; };
const load = async (env) => { await env.cloud._loadFeatures(); await env.cloud.loadMissionRequired(); };
const plain = (x) => JSON.parse(JSON.stringify(x));

test("nothing is required until the team ticks something", async () => {
  const env = setup(); await load(env);
  assert.equal(env.cloud.data.features.missionRequired, true);
  assert.deepEqual(plain(env.cloud.requiredFields()), []);
  assert.equal(env.cloud.isRequiredField("customerCode"), false);
});

test("a field is made required, and not required again", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  await c.setRequiredField("customerCode", true);
  await c.setRequiredField("system", true);
  await c.setRequiredField("customerCode", true);   // twice is fine
  assert.deepEqual(plain(c.requiredFields()).sort(), ["customerCode", "system"]);
  assert.equal(c.isRequiredField("system"), true);
  const row = env.db.t("mission_required_fields").find((r) => r.field === "system");
  assert.equal(row.created_by, ADMIN.email, "who ticked it");
  await c.setRequiredField("system", false);
  assert.deepEqual(plain(c.requiredFields()), ["customerCode"]);
  await c.setRequiredField("system", false);   // already off is fine
  assert.deepEqual(env.db.t("mission_required_fields").map((r) => r.field), ["customerCode"]);
});

test("a name the app does not know cannot be made required, and one in the table is ignored", async () => {
  const env = setup(); await load(env);
  await assert.rejects(() => env.cloud.setRequiredField("rates", true), refused(/cannot be made required/));
  env.db.seed("mission_required_fields", [{ field: "ppe" }, { field: "somethingElse" }]);
  await env.cloud.loadMissionRequired();
  assert.deepEqual(plain(env.cloud.requiredFields()), ["ppe"], "an unknown name in the table is left out");
});

test("an Engineer reads the list but cannot change it; given the right, can", async () => {
  const boss = setup(); await load(boss);
  await boss.cloud.setRequiredField("operation", true);
  const eng = loadCloud({ db: boss.db, user: ENG });
  await load(eng);
  assert.deepEqual(plain(eng.cloud.requiredFields()), ["operation"], "an Engineer reads it (the form needs it)");
  await assert.rejects(() => eng.cloud.setRequiredField("system", true), refused(/row-level security/));
  await assert.rejects(() => eng.cloud.setRequiredField("operation", false), refused(/cannot change the required fields/));
  assert.deepEqual(plain(eng.cloud.requiredFields()), ["operation"], "and the field is still required");
  boss.db.t("role_permissions").find((x) => x.role_key === "engineer" && x.area === "missionrequired").level = "edit";
  await eng.cloud.setRequiredField("system", true);
  assert.deepEqual(plain(eng.cloud.requiredFields()).sort(), ["operation", "system"]);
});

test("without the migration nothing is required and the list cannot be changed", async () => {
  const env = setup(ADMIN, { missionRequired: false }); await load(env);
  assert.equal(env.cloud.data.features.missionRequired, false);
  assert.deepEqual(plain(env.cloud.requiredFields()), []);
  await assert.rejects(() => env.cloud.setRequiredField("system", true), refused(/one-time database update/));
});
