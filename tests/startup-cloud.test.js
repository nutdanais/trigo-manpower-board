// node --test tests/*.test.js
// Start-up through the real cloud.js: which optional features the database has (one app_schema_has call, or a read of
// each table and column at once when the function is not there), the start-up reads going out in waves rather than one
// after another, and a day's plans for several boards read in two queries. Fixtures are fake names.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCloud, FakeDb } = require("./fake/load-cloud");

const DAY = "2026-12-01";
/* cloud.js runs in its own vm context: compare plain copies, not objects from another realm */
const plain = (x) => JSON.parse(JSON.stringify(x));

function seed(db) {
  db.seed("roles", [{ key: "admin", label: "Admin", rank: 10, protected: true }]);
  db.seed("profiles", [{ id: "u-a", email: "eng.a@example.com", full_name: "Eng A", role_key: "admin", status: "active" }]);
  db.seed("boards", [{ id: "b1", name: "Board One" }, { id: "b2", name: "Board Two" }, { id: "b3", name: "Board Three" }]);
  db.seed("employees", [
    { id: "e1", name_th: "Person A", contract: "permanent", board_id: "b1" },
    { id: "e2", name_th: "Person B", contract: "permanent", board_id: "b2" },
    { id: "e3", name_th: "Person C", contract: "permanent", board_id: "b2" },
  ]);
  db.seed("missions", [
    { id: "m1", board_id: "b1", plan_date: DAY, number: "101", host: "H1", customer: "C", shift: "day" },
    { id: "m2", board_id: "b2", plan_date: DAY, number: "201", host: "H2", customer: "C", shift: "night" },
    { id: "m3", board_id: "b2", plan_date: "2026-12-02", number: "202", host: "H2", customer: "C", shift: "day" },
  ]);
  db.seed("assignments", [
    { employee_id: "e1", plan_date: DAY, mission_id: "m1", zone: null },
    { employee_id: "e2", plan_date: DAY, mission_id: "m2", zone: null },
    { employee_id: "e3", plan_date: DAY, mission_id: null, zone: "sick" },
  ]);
}

/* every query the app sends, and how many had to wait for another to finish first (the "wave" it went out in) */
function recording(db, { delayMs = 3 } = {}) {
  const log = [];
  const exec = db.exec.bind(db);
  db.exec = (q, user) => {
    const e = { q, start: performance.now(), end: null };
    log.push(e);
    return new Promise((resolve) => setTimeout(() => { e.end = performance.now(); resolve(exec(q, user)); }, delayMs));
  };
  const waves = () => {
    const wave = new Map();
    for (const e of log) {
      let w = 1;
      for (const p of log) if (p !== e && p.end != null && p.end <= e.start) w = Math.max(w, (wave.get(p) || 1) + 1);
      wave.set(e, w);
    }
    return Math.max(0, ...wave.values());
  };
  return { log, waves };
}

const ALL_ON = { stamps: true, forecast: true, capacity: true, mergeLog: true, loans: true, highlight: true, lead: true, exitReason: true,
  missions: true, missionHosts: true, missionDetails: true, missionAdmin: true, missionSuffix: true, missionRequired: true, requiredLater: true, sites: true, missionViews: true, missionViewShare: true, appSettings: true, ready: true, crew: true, crewNotes: true, splitDay: true };

test("features: one app_schema_has call answers every feature", async () => {
  const db = new FakeDb();
  const rec = recording(db);
  const { cloud } = loadCloud({ db });
  await cloud._loadFeatures();
  assert.deepEqual(plain(cloud.data.features), ALL_ON);
  assert.equal(rec.log.length, 1, "one round trip");
  assert.equal(rec.log[0].q.fn, "app_schema_has");
});

test("features: without app_schema_has each table and column is read, all at once, with the same answer", async () => {
  const db = new FakeDb({ schemaHas: false });
  const rec = recording(db);
  const { cloud } = loadCloud({ db });
  await cloud._loadFeatures();
  assert.deepEqual(plain(cloud.data.features), ALL_ON);
  assert.ok(rec.log.length > 10, "a read per table and column");
  assert.equal(rec.waves(), 2, "the call that is refused, then every read side by side");
});

test("features: a migration not run turns off its feature, the same way by both routes", async () => {
  for (const schemaHas of [true, false]) {
    const db = new FakeDb({ schemaHas, loans: false, highlight: false, missionHosts: false, missionDetails: false, crew: false, mergeLog: false, sites: false, splitDay: false });
    const { cloud } = loadCloud({ db });
    await cloud._loadFeatures();
    const f = cloud.data.features;
    const label = schemaHas ? "app_schema_has" : "reads";
    assert.equal(f.loans, false, label + ": no employee_loans");
    assert.equal(f.highlight, false, label + ": no missions.highlight");
    assert.equal(f.missionHosts, false, label + ": no mission_register.hosts");
    assert.equal(f.crew, false, label + ": no crew tables");
    assert.equal(f.crewNotes, false, label + ": no crew tables, so no crew notes");
    assert.equal(f.missionDetails, false, label + ": no mission_lists, no mission_register.customer_code");
    assert.equal(f.missionAdmin, false, label + ": no mission_rates, no mission_register.invoicing_type");
    assert.equal(f.missionSuffix, false, label + ": no mission_suffixes");
    assert.equal(f.missionRequired, false, label + ": no mission_required_fields");
    assert.equal(f.splitDay, false, label + ": no assignments.part");
    assert.equal(f.sites, false, label + ": no sites");
    assert.equal(f.mergeLog, false, label + ": no forecast_merge_decisions");
    assert.equal(f.forecast, true, label + ": forward planning is there");
    assert.equal(f.missions, true, label + ": the Missions tab is there");
    assert.equal(f.lead, true, label + ": the crew head column is there");
  }
  for (const schemaHas of [true, false]) {
    const label = schemaHas ? "app_schema_has" : "reads";
    const noViews = loadCloud({ db: new FakeDb({ schemaHas, missionViews: false }) }).cloud;
    await noViews._loadFeatures();
    assert.equal(noViews.data.features.missionViews, false, label + ": no mission_views");
    assert.equal(noViews.data.features.missionViewShare, false, label + ": no mission_views, so no shared views");
    assert.equal(noViews.data.features.missions, true, label + ": the Missions tab is still there");
    const noShare = loadCloud({ db: new FakeDb({ schemaHas, missionViewShare: false }) }).cloud;
    await noShare._loadFeatures();
    assert.equal(noShare.data.features.missionViews, true, label + ": saved views are there");
    assert.equal(noShare.data.features.missionViewShare, false, label + ": no mission_views.visibility");
  }
  const old = new FakeDb({ schemaHas: false, forwardPlanning: false });
  const { cloud } = loadCloud({ db: old });
  await cloud._loadFeatures();
  assert.equal(cloud.data.features.forecast, false, "no forward planning tables");
  assert.equal(cloud.data.features.mergeLog, false, "and so no merge log either");
});

test("init: the start-up reads go out in a few waves, not one after another", async () => {
  const db = new FakeDb();
  seed(db);
  const rec = recording(db);
  const { cloud } = loadCloud({ db });
  await cloud.init(() => DAY);
  assert.ok(rec.waves() <= 3, `at most three waves (got ${rec.waves()} for ${rec.log.length} reads)`);
  assert.equal(cloud.data.me.email, "eng.a@example.com", "who is signed in");
  assert.equal(cloud.data.boards.length, 3);
  assert.equal(cloud.data.activeBoardId, "b1", "the first board when none is chosen");
  assert.equal(cloud.data.features.loans, true);
  assert.deepEqual(plain(cloud.data.loans), []);
  assert.equal(cloud.data.register.length, 3, "the Missions list, kept in step with the days by the database");
});

test("ensurePlanLoaded: the day's missions and assignments are read side by side", async () => {
  const db = new FakeDb();
  seed(db);
  const { cloud } = loadCloud({ db });
  await cloud._loadEmployees();
  cloud.data.loans = [];
  const rec = recording(db);
  const plan = await cloud.ensurePlanLoaded("b2", DAY);
  assert.equal(rec.log.length, 2);
  assert.equal(rec.waves(), 1, "neither waits for the other");
  assert.deepEqual(plain(plan.missions.map((m) => [m.number, m.members])), [["201", ["e2"]]]);
  assert.deepEqual(plain(plan.zones.sick), ["e3"]);
});

test("ensurePlansLoaded: every board's day in two reads, the same plans as one board at a time", async () => {
  const db = new FakeDb();
  seed(db);
  const one = loadCloud({ db }).cloud;
  await one._loadEmployees();
  one.data.loans = [];
  const byBoard = {};
  for (const b of ["b1", "b2", "b3"]) byBoard[b] = await one.ensurePlanLoaded(b, DAY);

  const { cloud } = loadCloud({ db });
  await cloud._loadEmployees();
  cloud.data.loans = [];
  const rec = recording(db);
  await cloud.ensurePlansLoaded(["b1", "b2", "b3"], DAY);
  assert.equal(rec.log.length, 2, "one read of missions, one of assignments");
  assert.equal(rec.waves(), 1);
  for (const b of ["b1", "b2", "b3"]) assert.deepEqual(plain(cloud.data.plans[b][DAY]), plain(byBoard[b]), b + " is the same plan");

  await cloud.ensurePlansLoaded(["b1", "b2", "b3"], DAY);
  assert.equal(rec.log.length, 2, "nothing is read again while the plans are cached");
  cloud._invalidatePlans();
  await cloud.ensurePlansLoaded(["b2"], DAY);
  assert.deepEqual(rec.log.slice(2).map((e) => e.q.table), ["missions", "assignments"], "one board left to read: the one-board read");
});
