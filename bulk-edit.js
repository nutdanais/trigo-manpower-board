/* Bulk edit by file: export a list, change many rows in a spreadsheet, upload it
   back and review exactly what would change before anything is written.

   This file is pure logic (no DOM, no network) so it can be tested in node:
     - building the edit template (Excel) from the rows the app holds;
     - reading a file back (an Excel worksheet) into a table;
     - planning: matching every row to an existing record, validating every
       cell, and producing the per-field "from -> to" diff the preview shows.
   Nothing here writes. app.js shows the plan and cloud.js applies it.

   Rules the design rests on (README, "Bulk edit by file"):
     * Rows are matched on a hidden-in-plain-sight ID column first, then on the
       name, so a rename is possible and a typo never silently becomes a new
       person. Hosts have no id: the name IS the host.
     * Only columns that are in the file are touched. A column that is there
       with a blank cell CLEARS an optional field (position, mobile number,
       start date); a column that is missing leaves it alone. A blank
       "On the board from" also leaves it alone - clearing it would make a
       person count on every past day.
     * Rows missing from the file are never deleted or deactivated.
     * Any row with a problem is reported and skipped; the rest can still be
       applied, and re-uploading the corrected file only changes what still
       differs (it is idempotent). */
(function (root) {
  "use strict";

  const EmployeeId = (typeof module !== "undefined" && module.exports) ? require("./employee-id.js") : root.EmployeeId;
  const MissionNumber = (typeof module !== "undefined" && module.exports) ? require("./mission-number.js") : root.MissionNumber;

  /* ---------- small helpers ---------- */
  const norm = (s) => String(s == null ? "" : s).normalize("NFC").replace(/\s+/g, " ").trim();
  const lower = (s) => norm(s).toLowerCase();
  /* "Start date (optional)" and "start date *" both mean "start date" */
  const headerKey = (s) => lower(s).replace(/\s*[(\[].*?[)\]]\s*$/, "").replace(/\s*\*+$/, "").trim();

  /* a cell as the spreadsheet library hands it back -> a plain value. Rich text,
     hyperlinks and formulas all arrive as objects. */
  function plain(v) {
    if (v == null) return "";
    if (v instanceof Date) return v;
    if (typeof v === "number" || typeof v === "string") return v;
    if (typeof v === "boolean") return String(v);
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join("");
    if (v.result !== undefined) return plain(v.result);
    if (v.text !== undefined) return plain(v.text);
    if (v.error) return "";
    return String(v);
  }
  const str = (v) => { const p = plain(v); return p instanceof Date ? "" : norm(p); };

  /* an Excel worksheet -> rows of plain values; row N of the array is row N of
     the sheet, so "row 14" in a message is row 14 in the file */
  function rowsFromWorksheet(ws) {
    const out = [];
    for (let r = 1; r <= ws.rowCount; r++) {
      const vals = ws.getRow(r).values || [];
      const cells = [];
      for (let c = 1; c < vals.length; c++) cells.push(plain(vals[c]));
      out.push(cells);
    }
    return out;
  }

  /* ---------- columns ---------- */
  const EMP_COLUMNS = [
    { key: "id",        label: "ID",                 aliases: ["id", "employee id"], width: 12 },
    { key: "name",      label: "Thai name",          aliases: ["name", "employee name", "thai name", "name (thai)", "ชื่อ", "ชื่อไทย", "ชื่อ (ไทย)"], width: 30 },
    { key: "nameEn",    label: "English name",       aliases: ["english name", "name (english)", "eng name", "ชื่ออังกฤษ", "ชื่อ (อังกฤษ)"], width: 30 },
    { key: "trigoId",   label: "TRIGO ID",           aliases: ["trigo id", "trigoid", "trigo", "employee code", "รหัสพนักงาน", "รหัส trigo"], width: 12 },
    { key: "contract",  label: "Contract type",      aliases: ["contract type", "contract", "ประเภทสัญญา"], width: 15 },
    { key: "oncallTerms", label: "On-call terms",    aliases: ["on-call terms", "oncall terms", "on call terms", "terms", "รูปแบบจ้างออนคอล", "รูปแบบการจ้าง"], width: 15 },
    { key: "position",  label: "Position",           aliases: ["position", "ตำแหน่ง"], width: 24 },
    { key: "phone",     label: "Mobile number",      aliases: ["mobile number", "mobile", "phone", "เบอร์มือถือ"], width: 16 },
    { key: "startDate", label: "Start date",         aliases: ["start date", "วันที่เริ่มงาน"], width: 14 },
    { key: "addedOn",   label: "On the board from",  aliases: ["on the board from", "added on", "on board from"], width: 18 },
    { key: "area",      label: "Service area",       aliases: ["service area", "area", "พื้นที่บริการ"], width: 16 },
    { key: "board",     label: "Board",              aliases: ["board", "current board", "บอร์ด", "บอร์ดปัจจุบัน"], width: 18 },
    { key: "status",    label: "Status",             aliases: ["status", "สถานะ"], width: 12 },
  ];
  const HOST_COLUMNS = [
    { key: "name",     label: "Host name",        aliases: ["host name", "host", "name"], width: 32 },
    { key: "status",   label: "Status",           aliases: ["status"], width: 12 },
    { key: "location", label: "Location",         aliases: ["location"], width: 34 },
    { key: "mapUrl",   label: "Google Maps link", aliases: ["google maps link", "map link", "map url", "maps link"], width: 40 },
    { key: "area",     label: "Service area",     aliases: ["service area", "area"], width: 16 },
    { key: "note",     label: "Note",             aliases: ["note", "notes", "remark"], width: 36 },
  ];
  /* The Missions tab (migration-2026-11-09): one row per board + mission number + shift.
     "Last year's number" is shown for reference and never read back. */
  const MISSION_COLUMNS = [
    { key: "id",        label: "ID",                     aliases: ["id"], width: 12 },
    { key: "board",     label: "Board",                  aliases: ["board", "บอร์ด"], width: 16 },
    { key: "number",    label: "Mission number",         aliases: ["mission number", "mission no.", "mission no", "number", "เลขมิชชั่น"], width: 18 },
    { key: "shift",     label: "Shift",                  aliases: ["shift", "กะ"], width: 9 },
    { key: "customer",  label: "Customer",               aliases: ["customer", "customer name", "ลูกค้า"], width: 32 },
    { key: "host",      label: "Host",                   aliases: ["host", "host / location", "host/location", "โฮสต์"], width: 30 },
    { key: "engineer",  label: "Trigo responsible",      aliases: ["trigo responsible", "engineer", "วิศวกร"], width: 20 },
    { key: "startTime", label: "Start time",             aliases: ["start time", "from"], width: 10 },
    { key: "endTime",   label: "End time",               aliases: ["end time", "to"], width: 10 },
    { key: "openedOn",  label: "Start date",             aliases: ["start date", "วันที่เริ่ม"], width: 13 },
    { key: "status",    label: "Status",                 aliases: ["status", "mission status", "สถานะ"], width: 10 },
    { key: "closedOn",  label: "Finish date",            aliases: ["finish date", "last working day", "closed on"], width: 13 },
    { key: "lastYear",  label: "Last year's number",     aliases: ["last year's number", "mission no. (last year)", "last year"], width: 18 },
    { key: "newNumber", label: "New number (next year)", aliases: ["new number (next year)", "new number", "new-year number"], width: 22 },
  ];

  /* The job details of a mission (migration-2026-12-09), once per mission. They are only in the file when the database has them
     (ctx.details): see missionColumns(). A cell with several lines (parts, paces, contacts) has one entry per line. */
  const MISSION_DETAIL_COLUMNS = [
    { key: "customerCode",     label: "Customer code",          aliases: ["customer code", "customer code (from etraq)", "etraq code"], width: 16 },
    { key: "prescriber",       label: "Prescriber",             aliases: ["prescriber"], width: 22 },
    { key: "parts",            label: "Part numbers",           aliases: ["part numbers", "part number", "part no", "parts", "part name"], width: 34 },
    { key: "description",      label: "Problem / activity",     aliases: ["problem / activity", "problem/activity description", "problem activity", "description"], width: 44 },
    { key: "system",           label: "System",                 aliases: ["system"], width: 18 },
    { key: "subSystem",        label: "Sub-system",             aliases: ["sub-system", "sub system", "subsystem"], width: 20 },
    { key: "missionType",      label: "Mission type",           aliases: ["mission type"], width: 34 },
    { key: "operation",        label: "Type of operation",      aliases: ["type of operation", "types of operation", "operation"], width: 18 },
    { key: "breakpoint",       label: "Breakpoint",             aliases: ["breakpoint"], width: 16 },
    { key: "agreedPace",       label: "Agreed pace",            aliases: ["agreed pace", "sorting speed (agreed pace)", "sorting speed agreed"], width: 22 },
    { key: "wishedPace",       label: "Wished pace",            aliases: ["wished pace", "sorting speed (wished pace)", "sorting speed wished"], width: 22 },
    { key: "customerContacts", label: "Customer contact",       aliases: ["customer contact", "customer contacts"], width: 34 },
    { key: "wiStatus",         label: "Work Instruction",       aliases: ["work instruction", "work instruction (status)", "work instruction status", "wi status"], width: 16 },
  ];
  const WI_STATUSES = ["Uploaded", "Waiting", "N/A"];
  /* The admin and invoicing details (migration-2026-12-10), once per mission, only for a role that may change them (ctx.admin).
     The rates are read and written through ctx.moneyFor(number) and the rates table. The management fee and the transport have a right
     of their own (Mission fee and transport, ctx.fees): an Engineer may read them, and a role may be given the right to change them. */
  const MISSION_ADMIN_COLUMNS = [
    { key: "dataEntry",     label: "DATA ENTRY",                         aliases: ["data entry", "data entry (status)"], width: 14 },
    { key: "moStatus",      label: "MO / PO / QT status",                aliases: ["mo / po / qt status", "mo/po/qt status", "mo/po/qt (status)", "mo status"], width: 28 },
    { key: "financeDocs",   label: "Documents sent to finance",          aliases: ["documents sent to finance", "document sent to finance"], width: 28 },
    { key: "financeRemark", label: "Finance remark",                     aliases: ["finance remark"], width: 28 },
    { key: "invoicingType", label: "Invoicing type",                     aliases: ["invoicing type"], width: 18 },
    { key: "invoiceTiming", label: "Invoice timing",                     aliases: ["invoice timing"], width: 28 },
    { key: "rateProfile",   label: "Rate profile in ETRAQ",              aliases: ["rate profile in etraq", "rate profile"], width: 24 },
    { key: "riskAnalysis",  label: "Risk analysis",                      aliases: ["risk analysis"], width: 30 },
    { key: "customerRates", label: "Rate for customer",                  aliases: ["rate for customer", "rate for customer (rate/hour)", "customer rate", "customer rates"], width: 34 },
    { key: "pieceRates",    label: "Rate/Piece",                         aliases: ["rate/piece", "rate / piece", "rate/price", "piece rate"], width: 30 },
  ];
  const MISSION_FEE_COLUMNS = [
    { key: "managementFee", label: "Management fee",                     aliases: ["management fee", "management fee / day"], width: 24 },
    { key: "transport",     label: "Transportation and additional cost", aliases: ["transportation and additional cost", "transport"], width: 34 },
  ];
  const ADMIN_MONEY = ["customerRates", "pieceRates"];
  const FIN_DOCS = ["MO signed", "PO", "QT", "Cost estimate"];
  const INVOICING_TYPES = ["Hourly", "Piece price", "Credit hours", "Not to be invoiced"];
  const DATA_ENTRIES = ["IN USED", "UNUSED"];
  const RATE_CURRENCIES = ["THB", "USD", "EUR", "CNY", "RMB"];
  const RATE_UNIT_WORDS = { hour: "hour", hr: "hour", h: "hour", hourly: "hour", day: "day", piece: "piece", pcs: "piece", pc: "piece", month: "month", fixed: "fixed" };
  const missionColumns = (withDetails, withAdmin, withFees) => (!withDetails ? MISSION_COLUMNS : [...MISSION_COLUMNS, ...MISSION_DETAIL_COLUMNS, ...(withAdmin ? MISSION_ADMIN_COLUMNS : []), ...(withFees ? MISSION_FEE_COLUMNS : [])]);

  /* ---------- Add new: the blank template's columns ----------
     A file made for adding, not a copy of the list: no ID, nothing that only an existing row has (Status, Finish date,
     last year's and next year's numbers, "On the board from"). A mission without its Etraq number yet is marked in the
     "Etraq number?" column; the app gives it the next temporary number of the site picked (MissionNumber.nextTemp). */
  const ETRAQ_HAVE = "I have it", ETRAQ_NOT_YET = "Not in Etraq yet";
  const MISSION_NEW_EXTRA = {
    etraq:  { key: "etraq",  label: "Etraq number?",       aliases: ["etraq number?", "etraq number", "etraq", "in etraq"], width: 18 },
    site:   { key: "site",   label: "Site code",           aliases: ["site code", "site"], width: 11 },
    sameAs: { key: "sameAs", label: "Same mission as row", aliases: ["same mission as row", "same as row", "same mission as"], width: 12 },
  };
  const REQUIRED_NEW = { employees: ["name", "contract", "board"], hosts: ["name"], missions: ["board", "etraq", "shift", "customer", "host"] };
  function newColumns(kind, ctx) {
    if (kind === "employees") return EMP_COLUMNS.filter((c) => !["id", "addedOn", "status"].includes(c.key));
    if (kind === "hosts") return HOST_COLUMNS.filter((c) => c.key !== "status");
    const base = MISSION_COLUMNS.filter((c) => !["id", "status", "closedOn", "lastYear", "newNumber"].includes(c.key));
    const out = [];
    for (const c of base) {
      if (c.key === "number") out.push(MISSION_NEW_EXTRA.etraq, c, MISSION_NEW_EXTRA.site, MISSION_NEW_EXTRA.sameAs);
      else out.push(c);
    }
    const d = ctx || {};
    return !d.details ? out : [...out, ...MISSION_DETAIL_COLUMNS, ...(d.admin ? MISSION_ADMIN_COLUMNS : []), ...(d.fees ? MISSION_FEE_COLUMNS : [])];
  }

  /* cell text <-> value, one pair for each details column that is more than a word */
  const cellLines = (v) => String(plain(v) instanceof Date ? "" : plain(v)).split(/\r?\n|;/).map((x) => x.replace(/[ \t]+/g, " ").trim()).filter(Boolean);
  const partsText = (parts) => (parts || []).map((p) => [p.no, p.name, p.note].some(Boolean) ? [p.no || "", p.name || "", p.note || ""].join(" | ").replace(/( \| )+$/, "") : "").filter(Boolean).join("\n");
  function parseParts(raw) {
    const out = [];
    for (const line of cellLines(raw)) {
      const bits = line.includes("|") ? line.split("|").map((x) => x.trim()) : [line.split(" ")[0], line.split(" ").slice(1).join(" ")];
      const p = { no: bits[0] || "", name: bits[1] || "", note: bits.slice(2).join(" ").trim() };
      if (p.no.length > 60 || p.name.length > 200 || p.note.length > 200) return { error: `Part numbers: "${line.slice(0, 40)}…" is too long` };
      if (p.no || p.name) out.push(p);
    }
    if (out.length > 100) return { error: "Part numbers: more than 100 parts" };
    return { value: out };
  }
  const paceText = (list) => (list || []).map((p) => (p.for ? p.for + ": " : "") + (typeof p.pace === "number" ? String(p.pace) : p.pace)).join("\n");
  function parsePace(raw, what) {
    const out = [];
    for (const line of cellLines(raw)) {
      const at = line.lastIndexOf(":");
      const forPart = at >= 0 ? line.slice(0, at).trim() : "";
      const text = (at >= 0 ? line.slice(at + 1) : line).trim().replace(/,/g, "").replace(/\s*(pcs|pieces)?\s*\/?\s*(hr|h|hour)?$/i, "");
      if (/^n\/?a$/i.test(text)) { out.push({ for: forPart, pace: "N/A" }); continue; }
      const n = Number(text);
      if (text === "" || !Number.isFinite(n) || n < 0) return { error: `${what}: "${line.slice(0, 40)}" is not a number of pieces per hour or N/A (for one part: "Part number: 250")` };
      out.push({ for: forPart, pace: n });
    }
    return { value: out };
  }
  const contactsText = (list) => (list || []).map((c) => (c.name && c.email ? `${c.name} <${c.email}>` : c.name || c.email || "")).filter(Boolean).join("\n");
  function parseContacts(raw) {
    const out = [];
    for (const line of cellLines(raw)) {
      const m = /^(.*?)\s*<([^<>]*)>\s*$/.exec(line);
      let name = m ? m[1].trim() : line, email = m ? m[2].trim() : "";
      if (!m && /@/.test(line)) { const parts = line.split(/[,\s]+/).filter(Boolean); email = parts.find((x) => x.includes("@")) || ""; name = parts.filter((x) => x !== email).join(" "); }
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: `Customer contact: "${email}" is not an email address` };
      if (name.length > 120 || email.length > 160) return { error: "Customer contact: a name or email is too long" };
      if (name || email) out.push({ name, email });
    }
    if (out.length > 20) return { error: "Customer contact: more than 20 contacts" };
    return { value: out };
  }
  const breakpointText = (b) => (!b ? "" : b.tbc ? "TBC" : b.qty == null ? "" : (Number(b.qty).toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 6 }) + (b.unit ? " " + b.unit : "")));
  function parseBreakpoint(raw) {
    const t = str(raw);
    if (!t) return { value: { qty: null, unit: "", tbc: false } };
    if (/^tbc$/i.test(t)) return { value: { qty: null, unit: "", tbc: true } };
    const m = /^([0-9][0-9,]*(?:\.[0-9]+)?)\s*(.*)$/.exec(t);
    if (!m) return { error: `Breakpoint: "${t.slice(0, 40)}" is not a quantity with its unit (5000 pcs) or TBC` };
    if (m[2].length > 30) return { error: "Breakpoint: the unit is longer than 30 characters" };
    return { value: { qty: Number(m[1].replace(/,/g, "")), unit: m[2].trim(), tbc: false } };
  }
  function parseWiStatus(raw) {
    const t = lower(str(raw));
    if (!t) return { value: null };
    // "Received" is what the workbook says today; it is Uploaded here
    if (["uploaded", "received", "done", "ok"].includes(t)) return { value: "Uploaded" };
    if (["waiting", "wait", "pending"].includes(t)) return { value: "Waiting" };
    if (["n/a", "na", "none", "not applicable"].includes(t)) return { value: "N/A" };
    return { error: `Work Instruction "${str(raw)}" must be Uploaded, Waiting or N/A` };
  }
  /* a rate line is "Inspector: 210 THB/hour"; the currency defaults to THB and the unit to the column's own (hour, piece) */
  const ratesText = (list) => (list || []).map((r) => `${r.label ? r.label + ": " : ""}${r.amount}${r.currency ? " " + r.currency : ""}${r.unit ? "/" + r.unit : ""}`).join("\n");
  function parseRates(raw, what, defUnit) {
    const out = [];
    for (const line of cellLines(raw)) {
      const at = line.lastIndexOf(":");
      const label = at >= 0 ? line.slice(0, at).trim() : "";
      const rest = (at >= 0 ? line.slice(at + 1) : line).trim();
      const m = /^([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:((?!per\b)[A-Za-z]{3})\b)?\s*(?:\/|per\s+)?\s*([A-Za-z]+)?$/i.exec(rest);
      if (!m) return { error: `${what}: "${line.slice(0, 40)}" is not an amount (for example "Inspector: 210 THB/hour")` };
      const currency = (m[2] || "THB").toUpperCase();
      if (!RATE_CURRENCIES.includes(currency)) return { error: `${what}: "${currency}" is not a currency (${RATE_CURRENCIES.join(", ")})` };
      const unit = m[3] ? RATE_UNIT_WORDS[m[3].toLowerCase()] : defUnit;
      if (!unit) return { error: `${what}: "${m[3]}" is not a unit (hour, day, piece, month or fixed)` };
      if (label.length > 120) return { error: `${what}: a label is longer than 120 characters` };
      out.push({ label, amount: Number(m[1].replace(/,/g, "")), currency, unit });
    }
    if (out.length > 50) return { error: `${what}: more than 50 lines` };
    return { value: out };
  }
  const adminOf = (r, ctx) => {
    const m = (ctx && ctx.moneyFor && ctx.moneyFor(r.number)) || {};
    return {
      dataEntry: r.dataEntry || "", moStatus: r.moStatus || "", financeDocs: r.financeDocs || [], financeRemark: r.financeRemark || "",
      invoicingType: r.invoicingType || "", invoiceTiming: r.invoiceTiming || "", rateProfile: r.rateProfile || "", riskAnalysis: r.riskAnalysis || "",
      customerRates: m.customerRates || [], pieceRates: m.pieceRates || [],
    };
  };
  const feesOf = (r, ctx) => {
    const m = (ctx && ctx.moneyFor && ctx.moneyFor(r.number)) || {};
    return { managementFee: m.managementFee || "", transport: m.transport || "" };
  };
  const ADMIN_TEXT = { financeDocs: (l) => (l || []).join("\n"), customerRates: ratesText, pieceRates: ratesText };
  const ADMIN_LABEL = Object.fromEntries([...MISSION_ADMIN_COLUMNS, ...MISSION_FEE_COLUMNS].map((c) => [c.key, c.label]));
  const detailsOf = (r) => ({
    customerCode: r.customerCode || "", prescriber: r.prescriber || "", description: r.description || "", parts: r.parts || [],
    system: r.system || "", subSystem: r.subSystem || "", missionType: r.missionType || "", operation: r.operation || "",
    breakpoint: r.breakpoint || { qty: null, unit: "", tbc: false }, agreedPace: r.agreedPace || [], wishedPace: r.wishedPace || [],
    customerContacts: r.customerContacts || [], wiStatus: r.wiStatus || "Waiting",
  });
  const DETAIL_TEXT = { parts: partsText, agreedPace: paceText, wishedPace: paceText, customerContacts: contactsText, breakpoint: breakpointText };

  /* Find the header row (a banner or a few blank lines above it is fine) and
     read every row under it. rows2d: arrays of cell values. */
  function readTable(rows2d, columns, opts = {}) {
    const alias = new Map();
    // a header is first matched as typed ("Name (English)" is the English name), then without a
    // trailing "(note)" like "Start date (dd/mm/yyyy)"
    const exact = new Map();
    const asTyped = (s) => lower(s).replace(/\s+/g, " ").trim();
    for (const c of columns) for (const a of [c.label, ...c.aliases]) { if (headerKey(a) === asTyped(a)) alias.set(headerKey(a), c.key); exact.set(asTyped(a), c.key); }
    let headerAt = -1, colIndex = null, ignored = [];
    for (let r = 0; r < Math.min(rows2d.length, 15); r++) {
      const map = {}, extra = [];
      (rows2d[r] || []).forEach((cell, i) => {
        const h = headerKey(str(cell));
        if (!h) return;
        const k = exact.get(asTyped(str(cell))) || alias.get(h);
        if (k && !(k in map)) map[k] = i;
        else if (h !== "problem") extra.push(norm(str(cell))); // "Problem" is the column the review adds (markProblems)
      });
      if ((opts.key || "name") in map && Object.keys(map).length >= 2) { headerAt = r; colIndex = map; ignored = extra; break; }
    }
    if (headerAt < 0) {
      return { cols: new Set(), records: [], ignored: [], fatal: [`Could not find a header row with at least a ${opts.keyLabel || "Thai name (or Name)"} column and one more known column. Use the template from the Download button.`] };
    }
    const records = [];
    for (let r = headerAt + 1; r < rows2d.length; r++) {
      const cells = {};
      let any = false;
      for (const [k, i] of Object.entries(colIndex)) {
        const v = (rows2d[r] || [])[i];
        cells[k] = v === undefined ? "" : v;
        if (str(v) !== "" || v instanceof Date) any = true;
      }
      if (any) records.push({ rowNumber: r + 1, cells });
    }
    const max = opts.maxRows || 5000;
    if (records.length > max) return { cols: new Set(Object.keys(colIndex)), records: [], ignored, fatal: [`The file has ${records.length} rows; the limit is ${max} per upload. Split it into smaller files.`] };
    return { cols: new Set(Object.keys(colIndex)), records, ignored, fatal: [], headerRow: headerAt + 1 };
  }

  /* ---------- cell parsers: each returns { value, warn? } or { error } ---------- */
  const THAI_POSITION = {
    inspector: "ผู้ตรวจสอบ", senior_inspector: "ผู้ตรวจสอบอาวุโส", technician: "ช่างเทคนิค",
    team_leader: "หัวหน้าทีม", assistant_site_engineer: "ผู้ช่วยวิศวกรหน้างาน",
  };
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const pad2 = (n) => String(n).padStart(2, "0");

  function isoOrNull(y, m, d) {
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad2(m)}-${pad2(d)}` : null;
  }
  /* ISO, 2023-04-20 / 2023/04/20, 20-Apr-2023 (the app's own display), and
     day-first 20/04/2023 (never month-first: this is a Thai workplace). A
     Buddhist-era year (2566) is converted and flagged. Real Excel date cells
     arrive as Date objects at UTC midnight. */
  function parseDate(raw) {
    const p = plain(raw);
    if (p === "") return { value: "" };
    let y, m, d, warn = "";
    if (p instanceof Date) { y = p.getUTCFullYear(); m = p.getUTCMonth() + 1; d = p.getUTCDate(); }
    else if (typeof p === "number") {
      if (p < 20000 || p > 80000) return { error: `"${p}" is not a date` };
      const t = new Date(Date.UTC(1899, 11, 30) + Math.round(p) * 86400000);
      y = t.getUTCFullYear(); m = t.getUTCMonth() + 1; d = t.getUTCDate();
    } else {
      const s = norm(p);
      let x;
      if ((x = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) { y = +x[1]; m = +x[2]; d = +x[3]; }
      else if ((x = /^(\d{1,2})[-/ .]([A-Za-z]{3,9})[-/ .,]*(\d{4})$/.exec(s)) && MONTHS[x[2].slice(0, 3).toLowerCase()]) { d = +x[1]; m = MONTHS[x[2].slice(0, 3).toLowerCase()]; y = +x[3]; }
      else if ((x = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) { d = +x[1]; m = +x[2]; y = +x[3]; }
      else return { error: `"${s}" is not a date (use 2023-04-20)` };
    }
    if (y >= 2400) { y -= 543; warn = "year read as Buddhist era (−543)"; }
    if (y < 1950 || y > 2100) return { error: `year ${y} is out of range` };
    const iso = isoOrNull(y, m, d);
    return iso ? { value: iso, warn } : { error: `${d}/${m}/${y} is not a real date` };
  }

  function parsePhone(raw) {
    const p = plain(raw);
    if (p === "") return { value: "" };
    if (p instanceof Date) return { error: "a date was found in the mobile number cell" };
    let s = typeof p === "number" ? String(Math.round(p)) : norm(p);
    let warn = "";
    // Excel turns 0812345678 into the number 812345678 when the cell is not text:
    // nine digits starting 6, 8 or 9 is a Thai mobile that lost its 0
    if (/^[689]\d{8}$/.test(s)) { s = "0" + s; warn = "leading 0 restored"; }
    if (s.length > 40) return { error: "mobile number is too long" };
    return { value: s, warn };
  }

  function parseContract(raw) {
    const s = lower(str(raw));
    if (!s) return { error: "Contract type is empty" };
    if (["permanent", "perm", "ประจำ"].includes(s)) return { value: "permanent" };
    if (["on-call", "oncall", "on call", "ออนคอล"].includes(s)) return { value: "oncall" };
    return { error: `Contract type "${str(raw)}" must be Permanent or On-call` };
  }
  function parseStatus(raw) {
    const s = lower(str(raw));
    if (!s) return { value: null };   // blank = leave as it is (never silently deactivates)
    if (["active", "ใช้งาน", "yes", "true", "1"].includes(s)) return { value: true };
    if (["inactive", "ไม่ใช้งาน", "no", "false", "0", "archived"].includes(s)) return { value: false };
    return { error: `Status "${str(raw)}" must be Active or Inactive` };
  }
  function positionIndex(positions) {
    const m = new Map();
    for (const [k, p] of Object.entries(positions || {})) {
      for (const a of [k, k.replace(/_/g, " "), p.label, p.short, THAI_POSITION[k]]) if (a) m.set(lower(a), k);
    }
    return m;
  }
  const nameIndex = (items) => { const m = new Map(); for (const it of items) { const k = lower(it.name); if (!m.has(k)) m.set(k, it); } return m; };
  function parseHttpUrl(raw) {
    const s = str(raw);
    if (!s) return { value: "" };
    if (/^https?:\/\/\S+$/i.test(s)) return { value: s };
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return { error: "link must start with http:// or https://" };
    return { error: `"${s}" is not a web link (it must start with https://)` };
  }
  const limitText = (s, n, what) => (s.length > n ? { error: `${what} is longer than ${n} characters` } : { value: s });

  /* ---------- planning: employees ---------- */
  const CONTRACT_LABEL = { permanent: "Permanent", oncall: "On-call" };
  const TERMS_LABEL = { daily: "Daily", monthly: "Monthly" };
  /* On-call terms: Daily / Monthly (English or Thai), blank = not set */
  function parseTerms(v) {
    const s = lower(str(v));
    if (!s) return { value: "" };
    if (s === "daily" || s === "รายวัน" || s === "d") return { value: "daily" };
    if (s === "monthly" || s === "รายเดือน" || s === "m") return { value: "monthly" };
    return { error: `On-call terms "${str(v)}" must be Daily, Monthly or blank` };
  }

  /* ctx: { employees:[{id,name,contract,position,phone,startDate,addedOn,areaId,boardId,active}],
            areas:[{id,name}], boards:[{id,name}], positions:{key:{label,short}} }
     -> { rows:[{rowNumber, kind:"update"|"create"|"same"|"error", id, name, changes, patch, create, errors, warnings}],
          counts, fatal, ignored } */
  function planEmployees(table, ctx) {
    const emps = ctx.employees || [];
    const res = { rows: [], counts: {}, fatal: [...(table.fatal || [])], ignored: table.ignored || [], cols: table.cols };
    if (res.fatal.length) return finish(res);
    const has = (k) => table.cols.has(k);
    const areaByName = nameIndex(ctx.areas || []), boardByName = nameIndex(ctx.boards || []);
    const posIdx = positionIndex(ctx.positions);
    const areaName = (id) => ((ctx.areas || []).find((a) => a.id === id) || {}).name || "";
    const boardName = (id) => ((ctx.boards || []).find((b) => b.id === id) || {}).name || "";
    const posLabel = (k) => (k && ctx.positions && ctx.positions[k] ? ctx.positions[k].label : k || "");
    const byId = new Map(emps.map((e) => [e.id, e]));
    const byTrigo = new Map(emps.filter((e) => e.trigoId).map((e) => [e.trigoId.toUpperCase(), e]));
    const byNameKey = new Map();
    for (const e of emps) { const k = lower(e.name); if (!byNameKey.has(k)) byNameKey.set(k, []); byNameKey.get(k).push(e); }
    const claimed = new Map();   // employee id -> first row that matched them

    for (const rec of table.records) {
      const c = rec.cells;
      const row = { rowNumber: rec.rowNumber, kind: "", id: null, name: "", changes: [], patch: {}, create: null, errors: [], warnings: [] };
      res.rows.push(row);
      const err = (m) => row.errors.push(m);
      const name = norm(str(c.name));
      row.name = name;
      if (!name) { err("Name is empty"); row.kind = "error"; continue; }
      if (name.length > 200) { err("Name is longer than 200 characters"); row.kind = "error"; continue; }

      // --- who is this row? ---  the ID column first, then the TRIGO ID, then the name
      let cur = null;
      const idRaw = has("id") ? str(c.id) : "";
      const tidRaw = has("trigoId") ? str(c.trigoId) : "";
      const tid = tidRaw ? EmployeeId.normalizeTrigoId(tidRaw) : "";
      if (tid === null) err(`TRIGO ID "${tidRaw}" must be the letter T and digits, like T329`);
      else if (idRaw) {
        cur = byId.get(idRaw) || byId.get(idRaw.toLowerCase()) || null;
        if (!cur) err("ID not found — was this person deleted? Clear the ID cell to add them as a new person.");
      } else {
        if (tid) cur = byTrigo.get(tid) || null;
        if (!cur) {
          const hits = byNameKey.get(lower(name)) || [];
          if (hits.length > 1) err(`${hits.length} existing employees are named "${name}" — fill in their TRIGO ID (or keep the ID column from the template) to tell them apart`);
          else if (hits.length === 1) {
            if (tid && hits[0].trigoId && hits[0].trigoId !== tid) err(`${hits[0].name} already has the TRIGO ID ${hits[0].trigoId}, but this row says ${tid} — is this a different person with the same name?`);
            else cur = hits[0];
          }
        }
      }
      if (row.errors.length) { row.kind = "error"; continue; }
      if (cur) {
        if (claimed.has(cur.id)) { err(`Same person as row ${claimed.get(cur.id)} — each person may appear once`); row.kind = "error"; continue; }
        claimed.set(cur.id, rec.rowNumber);
        row.id = cur.id;
        row.matched = true; // in the app already (Add new leaves it alone, whatever its cells say)
      }

      // --- every cell: parse, compare with what is stored ---
      const next = {};      // field -> parsed new value (only for columns in the file)
      const note = (r) => { if (r.warn) row.warnings.push(r.warn); };
      next.name = name;
      // English name: optional, an empty cell clears it
      if (has("nameEn")) {
        const en = norm(str(c.nameEn));
        if (en.length > 200) { err("English name is longer than 200 characters"); row.kind = "error"; continue; }
        next.nameEn = en;
      }
      // blank = leave the TRIGO ID as it is (clearing an identity by accident is worse than not clearing)
      if (tid) next.trigoId = tid;

      if (has("contract")) { const r = parseContract(c.contract); if (r.error) err(r.error); else next.contract = r.value; }
      // on-call terms belong to on-call people: a permanent person's are always cleared (a term typed
      // for one is dropped with a warning; one left over from being on-call is cleared quietly)
      if (has("oncallTerms")) { const r = parseTerms(c.oncallTerms); if (r.error) err(r.error); else next.oncallTerms = r.value; }
      const contractAfter = next.contract !== undefined ? next.contract : cur ? cur.contract : undefined;
      if (contractAfter !== "oncall") {
        if (next.oncallTerms) row.warnings.push("on-call terms are only kept for on-call people, so they are left empty");
        if (next.oncallTerms || (cur && cur.oncallTerms)) next.oncallTerms = "";
      }
      if (has("position")) {
        const s = str(c.position);
        if (!s) next.position = "";
        else { const k = posIdx.get(lower(s)); if (!k) err(`Position "${s}" is not one of: ${Object.values(ctx.positions || {}).map((p) => p.label).join(", ")}`); else next.position = k; }
      }
      if (has("phone")) { const r = parsePhone(c.phone); if (r.error) err(r.error); else { next.phone = r.value; note(r); } }
      if (has("startDate")) { const r = parseDate(c.startDate); if (r.error) err("Start date: " + r.error); else { next.startDate = r.value; note(r); } }
      // blank = leave as it is (unlike the other optional fields): clearing it would make
      // someone count on every past day, and a new person's blank cell is filled with today
      if (has("addedOn") && str(c.addedOn) !== "" || (has("addedOn") && plain(c.addedOn) instanceof Date)) {
        const r = parseDate(c.addedOn); if (r.error) err("On the board from: " + r.error); else { next.addedOn = r.value; note(r); }
      }
      if (has("area")) {
        const s = str(c.area);
        if (!s) {
          if (cur && cur.areaId) err("Service area is blank — pick one (it can't be cleared)");
          else next.areaId = null;
        } else {
          const a = areaByName.get(lower(s));
          if (!a) err(`Service area "${s}" does not exist (existing: ${(ctx.areas || []).map((x) => x.name).join(", ") || "none"})`);
          else next.areaId = a.id;
        }
      }
      if (has("board")) {
        const s = str(c.board);
        if (!s) err("Board is empty");
        else { const b = boardByName.get(lower(s)); if (!b) err(`Board "${s}" does not exist (existing: ${(ctx.boards || []).map((x) => x.name).join(", ")})`); else next.boardId = b.id; }
      }
      if (has("status")) { const r = parseStatus(c.status); if (r.error) err(r.error); else if (r.value !== null) next.active = r.value; }
      if (row.errors.length) { row.kind = "error"; continue; }

      if (cur) {
        const was = {
          name: norm(cur.name), nameEn: norm(cur.nameEn || ""), trigoId: cur.trigoId || "", contract: cur.contract, oncallTerms: cur.oncallTerms || "", position: cur.position || "", phone: cur.phone || "",
          startDate: cur.startDate || "", addedOn: cur.addedOn || "", areaId: cur.areaId || null, boardId: cur.boardId,
          active: cur.active !== false,
        };
        const label = {
          name: "Thai name", nameEn: "English name", trigoId: "TRIGO ID", contract: "Contract type", oncallTerms: "On-call terms", position: "Position", phone: "Mobile number", startDate: "Start date",
          addedOn: "On the board from", areaId: "Service area", boardId: "Board", active: "Status",
        };
        const text = {
          contract: (v) => CONTRACT_LABEL[v] || v, oncallTerms: (v) => TERMS_LABEL[v] || "", position: posLabel, areaId: areaName, boardId: boardName,
          active: (v) => (v ? "Active" : "Inactive"),
        };
        for (const f of Object.keys(next)) {
          if (next[f] === was[f]) continue;
          const t = text[f] || ((v) => v || "");
          row.changes.push({ field: f, label: label[f], from: t(was[f]), to: t(next[f]) });
          row.patch[f] = next[f];
        }
        row.kind = row.changes.length ? "update" : "same";
        // the name is the full name only: enforced when it is being changed, flagged when it is not yet
        const why = EmployeeId.checkFullName(next.name);
        if (why && next.name !== was.name) err(why);
        else if (why) row.warnings.push(why.charAt(0).toLowerCase() + why.slice(1));
        if (row.errors.length) { row.kind = "error"; row.changes = []; row.patch = {}; continue; }
      } else {
        // a new person needs the fields the New Employee form requires
        const why = EmployeeId.checkFullName(next.name);
        if (why) err(why);
        if (!has("contract") || next.contract === undefined) err("A new person needs a Contract type");
        if (!has("board") || next.boardId === undefined) err("A new person needs a Board");
        if (row.errors.length) { row.kind = "error"; continue; }
        row.create = {
          name, nameEn: next.nameEn || "", trigoId: next.trigoId || "", contract: next.contract, oncallTerms: next.contract === "oncall" ? next.oncallTerms || "" : "", position: next.position || "", phone: next.phone || "",
          startDate: next.startDate || "", addedOn: next.addedOn || "",   // blank addedOn = the database default (today)
          areaId: next.areaId || null, boardId: next.boardId, active: next.active !== false,
        };
        row.kind = "create";
      }
    }

    // --- identity must stay clean once everything is applied (a swap A<->B is fine) ---
    //   * a TRIGO ID belongs to one person;
    //   * two people may share a name only when both have a TRIGO ID.
    const fin = new Map();   // who -> { name, trigoId }
    for (const e of emps) fin.set(e.id, { name: norm(e.name), trigoId: (e.trigoId || "").toUpperCase() });
    for (const r of res.rows) {
      if (r.kind === "update") { const f = fin.get(r.id); if (r.patch.name !== undefined) f.name = r.patch.name; if (r.patch.trigoId !== undefined) f.trigoId = r.patch.trigoId; }
      else if (r.kind === "create") fin.set("row" + r.rowNumber, { name: r.create.name, trigoId: r.create.trigoId || "" });
    }
    const idOwners = new Map(), nameOwners = new Map();
    for (const [who, f] of fin) {
      if (f.trigoId) { if (!idOwners.has(f.trigoId)) idOwners.set(f.trigoId, []); idOwners.get(f.trigoId).push(who); }
      const k = lower(f.name);
      if (!nameOwners.has(k)) nameOwners.set(k, []);
      nameOwners.get(k).push(who);
    }
    for (const r of res.rows) {
      if (r.kind !== "update" && r.kind !== "create") continue;
      const who = r.kind === "create" ? "row" + r.rowNumber : r.id;
      const f = fin.get(who);
      const touchesName = r.kind === "create" || r.patch.name !== undefined;
      const touchesId = r.kind === "create" || r.patch.trigoId !== undefined;
      let bad = "";
      if (touchesId && f.trigoId && idOwners.get(f.trigoId).length > 1) bad = `The TRIGO ID ${f.trigoId} would belong to more than one person`;
      else if ((touchesName || touchesId) && (nameOwners.get(lower(f.name)) || []).some((w) => w !== who && !(f.trigoId && fin.get(w).trigoId))) {
        bad = `The name "${f.name}" would be shared with another employee — give both people their TRIGO ID`;
      }
      if (bad) { r.errors.push(bad); r.kind = "error"; r.changes = []; r.patch = {}; r.create = null; }
    }
    return finish(res);

    function finish(out) {
      const n = { update: 0, create: 0, same: 0, error: 0, moves: 0, clears: 0, deactivate: 0, reactivate: 0, noTrigoId: 0, shortName: 0, total: out.rows.length };
      for (const r of out.rows) {
        n[r.kind]++;
        if (r.kind !== "error") {
          const cur = r.id ? (emps.find((e) => e.id === r.id) || {}) : {};
          const tidAfter = r.kind === "create" ? r.create.trigoId : (r.patch && r.patch.trigoId !== undefined ? r.patch.trigoId : cur.trigoId);
          const nameAfter = r.kind === "create" ? r.create.name : (r.patch && r.patch.name !== undefined ? r.patch.name : cur.name);
          const contractAfter = r.kind === "create" ? r.create.contract : (r.patch && r.patch.contract !== undefined ? r.patch.contract : cur.contract);
          if (!tidAfter && contractAfter !== "oncall") n.noTrigoId++;   // on-call people are fine without a TRIGO ID
          if (EmployeeId.checkFullName(nameAfter)) n.shortName++;
        }
        for (const ch of r.changes) {
          if (ch.field === "boardId") n.moves++;
          if (ch.field === "active") ch.to === "Inactive" ? n.deactivate++ : n.reactivate++;
          if (ch.from && !ch.to && ["position", "phone", "startDate"].includes(ch.field)) n.clears++;
        }
      }
      out.counts = n;
      return out;
    }
  }

  /* ---------- planning: hosts ---------- */
  /* ctx: { hosts:[{name, hasRecord, location, mapUrl, areaId, archived, note}], areas:[{id,name}],
            similarKey?: (name) => string }   — the name is the key; a name that is not
     already in the list is a NEW host (the preview asks before creating those). */
  function planHosts(table, ctx) {
    const hosts = ctx.hosts || [];
    const res = { rows: [], counts: {}, fatal: [...(table.fatal || [])], ignored: table.ignored || [], cols: table.cols };
    const finish = () => {
      const n = { update: 0, create: 0, same: 0, error: 0, clears: 0, total: res.rows.length };
      for (const r of res.rows) { n[r.kind]++; for (const ch of r.changes) if (ch.from && !ch.to && ["location", "mapUrl", "note", "areaId"].includes(ch.field)) n.clears++; }
      res.counts = n;
      return res;
    };
    if (res.fatal.length) return finish();
    const has = (k) => table.cols.has(k);
    const areaByName = nameIndex(ctx.areas || []);
    const areaName = (id) => ((ctx.areas || []).find((a) => a.id === id) || {}).name || "";
    const exact = new Map(), folded = new Map();
    for (const h of hosts) {
      exact.set(norm(h.name), h);
      const k = lower(h.name);
      if (!folded.has(k)) folded.set(k, []);
      folded.get(k).push(h);
    }
    const claimed = new Map();
    for (const rec of table.records) {
      const c = rec.cells;
      const row = { rowNumber: rec.rowNumber, kind: "", name: norm(str(c.name)), changes: [], patch: {}, create: null, errors: [], warnings: [] };
      res.rows.push(row);
      const err = (m) => row.errors.push(m);
      if (!row.name) { err("Host name is empty"); row.kind = "error"; continue; }
      if (row.name.length > 200) { err("Host name is longer than 200 characters"); row.kind = "error"; continue; }

      let cur = exact.get(row.name) || null;
      if (!cur) {
        const hits = folded.get(lower(row.name)) || [];
        if (hits.length > 1) { err(`"${row.name}" matches ${hits.length} hosts that differ only by capital letters — use the exact name`); row.kind = "error"; continue; }
        if (hits.length === 1) { cur = hits[0]; row.warnings.push(`matched "${cur.name}" (capital letters differ)`); }
      }
      if (cur) {
        if (claimed.has(cur.name)) { err(`Same host as row ${claimed.get(cur.name)}`); row.kind = "error"; continue; }
        claimed.set(cur.name, rec.rowNumber);
        row.name = cur.name;
        row.matched = true;
      } else if ([...claimed.keys()].some((k) => lower(k) === lower(row.name)) || res.rows.some((r) => r !== row && r.kind === "create" && lower(r.name) === lower(row.name))) {
        err("This new host name appears twice in the file"); row.kind = "error"; continue;
      }

      const next = {};
      if (has("location")) { const r = limitText(str(plain(c.location)), 500, "Location"); if (r.error) err(r.error); else next.location = r.value; }
      if (has("mapUrl")) { const r = parseHttpUrl(c.mapUrl); if (r.error) err("Google Maps link: " + r.error); else next.mapUrl = r.value; }
      if (has("note")) { const r = limitText(norm(str(c.note)), 2000, "Note"); if (r.error) err(r.error); else next.note = r.value; }
      if (has("area")) {
        const s = str(c.area);
        if (!s) next.areaId = null;
        else { const a = areaByName.get(lower(s)); if (!a) err(`Service area "${s}" does not exist`); else next.areaId = a.id; }
      }
      if (has("status")) {
        const s = lower(str(c.status));
        if (s) {
          if (["active", "ใช้งาน"].includes(s)) next.archived = false;
          else if (["archived", "inactive", "ไม่ใช้งาน"].includes(s)) next.archived = true;
          else err(`Status "${str(c.status)}" must be Active or Archived`);
        }
      }
      if (row.errors.length) { row.kind = "error"; continue; }

      if (cur) {
        const was = { location: cur.location || "", mapUrl: cur.mapUrl || "", note: cur.note || "", areaId: cur.areaId || null, archived: !!cur.archived };
        const label = { location: "Location", mapUrl: "Google Maps link", note: "Note", areaId: "Service area", archived: "Status" };
        const text = { areaId: areaName, archived: (v) => (v ? "Archived" : "Active") };
        for (const f of Object.keys(next)) {
          if (next[f] === was[f]) continue;
          const t = text[f] || ((v) => v || "");
          row.changes.push({ field: f, label: label[f], from: t(was[f]), to: t(next[f]) });
          row.patch[f] = next[f];
        }
        // a host known only from its missions has no record yet: only write one if something is being set
        row.kind = row.changes.length ? "update" : "same";
      } else {
        row.create = { name: row.name, location: next.location || "", mapUrl: next.mapUrl || "", note: next.note || "", areaId: next.areaId || null, archived: !!next.archived };
        row.kind = "create";
        if (ctx.similarKey) {
          const k = ctx.similarKey(row.name);
          const twin = k && hosts.find((h) => ctx.similarKey(h.name) === k);
          if (twin) row.warnings.push(`looks like the existing host "${twin.name}" — fix the name if this is a typo`);
        }
      }
    }
    return finish();
  }

  /* ---------- planning: missions (the Missions tab, migration-2026-11-09) ---------- */
  /* ctx: { register:[{id, boardId, number, shift, customer, host, engineerId, startTime, endTime, openedOn, status, closedOn}],
            boards:[{id,name}], hosts:[name], engineers:[{id,label}], canReopen, canRenumber }
     A row is matched by its ID, then by board + mission number + shift. Changing Customer, Host,
     Trigo responsible or the hours changes the Missions list (what "Add to board" uses), not days
     already planned. Status Closed + a Finish date closes a mission; Open reopens one; the New
     number column gives a mission its next year's number from 1 January of that year. */
  const SHIFT_LABEL = { day: "Day", night: "Night" };
  function parseShift(raw) {
    const s = lower(str(raw));
    if (["day", "d", "กลางวัน", "เช้า"].includes(s)) return { value: "day" };
    if (["night", "n", "กลางคืน", "ดึก"].includes(s)) return { value: "night" };
    return { error: s ? `Shift "${str(raw)}" must be Day or Night` : "Shift is empty" };
  }
  function parseTime(raw) {
    const p = plain(raw);
    if (p === "") return { value: "" };
    if (p instanceof Date) return { value: pad2(p.getUTCHours()) + ":" + pad2(p.getUTCMinutes()) };
    if (typeof p === "number" && p >= 0 && p < 1) { const m = Math.round(p * 1440); return { value: pad2(Math.floor(m / 60) % 24) + ":" + pad2(m % 60) }; }
    const x = /^(\d{1,2})[:.](\d{2})(?::\d{2})?$/.exec(norm(String(p)));
    if (x && +x[1] < 24 && +x[2] < 60) return { value: pad2(+x[1]) + ":" + x[2] };
    return { error: `"${norm(String(p))}" is not a time (use 08:00)` };
  }
  function parseMissionStatus(raw) {
    const s = lower(str(raw));
    if (!s) return { value: null };
    if (["open", "running", "เปิด"].includes(s)) return { value: "open" };
    if (["closed", "finished", "ปิด", "ปิดแล้ว"].includes(s)) return { value: "closed" };
    return { error: `Status "${str(raw)}" must be Open or Closed` };
  }
  function planMissions(table, ctx) {
    const reg = ctx.register || [];
    const res = { rows: [], counts: {}, fatal: [...(table.fatal || [])], ignored: table.ignored || [], cols: table.cols };
    const finish = () => {
      const n = { update: 0, create: 0, same: 0, error: 0, clears: 0, close: 0, reopen: 0, renumber: 0, total: res.rows.length };
      for (const r of res.rows) {
        n[r.kind]++;
        if (r.kind === "update") { if (r.close) n.close++; if (r.reopen) n.reopen++; if (r.renumber) n.renumber++; }
      }
      res.counts = n;
      return res;
    };
    if (res.fatal.length) return finish();
    const has = (k) => table.cols.has(k);
    const boardByName = nameIndex(ctx.boards || []);
    const boardName = (id) => ((ctx.boards || []).find((b) => b.id === id) || {}).name || "";
    const hostByName = new Map((ctx.hosts || []).map((h) => [lower(h), h]));
    const engByLabel = new Map((ctx.engineers || []).map((e) => [lower(e.label), e]));
    const engLabel = (id) => ((ctx.engineers || []).find((e) => e.id === id) || {}).label || "";
    const byId = new Map(reg.map((r) => [r.id, r]));
    const keyOf = (b, n, sh) => b + "\u0001" + n + "\u0001" + sh;
    const byKey = new Map(reg.map((r) => [keyOf(r.boardId, MissionNumber.tidy(r.number), r.shift), r]));
    const claimed = new Map();
    const newKeys = new Map();
    const renumbers = new Map();   // old number -> { new, rowNumber }
    const detailsByNumber = new Map();   // number -> the job details a row gave it
    for (const rec of table.records) {
      const c = rec.cells;
      const row = { rowNumber: rec.rowNumber, kind: "", id: null, name: "", changes: [], patch: {}, create: null,
                    close: null, reopen: false, renumber: null, errors: [], warnings: [] };
      res.rows.push(row);
      const err = (m) => row.errors.push(m);
      const number = MissionNumber.tidy(str(c.number));
      row.name = number;
      // Add new (prepareNewMissions): what the Etraq number? / Site code / Same mission as row columns said
      if (rec.preErrors && rec.preErrors.length) { row.errors.push(...rec.preErrors); row.kind = "error"; continue; }
      if (rec.tempNumber) row.tempNumber = true;
      if (rec.sameAs) row.sameAs = rec.sameAs;
      if (!number) { err("Mission number is empty"); row.kind = "error"; continue; }

      // --- which mission is this row? the ID first, then board + number + shift ---
      let cur = null;
      const idRaw = has("id") ? str(c.id) : "";
      const bName = has("board") ? str(c.board) : "";
      const b = bName ? boardByName.get(lower(bName)) : null;
      if (bName && !b) err(`Board "${bName}" does not exist (existing: ${(ctx.boards || []).map((x) => x.name).join(", ")})`);
      const sh = has("shift") ? parseShift(c.shift) : { error: "Shift is empty" };
      if (idRaw) {
        cur = byId.get(idRaw) || null;
        if (!cur) err("ID not found — was this mission deleted? Clear the ID cell to add it as a new mission.");
      } else if (b && !sh.error) {
        cur = byKey.get(keyOf(b.id, number, sh.value)) || null;
      }
      if (row.errors.length) { row.kind = "error"; continue; }
      if (cur) {
        if (claimed.has(cur.id)) { err(`Same mission as row ${claimed.get(cur.id)} — each mission may appear once`); row.kind = "error"; continue; }
        claimed.set(cur.id, rec.rowNumber);
        row.id = cur.id;
        row.matched = true;
        row.name = cur.number + " · " + SHIFT_LABEL[cur.shift] + " · " + boardName(cur.boardId);
        if (number !== MissionNumber.tidy(cur.number)) err(`The Mission number is how a row is matched: put next year's number in "New number (next year)" instead of changing ${cur.number}`);
        if (b && b.id !== cur.boardId) err(`A mission can't move to another board here (it is on ${boardName(cur.boardId)})`);
        if (!sh.error && sh.value !== cur.shift) err(`A mission's shift can't change here (it is ${SHIFT_LABEL[cur.shift]}). Add the other shift as a new row.`);
      } else {
        if (!b) err("A new mission needs a Board");
        if (sh.error) err(sh.error);
        const chk = rec.tempNumber ? { ok: true } : MissionNumber.check(number);
        if (!chk.ok) err(chk.error);
      }
      if (row.errors.length) { row.kind = "error"; continue; }

      // --- every cell ---
      const next = {};
      const note = (r) => { if (r.warn) row.warnings.push(r.warn); };
      if (has("customer")) { const v = norm(str(c.customer)); if (v.length > 200) err("Customer is longer than 200 characters"); else next.customer = v; }
      if (has("host")) {
        const v = norm(str(c.host));
        if (!v) next.host = "";
        else { const h = hostByName.get(lower(v)); if (!h) err(`Host "${v}" is not in the Host list — add it there first (Host tab)`); else next.host = h; }
      }
      if (has("engineer")) {
        const v = norm(str(c.engineer));
        if (!v) next.engineerId = null;
        else { const e = engByLabel.get(lower(v)); if (!e) err(`Trigo responsible "${v}" is not on the engineer list`); else next.engineerId = e.id; }
      }
      if (has("startTime")) { const r = parseTime(c.startTime); if (r.error) err("Start time: " + r.error); else next.startTime = r.value; }
      if (has("endTime")) { const r = parseTime(c.endTime); if (r.error) err("End time: " + r.error); else next.endTime = r.value; }
      if (has("openedOn")) { const r = parseDate(c.openedOn); if (r.error) err("Start date: " + r.error); else { next.openedOn = r.value; note(r); } }
      let status = null, closedOn = "";
      if (has("status")) { const r = parseMissionStatus(c.status); if (r.error) err(r.error); else status = r.value; }
      if (has("closedOn")) { const r = parseDate(c.closedOn); if (r.error) err("Finish date: " + r.error); else { closedOn = r.value; note(r); } }
      const newNumberRaw = has("newNumber") ? str(c.newNumber) : "";
      // the job details: once per mission, so they are read into one object, and checked against the lists in Settings
      const details = {};
      if (ctx.details) {
        const lists = ctx.lists || {};
        const was = cur ? detailsOf(cur) : null;
        const oneOf = (key, label, list, value) => {
          if (!value) return "";
          const hit = (list || []).find((x) => lower(x) === lower(value));
          if (hit) return hit;
          if (was && was[key] && lower(was[key]) === lower(value)) return was[key];   // what it already has is never refused
          err(`${label} "${value}" is not in the list (Settings → Mission lists)`);
          return value;
        };
        if (has("customerCode")) {
          const v = str(c.customerCode).toUpperCase().replace(/\s+/g, "");
          if (v && !/^([0-9]{6}|P[0-9]{9}|TH[0-9]{6})$/.test(v)) err(`Customer code "${v}" is 6 digits, P and 9 digits, or TH and 6 digits`); else details.customerCode = v;
        }
        if (has("prescriber")) { const r = limitText(norm(str(c.prescriber)), 200, "Prescriber"); if (r.error) err(r.error); else details.prescriber = r.value; }
        if (has("description")) { const v = String(plain(c.description) instanceof Date ? "" : plain(c.description)).replace(/\r\n/g, "\n").trim(); if (v.length > 4000) err("Problem / activity is longer than 4000 characters"); else details.description = v; }
        if (has("parts")) { const r = parseParts(c.parts); if (r.error) err(r.error); else details.parts = r.value; }
        if (has("system")) details.system = oneOf("system", "System", lists.system, norm(str(c.system)));
        if (has("subSystem")) {
          const v = norm(str(c.subSystem));
          const sys = has("system") ? details.system : (cur ? cur.system : "");
          if (v) {
            const subs = (lists.subsystem || []).filter((x) => !sys || lower(x.parent) === lower(sys));
            const hit = subs.find((x) => lower(x.value) === lower(v));
            if (hit) details.subSystem = hit.value;
            else if (was && lower(was.subSystem) === lower(v) && lower(was.system) === lower(sys)) details.subSystem = was.subSystem;
            else err(`Sub-system "${v}" is not in the list${sys ? ` for ${sys}` : ""} (Settings → Mission lists)`);
          } else details.subSystem = "";
        }
        if (has("missionType")) details.missionType = oneOf("missionType", "Mission type", lists.mission_type, norm(str(c.missionType)));
        if (has("operation")) details.operation = oneOf("operation", "Type of operation", lists.operation, norm(str(c.operation)));
        if (has("breakpoint")) { const r = parseBreakpoint(c.breakpoint); if (r.error) err(r.error); else details.breakpoint = r.value; }
        if (has("agreedPace")) { const r = parsePace(c.agreedPace, "Agreed pace"); if (r.error) err(r.error); else details.agreedPace = r.value; }
        if (has("wishedPace")) { const r = parsePace(c.wishedPace, "Wished pace"); if (r.error) err(r.error); else details.wishedPace = r.value; }
        if (has("customerContacts")) { const r = parseContacts(c.customerContacts); if (r.error) err(r.error); else details.customerContacts = r.value; }
        if (has("wiStatus")) { const r = parseWiStatus(c.wiStatus); if (r.error) err(r.error); else if (r.value) details.wiStatus = r.value; }
      }
      // the admin and invoicing details: once per mission too, for the roles that may change them (ctx.admin)
      const admin = {};
      if (ctx.admin && ctx.details) {
        const lists = ctx.lists || {};
        const txt = (key, label, max) => { if (!has(key)) return; const r = limitText(norm(str(c[key])), max, label); if (r.error) err(r.error); else admin[key] = r.value; };
        const listed = (key, label, list) => {
          if (!has(key)) return;
          const v = norm(str(c[key]));
          if (!v) { admin[key] = ""; return; }
          // a list nobody has filled in yet (the rate profiles start empty) takes what is typed
          const hit = (list || []).find((x) => lower(x) === lower(v));
          if (hit) admin[key] = hit; else if (!(list || []).length) admin[key] = v; else err(`${label} "${v}" is not in the list (Settings → Mission lists)`);
        };
        if (has("dataEntry")) {
          const v = lower(str(c.dataEntry));
          if (!v) admin.dataEntry = ""; else if (/^in\s*use(d)?$/.test(v)) admin.dataEntry = "IN USED"; else if (/^un\s*used?$/.test(v)) admin.dataEntry = "UNUSED";
          else err(`DATA ENTRY "${str(c.dataEntry)}" must be IN USED or UNUSED`);
        }
        txt("moStatus", "MO / PO / QT status", 300);
        if (has("financeDocs")) {
          const docs = [];
          for (const part of cellLines(c.financeDocs).flatMap((l) => l.split(","))) {
            const t = norm(part);
            if (!t) continue;
            const hit = FIN_DOCS.find((d) => lower(d) === lower(t));
            if (!hit) { err(`Documents sent to finance: "${t}" is not one of ${FIN_DOCS.join(", ")}`); break; }
            if (!docs.includes(hit)) docs.push(hit);
          }
          admin.financeDocs = docs;
        }
        txt("financeRemark", "Finance remark", 2000);
        if (has("invoicingType")) {
          const v = norm(str(c.invoicingType));
          const hit = INVOICING_TYPES.find((x) => lower(x) === lower(v));
          if (!v) admin.invoicingType = ""; else if (hit) admin.invoicingType = hit; else err(`Invoicing type "${v}" must be ${INVOICING_TYPES.join(", ")}`);
        }
        listed("invoiceTiming", "Invoice timing", lists.invoice_timing);
        listed("rateProfile", "Rate profile in ETRAQ", lists.rate_profile);
        txt("riskAnalysis", "Risk analysis", 2000);
        if (has("customerRates")) { const r = parseRates(c.customerRates, "Rate for customer", "hour"); if (r.error) err(r.error); else admin.customerRates = r.value; }
        if (has("pieceRates")) { const r = parseRates(c.pieceRates, "Rate/Piece", "piece"); if (r.error) err(r.error); else admin.pieceRates = r.value; }
      }
      // the management fee and the transport: the Mission fee and transport right (ctx.fees)
      const fees = {};
      if (ctx.fees && ctx.details) {
        const ftxt = (key, label, max) => { if (!has(key)) return; const r = limitText(norm(str(c[key])), max, label); if (r.error) err(r.error); else fees[key] = r.value; };
        ftxt("managementFee", "Management fee", 300);
        ftxt("transport", "Transportation and additional cost", 2000);
      }
      // the details are once per mission: the Day and the Night row of one mission, or the same mission on two boards, must agree
      if (Object.keys(details).length || Object.keys(admin).length) {
        const sig = JSON.stringify({ details, admin }), seen = detailsByNumber.get(number);
        if (seen && seen.sig !== sig) err(`Row ${seen.rowNumber} gives ${number} other job details — they are the same for every shift and board of a mission`);
        else if (!seen) detailsByNumber.set(number, { sig, rowNumber: rec.rowNumber });
      }
      if (row.errors.length) { row.kind = "error"; continue; }

      if (cur) {
        const was = { customer: cur.customer || "", host: cur.host || "", engineerId: cur.engineerId || null,
                      startTime: cur.startTime || "", endTime: cur.endTime || "", openedOn: cur.openedOn || "" };
        const label = { customer: "Customer", host: "Host", engineerId: "Trigo responsible", startTime: "Start time", endTime: "End time", openedOn: "Start date" };
        const text = { engineerId: engLabel };
        for (const f of Object.keys(next)) {
          // a blank Start date / time leaves it as it is (the board fills it in)
          if ((f === "openedOn" || f === "startTime" || f === "endTime") && !next[f]) continue;
          if (next[f] === was[f]) continue;
          const t = text[f] || ((v) => v || "");
          row.changes.push({ field: f, label: label[f], from: t(was[f]), to: t(next[f]) });
          row.patch[f] = next[f];
        }
        // the job details: what differs from the mission as it is (they are the same on every row of the mission)
        if (ctx.details && Object.keys(details).length) {
          const wasD = detailsOf(cur);
          const label = { customerCode: "Customer code", prescriber: "Prescriber", description: "Problem / activity", parts: "Part numbers", system: "System", subSystem: "Sub-system",
            missionType: "Mission type", operation: "Type of operation", breakpoint: "Breakpoint", agreedPace: "Agreed pace", wishedPace: "Wished pace", customerContacts: "Customer contact", wiStatus: "Work Instruction" };
          const show = (k, v) => (DETAIL_TEXT[k] ? DETAIL_TEXT[k](v) : v || "").replace(/\n/g, " · ");
          const d = {};
          for (const k of Object.keys(details)) {
            if (JSON.stringify(details[k]) === JSON.stringify(wasD[k])) continue;
            d[k] = details[k];
            row.changes.push({ field: k, label: label[k], from: show(k, wasD[k]), to: show(k, details[k]) });
          }
          if (Object.keys(d).length) row.patch.details = d;
        }
        // the admin and invoicing details: the plain fields go to the register rows, the money to the rates table
        if (ctx.admin && Object.keys(admin).length) {
          const wasA = adminOf(cur, ctx);
          const show = (k, v) => (ADMIN_TEXT[k] ? ADMIN_TEXT[k](v) : v || "").replace(/\n/g, " · ");
          const pa = {}, pm = {};
          for (const k of Object.keys(admin)) {
            // a cell has its line breaks collapsed (norm), so a note typed with them in the panel is not a change when the file comes back
            if (JSON.stringify(admin[k]) === JSON.stringify(wasA[k]) || (typeof admin[k] === "string" && admin[k] === norm(wasA[k]))) continue;
            (ADMIN_MONEY.includes(k) ? pm : pa)[k] = admin[k];
            row.changes.push({ field: k, label: ADMIN_LABEL[k], from: show(k, wasA[k]), to: show(k, admin[k]) });
          }
          if (Object.keys(pa).length) row.patch.admin = pa;
          if (Object.keys(pm).length) row.patch.money = pm;
        }
        if (ctx.fees && Object.keys(fees).length) {
          const wasF = feesOf(cur, ctx);
          const pf = {};
          for (const k of Object.keys(fees)) {
            if (fees[k] === norm(wasF[k])) continue;
            pf[k] = fees[k];
            row.changes.push({ field: k, label: ADMIN_LABEL[k], from: (wasF[k] || "").replace(/\n/g, " · "), to: fees[k] });
          }
          if (Object.keys(pf).length) row.patch.fees = pf;
        }
        // status: Closed with a Finish date closes; Open reopens
        if (status === "closed" && cur.status !== "closed") {
          if (!closedOn) err("To close a mission, give its Finish date (its last working day)");
          else if (cur.openedOn && closedOn < cur.openedOn) err(`Finish date ${closedOn} is before its Start date ${cur.openedOn}`);
          else { row.close = { date: closedOn }; row.changes.push({ field: "status", label: "Status", from: "Open", to: "Closed " + closedOn }); }
        } else if (status === "open" && cur.status === "closed") {
          if (!ctx.canReopen) err("Your role cannot reopen missions (ask a Site Admin or a Manager)");
          else { row.reopen = true; row.changes.push({ field: "status", label: "Status", from: "Closed " + (cur.closedOn || ""), to: "Open" }); }
        } else if (cur.status === "closed" && closedOn && closedOn !== cur.closedOn) {
          row.warnings.push("the Finish date of a closed mission is not changed by an upload");
        }
        // the new-year number
        if (newNumberRaw) {
          const chk = MissionNumber.checkNewYear(cur.number, newNumberRaw);
          if (!chk.ok) err("New number: " + chk.error);
          else if (!ctx.canRenumber) err("Your role cannot enter new mission numbers (ask a Site Admin or a Manager)");
          else if (cur.status === "closed" && !row.reopen) err("A closed mission does not get a new number");
          else if (reg.some((r) => MissionNumber.tidy(r.number) === chk.number)) err(`New number: ${chk.number} is already used by another mission`);
          else {
            const prev = renumbers.get(MissionNumber.tidy(cur.number));
            if (prev && prev.new !== chk.number) err(`Row ${prev.rowNumber} gives ${cur.number} the new number ${prev.new} — the same mission (other shift or board) takes one number`);
            else if ([...renumbers.entries()].some(([o, v]) => o !== MissionNumber.tidy(cur.number) && v.new === chk.number)) err(`New number: ${chk.number} is given to another mission in this file`);
            else {
              if (!prev) renumbers.set(MissionNumber.tidy(cur.number), { new: chk.number, rowNumber: rec.rowNumber });
              row.renumber = { old: cur.number, new: chk.number };
              row.changes.push({ field: "number", label: "Mission number from 1 January " + MissionNumber.yearOf(chk.number), from: cur.number, to: chk.number });
              const others = reg.filter((r) => r.id !== cur.id && MissionNumber.tidy(r.number) === MissionNumber.tidy(cur.number));
              if (others.length && !prev) row.warnings.push(`also renames ${others.map((r) => SHIFT_LABEL[r.shift] + " on " + boardName(r.boardId)).join(", ")} (the same mission)`);
            }
          }
        }
        if (row.errors.length) { row.kind = "error"; row.changes = []; row.patch = {}; row.close = null; row.reopen = false; row.renumber = null; continue; }
        row.kind = row.changes.length ? "update" : "same";
      } else {
        if (status === "closed") err("A new mission starts Open");
        if (newNumberRaw) err("A new mission has no next-year number yet: add it with its current number");
        if (!next.customer) err("A new mission needs a Customer");
        if (!next.host) err("A new mission needs a Host from the Host list");
        const k = keyOf(b.id, number, sh.value);
        if (newKeys.has(k)) err(`Same mission as row ${newKeys.get(k)}`);
        if (row.errors.length) { row.kind = "error"; continue; }
        newKeys.set(k, rec.rowNumber);
        const elsewhere = reg.filter((r) => MissionNumber.tidy(r.number) === number && r.boardId !== b.id);
        if (elsewhere.length) row.warnings.push(`${number} is already used on ${[...new Set(elsewhere.map((r) => boardName(r.boardId)))].join(", ")} — fine only if this is the same mission at another location`);
        row.name = number + " · " + SHIFT_LABEL[sh.value] + " · " + b.name;
        row.create = { boardId: b.id, number, shift: sh.value, customer: next.customer, host: next.host, engineerId: next.engineerId || null,
                       startTime: next.startTime || "", endTime: next.endTime || "", openedOn: next.openedOn || "" };
        if (ctx.details && Object.keys(details).length) {
          row.create.details = details;
          row.changes.push(...Object.keys(details).filter((k) => DETAIL_TEXT[k] ? DETAIL_TEXT[k](details[k]) : details[k] && details[k] !== "Waiting").map((k) => ({ field: k, label: k, from: "", to: (DETAIL_TEXT[k] ? DETAIL_TEXT[k](details[k]) : details[k]).replace(/\n/g, " · ") })));
        }
        if (ctx.admin && Object.keys(admin).length) {
          const pa = {}, pm = {};
          for (const k of Object.keys(admin)) (ADMIN_MONEY.includes(k) ? pm : pa)[k] = admin[k];
          if (Object.keys(pa).length) row.create.admin = pa;
          if (Object.keys(pm).length) row.create.money = pm;
          const show = (k, v) => (ADMIN_TEXT[k] ? ADMIN_TEXT[k](v) : v || "").replace(/\n/g, " · ");
          row.changes.push(...Object.keys(admin).filter((k) => show(k, admin[k])).map((k) => ({ field: k, label: ADMIN_LABEL[k], from: "", to: show(k, admin[k]) })));
        }
        if (ctx.fees && Object.keys(fees).length) {
          row.create.fees = fees;
          row.changes.push(...Object.keys(fees).filter((k) => fees[k]).map((k) => ({ field: k, label: ADMIN_LABEL[k], from: "", to: fees[k].replace(/\n/g, " · ") })));
        }
        row.kind = "create";
      }
    }
    return finish();
  }

  /* ---------- Add new: temporary numbers from the template ----------
     Before planning a file of new missions, read the "Etraq number?", "Site code" and "Same mission as row" columns:
       - I have it (or empty with a number typed): the Mission number is used as typed, and a temporary number typed by
         hand is refused, so nobody makes up numbers that clash with the app's own sequence;
       - Not in Etraq yet (or empty with no number and a site): the row gets the next free SITE.YY.TMPNNN, counted over
         every number the app knows (ctx.knownNumbers) and the ones already given out in this file, as the New Mission form does;
       - Same mission as row N: the row takes row N's number (the Night row of a new mission takes its Day row's).
     Returns a new table whose records carry the number to plan with, tempNumber when the app gave it, and preErrors. */
  function prepareNewMissions(table, ctx) {
    if (!table || table.fatal && table.fatal.length) return table;
    const has = (k) => table.cols.has(k);
    const today = ctx.today || new Date().toISOString().slice(0, 10);
    const used = [...(ctx.knownNumbers || [])];
    const recs = table.records.map((rec) => ({ ...rec, cells: { ...rec.cells }, preErrors: [], tempNumber: false }));
    const byRow = new Map(recs.map((r) => [r.rowNumber, r]));
    const linked = [];
    for (const rec of recs) {
      const c = rec.cells;
      const typed = str(c.number);
      const site = has("site") ? MissionNumber.tidy(str(c.site)) : "";
      const sameRaw = has("sameAs") ? str(c.sameAs) : "";
      const e = has("etraq") ? lower(str(c.etraq)) : "";
      let mode = /^(i have it|have it|have|yes|y|etraq)$/.test(e) ? "have"
        : /^(not in etraq yet|not yet|no|n|temp|temporary|tmp)$/.test(e) ? "temp" : e ? "bad" : "";
      if (mode === "bad") { rec.preErrors.push(`Etraq number? "${str(c.etraq)}" must be ${ETRAQ_HAVE} or ${ETRAQ_NOT_YET}`); continue; }
      if (sameRaw) {
        const n = Number(sameRaw);
        if (!Number.isInteger(n) || !byRow.has(n) || n === rec.rowNumber) { rec.preErrors.push(`Same mission as row "${sameRaw}" is not the number of another row in this file`); continue; }
        if (typed) { rec.preErrors.push("Fill either Mission number or Same mission as row, not both"); continue; }
        linked.push({ rec, to: byRow.get(n) });
        continue;
      }
      if (!mode) mode = typed ? "have" : site ? "temp" : "";
      if (mode === "have") {
        if (!typed) { rec.preErrors.push(`Mission number is empty. If Etraq has not given one yet, choose "${ETRAQ_NOT_YET}" and the Site code`); continue; }
        if (MissionNumber.isTemp(typed)) { rec.preErrors.push(`${MissionNumber.tidy(typed)} is a temporary number. Leave Mission number empty and choose "${ETRAQ_NOT_YET}": the app gives the next one`); continue; }
        continue;
      }
      if (mode === "temp") {
        if (typed) { rec.preErrors.push(`"${ETRAQ_NOT_YET}" takes no Mission number: leave it empty and the app gives a temporary one`); continue; }
        const pc = MissionNumber.checkPrefix(site);
        if (!pc.ok) { rec.preErrors.push("Site code: " + pc.error); continue; }
        const t = MissionNumber.nextTemp(pc.prefix, today, used);
        if (!t) { rec.preErrors.push(`${pc.prefix} has used every temporary number for ${today.slice(0, 4)}`); continue; }
        used.push(t);
        c.number = t;
        rec.tempNumber = true;
        continue;
      }
      rec.preErrors.push(`Mission number is empty. If Etraq has not given one yet, choose "${ETRAQ_NOT_YET}" and the Site code`);
    }
    for (const { rec, to } of linked) {
      if (to.preErrors.length) { rec.preErrors.push(`Row ${to.rowNumber} has a problem, so this row has no number yet`); continue; }
      if (linked.some((l) => l.rec === to)) { rec.preErrors.push(`Row ${to.rowNumber} is itself "Same mission as" another row: point to that first row`); continue; }
      const n = str(to.cells.number);
      if (!n) { rec.preErrors.push(`Row ${to.rowNumber} has no number`); continue; }
      rec.cells.number = n;
      rec.tempNumber = to.tempNumber;
      rec.sameAs = to.rowNumber;
    }
    return { ...table, records: recs };
  }

  /* ---------- Add new / Change existing: what a plan means for the job chosen ----------
     The planners above work out, for every row, whether it updates something (update / same) or would be new (create).
     Bulk edit now asks first which job it is, so the plan is read for that job:
       add:    a row that matches something already in the app is "exists" (left alone; Change existing changes it), and a
               new mission whose host is not in the Host list yet is "waithost" (opts.pendingHosts, lower case): it turns
               into a create once the host is added from the review;
       change: a row that matches nothing is "notfound": it is never added here, so a mistyped number never becomes a new
               row by accident.
     Returns a copy with the kinds changed and counts for every kind. */
  function applyMode(plan, mode, opts = {}) {
    if (!plan) return plan;
    const pending = opts.pendingHosts || new Set();
    const rows = plan.rows.map((r) => {
      let kind = r.kind;
      // Add new: a row that is in the app already is left alone, so a blank or odd cell on it is no problem either
      if (mode === "add" && (kind === "update" || kind === "same" || (kind === "error" && r.matched))) kind = "exists";
      if (mode === "add" && kind === "create" && r.create && r.create.host && pending.has(lower(r.create.host))) kind = "waithost";
      if (mode === "change" && kind === "create") kind = "notfound";
      return kind === r.kind ? r : { ...r, kind };
    });
    const counts = { ...plan.counts };
    for (const k of ["update", "create", "same", "error", "exists", "waithost", "notfound"]) counts[k] = 0;
    for (const r of rows) counts[r.kind] = (counts[r.kind] || 0) + 1;
    counts.total = rows.length;
    return { ...plan, rows, counts, mode };
  }

  /* The uploaded file with its problems marked, to fix in Excel and upload again: a "Problem" column after the last one,
     and every row that needs a fix (or waits for a host, or matches nothing) tinted with the reason in that column.
     wb: the ExcelJS workbook that was uploaded; table: readTable's result (for the header row). */
  const TINT = "FFFDECEA";
  function markProblems(wb, kind, table, plan) {
    const want = kind === "hosts" ? "hosts" : kind === "missions" ? "missions" : "employees";
    const ws = wb.worksheets.find((x) => x.name.toLowerCase() === want) || wb.worksheets[0];
    if (!ws || !table || !table.headerRow) return 0;
    const head = ws.getRow(table.headerRow);
    let last = 0;
    head.eachCell({ includeEmpty: false }, (cell, col) => { if (str(cell.value) && lower(str(cell.value)) !== "problem") last = Math.max(last, col); });
    const pc = last + 1;
    const h = ws.getCell(table.headerRow, pc);
    h.value = "Problem";
    h.font = { bold: true, color: { argb: "FFFFFFFF" } };
    h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFA3271F" } };
    ws.getColumn(pc).width = 60;
    let n = 0;
    for (const r of plan.rows) {
      const why = r.kind === "error" ? r.errors.join("; ")
        : r.kind === "waithost" ? `Host "${r.create.host}" is not in the Host list yet`
        : r.kind === "notfound" ? "Matches nothing in the app: check it, or add it with Add new"
        : "";
      const cell = ws.getCell(r.rowNumber, pc);
      if (!why) {
        // fixed since it was marked: take the mark and the tint away
        cell.value = null;
        for (let c = 1; c < pc; c++) { const f = ws.getCell(r.rowNumber, c).fill; if (f && f.fgColor && f.fgColor.argb === TINT) ws.getCell(r.rowNumber, c).fill = { type: "pattern", pattern: "none" }; }
        continue;
      }
      n++;
      cell.value = why;
      cell.font = { color: { argb: "FFA3271F" } };
      cell.alignment = { wrapText: true, vertical: "top" };
      for (let c = 1; c < pc; c++) ws.getCell(r.rowNumber, c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: TINT } };
    }
    return n;
  }

  /* ---------- the template (rows -> Excel) ---------- */
  const dateOut = (iso) => (iso ? iso : "");
  function employeeTable(ctx) {
    const cols = EMP_COLUMNS;
    const areaName = (id) => ((ctx.areas || []).find((a) => a.id === id) || {}).name || "";
    const boardName = (id) => ((ctx.boards || []).find((b) => b.id === id) || {}).name || "";
    const rows = (ctx.employees || []).map((e) => ({
      id: e.id, name: e.name, nameEn: e.nameEn || "", trigoId: e.trigoId || "", contract: CONTRACT_LABEL[e.contract] || e.contract,
      oncallTerms: e.contract === "oncall" ? TERMS_LABEL[e.oncallTerms] || "" : "",
      position: e.position && ctx.positions && ctx.positions[e.position] ? ctx.positions[e.position].label : "",
      phone: e.phone || "", startDate: dateOut(e.startDate), addedOn: dateOut(e.addedOn),
      area: areaName(e.areaId), board: boardName(e.boardId), status: e.active === false ? "Inactive" : "Active",
    }));
    return { cols, rows };
  }
  function hostTable(ctx) {
    const areaName = (id) => ((ctx.areas || []).find((a) => a.id === id) || {}).name || "";
    const rows = (ctx.hosts || []).map((h) => ({
      name: h.name, status: h.archived ? "Archived" : "Active", location: h.location || "", mapUrl: h.mapUrl || "",
      area: areaName(h.areaId), note: h.note || "",
    }));
    return { cols: HOST_COLUMNS, rows };
  }
  function missionTable(ctx) {
    const boardName = (id) => ((ctx.boards || []).find((b) => b.id === id) || {}).name || "";
    const engLabel = (id) => ((ctx.engineers || []).find((e) => e.id === id) || {}).label || "";
    const rows = (ctx.register || []).map((r) => ({
      id: r.id, board: boardName(r.boardId), number: r.number, shift: SHIFT_LABEL[r.shift] || r.shift, customer: r.customer || "",
      host: r.host || "", engineer: engLabel(r.engineerId), startTime: r.startTime || "", endTime: r.endTime || "",
      openedOn: dateOut(r.openedOn), status: r.status === "closed" ? "Closed" : "Open", closedOn: dateOut(r.closedOn),
      lastYear: (ctx.previousNumber && ctx.previousNumber(r.number)) || "", newNumber: "",
      ...(ctx.details ? Object.fromEntries(Object.entries(detailsOf(r)).map(([k, v]) => [k, DETAIL_TEXT[k] ? DETAIL_TEXT[k](v) : v])) : {}),
      ...(ctx.details && ctx.admin ? Object.fromEntries(Object.entries(adminOf(r, ctx)).map(([k, v]) => [k, ADMIN_TEXT[k] ? ADMIN_TEXT[k](v) : v])) : {}),
      ...(ctx.details && ctx.fees ? feesOf(r, ctx) : {}),
    }));
    return { cols: missionColumns(ctx.details, ctx.admin, ctx.fees), rows };
  }
  
  const NAVY = "FF003A66", GREEN = "FFA8C855", GREY = "FFE6EAEE", GREY_TXT = "FF7A8794", INK = "FF13222F";
  const EXTRA_ROWS = 300;   // validated, formatted blank rows under the data, for people who add new rows

  /* the Read me of Add new's blank template */
  function blankReadme(kind, ctx) {
    const common = [
      "",
      "RULES",
      "• Columns with * are required. The others are optional: leave them empty or delete them.",
      "• Use the dropdowns: they come from the Lists sheet, which is what the app has today.",
      "• Rows you leave empty are skipped. A row that matches something already in the app is left alone: change existing rows with Bulk edit → Change existing.",
      "• Dates: 2026-12-15 (also 15-Dec-2026 or 15/12/2026, day first). Buddhist-era years are converted.",
    ];
    if (kind === "employees") return [
      "ADD NEW PEOPLE",
      "1. Fill one row per new person on the Employees sheet.",
      "2. Save as .xlsx and upload it in Bulk edit → Add new people. You see what will be added, and what needs a fix, before anything is saved.",
      ...common,
      "• Thai name = the person's FULL name in Thai (first name and surname). English name is optional.",
      "• TRIGO ID (T + digits, e.g. T329) must be unique. On-call terms (Daily or Monthly) are only kept for On-call people.",
      "• A new person starts Active, on the Board of their row, from today.",
      "",
      "EXAMPLE",
      "สมชาย ใจดี | Somchai Jaidee | T1204 | Permanent | | Inspector | 081-234-5678 | 2026-12-01 | RYG | Rayong",
    ];
    if (kind === "hosts") return [
      "ADD NEW HOSTS",
      "1. Fill one row per new host on the Hosts sheet.",
      "2. Save as .xlsx and upload it in Bulk edit → Add new hosts.",
      ...common,
      "• Host name is the name missions use. A name that looks like a host already in the list is flagged: check it is not the same site.",
      "• Google Maps link must start with https:// (Share → Copy link in Google Maps).",
      "",
      "EXAMPLE",
      "Siam Parts (Plant 2) | Eastern Seaboard IE, Rayong | https://maps.app.goo.gl/… | RYG | Gate 3, safety shoes",
    ];
    return [
      "ADD NEW MISSIONS",
      "1. Fill one row per mission and shift on the Missions sheet: Day and Night of one mission are two rows.",
      "2. Save as .xlsx and upload it in Bulk edit → Add new missions. They go on the Missions list; you can also put them on the board on a day.",
      ...common,
      "• Etraq number?: choose I have it, and type the yearly number from Etraq in Mission number (BANGN.26.0007, without the monthly suffix .AA).",
      "  Or choose Not in Etraq yet, leave Mission number EMPTY and pick the Site code: the app gives the next temporary number (BANGN.26.TMP004) when you add.",
      "  Do not type a temporary number yourself: the app keeps them in sequence. Replace it with the Etraq number once Etraq has one (Fix number).",
      "• Same mission as row: for the Night row of a new mission with no number yet, type the row number of its Day row (e.g. 3). Both rows share one number.",
      "• Host and Trigo responsible come from the Lists sheet. A host that is not in the Host list yet can be added from the review screen.",
      "• Start time and End time: 08:00 and 17:00 if empty (20:00 and 05:00 for Night). Start date: the first day of the mission.",
      ...(ctx.details ? ["• Job details (Customer code to Work Instruction) are the same for every row of one mission. Several lines in one cell with Alt+Enter."] : []),
      "",
      "EXAMPLE",
      "Rayong | I have it | RYGTH.26.0101 | | | Day | Siam Auto Parts | Siam Parts (Plant 2) | Somchai.P | 08:00 | 17:00 | 2026-12-15",
      "Rayong | Not in Etraq yet | | RYGTH | | Day | Wolfen Electric | TTKM | Kittipong.W | 08:00 | 17:00 | 2026-12-15",
      "Rayong | Not in Etraq yet | | RYGTH | 3 | Night | Wolfen Electric | TTKM | Kittipong.W | 20:00 | 05:00 | 2026-12-15",
    ];
  }

  /* kind: "employees" | "hosts". The workbook has the data sheet, a Lists sheet
     the dropdowns read from, and a short Read me. */
  async function buildTemplateWorkbook(ExcelJS, kind, ctx) {
    const isEmp = kind === "employees", isMis = kind === "missions";
    // ctx.blank: Add new's template, made for adding (newColumns): no rows, required columns marked with *
    const blank = !!ctx.blank;
    const t = blank ? { cols: newColumns(kind, ctx), rows: [] } : isEmp ? employeeTable(ctx) : isMis ? missionTable(ctx) : hostTable(ctx);
    const required = new Set(blank ? REQUIRED_NEW[kind] || [] : []);
    const wb = new ExcelJS.Workbook();
    wb.creator = "TRIGO Manpower Board";
    wb.created = new Date();
    const ws = wb.addWorksheet(isEmp ? "Employees" : isMis ? "Missions" : "Hosts", { views: [{ state: "frozen", xSplit: isEmp ? 2 : isMis ? 3 : 1, ySplit: 1 }] });
    const lists = wb.addWorksheet("Lists");
    const readme = wb.addWorksheet("Read me");

    const posLabels = Object.values(ctx.positions || {}).map((p) => p.label);
    const listDefs = isEmp
      ? { contract: ["Permanent", "On-call"], oncallTerms: ["Daily", "Monthly"], position: posLabels, area: (ctx.areas || []).map((a) => a.name), board: (ctx.boards || []).map((b) => b.name), status: ["Active", "Inactive"] }
      : isMis
        ? { board: (ctx.boards || []).map((b) => b.name), shift: ["Day", "Night"], status: ["Open", "Closed"],
            ...(blank ? { etraq: [ETRAQ_HAVE, ETRAQ_NOT_YET], site: (ctx.sites || []).slice().sort() } : {}),
            host: (ctx.hosts || []).slice().sort((a, b) => a.localeCompare(b)), engineer: (ctx.engineers || []).map((e) => e.label).sort((a, b) => a.localeCompare(b)),
            ...(ctx.details ? { system: (ctx.lists || {}).system || [], subSystem: [...new Set(((ctx.lists || {}).subsystem || []).map((x) => x.value))],
              missionType: (ctx.lists || {}).mission_type || [], operation: (ctx.lists || {}).operation || [], wiStatus: WI_STATUSES } : {}),
            ...(ctx.details && ctx.admin ? { dataEntry: DATA_ENTRIES, invoicingType: INVOICING_TYPES, invoiceTiming: (ctx.lists || {}).invoice_timing || [], rateProfile: (ctx.lists || {}).rate_profile || [] } : {}) }
        : { status: ["Active", "Archived"], area: (ctx.areas || []).map((a) => a.name) };
    const listRef = {};
    let lc = 1;
    for (const [key, vals] of Object.entries(listDefs)) {
      const col = t.cols.find((c) => c.key === key);
      lists.getCell(1, lc).value = col ? col.label : key;
      lists.getCell(1, lc).font = { bold: true };
      vals.forEach((v, i) => { lists.getCell(2 + i, lc).value = v; });
      lists.getColumn(lc).width = 24;
      if (vals.length) {
        const letter = lists.getColumn(lc).letter;
        listRef[key] = `Lists!$${letter}$2:$${letter}$${1 + vals.length}`;
      }
      lc++;
    }

    t.cols.forEach((col, i) => {
      ws.getColumn(i + 1).width = col.width;
      const h = ws.getCell(1, i + 1);
      h.value = col.label + (required.has(col.key) ? " *" : "");
      const readOnly = col.key === "id" || col.key === "lastYear";
      const optional = blank && !required.has(col.key);
      h.font = { bold: true, color: { argb: readOnly ? GREY_TXT : "FFFFFFFF" } };
      h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: readOnly ? GREY : col.key === "newNumber" ? "FF4D6810" : optional ? "FF5B7590" : NAVY } };
      h.border = { bottom: { style: "medium", color: { argb: GREEN } } };
      h.alignment = { vertical: "middle" };
    });
    ws.getRow(1).height = 22;
    const dateCols = new Set(["startDate", "addedOn", "openedOn", "closedOn"]);
    const last = 1 + t.rows.length + (blank ? 500 : EXTRA_ROWS);
    for (let r = 2; r <= last; r++) {
      const data = t.rows[r - 2];
      t.cols.forEach((col, i) => {
        const cell = ws.getCell(r, i + 1);
        let v = data ? data[col.key] : "";
        if (dateCols.has(col.key)) {
          cell.numFmt = "yyyy-mm-dd";
          if (v) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); v = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : v; }
        } else cell.numFmt = "@";   // text: keeps 081-… and 0812… exactly as typed
        if (v !== "" && v != null) cell.value = v;
        if (col.key === "id" || col.key === "lastYear") { cell.font = { color: { argb: GREY_TXT }, size: col.key === "id" ? 9 : 11 }; cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF4F6F8" } }; }
        else cell.font = { color: { argb: INK } };
        if (listRef[col.key]) cell.dataValidation = { type: "list", allowBlank: true, formulae: [listRef[col.key]], showErrorMessage: true, errorTitle: col.label, error: "Pick a value from the list (see the Lists sheet)." };
      });
    }
    if (t.rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1 + t.rows.length, column: t.cols.length } };

    const lines = blank ? blankReadme(kind, ctx) : isEmp ? [
      "BULK EDIT — EMPLOYEES",
      "1. Change the cells you need on the Employees sheet. You can also add new people on the empty rows at the bottom.",
      "2. Save the file as .xlsx and upload it with 'Bulk edit' on the Manpower List.",
      "3. The app shows what would change and asks you to confirm before anything is saved.",
      "",
      "RULES",
      "• Thai name = the person's FULL name in Thai (first name and surname), required. It is the name the app shows by default. Never put the TRIGO ID, an initial or a nickname in it.",
      "• English name = the same name in English, optional; it is what an English Excel export uses. An empty cell clears it. If it is empty, the Thai name is used.",
      "• TRIGO ID (T + digits, e.g. T329) goes in its own column. It must be unique. Two people may share a name only if both have a TRIGO ID.",
      "  Leave it empty to keep the current one. To fill in IDs for people who have none, just type them next to the names.",
      "• Do not edit or delete the grey ID column. It is how the app tracks a row, so you can rename someone safely.",
      "  A row is matched by ID, then TRIGO ID, then name. A name that does not exist yet adds a NEW person (you will be asked first).",
      "• Only the columns present are updated. Delete a column you do not want touched. Keep the header names.",
      "• An empty cell clears that field (Position, Mobile number, Start date, On-call terms). Thai name, Contract type and Board cannot be empty. An empty 'On the board from' leaves it as it is.",
      "• Rows you delete from the file are NOT deleted in the app. To retire someone, set Status to Inactive.",
      "• Contract type, Position, Service area, Board and Status must match the Lists sheet (use the dropdowns).",
      "• On-call terms (Daily or Monthly) are only kept for On-call people; for a Permanent person they are left empty.",
      "• Dates: 2023-04-20 (also 20-Apr-2023 or 20/04/2023, day first). Buddhist-era years are converted.",
      "• Changing a Board clears that person's assignment on the day you are viewing in the app.",
      "• 'On the board from' is the day someone was added to the app; headcount and Standby count them only from that day.",
    ] : isMis ? [
      "BULK EDIT — MISSIONS",
      "1. Change the cells you need on the Missions sheet, or add new missions on the empty rows at the bottom (e.g. a new board's starting missions).",
      "2. Save the file as .xlsx and upload it with 'Bulk edit' on the Missions tab. The app shows what would change and asks you to confirm.",
      "",
      "RULES",
      "• One row per board + mission number + shift. Day and Night of the same mission are two rows with the same number.",
      "• Mission number = the yearly number from Etraq, without the monthly suffix: BANGN.26.0007, not BANGN.26.0007.AA.",
      "• Do not edit or delete the grey ID column. A row is matched by ID, then by Board + Mission number + Shift. A row that matches nothing adds a NEW mission (you will be asked first).",
      "• A mission number is unique across the company. Use the same number on two boards only for the same mission running at two locations.",
      "• Host and Trigo responsible must come from the Lists sheet (the Host list and the engineers). Add a new host on the Host tab first.",
      "• Changing Customer, Host, Trigo responsible or the hours changes the Missions list: it is what 'Add to board' and 'Start from the Missions list' use. Days already planned keep what they show; edit those on the board.",
      "• Status Closed + a Finish date (the last working day) closes a mission: the days after lose it and carry over no longer brings it. Status Open reopens a closed mission (Site Admin, Manager, Admin).",
      "• New number (next year): the number Etraq gives a running mission for the new year. It applies from 1 January of that year on every board and shift of the mission; earlier days keep the old number. Site Admin, Manager and Admin only.",
      "• Last year's number is for reference only and is never read back.",
      ...(ctx.details ? [
        "• JOB DETAILS (Customer code to Work Instruction) are the same for the whole mission: its Day and Night rows and every board. Two rows of one mission must give the same details.",
        "• Customer code: 6 digits, P and 9 digits, or TH and 6 digits. System, Sub-system, Mission type and Type of operation must be in the lists (Settings → Mission lists); a Sub-system must belong to the System.",
        "• Several lines in one cell (Alt+Enter) for Part numbers, the paces and Customer contact. Part numbers: 'number | name' (a note after a second |). Paces: pieces per hour, or 'Part number: 250', or N/A.",
        "• Breakpoint: a quantity with its unit (5000 pcs) or TBC. Customer contact: 'Name <email>'. Work Instruction: Uploaded, Waiting or N/A ('Received' is read as Uploaded; an empty cell leaves it).",
      ] : []),
      ...(ctx.details && ctx.admin ? [
        "• ADMIN AND INVOICING (DATA ENTRY to Rate/Piece) are also the same for the whole mission. They are in this file only for the roles that may change them (Mission admin and rates).",
        "• DATA ENTRY: IN USED or UNUSED. Invoicing type: Hourly, Piece price, Credit hours or Not to be invoiced. Invoice timing must be in the list (Settings → Mission lists); so must the Rate profile once that list has values.",
        "• Documents sent to finance: MO signed, PO, QT, Cost estimate (one per line, or separated by commas). An empty cell clears it.",
        "• Rate for customer and Rate/Piece: one line per rate, 'Inspector: 210 THB/hour'. The currency is THB, USD, EUR, CNY or RMB (THB if left out); the unit is hour, day, piece, month or fixed. For a piece rate: '82111-0K020: 1.8 THB/piece'.",
      ] : []),
      ...(ctx.details && ctx.fees ? [
        "• Management fee and Transportation and additional cost are also the same for the whole mission. They are in this file only for the roles that may change them (Mission fee and transport). Free text; an empty cell clears it.",
      ] : []),
      "• Rows you delete from the file are NOT deleted or closed in the app.",
    ] : [
      "BULK EDIT — HOSTS",
      "1. Change the cells you need on the Hosts sheet (Location, Google Maps link, Service area, Note, Status).",
      "2. Save as .xlsx and upload it with 'Bulk edit' on the Host List. You confirm before anything is saved.",
      "",
      "RULES",
      "• The Host name is the key. Do NOT rename a host here: a changed name is treated as a different (new) host.",
      "  To rename or merge a host use its Edit dialog / Review duplicates, which also fixes its missions.",
      "• Only the columns present are updated; an empty cell clears that field.",
      "• Google Maps link must start with https://.",
      "• Status: Active or Archived. Hosts are never deleted by an upload.",
    ];
    readme.getColumn(1).width = 120;
    lines.forEach((l, i) => { const c = readme.getCell(i + 1, 1); c.value = l; if (i === 0 || l === "RULES" || l === "EXAMPLE") c.font = { bold: true }; });
    return wb;
  }

  /* an Excel workbook that was uploaded -> rows of its data sheet */
  function rowsFromWorkbook(wb, kind) {
    const want = kind === "hosts" ? "hosts" : kind === "missions" ? "missions" : "employees";
    const ws = wb.worksheets.find((s) => s.name.toLowerCase() === want) || wb.worksheets[0];
    return ws ? rowsFromWorksheet(ws) : [];
  }

  const api = {
    INVOICING_TYPES, DATA_ENTRIES, FIN_DOCS, WI_STATUSES, RATE_CURRENCIES, cellLines, norm, str, lower,
    EMP_COLUMNS, HOST_COLUMNS, MISSION_COLUMNS, MISSION_DETAIL_COLUMNS, MISSION_ADMIN_COLUMNS, MISSION_FEE_COLUMNS, missionColumns, parseRates, ratesText, parseParts, partsText, parsePace, paceText, parseContacts, contactsText, parseBreakpoint, breakpointText, parseWiStatus, plain, readTable, rowsFromWorksheet, rowsFromWorkbook,
    parseDate, parsePhone, parseTime, planEmployees, planHosts, planMissions, employeeTable, hostTable, missionTable, buildTemplateWorkbook,
    ETRAQ_HAVE, ETRAQ_NOT_YET, REQUIRED_NEW, newColumns, prepareNewMissions, applyMode, markProblems,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BulkEdit = api;
})(globalThis);
