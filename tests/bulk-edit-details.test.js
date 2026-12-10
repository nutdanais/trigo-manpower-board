// node --test tests/*.test.js
// Bulk edit on the Missions tab, the job details columns (migration-2026-12-09): cells to values and back, the lists they
// are checked against, "once per mission", and the template round trip. Pure logic, no database. Fixtures are invented.
const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("../vendor/exceljs.min.js");
const B = require("../bulk-edit.js");

const BOARDS = [{ id: "b1", name: "Board One" }];
const LISTS = {
  system: ["Engine", "Brakes"],
  subsystem: [{ parent: "Engine", value: "Cylinder head" }, { parent: "Brakes", value: "Disc" }],
  mission_type: ["INSPECTION - corrective sorting & basic rework / containment", "INSPECTION - final audit"],
  operation: ["Sort", "Rework", "Sort & Rework", "Other"],
};
const reg = (over = {}) => ({ id: "r1", boardId: "b1", number: "BANGN.26.0007", shift: "day", customer: "Cust A", host: "Host A", engineerId: null,
  startTime: "08:00", endTime: "17:00", openedOn: "2026-01-05", status: "open", closedOn: "", customerCode: "", prescriber: "", description: "", parts: [],
  system: "", subSystem: "", missionType: "", operation: "", breakpoint: { qty: null, unit: "", tbc: false }, agreedPace: [], wishedPace: [],
  customerContacts: [], wiStatus: "Waiting", ...over });
const ctx = (register = [reg()], over = {}) => ({ register, boards: BOARDS, hosts: ["Host A"], engineers: [], canReopen: true, canRenumber: true,
  previousNumber: () => "", details: true, lists: LISTS, ...over });
const HEAD = ["Board", "Mission number", "Shift"];
const plan = (header, rows, c = ctx()) => B.planMissions(B.readTable([[...HEAD, ...header], ...rows.map((r) => ["Board One", "BANGN.26.0007", "Day", ...r])], B.missionColumns(true), { key: "number", keyLabel: "Mission number" }), c);

test("the details columns are only in the file when the database has them", () => {
  assert.equal(B.missionColumns(false), B.MISSION_COLUMNS);
  const keys = B.missionColumns(true).map((c) => c.key);
  for (const k of ["customerCode", "prescriber", "parts", "description", "system", "subSystem", "missionType", "operation", "breakpoint", "agreedPace", "wishedPace", "customerContacts", "wiStatus"]) assert.ok(keys.includes(k), k);
  for (const dropped of ["defectCategory", "wiRev", "moPoQtType", "poStatus", "poNumber"]) assert.ok(!keys.includes(dropped), dropped + " was dropped by the team");
});

test("part numbers: 'number | name | note', one per line; a line with no bar is a number then a name", () => {
  assert.deepEqual(B.parseParts("73210-0K010 | Buckle assembly\n82111-0K020 | Cable | long one").value,
    [{ no: "73210-0K010", name: "Buckle assembly", note: "" }, { no: "82111-0K020", name: "Cable", note: "long one" }]);
  assert.deepEqual(B.parseParts("A-1 Seat belt; B-2").value, [{ no: "A-1", name: "Seat belt", note: "" }, { no: "B-2", name: "", note: "" }]);
  assert.equal(B.partsText(B.parseParts("A-1 | Seat belt | n").value), "A-1 | Seat belt | n");
  assert.equal(B.partsText([{ no: "A-1", name: "", note: "" }]), "A-1");
});

test("paces: pieces per hour, N/A, or 'Part: pace'", () => {
  assert.deepEqual(B.parsePace("300", "Agreed pace").value, [{ for: "", pace: 300 }]);
  assert.deepEqual(B.parsePace("1,200 pcs/hr", "Agreed pace").value, [{ for: "", pace: 1200 }]);
  assert.deepEqual(B.parsePace("A-1: 250\nB-2: N/A", "Agreed pace").value, [{ for: "A-1", pace: 250 }, { for: "B-2", pace: "N/A" }]);
  assert.match(B.parsePace("fast", "Wished pace").error, /Wished pace: "fast" is not a number/);
  assert.equal(B.paceText([{ for: "A-1", pace: 250 }, { for: "", pace: "N/A" }]), "A-1: 250\nN/A");
});

test("breakpoint, contacts and Work Instruction", () => {
  assert.deepEqual(B.parseBreakpoint("5,000 pcs").value, { qty: 5000, unit: "pcs", tbc: false });
  assert.deepEqual(B.parseBreakpoint("tbc").value, { qty: null, unit: "", tbc: true });
  assert.deepEqual(B.parseBreakpoint("").value, { qty: null, unit: "", tbc: false });
  assert.ok(B.parseBreakpoint("lots").error);
  assert.equal(B.breakpointText({ qty: 5000, unit: "pcs", tbc: false }), "5000 pcs");
  assert.equal(B.breakpointText({ qty: null, unit: "", tbc: true }), "TBC");
  assert.deepEqual(B.parseContacts("Somsak P. <somsak@example.com>\nnat@example.com\nJust A Name").value,
    [{ name: "Somsak P.", email: "somsak@example.com" }, { name: "", email: "nat@example.com" }, { name: "Just A Name", email: "" }]);
  assert.match(B.parseContacts("Bad <not-an-email>").error, /is not an email/);
  assert.equal(B.parseWiStatus("Received").value, "Uploaded", "the workbook's old word");
  assert.equal(B.parseWiStatus("n/a").value, "N/A");
  assert.equal(B.parseWiStatus("").value, null, "an empty cell leaves it");
  assert.match(B.parseWiStatus("maybe").error, /must be Uploaded, Waiting or N\/A/);
});

test("a row with details is an update showing each change, and again it is the same", () => {
  const p = plan(["Customer code", "System", "Sub-system", "Type of operation", "Work Instruction"], [["100234", "Engine", "Cylinder head", "Sort", "Uploaded"]]);
  assert.deepEqual(p.fatal, []);
  assert.equal(p.rows[0].kind, "update", JSON.stringify(p.rows[0].errors));
  assert.deepEqual(p.rows[0].patch.details, { customerCode: "100234", system: "Engine", subSystem: "Cylinder head", operation: "Sort", wiStatus: "Uploaded" });
  assert.deepEqual(p.rows[0].changes.map((c) => c.label), ["Customer code", "System", "Sub-system", "Type of operation", "Work Instruction"]);
  const done = reg({ customerCode: "100234", system: "Engine", subSystem: "Cylinder head", operation: "Sort", wiStatus: "Uploaded" });
  const again = plan(["Customer code", "System", "Sub-system", "Type of operation", "Work Instruction"], [["100234", "engine", "cylinder head", "sort", "uploaded"]], ctx([done]));
  assert.equal(again.rows[0].kind, "same", "letters of case are not a change");
});

test("a value must be in the lists, a sub-system in its system, and a bad code is refused", () => {
  const p = plan(["System", "Sub-system"], [["Hydraulics", ""]]);
  assert.match(p.rows[0].errors[0], /System "Hydraulics" is not in the list/);
  const q = plan(["System", "Sub-system"], [["Engine", "Disc"]]);
  assert.match(q.rows[0].errors[0], /Sub-system "Disc" is not in the list for Engine/);
  const r = plan(["Customer code"], [["12345"]]);
  assert.match(r.rows[0].errors[0], /6 digits, P and 9 digits, or TH and 6 digits/);
  assert.equal(plan(["Customer code"], [["p000012345"]]).rows[0].kind, "update", "a capital P is added");
});

test("what a mission already has is never refused, even if the list no longer offers it", () => {
  const old = reg({ system: "Hydraulics", wiStatus: "Waiting" });
  const p = plan(["System", "Prescriber"], [["Hydraulics", "Nat"]], ctx([old]));
  assert.deepEqual(p.rows[0].errors, []);
  assert.deepEqual(p.rows[0].patch.details, { prescriber: "Nat" });
});

test("details are once per mission: two rows of one mission must agree", () => {
  const day = reg(), night = reg({ id: "r2", shift: "night" });
  const rows = [["Board One", "BANGN.26.0007", "Day", "Engine"], ["Board One", "BANGN.26.0007", "Night", "Brakes"]];
  const p = B.planMissions(B.readTable([[...HEAD, "System"], ...rows], B.missionColumns(true), { key: "number" }), ctx([day, night]));
  assert.equal(p.rows[1].kind, "error");
  assert.match(p.rows[1].errors[0], /Row 2 gives BANGN\.26\.0007 other job details/);
  const same = B.planMissions(B.readTable([[...HEAD, "System"], rows[0], ["Board One", "BANGN.26.0007", "Night", "Engine"]], B.missionColumns(true), { key: "number" }), ctx([day, night]));
  assert.deepEqual(same.rows.map((r) => r.kind), ["update", "update"]);
});

test("a database without the details ignores nothing it does not know: the columns are not read", () => {
  const p = B.planMissions(B.readTable([[...HEAD, "System"], ["Board One", "BANGN.26.0007", "Day", "Engine"]], B.missionColumns(false), { key: "number" }), ctx([reg()], { details: false }));
  assert.equal(p.rows.length, 1);
  assert.ok(!p.cols.has("system"), "System is not a column there");
});

test("a new mission can carry its details", () => {
  const p = B.planMissions(B.readTable([[...HEAD, "Customer", "Host", "System", "Part numbers"], ["Board One", "BANGN.26.0099", "Day", "Cust Z", "Host A", "Brakes", "P-1 | Pad"]], B.missionColumns(true), { key: "number" }), ctx([]));
  assert.equal(p.rows[0].kind, "create", JSON.stringify(p.rows[0].errors));
  assert.deepEqual(p.rows[0].create.details, { system: "Brakes", parts: [{ no: "P-1", name: "Pad", note: "" }] });
});

test("the Excel template carries the columns, the dropdown lists, and reads back as no change", async () => {
  const r = reg({ customerCode: "100234", parts: [{ no: "A-1", name: "Buckle", note: "" }], agreedPace: [{ for: "A-1", pace: 250 }], breakpoint: { qty: 5000, unit: "pcs", tbc: false },
    customerContacts: [{ name: "Som", email: "s@example.com" }], system: "Engine", subSystem: "Cylinder head", operation: "Rework", wiStatus: "N/A", description: "Line 1\nLine 2" });
  const c = ctx([r]);
  const wb = await B.buildTemplateWorkbook(ExcelJS, "missions", c);
  const buf = await wb.xlsx.writeBuffer();
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(buf);
  const heads = wb2.getWorksheet("Missions").getRow(1).values.filter(Boolean);
  assert.ok(heads.includes("Part numbers") && heads.includes("Work Instruction") && heads.includes("Customer contact"));
  const lists = wb2.getWorksheet("Lists").getRow(1).values.filter(Boolean);
  assert.ok(lists.includes("System") && lists.includes("Type of operation"), "dropdown lists");
  const p = B.planMissions(B.readTable(B.rowsFromWorkbook(wb2, "missions"), B.missionColumns(true), { key: "number" }), c);
  assert.deepEqual(p.fatal, []);
  assert.deepEqual(p.rows.map((x) => [x.kind, x.errors]), [["same", []]], JSON.stringify(p.rows[0]));
});
