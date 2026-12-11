// node --test tests/*.test.js
// Fields required within N days (migration-2026-12-21) through the real cloud.js and the fake database: a field is Optional,
// required When opening or Within N days; Within keeps the day it was switched on (only missions from then on are checked)
// until "Also check older missions"; the rates and the fee can only be Within; N is 7 until it is changed, and the
// "Mission required fields" right may change it without Edit on Settings; without the migration everything is as before.
// Fixtures are invented.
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
    // the admin here has the Required fields right but not Edit on Settings: the days are still theirs to change
    { role_key: "admin", area: "missionrequired", level: "edit" }, { role_key: "admin", area: "settings", level: "view" },
    { role_key: "engineer", area: "missionrequired", level: "view" }, { role_key: "engineer", area: "settings", level: "edit" },
  ]);
  return loadCloud({ db, user });
}
const refused = (re) => (e) => { assert.match(String(e && e.message), re); return true; };
const load = async (env) => { await env.cloud._loadFeatures(); await env.cloud._loadSettings(); await env.cloud.loadMissionRequired(); };
const plain = (x) => JSON.parse(JSON.stringify(x));
const today = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };

test("a field moves between Optional, When opening and Within, and Within keeps its day", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  assert.equal(c.data.features.requiredLater, true);
  await c.setRequiredStage("partNumber", "later");
  assert.equal(c.requiredStage("partNumber"), "later");
  assert.deepEqual(plain(c.requiredFields()), [], "a Within field is not asked by the New mission form");
  assert.deepEqual(plain(c.laterFields()), [{ field: "partNumber", since: today() }]);
  // a field already Within keeps the day it was switched on
  env.db.t("mission_required_fields").find((r) => r.field === "partNumber").since = "2026-01-05";
  await c.loadMissionRequired();
  await c.setRequiredStage("partNumber", "later");
  assert.equal(c.laterFields()[0].since, "2026-01-05");
  await c.setRequiredStage("partNumber", "open");
  assert.deepEqual(plain(c.requiredFields()), ["partNumber"]);
  assert.equal(env.db.t("mission_required_fields")[0].since, null, "When opening has no day");
  await c.setRequiredStage("partNumber", null);
  assert.equal(c.requiredStage("partNumber"), null);
  assert.equal(env.db.t("mission_required_fields").length, 0);
});

test("the rates and the fee can only be required Within", async () => {
  const env = setup(); await load(env);
  await assert.rejects(() => env.cloud.setRequiredStage("customerRates", "open"), refused(/only be required within/));
  await env.cloud.setRequiredStage("customerRates", "later");
  await env.cloud.setRequiredStage("managementFee", "later");
  assert.deepEqual(plain(env.cloud.laterFields().map((f) => f.field)).sort(), ["customerRates", "managementFee"]);
  // a money field written as When opening by hand is ignored, never asked by the form
  env.db.seed("mission_required_fields", [{ field: "transport", stage: "open" }]);
  await env.cloud.loadMissionRequired();
  assert.equal(env.cloud.requiredStage("transport"), null);
});

test("Also check older missions clears every Within field's day", async () => {
  const env = setup(); await load(env);
  await env.cloud.setRequiredStage("partNumber", "later");
  await env.cloud.setRequiredStage("customerContacts", "later");
  await env.cloud.setRequiredStage("ppe", "open");
  await env.cloud.checkOlderMissions();
  assert.deepEqual(plain(env.cloud.laterFields()).map((f) => f.since), [null, null]);
  assert.equal(env.cloud.requiredStage("ppe"), "open", "a When opening field is left alone");
});

test("N is 7 to begin with; the Required fields right changes it, in range; a role without the right cannot", async () => {
  const env = setup(); await load(env);
  assert.equal(env.cloud.requiredLaterDays(), 7);
  await env.cloud.saveRequiredLaterDays(10);
  assert.equal(env.cloud.requiredLaterDays(), 10);
  await assert.rejects(() => env.cloud.saveRequiredLaterDays(0), refused(/1 to 90/));
  await assert.rejects(() => env.cloud.saveRequiredLaterDays(91), refused(/1 to 90/));
  const eng = loadCloud({ db: env.db, user: ENG }); await load(eng);
  assert.equal(eng.cloud.requiredLaterDays(), 10, "everyone reads it");
  await assert.rejects(() => eng.cloud.setRequiredStage("system", "later"), refused(/row-level security|cannot change the required fields/));
  // Edit on Settings alone still writes app_settings, as it always could
  await eng.cloud.saveRequiredLaterDays(12);
  assert.equal(eng.cloud.requiredLaterDays(), 12);
});

test("before the migration: every row is When opening, Within is refused, the days stay 7", async () => {
  const env = setup(ADMIN, { requiredLater: false }); await load(env);
  assert.equal(env.cloud.data.features.requiredLater, false);
  assert.equal(env.cloud.data.features.missionRequired, true);
  env.db.seed("mission_required_fields", [{ field: "ppe" }, { field: "customerRates" }]);
  await env.cloud.loadMissionRequired();
  assert.deepEqual(plain(env.cloud.requiredFields()), ["ppe"], "a money field is never asked by the form");
  assert.deepEqual(plain(env.cloud.laterFields()), []);
  await assert.rejects(() => env.cloud.setRequiredStage("system", "later"), refused(/migration-2026-12-21/));
  await env.cloud.setRequiredField("system", true);
  assert.deepEqual(plain(env.cloud.requiredFields()).sort(), ["ppe", "system"]);
  assert.equal(env.cloud.requiredLaterDays(), 7);
});
