// node --test tests/*.test.js
// The monthly suffix (migration-2026-12-11) through the real cloud.js and the fake database: the next suffix of a mission, starting
// one (the one in force ends the day before), the monthly routine (all or nothing, a second run adds nothing, Close at month end),
// a mission closed and reopened, a new-year number, the Continue / Close plan and the Etraq tick, and who may change them.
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
    { role_key: "admin", area: "missionadmin", level: "edit" }, { role_key: "engineer", area: "missionadmin", level: "none" },
    { role_key: "admin", area: "missions", level: "edit" }, { role_key: "engineer", area: "missions", level: "edit" },
  ]);
  db.seed("boards", [{ id: "b1", name: "Board One" }]);
  db.seed("hosts", [{ id: "h1", name: "Host A", location: "", area_id: null, note: "", map_url: "", archived: false }]);
  const reg = (id, number, shift, openedOn) => ({ id, board_id: "b1", number, shift, source: "list", status: "open", host: "Host A", customer: "Cust " + number.slice(-4), opened_on: openedOn });
  db.seed("mission_register", [
    reg("r1", "BANGN.26.0007", "day", "2026-10-05"), reg("r2", "BANGN.26.0007", "night", "2026-10-05"),
    reg("r3", "BANGN.26.0008", "day", "2026-10-06"), reg("r4", "BANGN.26.0009", "day", "2026-12-20"),
  ]);
  return loadCloud({ db, user });
}
const plain = (x) => JSON.parse(JSON.stringify(x)); // the cloud code runs in its own realm; compare copies
const refused = (re) => (e) => { assert.match(String(e && e.message), re); return true; };
const load = async (env) => { await env.cloud._loadFeatures(); await env.cloud.loadMissionRegister(); await env.cloud.loadMissionSuffixes(); };
const mine = (env, n) => [...env.cloud.suffixesOf(n)].map((x) => `${x.suffix} ${x.startsOn}..${x.endsOn || "open"} ${x.plan}`);

test("the feature is on only when the migration has run", async () => {
  const on = setup(); await load(on);
  assert.equal(on.cloud.data.features.missionSuffix, true);
  const off = setup(ADMIN, { missionSuffix: false }); await load(off);
  assert.equal(off.cloud.data.features.missionSuffix, false);
  assert.equal(off.cloud.data.features.missionAdmin, true, "the admin details are still there");
  assert.deepEqual(plain(off.cloud.data.missionSuffixes), []);
  await assert.rejects(() => off.cloud.startMissionSuffix("BANGN.26.0007", "2026-11-01"), refused(/one-time database update/));
  await assert.rejects(() => off.cloud.startMonthlySuffixes("2026-11-01", []), refused(/one-time database update/));
});

test("the next suffix: AA, then AB ... AZ, then BA; none after ZZ", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  assert.equal(c.nextSuffixOf("BANGN.26.0007"), "AA");
  for (const [last, next] of [["AA", "AB"], ["AY", "AZ"], ["AZ", "BA"], ["BZ", "CA"], ["ZZ", null]]) {
    env.db.t("mission_suffixes").splice(0);
    env.db.seed("mission_suffixes", [{ number: "BANGN.26.0007", suffix: last, month: "2026-01-01", starts_on: "2026-01-01", ends_on: "2026-01-31" }]);
    await c.loadMissionSuffixes();
    assert.equal(c.nextSuffixOf("BANGN.26.0007"), next, last + " -> " + next);
  }
});

test("starting a suffix ends the one in force the day before; a mid-month one keeps its reason", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  assert.equal(await c.startMissionSuffix("BANGN.26.0007", "2026-11-01"), "AA");
  assert.equal(await c.startMissionSuffix("BANGN.26.0007", "2026-12-01"), "AB");
  assert.equal(await c.startMissionSuffix("BANGN.26.0007", "2026-12-16", "New PO"), "AC");
  assert.deepEqual(mine(env, "BANGN.26.0007"), ["AA 2026-11-01..2026-11-30 continue", "AB 2026-12-01..2026-12-15 continue", "AC 2026-12-16..open continue"]);
  assert.equal(c.currentSuffix("BANGN.26.0007").reason, "New PO");
  assert.equal(c.currentSuffix("BANGN.26.0007").month, "2026-12-01", "the month of a mid-month suffix is the month it starts in");
  await assert.rejects(() => c.startMissionSuffix("BANGN.26.0007", "2026-12-16"), refused(/must start after the current one/));
  await assert.rejects(() => c.startMissionSuffix("NOPE.26.0001", "2026-12-16"), refused(/not open on the Missions list/));
  // a mission that already has a suffix in Etraq: the first one is typed
  assert.equal(await c.startMissionSuffix("BANGN.26.0008", "2026-11-01", null, "af"), "AF");
  assert.equal(await c.startMissionSuffix("BANGN.26.0008", "2026-12-01"), "AG");
  await assert.rejects(() => c.startMissionSuffix("BANGN.26.0008", "2027-01-01", null, "AB"), refused(/must come after AG/));
});

test("the monthly routine: continue, close at month end, nothing twice, all or nothing", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  const dec = [{ number: "BANGN.26.0007", plan: "continue" }, { number: "BANGN.26.0008" }, { number: "BANGN.26.0009" }];
  assert.deepEqual(plain(await c.startMonthlySuffixes("2026-12-01", dec)), { started: 3, closed: 0 });
  assert.equal(c.currentSuffix("BANGN.26.0007").startsOn, "2026-12-01", "from the 1st");
  assert.equal(c.currentSuffix("BANGN.26.0009").startsOn, "2026-12-20", "a mission that opens later in the month starts on its first day");
  assert.deepEqual(plain(await c.startMonthlySuffixes("2026-12-01", dec)), { started: 0, closed: 0 }, "a second run adds nothing");
  // all or nothing: the second item is not an open mission
  await assert.rejects(() => c.startMonthlySuffixes("2027-01-01", [{ number: "BANGN.26.0007" }, { number: "NOPE.26.0001" }]), refused(/not open on the Missions list/));
  assert.equal(c.suffixesOf("BANGN.26.0007").length, 1, "the good one did not start either");
  await assert.rejects(() => c.startMonthlySuffixes("2027-01-01", [{ number: "BANGN.26.0007", plan: "close" }]), refused(/Choose the last working day/));
  // January: one closes (every board and shift), one continues
  assert.deepEqual(plain(await c.startMonthlySuffixes("2027-01-01", [{ number: "BANGN.26.0007", plan: "close", finish: "2026-12-31" }, { number: "BANGN.26.0008" }])), { started: 1, closed: 1 });
  assert.deepEqual(plain((c.data.register || []).filter((r) => r.number === "BANGN.26.0007").map((r) => r.status + " " + r.closedOn)), ["closed 2026-12-31", "closed 2026-12-31"]);
  assert.equal(c.currentSuffix("BANGN.26.0007"), null, "a closed mission has no suffix in force");
  assert.equal(c.suffixesOf("BANGN.26.0007")[0].plan, "close");
  assert.equal(c.suffixesOf("BANGN.26.0007")[0].endsOn, "2026-12-31");
});

test("closing and reopening a mission through Close and Reopen follows the suffix", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  await c.startMissionSuffix("BANGN.26.0008", "2026-12-01");
  await c.closeMission("r3", "2026-12-10", null);
  assert.deepEqual(mine(env, "BANGN.26.0008"), ["AA 2026-12-01..2026-12-10 close"]);
  await c.reopenMission("r3");
  assert.deepEqual(mine(env, "BANGN.26.0008"), ["AA 2026-12-01..open continue"]);
  // closed on one of two shifts only: the suffix stays
  await c.startMissionSuffix("BANGN.26.0007", "2026-12-01");
  await c.closeMission("r2", "2026-12-10", null);
  assert.deepEqual(mine(env, "BANGN.26.0007"), ["AA 2026-12-01..open continue"]);
});

test("a new-year number ends the old suffix the day before and starts again at AA", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  await c.startMissionSuffix("BANGN.26.0009", "2026-12-20");
  await c.renumberMissions([{ old: "BANGN.26.0009", new: "BANGN.27.0001" }], "2027-01-01");
  assert.deepEqual(mine(env, "BANGN.26.0009"), ["AA 2026-12-20..2026-12-31 continue"]);
  assert.equal(c.suffixesOf("BANGN.27.0001").length, 0);
  assert.equal(c.nextSuffixOf("BANGN.27.0001"), "AA");
  assert.equal(await c.startMissionSuffix("BANGN.27.0001", "2027-01-01"), "AA");
  assert.deepEqual(plain(c.numberChain("BANGN.27.0001")), ["BANGN.26.0009", "BANGN.27.0001"]);
});

test("the plan and the Etraq tick are saved, with who and when", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  await c.startMissionSuffix("BANGN.26.0007", "2026-12-01");
  const id = c.currentSuffix("BANGN.26.0007").id;
  await c.setSuffixPlan(id, "close");
  assert.equal(c.currentSuffix("BANGN.26.0007").plan, "close");
  await c.setSuffixPlan(id, "continue");
  assert.equal(c.currentSuffix("BANGN.26.0007").plan, "continue");
  await c.setSuffixEtraq(id, true);
  const s = c.currentSuffix("BANGN.26.0007");
  assert.deepEqual([s.etraqCreated, s.etraqMarkedBy], [true, ADMIN.email]);
  assert.ok(s.etraqMarkedAt);
  await c.setSuffixEtraq(id, false);
  assert.deepEqual([c.currentSuffix("BANGN.26.0007").etraqCreated, c.currentSuffix("BANGN.26.0007").etraqMarkedBy], [false, ""]);
});

test("an Engineer reads the suffixes but cannot start or change them", async () => {
  const boss = setup(); await load(boss);
  await boss.cloud.startMissionSuffix("BANGN.26.0007", "2026-12-01");
  const eng = loadCloud({ db: boss.db, user: ENG });
  await load(eng);
  assert.equal(eng.cloud.currentSuffix("BANGN.26.0007").suffix, "AA", "an Engineer reads them");
  await assert.rejects(() => eng.cloud.startMissionSuffix("BANGN.26.0007", "2026-12-16"), refused(/cannot start suffixes/));
  await assert.rejects(() => eng.cloud.startMonthlySuffixes("2027-01-01", []), refused(/cannot start suffixes/));
  await assert.rejects(() => eng.cloud.setSuffixPlan(eng.cloud.currentSuffix("BANGN.26.0007").id, "close"), refused(/cannot change suffixes/));
  await assert.rejects(() => eng.cloud.setSuffixEtraq(eng.cloud.currentSuffix("BANGN.26.0007").id, true), refused(/cannot change suffixes/));
  assert.equal(boss.db.t("mission_suffixes")[0].plan, "continue");
  // the right is the one that enters the new-year numbers: given to an Engineer in Settings, it starts them
  boss.db.t("role_permissions").find((x) => x.role_key === "engineer" && x.area === "missionadmin").level = "edit";
  assert.equal(await eng.cloud.startMissionSuffix("BANGN.26.0007", "2026-12-16"), "AB");
});
