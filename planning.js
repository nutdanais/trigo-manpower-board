/* Forward-planning logic with no DOM and no database: the plan diff behind
   "Review changes" / "Review & merge", the confirm horizon, and the Capacity
   tab's arithmetic. Kept pure so the same code runs in the browser and in the
   node tests (tests/*.test.js). Loaded before app.js; defines PlanDiff,
   Horizon, Capacity and Sandbox. */

"use strict";

(function (root) {
  const LEAVE_ZONE_KEYS = ["annual", "sick", "business", "unpaid", "exchange"];

  function addDaysISO(iso, n) {
    const d = new Date(iso + "T00:00:00");
    d.setDate(d.getDate() + n);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  /* ================= PlanDiff =================
     Compares two versions of one board's day — `base` (what the day holds now)
     and `proposed` (a fresh carry preview, or a forecast) — and lists the
     differences as items a planner can tick one by one. Both plans have the
     shape cloud.ensurePlanLoaded returns: { missions: [{id, number, shift,
     host, customer, startTime, endTime, engineerId, ppe, remark, hidden,
     members: [empId]}], zones: {annual: [empId], ...} }.

     Missions are matched by number + shift, exactly as the carry-over itself
     matches them (ids differ from day to day). A mission that is on a day twice (one
     mission at two hosts: two cards) is matched by number + shift + host, in both
     plans, so the two cards are never mixed up; a mission on a day once keeps the
     plain key, so a changed host is still a changed field, not a remove and an add. */

  const MISSION_FIELDS = [
    { key: "host", label: "Host" },
    { key: "customer", label: "Customer" },
    { key: "startTime", label: "Start" },
    { key: "endTime", label: "End" },
    { key: "engineerId", label: "Engineer" },
    { key: "ppe", label: "PPE" },
    { key: "remark", label: "Remark" },
  ];

  const missionKey = (m) => m.number + "|" + m.shift;
  /* the key of a mission in a comparison of these plans: number + shift, plus the host for a mission that is on
     a day more than once in any of them */
  function keyer(...plans) {
    const multi = new Set();
    for (const plan of plans) {
      const n = new Map();
      for (const m of (plan && plan.missions) || []) n.set(missionKey(m), (n.get(missionKey(m)) || 0) + 1);
      for (const [k, c] of n) if (c > 1) multi.add(k);
    }
    return (m) => (multi.has(missionKey(m)) ? missionKey(m) + "|" + (m.host || "") : missionKey(m));
  }
  const norm = (v) => (v == null ? "" : String(v).trim());

  /* where each in-scope employee sits in a plan: a mission (by key), a leave
     zone, or standby (not stored anywhere) */
  function placements(plan, scope, keyOf = missionKey) {
    const out = new Map();
    for (const m of plan.missions || []) {
      for (const id of m.members || []) {
        if (scope && !scope.has(id)) continue;
        if (!out.has(id)) out.set(id, { kind: "mission", key: keyOf(m) });
      }
    }
    for (const z of LEAVE_ZONE_KEYS) {
      for (const id of ((plan.zones || {})[z] || [])) {
        if (scope && !scope.has(id)) continue;
        if (!out.has(id)) out.set(id, { kind: "zone", zone: z });
      }
    }
    return out;
  }
  const STANDBY = Object.freeze({ kind: "standby" });
  const samePlace = (a, b) =>
    a.kind === b.kind && (a.kind === "standby" || (a.kind === "mission" ? a.key === b.key : a.zone === b.zone));

  /* opts.employeeIds: the people this diff may touch (a board's active
     roster). Anyone outside it is ignored on both sides. */
  function compute(base, proposed, opts = {}) {
    const scope = opts.employeeIds ? new Set(opts.employeeIds) : null;
    const keyOf = keyer(base, proposed);
    const baseByKey = new Map((base.missions || []).map((m) => [keyOf(m), m]));
    const propByKey = new Map((proposed.missions || []).map((m) => [keyOf(m), m]));
    const items = [];
    const added = new Set();

    for (const [key, pm] of propByKey) {
      const bm = baseByKey.get(key);
      if (!bm) {
        // a hidden mission is a dormant copy — nothing to add to a board
        if (pm.hidden) continue;
        added.add(key);
        items.push({ id: "add:" + key, type: "add", key, mission: pm, members: [], ticked: true });
        continue;
      }
      if (pm.hidden) continue;
      const changes = [];
      for (const f of MISSION_FIELDS) {
        if (norm(bm[f.key]) !== norm(pm[f.key])) changes.push({ field: f.key, label: f.label, before: bm[f.key] ?? "", after: pm[f.key] ?? "" });
      }
      if (bm.hidden) changes.push({ field: "hidden", label: "Visibility", before: "Hidden", after: "Visible" });
      if (changes.length) {
        items.push({ id: "update:" + key, type: "update", key, baseId: bm.id, mission: pm, baseMission: bm, changes, ticked: false });
      }
    }
    for (const [key, bm] of baseByKey) {
      if (propByKey.has(key) || bm.hidden) continue;
      // unticked: the planner may have added it on purpose
      items.push({ id: "remove:" + key, type: "remove", key, baseId: bm.id, mission: bm, ticked: false });
    }

    const bPlace = placements(base, scope, keyOf);
    const pPlace = placements(proposed, scope, keyOf);
    const everyone = new Set([...bPlace.keys(), ...pPlace.keys()]);
    const addItemByKey = new Map(items.filter((i) => i.type === "add").map((i) => [i.key, i]));
    for (const empId of everyone) {
      // a split day (migration-2026-12-13) on either side is left as it is: a move or leave item places a whole
      // day, and applying one would quietly turn the morning and afternoon into one place
      if ((base.halves && base.halves[empId]) || (proposed.halves && proposed.halves[empId])) continue;
      const from = bPlace.get(empId) || STANDBY;
      const to = pPlace.get(empId) || STANDBY;
      if (samePlace(from, to)) continue;
      if (to.kind === "mission" && added.has(to.key)) {
        addItemByKey.get(to.key).members.push({ empId, from });
      } else if (to.kind === "zone") {
        items.push({ id: "leave:" + empId, type: "leave", empId, from, to, ticked: true });
      } else {
        items.push({ id: "move:" + empId, type: "move", empId, from, to, ticked: false });
      }
    }
    return { items, baseByKey, proposedByKey: propByKey };
  }

  /* For the review panel: one group per mission (in mission-number order),
     then leave, then standby. A move or leave item sits under where the
     person is GOING, which is the question the planner is answering. */
  function groups(diff) {
    const byGroup = new Map();
    const put = (gkey, item) => { if (!byGroup.has(gkey)) byGroup.set(gkey, []); byGroup.get(gkey).push(item); };
    for (const it of diff.items) {
      if (it.type === "add" || it.type === "update" || it.type === "remove") put("m:" + it.key, it);
      else if (it.to.kind === "mission") put("m:" + it.to.key, it);
      else if (it.to.kind === "zone") put("z:leave", it);
      else put("z:standby", it);
    }
    const missionOf = (key) => diff.proposedByKey.get(key) || diff.baseByKey.get(key);
    const out = [];
    const missionKeys = [...byGroup.keys()].filter((k) => k.startsWith("m:")).map((k) => k.slice(2));
    missionKeys.sort((a, b) => {
      const ma = missionOf(a), mb = missionOf(b);
      return String(ma.number).localeCompare(String(mb.number), undefined, { numeric: true }) || String(ma.shift).localeCompare(String(mb.shift));
    });
    for (const k of missionKeys) out.push({ id: "m:" + k, kind: "mission", mission: missionOf(k), items: byGroup.get("m:" + k) });
    if (byGroup.has("z:leave")) out.push({ id: "z:leave", kind: "leave", items: byGroup.get("z:leave") });
    if (byGroup.has("z:standby")) out.push({ id: "z:standby", kind: "standby", items: byGroup.get("z:standby") });
    return out;
  }

  /* Each ticked item becomes a list of writes. The order matters: missions are
     created before anyone is placed on them, and removals go last so a person
     moved OUT of a mission that is being removed has already left it. */
  function plan(diff) {
    const ticked = diff.items.filter((i) => i.ticked);
    return {
      adds: ticked.filter((i) => i.type === "add"),
      updates: ticked.filter((i) => i.type === "update"),
      placements: ticked.filter((i) => i.type === "move" || i.type === "leave"),
      removes: ticked.filter((i) => i.type === "remove"),
      count: ticked.length,
    };
  }

  /* ================= PlanDiff merge model =================
     "Review & merge" for a forecast. Where compute() lists lines to tick, this
     lists DECISIONS: for every place the carry-over and the forecast disagree,
     the planner picks "carry" or "forecast", and nothing is decided for them
     except where there is no collision to decide.

     Items (each { id, type, decision: null | "carry" | "forecast",
     forecaster }):
       person  someone the two plans place differently. `from` is the
               carry-over place, `to` the forecast place. Pre-decided
               "forecast" when the carry-over has them on Standby: nobody's
               plan is overruled then. Not listed at all when the forecast
               simply doesn't mention them (Standby there) and their
               carry-over mission isn't in the forecast either — they follow
               that mission's own remove decision instead.
       field   one changed mission detail (host, start, engineer...), so a
               planner can take the new start time and keep the old engineer.
       add     a mission only the forecast has. Pre-decided "forecast"; a
               person whose forecast place is this mission can only take the
               forecast side while the mission is being added (see locked).
       remove  a carry-over mission the forecast doesn't have. "forecast"
               removes it and sends whoever stays on it to Standby.

     toDiff() turns the decisions into compute()'s item shape, so the write
     path (cloud.applyPlanDiff) is exactly the one already in use.
     decisionRows() is the log (and the alerts) record_forecast_merge takes. */
  function computeMerge(base, forecast, opts = {}) {
    const scope = opts.employeeIds ? new Set(opts.employeeIds) : null;
    const holds = forecast.holds || {};
    const keyOf = keyer(base, forecast);
    const baseByKey = new Map((base.missions || []).map((m) => [keyOf(m), m]));
    const propByKey = new Map((forecast.missions || []).map((m) => [keyOf(m), m]));
    const items = [];
    const addKeys = new Set(), removeKeys = new Set();

    for (const [key, fm] of propByKey) {
      const bm = baseByKey.get(key);
      if (!bm) {
        addKeys.add(key);
        items.push({ id: "add:" + key, type: "add", key, mission: fm, forecaster: fm.createdBy || null, decision: "forecast" });
        continue;
      }
      const by = fm.updatedBy || fm.createdBy || null;
      for (const f of MISSION_FIELDS) {
        if (norm(bm[f.key]) === norm(fm[f.key])) continue;
        items.push({ id: "field:" + key + ":" + f.key, type: "field", key, field: f.key, label: f.label,
                     carry: bm[f.key] ?? "", forecast: fm[f.key] ?? "", forecaster: by, decision: null });
      }
      if (bm.hidden) {
        items.push({ id: "field:" + key + ":hidden", type: "field", key, field: "hidden", label: "Visibility",
                     carry: "Hidden", forecast: "Visible", forecaster: by, decision: null });
      }
    }
    for (const [key, bm] of baseByKey) {
      if (propByKey.has(key) || bm.hidden) continue;
      removeKeys.add(key);
      items.push({ id: "remove:" + key, type: "remove", key, mission: bm, forecaster: null, decision: null });
    }

    const bPlace = placements(base, scope, keyOf);
    const pPlace = placements(forecast, scope, keyOf);
    const people = new Map();
    for (const empId of new Set([...bPlace.keys(), ...pPlace.keys()])) {
      const from = bPlace.get(empId) || STANDBY;
      const to = pPlace.get(empId) || STANDBY;
      people.set(empId, { from, to });
      if (samePlace(from, to)) continue;
      // the forecast is silent about them: only a collision when it planned
      // their carry-over mission without them
      if (to.kind === "standby" && !(from.kind === "mission" && propByKey.has(from.key))) continue;
      const free = from.kind === "standby";
      items.push({ id: "person:" + empId, type: "person", empId, from, to, free,
                   forecaster: to.kind === "standby" ? null : (holds[empId] || null),
                   decision: free ? "forecast" : null });
    }
    return { items, byId: new Map(items.map((i) => [i.id, i])), people, baseByKey, proposedByKey: propByKey, addKeys, removeKeys };
  }

  /* a person bound for a new mission that isn't being added stays on the carry-over */
  function mergeLocked(model, it) {
    return !!it && it.type === "person" && it.to.kind === "mission" && model.addKeys.has(it.to.key)
      && decisionOf(model, "add:" + it.to.key) !== "forecast";
  }
  function decisionOf(model, id) {
    const it = model.byId.get(id);
    if (!it) return null;
    return mergeLocked(model, it) ? "carry" : it.decision;
  }
  function decide(model, id, choice) {
    const it = model.byId.get(id);
    if (!it || mergeLocked(model, it) || (choice !== "carry" && choice !== "forecast" && choice !== null)) return false;
    it.decision = choice;
    return true;
  }
  function pending(model) { return model.items.filter((i) => !decisionOf(model, i.id)); }

  /* where the carry-over side leaves someone: Standby if their mission is removed */
  function carryPlace(model, from) {
    if (from.kind === "mission" && model.removeKeys.has(from.key) && decisionOf(model, "remove:" + from.key) === "forecast") return STANDBY;
    return from;
  }
  /* where each person ends up with the decisions made so far (undecided = carry-over) */
  function resultPlace(model, empId) {
    const p = model.people.get(empId);
    if (!p) return STANDBY;
    const it = model.byId.get("person:" + empId);
    if (it && decisionOf(model, it.id) === "forecast") return p.to;
    return carryPlace(model, p.from);
  }
  function missionOnBoard(model, key) {
    if (model.addKeys.has(key)) return decisionOf(model, "add:" + key) === "forecast";
    if (model.removeKeys.has(key)) return decisionOf(model, "remove:" + key) !== "forecast";
    return model.baseByKey.has(key);
  }

  function toDiff(model) {
    if (pending(model).length) throw new Error("Every difference needs a decision before it can be applied.");
    const chosen = (it) => decisionOf(model, it.id) === "forecast";
    const items = [];
    const adds = new Map();
    for (const it of model.items) {
      if (it.type !== "add" || !chosen(it)) continue;
      const a = { id: it.id, type: "add", key: it.key, mission: it.mission, members: [], ticked: true };
      adds.set(it.key, a);
      items.push(a);
    }
    const fieldsByKey = new Map();
    for (const it of model.items) {
      if (it.type !== "field" || !chosen(it)) continue;
      if (!fieldsByKey.has(it.key)) fieldsByKey.set(it.key, []);
      fieldsByKey.get(it.key).push(it);
    }
    for (const [key, fields] of fieldsByKey) {
      const bm = model.baseByKey.get(key), fm = model.proposedByKey.get(key);
      const mission = { ...bm };
      const changes = [];
      for (const f of fields) {
        if (f.field !== "hidden") mission[f.field] = fm[f.field];
        changes.push({ field: f.field, label: f.label, before: f.carry, after: f.forecast });
      }
      items.push({ id: "update:" + key, type: "update", key, baseId: bm.id, mission, baseMission: bm, changes, ticked: true });
    }
    for (const it of model.items) {
      if (it.type !== "person" || !chosen(it)) continue;
      if (it.to.kind === "mission" && adds.has(it.to.key)) adds.get(it.to.key).members.push({ empId: it.empId, from: it.from });
      else items.push({ id: (it.to.kind === "zone" ? "leave:" : "move:") + it.empId, type: it.to.kind === "zone" ? "leave" : "move",
                        empId: it.empId, from: it.from, to: it.to, ticked: true });
    }
    for (const it of model.items) {
      if (it.type !== "remove" || !chosen(it)) continue;
      items.push({ id: it.id, type: "remove", key: it.key, baseId: it.mission.id, mission: it.mission, ticked: true });
    }
    return { items, baseByKey: model.baseByKey, proposedByKey: model.proposedByKey };
  }

  /* One row per decision for record_forecast_merge. `label` turns a place
     ({kind, key|zone}) and a field value into the text the log shows —
     the app owns those words (zone names, engineer names). */
  function decisionRows(model, label, reasons = {}) {
    // "number|shift" or, for a mission on a day twice, "number|shift|host": the log keeps the number and the shift
    const split = (key) => { const [n, s] = key.split("|"); return { mission_number: n, mission_shift: s }; };
    const rows = [];
    for (const it of model.items) {
      const choice = decisionOf(model, it.id);
      if (!choice) continue;
      const row = { type: it.type, choice, reason: (reasons[it.id] || "").trim() || null,
                    employee_id: null, mission_number: null, mission_shift: null, field: null };
      if (it.type === "person") {
        row.employee_id = it.empId;
        const at = it.to.kind === "mission" ? it.to : (it.from.kind === "mission" ? it.from : null);
        if (at) Object.assign(row, split(at.key));
        row.carry_value = label.place(carryPlace(model, it.from));
        row.forecast_value = label.place(it.to);
      } else {
        Object.assign(row, split(it.key));
        if (it.type === "field") {
          row.field = it.field;
          row.carry_value = label.field(it.field, it.carry);
          row.forecast_value = label.field(it.field, it.forecast);
        } else if (it.type === "add") {
          row.carry_value = "Not on the carry-over";
          row.forecast_value = label.place({ kind: "mission", key: it.key });
        } else {
          row.carry_value = "Keep";
          row.forecast_value = "Remove (not in the forecast)";
        }
      }
      rows.push(row);
    }
    return rows;
  }

  const PlanDiff = { compute, groups, plan, missionKey, keyer, MISSION_FIELDS, STANDBY,
                     computeMerge, decisionOf, decide, pending, mergeLocked, carryPlace, resultPlace, missionOnBoard, toDiff, decisionRows };

  /* ================= Horizon =================
     A confirmed plan exists up to the Nth next working day (N = 1: tomorrow,
     or Monday from a Friday). Every date after that is forecast. Past dates,
     today and non-working days in between stay confirmed as they always were. */
  function horizonEnd(today, isNonWorking, n = 1) {
    let d = today;
    let found = 0;
    // a board that never works would loop forever; 60 days is far past any holiday
    for (let i = 0; i < 60 && found < n; i++) {
      d = addDaysISO(d, 1);
      if (!isNonWorking(d)) found++;
    }
    return d;
  }
  const Horizon = { end: horizonEnd, N: 1 };

  /* ================= PlanStatus =================
     What the pill beside the date picker says about the plan on screen.
       forecast   the date is after the horizon
       locked     the day is locked
       empty      nothing on the board (no mission, nobody on leave)
       holiday    nonWorking: no review is expected, so empty reads "holiday"
                  and anything on it is already planned
       stamped    carried over from a working day or had its forecast merged
                  (null = stamps unknown: older database or not read yet,
                  read as planned so nothing raises a false alarm)
       stale      the source day changed after the carry
     Returns { state, past, today } with state one of
     forecast | locked | holiday | empty | planned | stale | draft. */
  function planStatus({ forecast, locked, empty, nonWorking, stamped, stale, date, today }) {
    const out = (state) => ({ state, past: !!date && !!today && date < today, today: !!date && date === today });
    if (forecast) return out("forecast");
    if (locked) return out("locked");
    if (empty) return out(nonWorking ? "holiday" : "empty");
    if (nonWorking || stamped === null || stamped === undefined) return out("planned");
    if (!stamped) return out("draft");
    return out(stale ? "stale" : "planned");
  }
  const PlanStatus = { of: planStatus };

  /* ================= Capacity =================
     Everything the Capacity grid shows is derived here from raw rows, so the
     numbers can be tested without a browser. */

  /* ISO week, Monday first: the Sunday that closes the week `iso` is in */
  function weekEnd(iso) {
    const dow = new Date(iso + "T00:00:00").getDay();   // 0 = Sun
    return addDaysISO(iso, dow === 0 ? 0 : 7 - dow);
  }
  function weekStart(iso) {
    const dow = new Date(iso + "T00:00:00").getDay();
    return addDaysISO(iso, dow === 0 ? -6 : 1 - dow);
  }

  /* inputs:
       boards      [{id}]
       employees   [{id, boardId, contract, active}]
       dates       [iso]
       isForecast  (boardId, date) -> bool — beyond that board's horizon
       confirmed   { assignments: [{employee_id, plan_date, mission_id, zone}],
                     missions:    [{id, board_id, hidden}] }
       forecast    { assignments: [{employee_id, plan_date, forecast_mission_id, zone}],
                     missions:    [{id, board_id}] }
     returns { [boardId]: { [date]: { headPerm, headOncall, leavePerm,
       leaveOncall, availPerm, availOncall, available, named } } }

     Available is the CURRENT roster minus leave — future hires and exits are
     not known here (the UI says so). Leave and "named" come from confirmed
     rows up to a board's horizon and from forecast rows after it.
     boardOn (e, date) -> boardId, optional: where someone works that day (a
     loan to another board); without it everyone counts on e.boardId. A board's
     forecast date leaves loans out (a forecast is planned with everyone on
     their own board); its confirmed dates follow them. */
  function aggregate({ boards, employees, dates, isForecast, confirmed, forecast, boardOn }) {
    const active = employees.filter((e) => e.active !== false);
    const empById = new Map(active.map((e) => [e.id, e]));
    const where = boardOn || ((e) => e.boardId);
    const onBoard = (e, boardId, d) => (isForecast(boardId, d) ? e.boardId : where(e, d)) === boardId;
    const out = {};
    for (const b of boards) {
      out[b.id] = {};
      const own = active.filter((e) => e.boardId === b.id);
      for (const d of dates) {
        const emps = boardOn ? active.filter((e) => onBoard(e, b.id, d)) : own;
        const headPerm = emps.filter((e) => e.contract !== "oncall").length;
        const headOncall = emps.length - headPerm;
        out[b.id][d] = { headPerm, headOncall, leavePerm: 0, leaveOncall: 0, availPerm: headPerm, availOncall: headOncall, available: headPerm + headOncall, named: 0, _named: new Set() };
      }
    }
    const cMissions = new Map(((confirmed && confirmed.missions) || []).map((m) => [m.id, m]));
    const fMissions = new Map(((forecast && forecast.missions) || []).map((m) => [m.id, m]));
    const tally = (rows, missionField, missions, wantForecast) => {
      for (const a of rows || []) {
        const e = empById.get(a.employee_id);
        if (!e) continue;
        // a forecast place is always on their own board's forecast
        const bid = wantForecast ? e.boardId : where(e, a.plan_date);
        const cell = out[bid] && out[bid][a.plan_date];
        if (!cell) continue;
        if (!!isForecast(bid, a.plan_date) !== wantForecast) continue;
        if (a.zone && LEAVE_ZONE_KEYS.includes(a.zone)) {
          if (e.contract === "oncall") cell.leaveOncall++; else cell.leavePerm++;
        } else if (a[missionField]) {
          const m = missions.get(a[missionField]);
          if (!m || m.hidden || m.board_id !== bid) continue;
          cell._named.add(a.employee_id);
        }
      }
    };
    tally(confirmed && confirmed.assignments, "mission_id", cMissions, false);
    tally(forecast && forecast.assignments, "forecast_mission_id", fMissions, true);
    for (const b of Object.keys(out)) {
      for (const d of Object.keys(out[b])) {
        const c = out[b][d];
        c.availPerm = Math.max(0, c.headPerm - c.leavePerm);
        c.availOncall = Math.max(0, c.headOncall - c.leaveOncall);
        c.available = c.availPerm + c.availOncall;
        c.named = c._named.size;
        delete c._named;
      }
    }
    return out;
  }

  /* demand rows -> { [boardId]: { [date]: total } } */
  function demandTotals(rows) {
    const out = {};
    for (const r of rows || []) {
      const b = out[r.board_id] || (out[r.board_id] = {});
      b[r.plan_date] = (b[r.plan_date] || 0) + (Number(r.headcount) || 0);
    }
    return out;
  }

  /* The dates "Fill right to end of week" writes: every date after `date` up
     to that week's Sunday, restricted to the ones on the grid and working for
     the board. */
  function fillRightDates(date, gridDates, isWorking) {
    const end = weekEnd(date);
    return gridDates.filter((d) => d > date && d <= end && isWorking(d));
  }

  /* ================= Sandbox =================
     The Capacity tab is a private what-if: demand starts from the crew on the
     running board (the baseline) and the person's own requests are laid on
     top. Nothing here is saved to the database; the requests live in the
     browser, per person and board. All pure, so the numbers can be tested. */

  const SEP = "\u0001";
  /* One row per mission: number + shift, as the carry-over matches missions.
     A mission with no number falls back to host + customer + shift. */
  const sandboxKey = (m) => (m.number ? "m" + SEP + m.number + SEP + m.shift
    : "h" + SEP + (m.host || "") + SEP + (m.customer || "") + SEP + m.shift);
  const requestKey = (id) => "r" + SEP + id;

  /* The baseline of one board: for every date, how many people are on each
     mission.
       boardId, dates [iso]
       isForecast (date) -> bool         beyond the board's confirm horizon
       confirmed  { missions: [{id, board_id, plan_date, number, shift, host, customer, hidden}],
                    assignments: [{employee_id, plan_date, mission_id}] }
       forecast   { missions: [...same, no hidden], assignments: [{employee_id, plan_date, forecast_mission_id}] }
       fallback   { date, missions: [{number, shift, host, customer, hidden, members: [empId]}] } | null
                  the latest working day with missions before the range
       closed     [{number, shift, closedOn}]   missions closed on the Missions tab
       activeIds  Set of employee ids that count (the active roster), optional
     A date with people placed (confirmed up to the horizon, forecast after it)
     shows them. A date with nobody placed yet repeats the latest confirmed day
     that has people (in the range, else the fallback), leaving out a mission
     closed before that date.
     -> { rows: [{key, number, shift, host, customer, base: {date: n}}],
          source: {date: "confirmed" | "forecast" | "repeat" | "none"}, repeatDate } */
  function baseline({ boardId, dates, isForecast, confirmed, forecast, fallback, closed, activeIds }) {
    const counts = (plan, missionField) => {
      const crew = new Map();
      for (const a of (plan && plan.assignments) || []) {
        if (!a[missionField] || (activeIds && !activeIds.has(a.employee_id))) continue;
        crew.set(a[missionField], (crew.get(a[missionField]) || 0) + 1);
      }
      const byDate = new Map();
      for (const m of (plan && plan.missions) || []) {
        if (m.board_id !== boardId || m.hidden) continue;
        const n = crew.get(m.id) || 0;
        if (!n) continue;
        if (!byDate.has(m.plan_date)) byDate.set(m.plan_date, []);
        byDate.get(m.plan_date).push({ number: m.number || "", shift: m.shift, host: m.host || "", customer: m.customer || "", n });
      }
      return byDate;
    };
    const conf = counts(confirmed, "mission_id");
    const fore = counts(forecast, "forecast_mission_id");

    // the day to repeat: the latest confirmed date in the range with people, else the fallback
    let repeatDate = null, repeat = [];
    for (const d of dates) if (!isForecast(d) && conf.has(d)) { repeatDate = d; repeat = conf.get(d); }
    if (!repeatDate && fallback && fallback.date) {
      const list = [];
      for (const m of fallback.missions || []) {
        if (m.hidden) continue;
        const n = (m.members || []).filter((id) => !activeIds || activeIds.has(id)).length;
        if (n) list.push({ number: m.number || "", shift: m.shift, host: m.host || "", customer: m.customer || "", n });
      }
      if (list.length) { repeatDate = fallback.date; repeat = list; }
    }
    const closedOn = new Map((closed || []).filter((c) => c.closedOn).map((c) => [c.number + SEP + c.shift, c.closedOn]));

    const rows = new Map();
    const source = {};
    for (const d of dates) {
      const own = (isForecast(d) ? fore : conf).get(d);
      let list;
      if (own) { list = own; source[d] = isForecast(d) ? "forecast" : "confirmed"; }
      else {
        list = repeat.filter((m) => { const c = closedOn.get(m.number + SEP + m.shift); return !(c && c < d); });
        source[d] = list.length ? "repeat" : "none";
      }
      for (const m of list) {
        const key = sandboxKey(m);
        let r = rows.get(key);
        if (!r) { r = { key, number: m.number, shift: m.shift, host: m.host, customer: m.customer, base: {} }; rows.set(key, r); }
        // the details of the latest day it appears on
        r.host = m.host; r.customer = m.customer;
        r.base[d] = (r.base[d] || 0) + m.n;
      }
    }
    return { rows: sortRows([...rows.values()]), source, repeatDate };
  }
  function sortRows(rows) {
    return rows.sort((a, b) => (a.host || "").localeCompare(b.host || "") || (a.shift === "night") - (b.shift === "night") ||
      (a.number || "").localeCompare(b.number || "") || (a.customer || "").localeCompare(b.customer || ""));
  }

  const inRange = (d, r) => d >= r.from && (!r.to || d <= r.to);

  /* The outcome: the baseline rows with the person's requests laid on top.
     requests, in the order they were made (on === false: switched off):
       { id, kind: "new",    host, customer, shift, headcount, from, to|null }
       { id, kind: "change", key, headcount, from, to|null }    a running mission's crew (0: it ends)
       { id, kind: "cells",  key, cells: {date: n} }            numbers typed into the grid
     New missions go in first, then the changes, then the typed cells, so a
     typed number always wins. A request for a mission that is no longer in
     the baseline does nothing and is reported in `orphans`.
     -> { rows: [{...row, values: {date: n}, isNew?, reqId?}], orphans: Set(id) } */
  function apply(baseRows, requests, dates) {
    const rows = baseRows.map((r) => ({ ...r, base: { ...r.base }, values: { ...r.base } }));
    const live = (requests || []).filter((q) => q && q.on !== false);
    for (const q of live.filter((x) => x.kind === "new")) {
      const values = {};
      for (const d of dates) if (inRange(d, q)) values[d] = Math.max(0, Number(q.headcount) || 0);
      rows.push({ key: requestKey(q.id), reqId: q.id, isNew: true, number: "", shift: q.shift === "night" ? "night" : "day",
        host: q.host || "", customer: q.customer || "", base: {}, values });
    }
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const orphans = new Set();
    for (const q of (requests || [])) if (q && q.kind !== "new" && !byKey.has(q.key)) orphans.add(q.id);
    for (const q of live.filter((x) => x.kind === "change")) {
      const r = byKey.get(q.key);
      if (!r) continue;
      for (const d of dates) if (inRange(d, q)) r.values[d] = Math.max(0, Number(q.headcount) || 0);
    }
    for (const q of live.filter((x) => x.kind === "cells")) {
      const r = byKey.get(q.key);
      if (!r) continue;
      for (const d of dates) if (q.cells && q.cells[d] != null) r.values[d] = Math.max(0, Number(q.cells[d]) || 0);
    }
    return { rows: sortRows(rows), orphans };
  }

  /* per date: the sum of a field ("values" or "base") over the rows */
  function totals(rows, dates, field) {
    return dates.map((d) => rows.reduce((s, r) => s + ((r[field] || {})[d] || 0), 0));
  }
  /* rows grouped by host, in row order: [{host, rows}] */
  function byHost(rows) {
    const out = [];
    for (const r of rows) {
      const last = out[out.length - 1];
      if (last && last.host === r.host) last.rows.push(r); else out.push({ host: r.host, rows: [r] });
    }
    return out;
  }

  /* Numbers typed into the grid: cells [{key, date, value}] (value null: take
     my typed number away). Returns a new requests list. A typed number equal
     to what the cell would show anyway is not kept, and a "cells" request
     with nothing left in it goes. newId() names a new request. */
  function setCells(requests, cells, baseRows, dates, newId) {
    let out = (requests || []).map((q) => (q.kind === "cells" ? { ...q, cells: { ...q.cells } } : q));
    const touched = new Set(cells.map((c) => c.key));
    // what each cell shows without the typed numbers of the rows being changed
    const under = apply(baseRows, out.filter((q) => !(q.kind === "cells" && touched.has(q.key))), dates);
    const underByKey = new Map(under.rows.map((r) => [r.key, r]));
    for (const c of cells) {
      const row = underByKey.get(c.key);
      if (!row) continue;
      let q = out.find((x) => x.kind === "cells" && x.key === c.key);
      const same = c.value == null || Math.max(0, Math.round(Number(c.value))) === (row.values[c.date] || 0);
      if (same) { if (q) delete q.cells[c.date]; continue; }
      if (!q) { q = { id: newId(), kind: "cells", key: c.key, cells: {}, on: true }; out.push(q); }
      q.on = true;
      q.cells[c.date] = Math.max(0, Math.round(Number(c.value)));
    }
    return out.filter((q) => q.kind !== "cells" || Object.keys(q.cells).length);
  }

  const Sandbox = { baseline, apply, totals, byHost, setCells, sandboxKey, requestKey };

  /* Clipboard text as Excel and the Capacity grid write it: rows split by
     newlines, cells by tabs, one trailing newline. A blank cell clears.
     -> { rows: [[number|null]] } or { error: "<the first value that is not a
     whole number>" }. Nothing but whitespace -> { rows: [] }. */
  function parseClip(text) {
    let t = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
    if (t.endsWith("\n")) t = t.slice(0, -1);
    if (!t.trim()) return { rows: [] };
    const rows = t.split("\n").map((l) => l.split("\t").map((v) => v.trim()));
    for (const r of rows) {
      for (const v of r) if (v !== "" && !(/^\d+(\.0+)?$/.test(v))) return { error: v };
    }
    return { rows: rows.map((r) => r.map((v) => (v === "" ? null : Number(v)))) };
  }

  /* Where a pasted block lands on a grid of nRows x nCols, the selection
     sel = {r0, c0, r1, c1} being where it goes: the block starts at the
     selection's top-left corner; a single value fills the whole selection
     (as in Excel). Cells that would fall off the grid are counted, not
     written. -> { cells: [{r, c, v}], dropped, r0, c0, r1, c1 } (the
     rectangle actually written). */
  function pastePlan(block, sel, nRows, nCols) {
    if (!block.length) return { cells: [], dropped: 0, r0: sel.r0, c0: sel.c0, r1: sel.r0, c1: sel.c0 };
    const single = block.length === 1 && block[0].length === 1;
    const h = single ? sel.r1 - sel.r0 + 1 : block.length;
    const w = single ? sel.c1 - sel.c0 + 1 : Math.max(...block.map((r) => r.length));
    const cells = [];
    let dropped = 0;
    for (let i = 0; i < h; i++) {
      for (let j = 0; j < w; j++) {
        const v = single ? block[0][0] : block[i][j];
        if (v === undefined) continue;          // a short row in a ragged block
        const r = sel.r0 + i, c = sel.c0 + j;
        if (r >= nRows || c >= nCols) { dropped++; continue; }
        cells.push({ r, c, v });
      }
    }
    return { cells, dropped, r0: sel.r0, c0: sel.c0, r1: Math.min(sel.r0 + h, nRows) - 1, c1: Math.min(sel.c0 + w, nCols) - 1 };
  }

  /* ----- Capacity export -----
     One board's grid as plain data, for the Excel, JPG and PDF writers alike.
     The host columns an export may add, in the order they appear: */
  const EXPORT_HOST_COLUMNS = [
    { key: "area", label: "Service area" },
    { key: "location", label: "Location" },
    { key: "note", label: "Note" },
    { key: "mapUrl", label: "Google Maps link" },
  ];
  /* days      [{date, forecast, demand, gap, kind, a: {available, named}|null}]
     rows      [{host, shift}]            value(date, host, shift) -> number|null
     hostInfo  (host) -> {area, location, note, mapUrl}|null
     extras    keys of EXPORT_HOST_COLUMNS to add after the host name
     dateLabel (iso) -> text */
  function exportBoard({ name, days, rows, value, hostInfo, extras, dateLabel }) {
    const cols = EXPORT_HOST_COLUMNS.filter((c) => (extras || []).includes(c.key));
    return {
      name,
      extras: cols,
      dates: days.map((x) => ({ date: x.date, label: dateLabel ? dateLabel(x.date) : x.date, forecast: !!x.forecast })),
      summary: {
        available: days.map((x) => (x.a ? x.a.available : null)),
        demand: days.map((x) => x.demand),
        gap: days.map((x) => (x.gap == null ? null : x.gap)),
        kind: days.map((x) => x.kind || null),
        named: days.map((x) => (x.a ? x.a.named : null)),
      },
      rows: rows.map((r) => {
        const info = (hostInfo && hostInfo(r.host)) || {};
        const extra = {};
        for (const c of cols) extra[c.key] = info[c.key] || "";
        return { host: r.host, shift: r.shift, extra, values: days.map((x) => { const v = value(x.date, r.host, r.shift); return v == null ? null : v; }) };
      }),
    };
  }

  const Capacity = { aggregate, demandTotals, fillRightDates, weekStart, weekEnd, parseClip, pastePlan, exportBoard, EXPORT_HOST_COLUMNS };

  const api = { PlanDiff, Horizon, PlanStatus, Capacity, Sandbox };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.assign(root, api);
})(globalThis);
