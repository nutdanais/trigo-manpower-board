// node --test tests/
// The one-off import of the admins' workbook (mission-import.js): reading the sheet and working out the plan before anything is
// saved. The round trip (Workbook export -> import into an empty app) must give the mission back; a mission already in the app is
// only filled, never overwritten; the dropped columns are never read; and what cannot be used is listed instead of guessed.
const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("../vendor/exceljs.min.js");
const W = require("../mission-workbook.js");
const I = require("../mission-import.js");

const ALL = { details: true, admin: true, suffix: true, rates: true, fees: true };
const HAVE = { ...ALL, history: true };
const MISSION = {
  number: "BANGN.26.0007", previousNumber: "BANGN.25.0113", customer: "Thai Oil", hosts: ["Rayong"], hostContacts: [], engineer: "KOMSAN",
  openedOn: "2026-01-05", closedOn: "", status: "open", dataEntry: "IN USED", customerCode: "123456", description: "Sort the housings",
  prescriber: "Thai Oil QA", parts: [{ no: "P-1", name: "Housing", note: "Waiting for material" }, { no: "P-2", name: "Cover", note: "" }],
  system: "Engine", subSystem: "Cooling", missionType: "INSPECTION", operation: "Sort", breakpoint: { qty: 99554, unit: "Pcs.", tbc: false },
  agreedPace: [{ for: "", pace: 800 }], wishedPace: [{ for: "", pace: "N/A" }], customerContacts: [{ name: "Anan", email: "anan@thaioil.co" }],
  wiStatus: "Uploaded", moStatus: "Received", financeDocs: ["MO signed", "PO"], financeRemark: "PO to follow", invoicingType: "Hourly",
  rateProfile: "A1", riskAnalysis: "Yes: 1 audit per shift per day",
  customerRates: [{ label: "Inspector", amount: 210, currency: "THB", unit: "hour" }], pieceRates: [],
  managementFee: "Standard", transport: "N/A", invoiceTiming: "", notes: [{ body: "Invoice after the audit", createdAt: "2026-02-03T09:00:00Z", createdBy: "Nok" }],
  periods: [
    { suffix: "AA", month: "2026-01-01", startsOn: "2026-01-05", endsOn: "2026-01-31", plan: "continue" },
    { suffix: "AB", month: "2026-02-01", startsOn: "2026-02-01", endsOn: null, plan: "continue" },
  ],
};
const CTX = (o = {}) => ({
  register: [], suffixes: [], history: [], hosts: ["Rayong", "Map Ta Phut"], engineers: [{ id: "e1", label: "KOMSAN S." }, { id: "e2", label: "NOK P." }],
  notesOf: () => [], moneyOf: () => ({ customerRates: [], pieceRates: [], managementFee: "", transport: "" }), have: HAVE, today: "2026-12-10", ...o,
});
async function sheetOf(missions, have = ALL) {
  const { workbook } = await W.buildWorkbook(ExcelJS, { missions, have, generated: "x" });
  const buf = await workbook.xlsx.writeBuffer();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  return I.readSheet(wb);
}
const planOf = async (missions, ctx, have) => I.buildPlan((await sheetOf(missions, have)).rows, ctx || CTX());
/* a sheet written by hand, like the admins' own: a group heading row above the column names */
async function handSheet(rows, { twoRow = false } = {}) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Mission list");
  const head = ["Month", "Mission No. (Last year)", "Mission No. (Current year) (with suffix)", "Customer Name", "Host / Location", "Start date", "Finish date", "Mission status", "Mission status", "Customer Code"];
  if (twoRow) { ws.addRow(["", "", "", "", "", "", "", "Mission status", "Mission status", ""]); ws.addRow(["Month", "Mission No. (Last year)", "Mission No. (Current year)", "Customer Name", "Host / Location", "Start date", "Finish date", "Status", "Able to close (if non-continue)", "Customer Code"]); }
  else ws.addRow(["Month", "Mission No. (Last year)", "Mission No. (Current year)", "Customer Name", "Host / Location", "Start date", "Finish date", "Mission status (Status)", "Mission status (Able to close (if non-continue))", "Customer Code"]);
  rows.forEach((r) => ws.addRow(r));
  const buf = await wb.xlsx.writeBuffer();
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(buf);
  return I.readSheet(back);
}

test("a sheet from Workbook export is read: its header row, its columns, one record per row", async () => {
  const s = await sheetOf([MISSION]);
  assert.equal(s.problem, "");
  assert.equal(s.header.sheet, "Missions");
  assert.equal(s.rows.length, 2);
  assert.ok(["month", "lastYear", "number", "customerCode", "customerRates", "remark"].every((k) => s.matched.includes(k)));
  assert.equal(s.rows[0].cells.number, "BANGN.26.0007.AA");
});

test("the round trip: a mission exported and imported into an empty app comes back with its job, admin, money and suffixes", async () => {
  const plan = await planOf([MISSION]);
  assert.equal(plan.counts.create, 1);
  const m = plan.missions[0];
  assert.equal(m.number, "BANGN.26.0007");
  assert.equal(m.kind, "create");
  assert.deepEqual(m.register, { customer: "Thai Oil", host: "Rayong", engineerId: "e1", openedOn: "2026-01-05" });
  assert.equal(m.details.customerCode, "123456");
  assert.deepEqual(m.details.parts, [{ no: "P-1", name: "Housing", note: "Waiting for material" }, { no: "P-2", name: "Cover", note: "" }]);
  assert.deepEqual(m.details.breakpoint, { qty: 99554, unit: "Pcs.", tbc: false });
  assert.deepEqual(m.details.agreedPace, [{ for: "", pace: 800 }]);
  assert.deepEqual(m.details.customerContacts, [{ name: "Anan", email: "anan@thaioil.co" }]);
  assert.equal(m.details.wiStatus, "Uploaded");
  assert.equal(m.details.system, "Engine");
  assert.deepEqual(m.admin, { dataEntry: "IN USED", moStatus: "Received", invoicingType: "Hourly", rateProfile: "A1", riskAnalysis: "Yes: 1 audit per shift per day", financeDocs: ["MO signed", "PO"], financeRemark: "PO to follow" });
  assert.deepEqual(m.money.customerRates, [{ label: "Inspector", amount: 210, currency: "THB", unit: "hour" }]);
  assert.deepEqual(m.fees, { managementFee: "Standard", transport: "N/A" });
  assert.match(m.note, /^Workbook remark: .*Invoice after the audit/s);
  assert.equal(m.previous, "BANGN.25.0113");
  assert.deepEqual(m.periods.map((p) => [p.suffix, p.month, p.startsOn, p.endsOn, p.plan]), [
    ["AA", "2026-01-01", "2026-01-05", "2026-01-31", "continue"],
    ["AB", "2026-02-01", "2026-02-01", null, "continue"],
  ]);
  assert.equal(plan.counts.periods, 2);
});

test("a mission already in the app is only filled: nothing it already has is overwritten, and a second run adds nothing", async () => {
  const have = { id: "r1", number: "BANGN.26.0007", customer: "Thai Oil Co.", host: "Map Ta Phut", hosts: [], engineerId: null, openedOn: "2026-01-02", status: "open",
    customerCode: "654321", prescriber: "", description: "", parts: [], system: "Hull", subSystem: "", missionType: "", operation: "", breakpoint: { qty: null, unit: "", tbc: false },
    agreedPace: [], wishedPace: [], customerContacts: [], wiStatus: "Waiting", dataEntry: "UNUSED", moStatus: "", financeDocs: [], financeRemark: "", invoicingType: "", rateProfile: "", riskAnalysis: "" };
  const plan = await planOf([MISSION], CTX({ register: [have], history: [{ newNumber: "BANGN.26.0007" }] }));
  const m = plan.missions[0];
  assert.equal(m.kind, "fill");
  assert.deepEqual(m.register, { engineerId: "e1" }, "the customer, host and start date the app has stay");
  assert.equal("customerCode" in m.details, false, "a customer code the app has is kept");
  assert.equal("system" in m.details, false);
  assert.equal(m.details.prescriber, "Thai Oil QA", "an empty field is filled");
  assert.equal("wiStatus" in m.details, false, "the Work Instruction status the app holds is kept");
  assert.equal("dataEntry" in m.admin, false);
  assert.equal(m.admin.moStatus, "Received");
  assert.equal(m.previous, "", "last year's number is already recorded");
  // the second run: everything is there now
  const filled = { ...have, ...m.register, ...m.details, ...m.admin };
  const again = await planOf([MISSION], CTX({ register: [filled], history: [{ newNumber: "BANGN.26.0007" }], suffixes: m.periods.map((p) => ({ number: "BANGN.26.0007", ...p })),
    notesOf: () => [m.note], moneyOf: () => ({ customerRates: m.money.customerRates, pieceRates: [], managementFee: m.fees.managementFee, transport: m.fees.transport }) }));
  assert.equal(again.missions[0].kind, "same", "a second run adds nothing");
  assert.equal(again.counts.same, 1);
});

test("a mission with a finish date comes in Closed with its last suffix ended on it", async () => {
  const done = { ...MISSION, number: "BANGN.26.0009", previousNumber: "", status: "closed", closedOn: "2026-02-20", notes: [] };
  const m = (await planOf([done])).missions[0];
  assert.equal(m.closed, true);
  assert.deepEqual(m.register.status, "closed");
  assert.equal(m.register.closedOn, "2026-02-20");
  assert.deepEqual(m.periods.map((p) => [p.suffix, p.endsOn, p.plan]), [["AA", "2026-01-31", "continue"], ["AB", "2026-02-20", "close"]]);
});

test("a skipped month and two suffixes in one month are warned about, and the later one starts the day after", async () => {
  const rows = [
    [new Date("2026-01-01T00:00:00Z"), "", "BANGN.26.0011.AA", "Cust", "Rayong", new Date("2026-01-05T00:00:00Z"), "", "Running", "Continue", "123456"],
    [new Date("2026-03-01T00:00:00Z"), "", "BANGN.26.0011.AB", "Cust", "Rayong", "", "", "Running", "Continue", ""],
    [new Date("2026-03-01T00:00:00Z"), "", "BANGN.26.0011.AC", "Cust", "Rayong", "", "", "Running", "Continue", ""],
  ];
  const plan = I.buildPlan((await handSheet(rows)).rows, CTX({ have: { ...HAVE, details: true } }));
  assert.deepEqual(plan.warnings.skippedMonths, [{ number: "BANGN.26.0011", from: "2026-01-01", to: "2026-03-01" }]);
  assert.deepEqual(plan.warnings.sameMonth, [{ number: "BANGN.26.0011", count: 1 }]);
  const p = plan.missions[0].periods;
  assert.deepEqual(p.map((x) => [x.suffix, x.startsOn, x.endsOn]), [["AA", "2026-01-05", "2026-02-28"], ["AB", "2026-03-01", "2026-03-01"], ["AC", "2026-03-02", null]]);
});

test("the admins' own layout is read too: the first words of a two-line heading and the yearly number with the suffix", async () => {
  const rows = [[new Date("2026-02-01T00:00:00Z"), "BANGN.25.0001", "BANGN.26.0003.AB", "Cust", "Rayong", "", "", "Running", "Non-continue", "123456"]];
  for (const twoRow of [false, true]) {
    const s = await handSheet(rows, { twoRow });
    assert.equal(s.problem, "");
    const m = I.buildPlan(s.rows, CTX()).missions[0];
    assert.equal(m.number, "BANGN.26.0003");
    assert.equal(m.periods[0].suffix, "AB");
    assert.equal(m.periods[0].plan, "close", "Non-continue means Close at month end");
    assert.equal(m.previous, "BANGN.25.0001");
  }
});

test("what cannot be used is listed, not guessed: a row with no number, a temporary number, an unknown host and Trigo name, an unreadable value", async () => {
  const rows = [
    [new Date("2026-02-01T00:00:00Z"), "", "", "Cust", "Rayong", "", "", "", "", ""],
    [new Date("2026-02-01T00:00:00Z"), "", "BANGN.26.TMP001", "Cust", "Rayong", "", "", "", "", ""],
    [new Date("2026-02-01T00:00:00Z"), "", "BANGN.26.0004.AA", "Cust", "Nowhere Plant", "", "", "", "", "12345"],
  ];
  const plan = I.buildPlan((await handSheet(rows)).rows, CTX());
  assert.equal(plan.bad.length, 2);
  assert.match(plan.bad[1].message, /temporary number is left out/);
  assert.deepEqual(plan.unmatched.hosts, { "Nowhere Plant": 1 });
  assert.equal(plan.missions[0].register.host, "Nowhere Plant", "an unmatched host is kept as typed");
  assert.equal("customerCode" in plan.missions[0].details, false);
  assert.ok(plan.problems.some((p) => p.field === "customerCode" && /6 digits/.test(p.message)));
});

test("the dropped columns are never read, and a column the role cannot save is left out and said so", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Mission list");
  ws.addRow(["Mission No. (Last year)", "Mission No. (Current year)", "Customer Name", "Defect category", "MO/PO/QT (Type)", "PO Number", "Rate for Customer (rate/hour)", "Management Fee / Day", "Customer Code"]);
  ws.addRow(["", "BANGN.26.0021.AA", "Cust", "Burr", "MO", "4500012345", "Inspector: 100 THB/hour", "Standard", "123456"]);
  const buf = await wb.xlsx.writeBuffer();
  const back = new ExcelJS.Workbook(); await back.xlsx.load(buf);
  const sheet = I.readSheet(back);
  assert.ok(!sheet.matched.includes("defect") && !Object.values(sheet.rows[0].cells).some((v) => ["Burr", "MO", "4500012345"].includes(v)), "K, W and AO are not read");
  const plan = I.buildPlan(sheet.rows, CTX({ have: { details: true, admin: true, suffix: true, rates: false, fees: false, history: true } }));
  assert.deepEqual(plan.missions[0].money, {});
  assert.deepEqual(plan.missions[0].fees, {});
  assert.equal(plan.skippedByRights.rates, true);
  assert.equal(plan.skippedByRights.fees, true);
});

test("a sheet with no mission number column is refused with a plain message", async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Other").addRow(["Name", "Phone"]);
  const buf = await wb.xlsx.writeBuffer();
  const back = new ExcelJS.Workbook(); await back.xlsx.load(buf);
  const s = I.readSheet(back);
  assert.equal(s.rows.length, 0);
  assert.match(s.problem, /no column called Mission No\./);
});

test("month cells in the usual spellings", () => {
  for (const [raw, want] of [[new Date("2026-02-17T00:00:00Z"), "2026-02-01"], ["2026-02", "2026-02-01"], ["Feb-26", "2026-02-01"], ["Feb 2026", "2026-02-01"], ["February", "2026-02-01"], [46054, "2026-02-01"], ["??", ""], ["", ""]]) {
    assert.equal(I.parseMonth(raw, 2026), want, String(raw));
  }
});

test("documents sent to finance: the ticks are found, a leftover becomes the remark", () => {
  assert.deepEqual(I.parseFinance("1. MO (signed)"), { docs: ["MO signed"], remark: "" });
  assert.deepEqual(I.parseFinance("MO, PO"), { docs: ["MO signed", "PO"], remark: "" });
  assert.deepEqual(I.parseFinance("Waiting for customer"), { docs: [], remark: "Waiting for customer" });
  assert.equal(I.parseFinance("QT; cost estimate").docs.join(","), "QT,Cost estimate");
  assert.deepEqual(I.parseFinance("MO signed, PO — PO to follow"), { docs: ["MO signed", "PO"], remark: "PO to follow" }, "what Workbook export writes");
});

test("once Settings → Sites has sites, a number whose site is not on the list is skipped and says so", async () => {
  const MN = require("../mission-number.js");
  const other = { ...MISSION, number: "ZZZZZ.26.0001", previousNumber: "", periods: [] };
  MN.setSites(["BANGN"]);
  try {
    const plan = await planOf([MISSION, other]);
    assert.deepEqual(plan.missions.map((m) => m.number), ["BANGN.26.0007"]);
    const bad = plan.bad.filter((b) => /ZZZZZ/.test(b.message));
    assert.ok(bad.length >= 1);
    assert.match(bad[0].message, /site ZZZZZ is not in Settings → Sites/);
  } finally { MN.setSites([]); }
});

test("a Trigo name that matches no engineer is kept as typed in the mission's note, and listed", async () => {
  const m = { ...MISSION, number: "BANGN.26.0041", previousNumber: "", engineer: "PHADA", notes: [] };
  const plan = await planOf([m]);
  assert.equal(plan.missions[0].register.engineerId, undefined, "no engineer is linked");
  assert.deepEqual(Object.keys(plan.unmatched.engineers), ["PHADA"], "and it is flagged in the preview");
  assert.match(plan.missions[0].note, /Trigo responsible \(workbook\): PHADA/);
  const hit = (await planOf([{ ...m, engineer: "KOMSAN" }])).missions[0];
  assert.equal(hit.register.engineerId, "e1");
  assert.doesNotMatch(hit.note || "", /Trigo responsible/);
});

const HAVE_ROW = { id: "r1", boardId: "b1", shift: "day", number: "BANGN.26.0007", customer: "Thai Oil Co.", host: "Map Ta Phut", hosts: [], engineerId: "e2", openedOn: "2026-01-02", status: "open",
  customerCode: "654321", prescriber: "Old QA", description: "Keep me", parts: [], system: "Hull", subSystem: "", missionType: "", operation: "", breakpoint: { qty: null, unit: "", tbc: false },
  agreedPace: [], wishedPace: [], customerContacts: [], wiStatus: "Waiting", dataEntry: "UNUSED", moStatus: "", financeDocs: [], financeRemark: "", invoicingType: "", rateProfile: "", riskAnalysis: "" };

test("update mode writes a different value over the app's and lists each change as old -> new; an empty cell erases nothing; fill mode still leaves them", async () => {
  const fill = (await planOf([MISSION], CTX({ register: [HAVE_ROW], history: [{ newNumber: "BANGN.26.0007" }] }))).missions[0];
  assert.deepEqual(fill.changes, [], "fill mode lists no change");
  assert.equal("customerCode" in fill.details, false);
  const NOTE_BLANK = { ...MISSION, description: "" };
  const plan = await planOf([NOTE_BLANK], CTX({ mode: "update", register: [HAVE_ROW], history: [{ newNumber: "BANGN.26.0007" }] }));
  const m = plan.missions[0];
  assert.equal(m.kind, "fill");
  assert.equal(m.register.customer, "Thai Oil");
  assert.equal(m.details.customerCode, "123456");
  assert.equal(m.details.system, "Engine");
  assert.equal(m.details.prescriber, "Thai Oil QA");
  assert.equal(m.admin.dataEntry, "IN USED");
  assert.equal(m.details.wiStatus, "Uploaded");
  const by = Object.fromEntries(m.changes.map((c) => [c.field, [c.from, c.to]]));
  assert.deepEqual(by.customerCode, ["654321", "123456"]);
  assert.deepEqual(by.customer, ["Thai Oil Co.", "Thai Oil"]);
  assert.deepEqual(by.engineerId, ["NOK P.", "KOMSAN S."], "an engineer is shown by name");
  assert.equal("description" in m.details, false, "an empty cell never erases what the app has");
  assert.equal(plan.counts.changed, 1);
  assert.ok(plan.counts.changes >= 6);
  // the second run: nothing differs any more
  const filled = { ...HAVE_ROW, ...m.register, ...m.details, ...m.admin };
  const again = await planOf([NOTE_BLANK], CTX({ mode: "update", register: [filled], history: [{ newNumber: "BANGN.26.0007" }], suffixes: m.periods.map((p) => ({ number: "BANGN.26.0007", ...p })),
    notesOf: () => [m.note], moneyOf: () => ({ customerRates: m.money.customerRates, pieceRates: [], managementFee: m.fees.managementFee, transport: m.fees.transport }) }));
  assert.equal(again.missions[0].changes.length, 0, "an unchanged file lists no change");
  assert.equal(again.missions[0].kind, "same");
});

test("a mission that is on another board comes in as a copy on the chosen board when asked, with the file's values filling what the app lacks", async () => {
  const onA = { ...HAVE_ROW };
  const off = (await planOf([MISSION], CTX({ register: [onA], boardId: "b2", shift: "day", history: [{ newNumber: "BANGN.26.0007" }] }))).missions[0];
  assert.equal(off.kind, "fill", "without the option it is only filled, as before");
  const plan = await planOf([MISSION], CTX({ register: [onA], boardId: "b2", shift: "day", copyToBoard: true, history: [{ newNumber: "BANGN.26.0007" }], suffixes: [{ number: "BANGN.26.0007", suffix: "AA", month: "2026-01-01", startsOn: "2026-01-05", endsOn: null, plan: "continue" }] }));
  const m = plan.missions[0];
  assert.equal(m.kind, "create");
  assert.equal(m.copy, true);
  assert.equal(plan.counts.copies, 1);
  assert.equal(m.register.customer, "Thai Oil", "the new row takes the file's own plain fields");
  assert.equal("customerCode" in m.details, false, "once-per-mission values the app has are kept (fill mode)");
  assert.deepEqual(m.periods, [], "the suffixes are the mission's, not copied");
  // already there on the chosen board: not a copy
  const here = (await planOf([MISSION], CTX({ register: [onA], boardId: "b1", shift: "day", copyToBoard: true, history: [{ newNumber: "BANGN.26.0007" }] }))).missions[0];
  assert.equal(here.kind === "create", false);
  assert.equal(here.copy, false);
});
