// node --test tests/*.test.js
// Mission admin and invoicing (migration-2026-12-10) through the real cloud.js and the fake database: the plain fields are once per
// mission (every row of the number), the rates are a row for each register row and are read from the most recently changed one,
// the notes are a log, a role without the "Mission admin and rates" right is sent nothing and cannot write, the management fee and
// the transport have a right of their own ("Mission fee and transport": an Engineer reads them), and the checks the database makes.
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
    { role_key: "admin", area: "missioncommercial", level: "edit" }, { role_key: "engineer", area: "missioncommercial", level: "none" },
    { role_key: "admin", area: "missionfees", level: "edit" }, { role_key: "engineer", area: "missionfees", level: "view" },
    { role_key: "admin", area: "missions", level: "edit" }, { role_key: "engineer", area: "missions", level: "edit" },
  ]);
  db.seed("boards", [{ id: "b1", name: "Board One" }, { id: "b2", name: "Board Two" }]);
  db.seed("hosts", [{ id: "h1", name: "Host A", location: "", area_id: null, note: "", map_url: "", archived: false }]);
  db.seed("mission_register", [
    { id: "r1", board_id: "b1", number: "BANGN.26.0007", shift: "day", source: "list", status: "open", host: "Host A", customer: "Cust A" },
    { id: "r2", board_id: "b1", number: "BANGN.26.0007", shift: "night", source: "list", status: "open", host: "Host A", customer: "Cust A" },
    { id: "r3", board_id: "b2", number: "BANGN.26.0007", shift: "day", source: "list", status: "open", host: "Host A", customer: "Cust A" },
    { id: "r4", board_id: "b1", number: "AMATA.26.0001", shift: "day", source: "list", status: "open", host: "Host B", customer: "Cust B" },
  ]);
  db.seed("mission_lists", [{ kind: "invoice_timing", value: "URGENT INV CASE", sort: 1 }]);
  return loadCloud({ db, user });
}
const refused = (re) => (e) => { assert.match(String(e && e.message), re); return true; };
const load = async (env) => { await env.cloud._loadFeatures(); await env.cloud.loadMissionRegister(); await env.cloud.loadMissionLists(); await env.cloud.loadMissionMoney(); };

test("the feature is on only when the migration has run", async () => {
  const on = setup(); await on.cloud._loadFeatures();
  assert.equal(on.cloud.data.features.missionAdmin, true);
  const off = setup(ADMIN, { missionAdmin: false }); await off.cloud._loadFeatures();
  assert.equal(off.cloud.data.features.missionAdmin, false);
  assert.equal(off.cloud.data.features.missionDetails, true, "the job details are still there");
  await off.cloud.loadMissionRegister(); await off.cloud.loadMissionMoney();
  assert.equal(off.cloud.registerFor("b1", "BANGN.26.0007", "day").invoicingType, undefined, "no admin fields before the migration");
  await assert.rejects(() => off.cloud.saveMissionAdmin("BANGN.26.0007", { dataEntry: "UNUSED" }), refused(/one-time database update/));
  await assert.rejects(() => off.cloud.saveMissionRates("BANGN.26.0007", { customerRates: [] }), refused(/one-time database update/));
  await assert.rejects(() => off.cloud.saveMissionFees("BANGN.26.0007", { transport: "x" }), refused(/one-time database update/));
});

test("a new register row has the admin fields as a new mission has them", async () => {
  const env = setup(); await load(env);
  const r = env.cloud.registerFor("b1", "BANGN.26.0007", "day");
  assert.equal(r.riskAnalysis, "Yes: 1 audit per shift per day");
  assert.deepEqual([...r.financeDocs], []);
  assert.equal(r.invoicingType, "");
  assert.equal(r.dataEntry, "");
  const m = env.cloud.missionMoneyFor("BANGN.26.0007");
  assert.deepEqual([[...m.customerRates], [...m.pieceRates], m.managementFee, m.transport, [...m.notes]], [[], [], "", "", []]);
});

test("the plain fields are written on every row of the number, and no other mission", async () => {
  const env = setup(); await load(env);
  const n = await env.cloud.saveMissionAdmin("BANGN.26.0007", {
    dataEntry: "IN USED", moStatus: "MO signed", financeDocs: ["MO signed", "PO", "PO", " "], financeRemark: "PO to follow",
    invoicingType: "Piece price", rateProfile: "Standard", riskAnalysis: "Yes: 2 audits", invoiceTiming: "URGENT INV CASE",
  });
  assert.equal(n, 3);
  for (const id of ["r1", "r2", "r3"]) {
    const row = env.db.t("mission_register").find((x) => x.id === id);
    assert.deepEqual([row.data_entry, row.mo_status, [...row.finance_docs], row.finance_remark, row.invoicing_type, row.invoice_timing],
      ["IN USED", "MO signed", ["MO signed", "PO"], "PO to follow", "Piece price", "URGENT INV CASE"], id);
  }
  assert.equal(env.db.t("mission_register").find((x) => x.id === "r4").invoicing_type, null, "another mission is untouched");
  assert.equal(env.cloud.registerFor("b2", "BANGN.26.0007", "day").financeRemark, "PO to follow");
  // an empty text goes back to nothing, an absent field is left alone
  await env.cloud.saveMissionAdmin("BANGN.26.0007", { financeRemark: "  " });
  const row = env.db.t("mission_register").find((x) => x.id === "r1");
  assert.deepEqual([row.finance_remark, row.invoicing_type], [null, "Piece price"]);
});

test("the database refuses a DATA ENTRY word, an invoicing type and a list that is not a list", async () => {
  const env = setup(); await load(env);
  await assert.rejects(() => env.cloud.saveMissionAdmin("BANGN.26.0007", { dataEntry: "USED" }), refused(/data_entry_check/));
  await assert.rejects(() => env.cloud.saveMissionAdmin("BANGN.26.0007", { invoicingType: "Monthly" }), refused(/invoicing_type_check/));
  for (const v of ["IN USED", "UNUSED", ""]) await env.cloud.saveMissionAdmin("BANGN.26.0007", { dataEntry: v });
  for (const v of ["Hourly", "Piece price", "Credit hours", "Not to be invoiced", ""]) await env.cloud.saveMissionAdmin("BANGN.26.0007", { invoicingType: v });
});

test("the rates and the fees are one row for each register row, tidied, and read back by the number", async () => {
  const env = setup(); await load(env);
  const n = await env.cloud.saveMissionRates("BANGN.26.0007", {
    customerRates: [{ label: " Inspector ", amount: "1,250.5", currency: "thb", unit: "HOUR" }, { label: "", amount: "" }, { label: "Leader", amount: "abc", currency: "USD", unit: "day" }],
    pieceRates: [{ label: "A-1", amount: "2", currency: "THB", unit: "piece" }],
  });
  assert.equal(n, 3, "a row for Day, Night and the other board");
  assert.equal(env.db.t("mission_rates").length, 3);
  assert.equal(await env.cloud.saveMissionFees("BANGN.26.0007", { managementFee: " Fee A ", transport: "Taxi 300" }), 3);
  assert.equal(env.db.t("mission_fees").length, 3);
  const row = env.db.t("mission_rates").find((x) => x.register_id === "r2");
  assert.deepEqual(JSON.parse(JSON.stringify(row.customer_rates)), [
    { label: "Inspector", amount: 1250.5, currency: "THB", unit: "hour" }, { label: "Leader", amount: "abc", currency: "USD", unit: "day" }]);
  assert.equal("management_fee" in row, false, "the fee is not in the rates table");
  assert.equal(env.db.t("mission_fees").find((x) => x.register_id === "r2").management_fee, "Fee A");
  const m = env.cloud.missionMoneyFor("BANGN.26.0007");
  assert.equal(m.customerRates[0].amount, 1250.5);
  assert.equal(m.managementFee, "Fee A");
  assert.equal(env.cloud.missionMoneyFor("AMATA.26.0001").customerRates.length, 0, "another mission has none");
  // a second save changes only what is named, and does not add rows
  await env.cloud.saveMissionFees("BANGN.26.0007", { transport: "Taxi 350" });
  assert.equal(env.db.t("mission_rates").length, 3);
  assert.equal(env.db.t("mission_fees").length, 3);
  const again = env.cloud.missionMoneyFor("BANGN.26.0007");
  assert.deepEqual([again.customerRates.length, again.pieceRates.length, again.managementFee, again.transport], [2, 1, "Fee A", "Taxi 350"]);
  await assert.rejects(() => env.cloud.saveMissionRates("NOPE.26.0001", { customerRates: [] }), refused(/not in the register/));
  await assert.rejects(() => env.cloud.saveMissionFees("NOPE.26.0001", { transport: "x" }), refused(/not in the register/));
});

test("the notes are a log, oldest first, and are deleted one at a time", async () => {
  const env = setup(); await load(env);
  await assert.rejects(() => env.cloud.addMissionNote("BANGN.26.0007", "   "), refused(/Write the note first/));
  await env.cloud.addMissionNote("BANGN.26.0007", "First invoice sent");
  await env.cloud.addMissionNote("BANGN.26.0007", "Second invoice sent");
  const notes = env.cloud.missionMoneyFor("BANGN.26.0007").notes;
  assert.deepEqual([...notes.map((x) => x.body)], ["First invoice sent", "Second invoice sent"]);
  assert.equal(notes[0].createdBy, ADMIN.email);
  await env.cloud.deleteMissionNote(notes[0].id);
  assert.deepEqual([...env.cloud.missionMoneyFor("BANGN.26.0007").notes.map((x) => x.body)], ["Second invoice sent"]);
  // deleting a register row takes its rates and notes along
  await env.cloud.saveMissionRates("BANGN.26.0007", { customerRates: [{ label: "x", amount: 1, currency: "THB", unit: "hour" }] });
  await env.cloud.saveMissionFees("BANGN.26.0007", { transport: "x" });
  env.db.exec({ table: "mission_register", op: "delete", filters: [["eq", "id", "r1"]], returning: true }, ADMIN);
  assert.equal(env.db.t("mission_rates").some((x) => x.register_id === "r1"), false);
  assert.equal(env.db.t("mission_fees").some((x) => x.register_id === "r1"), false);
  assert.equal(env.db.t("mission_notes").some((x) => x.register_id === "r1"), false);
});

test("an Engineer is sent no rates or notes and cannot write them, but reads the fee and the transport", async () => {
  const boss = setup(); await load(boss);
  await boss.cloud.saveMissionRates("BANGN.26.0007", { customerRates: [{ label: "Inspector", amount: 210, currency: "THB", unit: "hour" }] });
  await boss.cloud.saveMissionFees("BANGN.26.0007", { managementFee: "Fee A", transport: "Taxi 300" });
  await boss.cloud.addMissionNote("BANGN.26.0007", "private");
  // the same database, read by an Engineer
  const eng = loadCloud({ db: boss.db, user: ENG });
  await load(eng);
  assert.deepEqual(Object.keys(eng.cloud.data.missionRates), [], "no rates sent");
  assert.deepEqual([...eng.cloud.data.missionNotes], [], "no notes sent");
  await assert.rejects(() => eng.cloud.saveMissionRates("BANGN.26.0007", { customerRates: [{ label: "hacked", amount: 1, currency: "THB", unit: "hour" }] }), refused(/Your role cannot change the rates/));
  await assert.rejects(() => eng.cloud.addMissionNote("BANGN.26.0007", "x"), refused(/Your role cannot add notes/));
  assert.equal(boss.db.t("mission_rates").every((r) => JSON.stringify(r.customer_rates).indexOf("hacked") < 0), true);
  // the fee and the transport: the Engineer's right is View, so it is sent them, and it cannot change them
  assert.deepEqual([eng.cloud.missionMoneyFor("BANGN.26.0007").managementFee, eng.cloud.missionMoneyFor("BANGN.26.0007").transport], ["Fee A", "Taxi 300"]);
  await assert.rejects(() => eng.cloud.saveMissionFees("BANGN.26.0007", { transport: "hacked" }), refused(/Your role cannot change the fee and transport/));
  assert.equal(boss.db.t("mission_fees").every((r) => r.transport !== "hacked"), true);
  // moved in Settings -> Users & roles: with the right at None the Engineer is sent nothing
  boss.db.t("role_permissions").find((x) => x.role_key === "engineer" && x.area === "missionfees").level = "none";
  const eng2 = loadCloud({ db: boss.db, user: ENG });
  await load(eng2);
  assert.deepEqual(Object.keys(eng2.cloud.data.missionFees), [], "no fees sent");
  // the plain admin fields follow the Missions edit right, which an Engineer has
  assert.equal(await eng.cloud.saveMissionAdmin("BANGN.26.0007", { rateProfile: "Gold" }), 3);
});

test("Bulk edit writes the admin details and the rates of an update and of a new mission", async () => {
  const B = require("../bulk-edit.js");
  const env = setup(); await load(env);
  const c = env.cloud;
  const ctx = { register: c.data.register, boards: [{ id: "b1", name: "Board One" }, { id: "b2", name: "Board Two" }], hosts: ["Host A", "Host B"], engineers: [], canReopen: true, canRenumber: true,
    previousNumber: () => "", details: true, admin: true, fees: true, moneyFor: (n) => c.missionMoneyFor(n),
    lists: { system: [], subsystem: [], mission_type: [], operation: [], invoice_timing: ["URGENT INV CASE"], rate_profile: [] } };
  const head = ["Board", "Mission number", "Shift", "Customer", "Host", "DATA ENTRY", "Documents sent to finance", "Invoicing type", "Rate for customer", "Management fee"];
  const same = ["IN USED", "PO, QT", "Hourly", "Inspector: 210 THB/hour", "Fee A"];
  const table = B.readTable([head,
    ["Board One", "BANGN.26.0007", "Day", "Cust A", "Host A", ...same],
    ["Board One", "BANGN.26.0007", "Night", "Cust A", "Host A", ...same],
    ["Board One", "NEWCO.26.0001", "Day", "Cust N", "Host B", "UNUSED", "", "Piece price", "N-1: 2 THB/piece", ""],
  ], B.missionColumns(true, true, true), { key: "number" });
  const plan = B.planMissions(table, ctx);
  assert.deepEqual(plan.rows.map((r) => [r.kind, r.errors]), [["update", []], ["update", []], ["create", []]]);
  const res = await c.applyMissionImport(plan, { createNew: true });
  assert.deepEqual(JSON.parse(JSON.stringify(res.failed)), []);
  for (const id of ["r1", "r2", "r3"]) {
    const r = env.db.t("mission_register").find((x) => x.id === id);
    assert.deepEqual([r.data_entry, [...r.finance_docs], r.invoicing_type], ["IN USED", ["PO", "QT"], "Hourly"], id);
  }
  assert.equal(env.db.t("mission_rates").filter((x) => ["r1", "r2", "r3"].includes(x.register_id)).length, 3, "a rates row for each register row of the mission");
  assert.equal(env.db.t("mission_fees").filter((x) => ["r1", "r2", "r3"].includes(x.register_id)).length, 3, "and a fees row");
  const m = c.missionMoneyFor("BANGN.26.0007");
  assert.deepEqual([m.customerRates[0].label, m.customerRates[0].amount, m.managementFee], ["Inspector", 210, "Fee A"]);
  // the new mission's row was created by the same upload, and has its rates
  const fresh = env.db.t("mission_register").find((x) => x.number === "NEWCO.26.0001");
  assert.equal(fresh.invoicing_type, "Piece price");
  assert.equal(c.missionMoneyFor("NEWCO.26.0001").customerRates[0].unit, "piece");
  // the same file again changes nothing
  const again = B.planMissions(table, { ...ctx, register: c.data.register });
  assert.deepEqual(again.rows.map((r) => r.kind), ["same", "same", "same"]);
});
