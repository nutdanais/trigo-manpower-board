// node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ExcelJS = require("../vendor/exceljs.min.js");   // the same bundle the browser loads
const X = require("../xlsx-export.js");

const LOGO = fs.readFileSync(path.join(__dirname, "..", "logo-on-navy.png"));
const row = (o) => ({
  empId: o.name, name: o.name, contract: "Permanent", position: "Inspector", phone: "081-111-1111", area: "FTM", mission: "M-101", host: "AAT Rayong",
  customer: "Thai Oil", ppe: "Helmet", shift: "Day", start: "08:00", end: "17:00", engineer: "K. Wichai", remark: "", ...o,
});
const ROWS = [
  row({ name: "Somchai" }),
  row({ name: "Pichai", contract: "On-call" }),
  row({ name: "Malee", mission: "M-103", shift: "Night", start: "20:00", end: "05:00" }),
];
const BASE = { boardName: "LCB Port", dateEn: "Thu 01-Oct-2026", dateTh: "พฤหัสบดี 01-ตุลาคม-2569", rows: ROWS, logo: LOGO };

async function roundTrip(opts) {
  const { workbook, summary } = await X.buildWorkbook(ExcelJS, { ...BASE, ...opts });
  const buf = await workbook.xlsx.writeBuffer();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  return { ws: wb.worksheets[0], summary };
}
async function roundTripAll(opts) {
  const { workbook, summary } = await X.buildWorkbook(ExcelJS, { ...BASE, ...opts });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await workbook.xlsx.writeBuffer());
  return { wb, sheets: wb.worksheets, summary };
}
const person = (o) => ({ empId: o.name, name: o.name, contract: "Permanent", position: "Inspector", area: "FTM", phone: "081-000-0000", ...o });
const GROUPS = {
  leave: [
    person({ name: "Anan", leaveKey: "annual", leaveEn: "Annual Leave", leaveTh: "ลาพักร้อน" }),
    person({ name: "Kanya", leaveKey: "sick", leaveEn: "Sick Leave", leaveTh: "ลาป่วย" }),
    person({ name: "Wirat", leaveKey: "exchange", leaveEn: "Exchange Working Day", leaveTh: "สลับวันหยุด", contract: "On-call" }),
  ],
  standby: [person({ name: "Suda" }), person({ name: "Niran" })],
  oncall: [person({ name: "Tawan", contract: "On-call" })],
};
const headerOf = (ws) => { const out = []; ws.getRow(6).eachCell((c) => out.push(c.value)); return out; };

test("all columns come out in the agreed order", async () => {
  const { ws } = await roundTrip({ columns: X.ALL_KEYS });
  assert.deepEqual(headerOf(ws), ["Name", "TRIGO ID", "Contract Type", "Position", "Mobile Number", "Start Date", "Years of Service", "Service Area", "Mission", "Leader", "Host", "km from Base", "Customer", "PPE", "Shift", "Start", "End", "Engineer", "Remark"]);
});

test("ticked columns only, always in sheet order whatever order they were passed in", async () => {
  const { ws } = await roundTrip({ columns: ["remark", "name", "engineer", "mission"] });
  assert.deepEqual(headerOf(ws), ["Name", "TRIGO ID", "Mission", "Engineer", "Remark"]);
  assert.equal(ws.getCell(7, 1).value, "Somchai");
  assert.equal(ws.getCell(7, 3).value, "M-101");
});

test("dropping Shift, Start and End leaves a sheet with no gaps", async () => {
  const keys = X.ALL_KEYS.filter((k) => !["shift", "start", "end"].includes(k));
  const { ws } = await roundTrip({ columns: keys });
  assert.equal(headerOf(ws).length, 16);
  assert.ok(!headerOf(ws).includes("Shift"));
  assert.equal(ws.getCell(7, 15).value, "K. Wichai");   // Engineer moved up
});

test("banner carries board, date and the total number of employees", async () => {
  const { ws } = await roundTrip({ columns: X.ALL_KEYS });
  const texts = [];
  ws.eachRow((r, n) => { if (n <= 3) r.eachCell((c) => texts.push(String(c.value))); });
  assert.ok(texts.includes("Manpower Board"));
  assert.ok(texts.includes("OPERATIONS PLANNING"));
  assert.ok(texts.includes("LCB Port"));
  assert.ok(texts.some((t) => t.includes("Thu 01-Oct-2026") && !t.includes("พฤหัสบดี")), "English file: English date only");
  assert.ok(texts.includes("3"), "total employees");
  assert.ok(texts.includes("TOTAL EMPLOYEES"));
});

test("total row counts people once and splits permanent from on-call", async () => {
  const dup = [...ROWS, row({ name: "Somchai", mission: "M-104" })];   // same person on a second row
  const { ws, summary } = await roundTrip({ columns: X.ALL_KEYS, rows: dup });
  assert.deepEqual({ total: summary.total, permanent: summary.permanent, oncall: summary.oncall, missions: summary.missions }, { total: 3, permanent: 2, oncall: 1, missions: 3 });
  const total = ws.getCell(7 + dup.length, 1).value;
  assert.match(total.richText.map((r) => r.text).join(""), /TOTAL EMPLOYEES: 3\s+\(Permanent 2 · On-call 1\)/);
});

test("a very narrow selection still gets a complete banner (filler columns, nothing cut off)", async () => {
  const { ws } = await roundTrip({ columns: ["name", "shift"] });
  assert.deepEqual(headerOf(ws), ["Name", "TRIGO ID", "Shift"]);
  const L = X.bannerLayout([30, 8]);
  assert.ok(L.fillers.length > 0);
  assert.ok(ws.columnCount >= 2 + L.fillers.length);
  let board = null;
  ws.getRow(2).eachCell((c) => { if (c.value === "LCB Port") board = c; });
  assert.ok(board, "board name present");
});

test("zero columns is refused", async () => {
  await assert.rejects(X.buildWorkbook(ExcelJS, { ...BASE, columns: [] }), /at least one column/);
});

test("no logo file falls back to a TRIGO wordmark instead of failing", async () => {
  const { ws } = await roundTrip({ columns: X.ALL_KEYS, logo: null });
  assert.equal(ws.getCell(2, 1).value, "TRIGO");
});

test("header row is frozen, filterable, and prints on every page", async () => {
  const { ws } = await roundTrip({ columns: X.ALL_KEYS });
  assert.equal(ws.views[0].state, "frozen");
  assert.equal(ws.views[0].ySplit, 6);
  assert.ok(ws.autoFilter);
  assert.equal(ws.pageSetup.printTitlesRow, "6:6");
});

test("sheet names are legal for Excel", () => {
  assert.equal(X.safeSheetName("A/B:C*D?[E]"), "A B C D E");
  assert.equal(X.safeSheetName("x".repeat(50)).length, 31);
  assert.equal(X.safeSheetName(""), "Manpower Board");
});

test("no merge is ever a single cell (Excel offers to 'repair' a file that has one)", async () => {
  const sets = [X.ALL_KEYS, ["name"], ["name", "shift"], ["name", "mission", "host"], X.ALL_KEYS.slice(0, 7)];
  for (const columns of sets) for (const logo of [LOGO, null]) {
    const { ws } = await roundTrip({ columns, logo });
    for (const m of Object.values(ws._merges)) {
      const { top, left, bottom, right } = m.model;
      assert.ok(bottom > top || right > left, `single-cell merge in ${JSON.stringify(columns)} logo=${!!logo}`);
    }
  }
});

const footerText = (ws, n) => ws.getCell(n, 1).value.richText.map((r) => r.text).join("");
const bannerTexts = (ws) => { const t = []; ws.eachRow((r, n) => { if (n <= 3) r.eachCell((c) => t.push(String(c.value))); }); return t; };

test("without the Contract Type column only the total is shown (no permanent / on-call split)", async () => {
  const noContract = X.ALL_KEYS.filter((k) => k !== "contract");
  const a = await roundTrip({ columns: noContract });
  assert.equal(footerText(a.ws, 7 + ROWS.length).trim(), "TOTAL EMPLOYEES: 3");
  assert.ok(bannerTexts(a.ws).includes("3"));
  assert.ok(!bannerTexts(a.ws).some((t) => /permanent|on-call/i.test(t)));
  const b = await roundTrip({ columns: X.ALL_KEYS });
  assert.match(footerText(b.ws, 7 + ROWS.length), /\(Permanent 2 · On-call 1\)/);
});

test("people not on a mission get one sheet per reason, after the mission sheet", async () => {
  const { sheets, summary } = await roundTripAll({ columns: X.ALL_KEYS, groups: GROUPS });
  assert.deepEqual(sheets.map((w) => w.name), ["LCB Port", "Leave & Exchange", "Standby", "Available On-call"]);
  assert.deepEqual(summary.groups.leave.types.map((t) => [t.label, t.n]), [["Annual Leave", 1], ["Sick Leave", 1], ["Exchange Working Day", 1]]);
  assert.equal(summary.groups.standby.total, 2);
  assert.equal(summary.groups.oncall.total, 1);
});

test("leave sheet: leave type and mobile number as details, tinted, with a per-type total", async () => {
  const { sheets } = await roundTripAll({ columns: X.ALL_KEYS, groups: GROUPS });
  const ws = sheets[1];
  assert.deepEqual(headerOf(ws), ["Name", "TRIGO ID", "Contract Type", "Position", "Mobile Number", "Start Date", "Years of Service", "Service Area", "Leave Type"]);
  assert.equal(ws.getCell(7, 1).value, "Anan");
  assert.equal(ws.getCell(7, 9).value, "Annual Leave");
  assert.equal(ws.getCell(7, 5).value, "081-000-0000");
  assert.notEqual(ws.getCell(7, 9).fill.fgColor.argb, ws.getCell(9, 9).fill.fgColor.argb, "exchange reads differently from leave");
  assert.match(footerText(ws, 10), /TOTAL: 3\s+\(Annual Leave 1 · Sick Leave 1 · Exchange Working Day 1\)/);
  assert.ok(bannerTexts(ws).includes("ON LEAVE / EXCHANGE"));
  assert.ok(bannerTexts(ws).includes("LEAVE & EXCHANGE WORKING DAY"));
});

test("standby and on-call sheets list their people with a total", async () => {
  const { sheets } = await roundTripAll({ columns: X.ALL_KEYS, groups: GROUPS });
  assert.deepEqual(headerOf(sheets[2]), ["Name", "TRIGO ID", "Contract Type", "Position", "Mobile Number", "Start Date", "Years of Service", "Service Area"]);
  assert.deepEqual([7, 8].map((r) => sheets[2].getCell(r, 1).value), ["Suda", "Niran"]);
  assert.equal(footerText(sheets[2], 9).trim(), "TOTAL: 2");
  assert.equal(sheets[3].getCell(7, 1).value, "Tawan");
  assert.ok(bannerTexts(sheets[3]).includes("AVAILABLE ON-CALL"));
});

test("the extra sheets follow the picked columns, but always keep Name and TRIGO ID", async () => {
  const { sheets } = await roundTripAll({ columns: ["mission", "host"], groups: GROUPS });
  assert.deepEqual(headerOf(sheets[0]), ["TRIGO ID", "Mission", "Host"]);
  assert.deepEqual(headerOf(sheets[1]), ["Name", "TRIGO ID", "Leave Type"]);
  assert.deepEqual(headerOf(sheets[2]), ["Name", "TRIGO ID"]);
  const some = await roundTripAll({ columns: ["name", "position"], groups: GROUPS });
  assert.deepEqual(headerOf(some.sheets[2]), ["Name", "TRIGO ID", "Position"]);
});

test("an empty or missing group adds no sheet", async () => {
  const { sheets } = await roundTripAll({ columns: X.ALL_KEYS, groups: { leave: [], standby: GROUPS.standby } });
  assert.deepEqual(sheets.map((w) => w.name), ["LCB Port", "Standby"]);
  assert.equal((await roundTripAll({ columns: X.ALL_KEYS })).sheets.length, 1);
});

test("a board named like an extra sheet does not collide with it", async () => {
  const { sheets } = await roundTripAll({ boardName: "Standby", columns: X.ALL_KEYS, groups: GROUPS });
  assert.deepEqual(sheets.map((w) => w.name), ["Standby", "Leave & Exchange", "Standby (2)", "Available On-call"]);
});

test("every sheet is free of single-cell merges and has a frozen, filterable header", async () => {
  for (const columns of [X.ALL_KEYS, ["name"], ["mission", "host", "shift"]]) {
    const { sheets } = await roundTripAll({ columns, groups: GROUPS });
    for (const ws of sheets) {
      for (const m of Object.values(ws._merges)) assert.ok(m.model.bottom > m.model.top || m.model.right > m.model.left, `${ws.name} ${JSON.stringify(columns)}`);
      assert.equal(ws.views[0].ySplit, 6);
      assert.ok(ws.autoFilter);
    }
  }
});

test("TRIGO ID is on every sheet right after Name, filled in or blank, and never a picker column", async () => {
  assert.ok(!X.ALL_KEYS.includes("trigoId"), "not offered in the column picker");
  const rows = [row({ name: "Somchai", trigoId: "T329" }), row({ name: "Pichai" })];
  const groups = { leave: [], standby: [person({ name: "Anan", trigoId: "T9" })], oncall: [] };
  const { sheets } = await roundTripAll({ columns: X.ALL_KEYS, rows, groups });
  assert.equal(headerOf(sheets[0])[1], "TRIGO ID");
  assert.equal(sheets[0].getCell(7, 2).value, "T329");
  assert.equal(sheets[0].getCell(8, 2).value, "", "no ID yet: blank, not a dash");
  assert.equal(sheets[1].getCell(7, 2).value, "T9");
});

test("Mobile Number is a picker column: shown on every sheet when ticked, on none when not", async () => {
  const withPhone = await roundTripAll({ columns: ["name", "phone"], groups: GROUPS });
  assert.deepEqual(withPhone.sheets.map(headerOf), [["Name", "TRIGO ID", "Mobile Number"], ["Name", "TRIGO ID", "Mobile Number", "Leave Type"], ["Name", "TRIGO ID", "Mobile Number"], ["Name", "TRIGO ID", "Mobile Number"]]);
  assert.equal(withPhone.sheets[0].getCell(7, 3).value, "081-111-1111");
  const without = await roundTripAll({ columns: X.ALL_KEYS.filter((k) => k !== "phone"), groups: GROUPS });
  for (const ws of without.sheets) assert.ok(!headerOf(ws).includes("Mobile Number"), ws.name);
  // a number with a leading zero stays text, not a number Excel would strip
  const lead = await roundTrip({ columns: ["name", "phone"], rows: [row({ name: "Z", phone: "0812345678" })] });
  assert.equal(lead.ws.getCell(7, 3).value, "0812345678");
});

test("serviceLength counts whole calendar years, months and days up to today", () => {
  const f = X.serviceLength;
  assert.equal(f("2023-04-20", "2026-10-02"), "3 years 5 months 12 days");
  assert.equal(f("2026-09-23", "2026-10-02"), "0 years 0 months 9 days");
  assert.equal(f("2026-10-02", "2026-10-02"), "0 years 0 months 0 days", "first day");
  assert.equal(f("2025-10-02", "2026-11-03"), "1 year 1 month 1 day", "singular for exactly 1");
  assert.equal(f("2024-02-29", "2026-02-28"), "1 year 11 months 30 days", "leap-day start");
  assert.equal(f("2026-01-31", "2026-03-01"), "0 years 1 month 1 day", "31st start, short month: never negative");
  assert.equal(f("2025-12-31", "2026-02-28"), "0 years 1 month 28 days");
  assert.equal(f("2020-03-15", "2026-03-15"), "6 years 0 months 0 days", "exact anniversary");
  assert.equal(f("2026-10-03", "2026-10-02"), "", "start date in the future");
  for (const bad of ["", null, undefined, "2026-02-30", "20/04/2023", "garbage"]) assert.equal(f(bad, "2026-10-02"), "", String(bad));
  assert.equal(f("2023-04-20", undefined), "", "no today given");
});

test("Start Date is a real date cell and Years of Service reads from it, on every sheet; blank without a start date", async () => {
  const rows = [row({ name: "Old", startDate: "2023-04-20" }), row({ name: "New", startDate: "2026-09-23" }), row({ name: "None" }), row({ name: "Bad", startDate: "soon" })];
  const groups = { standby: [person({ name: "Suda", startDate: "2024-03-05" }), person({ name: "Niran" })] };
  const { sheets } = await roundTripAll({ columns: ["name", "startDate", "service"], rows, groups, today: "2026-10-02" });
  assert.deepEqual(sheets.map(headerOf), [["Name", "TRIGO ID", "Start Date", "Years of Service"], ["Name", "TRIGO ID", "Start Date", "Years of Service"]]);
  const [main, standby] = sheets;
  assert.ok(main.getCell(7, 3).value instanceof Date);
  assert.equal(main.getCell(7, 3).value.toISOString().slice(0, 10), "2023-04-20", "no time-zone shift");
  assert.equal(main.getCell(7, 3).numFmt, "dd-mmm-yyyy");
  assert.equal(main.getCell(7, 4).value, "3 years 5 months 12 days");
  assert.equal(main.getCell(8, 4).value, "0 years 0 months 9 days");
  for (const r of [9, 10]) { assert.equal(main.getCell(r, 3).value, "", "no start date"); assert.equal(main.getCell(r, 4).value, ""); }
  assert.equal(standby.getCell(7, 4).value, "2 years 6 months 27 days");
  assert.equal(standby.getCell(8, 4).value, "");
  const without = await roundTripAll({ columns: X.ALL_KEYS.filter((k) => k !== "startDate" && k !== "service"), rows, groups, today: "2026-10-02" });
  for (const ws of without.sheets) assert.ok(!headerOf(ws).some((h) => h === "Start Date" || h === "Years of Service"), ws.name);
});

/* ---------- language: English / Thai ---------- */
const THAI_HEAD = ["ชื่อ", "รหัส TRIGO", "ประเภทสัญญา", "ตำแหน่ง", "เบอร์มือถือ", "วันที่เริ่มงาน", "อายุงาน", "พื้นที่บริการ", "ภารกิจ", "หัวหน้าทีม", "โฮสต์", "ระยะจากฐาน (กม.)", "ลูกค้า", "PPE", "กะ", "เริ่ม", "สิ้นสุด", "วิศวกร", "หมายเหตุ"];

test("serviceLength speaks Thai on request, and parts are exposed for filtering", () => {
  assert.equal(X.serviceLength("2023-04-20", "2026-10-02", "th"), "3 ปี 5 เดือน 12 วัน");
  assert.equal(X.serviceLength("2023-04-20", "2026-10-02", "en"), "3 years 5 months 12 days");
  assert.equal(X.serviceLength("2023-04-20", "2026-10-02", "fr"), "3 years 5 months 12 days", "unknown language = English");
  assert.equal(X.serviceLength("", "2026-10-02", "th"), "");
  assert.deepEqual(X.serviceParts("2023-04-20", "2026-10-02"), { years: 3, months: 5, days: 12 });
  assert.equal(X.serviceParts("2026-10-03", "2026-10-02"), null);
});

test("a Thai board file: Thai headers, values, banner, footer and sheet names — data stays as typed", async () => {
  const rows = [row({ name: "สมชาย", startDate: "2023-04-20" }), row({ name: "Pichai", contract: "On-call", position: "Team Leader", shift: "Night" })];
  const { sheets, summary } = await roundTripAll({ lang: "th", columns: X.ALL_KEYS, rows, groups: GROUPS, today: "2026-10-02" });
  assert.deepEqual(sheets.map((w) => w.name), ["LCB Port", "ลาและสลับวันหยุด", "สแตนด์บาย", "ออนคอลที่ว่าง"]);
  const ws = sheets[0];
  assert.deepEqual(headerOf(ws), THAI_HEAD);
  assert.equal(ws.getCell(7, 1).value, "สมชาย");
  assert.equal(ws.getCell(7, 3).value, "ประจำ");
  assert.equal(ws.getCell(8, 3).value, "ออนคอล");
  assert.equal(ws.getCell(7, 4).value, "ผู้ตรวจสอบ");
  assert.equal(ws.getCell(8, 4).value, "หัวหน้าทีม");
  assert.equal(ws.getCell(7, 7).value, "3 ปี 5 เดือน 12 วัน");
  assert.equal(ws.getCell(7, 8).value, "FTM", "service area is the user's own data");
  assert.equal(ws.getCell(7, 9).value, "M-101");
  assert.equal(ws.getCell(7, 11).value, "AAT Rayong");
  assert.equal(ws.getCell(7, 15).value, "กลางวัน");
  assert.equal(ws.getCell(8, 15).value, "กลางคืน");
  const banner = bannerTexts(ws);
  assert.ok(banner.includes("บอร์ดกำลังคน") && banner.includes("การวางแผนปฏิบัติการ") && banner.includes("พนักงานทั้งหมด"));
  assert.ok(banner.some((t) => t.includes("พฤหัสบดี") && !t.includes("Thu")), "Thai file: Thai date only");
  assert.equal(footerText(ws, 9).trim(), "พนักงานทั้งหมด: 2   (ประจำ 1 · ออนคอล 1)");
  const leave = sheets[1];
  assert.equal(headerOf(leave).at(-1), "ประเภทการลา");
  assert.equal(leave.getCell(7, 9).value, "ลาพักร้อน");
  assert.match(footerText(leave, 10), /^รวม: 3\s+\(ลาพักร้อน 1 · ลาป่วย 1 · สลับวันหยุด 1\)/);
  assert.ok(bannerTexts(sheets[2]).includes("สแตนด์บาย"));
  assert.equal(summary.groups.leave.types[0].label, "ลาพักร้อน");
});

test("English stays the default and an unknown language falls back to it", async () => {
  for (const lang of [undefined, "en", "xx"]) {
    const { ws } = await roundTrip({ lang, columns: ["name", "contract", "shift"] });
    assert.deepEqual(headerOf(ws), ["Name", "TRIGO ID", "Contract Type", "Shift"]);
    assert.equal(ws.getCell(7, 3).value, "Permanent");
  }
});

/* ---------- Manpower List sheet ---------- */
const LIST_ROWS = [
  { name: "สมชาย ใจดี", nameEn: "Somchai Jaidee", trigoId: "T329", contract: "Permanent", position: "Inspector", phone: "0812345678", startDate: "2023-04-20", area: "FTM", board: "LCB Port", util: 42, active: true },
  { name: "Pichai", trigoId: "", contract: "On-call", oncallTerms: "Daily", position: "", phone: "", startDate: "", area: "LCB", board: "LCB Port", util: null, active: false },
  { name: "Malee", trigoId: "", contract: "Permanent", position: "Team Leader", phone: "", startDate: "2026-09-23", area: "", board: "", util: undefined, active: true },
];
async function listRoundTrip(opts) {
  const { workbook, summary } = await X.buildListWorkbook(ExcelJS, { rows: LIST_ROWS, today: "2026-10-02", ...opts });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await workbook.xlsx.writeBuffer());
  return { wb, ws: wb.worksheets[0], summary };
}
const rowOf = (ws, n) => { const o = []; for (let c = 1; c <= X.LIST_COLUMNS.length; c++) o.push(ws.getCell(n, c).value); return o; };

test("Manpower List sheet: plain table from row 1 — no banner, no logo — in the board's navy/green design", async () => {
  const { ws, summary } = await listRoundTrip({});
  assert.equal(ws.name, "Manpower List");
  assert.deepEqual(rowOf(ws, 1), ["Thai Name", "English Name", "TRIGO ID", "Contract Type", "On-call Terms", "Position", "Mobile Number", "Start Date", "Years of Service", "Service Area", "Current Board", "30D Utilization", "Status"]);
  assert.equal(ws.getImages().length, 0, "no logo");
  assert.equal(Object.keys(ws._merges).length, 1, "only the total row label is merged");
  assert.equal(ws.getCell(1, 1).fill.fgColor.argb, "FF003A66", "TRIGO navy header");
  assert.equal(ws.getCell(1, 1).border.bottom.color.argb, "FFA8C855", "TRIGO green rule");
  assert.equal(ws.getCell(1, 1).font.color.argb, "FFFFFFFF");
  assert.equal(ws.views[0].ySplit, 1, "header frozen");
  assert.equal(ws.autoFilter, "A1:M4", "filter over the header and the people, not the total row");
  assert.equal(ws.getCell(3, 1).fill.fgColor.argb, "FFF2F5F8", "alternate rows tinted like the board");
  assert.equal(summary.total, 3);
});

test("Manpower List sheet: values", async () => {
  const { ws } = await listRoundTrip({});
  const r2 = rowOf(ws, 2);
  assert.equal(r2[0], "สมชาย ใจดี");
  assert.equal(r2[1], "Somchai Jaidee");
  assert.equal(r2[2], "T329");
  assert.equal(r2[4], "", "permanent: no on-call terms");
  assert.equal(r2[6], "0812345678", "phone stays text");
  assert.ok(r2[7] instanceof Date && r2[7].toISOString().slice(0, 10) === "2023-04-20");
  assert.equal(r2[8], "3 years 5 months 12 days");
  assert.equal(r2[11], 0.42);
  assert.equal(ws.getCell(2, 12).numFmt, "0%");
  assert.equal(r2[12], "Active");
  const r3 = rowOf(ws, 3);
  assert.equal(r3[4], "Daily", "on-call terms");
  assert.deepEqual([r3[0], r3[1], r3[2], r3[7], r3[8], r3[11], r3[12]], ["Pichai", "", "", "", "", "", "Inactive"], "no English name: the cell is empty, not a copy of the Thai one");
  assert.equal(rowOf(ws, 4)[11], "", "utilization still loading = blank");
  const total = ws.getCell(5, 1).value.richText.map((x) => x.text).join("");
  assert.equal(total.trim(), "TOTAL EMPLOYEES: 3   (Permanent 2 · On-call 1)");
});

test("Manpower List sheet: a resigned person's Status says Resigned (ลาออก in Thai), an inactive one still says Inactive", async () => {
  const rows = [
    { ...LIST_ROWS[1], name: "Resigned person", active: false, exitReason: "resigned" },
    { ...LIST_ROWS[1], name: "Paused person", active: false, exitReason: "" },
    { ...LIST_ROWS[0], name: "Active person", active: true, exitReason: "" },
  ];
  for (const [lang, want] of [["en", ["Resigned", "Inactive", "Active"]], ["th", ["ลาออก", "ไม่ใช้งาน", "ใช้งาน"]]]) {
    const { workbook } = await X.buildListWorkbook(ExcelJS, { rows, today: "2026-10-02", lang });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await workbook.xlsx.writeBuffer());
    assert.deepEqual([2, 3, 4].map((r) => rowOf(wb.worksheets[0], r)[12]), want, lang);
  }
});

test("Manpower List sheet in Thai", async () => {
  const { ws } = await listRoundTrip({ lang: "th" });
  assert.equal(ws.name, "รายชื่อพนักงาน");
  assert.deepEqual(rowOf(ws, 1), ["ชื่อ (ไทย)", "ชื่อ (อังกฤษ)", "รหัส TRIGO", "ประเภทสัญญา", "รูปแบบจ้างออนคอล", "ตำแหน่ง", "เบอร์มือถือ", "วันที่เริ่มงาน", "อายุงาน", "พื้นที่บริการ", "บอร์ดปัจจุบัน", "การใช้งาน 30 วัน", "สถานะ"]);
  const r2 = rowOf(ws, 2), r3 = rowOf(ws, 3);
  assert.deepEqual([r2[3], r2[5], r2[8], r2[12]], ["ประจำ", "ผู้ตรวจสอบ", "3 ปี 5 เดือน 12 วัน", "ใช้งาน"]);
  assert.deepEqual([r3[3], r3[4], r3[12]], ["ออนคอล", "รายวัน", "ไม่ใช้งาน"]);
  assert.equal(r2[9], "FTM");
  assert.deepEqual([r2[0], r2[1]], ["สมชาย ใจดี", "Somchai Jaidee"], "both names in a Thai file too");
  assert.equal(ws.getCell(5, 1).value.richText.map((x) => x.text).join("").trim(), "พนักงานทั้งหมด: 3   (ประจำ 2 · ออนคอล 1)");
});

test("Manpower List sheet with nobody in it is just the header and a zero total", async () => {
  const { ws } = await listRoundTrip({ rows: [] });
  assert.equal(rowOf(ws, 1)[0], "Thai Name");
  assert.equal(ws.getCell(2, 1).value.richText[0].text, "TOTAL EMPLOYEES: 0");
  assert.equal(ws.autoFilter, undefined);
});

/* ---------- generic table sheet (Host List, Users) ---------- */
test("table sheet: header on row 1 in the list design, values as text (never formulas), filter and total", async () => {
  const { workbook, summary } = await X.buildTableWorkbook(ExcelJS, {
    sheetName: "Host List",
    columns: [{ label: "Host name", width: 30 }, { label: "Missions", width: 10, center: true }, { label: "Note", width: 20 }],
    rows: [["AAT Rayong", 12, "=HYPERLINK(\"x\")"], ["Fortune Co", 0, ""]],
    totalText: "TOTAL HOSTS: 2",
  });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await workbook.xlsx.writeBuffer());
  const ws = wb.worksheets[0];
  assert.equal(summary.total, 2);
  assert.equal(ws.name, "Host List");
  assert.deepEqual([1, 2, 3].map((c) => ws.getCell(1, c).value), ["Host name", "Missions", "Note"]);
  assert.equal(ws.getCell(1, 1).fill.fgColor.argb, "FF003A66");
  assert.equal(ws.views[0].ySplit, 1);
  assert.equal(ws.getCell(2, 2).value, 12, "numbers stay numbers");
  assert.equal(ws.getCell(2, 3).value, '=HYPERLINK("x")', "text starting with = is kept as plain text");
  assert.equal(typeof ws.getCell(2, 3).value, "string");
  assert.equal(ws.autoFilter, "A1:C3");
  assert.equal(ws.getCell(4, 1).value.richText.map((x) => x.text).join("").trim(), "TOTAL HOSTS: 2");
});

test("personName: English file -> English name, Thai file -> Thai name, the other one when it is missing", () => {
  const X = require("../xlsx-export.js");
  const both = { name: "สมชาย ใจดี", nameEn: "Somchai Jaidee" };
  assert.equal(X.personName(both, "en"), "Somchai Jaidee");
  assert.equal(X.personName(both, "th"), "สมชาย ใจดี");
  assert.equal(X.personName({ name: "มาลี" }, "en"), "มาลี");
  assert.equal(X.personName({ name: "", nameEn: "Malee" }, "th"), "Malee");
  assert.equal(X.personName({ name: "A", nameEn: "" }, "en"), "A");
  assert.equal(X.personName({}, "en"), "");
});

test("capacity workbook: a sheet per board, header with the host columns, numbers as numbers, safe link", async () => {
  const board = (name) => ({
    name, extras: [{ key: "location", label: "Location" }, { key: "mapUrl", label: "Google Maps link" }],
    dates: [{ date: "2026-10-05", label: "Mon 05/10", forecast: false }, { date: "2026-10-06", label: "Tue 06/10", forecast: true }],
    summary: { available: [5, 5], demand: [6, 0], gap: [-1, 5], kind: ["short", "ok"], named: [2, 0] },
    rows: [{ host: "Host A", shift: "night", extra: { location: "Plant 2", mapUrl: "javascript:alert(1)" }, values: [6, 0] }],
  });
  const { workbook } = await X.buildCapacityWorkbook(ExcelJS, { boards: [board("LCB: Port"), board("LCB  Port")], rangeText: "r", generatedOn: "g" });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await workbook.xlsx.writeBuffer());
  assert.deepEqual(wb.worksheets.map((w) => w.name), ["LCB Port", "LCB Port 2"], "safe, unique sheet names");
  const ws = wb.worksheets[0];
  assert.deepEqual(ws.getRow(3).values.slice(1), ["Host", "Location", "Google Maps link", "Shift", "Mon 05/10", "Tue 06/10", "Total"]);
  assert.deepEqual(ws.getRow(4).values.slice(5), ["CONFIRMED", "FORECAST", "Total"], "Total spans rows 3-4");
  let host = null;
  ws.eachRow((row) => { if (row.getCell(1).value === "Host A") host = row; });
  assert.equal(host.getCell(3).value, "javascript:alert(1)", "not an http(s) link: plain text, never a hyperlink");
  assert.equal(host.getCell(4).value, "NIGHT");
  assert.equal(host.getCell(5).value, 6);
  assert.equal(host.getCell(6).value, 0);
});

test("capacity workbook is a working file: input cells, Demand / Gap / Total formulas, gap colours, spare rows", async () => {
  const b = {
    name: "Board One", extras: [],
    dates: [{ date: "2026-10-05", label: "05/10", forecast: false }, { date: "2026-10-06", label: "06/10", forecast: true }],
    summary: { available: [5, 4], demand: [6, 3], gap: [-1, 1], kind: ["short", "tight"], named: [2, 0] },
    rows: [
      { host: "Host A", shift: "day", extra: {}, values: [4, 2] },
      { host: "Host B", shift: "night", extra: {}, values: [2, 1] },
    ],
  };
  const { workbook, charts } = await X.buildCapacityWorkbook(ExcelJS, { boards: [b], rangeText: "r", generatedOn: "g" });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await workbook.xlsx.writeBuffer());
  const ws = wb.worksheets[0];
  // columns: A Host, B Shift, C-D days, E Total; rows: 5 Available, 6 Demand, 7 Gap, 10-11 hosts, 12-16 spare
  assert.deepEqual(ws.getCell("C6").value, { formula: "SUM(C10:C16)", result: 6 }, "Demand sums every host row, spare rows included");
  assert.deepEqual(ws.getCell("C7").value, { formula: 'IF(C5="","",C5-C6)', result: -1 });
  assert.deepEqual(ws.getCell("E10").value, { formula: 'IF(COUNT(C10:D10)=0,"",SUM(C10:D10))', result: 6 });
  assert.deepEqual(ws.getCell("E6").value, { formula: "SUM(C6:D6)", result: 9 });
  assert.equal(ws.getCell("C5").value, 5, "Available is a plain input");
  assert.equal(ws.getCell("C10").value, 4, "host demand is a plain input");
  assert.equal(ws.getCell("A12").value, null, "spare rows start empty");
  assert.equal(ws.getCell("C16").dataValidation.type, "whole", "inputs only take whole numbers");
  assert.deepEqual(ws.getCell("B12").dataValidation.formulae, ['"DAY,NIGHT"']);
  const cf = ws.conditionalFormattings.find((c) => c.ref === "C7:D7");
  assert.deepEqual(cf.rules.map((r) => r.operator), ["lessThan", "between", "greaterThan"], "gap colours follow the numbers");
  assert.equal(charts.length, 1);
  assert.equal(charts[0].series[1].ref, "'Board One'!$C$6:$D$6", "the chart reads the Demand formulas");
});

test("addCapacityCharts: a native chart per sheet, wired through sheet -> drawing -> chart, other parts untouched", async () => {
  const JSZip = require("../vendor/jszip.min.js");
  const board = (name) => ({
    name, extras: [{ key: "mapUrl", label: "Google Maps link" }],
    dates: [{ date: "2026-10-05", label: "05/10", forecast: false }],
    summary: { available: [5], demand: [2], gap: [3], kind: ["ok"], named: [1] },
    rows: [{ host: "Host & Co", shift: "day", extra: { mapUrl: "https://m.example.com" }, values: [2] }],
  });
  const { workbook, charts } = await X.buildCapacityWorkbook(ExcelJS, { boards: [board("One"), board("O'Brien <Two>")], rangeText: "r" });
  const out = await X.addCapacityCharts(JSZip, await workbook.xlsx.writeBuffer(), charts);
  const zip = await JSZip.loadAsync(out);
  const txt = (p) => zip.file(p).async("string");
  const types = await txt("[Content_Types].xml");
  for (const k of [1, 2]) {
    assert.match(types, new RegExp(`PartName="/xl/charts/capchart${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart\\+xml"`));
    assert.match(types, new RegExp(`PartName="/xl/drawings/capdrawing${k}.xml"`));
    assert.match(await txt(`xl/drawings/_rels/capdrawing${k}.xml.rels`), new RegExp(`Target="../charts/capchart${k}.xml"`));
  }
  const sheet2 = await txt("xl/worksheets/sheet2.xml");
  assert.match(sheet2, /<drawing r:id="rIdCap1"\/><\/worksheet>$|<drawing r:id="rIdCap1"\/>/);
  assert.ok(sheet2.indexOf("<drawing") > sheet2.indexOf("<pageMargins"), "<drawing> after the page setup, as the schema orders it");
  const rels2 = await txt("xl/worksheets/_rels/sheet2.xml.rels");
  assert.match(rels2, /Id="rIdCap1" Type="[^"]*\/drawing" Target="..\/drawings\/capdrawing2.xml"/);
  assert.match(rels2, /hyperlink/, "the sheet's own links are kept");
  const chart2 = await txt("xl/charts/capchart2.xml");
  assert.match(chart2, /<c:f>'O''Brien &lt;Two&gt;'!\$D\$5:\$D\$5<\/c:f>/, "quoted, escaped sheet reference");
  assert.match(chart2, /<c:barChart>[\s\S]*Available[\s\S]*Demand[\s\S]*<\/c:barChart><c:lineChart>[\s\S]*Gap/);
  // and ExcelJS still reads the result as a normal workbook
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(out));
  assert.deepEqual(wb.worksheets.map((w) => w.name), ["One", "O'Brien <Two>"]);
});

test("Manpower List sheet: On Loan To / Loan From / Loan Until follow Current Board, only when someone is on loan", async () => {
  const rows = [{ ...LIST_ROWS[0], loanTo: "Board Two", loanFrom: "2026-10-20", loanUntil: "2026-10-23" }, LIST_ROWS[1]];
  const { workbook } = await X.buildListWorkbook(ExcelJS, { rows, today: "2026-10-20" });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await workbook.xlsx.writeBuffer());
  const ws = wb.worksheets[0];
  const n = X.LIST_COLUMNS.length + X.LOAN_COLUMNS.length;
  const head = []; for (let c = 1; c <= n; c++) head.push(ws.getCell(1, c).value);
  assert.deepEqual(head.slice(10, 14), ["Current Board", "On Loan To", "Loan From", "Loan Until"]);
  assert.equal(head[n - 1], "Status");
  assert.equal(ws.getCell(2, 12).value, "Board Two");
  assert.ok(ws.getCell(2, 13).value instanceof Date && ws.getCell(2, 13).value.toISOString().slice(0, 10) === "2026-10-20");
  assert.equal(ws.getCell(2, 14).numFmt, "dd-mmm-yyyy");
  assert.equal(ws.getCell(3, 12).value, "", "not on loan: empty");
  assert.equal(ws.autoFilter, "A1:P3");
  const { ws: plain } = await listRoundTrip({});
  assert.equal(plain.getCell(1, 12).value, "30D Utilization", "nobody on loan: the file is as before");
  const th = await X.buildListWorkbook(ExcelJS, { rows, today: "2026-10-20", lang: "th" });
  assert.equal(th.workbook.worksheets[0].getCell(1, 12).value, "ให้ยืมไปที่");
});

test("the Leader column: Leader on the mission's Leader, in teal, blank for the rest; Thai says หัวหน้าทีม", async () => {
  const rows = [row({ name: "Somchai", leader: true }), row({ name: "Pichai" })];
  const { ws } = await roundTrip({ columns: ["name", "mission", "leader"], rows });
  assert.deepEqual(headerOf(ws), ["Name", "TRIGO ID", "Mission", "Leader"]);
  assert.equal(ws.getCell(7, 4).value, "Leader");
  assert.equal(ws.getCell(7, 4).font.color.argb, "FF0F766E");
  assert.equal(ws.getCell(7, 4).font.bold, true);
  assert.equal(ws.getCell(8, 4).value, "");
  const th = await roundTrip({ lang: "th", columns: ["name", "leader"], rows });
  assert.equal(th.ws.getCell(7, 3).value, "หัวหน้าทีม");
});

test("the Leader column stays off the leave, Standby and On-call sheets", async () => {
  const { sheets } = await roundTripAll({ columns: X.ALL_KEYS, groups: GROUPS });
  for (const w of sheets.slice(1)) assert.ok(!headerOf(w).includes("Leader"), w.name);
});

test("km from Base: the straight-line distance a row carries, blank when it is not known", async () => {
  const { ws } = await roundTrip({ columns: ["name", "host", "km"], rows: [row({ name: "Somchai", km: 42 }), row({ name: "Pichai", km: "" })] });
  assert.deepEqual(headerOf(ws), ["Name", "TRIGO ID", "Host", "km from Base"]);
  assert.equal(ws.getCell(7, 4).value, 42);
  assert.ok(ws.getCell(8, 4).value === "" || ws.getCell(8, 4).value == null);
});
