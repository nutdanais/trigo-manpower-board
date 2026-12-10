/* The one-off import of the admins' mission workbook (Batch C3b): reads the sheet, groups its rows into missions and works out,
   BEFORE anything is saved, what the import would add and fill, so the Admin can read the preview and press Apply.

   What it does with the workbook (the 8 Dec meeting and the answers of 10 Dec):
     - one mission per yearly number: the rows of BANGN.26.0007.AA, .AB ... are one mission, and each row is one suffix period;
     - a mission that is not in the app is added to the Missions LIST on the board and shift the Admin picks (it is not put on any
       day: an Engineer brings it onto the board when needed); a mission the workbook shows as finished comes in Closed;
     - a mission that is already in the app is only FILLED: a value the app already has is never overwritten;
     - "Mission No. (Last year)" becomes the number history; the five dropped columns (K, W, Y, AN, AO) are never read;
     - what it cannot use is listed (a row with no mission number, a value that cannot be read, a host or a Trigo name that
       matches nothing, a skipped month) instead of being guessed.
   Running it twice adds nothing the second time: the plan is made from what the app holds now.
   Two options on top (ctx.mode, ctx.copyToBoard, with ctx.boardId and ctx.shift): "update" also writes a file value over a
   different value the app has (each one is listed as old -> new, an empty cell never erases anything), and "copy to the chosen
   board" adds a mission that is on another board as a duplicate on the chosen board, the way a board does it.

   No DOM and no database: app.js hands over the data and applies the plan. The same code runs in the browser (after ExcelJS is
   loaded) and in the node tests. Defines MissionImport. */
"use strict";
(function (root) {
  const B = root.BulkEdit || (typeof require !== "undefined" ? require("./bulk-edit.js") : null);
  const MN = root.MissionNumber || (typeof require !== "undefined" ? require("./mission-number.js") : null);
  const W = root.MissionWorkbook || (typeof require !== "undefined" ? require("./mission-workbook.js") : null);

  const JD_CODE = /^([0-9]{6}|P[0-9]{9})$/;
  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const squash = (s) => String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9ก-๙]/g, "");
  const text = (v) => B.str(v);

  /* The names a column can have in a sheet: the export's own header, and the workbook's other spellings. */
  const EXTRA_ALIASES = {
    lastYear: ["missionnumberlastyear", "missionnolastyear"],
    number: ["missionnumbercurrentyear", "missionnocurrentyearwithsuffix", "missionno"],
    customerCode: ["customercode", "etraqcustomercode"],
    description: ["problemdescription", "activitydescription", "problem"],
    host: ["host", "location", "hostlocation"],
    status: ["missionstatus", "status"],
    plan: ["abletocloseifnoncontinue", "ableclose", "missionstatusableclose"],
    moStatus: ["mopoqt", "mopoqtstatus"],
    wiStatus: ["workinstruction", "workinstructionstatus"],
    agreedPace: ["agreedpace", "sortingspeedagreed"],
    wishedPace: ["wishedpace", "sortingspeedwished"],
    customerContacts: ["customercontacts"],
    hostContacts: ["hostcontacts"],
    customerRates: ["rateforcustomer", "customerrate"],
    pieceRates: ["rateprice", "ratepiece", "ratepricepiece"],
    managementFee: ["managementfeeday", "managementfee"],
    transport: ["transportation", "transportationandadditionalcost"],
    rateProfile: ["rateprofile", "rateprofileinetraq"],
    financeDocs: ["documentsenttofinance", "documentsenttofinancedept"],
    remark: ["remarks"],
    dataEntry: ["dataentry"],
  };
  const aliasMap = () => {
    const map = new Map();
    for (const c of W.COLUMNS) {
      const names = [squash(c.header), ...(EXTRA_ALIASES[c.key] || [])];
      for (const n of names) if (!map.has(n)) map.set(n, c.key);
    }
    return map;
  };

  /* the cell value as plain text or a Date (a formula's result, a rich text, a hyperlink) */
  const cellValue = (c) => B.plain(c && c.value);

  /* The sheet to read and where its header is. Looks at the first rows for the one whose cells (alone, or under a group heading
     in the row above, like "Sorting speed" over "Agreed pace") match the most known column names. */
  function readSheet(workbook) {
    const map = aliasMap();
    let best = null;
    for (const ws of workbook.worksheets) {
      const cols = ws.columnCount || 0;
      if (!cols || ws.rowCount < 2) continue;
      for (let r = 1; r <= Math.min(10, ws.rowCount); r++) {
        const pick = {};
        let hit = 0;
        for (let c = 1; c <= cols; c++) {
          const own = squash(text(cellValue(ws.getCell(r, c))));
          const above = r > 1 ? squash(text(cellValue(ws.getCell(r - 1, c)))) : "";
          const key = map.get(own) || (above && map.get(above + own)) || null;
          if (key && !Object.values(pick).includes(c) && !(key in pick)) { pick[key] = c; hit++; }
        }
        if ((pick.number || pick.lastYear) && hit >= 4 && (!best || hit > best.hit)) best = { ws, row: r, pick, hit };
      }
    }
    if (!best) return { rows: [], matched: [], header: null, problem: "The sheet has no column called Mission No. (Current year). Choose the admins' mission workbook, or a file made by Workbook export." };
    const rows = [];
    for (let r = best.row + 1; r <= best.ws.rowCount; r++) {
      const cells = {};
      let any = false;
      for (const [key, col] of Object.entries(best.pick)) {
        const v = cellValue(best.ws.getCell(r, col));
        cells[key] = v;
        if (v !== "" && v != null) any = true;
      }
      if (any) rows.push({ rowNumber: r, cells });
    }
    return { rows, matched: Object.keys(best.pick), header: { sheet: best.ws.name, row: best.row }, problem: "" };
  }

  /* ---------- reading one value ---------- */
  const iso = (d) => d.toISOString().slice(0, 10);
  /* the first day of the month a Month cell means: a date, "2026-02", "Feb-26", "Feb 2026", "February"; `year` is the mission
     number's own year, for a bare month name */
  function parseMonth(raw, year) {
    const p = B.plain(raw);
    if (p === "" || p == null) return "";
    if (p instanceof Date) return iso(new Date(Date.UTC(p.getUTCFullYear(), p.getUTCMonth(), 1)));
    if (typeof p === "number") {
      if (p >= 20000 && p <= 80000) { const t = new Date(Date.UTC(1899, 11, 30) + Math.round(p) * 86400000); return iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1))); }
      return "";
    }
    const t = String(p).trim();
    let m = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/.exec(t);
    if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${String(+m[2]).padStart(2, "0")}-01`;
    m = /^([A-Za-z]{3,9})[\s\-\/.,]*(\d{2}|\d{4})?$/.exec(t);
    if (m) {
      const mi = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
      if (mi < 0) return "";
      let y = m[2] ? (m[2].length === 2 ? 2000 + +m[2] : +m[2]) : year;
      if (!y) return "";
      return `${y}-${String(mi + 1).padStart(2, "0")}-01`;
    }
    return "";
  }
  const monthEnd = (first) => { const d = new Date(first + "T00:00:00Z"); return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))); };
  const addDays = (day, n) => iso(new Date(new Date(day + "T00:00:00Z").getTime() + n * 86400000));
  const monthIndex = (first) => { const [y, m] = first.split("-").map(Number); return y * 12 + (m - 1); };

  const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().toLowerCase();
  const isEmptyVal = (v) => v == null || v === "" || (Array.isArray(v) && !v.length)
    || (v && typeof v === "object" && !Array.isArray(v) && "qty" in v && v.qty == null && !v.tbc && !v.unit);
  const sameText = (a, b) => norm(a) === norm(b);

  /* Part Number and Part Name are two columns of one part per line; "P-1 (Waiting for material)" carries the note */
  function parseParts(numRaw, nameRaw) {
    const nums = B.cellLines(numRaw), names = String(B.plain(nameRaw) instanceof Date ? "" : B.plain(nameRaw)).split(/\r?\n/).map((x) => x.trim());
    const out = [];
    const n = Math.max(nums.length, names.filter(Boolean).length ? names.length : 0);
    for (let i = 0; i < n; i++) {
      const raw = nums[i] || "";
      const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(raw);
      const p = { no: (m ? m[1] : raw).trim(), name: names[i] || "", note: m ? m[2].trim() : "" };
      if (p.no.length > 60 || p.name.length > 200 || p.note.length > 200) return { error: `a part is too long ("${(p.no || p.name).slice(0, 30)}…")` };
      if (p.no || p.name) out.push(p);
    }
    if (out.length > 100) return { error: "more than 100 parts" };
    return { value: out };
  }

  /* the documents sent to finance: the four ticks, whatever is left over becomes the remark */
  function parseFinance(raw) {
    let t = text(raw);
    if (!t) return { docs: [], remark: "" };
    // Workbook export writes "MO signed, PO — remark": the remark is what follows the dash
    const dash = t.indexOf(" — ");
    let tail = "";
    if (dash > 0) { tail = t.slice(dash + 3).trim(); t = t.slice(0, dash); }
    const docs = [];
    const has = (re, name) => { if (re.test(t)) docs.push(name); };
    has(/\bMO\b/i, "MO signed");
    has(/\bPO\b/i, "PO");
    has(/\bQT\b|quotation/i, "QT");
    has(/cost\s*estimate/i, "Cost estimate");
    let remark = "";
    if (!docs.length) remark = t;
    else {
      const rest = t.replace(/\d+\s*[.)]\s*/g, " ").replace(/\bMO\b|\bPO\b|\bQT\b|quotation|cost\s*estimate|\(?\s*signed\s*\)?|[,;+&\n]/gi, " ").replace(/\s+/g, " ").trim();
      if (rest && rest.length > 2) remark = t;
    }
    return { docs, remark: tail ? (remark ? remark + " — " + tail : tail) : remark };
  }

  const ENTRY = (t) => B.DATA_ENTRIES.find((x) => norm(x) === norm(t)) || null;
  const INVOICE = (t) => {
    const n = norm(t);
    if (!n) return null;
    const hit = B.INVOICING_TYPES.find((x) => norm(x) === n);
    if (hit) return hit;
    if (/piece|pcs|per pc/.test(n)) return "Piece price";
    if (/hour|hr/.test(n)) return "Hourly";
    if (/credit/.test(n)) return "Credit hours";
    if (/not.*invoic|no invoice|free/.test(n)) return "Not to be invoiced";
    return null;
  };

  const closedWord = (s) => /^(closed?|finish(ed)?|complete(d)?|done|ended|ปิด)/i.test(text(s));

  /* ---------- the plan ---------- */
  /* records: [{ rowNumber, cells }] from readSheet.
     ctx: { register: the app's register rows, suffixes: the app's suffix periods, history: the number history rows,
            hosts: [names], engineers: [{ id, label }], notesOf(number): [bodies], moneyOf(number): { customerRates, pieceRates,
            managementFee, transport }, have: { details, admin, rates, fees, suffix, history }, today } */
  function buildPlan(records, ctx) {
    const have = ctx.have || {};
    const out = {
      missions: [], bad: [], problems: [], warnings: { skippedMonths: [], sameMonth: [], conflicts: [] },
      unmatched: { hosts: {}, engineers: {} }, unknownList: {}, skippedByRights: {}, counts: {},
    };
    const groups = new Map();
    for (const rec of records) {
      const raw = rec.cells.number;
      const t = text(raw);
      if (!t) { out.bad.push({ rowNumber: rec.rowNumber, message: "No mission number." }); continue; }
      const sp = MN.splitSuffix(t);
      const unlisted = MN.unlistedSite ? MN.unlistedSite(sp.number) : null;
      if (unlisted && !MN.isTemp(sp.number)) {
        // once Settings -> Sites has sites, a number must start with one of them (the database refuses it otherwise)
        out.bad.push({ rowNumber: rec.rowNumber, message: `${MN.tidy(t)}: the site ${unlisted} is not in Settings → Sites. Add it there first, then import again.` });
        continue;
      }
      if (MN.kindOf(sp.number) !== "real") {
        out.bad.push({ rowNumber: rec.rowNumber, message: `${MN.tidy(t)} is not a mission number in the form ${MN.EXAMPLE}${MN.isTemp(sp.number) ? " (a temporary number is left out)" : ""}.` });
        continue;
      }
      if (!groups.has(sp.number)) groups.set(sp.number, []);
      groups.get(sp.number).push({ ...rec, suffix: sp.suffix });
    }
    const hostByName = new Map((ctx.hosts || []).map((h) => [norm(h), h]));
    const eng = ctx.engineers || [];
    const regAll = ctx.register || [];

    for (const [number, rows] of [...groups.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const year = MN.yearOf(number);
      // the oldest suffix first; rows without a suffix (the number alone) count as the oldest
      rows.sort((a, b) => (a.suffix < b.suffix ? -1 : a.suffix > b.suffix ? 1 : a.rowNumber - b.rowNumber));
      const latest = rows[rows.length - 1];
      // the value of each column: the latest row that has one (rows of one mission repeat the once-per-mission values)
      const pick = (key) => {
        let first = null;
        for (let i = rows.length - 1; i >= 0; i--) {
          const v = rows[i].cells[key];
          if (v !== "" && v != null && text(v) !== "" || v instanceof Date) { if (first == null) first = v; else if (!sameRaw(first, v) && !out.warnings.conflicts.some((c) => c.number === number && c.field === key)) out.warnings.conflicts.push({ number, field: key }); }
        }
        return first == null ? "" : first;
      };
      const sameRaw = (a, b) => (a instanceof Date && b instanceof Date) ? a.getTime() === b.getTime() : norm(text(a)) === norm(text(b));
      const problem = (field, message) => out.problems.push({ number, field, message });
      const existingRows = regAll.filter((r) => r.number === number).sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
      const main = existingRows[0] || null;
      // on the chosen board and shift already? If not, and the copy option is on, it comes in as a duplicate there
      const here = ctx.boardId ? existingRows.find((r) => r.boardId === ctx.boardId && r.shift === (ctx.shift || "day")) : null;
      const copy = !!(ctx.copyToBoard && ctx.boardId && main && !here);
      const update = ctx.mode === "update";
      const regMain = copy ? null : (here || main);   // the row the plain fields are compared with
      const m = { number, kind: regMain ? "fill" : "create", rowNumbers: rows.map((r) => r.rowNumber), existingId: regMain ? regMain.id : null, copy, changes: [] };

      // ----- who, where, when
      const customer = text(pick("customer"));
      const hostText = text(pick("host"));
      const hostParts = hostText ? hostText.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean) : [];
      const hosts = [];
      for (const h of hostParts) {
        const hit = hostByName.get(norm(h));
        if (hit) { if (!hosts.includes(hit)) hosts.push(hit); }
        else { if (!hosts.includes(h)) hosts.push(h); out.unmatched.hosts[h] = (out.unmatched.hosts[h] || 0) + 1; }
      }
      const engTyped = text(pick("engineer"));
      let engineerId = null;
      if (engTyped) {
        const t = norm(engTyped);
        const exact = eng.filter((e) => norm(e.label) === t);
        const first = eng.filter((e) => norm(e.label).split(" ")[0] === t.split(" ")[0] && (t.split(" ").length === 1 || norm(e.label).startsWith(t)));
        const hit = exact.length === 1 ? exact[0] : first.length === 1 ? first[0] : null;
        if (hit) engineerId = hit.id; else out.unmatched.engineers[engTyped] = (out.unmatched.engineers[engTyped] || 0) + 1;
      }
      const sd = B.parseDate(pick("startDate"));
      const fd = B.parseDate(pick("finishDate"));
      if (sd.error) problem("startDate", `Start date: ${sd.error}`);
      if (fd.error) problem("finishDate", `Finish date: ${fd.error}`);
      let openedOn = sd.value || "";
      let closedOn = fd.value || "";

      // ----- the suffix periods: one per row that has a suffix
      const periodsRaw = [];
      const seen = new Set();
      for (const r of rows) {
        if (!r.suffix || seen.has(r.suffix)) continue;
        seen.add(r.suffix);
        const month = parseMonth(r.cells.month, year);
        const planWord = norm(text(r.cells.plan));
        periodsRaw.push({ suffix: r.suffix, month, plan: planWord ? (/^(continue|cont)/.test(planWord) ? "continue" : "close") : "", rowNumber: r.rowNumber });
      }
      const missingMonth = periodsRaw.filter((p) => !p.month);
      if (missingMonth.length) problem("month", `Month of ${missingMonth.map((p) => p.suffix).join(", ")} could not be read: the suffix is left out.`);
      const periods = periodsRaw.filter((p) => p.month).sort((a, b) => (a.suffix < b.suffix ? -1 : 1));
      // gaps and doubles
      const months = [...new Set(periods.map((p) => p.month))].sort();
      for (let i = 1; i < months.length; i++) if (monthIndex(months[i]) - monthIndex(months[i - 1]) > 1) { out.warnings.skippedMonths.push({ number, from: months[i - 1], to: months[i] }); break; }
      if (periods.length > months.length) out.warnings.sameMonth.push({ number, count: periods.length - months.length });

      // is it finished? The latest row's status, or a finish date
      const statusWord = text(latest.cells.status);
      const finished = !!closedOn || closedWord(statusWord);
      if (!openedOn && periods.length) openedOn = periods[0].month;
      if (finished && !closedOn) closedOn = periods.length ? monthEnd(periods[periods.length - 1].month) : (openedOn || ctx.today || "");
      m.closed = regMain ? regMain.status === "closed" : finished;
      m.finishNote = finished && !fd.value ? "no Finish date in the workbook: the end of its last month was used" : "";

      // ----- fill or create the plain fields
      const reg = {};
      const SHOW = { parts: B.partsText, agreedPace: B.paceText, wishedPace: B.paceText, customerContacts: B.contactsText, breakpoint: B.breakpointText,
        customerRates: B.ratesText, pieceRates: B.ratesText, engineerId: (id) => (eng.find((e) => e.id === id) || {}).label || "", financeDocs: (v) => (v || []).join(", "), hosts: (v) => (v || []).join(", ") };
      const shown = (key, v) => (SHOW[key] ? SHOW[key](v) : v == null ? "" : String(v)).replace(/\n/g, " · ");
      const sameVal = (a, b) => JSON.stringify(a == null ? "" : a) === JSON.stringify(b == null ? "" : b) || norm(shown("x", a)) === norm(shown("x", b));
      /* a value goes in when the app has none, or (update mode) when the app has a different one: that one is listed as old -> new */
      const accept = (key, val, current, base) => {
        if (isEmptyVal(val)) return false;
        if (!base || isEmptyVal(current)) return true;
        if (update && !(SHOW[key] ? norm(shown(key, val)) === norm(shown(key, current)) : sameVal(val, current))) {
          m.changes.push({ field: key, from: shown(key, current), to: shown(key, val) });
          return true;
        }
        return false;
      };
      const want = (key, val, current) => { if (accept(key, val, current, regMain)) reg[key] = val; };
      want("customer", customer, main && main.customer);
      if (hosts.length) want("host", hosts[0], main && main.host);
      if (hosts.length > 1) want("hosts", hosts, main && main.hosts);
      want("engineerId", engineerId, main && main.engineerId);
      want("openedOn", openedOn, main && main.openedOn);
      if (!regMain && m.closed) { reg.status = "closed"; reg.closedOn = closedOn; }
      m.register = reg;

      // ----- the job details
      const leftOut = [];   // what could not be read is kept as typed, in the note, instead of being lost
      const keep = (label, raw) => { if (raw) leftOut.push(`${label} (workbook): ${raw}`); };
      const details = {};
      const dcur = main || {};
      const dwant = (key, val, current) => { if (accept(key, val, current, main)) details[key] = val; };
      if (have.details) {
        const code = text(pick("customerCode")).toUpperCase().replace(/\s+/g, "");
        if (code && !JD_CODE.test(code)) { problem("customerCode", `Customer code "${code}" is not 6 digits, or P and 9 digits: kept as a note instead.`); keep("Customer code", code); }
        else dwant("customerCode", code, dcur.customerCode);
        const parts = parseParts(pick("partNumber"), pick("partName"));
        if (parts.error) problem("parts", `Part number / name: ${parts.error}: left out.`); else dwant("parts", parts.value, dcur.parts);
        dwant("description", text(pick("description")), dcur.description);
        dwant("prescriber", text(pick("prescriber")), dcur.prescriber);
        for (const [k, kind] of [["system", "system"], ["subSystem", "subsystem"], ["missionType", "mission_type"], ["operation", "operation"]]) {
          const v = text(pick(k));
          dwant(k, v, dcur[k]);
          if (v && ctx.listValues && ctx.listValues[kind] && !ctx.listValues[kind].some((x) => sameText(x, v))) {
            (out.unknownList[kind] = out.unknownList[kind] || new Set()).add(v);
          }
        }
        const bp = B.parseBreakpoint(text(pick("breakpoint")));
        if (bp.error) { problem("breakpoint", `${bp.error}: kept as a note instead.`); keep("Breakpoint", text(pick("breakpoint"))); } else dwant("breakpoint", bp.value, dcur.breakpoint);
        for (const [k, label] of [["agreedPace", "Agreed pace"], ["wishedPace", "Wished pace"]]) {
          const pc = B.parsePace(text(pick(k)), label);
          if (pc.error) { problem(k, `${pc.error}: kept as a note instead.`); keep(label, text(pick(k))); } else dwant(k, pc.value, dcur[k]);
        }
        const cc = B.parseContacts(text(pick("customerContacts")));
        if (cc.error) { problem("customerContacts", `${cc.error}: kept as a note instead.`); keep("Customer contact", text(pick("customerContacts"))); } else dwant("customerContacts", cc.value, dcur.customerContacts);
        const wiRaw = text(pick("wiStatus"));
        if (wiRaw) {
          const wi = /^rec[a-z]*ved$/i.test(wiRaw) ? { value: "Uploaded" } : B.parseWiStatus(wiRaw);
          if (wi.error) problem("wiStatus", `${wi.error}: left out.`);
          else if (wi.value && (!main || (update && wi.value !== dcur.wiStatus))) { if (main) m.changes.push({ field: "wiStatus", from: dcur.wiStatus || "", to: wi.value }); details.wiStatus = wi.value; }
        }
      } else if (rows.some((r) => ["customerCode", "partNumber", "description"].some((k) => text(r.cells[k])))) out.skippedByRights.details = true;
      m.details = details;

      // ----- the admin fields, the money, the notes
      const admin = {};
      const awant = (key, val, current) => { if (accept(key, val, current, main)) admin[key] = val; };
      const notes = [];
      if (have.admin) {
        const de = text(pick("dataEntry"));
        if (de) { const e = ENTRY(de); if (e) awant("dataEntry", e, dcur.dataEntry); else problem("dataEntry", `DATA ENTRY "${de}" is not IN USED or UNUSED: left out.`); }
        awant("moStatus", text(pick("moStatus")), dcur.moStatus);
        const it = text(pick("invoicingType"));
        if (it) { const t = INVOICE(it); if (t) awant("invoicingType", t, dcur.invoicingType); else problem("invoicingType", `Invoicing type "${it}" is not one of ${B.INVOICING_TYPES.join(", ")}: left out.`); }
        awant("rateProfile", text(pick("rateProfile")), dcur.rateProfile);
        awant("riskAnalysis", text(pick("riskAnalysis")), dcur.riskAnalysis);
        const fin = parseFinance(pick("financeDocs"));
        awant("financeDocs", fin.docs, dcur.financeDocs);
        if (fin.remark) awant("financeRemark", fin.remark, dcur.financeRemark);
      } else if (rows.some((r) => ["dataEntry", "moStatus", "invoicingType", "financeDocs"].some((k) => text(r.cells[k])))) out.skippedByRights.admin = true;
      m.admin = admin;

      const money = {};
      if (have.rates) {
        const cur = ctx.moneyOf ? ctx.moneyOf(number) : {};
        for (const [k, label, unit] of [["customerRates", "Rate for Customer", "hour"], ["pieceRates", "Rate/Piece", "piece"]]) {
          const raw = text(pick(k));
          if (!raw || /^[-\u2013\u2014]+$/.test(raw) || /^n\/?a$/i.test(raw)) continue;   // "-" and N/A mean nothing here
          const pr = B.parseRates(raw, label, unit);
          if (pr.error) { problem(k, `${pr.error}: kept as a note instead.`); notes.push(`${label} (workbook): ${raw}`); }
          else if (accept(k, pr.value, cur[k], main)) money[k] = pr.value;
        }
        const rk = text(pick("remark"));
        if (rk && !/^[-\u2013\u2014]+$/.test(rk)) notes.push(rk);
        for (const x of leftOut) notes.push(x);
        // a Trigo name that matches no engineer cannot be an engineer link: it is kept as typed, in the note
        if (engTyped && !engineerId && !(main && main.engineerId)) notes.push(`Trigo responsible (workbook): ${engTyped}`);
      } else if (rows.some((r) => ["customerRates", "pieceRates", "remark"].some((k) => text(r.cells[k])))) out.skippedByRights.rates = true;
      const fees = {};
      if (have.fees) {
        const cur = ctx.moneyOf ? ctx.moneyOf(number) : {};
        for (const k of ["managementFee", "transport"]) {
          const v = text(pick(k));
          if (accept(k, v, cur[k], main)) fees[k] = v;
        }
      } else if (rows.some((r) => ["managementFee", "transport"].some((k) => text(r.cells[k])))) out.skippedByRights.fees = true;
      m.money = money;
      m.fees = fees;
      // one note holding the workbook's Remark, once: a re-run finds it and adds nothing
      const have0 = ctx.notesOf ? ctx.notesOf(number) : [];
      m.note = notes.length && !have0.some((b) => /^Workbook remark/i.test(b)) ? "Workbook remark: " + notes.join("\n") : "";

      // ----- the suffix periods: the dates inside a month are not in the workbook, so they are worked out
      m.periods = [];
      if (have.suffix && periods.length) {
        const existing = (ctx.suffixes || []).filter((s) => s.number === number);
        if (existing.length) m.periodsNote = "already has suffixes in the app: none added";
        else {
          const built = [];
          periods.forEach((p, i) => {
            const prev = built[i - 1];
            let startsOn;
            if (!prev) startsOn = openedOn && openedOn > p.month && openedOn <= monthEnd(p.month) ? openedOn : p.month;
            else if (prev.month === p.month) startsOn = addDays(prev.startsOn, 1);
            else startsOn = p.month;
            built.push({ suffix: p.suffix, month: p.month, startsOn, endsOn: null, plan: p.plan || "continue" });
          });
          built.forEach((p, i) => {
            const next = built[i + 1];
            if (next) p.endsOn = addDays(next.startsOn, -1) >= p.startsOn ? addDays(next.startsOn, -1) : p.startsOn;
            else if (m.closed) { const end = closedOn || monthEnd(p.month); p.endsOn = end >= p.startsOn ? end : p.startsOn; p.plan = "close"; }
          });
          m.periods = built;
        }
      }

      // ----- last year's number
      m.previous = "";
      const ly = text(pick("lastYear"));
      if (ly && have.history) {
        const c = MN.check(ly);
        const yo = MN.yearOf(c.number || ly), yn = year;
        const done = (ctx.history || []).some((h) => h.newNumber === number);
        if (!c.ok || yo == null || yo >= yn) { if (!/^(n\/?a|-)$/i.test(ly)) problem("lastYear", `Last year's number "${ly}" is not a number from an earlier year: left out.`); }
        else if (!done) m.previous = c.number;
      }

      const works = Object.keys(reg).length || Object.keys(details).length || Object.keys(admin).length || Object.keys(money).length || Object.keys(fees).length
        || m.note || m.periods.length || m.previous;
      if (regMain && !works) m.kind = "same";
      out.missions.push(m);
    }

    // list the values the Settings lists do not have yet
    for (const k of Object.keys(out.unknownList)) out.unknownList[k] = [...out.unknownList[k]].sort();
    const c = out.counts;
    c.rows = records.length;
    c.missions = out.missions.length;
    c.create = out.missions.filter((m) => m.kind === "create").length;
    c.createClosed = out.missions.filter((m) => m.kind === "create" && m.closed).length;
    c.fill = out.missions.filter((m) => m.kind === "fill").length;
    c.copies = out.missions.filter((m) => m.copy).length;
    c.changes = out.missions.reduce((n, m) => n + m.changes.length, 0);
    c.changed = out.missions.filter((m) => m.changes.length).length;
    c.same = out.missions.filter((m) => m.kind === "same").length;
    c.periods = out.missions.reduce((n, m) => n + m.periods.length, 0);
    c.previous = out.missions.filter((m) => m.previous).length;
    c.notes = out.missions.filter((m) => m.note).length;
    c.fields = out.missions.reduce((n, m) => n + Object.keys(m.details).length + Object.keys(m.admin).length + Object.keys(m.money).length + Object.keys(m.fees).length, 0);
    return out;
  }

  const api = { readSheet, buildPlan, parseMonth, parseParts, parseFinance, EXTRA_ALIASES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.MissionImport = api;
})(globalThis);
