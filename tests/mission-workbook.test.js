// node --test tests/
// The Export in the workbook's column order (mission-workbook.js): the 36 kept columns in the workbook's order, one row per
// mission per suffix, the five dropped columns left out, and a column the role or the database cannot supply left out of the file.
const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("../vendor/exceljs.min.js");   // the same bundle the browser loads
const W = require("../mission-workbook.js");

const ALL = { details: true, admin: true, suffix: true, rates: true, fees: true };
const MISSION = {
  number: "BANGN.26.0007", previousNumber: "BANGN.25.0113", customer: "Thai Oil", hosts: ["Rayong", "Map Ta Phut"],
  hostContacts: [{ name: "Somsak", email: "somsak@host.co" }], engineer: "KOMSAN", openedOn: "2026-01-05", closedOn: "", status: "open",
  dataEntry: "IN USED", customerCode: "123456", description: "Sort the housings", prescriber: "Thai Oil QA",
  parts: [{ no: "P-1", name: "Housing", note: "Waiting for material" }, { no: "P-2", name: "Cover", note: "" }],
  system: "Engine", subSystem: "Cooling", missionType: "INSPECTION", operation: "Sort",
  breakpoint: { qty: 99554, unit: "Pcs.", tbc: false }, agreedPace: [{ for: "", pace: 800 }], wishedPace: [{ for: "", pace: "N/A" }],
  customerContacts: [{ name: "Anan", email: "anan@thaioil.co" }], wiStatus: "Uploaded", moStatus: "Received",
  financeDocs: ["MO signed", "PO"], financeRemark: "PO to follow", invoicingType: "Hourly", rateProfile: "A1", riskAnalysis: "Yes: 1 audit per shift per day",
  customerRates: [{ label: "Inspector", amount: 210, currency: "THB", unit: "hour" }], pieceRates: [{ label: "", amount: 1.5, currency: "THB", unit: "pc" }],
  managementFee: "Standard", transport: "N/A", invoiceTiming: "Monthly",
  notes: [{ body: "Invoice after the audit", createdAt: "2026-02-03T09:00:00Z", createdBy: "Nok" }],
  periods: [
    { suffix: "AA", month: "2026-01-01", startsOn: "2026-01-05", endsOn: "2026-01-31", plan: "continue" },
    { suffix: "AB", month: "2026-02-01", startsOn: "2026-02-01", endsOn: null, plan: "close" },
  ],
};
async function sheet(opts) {
  const { workbook, summary } = await W.buildWorkbook(ExcelJS, opts);
  const buf = await workbook.xlsx.writeBuffer();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  return { wb, ws: wb.getWorksheet("Missions"), readme: wb.getWorksheet("Read me"), summary };
}
const headers = (ws) => ws.getRow(1).values.slice(1);
const cellOf = (ws, rowNo, header) => ws.getRow(rowNo).getCell(headers(ws).indexOf(header) + 1).value;

test("36 columns in the workbook's own order, and the five dropped columns are not there", () => {
  const letters = W.COLUMNS.map((c) => c.letter);
  assert.equal(letters.length, 36);
  const order = (l) => l.length === 1 ? l.charCodeAt(0) - 64 : (l.charCodeAt(0) - 64) * 26 + l.charCodeAt(1) - 64;
  assert.deepEqual(letters, [...letters].sort((a, b) => order(a) - order(b)), "the letters run A, B, C ... AM");
  for (const gone of ["K", "W", "Y", "AN", "AO"]) assert.ok(!letters.includes(gone), `${gone} is dropped`);
  assert.deepEqual(W.DROPPED.map((d) => d[0]), ["K", "W", "Y", "AN", "AO"]);
  assert.equal(new Set(W.COLUMNS.map((c) => c.key)).size, 36, "every key once");
});

test("one row per suffix, the once-per-mission values repeated, the suffix in the number", async () => {
  const { ws, summary } = await sheet({ missions: [MISSION], have: ALL, generated: "2026-12-10" });
  assert.equal(ws.rowCount, 3);
  assert.deepEqual(summary, { missions: 1, rows: 2, columns: W.COLUMNS.map((c) => c.letter) });
  assert.equal(cellOf(ws, 2, "Mission No. (Current year)"), "BANGN.26.0007.AA");
  assert.equal(cellOf(ws, 3, "Mission No. (Current year)"), "BANGN.26.0007.AB");
  assert.equal(cellOf(ws, 2, "Mission No. (Last year)"), "BANGN.25.0113");
  assert.equal(cellOf(ws, 3, "Customer Code (from ETRAQ)"), "123456");
  assert.equal(cellOf(ws, 3, "Customer Name"), "Thai Oil");
  assert.equal(cellOf(ws, 2, "Month").toISOString().slice(0, 10), "2026-01-01");
  assert.equal(cellOf(ws, 3, "Month").toISOString().slice(0, 10), "2026-02-01");
});

test("status says Ended for an earlier suffix of an open mission, Running for the latest, Closed for a closed mission", async () => {
  const closed = { ...MISSION, number: "BANGN.26.0008", status: "closed", closedOn: "2026-03-10" };
  const { ws } = await sheet({ missions: [MISSION, closed], have: ALL, generated: "x" });
  const st = [2, 3, 4, 5].map((r) => cellOf(ws, r, "Mission status (Status)"));
  assert.deepEqual(st, ["Ended", "Running", "Closed", "Closed"]);
  assert.deepEqual([2, 3].map((r) => cellOf(ws, r, "Mission status (Able to close (if non-continue))")), ["Continue", "Close"]);
  assert.equal(cellOf(ws, 4, "Finish date").toISOString().slice(0, 10), "2026-03-10");
});

test("the text cells: parts line by line, pace, breakpoint, contacts, rates, finance documents with the remark at the end", async () => {
  const { ws } = await sheet({ missions: [MISSION], have: ALL, generated: "x" });
  assert.equal(cellOf(ws, 2, "Part Number"), "P-1 (Waiting for material)\nP-2");
  assert.equal(cellOf(ws, 2, "Part Name"), "Housing\nCover");
  assert.equal(cellOf(ws, 2, "Breakpoint"), "99554 Pcs.");
  assert.equal(cellOf(ws, 2, "Sorting speed (Agreed pace)"), "800");
  assert.equal(cellOf(ws, 2, "Sorting speed (Wished pace)"), "N/A");
  assert.equal(cellOf(ws, 2, "Customer contact"), "Anan <anan@thaioil.co>");
  assert.equal(cellOf(ws, 2, "Host contact"), "Somsak <somsak@host.co>");
  assert.equal(cellOf(ws, 2, "Host / Location"), "Rayong, Map Ta Phut");
  assert.equal(cellOf(ws, 2, "Rate for Customer (rate/hour)"), "Inspector: 210 THB/hour");
  assert.equal(cellOf(ws, 2, "Rate/Piece"), "1.5 THB/pc");
  assert.equal(cellOf(ws, 2, "Document sent to finance"), "MO signed, PO — PO to follow");
  assert.equal(cellOf(ws, 2, "Trigo responsible"), "KOMSAN");
  assert.equal(cellOf(ws, 2, "Remark"), "Invoice timing: Monthly\n2026-02-03 Nok: Invoice after the audit");
  assert.equal(cellOf(ws, 2, "Start date").toISOString().slice(0, 10), "2026-01-05");
});

test("a mission with no suffix yet gets one row with the yearly number and empty suffix cells; missions sort by number", async () => {
  const plain = { ...MISSION, number: "BANGN.26.0001", periods: [] };
  const { ws } = await sheet({ missions: [MISSION, plain], have: ALL, generated: "x" });
  assert.equal(cellOf(ws, 2, "Mission No. (Current year)"), "BANGN.26.0001");
  assert.equal(cellOf(ws, 2, "Month") == null, true);
  assert.equal(cellOf(ws, 2, "Mission status (Able to close (if non-continue))") == null, true);
  assert.equal(cellOf(ws, 3, "Mission No. (Current year)"), "BANGN.26.0007.AA");
});

test("a column the role or the database cannot supply is left out, and the Read me sheet says so", async () => {
  const none = { details: false, admin: false, suffix: false, rates: false, fees: false };
  const { ws, readme } = await sheet({ missions: [MISSION], have: none, generated: "x" });
  const h = headers(ws);
  for (const gone of ["Customer Code (from ETRAQ)", "DATA ENTRY (Status)", "Month", "Rate for Customer (rate/hour)", "Rate/Piece", "Remark", "Management Fee / Day", "Transportation and additional cost"]) assert.ok(!h.includes(gone), `${gone} left out`);
  for (const stay of ["Mission No. (Last year)", "Mission No. (Current year)", "Customer Name", "Host / Location", "Start date", "Mission status (Status)", "Trigo responsible"]) assert.ok(h.includes(stay), `${stay} stays`);
  assert.equal(ws.rowCount, 2, "one row without suffixes");
  assert.equal(cellOf(ws, 2, "Mission No. (Current year)"), "BANGN.26.0007", "no suffix without the suffix feature");
  const text = []; readme.eachRow((r) => text.push(String(r.getCell(1).value || "")));
  const all = text.join("\n");
  assert.match(all, /Mission admin and rates right/);
  assert.match(all, /Mission fee and transport right/);
  assert.match(all, /K\s+Defect category/);
  assert.match(all, /AO\s+PO Number/);
});

test("a role with only the fee right still gets the fee columns, and rates stay out", async () => {
  const { ws } = await sheet({ missions: [MISSION], have: { ...ALL, rates: false }, generated: "x" });
  const h = headers(ws);
  assert.ok(h.includes("Management Fee / Day") && h.includes("Transportation and additional cost"));
  assert.ok(!h.includes("Rate for Customer (rate/hour)") && !h.includes("Rate/Piece") && !h.includes("Remark"));
});
