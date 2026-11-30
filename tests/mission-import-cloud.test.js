// node --test tests/*.test.js
// Missions tab Bulk edit, through the real cloud.js (applyMissionImport): new-year numbers start on
// 1 January of the new number's year whatever the site code, digits included (ESIE1.27.0001), and
// numbers of two years go in as two groups. The fake database refuses a renumber whose start is not
// a date, as Postgres does. Fixtures are fake.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCloud, FakeDb } = require("./fake/load-cloud");

const ME = { id: "u-a", email: "admin.a@example.com" };

function setup() {
  const db = new FakeDb();
  db.seed("roles", [{ key: "admin", label: "Admin", rank: 10, protected: true }]);
  db.seed("role_permissions", [{ role_key: "admin", area: "missionadmin", level: "edit" }]);
  db.seed("profiles", [{ id: ME.id, email: ME.email, role_key: "admin", status: "active" }]);
  db.seed("boards", [{ id: "b1", name: "Board One" }]);
  db.seed("mission_register", [
    { id: "r1", board_id: "b1", number: "ESIE1.26.0004", shift: "day", source: "list", status: "open", host: "Host A", customer: "Cust A" },
    { id: "r2", board_id: "b1", number: "BANGN.26.0005", shift: "day", source: "list", status: "open", host: "Host B", customer: "Cust B" },
    { id: "r3", board_id: "b1", number: "AMATA.26.0006", shift: "day", source: "list", status: "open", host: "Host C", customer: "Cust C" },
  ]);
  db.seed("missions", [
    { id: "m1", board_id: "b1", plan_date: "2026-12-30", number: "ESIE1.26.0004", host: "Host A", customer: "Cust A", shift: "day" },
    { id: "m2", board_id: "b1", plan_date: "2027-01-04", number: "ESIE1.26.0004", host: "Host A", customer: "Cust A", shift: "day" },
  ]);
  const env = loadCloud({ db, user: ME });
  env.cloud.data.features = { missions: true };
  return env;
}
const renumberRow = (rowNumber, id, old, nu) => ({ kind: "update", rowNumber, id, name: old, patch: {}, renumber: { old, new: nu } });

test("a new-year number for a site code with a digit starts on 1 January", async () => {
  const { cloud, db } = setup();
  const res = await cloud.applyMissionImport({ rows: [renumberRow(2, "r1", "ESIE1.26.0004", "ESIE1.27.0001")] });
  assert.equal(JSON.stringify(res.failed), "[]");
  const h = db.t("mission_number_history").find((x) => x.old_number === "ESIE1.26.0004");
  assert.equal(h && h.new_number, "ESIE1.27.0001");
  assert.equal(h.valid_from, "2027-01-01");
  assert.deepEqual(db.t("missions").map((m) => [m.plan_date, m.number]).sort(),
    [["2026-12-30", "ESIE1.26.0004"], ["2027-01-04", "ESIE1.27.0001"]], "this year's days keep the old number, next year's take the new one");
});

test("letters-only site codes still work, and two years go in as two groups", async () => {
  const { cloud, db } = setup();
  const res = await cloud.applyMissionImport({ rows: [
    renumberRow(2, "r2", "BANGN.26.0005", "BANGN.27.0002"),
    renumberRow(3, "r3", "AMATA.26.0006", "AMATA.28.0001"),
  ] });
  assert.equal(JSON.stringify(res.failed), "[]");
  const from = Object.fromEntries(db.t("mission_number_history").map((x) => [x.new_number, x.valid_from]));
  assert.deepEqual(from, { "BANGN.27.0002": "2027-01-01", "AMATA.28.0001": "2028-01-01" });
});

test("the fake database refuses a start that is not a date, as Postgres does", async () => {
  const { cloud } = setup();
  await assert.rejects(cloud.renumberMissions([{ old: "ESIE1.26.0004", new: "ESIE1.27.0001" }], "ESIE1.27.0001"),
    (e) => e.code === "22007" && /invalid input syntax for type date/.test(e.message));
});
