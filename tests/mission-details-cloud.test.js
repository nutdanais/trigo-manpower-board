// node --test tests/*.test.js
// Mission details (migration-2026-12-09) through the real cloud.js and the fake database: the details are once per mission
// (every row of the number), the lists, the host contacts, the checks the database makes, and Bulk edit writing them.
// Fixtures are invented.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCloud, FakeDb } = require("./fake/load-cloud");
const B = require("../bulk-edit.js");

const ME = { id: "u-a", email: "admin.a@example.com" };
function setup(opts = {}) {
  const db = new FakeDb(opts);
  db.seed("roles", [{ key: "admin", label: "Admin", rank: 10, protected: true }]);
  db.seed("profiles", [{ id: ME.id, email: ME.email, role_key: "admin", status: "active" }]);
  db.seed("boards", [{ id: "b1", name: "Board One" }, { id: "b2", name: "Board Two" }]);
  db.seed("hosts", [{ id: "h1", name: "Host A", location: "", area_id: null, note: "", map_url: "", archived: false }]);
  db.seed("mission_register", [
    { id: "r1", board_id: "b1", number: "BANGN.26.0007", shift: "day", source: "list", status: "open", host: "Host A", customer: "Cust A" },
    { id: "r2", board_id: "b1", number: "BANGN.26.0007", shift: "night", source: "list", status: "open", host: "Host A", customer: "Cust A" },
    { id: "r3", board_id: "b2", number: "BANGN.26.0007", shift: "day", source: "list", status: "open", host: "Host A", customer: "Cust A" },
    { id: "r4", board_id: "b1", number: "AMATA.26.0001", shift: "day", source: "list", status: "open", host: "Host B", customer: "Cust B" },
  ]);
  db.seed("mission_lists", [{ kind: "system", value: "Engine", sort: 1 }, { kind: "system", value: "Brakes", sort: 2, active: false },
    { kind: "subsystem", value: "Cylinder head", parent: "Engine", sort: 1 }]);
  const env = loadCloud({ db, user: ME });
  return env;
}
// a database error is a plain object with a message, so it is matched by that
const refused = (re) => (e) => { assert.match(String(e && e.message), re); return true; };
const load = async (env) => { await env.cloud._loadFeatures(); await env.cloud.loadMissionRegister(); await env.cloud.loadMissionLists(); };

test("a new register row has the details as a new mission has them", async () => {
  const env = setup(); await load(env);
  const r = env.cloud.registerFor("b1", "BANGN.26.0007", "day");
  assert.equal(r.wiStatus, "Waiting");
  assert.equal(r.missionType, "INSPECTION - corrective sorting & basic rework / containment");
  assert.deepEqual(JSON.parse(JSON.stringify(r.parts)), []);
  assert.equal(r.breakpoint.tbc, false);
});

test("saving the details writes every row of the number, and no other mission", async () => {
  const env = setup(); await load(env);
  const n = await env.cloud.saveMissionDetails("BANGN.26.0007", {
    customerCode: "100234", prescriber: "Somsak", parts: [{ no: "A-1", name: "Buckle" }], system: "Engine", subSystem: "Cylinder head",
    breakpoint: { qty: "5000", unit: "pcs", tbc: false }, agreedPace: [{ for: "", pace: "300" }], customerContacts: [{ name: "Som", email: "s@example.com" }], wiStatus: "Uploaded",
  });
  assert.equal(n, 3, "Day, Night and the other board");
  for (const id of ["r1", "r2", "r3"]) {
    const row = env.db.t("mission_register").find((x) => x.id === id);
    assert.equal(row.customer_code, "100234");
    assert.equal(row.wi_status, "Uploaded");
    assert.equal(row.breakpoint_qty, 5000);
    assert.deepEqual(row.agreed_pace, [{ for: "", pace: 300 }]);
  }
  assert.equal(env.db.t("mission_register").find((x) => x.id === "r4").customer_code, null, "another mission is untouched");
  const back = env.cloud.registerFor("b2", "BANGN.26.0007", "day");
  assert.equal(back.customerCode, "100234");
  assert.deepEqual(JSON.parse(JSON.stringify(back.parts)), [{ no: "A-1", name: "Buckle", note: "" }]);
});

test("the database refuses a wrong customer code, Work Instruction word or negative breakpoint", async () => {
  const env = setup(); await load(env);
  await assert.rejects(() => env.cloud.saveMissionDetails("BANGN.26.0007", { customerCode: "12345" }), refused(/customer_code_check/));
  await assert.rejects(() => env.cloud.saveMissionDetails("BANGN.26.0007", { wiStatus: "Received" }), refused(/wi_status_check/));
  await assert.rejects(() => env.cloud.saveMissionDetails("BANGN.26.0007", { breakpoint: { qty: "-3", unit: "pcs" } }), refused(/breakpoint_qty_check/));
  assert.equal(env.db.t("mission_register").find((x) => x.id === "r1").customer_code, null, "nothing was saved");
});

test("a mission that is not there says so instead of saving nothing", async () => {
  const env = setup(); await load(env);
  await assert.rejects(() => env.cloud.saveMissionDetails("NOPE.26.0001", { prescriber: "x" }), refused(/cannot change the job details/));
});

test("mission lists: values offered, the switched-off one kept for a mission that has it, sub-systems by system", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  assert.deepEqual([...c.missionListValues("system")], ["Engine"], "Brakes is switched off");
  assert.ok(c.missionListValues("system", { keep: "Brakes" }).includes("Brakes"));
  assert.deepEqual([...c.missionListValues("subsystem", { parent: "Engine" })], ["Cylinder head"]);
  assert.deepEqual([...c.missionListValues("subsystem", { parent: "Brakes" })], []);
});

test("mission lists: add (a value that is there is left alone), rename, switch off, delete", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  assert.equal(await c.addMissionListItems("system", [{ value: "  Electrical " }, { value: "engine" }, { value: "" }]), 1, "capitals do not make a second Engine");
  assert.equal(await c.addMissionListItems("subsystem", [{ value: "Sensor", parent: "Electrical" }, { value: "Orphan", parent: "" }]), 1, "a sub-system needs its system");
  const el = c.data.missionLists.find((l) => l.value === "Electrical");
  await c.updateMissionListItem(el.id, { value: "Electrics" });
  assert.ok(c.data.missionLists.some((l) => l.value === "Electrics"));
  await assert.rejects(() => c.updateMissionListItem(el.id, { value: "Engine" }), refused(/mission_lists_kind_parent_value_key/));
  await c.updateMissionListItem(el.id, { active: false });
  assert.ok(!c.missionListValues("system").includes("Electrics"));
  await c.deleteMissionListItem(el.id);
  assert.ok(!c.data.missionLists.some((l) => l.value === "Electrics"));
});

test("host contacts are saved on the host record", async () => {
  const env = setup(); await load(env);
  await env.cloud.saveHostContacts("Host A", [{ name: "Khun P", email: "p@example.com" }, { name: "", email: "" }]);
  assert.deepEqual(JSON.parse(JSON.stringify(env.db.t("hosts")[0].contacts)), [{ name: "Khun P", email: "p@example.com" }]);
  await assert.rejects(() => env.cloud.saveHostContacts("Nowhere", []), refused(/not in the Host list/));
});

test("Bulk edit writes the details of an update, once for the mission, and of a new mission", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  const ctx = { register: c.data.register, boards: [{ id: "b1", name: "Board One" }, { id: "b2", name: "Board Two" }], hosts: ["Host A", "Host B"], engineers: [], canReopen: true, canRenumber: true,
    previousNumber: () => "", details: true, lists: { system: ["Engine"], subsystem: [{ parent: "Engine", value: "Cylinder head" }], mission_type: [], operation: [] } };
  const head = ["Board", "Mission number", "Shift", "Customer", "Host", "System", "Sub-system", "Work Instruction", "Part numbers"];
  const table = B.readTable([head,
    ["Board One", "BANGN.26.0007", "Day", "Cust A", "Host A", "Engine", "Cylinder head", "Received", "A-1 | Buckle"],
    ["Board One", "BANGN.26.0007", "Night", "Cust A", "Host A", "Engine", "Cylinder head", "Received", "A-1 | Buckle"],
    ["Board One", "NEWCO.26.0001", "Day", "Cust N", "Host B", "Engine", "", "", "N-1"],
  ], B.missionColumns(true), { key: "number" });
  const plan = B.planMissions(table, ctx);
  assert.deepEqual(plan.rows.map((r) => [r.kind, r.errors]), [["update", []], ["update", []], ["create", []]]);
  const res = await c.applyMissionImport(plan, { createNew: true });
  assert.deepEqual(JSON.parse(JSON.stringify(res.failed)), []);
  assert.equal(res.updated, 2); assert.equal(res.created, 1);
  const rows = env.db.t("mission_register");
  for (const id of ["r1", "r2", "r3"]) {
    const r = rows.find((x) => x.id === id);
    assert.equal(r.system, "Engine"); assert.equal(r.sub_system, "Cylinder head"); assert.equal(r.wi_status, "Uploaded", "Received is Uploaded");
  }
  const fresh = rows.find((x) => x.number === "NEWCO.26.0001");
  assert.equal(fresh.system, "Engine");
  assert.deepEqual(JSON.parse(JSON.stringify(fresh.parts)), [{ no: "N-1", name: "", note: "" }]);
});

test("a database without the migration: nothing to save details to", async () => {
  const env = setup({ missionDetails: false }); await load(env);
  assert.equal(env.cloud.data.features.missionDetails, false);
  assert.equal(env.cloud.registerFor("b1", "BANGN.26.0007", "day").wiStatus, undefined, "the panel has no Job details tab");
  await assert.rejects(() => env.cloud.saveMissionDetails("BANGN.26.0007", { prescriber: "x" }), refused(/one-time database update/));
});

test("a renamed System keeps its sub-systems, and a System typed in other capitals is the System that is there", async () => {
  const env = setup(); await load(env);
  const c = env.cloud;
  assert.equal(await c.addMissionListItems("subsystem", [{ value: "Turbo", parent: "engine" }]), 1);
  assert.deepEqual([...c.missionListValues("subsystem", { parent: "Engine" })].sort(), ["Cylinder head", "Turbo"]);
  const engine = c.data.missionLists.find((l) => l.value === "Engine");
  await c.updateMissionListItem(engine.id, { value: "Engines" });
  assert.deepEqual([...c.missionListValues("subsystem", { parent: "Engines" })].sort(), ["Cylinder head", "Turbo"]);
  assert.deepEqual([...c.missionListValues("subsystem", { parent: "Engine" })], []);
});
