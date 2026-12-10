/* The Export in the admins' workbook column order (Batch C3a). The admin team still keeps the "Mission List" workbook
   next to the app; this writes the missions back out in the same column order (A, B, C ... AM), English headers, one row
   per mission per suffix, so the two can be compared line by line for the Etraq double-check.

   The 8 Dec meeting kept 36 of the workbook's 41 columns: K Defect category, W MO/PO/QT type, Y Work Instruction Rev.,
   AN PO status and AO PO number are dropped, so they are not here. A value that is once per mission (the job details, the
   rates ...) is repeated on each suffix row of the mission, like the workbook does.

   No DOM and no database: app.js gathers the missions and hands them over; the same code runs in the browser (after ExcelJS
   is loaded, see vendor/exceljs.min.js) and in the node tests. Defines MissionWorkbook. */
"use strict";
(function (root) {
  const B = root.BulkEdit || (typeof require !== "undefined" ? require("./bulk-edit.js") : null);

  /* The kept columns, in the workbook's own order. `needs` says which part of the app a column comes from, so a column the
     database or the role cannot supply is left out of the file instead of coming out empty:
       details = the job details (migration-2026-12-09)   admin = the admin and invoicing fields (2026-12-10)
       rates = the rates and notes (the "Mission admin and rates" right)   fees = the fee and transport right
       suffix = the monthly suffix periods (2026-12-11) */
  const COLUMNS = [
    { letter: "A", key: "month", header: "Month", needs: "suffix", width: 12 },
    { letter: "B", key: "lastYear", header: "Mission No. (Last year)", width: 20 },
    { letter: "C", key: "number", header: "Mission No. (Current year)", width: 24 },
    { letter: "D", key: "dataEntry", header: "DATA ENTRY (Status)", needs: "admin", width: 14 },
    { letter: "E", key: "customerCode", header: "Customer Code (from ETRAQ)", needs: "details", width: 16 },
    { letter: "F", key: "customer", header: "Customer Name", width: 24 },
    { letter: "G", key: "partNumber", header: "Part Number", needs: "details", width: 22, wrap: true },
    { letter: "H", key: "partName", header: "Part Name", needs: "details", width: 24, wrap: true },
    { letter: "I", key: "description", header: "Problem/Activity description", needs: "details", width: 40, wrap: true },
    { letter: "J", key: "prescriber", header: "Prescriber", needs: "details", width: 20 },
    { letter: "L", key: "system", header: "System", needs: "details", width: 18 },
    { letter: "M", key: "subSystem", header: "Sub-system", needs: "details", width: 18 },
    { letter: "N", key: "missionType", header: "Mission Type", needs: "details", width: 28 },
    { letter: "O", key: "breakpoint", header: "Breakpoint", needs: "details", width: 16 },
    { letter: "P", key: "operation", header: "Types of Operation", needs: "details", width: 16 },
    { letter: "Q", key: "host", header: "Host / Location", width: 22, wrap: true },
    { letter: "R", key: "startDate", header: "Start date", width: 12, date: true },
    { letter: "S", key: "finishDate", header: "Finish date", width: 12, date: true },
    { letter: "T", key: "status", header: "Mission status (Status)", width: 14 },
    { letter: "U", key: "plan", header: "Mission status (Able to close (if non-continue))", needs: "suffix", width: 18 },
    { letter: "V", key: "moStatus", header: "MO/PO/QT (Status)", needs: "admin", width: 18 },
    { letter: "X", key: "wiStatus", header: "Work Instruction (Status)", needs: "details", width: 14 },
    { letter: "Z", key: "agreedPace", header: "Sorting speed (Agreed pace)", needs: "details", width: 16, wrap: true },
    { letter: "AA", key: "wishedPace", header: "Sorting speed (Wished pace)", needs: "details", width: 16, wrap: true },
    { letter: "AB", key: "customerContacts", header: "Customer contact", needs: "details", width: 30, wrap: true },
    { letter: "AC", key: "hostContacts", header: "Host contact", needs: "details", width: 30, wrap: true },
    { letter: "AD", key: "engineer", header: "Trigo responsible", width: 20 },
    { letter: "AE", key: "customerRates", header: "Rate for Customer (rate/hour)", needs: "rates", width: 26, wrap: true },
    { letter: "AF", key: "invoicingType", header: "Invoicing type", needs: "admin", width: 18 },
    { letter: "AG", key: "pieceRates", header: "Rate/Piece", needs: "rates", width: 26, wrap: true },
    { letter: "AH", key: "managementFee", header: "Management Fee / Day", needs: "fees", width: 20 },
    { letter: "AI", key: "transport", header: "Transportation and additional cost", needs: "fees", width: 28, wrap: true },
    { letter: "AJ", key: "rateProfile", header: "Rate Profile in ETRAQ", needs: "admin", width: 20 },
    { letter: "AK", key: "financeDocs", header: "Document sent to finance", needs: "admin", width: 30, wrap: true },
    { letter: "AL", key: "riskAnalysis", header: "Risk Analysis", needs: "admin", width: 30 },
    { letter: "AM", key: "remark", header: "Remark", needs: "rates", width: 44, wrap: true },
  ];
  /* what the Read me sheet says about the five columns the team dropped */
  const DROPPED = [
    ["K", "Defect category"], ["W", "MO/PO/QT (Type)"], ["Y", "Work Instruction (Rev.)"], ["AN", "PO Status"], ["AO", "PO Number"],
  ];

  const str = (v) => (v == null ? "" : String(v).trim());
  const lines = (list) => (list || []).map(str).filter(Boolean).join("\n");

  /* The columns this export can fill: `have` says which parts of the app exist and which the role may read. */
  function columnsFor(have) {
    const h = have || {};
    return COLUMNS.filter((c) => !c.needs || h[c.needs]);
  }

  /* the Part Number and Part Name cells: one line per part, the same line in both so the pair can be read across */
  function partNumbers(parts) {
    return lines((parts || []).map((p) => (p.no || "") + (p.note ? ` (${p.note})` : "")));
  }
  const partNames = (parts) => (parts || []).map((p) => str(p.name)).join("\n").replace(/^\n+|\n+$/g, "");

  /* the Mission status cell of one suffix row: the workbook said "Running" on rows long finished, so an old suffix of a
     mission that is still open says "Ended" here */
  function statusOf(m, period) {
    if (m.status === "closed") return "Closed";
    if (period && period.endsOn) return "Ended";
    return "Running";
  }

  /* Remark: the notes log, oldest first (who and when, then the text), and the invoice timing as its first line */
  function remarkOf(m) {
    const out = [];
    if (m.invoiceTiming) out.push(`Invoice timing: ${m.invoiceTiming}`);
    for (const n of m.notes || []) {
      const day = str(n.createdAt).slice(0, 10);
      out.push(`${[day, str(n.createdBy)].filter(Boolean).join(" ")}${day || n.createdBy ? ": " : ""}${str(n.body)}`);
    }
    return out.join("\n");
  }

  /* Document sent to finance: the ticked documents, then the remark at the end */
  function financeOf(m) {
    const docs = (m.financeDocs || []).map(str).filter(Boolean).join(", ");
    const remark = str(m.financeRemark);
    return docs && remark ? `${docs} — ${remark}` : docs || remark;
  }

  /* One mission and one of its suffix periods (or null) as a flat row keyed by column key. */
  function rowOf(m, period) {
    const d = m;
    return {
      month: period && period.month ? period.month : "",
      lastYear: str(m.previousNumber),
      number: period && period.suffix ? `${m.number}.${period.suffix}` : m.number,
      dataEntry: str(d.dataEntry),
      customerCode: str(d.customerCode),
      customer: str(m.customer),
      partNumber: partNumbers(d.parts),
      partName: partNames(d.parts),
      description: str(d.description),
      prescriber: str(d.prescriber),
      system: str(d.system),
      subSystem: str(d.subSystem),
      missionType: str(d.missionType),
      breakpoint: B ? B.breakpointText(d.breakpoint) : "",
      operation: str(d.operation),
      host: (m.hosts || []).filter(Boolean).join(", "),
      startDate: m.openedOn || "",
      finishDate: m.closedOn || "",
      status: statusOf(m, period),
      plan: period ? (period.plan === "close" ? "Close" : "Continue") : "",
      moStatus: str(d.moStatus),
      wiStatus: str(d.wiStatus),
      agreedPace: B ? B.paceText(d.agreedPace) : "",
      wishedPace: B ? B.paceText(d.wishedPace) : "",
      customerContacts: B ? B.contactsText(d.customerContacts) : "",
      hostContacts: B ? B.contactsText(m.hostContacts) : "",
      engineer: str(m.engineer),
      customerRates: B ? B.ratesText(m.customerRates) : "",
      invoicingType: str(d.invoicingType),
      pieceRates: B ? B.ratesText(m.pieceRates) : "",
      managementFee: str(m.managementFee),
      transport: str(m.transport),
      rateProfile: str(d.rateProfile),
      financeDocs: financeOf(d),
      riskAnalysis: str(d.riskAnalysis),
      remark: remarkOf(m),
    };
  }

  /* The rows: one per mission per suffix, oldest suffix first, missions in number order. A mission with no suffix yet
     (the suffix is the admins' step, so a new mission may not have one) still gets one row, with the suffix cells empty. */
  function buildRows(missions, opts) {
    const useSuffix = !opts || opts.suffix !== false;
    const list = (missions || []).slice().sort((a, b) => (a.number < b.number ? -1 : a.number > b.number ? 1 : 0));
    const out = [];
    for (const m of list) {
      const periods = (useSuffix ? (m.periods || []) : []).slice().sort((a, b) => (a.suffix < b.suffix ? -1 : a.suffix > b.suffix ? 1 : 0));
      if (!periods.length) out.push(rowOf(m, null));
      else for (const p of periods) out.push(rowOf(m, p));
    }
    return out;
  }

  const readme = (cols, have, count, rowCount, generated) => {
    const left = [];
    if (!have.details) left.push("the job details (needs the 9 Dec database update)");
    if (!have.admin) left.push("the admin and invoicing fields (needs the 10 Dec database update)");
    if (!have.suffix) left.push("the monthly suffix columns A and U, and the suffix in C (needs the 11 Dec database update)");
    if (!have.rates) left.push("Rate for Customer, Rate/Piece and Remark (your role does not have the Mission admin and rates right)");
    if (!have.fees) left.push("Management Fee / Day and Transportation (your role does not have the Mission fee and transport right)");
    return [
      ["Missions in the workbook's column order"],
      [`${count} missions, ${rowCount} rows, ${cols.length} columns. Made ${generated}.`],
      [],
      ["How to read it"],
      ["One row per mission per suffix, like the workbook. Mission No. (Current year) is the yearly number with the suffix (BANGN.26.0007.AC); a mission with no suffix yet has the yearly number alone."],
      ["Values that are once per mission (the job details, the rates, the documents sent to finance ...) repeat on each suffix row of the mission."],
      ["Mission status: Running = open and its latest suffix; Ended = an earlier suffix of a mission that is still open; Closed = the mission is closed."],
      ["Able to close (if non-continue): Continue or Close, the choice made for the suffix at month end."],
      ["Part Number and Part Name: one part per line; the same line in both columns is the same part."],
      ["Remark: the invoice timing, then the notes, oldest first, with who wrote each and when."],
      [],
      ["Columns left out, as the admin team decided on 8 December"],
      ...DROPPED.map(([l, n]) => [`${l}  ${n}`]),
      ...(left.length ? [[], ["Also left out of this file"], ...left.map((x) => [x])] : []),
    ];
  };

  /* The workbook: the Missions sheet and a Read me sheet. `missions` is what app.js gathered; `have` says which parts of the
     app exist and which this role may read (details, admin, suffix, rates, fees). Returns { workbook, summary }. */
  async function buildWorkbook(ExcelJS, { missions, have, generated }) {
    const h = have || {};
    const cols = columnsFor(h);
    const rows = buildRows(missions, { suffix: !!h.suffix });
    const wb = new ExcelJS.Workbook();
    wb.creator = "TRIGO Manpower Board";
    wb.created = new Date();
    const ws = wb.addWorksheet("Missions", { views: [{ state: "frozen", xSplit: cols.findIndex((c) => c.key === "number") + 1 || 1, ySplit: 1 }] });
    ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width || 16 }));
    const head = ws.getRow(1);
    head.font = { bold: true, color: { argb: "FFFFFFFF" } };
    head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0B2A4A" } };
    head.alignment = { vertical: "middle", wrapText: true };
    head.height = 32;
    for (const r of rows) {
      const cells = {};
      for (const c of cols) {
        let v = r[c.key];
        if ((c.date || c.key === "month") && v) v = new Date(`${String(v).slice(0, 10)}T00:00:00Z`);
        cells[c.key] = v === "" ? null : v;
      }
      ws.addRow(cells);
    }
    cols.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      if (c.date) col.numFmt = "yyyy-mm-dd";
      if (c.key === "month") col.numFmt = "mmm yyyy";
      if (c.wrap) col.alignment = { vertical: "top", wrapText: true };
      else col.alignment = { vertical: "top" };
    });
    head.alignment = { vertical: "middle", wrapText: true };
    if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
    const note = wb.addWorksheet("Read me");
    note.getColumn(1).width = 120;
    const count = new Set((missions || []).map((m) => m.number)).size;
    readme(cols, h, count, rows.length, generated || "").forEach((line, i) => {
      const cell = note.getCell(i + 1, 1);
      cell.value = line[0] || null;
      cell.alignment = { wrapText: true, vertical: "top" };
      if (i === 0 || ["How to read it", "Columns left out, as the admin team decided on 8 December", "Also left out of this file"].includes(line[0])) cell.font = { bold: true };
    });
    return { workbook: wb, summary: { missions: count, rows: rows.length, columns: cols.map((c) => c.letter) } };
  }

  const api = { COLUMNS, DROPPED, columnsFor, buildRows, rowOf, statusOf, remarkOf, financeOf, partNumbers, partNames, buildWorkbook };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.MissionWorkbook = api;
})(globalThis);
