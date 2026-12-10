// node --test tests/*.test.js
// Split days (migration-2026-12-13): one person on a morning and an afternoon through the real cloud.js and the
// fake database. Saving a split, folding it back into a whole day, a half-day leave, the plan the board reads
// (members on both missions, which half each is), Carry over keeping the halves, the Host record per part,
// Overview counting the person once, and the crew card in two parts. Fixtures are fake names.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCloud, FakeDb } = require("./fake/load-cloud");

const B = "b1";
const D1 = "2026-12-14", D2 = "2026-12-15";   // Mon, Tue

function setup(opts = {}) {
  const db = new FakeDb(opts);
  db.seed("boards", [{ id: B, name: "Board One", weekend_days: [0, 6] }]);
  db.seed("employees", [
    { id: "w", name_th: "วิชัย", name_en: "Wichai", contract: "permanent", board_id: B },
    { id: "s", name_th: "สมชาย", name_en: "Somchai", contract: "permanent", board_id: B },
    { id: "o", name_th: "ออนคอล", name_en: "Oncall", contract: "oncall", board_id: B },
  ]);
  db.seed("missions", [
    { id: "mA", board_id: B, plan_date: D1, number: "AMATA.26.0004", host: "Host A", customer: "C", shift: "day", start_time: "08:00:00", end_time: "17:00:00" },
    { id: "mB", board_id: B, plan_date: D1, number: "BANGN.26.0030", host: "Host B", customer: "C", shift: "day", start_time: "08:30:00", end_time: "17:30:00" },
  ]);
  db.seed("assignments", [{ employee_id: "s", plan_date: D1, mission_id: "mA", zone: null }]);
  return loadCloud({ db });
}
async function ready(env) {
  await env.cloud._loadEmployees();
  await env.cloud._loadBoards();
  await env.cloud._loadFeatures();
  return env;
}
const rows = (db, emp, date = D1) => db.t("assignments").filter((a) => a.employee_id === emp && a.plan_date === date)
  .map((a) => [a.part, a.mission_id || a.zone, a.start_time || null]).sort((x, y) => x[0].localeCompare(y[0]));
const plain = (x) => JSON.parse(JSON.stringify(x));   // cloud.js runs in its own vm: compare copies
const plan = async (cloud, date = D1) => { cloud._invalidatePlans(); return plain(await cloud.ensurePlanLoaded(B, date)); };

test("features: split days are on with the migration, off without it", async () => {
  assert.equal((await ready(setup())).cloud.data.features.splitDay, true);
  assert.equal((await ready(setup({ splitDay: false }))).cloud.data.features.splitDay, false);
});

test("setAssignment: a split saves a morning and an afternoon row, a whole day replaces them, and back", async () => {
  const { cloud, db } = await ready(setup());
  await cloud.setAssignment("w", D1, { split: { am: { missionId: "mA" }, pm: { missionId: "mB" }, pmStart: "13:30" } });
  assert.deepEqual(rows(db, "w"), [["am", "mA", null], ["pm", "mB", "13:30"]]);
  await cloud.setAssignment("w", D1, { missionId: "mB" });
  assert.deepEqual(rows(db, "w"), [["day", "mB", null]], "a whole day takes the halves away first");
  await cloud.setAssignment("w", D1, { split: { am: { zone: "annual" }, pm: { missionId: "mB" } } });
  assert.deepEqual(rows(db, "w"), [["am", "annual", null], ["pm", "mB", null]], "a half-day leave, and the whole day goes first");
  await cloud.setAssignment("w", D1, { split: { am: null, pm: { missionId: "mB" } } });
  assert.deepEqual(rows(db, "w"), [["pm", "mB", null]], "an empty half is a half free");
  await cloud.setAssignment("w", D1, null);
  assert.deepEqual(rows(db, "w"), [], "Standby clears every part");
});

test("setAssignment: a split with the same place twice is a whole day, and two empty halves are Standby", async () => {
  const { cloud, db } = await ready(setup());
  await cloud.setAssignment("w", D1, { split: { am: { missionId: "mA" }, pm: { missionId: "mA" } } });
  assert.deepEqual(rows(db, "w"), [["day", "mA", null]]);
  await cloud.setAssignment("w", D1, { split: { am: null, pm: null } });
  assert.deepEqual(rows(db, "w"), []);
});

test("setAssignment: a split on a database without the migration is refused with what to run; a whole day still works", async () => {
  const { cloud, db } = await ready(setup({ splitDay: false }));
  await assert.rejects(cloud.setAssignment("w", D1, { split: { am: { missionId: "mA" }, pm: { missionId: "mB" } } }), /migration-2026-12-13/);
  await cloud.setAssignment("w", D1, { missionId: "mB" });
  assert.deepEqual(db.t("assignments").filter((a) => a.employee_id === "w").map((a) => a.mission_id), ["mB"]);
});

test("the plan: the person is on both missions, each knows which half, and plan.halves says the rest", async () => {
  const { cloud } = await ready(setup());
  await cloud.setAssignment("w", D1, { split: { am: { missionId: "mA" }, pm: { missionId: "mB" }, pmStart: "14:00" } });
  const p = await plan(cloud);
  const A = p.missions.find((m) => m.id === "mA"), Bm = p.missions.find((m) => m.id === "mB");
  assert.deepEqual([...A.members].sort(), ["s", "w"]);
  assert.deepEqual(Bm.members, ["w"]);
  assert.deepEqual([A.halfOf, Bm.halfOf], [{ w: "am" }, { w: "pm" }]);
  assert.deepEqual(p.halves.w, { am: { missionId: "mA" }, pm: { missionId: "mB" }, amStart: null, amEnd: null, pmStart: "14:00", pmEnd: null });
  assert.equal(p.halves.s, undefined, "a whole day has no halves");
});

test("the plan: a half-day leave puts the person on the leave tab for that half", async () => {
  const { cloud } = await ready(setup());
  await cloud.setAssignment("w", D1, { split: { am: { zone: "sick" }, pm: { missionId: "mB" } } });
  const p = await plan(cloud);
  assert.deepEqual(p.zones.sick, ["w"]);
  assert.deepEqual(p.zoneHalf, { w: "am" });
});

test("the Host record: one row per part, and a whole day replaces the halves of its date", async () => {
  const { cloud, db } = await ready(setup());
  await cloud.setAssignment("w", D1, { split: { am: { missionId: "mA" }, pm: { missionId: "mB" } } });
  const hist = () => db.t("deployment_history").filter((h) => h.employee_id === "w").map((h) => [h.part, h.host]).sort();
  assert.deepEqual(hist(), [["am", "Host A"], ["pm", "Host B"]]);
  await cloud.setAssignment("w", D1, { missionId: "mB" });
  assert.deepEqual(hist(), [["day", "Host B"]]);
});

test("Carry over keeps the halves and their hours; the preview says the same", async () => {
  const { cloud, db } = await ready(setup());
  await cloud.setAssignment("w", D1, { split: { am: { missionId: "mA" }, pm: { zone: "annual" }, amEnd: "11:30" } });
  const preview = plain(await cloud.buildCarryPreview(B, D1, D2));
  assert.deepEqual(preview.halves.w.pm, { zone: "annual" });
  assert.equal(preview.halves.w.amEnd, "11:30");
  await cloud.applyCarry(B, D1, D2);
  const destA = db.t("missions").find((m) => m.plan_date === D2 && m.number === "AMATA.26.0004");
  assert.deepEqual(rows(db, "w", D2), [["am", destA.id, null], ["pm", "annual", null]]);
  assert.equal(db.t("assignments").find((a) => a.employee_id === "w" && a.plan_date === D2 && a.part === "am").end_time, "11:30");
  assert.deepEqual(rows(db, "s", D2), [["day", destA.id, null]], "a whole day carries as a whole day");
});

test("Overview: a split person counts once as on a mission, and a leave half does not make them on leave", async () => {
  const { cloud } = await ready(setup());
  await cloud.setAssignment("w", D1, { split: { am: { zone: "annual" }, pm: { missionId: "mB" } } });
  await cloud.setAssignment("o", D1, { split: { am: { missionId: "mA" }, pm: { missionId: "mB" } } });
  const day = (await cloud.getUtilizationRange([B], D1, D1))[B][D1];
  assert.equal(day.assigned, 3, "Somchai, Wichai and the on-call person, once each");
  assert.equal(day.oncallAssigned, 1);
  assert.equal(day.leave, 0);
  assert.equal(day.staffedMissions, 2);
  const per = await cloud.getEmployeeUtilization(D1, D1);
  assert.equal(per.people.w.workedDates.has(D1), true);
  assert.equal(per.people.w.leaveDates.has(D1), false);
});

test("crew card: a split day is one card in two parts with the hours of each half; moving a half asks for Got it", async () => {
  const { db } = await ready(setup());
  db.seed("assignments", [
    { employee_id: "w", plan_date: D1, mission_id: "mA", zone: null, part: "am" },
    { employee_id: "w", plan_date: D1, mission_id: "mB", zone: null, part: "pm", start_time: "13:30:00" },
  ]);
  db.seed("profiles", [{ id: "u", email: "u@example.com", status: "active", role_key: "admin" }]);
  db.seed("role_permissions", [{ role_key: "admin", area: "board", level: "edit" }]);
  db.seed("crew_board_pins", [{ board_id: B, pin: "4821", epoch: 1 }]);
  db.t("boards")[0].crew_link = true;
  const user = { id: "u", email: "u@example.com" };
  const rpc = (fn) => { const r = db.exec({ op: "rpc", fn, args: { p_board: B, p_date: D1 } }, user); assert.equal(r.error, null, fn + ": " + JSON.stringify(r.error)); return r.data; };
  assert.equal(rpc("crew_preview").counts.mission, 2, "the Send dialog counts the split day as on a mission (and Somchai's whole day)");
  const first = rpc("crew_send");
  const card = (emp) => db.t("crew_cards").find((c) => c.send_id === first.send_id && c.employee_id === emp).card;
  const w = card("w");
  assert.equal(w.kind, "split");
  assert.deepEqual(w.parts.map((p) => [p.part, p.host, p.start, p.end]), [["am", "Host A", "08:00", "12:00"], ["pm", "Host B", "13:30", "17:30"]]);
  const s = card("s");
  assert.equal(s.kind, "mission");
  assert.deepEqual([s.crew_count, s.crew.map((c) => c.en)], [2, ["Wichai"]], "the whole-day crew names the split person once");
  assert.deepEqual(card("o").kind, "none");
  // the afternoon moves to Host A: a major change, and "was" says where the afternoon was
  const pm = db.t("assignments").find((a) => a.employee_id === "w" && a.part === "pm");
  pm.mission_id = "mA";
  const second = rpc("crew_send");
  const cc = db.t("crew_cards").find((c) => c.send_id === second.send_id && c.employee_id === "w");
  assert.equal(cc.change, "major");
  assert.deepEqual(cc.was.parts.map((p) => [p.part, p.host]), [["am", "Host A"], ["pm", "Host B"]]);
});

test("crew page: a split day starts at its morning's start and ends at its afternoon's end, so it shows until then", () => {
  const Crew = require("../crew.js");
  const split = (am, pm) => ({ date: "2026-12-11", card: { kind: "split", parts: [{ part: "am", ...am }, { part: "pm", ...pm }] } });
  const mission = (start, end) => ({ kind: "mission", shift: "day", start, end });
  const both = split(mission("08:00", "12:00"), mission("13:00", "17:30"));
  assert.deepEqual(plain(Crew.timed(both.card)), { kind: "mission", shift: "day", start: "08:00", end: "17:30" });
  assert.equal(Crew.cardsToShow([both], new Date("2026-12-11T17:00:00")).length, 1, "still running at 17:00");
  assert.equal(Crew.cardsToShow([both], new Date("2026-12-11T17:31:00")).length, 0, "over at 17:31");
  // a morning on leave: timed by the afternoon alone
  const leaveAm = split({ kind: "leave", zone: "annual" }, mission("13:00", "17:00"));
  assert.equal(plain(Crew.timed(leaveAm.card)).start, "13:00");
  // no mission in either half: the whole date, like leave
  const noMission = split({ kind: "leave", zone: "annual" }, { kind: "none" });
  assert.equal(Crew.cardEnd(noMission).getTime(), new Date("2026-12-12T00:00:00").getTime());
});
