// node --test tests/*.test.js
// Bulk edit on the Missions tab, the admin and invoicing columns (migration-2026-12-10): cells to values and back, who gets the
// columns at all, the lists they are checked against, rates as lines of text, "once per mission", and the template round trip.
// Pure logic, no database. Fixtures are invented.
const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("../vendor/exceljs.min.js");
const B = require("../bulk-edit.js");

const BOARDS = [{ id: "b1", name: "Board One" }];
const LISTS = {
  system: ["Engine"], subsystem: [{ parent: "Engine", value: "Cylinder head" }], mission_type: ["INSPECTION - final audit"], operation: ["Sort"],
  invoice_timing: ["URGENT INV CASE", "INV process follow customer schedule"], rate_profile: ["Standard"],
};
const reg = (over = {}) => ({ id: "r1", boardId: "b1", number: "BANGN.26.0007", shift: "day", customer: "Cust A", host: "Host A", engineerId: null,
  startTime: "08:00", endTime: "17:00", openedOn: "2026-01-05", status: "open", closedOn: "", customerCode: "", prescriber: "", description: "", parts: [],
  system: "", subSystem: "", missionType: "", operation: "", breakpoint: { qty: null, unit: "", tbc: false }, agreedPace: [], wishedPace: [],
  customerContacts: [], wiStatus: "Waiting", dataEntry: "", moStatus: "", financeDocs: [], financeRemark: "", invoicingType: "", invoiceTiming: "",
  rateProfile: "", riskAnalysis: "Yes: 1 audit per shift per day", ...over });
const MONEY = {};
const ctx = (register = [reg()], over = {}) => ({ register, boards: BOARDS, hosts: ["Host A"], engineers: [], canReopen: true, canRenumber: true,
  previousNumber: () => "", details: true, admin: true, fees: true, moneyFor: (n) => MONEY[n] || {}, lists: LISTS, ...over });
const HEAD = ["Board", "Mission number", "Shift"];
const plan = (header, rows, c = ctx()) => B.planMissions(B.readTable([[...HEAD, ...header], ...rows.map((r) => ["Board One", "BANGN.26.0007", "Day", ...r])], B.missionColumns(true, true, true), { key: "number" }), c);

test("the admin columns are only in the file for a role that may change them, and never the dropped ones", () => {
  const without = B.missionColumns(true, false, false).map((c) => c.key), withIt = B.missionColumns(true, true, true).map((c) => c.key);
  assert.equal(B.missionColumns(false, true, true), B.MISSION_COLUMNS, "no details, no admin");
  for (const k of ["dataEntry", "moStatus", "financeDocs", "invoicingType", "customerRates", "pieceRates", "managementFee", "transport", "rateProfile", "riskAnalysis"]) {
    assert.ok(!without.includes(k), k + " is not offered to a role without the right");
    assert.ok(withIt.includes(k), k + " is offered");
  }
  for (const dropped of ["moPoQtType", "poStatus", "poNumber", "defectCategory", "wiRev"]) assert.ok(!withIt.includes(dropped), dropped + " was dropped by the team");
  assert.equal(B.MISSION_ADMIN_COLUMNS.find((c) => c.key === "pieceRates").label, "Rate/Piece", "AG is renamed");
  // the management fee and the transport are a right of their own: a role may have one part and not the other
  const adminOnly = B.missionColumns(true, true, false).map((c) => c.key), feesOnly = B.missionColumns(true, false, true).map((c) => c.key);
  assert.ok(adminOnly.includes("customerRates") && !adminOnly.includes("managementFee") && !adminOnly.includes("transport"));
  assert.ok(feesOnly.includes("managementFee") && feesOnly.includes("transport") && !feesOnly.includes("customerRates") && !feesOnly.includes("dataEntry"));
  assert.deepEqual(B.MISSION_FEE_COLUMNS.map((c) => c.key), ["managementFee", "transport"]);
});

test("rates are lines of text: label, amount, currency and unit, with the column's own unit as the default", () => {
  assert.deepEqual(B.parseRates("Inspector: 210 THB/hour\nLeader: 1,260.5 usd per day", "Rate for customer", "hour").value, [
    { label: "Inspector", amount: 210, currency: "THB", unit: "hour" }, { label: "Leader", amount: 1260.5, currency: "USD", unit: "day" }]);
  assert.deepEqual(B.parseRates("210", "Rate for customer", "hour").value, [{ label: "", amount: 210, currency: "THB", unit: "hour" }], "THB and the column's unit when left out");
  assert.deepEqual(B.parseRates("82111-0K020: 1.8 THB/piece; B-2: 2 EUR", "Rate/Piece", "piece").value, [
    { label: "82111-0K020", amount: 1.8, currency: "THB", unit: "piece" }, { label: "B-2", amount: 2, currency: "EUR", unit: "piece" }], "a colon inside the label is fine; a ; starts a line");
  assert.deepEqual(B.parseRates("210 per hour", "Rate for customer", "day").value, [{ label: "", amount: 210, currency: "THB", unit: "hour" }], "'per' is not a currency");
  assert.match(B.parseRates("lots", "Rate/Piece", "piece").error, /Rate\/Piece: "lots" is not an amount/);
  assert.match(B.parseRates("5 GBP", "Rate/Piece", "piece").error, /"GBP" is not a currency/);
  assert.match(B.parseRates("5 THB/week", "Rate/Piece", "piece").error, /"week" is not a unit/);
  const back = [{ label: "Inspector", amount: 210, currency: "THB", unit: "hour" }, { label: "", amount: 1.5, currency: "USD", unit: "piece" }];
  assert.deepEqual(B.parseRates(B.ratesText(back), "x", "hour").value, back, "text and back");
});

test("a row with admin details is an update, and the plain fields and the money are kept apart", () => {
  const head = ["DATA ENTRY", "Documents sent to finance", "Invoicing type", "Invoice timing", "Rate for customer", "Management fee"];
  const p = plan(head, [["in used", "po, mo signed", "hourly", "urgent inv case", "Inspector: 210 THB/hour", "Fee A"]]);
  assert.deepEqual(p.fatal, []);
  assert.equal(p.rows[0].kind, "update", JSON.stringify(p.rows[0].errors));
  assert.deepEqual(p.rows[0].patch.admin, { dataEntry: "IN USED", financeDocs: ["PO", "MO signed"], invoicingType: "Hourly", invoiceTiming: "URGENT INV CASE" });
  assert.deepEqual(p.rows[0].patch.money, { customerRates: [{ label: "Inspector", amount: 210, currency: "THB", unit: "hour" }] });
  assert.deepEqual(p.rows[0].patch.fees, { managementFee: "Fee A" }, "the fee goes to the table of its own right");
  assert.deepEqual(p.rows[0].changes.map((c) => c.label), ["DATA ENTRY", "Documents sent to finance", "Invoicing type", "Invoice timing", "Rate for customer", "Management fee"]);
  const done = reg({ dataEntry: "IN USED", financeDocs: ["PO", "MO signed"], invoicingType: "Hourly", invoiceTiming: "URGENT INV CASE" });
  MONEY["BANGN.26.0007"] = { customerRates: [{ label: "Inspector", amount: 210, currency: "THB", unit: "hour" }], managementFee: "Fee A" };
  try {
    const again = plan(head, [["IN USED", "PO, MO signed", "Hourly", "URGENT INV CASE", "Inspector: 210 THB/hour", "Fee A"]], ctx([done]));
    assert.equal(again.rows[0].kind, "same", JSON.stringify(again.rows[0].changes));
  } finally { delete MONEY["BANGN.26.0007"]; }
});

test("values are checked: DATA ENTRY, documents, invoicing type, the lists; a list nobody has filled in takes what is typed", () => {
  assert.match(plan(["DATA ENTRY"], [["USED"]]).rows[0].errors[0], /DATA ENTRY "USED" must be IN USED or UNUSED/);
  assert.equal(plan(["DATA ENTRY"], [["Unused"]]).rows[0].patch.admin.dataEntry, "UNUSED");
  assert.match(plan(["Documents sent to finance"], [["PO, invoice"]]).rows[0].errors[0], /"invoice" is not one of MO signed, PO, QT, Cost estimate/);
  assert.match(plan(["Invoicing type"], [["Monthly"]]).rows[0].errors[0], /Invoicing type "Monthly" must be/);
  assert.match(plan(["Invoice timing"], [["Whenever"]]).rows[0].errors[0], /Invoice timing "Whenever" is not in the list/);
  assert.match(plan(["Rate profile in ETRAQ"], [["Gold"]]).rows[0].errors[0], /Rate profile in ETRAQ "Gold" is not in the list/);
  const empty = plan(["Rate profile in ETRAQ"], [["Gold"]], ctx([reg()], { lists: { ...LISTS, rate_profile: [] } }));
  assert.deepEqual(empty.rows[0].errors, []);
  assert.equal(empty.rows[0].patch.admin.rateProfile, "Gold");
  assert.equal(plan(["Documents sent to finance"], [[""]], ctx([reg({ financeDocs: ["PO"] })])).rows[0].patch.admin.financeDocs.length, 0, "an empty cell clears it");
  assert.match(plan(["Rate for customer"], [["lots"]]).rows[0].errors[0], /Rate for customer: "lots" is not an amount/);
});

test("without the right the admin columns are not read, even if the file has them", () => {
  const c = ctx([reg()], { admin: false, fees: false });
  const table = B.readTable([[...HEAD, "Customer code", "Invoicing type", "Management fee"], ["Board One", "BANGN.26.0007", "Day", "100234", "Hourly", "Fee A"]], B.missionColumns(true, true, true), { key: "number" });
  const p = B.planMissions(table, c);
  assert.equal(p.rows[0].patch.admin, undefined);
  assert.equal(p.rows[0].patch.money, undefined);
  assert.equal(p.rows[0].patch.fees, undefined);
  assert.deepEqual(Object.keys(p.rows[0].patch.details), ["customerCode"]);
});

test("a role with only the fee right reads and writes the fee and the transport, and nothing else", () => {
  const c = ctx([reg()], { admin: false, fees: true });
  const table = B.readTable([[...HEAD, "Invoicing type", "Management fee", "Transportation and additional cost"], ["Board One", "BANGN.26.0007", "Day", "Hourly", "Fee A", "Taxi 300\nBus 50"]], B.missionColumns(true, true, true), { key: "number" });
  const p = B.planMissions(table, c);
  assert.equal(p.rows[0].patch.admin, undefined, "the invoicing type needs the admin right");
  assert.deepEqual(p.rows[0].patch.fees, { managementFee: "Fee A", transport: "Taxi 300 Bus 50" }, "a cell has its line breaks collapsed");
  assert.deepEqual(p.rows[0].changes.map((x) => x.label), ["Management fee", "Transportation and additional cost"]);
  assert.match(plan(["Management fee"], [["x".repeat(301)]], c).rows[0].errors[0], /Management fee/);
  // text typed with line breaks in the panel is no change when the file comes back
  MONEY["BANGN.26.0007"] = { managementFee: "Fee A", transport: "Taxi 300\nBus 50" };
  try { assert.equal(B.planMissions(table, { ...c, register: c.register }).rows[0].kind, "same"); } finally { delete MONEY["BANGN.26.0007"]; }
});

test("admin details are once per mission: two rows of one mission must agree", () => {
  const day = reg(), night = reg({ id: "r2", shift: "night" });
  const rows = [["Board One", "BANGN.26.0007", "Day", "Hourly"], ["Board One", "BANGN.26.0007", "Night", "Piece price"]];
  const p = B.planMissions(B.readTable([[...HEAD, "Invoicing type"], ...rows], B.missionColumns(true, true, true), { key: "number" }), ctx([day, night]));
  assert.equal(p.rows[1].kind, "error");
  assert.match(p.rows[1].errors[0], /Row 2 gives BANGN\.26\.0007 other job details/);
});

test("a new mission can come with its admin details", () => {
  const rows = [["Board One", "BANGN.26.0099", "Day", "Cust Z", "Host A", "Hourly", "Inspector: 200 THB/hour"]];
  const p = B.planMissions(B.readTable([[...HEAD, "Customer", "Host", "Invoicing type", "Rate for customer"], ...rows], B.missionColumns(true, true, true), { key: "number" }), ctx());
  assert.equal(p.rows[0].kind, "create", JSON.stringify(p.rows[0].errors));
  assert.deepEqual(p.rows[0].create.admin, { invoicingType: "Hourly" });
  assert.deepEqual(p.rows[0].create.money, { customerRates: [{ label: "Inspector", amount: 200, currency: "THB", unit: "hour" }] });
  const withFee = B.planMissions(B.readTable([[...HEAD, "Customer", "Host", "Management fee"], ["Board One", "BANGN.26.0098", "Day", "Cust Z", "Host A", "Fee B"]], B.missionColumns(true, true, true), { key: "number" }), ctx());
  assert.deepEqual(withFee.rows[0].create.fees, { managementFee: "Fee B" });
});

test("the template has the admin columns, their lists and the rates as text, and reads back the same", async () => {
  MONEY["BANGN.26.0007"] = { customerRates: [{ label: "Inspector", amount: 210, currency: "THB", unit: "hour" }], pieceRates: [], managementFee: "Fee A", transport: "" };
  try {
    const c = ctx([reg({ dataEntry: "IN USED", financeDocs: ["PO", "QT"], invoicingType: "Hourly" })]);
    const wb = await B.buildTemplateWorkbook(ExcelJS, "missions", c);
    const ws = wb.getWorksheet("Missions");
    const header = ws.getRow(1).values.slice(1);
    for (const h of ["DATA ENTRY", "Documents sent to finance", "Invoicing type", "Rate for customer", "Rate/Piece", "Management fee", "Transportation and additional cost"]) assert.ok(header.includes(h), h);
    const at = (h) => header.indexOf(h) + 1;
    assert.equal(ws.getCell(2, at("Rate for customer")).value, "Inspector: 210 THB/hour");
    assert.equal(ws.getCell(2, at("Documents sent to finance")).value, "PO\nQT");
    const lists = wb.getWorksheet("Lists");
    const listHeads = lists.getRow(1).values.slice(1);
    assert.ok(listHeads.includes("Invoicing type") && listHeads.includes("DATA ENTRY") && listHeads.includes("Invoice timing"));
    assert.match(JSON.stringify(wb.getWorksheet("Read me").getColumn(1).values), /ADMIN AND INVOICING/);
    // the file as it came out changes nothing
    const rows2d = []; ws.eachRow((row) => rows2d.push(row.values.slice(1).map((v) => (v == null ? "" : v))));
    const again = B.planMissions(B.readTable(rows2d, B.missionColumns(true, true, true), { key: "number" }), c);
    assert.deepEqual(again.rows.filter((r) => r.kind !== "same" && r.kind !== "blank").map((r) => r.errors.concat(r.changes.map((x) => x.label))), []);
    // a role without the right gets a file without them
    const plain = await B.buildTemplateWorkbook(ExcelJS, "missions", ctx([reg()], { admin: false, fees: false }));
    assert.ok(!plain.getWorksheet("Missions").getRow(1).values.includes("Rate for customer"));
    assert.ok(!plain.getWorksheet("Missions").getRow(1).values.includes("Management fee"));
    // a role with the fee right only gets the two fee columns
    const feeOnly = (await B.buildTemplateWorkbook(ExcelJS, "missions", ctx([reg()], { admin: false, fees: true }))).getWorksheet("Missions").getRow(1).values;
    assert.ok(feeOnly.includes("Management fee") && feeOnly.includes("Transportation and additional cost") && !feeOnly.includes("Rate for customer") && !feeOnly.includes("DATA ENTRY"));
  } finally { delete MONEY["BANGN.26.0007"]; }
});
