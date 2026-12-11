// node --test tests/*.test.js
// Bulk edit → Add new / Change existing (design/bulk-import-export-options.html, Direction 3): the blank template's
// columns, temporary numbers for missions with no Etraq number yet, the two modes and the file with problems marked.
const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("../vendor/exceljs.min.js");
const B = require("../bulk-edit.js");
require("../mission-number.js");

const CTX = {
  register: [{ id: "r1", boardId: "b1", number: "RYGTH.26.0050", shift: "day", customer: "A", host: "H1", status: "open" }],
  boards: [{ id: "b1", name: "Rayong" }], hosts: ["H1", "H2"], engineers: [],
  knownNumbers: ["RYGTH.26.0050", "RYGTH.26.TMP003"], today: "2026-12-11",
};
const COLS = B.newColumns("missions", {});
const row = (o) => COLS.map((c) => o[c.key] || "");
function plan(rows, mode = "add", pending = ["hnew"]) {
  let t = B.readTable([COLS.map((c) => c.label), ...rows.map(row)], COLS, { key: "number", keyLabel: "Mission number" });
  if (mode === "add") t = B.prepareNewMissions(t, CTX);
  const p = B.planMissions(t, { ...CTX, hosts: [...CTX.hosts, "Hnew"] });
  return { table: t, plan: B.applyMode(p, mode, { pendingHosts: new Set(pending) }) };
}

test("the blank templates leave out what only an existing row has", () => {
  const emp = B.newColumns("employees").map((c) => c.key);
  assert.ok(!emp.includes("id") && !emp.includes("status") && !emp.includes("addedOn"));
  assert.ok(!B.newColumns("hosts").some((c) => c.key === "status"));
  const mis = COLS.map((c) => c.key);
  assert.deepEqual(mis.slice(0, 6), ["board", "etraq", "number", "site", "sameAs", "shift"]);
  for (const k of ["id", "status", "closedOn", "lastYear", "newNumber"]) assert.ok(!mis.includes(k), k);
  assert.deepEqual(B.REQUIRED_NEW.missions, ["board", "etraq", "shift", "customer", "host"]);
});

test("Not in Etraq yet gets the next temporary number, and Same mission as row shares it", () => {
  const { plan: p } = plan([
    { board: "Rayong", etraq: B.ETRAQ_NOT_YET, site: "RYGTH", shift: "Day", customer: "B", host: "H2" },
    { board: "Rayong", etraq: B.ETRAQ_NOT_YET, sameAs: "2", shift: "Night", customer: "B", host: "H2" },
    { board: "Rayong", etraq: B.ETRAQ_NOT_YET, site: "RYGTH", shift: "Day", customer: "C", host: "H1" },
  ]);
  assert.deepEqual(p.rows.map((r) => [r.kind, r.create && r.create.number, r.create && r.create.shift, !!r.tempNumber]),
    [["create", "RYGTH.26.TMP004", "day", true], ["create", "RYGTH.26.TMP004", "night", true], ["create", "RYGTH.26.TMP005", "day", true]]);
  assert.equal(p.rows[1].sameAs, 2);
});

test("a typed temporary number, a missing site and a bad Same-as are refused with the reason", () => {
  const { plan: p } = plan([
    { board: "Rayong", etraq: B.ETRAQ_HAVE, number: "RYGTH.26.TMP009", shift: "Day", customer: "B", host: "H2" },
    { board: "Rayong", etraq: B.ETRAQ_NOT_YET, shift: "Day", customer: "B", host: "H2" },
    { board: "Rayong", etraq: B.ETRAQ_NOT_YET, sameAs: "9", shift: "Night", customer: "B", host: "H2" },
    { board: "Rayong", etraq: B.ETRAQ_HAVE, shift: "Day", customer: "B", host: "H2" },
  ]);
  assert.deepEqual(p.rows.map((r) => r.kind), ["error", "error", "error", "error"]);
  assert.match(p.rows[0].errors.join(), /is a temporary number/);
  assert.match(p.rows[1].errors.join(), /Site code/);
  assert.match(p.rows[2].errors.join(), /not the number of another row/);
  assert.match(p.rows[3].errors.join(), /Mission number is empty/);
});

test("Add new: a row the app has is left alone, a host not in the list waits; Change existing: a new row is Not found", () => {
  const rows = [
    { board: "Rayong", etraq: B.ETRAQ_HAVE, number: "RYGTH.26.0050", shift: "Day", customer: "changed", host: "H1" },
    { board: "Rayong", etraq: B.ETRAQ_HAVE, number: "RYGTH.26.0101", shift: "Day", customer: "C", host: "Hnew" },
    { board: "Rayong", etraq: B.ETRAQ_HAVE, number: "RYGTH.26.0102", shift: "Day", customer: "C", host: "H1" },
  ];
  const add = plan(rows).plan;
  assert.deepEqual(add.rows.map((r) => r.kind), ["exists", "waithost", "create"]);
  assert.deepEqual([add.counts.create, add.counts.exists, add.counts.waithost, add.mode], [1, 1, 1, "add"]);
  const chg = plan(rows, "change").plan;
  assert.deepEqual(chg.rows.map((r) => r.kind), ["update", "notfound", "notfound"]);
});

test("Add new people: someone already in the app is left alone even with a blank cell that Change would refuse", () => {
  const cols = B.newColumns("employees");
  const t = B.readTable([["Thai name *", "Contract type *", "Board *", "Service area"], ["Malee Sukjai", "On-call", "LCB Port", ""], ["New Person", "Permanent", "LCB Port", "FTM"]], cols);
  const ctx = { employees: [{ id: "e2", name: "Malee Sukjai", contract: "oncall", areaId: "a2", boardId: "b1", active: true }], areas: [{ id: "a2", name: "FTM" }], boards: [{ id: "b1", name: "LCB Port" }], positions: {} };
  const p = B.planEmployees(t, ctx);
  assert.equal(p.rows[0].kind, "error", "Change existing would refuse the blank Service area");
  assert.deepEqual(B.applyMode(p, "add").rows.map((r) => r.kind), ["exists", "create"]);
});

test("the file with problems marked: a Problem column, tinted rows, and the marks gone once fixed", async () => {
  const { table, plan: p } = plan([
    { board: "Rayong", etraq: B.ETRAQ_HAVE, number: "RYGTH.26.0101", shift: "", customer: "C", host: "H1" },
    { board: "Rayong", etraq: B.ETRAQ_HAVE, number: "RYGTH.26.0102", shift: "Day", customer: "C", host: "H1" },
  ]);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Missions");
  ws.addRow(COLS.map((c) => c.label));
  ws.addRow(row({ board: "Rayong", etraq: B.ETRAQ_HAVE, number: "RYGTH.26.0101", customer: "C", host: "H1" }));
  ws.addRow(row({ board: "Rayong", etraq: B.ETRAQ_HAVE, number: "RYGTH.26.0102", shift: "Day", customer: "C", host: "H1" }));
  assert.equal(B.markProblems(wb, "missions", table, p), 1);
  const pc = COLS.length + 1;
  assert.equal(ws.getCell(1, pc).value, "Problem");
  assert.match(ws.getCell(2, pc).value, /Shift is empty/);
  assert.equal(ws.getCell(3, pc).value, null);
  assert.equal(ws.getCell(2, 1).fill.fgColor.argb, "FFFDECEA");
  // read back, the Problem column is not a column the app complains about
  const again = B.readTable([[...COLS.map((c) => c.label), "Problem"]], COLS, { key: "number" });
  assert.deepEqual(again.ignored, []);
  // fixed and marked again: the mark and the tint go
  const fixed = plan([{ board: "Rayong", etraq: B.ETRAQ_HAVE, number: "RYGTH.26.0101", shift: "Day", customer: "C", host: "H1" }, { board: "Rayong", etraq: B.ETRAQ_HAVE, number: "RYGTH.26.0102", shift: "Day", customer: "C", host: "H1" }]);
  assert.equal(B.markProblems(wb, "missions", fixed.table, fixed.plan), 0);
  assert.equal(ws.getCell(1, pc).value, "Problem", "the same column is reused");
  assert.equal(ws.getCell(2, pc).value, null);
  assert.equal(ws.getCell(2, 1).fill.pattern, "none");
});

test("the blank mission template: required headers starred, the Etraq dropdown, no rows, a Read me with examples", async () => {
  const wb = await B.buildTemplateWorkbook(ExcelJS, "missions", { ...CTX, register: [], blank: true, sites: ["RYGTH"] });
  const ws = wb.getWorksheet("Missions");
  const head = ws.getRow(1).values.slice(1);
  assert.deepEqual(head.slice(0, 3), ["Board *", "Etraq number? *", "Mission number"]);
  assert.equal(ws.getCell(2, 3).value, null);
  assert.equal(ws.getCell(2, 2).dataValidation.type, "list");
  const lists = []; wb.getWorksheet("Lists").eachRow((r) => r.eachCell((c) => lists.push(c.value)));
  assert.ok(lists.includes(B.ETRAQ_NOT_YET) && lists.includes("RYGTH"));
  const readme = []; wb.getWorksheet("Read me").eachRow((r) => readme.push(r.values.slice(1).join(" ")));
  assert.ok(readme.some((l) => /Not in Etraq yet/.test(l)));
});
