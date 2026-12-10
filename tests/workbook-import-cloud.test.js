// node --test tests/*.test.js
// The workbook import (mission-import.js + cloud.applyWorkbookImport) through the real cloud.js and the fake database: new missions
// land on the Missions LIST of the chosen board and shift (not on any day), finished ones Closed, the suffix periods and last
// year's number are saved, a mission already there is only filled, a second run adds nothing, and who may run it.
// Fixtures are invented.
const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("../vendor/exceljs.min.js");
const { loadCloud, FakeDb } = require("./fake/load-cloud");
const W = require("../mission-workbook.js");
const I = require("../mission-import.js");

const ADMIN = { id: "u-a", email: "admin.a@example.com" };
const ENG = { id: "u-e", email: "eng.e@example.com" };
function setup(user = ADMIN) {
  const db = new FakeDb({});
  db.seed("roles", [{ key: "admin", label: "Admin", rank: 10, protected: true }, { key: "engineer", label: "Engineer", rank: 30, protected: false }]);
  db.seed("profiles", [{ id: ADMIN.id, email: ADMIN.email, role_key: "admin", status: "active" }, { id: ENG.id, email: ENG.email, role_key: "engineer", status: "active" }]);
  db.seed("role_permissions", ["missions", "missionadmin", "missioncommercial", "missionfees"].flatMap((area) => [
    { role_key: "admin", area, level: "edit" }, { role_key: "engineer", area, level: area === "missions" ? "edit" : "none" }]));
  db.seed("boards", [{ id: "b1", name: "Board One" }, { id: "b2", name: "Board Two" }]);
  db.seed("hosts", [{ id: "h1", name: "Rayong", location: "", area_id: null, note: "", map_url: "", archived: false }]);
  db.seed("mission_register", [{ id: "r1", board_id: "b1", number: "BANGN.26.0003", shift: "day", source: "list", status: "open", host: "Rayong", customer: "Old Cust", opened_on: "2026-01-02" }]);
  return loadCloud({ db, user });
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const load = async (env) => { const c = env.cloud; await c._loadFeatures(); await c.loadMissionRegister(); await c.loadMissionSuffixes(); await c.loadMissionMoney(); };

const MISSION = (n, o = {}) => ({
  number: n, previousNumber: "", customer: "Thai Oil", hosts: ["Rayong"], hostContacts: [], engineer: "", openedOn: "2026-01-05", closedOn: "", status: "open",
  dataEntry: "IN USED", customerCode: "123456", description: "Sort", prescriber: "QA", parts: [{ no: "P-1", name: "Housing", note: "" }], system: "Engine", subSystem: "",
  missionType: "", operation: "Sort", breakpoint: { qty: null, unit: "", tbc: true }, agreedPace: [], wishedPace: [], customerContacts: [], wiStatus: "Uploaded", moStatus: "Received",
  financeDocs: ["PO"], financeRemark: "", invoicingType: "Hourly", rateProfile: "", riskAnalysis: "", customerRates: [{ label: "", amount: 210, currency: "THB", unit: "hour" }],
  pieceRates: [], managementFee: "Standard", transport: "", invoiceTiming: "", notes: [{ body: "Check the audit", createdAt: "2026-02-03T09:00:00Z", createdBy: "Nok" }],
  periods: [{ suffix: "AA", month: "2026-01-01", plan: "continue" }, { suffix: "AB", month: "2026-02-01", plan: "continue" }], ...o,
});
async function planFor(env, missions, opts = {}) {
  const { workbook } = await W.buildWorkbook(ExcelJS, { missions, have: { details: true, admin: true, suffix: true, rates: true, fees: true }, generated: "x" });
  const buf = await workbook.xlsx.writeBuffer();
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
  const c = env.cloud;
  const have = { details: true, admin: true, suffix: true, rates: true, fees: true, history: true };
  return I.buildPlan(I.readSheet(wb).rows, {
    register: plain(c.data.register), suffixes: plain(c.data.missionSuffixes), history: plain(c.data.numberHistory), hosts: ["Rayong"], engineers: [], have, today: "2026-12-10", ...opts,
    notesOf: (n) => c.missionMoneyFor(n).notes.map((x) => x.body), moneyOf: (n) => plain(c.missionMoneyFor(n)),
  });
}

test("new missions are added to the Missions list of the chosen board and shift, with their details, money, note, suffixes and last year's number", async () => {
  const env = setup(); await load(env);
  const plan = await planFor(env, [MISSION("BANGN.26.0021", { previousNumber: "BANGN.25.0301" })]);
  const out = await env.cloud.applyWorkbookImport(plan, { boardId: "b2", shift: "night" });
  assert.deepEqual(plain(out), { created: 1, filled: 0, periods: 2, previous: 1, notes: 1, failed: [], previousUnavailable: false });
  const row = env.db.t("mission_register").find((r) => r.number === "BANGN.26.0021");
  assert.equal(row.board_id, "b2");
  assert.equal(row.shift, "night");
  assert.equal(row.source, "list", "on the Missions list, on no day");
  assert.equal(row.status, "open");
  assert.equal(row.customer_code, "123456");
  assert.equal(row.invoicing_type, "Hourly");
  assert.equal(env.db.t("missions").length, 0, "nothing is put on any board day");
  assert.deepEqual(plain(env.cloud.suffixesOf("BANGN.26.0021").map((x) => [x.suffix, x.endsOn])), [["AA", "2026-01-31"], ["AB", null]]);
  assert.deepEqual(plain(env.cloud.data.numberHistory.map((h) => [h.oldNumber, h.newNumber, h.validFrom])), [["BANGN.25.0301", "BANGN.26.0021", "2026-01-01"]]);
  assert.equal(env.cloud.missionMoneyFor("BANGN.26.0021").customerRates[0].amount, 210);
  assert.equal(env.cloud.missionMoneyFor("BANGN.26.0021").managementFee, "Standard");
  assert.match(env.cloud.missionMoneyFor("BANGN.26.0021").notes[0].body, /^Workbook remark: .*Check the audit/s);
});

test("a finished mission comes in Closed with its last suffix ended on the finish date", async () => {
  const env = setup(); await load(env);
  const plan = await planFor(env, [MISSION("BANGN.26.0022", { status: "closed", closedOn: "2026-02-20" })]);
  await env.cloud.applyWorkbookImport(plan, { boardId: "b1", shift: "day" });
  const row = env.db.t("mission_register").find((r) => r.number === "BANGN.26.0022");
  assert.equal(row.status, "closed");
  assert.equal(row.closed_on, "2026-02-20");
  assert.deepEqual(plain(env.cloud.suffixesOf("BANGN.26.0022").map((x) => [x.suffix, x.endsOn, x.plan])), [["AA", "2026-01-31", "continue"], ["AB", "2026-02-20", "close"]]);
});

test("a mission already in the app is filled, never overwritten, and a second run adds nothing", async () => {
  const env = setup(); await load(env);
  const m = MISSION("BANGN.26.0003", { customer: "Different Cust" });
  const plan = await planFor(env, [m]);
  assert.equal(plan.missions[0].kind, "fill");
  const out = await env.cloud.applyWorkbookImport(plan, { boardId: "b1", shift: "day" });
  assert.equal(out.filled, 1);
  assert.equal(out.created, 0);
  const row = env.db.t("mission_register").find((r) => r.number === "BANGN.26.0003");
  assert.equal(row.customer, "Old Cust", "the customer the app has stays");
  assert.equal(row.customer_code, "123456", "an empty field is filled");
  assert.equal(env.db.t("mission_register").filter((r) => r.number === "BANGN.26.0003").length, 1, "no second row");
  await load(env);
  const again = await planFor(env, [m]);
  assert.equal(again.missions[0].kind, "same");
  const out2 = await env.cloud.applyWorkbookImport(again, { boardId: "b1", shift: "day" });
  assert.deepEqual(plain(out2), { created: 0, filled: 0, periods: 0, previous: 0, notes: 0, failed: [], previousUnavailable: false });
  assert.equal(env.db.t("mission_suffixes").filter((x) => x.number === "BANGN.26.0003").length, 2, "the suffixes were added once");
});

test("a mission that fails is listed and the rest still go in", async () => {
  const env = setup(); await load(env);
  const plan = await planFor(env, [MISSION("BANGN.26.0031"), MISSION("BANGN.26.0032")]);
  plan.missions[0].periods.push({ suffix: "AA", month: "2026-03-01", startsOn: "2026-03-01", endsOn: null, plan: "continue" });   // a duplicate suffix: the database refuses it
  const out = await env.cloud.applyWorkbookImport(plan, { boardId: "b1", shift: "day" });
  assert.equal(out.created, 2);
  assert.equal(out.failed.length, 1);
  assert.equal(out.failed[0].number, "BANGN.26.0031");
  assert.equal(env.db.t("mission_register").some((r) => r.number === "BANGN.26.0032" && r.customer_code === "123456"), true, "the other mission is in");
});

test("a role without the Admin team's right cannot import the suffixes or the last year's number", async () => {
  const env = setup(ENG); await load(env);
  const plan = await planFor(env, [MISSION("BANGN.26.0041", { previousNumber: "BANGN.25.0401" })]);
  const out = await env.cloud.applyWorkbookImport(plan, { boardId: "b1", shift: "day" });
  assert.equal(out.failed.length, 1);
  assert.equal(env.db.t("mission_suffixes").some((x) => x.number === "BANGN.26.0041"), false);
  assert.equal(env.db.t("mission_number_history").length, 0);
});

test("the new missions need a board and a shift", async () => {
  const env = setup(); await load(env);
  const plan = await planFor(env, [MISSION("BANGN.26.0051")]);
  const out = await env.cloud.applyWorkbookImport(plan, { boardId: "", shift: "day" });
  assert.equal(out.created, 0);
  assert.match(out.failed[0].message, /Choose the board and the shift/);
});

test("straight onto the board: the new open missions go on the chosen day with no crew; a closed one and the list-only choice do not", async () => {
  const env = setup(); await load(env);
  const plan = await planFor(env, [MISSION("BANGN.26.0031"), MISSION("BANGN.26.0032", { status: "closed", closedOn: "2026-02-20" })]);
  const out = await env.cloud.applyWorkbookImport(plan, { boardId: "b1", shift: "day", onBoardDate: "2026-12-11" });
  assert.equal(out.created, 2);
  assert.equal(out.onBoard, 1, "only the open one goes on the day");
  const days = env.db.t("missions").filter((m) => m.plan_date === "2026-12-11");
  assert.deepEqual(plain(days.map((m) => [m.number, m.board_id, m.shift, m.host])), [["BANGN.26.0031", "b1", "day", "Rayong"]]);
  assert.equal(env.db.t("assignments").length, 0, "no crew");
  // the list-only choice puts nothing on a day
  const env2 = setup(); await load(env2);
  const plan2 = await planFor(env2, [MISSION("BANGN.26.0033")]);
  const out2 = await env2.cloud.applyWorkbookImport(plan2, { boardId: "b1", shift: "day" });
  assert.equal(out2.onBoard, undefined);
  assert.equal(env2.db.t("missions").length, 0);
});

test("update mode writes the file's values over the app's; a copy on another board is a new row that carries the mission's details", async () => {
  const env = setup(); await load(env);
  env.db.t("mission_register")[0].customer_code = "654321";
  env.db.t("mission_register")[0].description = "Old text";
  await load(env);
  // 1. update: the customer and the customer code of the mission already there are replaced
  const up = await planFor(env, [MISSION("BANGN.26.0003", { customer: "New Cust", customerCode: "123456", description: "" })], { mode: "update", boardId: "b1", shift: "day" });
  const m0 = up.missions[0];
  assert.equal(m0.changes.some((c) => c.field === "customerCode" && c.from === "654321" && c.to === "123456"), true);
  await env.cloud.applyWorkbookImport(up, { boardId: "b1", shift: "day" });
  const r1 = env.db.t("mission_register").find((r) => r.id === "r1");
  assert.equal(r1.customer, "New Cust");
  assert.equal(r1.customer_code, "123456");
  assert.equal(r1.description, "Old text", "an empty cell erased nothing");
  // 2. copy: the same number on board two comes in as its own row, with the mission's details
  await load(env);
  const cp = await planFor(env, [MISSION("BANGN.26.0003", { customer: "New Cust" })], { boardId: "b2", shift: "day", copyToBoard: true });
  assert.equal(cp.missions[0].copy, true);
  const out = await env.cloud.applyWorkbookImport(cp, { boardId: "b2", shift: "day" });
  assert.equal(out.failed.length, 0, JSON.stringify(out.failed));
  assert.equal(out.created, 1);
  const rows = env.db.t("mission_register").filter((r) => r.number === "BANGN.26.0003");
  assert.deepEqual(plain(rows.map((r) => [r.board_id, r.shift]).sort()), [["b1", "day"], ["b2", "day"]]);
  const copy = rows.find((r) => r.board_id === "b2");
  assert.equal(copy.customer_code, "123456", "the mission's details are on the new row");
  assert.equal(copy.description, "Old text");
  assert.equal(copy.source, "list");
  // a second run adds nothing
  await load(env);
  const again = await planFor(env, [MISSION("BANGN.26.0003", { customer: "New Cust" })], { boardId: "b2", shift: "day", copyToBoard: true });
  assert.equal(again.missions[0].kind === "create", false, "it is on that board now");
});
