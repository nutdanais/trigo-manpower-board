/* An in-memory stand-in for the Supabase/PostgREST backend, for the tests and
   for the browser-only demo.
   It speaks the small query language fake-client.js builds (the subset of
   supabase-js the app uses), keeps the tables in memory, enforces the unique
   keys and cascades the app relies on, emulates the forward-planning triggers
   and RPCs, and broadcasts row changes to subscribers like Realtime does.

   One FakeDb can serve several "users" (browser pages) at once, which is how
   the end-to-end tests check that a second user sees a change live. Fixtures
   are fake people on example.com — nothing real.

   It also runs in a browser (demo mode, see demo/demo.js): the whole file is
   wrapped in a function so its helpers do not become globals of the page, and
   it exports FakeDb on window instead of module.exports. */
"use strict";
(function (root) {

const crypto = (typeof require === "function") ? require("crypto") : root.crypto;
/* randomUUID exists only in secure contexts in a browser (https, localhost) */
const uuid = () => (crypto && crypto.randomUUID) ? crypto.randomUUID()
  : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r & 3) | 8).toString(16);
  });

const UNIQUE = {
  missions: ["board_id", "plan_date", "number", "shift"],
  assignments: ["employee_id", "plan_date"],
  deployment_history: ["employee_id", "plan_date"],
  plan_days: ["board_id", "plan_date"],
  plan_day_stamps: ["board_id", "plan_date"],
  day_overrides: ["board_id", "override_date"],
  capacity_demand: ["board_id", "plan_date", "host", "shift"],
  forecast_missions: ["board_id", "plan_date", "number", "shift"],
  forecast_assignments: ["employee_id", "plan_date"],
  hosts: ["name"],
  role_permissions: ["role_key", "area"],
  profiles: ["id"],
  mission_register: ["board_id", "number", "shift"],
  mission_lists: ["kind", "parent", "value"],
  mission_rates: ["register_id"],
  mission_fees: ["register_id"],
  mission_suffixes: ["number", "suffix"],
  mission_required_fields: ["field"],
  sites: ["code"],
  app_settings: ["key"],
  plan_day_ready: ["board_id", "plan_date", "engineer_id"],
};
const NO_ID = new Set(["plan_days", "plan_day_stamps", "day_overrides", "role_permissions", "roles", "app_settings", "plan_day_ready", "mission_rates", "mission_fees", "mission_required_fields", "sites"]);
const FORWARD_TABLES = new Set(["plan_day_stamps", "capacity_demand", "forecast_missions", "forecast_assignments", "forecast_hold_events"]);
const DEFAULTS = {
  missions: () => ({ start_time: "08:00:00", end_time: "17:00:00", hidden: false, ppe: null, remark: null, engineer_id: null }),
  forecast_missions: () => ({ start_time: "08:00:00", end_time: "17:00:00", ppe: null, remark: null, engineer_id: null }),
  employees: () => ({ active: true, position: null, phone: null, start_date: null, added_on: null, oncall_terms: null }),
  boards: () => ({ weekend_days: [0, 6], crew_link: false, crew_reminder: "17:00:00", crew_message: null, crew_message_again: null }),
  plan_day_ready: () => ({ ticked_at: new Date().toISOString() }),
  mission_register: () => ({ status: "open", source: "board", host: null, customer: null, start_time: null, end_time: null, engineer_id: null,
    ppe: null, remark: null, opened_on: null, last_on: null, closed_on: null, closed_by: null, closed_at: null, close_note: null, updated_by: null }),
};
/* migration-2026-12-09: the job details a mission_register row has, with their defaults */
const MISSION_TYPE_DEFAULT = "INSPECTION - corrective sorting & basic rework / containment";
const DETAIL_COLS = ["customer_code", "prescriber", "parts", "description", "system", "sub_system", "mission_type", "operation",
  "breakpoint_qty", "breakpoint_unit", "breakpoint_tbc", "agreed_pace", "wished_pace", "customer_contacts", "wi_status"];
const DETAIL_DEFAULTS = () => ({ customer_code: null, prescriber: null, parts: [], description: null, system: null, sub_system: null,
  mission_type: MISSION_TYPE_DEFAULT, operation: null, breakpoint_qty: null, breakpoint_unit: null, breakpoint_tbc: false,
  agreed_pace: null, wished_pace: null, customer_contacts: [], wi_status: "Waiting" });
const MISSION_LIST_KINDS = ["system", "subsystem", "mission_type", "operation"];
/* migration-2026-12-10: the admin and invoicing columns of a mission_register row, the lists they add, and the tables with the money */
const ADMIN_COLS = ["data_entry", "mo_status", "finance_docs", "finance_remark", "invoicing_type", "rate_profile", "risk_analysis", "invoice_timing"];
const ADMIN_DEFAULTS = () => ({ data_entry: null, mo_status: null, finance_docs: [], finance_remark: null, invoicing_type: null, rate_profile: null,
  risk_analysis: "Yes: 1 audit per shift per day", invoice_timing: null });
const ADMIN_LIST_KINDS = ["management_fee", "rate_profile", "invoice_timing"];
const INVOICING_TYPES = ["Hourly", "Piece price", "Credit hours", "Not to be invoiced"];
const TIMESTAMPS = new Set(["mission_register", "mission_lists", "mission_rates", "mission_fees", "mission_suffixes", "missions", "assignments", "forecast_missions", "forecast_assignments", "capacity_demand", "boards", "employees", "deployment_history", "hosts", "employee_notes", "forecast_hold_events"]);

const clone = (x) => JSON.parse(JSON.stringify(x));
const nowIso = () => new Date(Date.now()).toISOString();

class FakeDb {
  constructor(opts = {}) {
    this.forwardPlanning = opts.forwardPlanning !== false;
    // migration-2026-09-29 (merge decisions + merge alerts) on top of it
    this.mergeLog = this.forwardPlanning && opts.mergeLog !== false;
    // migration-2026-10-20 (employee_loans); { loans: false } is a database without it
    this.loans = opts.loans !== false;
    // migration-2026-10-28 (missions.highlight, highlight_note); { highlight: false } is a database without it
    this.highlight = opts.highlight !== false;
    // migration-2026-10-28b ('short' allowed); { highlightShort: false } has the columns but the first list of reasons
    this.highlightShort = this.highlight && opts.highlightShort !== false;
    // migration-2026-11-16 (missions.lead_employee_id and its two triggers); { lead: false } is a database without it
    this.lead = opts.lead !== false;
    // migration-2026-11-04 (employees.exit_reason); { exitReason: false } is a database without it
    this.exitReason = opts.exitReason !== false;
    // migration-2026-11-27 (employees.oncall_terms: Daily / Monthly); { oncallTerms: false } is a database without it
    this.oncallTerms = opts.oncallTerms !== false;
    // migration-2026-11-09 (mission_register, mission_number_history and their RPCs); { missions: false } is a database without it
    this.missions = opts.missions !== false;
    // migration-2026-11-09b (app_settings: shared settings such as the days that make someone experienced); { appSettings: false } is a database without it
    this.appSettings = opts.appSettings !== false;
    // migration-2026-11-12 (plan_day_ready: the "my part is planned" ticks); { ready: false } is a database without it
    this.ready = opts.ready !== false;
    // migration-2026-11-11 (replace_mission_number); { numberFix: false } is a database without it
    this.numberFix = this.missions && opts.numberFix !== false;
    // migration-2026-11-18b (merge_mission_number); { numberMerge: false } is a database without it
    this.numberMerge = this.numberFix && opts.numberMerge !== false;
    // migration-2026-11-19 (mission_register.hosts, missions.host_unconfirmed, the day's key with the host: one mission at
    // two hosts on a day is two cards); { missionHosts: false } is a database without it
    this.missionHosts = this.missions && opts.missionHosts !== false;
    // migration-2026-12-01 (hosts.lat, lng, pin_source: the host's pin on the Map); { hostPins: false } is a database without it
    this.hostPins = opts.hostPins !== false;
    // migration-2026-12-02 (service_areas.map_url, lat, lng, pin_source: the area's base on the map); { areaPins: false } is a database without it
    this.areaPins = opts.areaPins !== false;
    // migration-2026-11-12b (the capitals trigger on mission numbers); { numberCaps: false } is a database without it
    this.numberCaps = this.missions && opts.numberCaps !== false;
    // migration-2026-12-02b (the crew mission link: crew_* tables and functions, boards.crew_link); { crew: false } is a database without it
    this.crew = opts.crew !== false;
    // migration-2026-12-14 (crew notes: crew_notes, crew_note_reads and their functions); { crewNotes: false } is a database without it
    this.crewNotes = this.crew && opts.crewNotes !== false;
    // migration-2026-12-03 (app_schema_has: which optional tables and columns there are, in one call); { schemaHas: false } is a
    // database without it, where the app reads each one instead
    this.schemaHas = opts.schemaHas !== false;
    // migration-2026-12-09 (mission_register's job details, hosts.contacts and the mission_lists table); { missionDetails: false }
    // is a database without it
    this.missionDetails = this.missions && opts.missionDetails !== false;
    // migration-2026-12-10 (the admin and invoicing details, mission_rates and mission_notes, the missioncommercial permission);
    // { missionAdmin: false } is a database without it
    this.missionAdmin = this.missionDetails && opts.missionAdmin !== false;
    // migration-2026-12-11 (the monthly suffix: mission_suffixes, start_mission_suffix, start_monthly_suffixes);
    // { missionSuffix: false } is a database without it
    this.missionSuffix = this.missionAdmin && opts.missionSuffix !== false;
    // migration-2026-12-12 (the fields a new mission must have: mission_required_fields, the missionrequired permission);
    // { missionRequired: false } is a database without it
    this.missionRequired = this.missionDetails && opts.missionRequired !== false;
    // migration-2026-12-21 (mission_required_fields.stage and .since, the required_later_days setting the "Mission required fields"
    // right may change); { requiredLater: false } is a database without it
    this.requiredLater = this.missionRequired && opts.requiredLater !== false;
    // migration-2026-12-13 (assignments.part / start_time / end_time, deployment_history.part, the two-part crew card);
    // { splitDay: false } is a database without it
    this.splitDay = opts.splitDay !== false;
    // migration-2026-12-14 (sites: the sites a mission number may start with, the sites permission, the trigger that checks a
    // number's site); { sites: false } is a database without it
    this.sites = opts.sites !== false;
    // migration-2026-12-16 (mission_views: a person's saved views of the Missions tab); { missionViews: false } is a database without it
    this.missionViews = this.missions && opts.missionViews !== false;
    // migration-2026-12-17 (mission_views.visibility: views shared with everybody who has the Missions tab, the missionviewshare
    // right, the starter views); { missionViewShare: false } is a database without it
    this.missionViewShare = this.missionViews && opts.missionViewShare !== false;
    this.tables = {};
    this.listeners = new Set();
    this.rpcs = {};
    this.clock = 0;
    this._installRpcs();
  }

  t(name) { return this.tables[name] || (this.tables[name] = []); }
  seed(table, rows) { for (const r of rows) this._insertRow(table, r, null); }

  /* monotonic, strictly increasing timestamps: several writes inside one test
     step must still compare in the order they happened */
  now() {
    const t = Math.max(Date.now(), this.clock + 1);
    this.clock = t;
    return new Date(t).toISOString();
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(table, eventType, row, old) {
    for (const fn of this.listeners) fn({ table, eventType, new: row ? clone(row) : {}, old: old ? { id: old.id } : {} });
  }

  _missing(table) {
    return (!this.forwardPlanning && FORWARD_TABLES.has(table)) || (!this.mergeLog && table === "forecast_merge_decisions")
      || (!this.loans && table === "employee_loans")
      || (!this.missions && (table === "mission_register" || table === "mission_number_history"))
      || (!this.missionDetails && table === "mission_lists")
      || (!this.missionAdmin && (table === "mission_rates" || table === "mission_fees" || table === "mission_notes"))
      || (!this.missionSuffix && table === "mission_suffixes")
      || (!this.missionRequired && table === "mission_required_fields")
      || (!this.sites && table === "sites")
      || (!this.missionViews && table === "mission_views")
      || (!this.appSettings && table === "app_settings")
      || (!this.ready && table === "plan_day_ready")
      || (!this.crew && /^crew_/.test(table))
      || (!this.crewNotes && /^crew_note/.test(table));
  }

  /* plan_day_ready's row level security (migration-2026-11-12, public.can_tick_ready): ticking or
     unticking an engineer needs Edit on the Board, and either that engineer's own account or the
     Admin or Manager role. A refused delete removes nothing and says nothing, as in Postgres. */
  _canTick(user, engineerId) {
    if (!this._can(user, "board", "edit")) return false;
    const p = this.t("profiles").find((x) => x.id === user.id || (x.email || "").toLowerCase() === (user.email || "").toLowerCase());
    if (p && (p.role_key === "admin" || p.role_key === "manager")) return true;
    const e = this.t("engineers").find((x) => x.id === engineerId);
    return !!(e && p && e.profile_id === p.id);
  }

  /* app_settings' row level security and check constraint (migration-2026-11-09b): changing a
     setting needs Edit on Settings, host_experienced_days is a whole number from 1 to 365 and
     host_at_risk_max one from 0 to 99 */
  _appSettingsGuard(q, user) {
    if (q.op === "select") return null;
    // migration-2026-12-21: the "Mission required fields" right may also write required_later_days
    const values = [].concat(q.values || []);
    const laterOnly = this.requiredLater && values.length && values.every((v) => v && v.key === "required_later_days");
    if (!this._can(user, "settings", "edit") && !(laterOnly && this._can(user, "missionrequired", "edit"))) return { code: "42501", message: 'new row violates row-level security policy for table "app_settings"' };
    for (const v of values) {
      const range = v && { host_experienced_days: [1, 365], host_at_risk_max: [0, 99], mission_prefix_length: [2, 10], ...(this.requiredLater ? { required_later_days: [1, 90] } : {}) }[v.key];
      if (range && !(Number.isInteger(v.value) && v.value >= range[0] && v.value <= range[1])) {
        return { code: "23514", message: 'new row for relation "app_settings" violates check constraint "app_settings_value_ok"' };
      }
    }
    return null;
  }

  /* A column-level migration not run yet: the errors Postgres / PostgREST give
     for reading or writing a column that isn't there. Only the highlight columns, employees.exit_reason
     and employees.oncall_terms are emulated (the others predate every test). */
  _missingColumn(q) {
    const cols = q.table === "missions" ? [].concat(this.highlight ? [] : ["highlight", "highlight_note"], this.lead ? [] : ["lead_employee_id"], this.missionHosts ? [] : ["host_unconfirmed"])
      : q.table === "mission_register" && (!this.missionHosts || !this.missionDetails || !this.missionAdmin) ? [].concat(this.missionHosts ? [] : ["hosts"], this.missionDetails ? [] : DETAIL_COLS, this.missionAdmin ? [] : ADMIN_COLS)
      : q.table === "employees" ? [].concat(this.exitReason ? [] : ["exit_reason"], this.oncallTerms ? [] : ["oncall_terms"])
      : q.table === "hosts" && (!this.hostPins || !this.missionDetails) ? [].concat(this.hostPins ? [] : ["lat", "lng", "pin_source"], this.missionDetails ? [] : ["contacts"])
      : q.table === "service_areas" && !this.areaPins ? ["map_url", "lat", "lng", "pin_source", "ring_inner_km", "ring_outer_km"]
      : q.table === "mission_views" && !this.missionViewShare ? ["visibility"]
      : q.table === "mission_required_fields" && !this.requiredLater ? ["stage", "since"]
      : q.table === "assignments" && !this.splitDay ? ["part", "start_time", "end_time"]
      : q.table === "deployment_history" && !this.splitDay ? ["part"] : [];
    if (!cols.length) return null;
    const col = cols.find((c) =>
      (typeof q.select === "string" && q.select.split(",").map((x) => x.trim()).includes(c))
      || [].concat(q.values || []).some((v) => v && c in v));
    if (!col) return null;
    return q.op === "select"
      ? { code: "42703", message: `column ${q.table}.${col} does not exist` }
      : { code: "PGRST204", message: `Could not find the '${col}' column of '${q.table}' in the schema cache` };
  }


  /* ---------- query execution ---------- */
  exec(q, user) {
    try {
      if (this._missing(q.table)) {
        return { data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${q.table}' in the schema cache` } };
      }
      const noCol = this._missingColumn(q);
      if (noCol) return { data: null, error: noCol };
      // employees_oncall_terms_check (migration-2026-11-27): 'daily', 'monthly' or null
      if (q.table === "employees" && q.op !== "select" && q.op !== "delete"
          && [].concat(q.values || []).some((v) => v && v.oncall_terms != null && v.oncall_terms !== "daily" && v.oncall_terms !== "monthly")) {
        return { data: null, error: { code: "23514", message: 'new row for relation "employees" violates check constraint "employees_oncall_terms_check"' } };
      }
      // hosts_pin_pair, hosts_pin_range, hosts_pin_source_check (migration-2026-12-01): both coordinates or neither,
      // in range, and a source only with a pin
      if (q.table === "hosts" && this.hostPins && q.op !== "select" && q.op !== "delete") {
        const bad = [].concat(q.values || []).find((v) => v && ("lat" in v || "lng" in v || "pin_source" in v) && (
          (v.lat == null) !== (v.lng == null)
          || (v.lat != null && (Math.abs(v.lat) > 90 || Math.abs(v.lng) > 180))
          || (v.pin_source != null && (!["link", "placed"].includes(v.pin_source) || v.lat == null))));
        if (bad) return { data: null, error: { code: "23514", message: 'new row for relation "hosts" violates check constraint "hosts_pin_pair"' } };
      }
      if (q.table === "service_areas" && this.areaPins && q.op !== "select" && q.op !== "delete") {
        const bad = [].concat(q.values || []).find((v) => v && ("lat" in v || "lng" in v || "pin_source" in v) && (
          (v.lat == null) !== (v.lng == null)
          || (v.lat != null && (Math.abs(v.lat) > 90 || Math.abs(v.lng) > 180))
          || (v.pin_source != null && (!["link", "placed", "hosts"].includes(v.pin_source) || v.lat == null))));
        if (bad) return { data: null, error: { code: "23514", message: 'new row for relation "service_areas" violates check constraint "service_areas_pin_pair"' } };
        const ring = (v) => v == null || (Number.isInteger(Number(v)) && v >= 1 && v <= 300);
        const badRing = [].concat(q.values || []).find((v) => v && ("ring_inner_km" in v || "ring_outer_km" in v) && (
          !ring(v.ring_inner_km) || !ring(v.ring_outer_km) || (v.ring_inner_km != null && v.ring_outer_km != null && v.ring_inner_km >= v.ring_outer_km)));
        if (badRing) return { data: null, error: { code: "23514", message: 'new row for relation "service_areas" violates check constraint "service_areas_rings_check"' } };
      }
      if (q.table === "mission_rates" || q.table === "mission_fees" || q.table === "mission_notes") {
        // row level security (migration-2026-12-10): the rates and the notes are for the roles with Mission admin and rates
        // (public.can('missioncommercial', ...)), the management fee and the transport for those with Mission fee and transport
        // ('missionfees'). A role without the right reads nothing; a write is refused (an update or a delete changes no
        // rows and says nothing, as in Postgres)
        const area = q.table === "mission_fees" ? "missionfees" : "missioncommercial";
        if (q.op === "select") { if (!this._can(user, area, "view")) return this._finish([], q); }
        else if (!this._can(user, area, "edit")) {
          if (q.op === "insert" || q.op === "upsert") return { data: null, error: { code: "42501", message: `new row violates row-level security policy for table "${q.table}"` } };
          return { data: q.returning ? [] : null, error: null };
        }
      }
      if (q.table === "mission_views") {
        // row level security (migration-2026-12-16): a person reads and changes only their own views, and needs the Missions tab
        const me = user && user.id;
        if (!this._can(user, "missions", "view")) {
          if (q.op === "insert" || q.op === "upsert") return { data: null, error: { code: "42501", message: 'new row violates row-level security policy for table "mission_views"' } };
          return q.op === "select" ? this._finish([], q) : { data: q.returning ? [] : null, error: null };
        }
        // (migration-2026-12-17) a shared view is read by everybody with the tab; the right shares, changes and deletes the shared ones
        const canShare = this.missionViewShare && this._can(user, "missionviewshare", "edit");
        if (q.op === "insert" && [].concat(q.values || []).some((v) => v && v.visibility === "shared") && !canShare) return { data: null, error: { code: "42501", message: 'new row violates row-level security policy for table "mission_views"' } };
        q = { ...q, filters: [...(q.filters || []), ["mvrls", "id", { me, share: this.missionViewShare, canShare, write: q.op !== "select" }]] };
        if (q.op === "insert") q = { ...q, values: [].concat(q.values || []).map((v) => ({ ...v, owner_id: me })) };
        this._mvCanShare = canShare; this._mvMe = me;
      }
      if (q.table === "sites" && q.op !== "select" && !this._can(user, "sites", "edit")) {
        // row level security (migration-2026-12-14): everybody signed in reads the list, the right changes it
        if (q.op === "insert" || q.op === "upsert") return { data: null, error: { code: "42501", message: 'new row violates row-level security policy for table "sites"' } };
        return { data: q.returning ? [] : null, error: null };
      }
      if (q.table === "mission_required_fields" && q.op !== "select" && !this._can(user, "missionrequired", "edit")) {
        // row level security (migration-2026-12-12): everybody signed in reads the list, the right changes it
        if (q.op === "insert" || q.op === "upsert") return { data: null, error: { code: "42501", message: 'new row violates row-level security policy for table "mission_required_fields"' } };
        return { data: q.returning ? [] : null, error: null };
      }
      if (q.table === "mission_suffixes" && q.op !== "select" && !this._can(user, "missionadmin", "edit")) {
        // row level security (migration-2026-12-11): everybody signed in reads the periods, the Admin team changes them
        if (q.op === "insert" || q.op === "upsert") return { data: null, error: { code: "42501", message: 'new row violates row-level security policy for table "mission_suffixes"' } };
        return { data: q.returning ? [] : null, error: null };
      }
      if (this.missionDetails && q.op !== "select" && q.op !== "delete" && q.op !== "rpc") {
        const refused = this._detailsCheck(q);
        if (refused) return { data: null, error: refused };
      }
      if (q.table === "app_settings") {
        const refused = this._appSettingsGuard(q, user);
        if (refused) return { data: null, error: refused };
      }
      if (q.table === "plan_day_ready" && (q.op === "insert" || q.op === "upsert")
          && [].concat(q.values || []).some((v) => !this._canTick(user, v && v.engineer_id))) {
        return { data: null, error: { code: "42501", message: 'new row violates row-level security policy for table "plan_day_ready"' } };
      }
      if (q.table === "plan_day_ready" && q.op === "delete") {
        const allowed = this.t("plan_day_ready").filter((r) => this._match(r, q.filters) && this._canTick(user, r.engineer_id));
        for (const r of allowed) this._deleteRow("plan_day_ready", r, user);
        return { data: null, error: null };
      }
      if (!this.highlightShort && q.table === "missions" && [].concat(q.values || []).some((v) => v && v.highlight === "short")) {
        return { data: null, error: { code: "23514", message: 'new row for relation "missions" violates check constraint "missions_highlight_kind"' } };
      }
      switch (q.op) {
        case "select": return this._select(q);
        case "insert": return this._write(q, user, false);
        case "upsert": return this._write(q, user, true);
        case "update": return this._update(q, user);
        case "delete": return this._delete(q, user);
        case "rpc": return this._rpc(q, user);
        default: throw new Error("unknown op " + q.op);
      }
    } catch (e) {
      return { data: null, error: { code: e.code || "FAKE", message: e.message } };
    }
  }

  /* the check constraints of migration-2026-12-09 (mission_register's details, hosts.contacts, mission_lists), by their names */
  _detailsCheck(q) {
    const bad = (name, table) => ({ code: "23514", message: `new row for relation "${table}" violates check constraint "${name}"` });
    const values = [].concat(q.values || []).filter(Boolean);
    const isArr = (v) => Array.isArray(v);
    if (q.table === "mission_register") {
      for (const v of values) {
        if (v.customer_code != null && !/^([0-9]{6}|P[0-9]{9}|TH[0-9]{6})$/.test(String(v.customer_code))) return bad("mission_register_customer_code_check", "mission_register");
        if ("wi_status" in v && !["Uploaded", "Waiting", "N/A"].includes(v.wi_status)) return bad("mission_register_wi_status_check", "mission_register");
        if (this.missionAdmin) {
          if (v.data_entry != null && !["IN USED", "UNUSED"].includes(v.data_entry)) return bad("mission_register_data_entry_check", "mission_register");
          if (v.invoicing_type != null && !INVOICING_TYPES.includes(v.invoicing_type)) return bad("mission_register_invoicing_type_check", "mission_register");
          if ("finance_docs" in v && !isArr(v.finance_docs)) return bad("mission_register_finance_docs_array", "mission_register");
        }
        if (v.breakpoint_qty != null && Number(v.breakpoint_qty) < 0) return bad("mission_register_breakpoint_qty_check", "mission_register");
        for (const c of ["parts", "agreed_pace", "wished_pace", "customer_contacts"]) {
          if (c in v && v[c] != null && !isArr(v[c])) return bad("mission_register_details_arrays", "mission_register");
        }
        if (("parts" in v && v.parts == null) || ("customer_contacts" in v && v.customer_contacts == null)) {
          const e = { code: "23502", message: `null value in column "${"parts" in v && v.parts == null ? "parts" : "customer_contacts"}" of relation "mission_register" violates not-null constraint` }; return e;
        }
      }
    }
    if (q.table === "mission_rates") {
      for (const v of values) for (const c of ["customer_rates", "piece_rates"]) if (c in v && !isArr(v[c])) return bad("mission_rates_arrays", "mission_rates");
    }
    if (q.table === "mission_notes") {
      for (const v of values) if ("body" in v && !String(v.body || "").trim()) return bad("mission_notes_body_check", "mission_notes");
    }
    if (q.table === "hosts") {
      for (const v of values) if ("contacts" in v && !isArr(v.contacts)) return bad("hosts_contacts_array", "hosts");
    }
    if (q.table === "mission_lists") {
      for (const v of values) {
        if ("kind" in v && !MISSION_LIST_KINDS.concat(this.missionAdmin ? ADMIN_LIST_KINDS : []).includes(v.kind)) return bad("mission_lists_kind_check", "mission_lists");
        if ("value" in v && !String(v.value || "").trim()) return bad("mission_lists_value_check", "mission_lists");
        if (q.op === "insert" && v.kind !== "subsystem" && v.parent) return bad("mission_lists_parent_check", "mission_lists");
      }
    }
    return null;
  }

  _match(row, filters) {
    for (const [op, col, val] of filters || []) {
      const v = row[col] === undefined ? null : row[col];
      switch (op) {
        case "eq": if (!(v === val || (v != null && val != null && String(v) === String(val)))) return false; break;
        case "neq": if (v === val) return false; break;
        case "lt": if (!(v != null && v < val)) return false; break;
        case "lte": if (!(v != null && v <= val)) return false; break;
        case "gt": if (!(v != null && v > val)) return false; break;
        case "gte": if (!(v != null && v >= val)) return false; break;
        case "in": if (!val.map(String).includes(String(v))) return false; break;
        case "mvrls": {   // mission_views row level security: what this person may read (write = may change or delete)
          const shared = row.visibility === "shared";
          if (!(val.write ? (shared ? val.share && val.canShare : row.owner_id === val.me) : (shared ? val.share : row.owner_id === val.me))) return false;
          break;
        }
        case "is": if (val === null ? v !== null : v !== val) return false; break;
        case "notis": if (val === null ? v === null : v === val) return false; break;
        default: throw new Error("unsupported filter " + op);
      }
    }
    return true;
  }

  _project(rows, cols) {
    if (!cols || cols.trim() === "*") return rows.map(clone);
    const names = cols.split(",").map((c) => c.trim()).filter(Boolean);
    return rows.map((r) => Object.fromEntries(names.map((n) => [n, r[n] === undefined ? null : clone(r[n])])));
  }

  _finish(rows, q) {
    let out = rows;
    if (q.order && q.order.length) {
      out = out.slice().sort((a, b) => {
        for (const o of q.order) {
          const x = a[o.col], y = b[o.col];
          if (x === y) continue;
          if (x == null) return 1;
          if (y == null) return -1;
          return (x < y ? -1 : 1) * (o.asc ? 1 : -1);
        }
        return 0;
      });
    }
    const count = out.length;
    if (q.range) out = out.slice(q.range[0], q.range[1] + 1);
    if (q.limit != null) out = out.slice(0, q.limit);
    let data = this._project(out, q.select);
    if (q.head) data = null;
    if (q.single) {
      if (data.length > 1) return { data: null, error: { code: "PGRST116", message: "multiple rows returned" } };
      if (!data.length) return q.single === "maybe" ? { data: null, error: null } : { data: null, error: { code: "PGRST116", message: "no rows returned" } };
      data = data[0];
    }
    return { data, error: null, count };
  }

  _select(q) {
    return this._finish(this.t(q.table).filter((r) => this._match(r, q.filters)), q);
  }

  /* the unique key of a table; a day's card (and a forecast card) is board + date + number + shift + HOST once migration-2026-11-19 has run */
  _uniqueCols(table) {
    if (this.splitDay && (table === "assignments" || table === "deployment_history")) return ["employee_id", "plan_date", "part"];
    const cols = UNIQUE[table];
    return cols && (table === "missions" || table === "forecast_missions") && this.missionHosts ? [...cols, "host"] : cols;
  }
  _key(table, row) {
    const cols = this._uniqueCols(table);
    return cols ? cols.map((c) => String(row[c])).join("\u0001") : null;
  }
  _findConflict(table, row, cols) {
    const keyCols = cols || this._uniqueCols(table);
    if (!keyCols) return null;
    return this.t(table).find((r) => keyCols.every((c) => String(r[c]) === String(row[c]))) || null;
  }

  /* the trigger aaa_uppercase_mission_number: a mission number is saved in capitals, before anything else
     looks at it (so an upsert on a lower-case number meets the capital row) */
  _caps(table, row) {
    if (this.numberCaps && (table === "missions" || table === "forecast_missions" || table === "mission_register") && typeof row.number === "string") row.number = row.number.toUpperCase();
    return row;
  }

  _insertRow(table, values, user) {
    const row = this._caps(table, { ...(DEFAULTS[table] ? DEFAULTS[table]() : {}), ...clone(values) });
    // skip_closed_mission (migration-2026-11-09): a closed mission is never put on a day after it closed
    if (table === "missions" && this.missions && this.t("mission_register").some((r) => r.board_id === row.board_id && r.number === row.number
        && r.shift === row.shift && r.status === "closed" && r.closed_on && row.plan_date > r.closed_on)) return null;
    if (table === "missions" || table === "forecast_missions" || table === "mission_register") this._checkSite(row.number);
    if (this.sites && table === "sites") {
      row.code = String(row.code || "").trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9]{1,9}$/.test(row.code)) { const e = new Error('new row for relation "sites" violates check constraint "sites_code_check"'); e.code = "23514"; throw e; }
      row.name = String(row.name == null ? "" : row.name).trim();
      if (row.name.length > 120) { const e = new Error('new row for relation "sites" violates check constraint "sites_name_check"'); e.code = "23514"; throw e; }
      if (!row.created_at) row.created_at = this.now();
      if (row.created_by === undefined) row.created_by = (user && user.email) || "system";
      if (row.updated_at === undefined) { row.updated_at = null; row.updated_by = null; }
    }
    if (this.missionViews && table === "mission_views") {
      // the checks and the trigger of migration-2026-12-16
      row.name = String(row.name == null ? "" : row.name).trim();
      if (row.name.length < 1 || row.name.length > 60) { const e = new Error('new row for relation "mission_views" violates check constraint "mission_views_name_check"'); e.code = "23514"; throw e; }
      if (this.missionViewShare && row.visibility === undefined) row.visibility = "private";
      if (this.t("mission_views").some((r) => this._mvSameName(r, row))) {
        const e = new Error(`duplicate key value violates unique constraint "${row.visibility === "shared" ? "mission_views_shared_name" : "mission_views_owner_name"}"`); e.code = "23505"; throw e;
      }
      if (!row.definition || typeof row.definition !== "object" || Array.isArray(row.definition)) { const e = new Error('new row for relation "mission_views" violates check constraint "mission_views_definition_check"'); e.code = "23514"; throw e; }
      if (row.is_default === undefined) row.is_default = false;
      if (row.sort_order === undefined) row.sort_order = 0;
      if (!row.created_at) row.created_at = this.now();
      if (row.updated_at === undefined) row.updated_at = null;
      if (row.visibility === "shared") row.is_default = false;
      if (row.is_default) for (const r of this.t("mission_views")) if (r.owner_id === row.owner_id && r.is_default) r.is_default = false;
    }
    if (!NO_ID.has(table) && !row.id) row.id = uuid();
    // migration-2026-11-19 columns and their defaults
    if (this.missionHosts && table === "missions" && !("host_unconfirmed" in row)) row.host_unconfirmed = false;
    if (this.missionHosts && table === "missions" && row.host_unconfirmed == null) {
      const e = new Error('null value in column "host_unconfirmed" of relation "missions" violates not-null constraint'); e.code = "23502"; throw e;
    }
    if (this.missionHosts && table === "mission_register" && !("hosts" in row)) row.hosts = [];
    if (this.missionDetails && table === "mission_register") for (const [k, v] of Object.entries(DETAIL_DEFAULTS())) if (!(k in row)) row[k] = v;
    if (this.missionAdmin && table === "mission_register") for (const [k, v] of Object.entries(ADMIN_DEFAULTS())) if (!(k in row)) row[k] = v;
    if (this.missionAdmin && (table === "mission_rates" || table === "mission_fees")) {
      for (const [k, v] of Object.entries(table === "mission_rates" ? { customer_rates: [], piece_rates: [], updated_by: null } : { management_fee: null, transport: null, updated_by: null })) if (!(k in row)) row[k] = v;
      if (!row.updated_at) row.updated_at = this.now();
      if (!this.t("mission_register").some((r) => r.id === row.register_id)) { const e = new Error('insert or update on table "' + table + '" violates foreign key constraint "' + table + '_register_id_fkey"'); e.code = "23503"; throw e; }
    }
    if (this.missionRequired && table === "mission_required_fields") {
      if (!/^[A-Za-z]{2,40}$/.test(row.field || "")) { const e = new Error('new row for relation "mission_required_fields" violates check constraint "mission_required_fields_field_check"'); e.code = "23514"; throw e; }
      if (!row.created_at) row.created_at = this.now();
      if (this.requiredLater) {
        if (row.stage == null) row.stage = "open";
        if (!("since" in row)) row.since = null;
        if (!["open", "later"].includes(row.stage)) { const e = new Error('new row for relation "mission_required_fields" violates check constraint "mission_required_fields_stage_check"'); e.code = "23514"; throw e; }
      }
    }
    if (this.missionSuffix && table === "mission_suffixes") {
      const bad = (c) => { const e = new Error(`new row for relation "mission_suffixes" violates check constraint "mission_suffixes_${c}"`); e.code = "23514"; throw e; };
      if (!/^[A-Z]{2}$/.test(row.suffix || "")) bad("suffix_check");
      if (!/^\d{4}-\d{2}-01$/.test(row.month || "")) bad("month_check");
      if (row.plan == null) row.plan = "continue";
      if (!["continue", "close"].includes(row.plan)) bad("plan_check");
      if (row.etraq_created == null) row.etraq_created = false;
      for (const c of ["ends_on", "etraq_marked_at", "etraq_marked_by", "reason", "created_by", "updated_by"]) if (!(c in row)) row[c] = null;
      if (row.ends_on && row.ends_on < row.starts_on) bad("check");
      if (!row.ends_on && this.t("mission_suffixes").some((x) => x.number === row.number && !x.ends_on)) {
        const e = new Error('duplicate key value violates unique constraint "mission_suffixes_one_open"'); e.code = "23505"; throw e;
      }
    }
    if (this.missionAdmin && table === "mission_notes") {
      if (!row.created_at) row.created_at = this.now();
      if (!("created_by" in row)) row.created_by = null;
      if (!this.t("mission_register").some((r) => r.id === row.register_id)) { const e = new Error('insert or update on table "mission_notes" violates foreign key constraint "mission_notes_register_id_fkey"'); e.code = "23503"; throw e; }
    }
    if (this.missionDetails && table === "hosts" && !("contacts" in row)) row.contacts = [];
    if (this.missionDetails && table === "mission_lists") { if (!("parent" in row)) row.parent = ""; if (!("active" in row)) row.active = true; if (!("sort" in row)) row.sort = 0; }
    if (this.hostPins && table === "hosts") for (const c of ["lat", "lng", "pin_source"]) if (!(c in row)) row[c] = null;
    if (this.areaPins && table === "service_areas") for (const c of ["map_url", "lat", "lng", "pin_source", "ring_inner_km", "ring_outer_km"]) if (!(c in row)) row[c] = null;
    if (TIMESTAMPS.has(table)) {
      const ts = this.now();
      if (!row.created_at && table !== "assignments") row.created_at = ts;
      if (!row.updated_at && table !== "deployment_history" && table !== "employee_notes" && table !== "forecast_hold_events") row.updated_at = ts;
      if (table === "forecast_hold_events" && !row.taken_at) row.taken_at = ts;
    }
    if (table === "assignments" || table === "forecast_assignments") {
      const m = table === "assignments" ? row.mission_id : row.forecast_mission_id;
      if ((m == null) === (row.zone == null)) {
        const e = new Error(`new row for relation "${table}" violates check constraint`); e.code = "23514"; throw e;
      }
    }
    if (this.splitDay && (table === "assignments" || table === "deployment_history")) {
      if (row.part == null) row.part = "day";
      if (table === "assignments") { if (!("start_time" in row)) row.start_time = null; if (!("end_time" in row)) row.end_time = null; }
      this._checkPart(table, row);
    }
    if (this._findConflict(table, row)) {
      const e = new Error(`duplicate key value violates unique constraint "${table}_key"`); e.code = "23505"; throw e;
    }
    this._checkLoanOverlap(table, row);
    this.t(table).push(row);
    this._afterWrite(table, "INSERT", row, null, user);
    if (table === "mission_number_history" && this.missionSuffix) this._suffixFollowNumber(row);
    return row;
  }

  /* ---------- the monthly suffix (migration-2026-12-11) ---------- */
  _suffixSet(row, patch) {
    const prev = clone(row);
    Object.assign(row, patch, { updated_at: this.now() });
    this._emit("mission_suffixes", "UPDATE", row, prev);
  }
  /* mirrors public.mission_suffix_follow_status: a mission closed on every board and shift ends its suffix that day; reopened,
     the suffix its closing ended continues */
  _suffixFollowStatus(r) {
    if (!this.missionSuffix) return;
    const reg = this.t("mission_register").filter((x) => x.number === r.number);
    const mine = this.t("mission_suffixes").filter((x) => x.number === r.number);
    if (r.status === "closed") {
      if (reg.some((x) => x.status === "open")) return;
      const open = mine.find((x) => !x.ends_on);
      if (open) this._suffixSet(open, { ends_on: [open.starts_on, r.closed_on || this.now().slice(0, 10)].sort().pop(), plan: "close" });
    } else if (!mine.some((x) => !x.ends_on)) {
      const last = mine.slice().sort((a, b) => (a.suffix < b.suffix ? -1 : 1)).pop();
      if (last && last.plan === "close") this._suffixSet(last, { ends_on: null, plan: "continue" });
    }
  }
  /* mirrors public.mission_suffix_follow_number: a new-year number ends the old number's suffix the day before and starts
     again at AA; a corrected or merged number takes its suffixes along (a merge into a mission that has its own drops them) */
  _suffixFollowNumber(h) {
    const mine = this.t("mission_suffixes");
    const year = (n) => String(n).split(".")[1];
    if (year(h.old_number) !== year(h.new_number)) {
      const day = new Date(h.valid_from + "T00:00:00Z"); day.setUTCDate(day.getUTCDate() - 1);
      const before = day.toISOString().slice(0, 10);
      for (const x of mine.filter((x) => x.number === h.old_number && !x.ends_on)) this._suffixSet(x, { ends_on: [x.starts_on, before].sort().pop() });
    } else if (mine.some((x) => x.number === h.new_number)) {
      for (const x of mine.filter((x) => x.number === h.old_number)) this._deleteRow("mission_suffixes", x, null);
    } else {
      for (const x of mine.filter((x) => x.number === h.old_number)) this._suffixSet(x, { number: h.new_number });
    }
  }

  _write(q, user, isUpsert) {
    let rows = Array.isArray(q.values) ? q.values : [q.values];
    // supabase-js sends a batch with ?columns= set to every key any row has, and PostgREST writes NULL (not the
    // column's default) for a key a row leaves out - so in a batch, a column only some rows name is null on the rest
    if (rows.length > 1) {
      const keys = [...new Set(rows.flatMap((v) => Object.keys(v || {})))];
      rows = rows.map((v) => { const r = { ...v }; for (const k of keys) if (!(k in r)) r[k] = null; return r; });
    }
    const conflictCols = q.onConflict ? q.onConflict.split(",").map((s) => s.trim()) : null;
    // Postgres refuses an ON CONFLICT target that no unique constraint matches (42P10): the app has to name the key the
    // database has (with the host once migration-2026-11-19 has run, without it before)
    if (isUpsert && conflictCols && (q.table === "missions" || q.table === "forecast_missions" || q.table === "assignments" || q.table === "deployment_history")) {
      const want = this._uniqueCols(q.table);
      if (want.length !== conflictCols.length || !want.every((c) => conflictCols.includes(c))) {
        return { data: null, error: { code: "42P10", message: "there is no unique or exclusion constraint matching the ON CONFLICT specification" } };
      }
    }
    const written = [];
    for (const v of rows) {
      const existing = isUpsert ? this._findConflict(q.table, this._caps(q.table, { ...v }), conflictCols) : null;
      if (existing) {
        if (q.ignoreDuplicates) continue;
        const old = clone(existing);
        Object.assign(existing, this._caps(q.table, clone(v)));
        if (this.splitDay && (q.table === "assignments" || q.table === "deployment_history")) {
          try { this._checkPart(q.table, existing); } catch (e) { Object.assign(existing, old); for (const k of Object.keys(existing)) if (!(k in old)) delete existing[k]; throw e; }
        }
        if (TIMESTAMPS.has(q.table) && existing.updated_at !== undefined && !("updated_at" in v)) existing.updated_at = this.now();
        this._afterWrite(q.table, "UPDATE", existing, old, user);
        written.push(existing);
      } else {
        // the column default from migration-2026-10-02b: a client insert that doesn't
        // name added_on gets today (seeded rows keep the null from DEFAULTS above)
        let row = v;
        if (q.table === "employees" && !("added_on" in v)) {
          const d = new Date();
          row = { ...v, added_on: d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0") };
        }
        const inserted = this._insertRow(q.table, row, user);
        if (inserted) written.push(inserted);
      }
    }
    if (!q.returning) return { data: null, error: null };
    return this._finish(written, { ...q, filters: [], order: null, range: null, limit: null });
  }

  /* assignments_part_kind, assignments_part_hours and assignments_part_check (migration-2026-12-13): a part is day,
     am or pm; a whole day has no hours of its own; and a whole day can't sit next to a half for one person and date */
  _checkPart(table, row) {
    if (!["day", "am", "pm"].includes(row.part)) {
      const e = new Error(`new row for relation "${table}" violates check constraint "${table}_part_kind"`); e.code = "23514"; throw e;
    }
    if (table !== "assignments") return;
    if (row.part === "day" && (row.start_time != null || row.end_time != null)) {
      const e = new Error('new row for relation "assignments" violates check constraint "assignments_part_hours"'); e.code = "23514"; throw e;
    }
    if (this.t("assignments").some((a) => a !== row && a.id !== row.id && a.employee_id === row.employee_id && a.plan_date === row.plan_date
        && (a.part === "day") !== (row.part === "day"))) {
      const e = new Error("A whole day and a half day can't be on the same date for one person (assignments_part_check)"); e.code = "23505"; throw e;
    }
  }

  /* employee_loans_no_overlap (migration-2026-10-27): no two loans of one
     person share a day */
  _checkLoanOverlap(table, row) {
    if (table !== "employee_loans") return;
    if (this.t(table).some((l) => l !== row && l.id !== row.id && l.employee_id === row.employee_id
        && l.start_date <= row.end_date && row.start_date <= l.end_date)) {
      const e = new Error('conflicting key value violates exclusion constraint "employee_loans_no_overlap"'); e.code = "23P01"; throw e;
    }
  }

  /* missions_lead_on_crew (migration-2026-11-16): a Leader must be on the mission that day */
  _checkMissionLead(table, row, old) {
    if (table !== "missions" || !this.lead || !row.lead_employee_id) return;
    if (old && old.lead_employee_id === row.lead_employee_id && old.plan_date === row.plan_date) return;
    if (!this.t("assignments").some((a) => a.employee_id === row.lead_employee_id && a.plan_date === row.plan_date && a.mission_id === row.id)) {
      const e = new Error("The Leader must be on this mission's crew (missions_lead_on_crew)"); e.code = "23514"; throw e;
    }
  }

  /* two views clash by name: both shared, or both private to one person */
  _mvSameName(a, b) {
    if (a.name.toLowerCase() !== b.name.toLowerCase()) return false;
    return b.visibility === "shared" ? a.visibility === "shared" : a.visibility !== "shared" && a.owner_id === b.owner_id;
  }

  _update(q, user) {
    const hits = this.t(q.table).filter((r) => this._match(r, q.filters));
    for (const r of hits) {
      const old = clone(r);
      Object.assign(r, this._caps(q.table, clone(q.values)));
      try {
        if ((q.table === "missions" || q.table === "forecast_missions" || q.table === "mission_register") && r.number !== old.number) {
          const neu = r.number; r.number = old.number; this._checkSite(neu); r.number = neu;   // the new number is checked as a new one
        }
        if (this.sites && q.table === "sites") {
          if (r.code !== old.code) { const e = new Error("A site code cannot be changed: it is inside the mission numbers. Add the new code and remove this one."); e.code = "23514"; throw e; }
          r.name = String(r.name == null ? "" : r.name).trim(); r.updated_at = this.now(); r.updated_by = (user && user.email) || "system";
        }
        if (this.missionViews && q.table === "mission_views") {
          // the trigger keeps the owner (a starter view's owner is the person who stops sharing it); row level security checks the new row
          r.owner_id = old.owner_id != null ? old.owner_id : r.visibility === "shared" ? null : this._mvMe;
          if (this.missionViewShare && (r.visibility === "shared" ? !this._mvCanShare : r.owner_id !== this._mvMe)) { const e = new Error('new row violates row-level security policy for table "mission_views"'); e.code = "42501"; throw e; }
          if (r.visibility === "shared") r.is_default = false;
          r.name = String(r.name == null ? "" : r.name).trim();
          if (r.name.length < 1 || r.name.length > 60) { const e = new Error('new row for relation "mission_views" violates check constraint "mission_views_name_check"'); e.code = "23514"; throw e; }
          if (this.t("mission_views").some((x) => x !== r && this._mvSameName(x, r))) { const e = new Error(`duplicate key value violates unique constraint "${r.visibility === "shared" ? "mission_views_shared_name" : "mission_views_owner_name"}"`); e.code = "23505"; throw e; }
          r.updated_at = this.now();
          if (r.is_default) for (const x of this.t("mission_views")) if (x !== r && x.owner_id === r.owner_id && x.is_default) x.is_default = false;
        }
        this._checkLoanOverlap(q.table, r); this._checkMissionLead(q.table, r, old);
        // mission_lists_kind_parent_value_key (migration-2026-12-09): a value is in a list once
        if (q.table === "mission_lists" && this.t("mission_lists").some((x) => x !== r && x.kind === r.kind && x.parent === r.parent && x.value === r.value)) {
          const e = new Error('duplicate key value violates unique constraint "mission_lists_kind_parent_value_key"'); e.code = "23505"; throw e;
        }
      } catch (e) { Object.assign(r, old); throw e; }
      this._afterWrite(q.table, "UPDATE", r, old, user);
    }
    if (!q.returning) return { data: null, error: null };
    return this._finish(hits, { ...q, filters: [] });
  }

  _delete(q, user) {
    const hits = this.t(q.table).filter((r) => this._match(r, q.filters));
    // sites_before_delete (migration-2026-12-14): a site that a mission number starts with is not removed
    if (this.sites && q.table === "sites") for (const r of hits) if (this._siteUse(r.code)) {
      const e = new Error(`Site ${r.code} is in use by mission numbers, so it cannot be removed. Change those numbers first.`); e.code = "23503"; throw e;
    }
    const gone = hits.map(clone);
    for (const r of hits) this._deleteRow(q.table, r, user);
    // delete ... returning (.select() after .delete()): the rows that went, so a caller can tell a refused delete from a done one
    if (q.returning) return this._finish(gone, { ...q, filters: [] });
    return { data: null, error: null };
  }

  _deleteRow(table, row, user) {
    const list = this.t(table);
    const i = list.indexOf(row);
    if (i < 0) return;
    list.splice(i, 1);
    this._afterWrite(table, "DELETE", null, row, user);
    // foreign-key cascades the app depends on
    const cascade = (t, pred) => { for (const r of this.t(t).filter(pred)) this._deleteRow(t, r, user); };
    if (table === "missions") cascade("assignments", (r) => r.mission_id === row.id);
    if (table === "forecast_missions") {
      cascade("forecast_assignments", (r) => r.forecast_mission_id === row.id);
      cascade("forecast_hold_events", (r) => r.from_forecast_mission_id === row.id);
      for (const r of this.t("forecast_hold_events")) if (r.to_forecast_mission_id === row.id) r.to_forecast_mission_id = null;
    }
    if (table === "mission_register") {
      cascade("mission_rates", (r) => r.register_id === row.id);
      cascade("mission_fees", (r) => r.register_id === row.id);
      cascade("mission_notes", (r) => r.register_id === row.id);
    }
    if (table === "engineers") cascade("plan_day_ready", (r) => r.engineer_id === row.id);
    if (table === "employees") {
      for (const t of ["assignments", "deployment_history", "forecast_assignments", "forecast_hold_events"]) cascade(t, (r) => r.employee_id === row.id);
    }
    if (table === "boards") {
      for (const t of ["missions", "employees", "plan_days", "plan_day_stamps", "capacity_demand", "forecast_missions", "day_overrides", "mission_register", "plan_day_ready"]) cascade(t, (r) => r.board_id === row.id);
    }
  }

  /* ---------- triggers ---------- */
  _afterWrite(table, op, row, old, user) {
    this._emit(table, op, row, old);
    // assignments_clear_mission_lead (migration-2026-11-16): the head left the mission
    // ...unless another part of their day is still on it (migration-2026-12-13)
    if (table === "assignments" && this.lead && old && old.mission_id
        && (op === "DELETE" || row.mission_id !== old.mission_id || row.plan_date !== old.plan_date)
        && !this.t("assignments").some((x) => x !== row && x.id !== old.id && x.employee_id === old.employee_id && x.plan_date === old.plan_date && x.mission_id === old.mission_id)) {
      for (const m of this.t("missions").filter((x) => x.id === old.mission_id && x.lead_employee_id === old.employee_id)) {
        const before = clone(m);
        m.lead_employee_id = null;
        m.updated_at = this.now();
        this._afterWrite("missions", "UPDATE", m, before, user);
      }
    }
    if (table === "missions" && this.missions) this._syncRegister(op, row, old, user);
    if (!this.forwardPlanning) return;
    if (table !== "missions" && table !== "assignments") return;
    const by = (user && user.email) || "system";
    const bump = (boardId, date) => {
      if (!boardId || !date || !this.t("boards").some((b) => b.id === boardId)) return;
      const key = { board_id: boardId, plan_date: date };
      let s = this._findConflict("plan_day_stamps", key);
      if (!s) { s = { ...key }; this.t("plan_day_stamps").push(s); }
      s.last_edited_at = this.now();
      s.last_edited_by = by;
    };
    // assignments: effective_board() — the loan covering that date, else the employee's own board
    const loanOf = (r) => this.loans && this.t("employee_loans").find((l) => l.employee_id === r.employee_id && l.start_date <= r.plan_date && r.plan_date <= l.end_date);
    const boardOf = (r) => table === "missions" ? r.board_id
      : ((loanOf(r) || {}).to_board_id || (this.t("employees").find((e) => e.id === r.employee_id) || {}).board_id);
    if (old) bump(boardOf(old), old.plan_date);
    if (row && (!old || boardOf(row) !== boardOf(old) || row.plan_date !== old.plan_date)) bump(boardOf(row), row.plan_date);
  }

  /* sync_mission_register / forget_unused_mission (migration-2026-11-09) */
  _syncRegister(op, row, old, user) {
    if (this._renumbering) return;   // renumber_missions renames the register itself
    if (row && (op === "INSERT" || op === "UPDATE")) {
      if (!this.t("boards").some((b) => b.id === row.board_id)) return;
      const key = { board_id: row.board_id, number: row.number, shift: row.shift };
      const r = this._findConflict("mission_register", key);
      const details = { host: row.host, customer: row.customer, start_time: row.start_time, end_time: row.end_time,
        engineer_id: row.engineer_id, ppe: row.ppe, remark: row.remark };
      if (!r) {
        this._insertRow("mission_register", { ...key, ...details, opened_on: row.plan_date, last_on: row.plan_date, updated_by: (user && user.email) || "system" }, user);
      } else {
        const prev = clone(r);
        if (!r.opened_on || row.plan_date < r.opened_on) r.opened_on = row.plan_date;
        if (!r.last_on || row.plan_date >= r.last_on) { Object.assign(r, details); r.last_on = row.plan_date; }
        r.updated_at = this.now();
        this._emit("mission_register", "UPDATE", r, prev);
      }
    }
    if (op === "DELETE" && old) {
      const r = this._findConflict("mission_register", { board_id: old.board_id, number: old.number, shift: old.shift });
      if (r && r.status === "open" && r.source === "board"
          && !this.t("missions").some((m) => m.board_id === old.board_id && m.number === old.number && m.shift === old.shift)
          && !this.t("mission_number_history").some((h) => h.new_number === old.number || h.old_number === old.number)) {
        this._deleteRow("mission_register", r, user);
      }
    }
  }

  /* public.can() for the RPCs: the caller's role from profiles, its level from role_permissions */
  _can(user, area, need) {
    const p = user && this.t("profiles").find((x) => x.id === user.id || (x.email || "").toLowerCase() === (user.email || "").toLowerCase());
    if (!p || p.status !== "active") return false;
    const rp = this.t("role_permissions").find((x) => x.role_key === p.role_key && x.area === area);
    const L = { none: 0, view: 1, edit: 2 };
    return !!rp && (L[rp.level] || 0) >= (L[need] || 0);
  }

  /* public.mission_prefix_length (migration-2026-11-11): the shortest site code, from app_settings, 5 until set; a site code may
     be longer, up to 10 characters (migration-2026-12-13) */
  _sitePattern() {
    const r = this.appSettings && this.t("app_settings").find((x) => x.key === "mission_prefix_length");
    const n = this.sites && this.t("sites").length ? 2 : r && Number.isInteger(r.value) && r.value >= 2 && r.value <= 10 ? r.value : 5;
    return "[A-Z][A-Z0-9]{" + (n - 1) + ",9}";
  }
  /* the trigger aab_mission_site_check (migration-2026-12-14): from the first site on, a new number in the form PREFIX.YY.NNNN
     (or PREFIX.YY.TMPNNN) must start with a site; a number already in use stays usable */
  _checkSite(number) {
    if (!this.sites || !this.t("sites").length) return;
    const m = /^([A-Z][A-Z0-9]{1,9})\.[0-9]{2}\.([0-9]{4}|TMP[0-9]{3})$/.exec(String(number || ""));
    if (!m || this.t("sites").some((s) => s.code === m[1])) return;
    if (["missions", "mission_register", "forecast_missions"].some((t) => this.t(t).some((r) => r.number === number))) return;
    const e = new Error(`Site ${m[1]} is not in the Sites list. Add it in Settings -> Sites first.`); e.code = "23514"; throw e;
  }
  /* how many rows of the three mission tables have a number that starts with the site */
  _siteUse(code) {
    return ["missions", "mission_register", "forecast_missions"].reduce((n, t) => n + this.t(t).filter((r) => String(r.number || "").startsWith(code + ".")).length, 0);
  }

  /* ---------- RPCs ---------- */
  _rpc(q, user) {
    const fn = (q.fn === "replace_mission_number" && !this.numberFix) || (q.fn === "merge_mission_number" && !this.numberMerge) ? null : this.rpcs[q.fn];
    if (!fn || (q.fn === "app_schema_has" && !this.schemaHas)) return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${q.fn} in the schema cache` } };
    if (this._missing({ stamp_carry: "plan_day_stamps", stamp_forecast_merge: "plan_day_stamps", set_forecast_assignment: "forecast_assignments", acknowledge_hold_events: "forecast_hold_events", record_forecast_merge: "forecast_merge_decisions",
      close_mission: "mission_register", reopen_mission: "mission_register", renumber_missions: "mission_register",
      start_mission_suffix: "mission_suffixes", start_monthly_suffixes: "mission_suffixes", record_previous_number: "mission_number_history" }[q.fn] || "")) {
      return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${q.fn} in the schema cache` } };
    }
    if ((!this.crew && /^crew_/.test(q.fn)) || (!this.crewNotes && /^crew_note/.test(q.fn))) return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${q.fn} in the schema cache` } };
    try {
      return { data: fn(q.args || {}, user), error: null };
    } catch (e) {
      // an RPC that raises (a refused send, a PIN that is too easy): PostgREST's error shape
      if (e && e.code && e.message) return { data: null, error: { code: e.code, message: e.message } };
      throw e;
    }
  }

  _installRpcs() {
    const email = (u) => ((u && u.email) || "unknown").toLowerCase();
    /* app_schema_has(p_names): the names given ("table" or "table.column") that this database has, by the same rules that
       make a read of them fail here (_missing, _missingColumn) */
    this.rpcs.app_schema_has = ({ p_names }) => (p_names || []).filter((n) => {
      const [table, col] = String(n).split(".");
      if (this._missing(table)) return false;
      return !col || !this._missingColumn({ table, op: "select", select: col });
    });
    /* engineer_directory(): the active accounts at Engineer rank or above, each with the engineers
       row that points at it (supabase/schema.sql). It used to answer [], so every engineer linked
       to an account read as "Account is no longer an engineer" in Settings. */
    this.rpcs.engineer_directory = () => {
      const ranks = new Map(this.t("roles").map((r) => [r.key, r.rank]));
      const limit = ranks.has("engineer") ? ranks.get("engineer") : 30;
      return this.t("profiles")
        .filter((p) => (p.status || "active") === "active" && ranks.has(p.role_key) && ranks.get(p.role_key) <= limit)
        .map((p) => ({
          id: p.id, full_name: p.full_name || "", phone: p.phone || "", role_key: p.role_key, rank: ranks.get(p.role_key),
          display_name: (p.display_name || "").trim() || p.full_name || String(p.email || "").split("@")[0],
          engineer_id: (this.t("engineers").find((e) => e.profile_id === p.id) || {}).id || null,
        }))
        .sort((x, y) => x.display_name.localeCompare(y.display_name));
    };
    /* set_my_engineer_color(p_color) (migration-2026-12-20): Settings -> My account. Changes only the engineers row
       linked to the caller; an Engineer by role with no row yet gets one; anyone else is refused. */
    this.rpcs.set_my_engineer_color = (a, u) => {
      const refuse = (message, code = "42501") => { throw Object.assign(new Error(message), { code, message }); };
      const me = this.t("profiles").find((p) => u && p.id === u.id);
      if (!me || (me.status || "active") !== "active") refuse("Only an active account can choose a colour.");
      const color = String(a.p_color || "").trim().toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(color)) refuse("That is not a colour (use one like #2a78d6).", "23514");
      const rec = this.t("engineers").find((e) => e.profile_id === me.id);
      if (rec) {
        const prev = clone(rec);
        rec.color = color;
        this._afterWrite("engineers", "UPDATE", rec, prev, u);
        return rec.id;
      }
      if (me.role_key !== "engineer") refuse("You are not on the Engineers list. An admin can add you under Settings -> Engineers.");
      return this._insertRow("engineers", {
        name: (me.display_name || "").trim() || me.full_name || String(me.email || "").split("@")[0],
        phone: "", color, profile_id: me.id,
      }, u).id;
    };
    this.rpcs.touch_last_seen = () => null;
    this.rpcs.clear_must_change_password = () => null;
    this.rpcs.stamp_carry = (a) => {
      const key = { board_id: a.p_board_id, plan_date: a.p_plan_date };
      let s = this._findConflict("plan_day_stamps", key);
      if (!s) { s = { ...key }; this.t("plan_day_stamps").push(s); }
      s.carried_from = a.p_carried_from;
      s.carried_at = this.now();
      return null;
    };
    this.rpcs.stamp_forecast_merge = (a, u) => {
      const key = { board_id: a.p_board_id, plan_date: a.p_plan_date };
      let s = this._findConflict("plan_day_stamps", key);
      if (!s) { s = { ...key }; this.t("plan_day_stamps").push(s); }
      s.forecast_merged_at = this.now();
      s.forecast_merged_by = email(u);
      return null;
    };
    this.rpcs.set_forecast_assignment = (a, u) => {
      const me = email(u);
      const mission = a.p_mission_id || null, zone = a.p_zone || null;
      const old = this.t("forecast_assignments").find((r) => r.employee_id === a.p_employee_id && r.plan_date === a.p_plan_date);
      if (old && (old.forecast_mission_id || null) === mission && (old.zone || null) === zone) return { changed: false };
      let eventId = null;
      if (old && old.held_by && old.held_by.toLowerCase() !== me && old.held_by.toLowerCase() !== "migrated") {
        eventId = this._insertRow("forecast_hold_events", {
          employee_id: a.p_employee_id, plan_date: a.p_plan_date,
          from_forecast_mission_id: old.forecast_mission_id || null, from_zone: old.zone || null, from_held_by: old.held_by,
          to_forecast_mission_id: mission, to_zone: zone, taken_by: me, acknowledged_at: null, acknowledged_by: null, kind: "taken",
        }, u).id;
      }
      if (!mission && !zone) {
        if (old) this._deleteRow("forecast_assignments", old, u);
      } else if (old) {
        const prev = clone(old);
        Object.assign(old, { forecast_mission_id: mission, zone, held_by: me, updated_at: this.now() });
        this._afterWrite("forecast_assignments", "UPDATE", old, prev, u);
      } else {
        this._insertRow("forecast_assignments", { employee_id: a.p_employee_id, plan_date: a.p_plan_date, forecast_mission_id: mission, zone, held_by: me }, u);
      }
      return { changed: true, event_id: eventId, taken_from: eventId ? old.held_by : null };
    };
    /* mirrors public.record_forecast_merge: one log row per decision, the
       forecaster read from the forecast rows (never from the item), an alert
       only for a carry choice over somebody else's forecast */
    this.rpcs.record_forecast_merge = (a, u) => {
      const me = email(u);
      const mergeId = uuid();
      const at = this.now();
      let events = 0;
      for (const it of a.p_items || []) {
        let fm = null, zone = null, forecaster = null;
        if (it.type === "person") {
          const emp = this.t("employees").find((e) => e.id === it.employee_id);
          if (!emp || emp.board_id !== a.p_board_id) throw Object.assign(new Error("That employee is not on this board."), { code: "23514" });
          const fa = this.t("forecast_assignments").find((r) => r.employee_id === it.employee_id && r.plan_date === a.p_plan_date);
          if (fa) { fm = fa.forecast_mission_id || null; zone = fa.zone || null; forecaster = fa.held_by || null; }
        } else if (it.type === "field" || it.type === "add") {
          const m = this.t("forecast_missions").find((r) => r.board_id === a.p_board_id && r.plan_date === a.p_plan_date && r.number === it.mission_number && r.shift === it.mission_shift);
          if (m) { fm = m.id; forecaster = it.type === "add" ? (m.created_by || null) : (m.updated_by || m.created_by || null); }
        }
        const reason = ((it.reason || "").trim().slice(0, 500)) || null;
        this._insertRow("forecast_merge_decisions", {
          merge_id: mergeId, board_id: a.p_board_id, plan_date: a.p_plan_date, item_type: it.type, employee_id: it.employee_id || null,
          mission_number: it.mission_number || null, mission_shift: it.mission_shift || null, field: it.field || null,
          carry_value: it.carry_value ?? null, forecast_value: it.forecast_value ?? null, choice: it.choice,
          forecaster, reason, merged_by: me, merged_at: at,
        }, u);
        if (it.choice === "carry" && forecaster && forecaster.toLowerCase() !== me && forecaster.toLowerCase() !== "migrated") {
          this._insertRow("forecast_hold_events", {
            kind: "merge", employee_id: it.type === "person" ? it.employee_id : null, plan_date: a.p_plan_date,
            from_forecast_mission_id: fm, from_zone: zone, from_held_by: forecaster, to_forecast_mission_id: null, to_zone: null,
            taken_by: me, taken_at: at, reason, merge_id: mergeId, acknowledged_at: null, acknowledged_by: null,
            detail: { type: it.type, board_id: a.p_board_id, mission_number: it.mission_number || null, mission_shift: it.mission_shift || null,
                      field: it.field || null, carry_value: it.carry_value ?? null, forecast_value: it.forecast_value ?? null },
          }, u);
          events++;
        }
      }
      this.rpcs.stamp_forecast_merge({ p_board_id: a.p_board_id, p_plan_date: a.p_plan_date }, u);
      return { merge_id: mergeId, decisions: (a.p_items || []).length, events };
    };
    const fail = (msg, code) => { throw Object.assign(new Error(msg), { code }); };
    /* mirrors public.close_mission (migration-2026-11-09) */
    this.rpcs.close_mission = (a, u) => {
      if (!this._can(u, "missions", "edit")) fail("Your role cannot close missions.", "42501");
      if (!a.p_closed_on) fail("Choose the last working day.", "23514");
      const r = this.t("mission_register").find((x) => x.id === a.p_id);
      if (!r) fail("That mission is not in the Missions list.", "P0002");
      if (r.status === "closed") fail(`Mission ${r.number} is already closed.`, "23514");
      const after = (m) => m.board_id === r.board_id && m.number === r.number && m.shift === r.shift && m.plan_date > a.p_closed_on;
      if (this.t("missions").some((m) => after(m) && this.t("plan_days").some((d) => d.board_id === m.board_id && d.plan_date === m.plan_date && d.locked_at))) {
        fail(`Mission ${r.number} is on a locked day after ${a.p_closed_on}. Unlock that day first, or choose a later last working day.`, "23514");
      }
      const prev = clone(r);
      Object.assign(r, { status: "closed", closed_on: a.p_closed_on, closed_by: email(u), closed_at: this.now(),
        close_note: ((a.p_note || "").trim()) || null, last_on: r.last_on && r.last_on < a.p_closed_on ? r.last_on : a.p_closed_on, updated_at: this.now() });
      this._emit("mission_register", "UPDATE", r, prev);
      this._suffixFollowStatus(r);
      const gone = this.t("missions").filter(after);
      for (const m of gone) {
        const crew = this.t("assignments").filter((x) => x.mission_id === m.id).map((x) => x.employee_id);
        for (const h of this.t("deployment_history").filter((h) => h.plan_date === m.plan_date && crew.includes(h.employee_id) && h.mission_number === r.number)) this._deleteRow("deployment_history", h, u);
        this._deleteRow("missions", m, u);
      }
      if (this.forwardPlanning) for (const m of this.t("forecast_missions").filter(after)) this._deleteRow("forecast_missions", m, u);
      return null;
    };
    this.rpcs.reopen_mission = (a, u) => {
      if (!this._can(u, "missions", "edit")) fail("Your role cannot reopen missions.", "42501");
      const r = this.t("mission_register").find((x) => x.id === a.p_id && x.status === "closed");
      if (!r) fail("That mission is not closed.", "P0002");
      const prev = clone(r);
      Object.assign(r, { status: "open", closed_on: null, closed_by: null, closed_at: null, close_note: null, updated_at: this.now() });
      this._emit("mission_register", "UPDATE", r, prev);
      this._suffixFollowStatus(r);
      return null;
    };
    /* mirrors public.start_mission_suffix and public.start_monthly_suffixes (migration-2026-12-11) */
    const nextSuffix = (last) => {
      if (!last) return "AA";
      if (!/^[A-Z]{2}$/.test(last)) fail("A suffix is two capital letters, like AA.", "23514");
      if (last === "ZZ") fail("There is no suffix after ZZ.", "23514");
      return last[1] === "Z" ? String.fromCharCode(last.charCodeAt(0) + 1) + "A" : last[0] + String.fromCharCode(last.charCodeAt(1) + 1);
    };
    const dayBefore = (d) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
    const startSuffix = (number, startsOn, reason, typed, u) => {
      number = String(number || "").trim();
      if (!this._can(u, "missionadmin", "edit")) fail("Your role cannot start suffixes.", "42501");
      if (!startsOn) fail("Choose the date the new suffix starts.", "23514");
      if (!this.t("mission_register").some((r) => r.number === number && r.status === "open")) fail(`Mission ${number} is not open on the Missions list.`, "P0002");
      const mine = this.t("mission_suffixes").filter((x) => x.number === number).sort((a, b) => (a.suffix < b.suffix ? -1 : 1));
      const last = mine.length ? mine[mine.length - 1].suffix : null;
      const neu = String(typed || "").trim().toUpperCase() || nextSuffix(last);
      if (!/^[A-Z]{2}$/.test(neu)) fail("A suffix is two capital letters, like AA.", "23514");
      if (last && neu <= last) fail(`The suffix must come after ${last} (the last one of ${number}): ${neu} does not.`, "23514");
      if (mine.some((x) => x.ends_on && x.ends_on >= startsOn)) fail(`The new suffix of ${number} must start after the last one ended.`, "23514");
      const open = mine.find((x) => !x.ends_on);
      if (open) {
        if (startsOn <= open.starts_on) fail(`The new suffix of ${number} must start after the current one (from ${open.starts_on}).`, "23514");
        this._suffixSet(open, { ends_on: dayBefore(startsOn), updated_by: email(u) });
      }
      this._insertRow("mission_suffixes", { number, suffix: neu, month: startsOn.slice(0, 8) + "01", starts_on: startsOn,
        reason: ((reason || "").trim()) || null, created_by: email(u), updated_by: email(u) }, u);
      return neu;
    };
    /* mirrors public.record_previous_number (migration-2026-12-13): last year's number, for the workbook import */
    this.rpcs.record_previous_number = (a, u) => {
      if (!this._can(u, "missionadmin", "edit")) fail("Your role cannot enter mission numbers.", "42501");
      const nw = String(a.p_new || "").trim().toUpperCase(), old = String(a.p_old || "").trim().toUpperCase();
      const form = /^[A-Z][A-Z0-9]{1,9}\.[0-9]{2}\.[0-9]{4}$/;
      if (!form.test(nw)) fail(`Mission number ${nw} is not in the form PREFIX.YY.NNNN.`, "23514");
      if (!form.test(old)) fail(`Last year's number ${old} is not in the form PREFIX.YY.NNNN.`, "23514");
      if (Number(old.split(".")[1]) >= Number(nw.split(".")[1])) fail(`${old} is not from an earlier year than ${nw}.`, "23514");
      if (this.t("mission_number_history").some((h) => h.new_number === nw)) return false;
      this._insertRow("mission_number_history", { old_number: old, new_number: nw, valid_from: `${2000 + Number(nw.split(".")[1])}-01-01`, entered_by: email(u), entered_at: this.now() }, u);
      return true;
    };
    this.rpcs.start_mission_suffix = (a, u) => startSuffix(a.p_number, a.p_starts_on, a.p_reason, a.p_suffix, u);
    this.rpcs.start_monthly_suffixes = (a, u) => {
      if (!this._can(u, "missionadmin", "edit")) fail("Your role cannot start suffixes.", "42501");
      if (!a.p_month) fail("Choose the month.", "23514");
      const month = String(a.p_month).slice(0, 8) + "01";
      const snap = clone(this.tables);   // all or nothing
      let started = 0, closed = 0;
      try {
        for (const it of a.p_items || []) {
          const number = String(it.number || "").trim(), plan = it.plan || "continue";
          if (!["continue", "close"].includes(plan)) fail(`The plan of ${number} is Continue or Close at month end.`, "23514");
          const rows = this.t("mission_register").filter((r) => r.number === number && r.status === "open");
          if (!rows.length) fail(`Mission ${number} is not open on the Missions list.`, "P0002");
          if (plan === "close") {
            if (!it.finish) fail(`Choose the last working day of ${number}.`, "23514");
            for (const r of rows) this.rpcs.close_mission({ p_id: r.id, p_closed_on: it.finish, p_note: "Closed at month end from the monthly suffix" }, u);
            closed++;
          } else {
            const open = this.t("mission_suffixes").find((x) => x.number === number && !x.ends_on);
            if (open && open.month >= month) continue;
            const first = this.t("mission_register").filter((r) => r.number === number).map((r) => r.opened_on).filter(Boolean).sort()[0] || month;
            const start = first > month ? first : month;
            if (start.slice(0, 7) !== month.slice(0, 7)) continue;
            startSuffix(number, start, null, null, u);
            started++;
          }
        }
      } catch (e) { this.tables = snap; throw e; }
      return { started, closed };
    };
    /* mirrors public.renumber_missions: all or nothing, the days from p_valid_from on, stamps kept */
    this.rpcs.renumber_missions = (a, u) => {
      if (!this._can(u, "missionadmin", "edit")) fail("Your role cannot enter new mission numbers.", "42501");
      if (!a.p_valid_from) fail("Choose the date the new numbers start.", "23514");
      // p_valid_from is a date parameter: Postgres refuses anything that is not one
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a.p_valid_from))) fail(`invalid input syntax for type date: "${a.p_valid_from}"`, "22007");
      const items = (a.p_items || []).map((it) => ({ old: String(it.old || "").trim().toUpperCase(), new: String(it.new || "").trim().toUpperCase() }));
      const reg = () => this.t("mission_register");
      for (const it of items) {
        if (!new RegExp("^" + this._sitePattern() + "\\.[0-9]{2}\\.[0-9]{4}$").test(it.new)) fail(`Mission number ${it.new} is not in the form PREFIX.YY.NNNN.`, "23514");
        if (it.new === it.old) continue;
        try { this._checkSite(it.new); } catch (e) { fail(e.message, "23514"); }
        if (!reg().some((r) => r.number === it.old)) fail(`Mission ${it.old} is not in the Missions list.`, "P0002");
        if (reg().some((r) => r.number === it.new) || items.filter((x) => x.new === it.new).length > 1) fail(`Mission number ${it.new} is already used.`, "23505");
      }
      const stamps = clone(this.t("plan_day_stamps"));
      let n = 0;
      this._renumbering = true;
      try {
        for (const it of items) {
          if (it.new === it.old) continue;
          for (const r of reg().filter((r) => r.number === it.old)) { const prev = clone(r); r.number = it.new; r.updated_at = this.now(); this._emit("mission_register", "UPDATE", r, prev); }
          for (const t of ["missions"].concat(this.forwardPlanning ? ["forecast_missions"] : [])) {
            for (const m of this.t(t).filter((m) => m.number === it.old && m.plan_date >= a.p_valid_from)) { const prev = clone(m); m.number = it.new; this._emit(t, "UPDATE", m, prev); }
          }
          for (const h of this.t("deployment_history").filter((h) => h.mission_number === it.old && h.plan_date >= a.p_valid_from)) h.mission_number = it.new;
          this._insertRow("mission_number_history", { old_number: it.old, new_number: it.new, valid_from: a.p_valid_from, entered_by: email(u), entered_at: this.now() }, u);
          n++;
        }
      } finally { this._renumbering = false; }
      this.tables.plan_day_stamps = stamps;
      return n;
    };
    /* mirrors public.replace_mission_number (migration-2026-11-11): a wrong or temporary number corrected on
       every day, every board and shift, the forecast days and the Host Record; the history written; stamps kept */
    this.rpcs.replace_mission_number = (a, u) => {
      if (!this._can(u, "missions", "edit")) fail("Your role cannot change mission numbers.", "42501");
      const from = String(a.p_old || "").trim(), to = String(a.p_new || "").replace(/\s/g, "").toUpperCase();
      const site = this._sitePattern();
      if (!new RegExp("^" + site + "\\.[0-9]{2}\\.([0-9]{4}|TMP[0-9]{3})$").test(to)) fail(`Mission number ${to} is not in the form PREFIX.YY.NNNN (or a temporary PREFIX.YY.TMPNNN).`, "23514");
      if (to === from) return 0;
      try { this._checkSite(to); } catch (e) { fail(e.message, "23514"); }
      if (/\.TMP[0-9]{3}$/.test(to) && new RegExp("^" + site + "\\.[0-9]{2}\\.[0-9]{4}$").test(from)) fail(`Mission ${from} already has its Etraq number.`, "23514");
      const reg = this.t("mission_register").filter((r) => r.number === from);
      if (!reg.length) fail(`Mission ${from} is not in the Missions list.`, "P0002");
      // in use: on the Missions list or on a day. Only in the history: free again, except a replaced temporary number
      if (this.t("mission_register").some((r) => r.number === to) || this.t("missions").some((m) => m.number === to)
        || (/\.TMP[0-9]{3}$/.test(to) && this.t("mission_number_history").some((h) => h.old_number === to))) fail(`Mission number ${to} is already used.`, "23505");
      const firstOn = reg.map((r) => r.opened_on).filter(Boolean).sort()[0] || this.now().slice(0, 10);
      const stamps = clone(this.t("plan_day_stamps"));
      this._renumbering = true;
      try {
        for (const r of reg) { const prev = clone(r); r.number = to; r.updated_at = this.now(); r.updated_by = email(u); this._emit("mission_register", "UPDATE", r, prev); }
        for (const t of ["missions"].concat(this.forwardPlanning ? ["forecast_missions"] : [])) {
          for (const m of this.t(t).filter((m) => m.number === from)) { const prev = clone(m); m.number = to; this._emit(t, "UPDATE", m, prev); }
        }
        for (const h of this.t("deployment_history").filter((h) => h.mission_number === from)) h.mission_number = to;
        this._insertRow("mission_number_history", { old_number: from, new_number: to, valid_from: firstOn, entered_by: email(u), entered_at: this.now() }, u);
      } finally { this._renumbering = false; }
      this.tables.plan_day_stamps = stamps;
      return reg.length;
    };
    /* mirrors public.merge_mission_number (migration-2026-11-18b, -18c): the typo made on a mission that already exists under
       the right number on the same board and shift (whether it is the same job is the app's question). Every day goes under the right number; a day that has both keeps
       the card of the right number and gets the other's crew; the two Missions list rows become one (open if either
       is open, so a closed one is reopened: Site Admin / Manager); the history and the Host Record follow */
    this.rpcs.merge_mission_number = (a, u) => {
      if (!this._can(u, "missions", "edit")) fail("Your role cannot change mission numbers.", "42501");
      const from = String(a.p_old || "").trim(), to = String(a.p_new || "").replace(/\s/g, "").toUpperCase();
      if (!new RegExp("^" + this._sitePattern() + "\\.[0-9]{2}\\.[0-9]{4}$").test(to)) fail(`Mission number ${to} is not in the form PREFIX.YY.NNNN.`, "23514");
      if (to === from) return 0;
      try { this._checkSite(to); } catch (e) { fail(e.message, "23514"); }
      const reg = this.t("mission_register");
      const olds = reg.filter((r) => r.number === from);
      if (!olds.length) fail(`Mission ${from} is not in the Missions list.`, "P0002");
      const place = (x) => x.board_id + "|" + x.shift;
      const oldPlaces = new Set(olds.map(place));
      if (reg.some((r) => r.number === to && !oldPlaces.has(place(r))) || this.t("missions").some((m) => m.number === to && !oldPlaces.has(place(m)))) {
        fail(`Mission number ${to} is also used on another board or shift, so the two are not merged.`, "23505");
      }
      if (this.forwardPlanning) {
        const fm = this.t("forecast_missions");
        const n = fm.filter((x) => x.number === from && fm.some((y) => y.number === to && y.board_id === x.board_id && y.plan_date === x.plan_date && y.shift === x.shift && y.host === x.host)).length;
        if (n) fail(`Both ${from} and ${to} are on ${n} forecast day(s). Merge those forecast days first.`, "23514");
      }
      const twinOf = (o) => reg.find((n) => n.number === to && n.board_id === o.board_id && n.shift === o.shift);
      const stamps = clone(this.t("plan_day_stamps"));
      let merged = 0;
      this._renumbering = true;
      try {
        for (const o of olds) {
          const n = twinOf(o);
          if (!n) { const prev = clone(o); o.number = to; o.updated_at = this.now(); o.updated_by = email(u); this._emit("mission_register", "UPDATE", o, prev); continue; }
          // every host the job has been at: both rows' lists and hosts and every day of both (one customer, several hosts)
          const inPlace = (x) => x.board_id === o.board_id && x.shift === o.shift && (x.number === from || x.number === to);
          const hostsHere = [...new Set([].concat(
            ...this.t("mission_register").filter(inPlace).map((x) => [x.host, ...(x.hosts || [])]),
            this.t("missions").filter(inPlace).map((m) => m.host),
          ).map((h) => String(h || "").trim()).filter(Boolean))].sort();
          for (const md of this.t("missions").filter((m) => m.number === from && m.board_id === o.board_id && m.shift === o.shift)) {
            // a day with both numbers at the SAME host is one card; at two hosts it stays two cards
            const mt = this.t("missions").find((m) => m.number === to && m.board_id === o.board_id && m.shift === o.shift && m.plan_date === md.plan_date && m.host === md.host);
            if (!mt) { const prevM = clone(md); md.number = to; this._emit("missions", "UPDATE", md, prevM); continue; }
            for (const x of this.t("assignments").filter((x) => x.mission_id === md.id)) { const prev = clone(x); x.mission_id = mt.id; this._emit("assignments", "UPDATE", x, prev); }
            const prevT = clone(mt);
            if (!mt.lead_employee_id && md.lead_employee_id) mt.lead_employee_id = md.lead_employee_id;
            mt.hidden = !!(mt.hidden && md.hidden);
            if (!mt.highlight && md.highlight) { mt.highlight = md.highlight; mt.highlight_note = md.highlight_note; }
            this._emit("missions", "UPDATE", mt, prevT);
            this._deleteRow("missions", md, u);
            merged++;
          }
          const later = (o.last_on || o.opened_on || "") >= (n.last_on || n.opened_on || "");
          const prevN = clone(n), anyOpen = o.status === "open" || n.status === "open";
          if (this.missionHosts) n.hosts = hostsHere;
          n.opened_on = [n.opened_on, o.opened_on].filter(Boolean).sort()[0] || null;
          n.last_on = [n.last_on, o.last_on].filter(Boolean).sort().pop() || null;
          if (later) for (const k of ["host", "customer", "start_time", "end_time", "engineer_id", "ppe", "remark"]) n[k] = o[k];
          if (anyOpen) { n.status = "open"; n.closed_on = null; n.closed_by = null; n.closed_at = null; n.close_note = null; }
          else n.closed_on = [n.closed_on, o.closed_on].filter(Boolean).sort().pop() || null;
          n.updated_at = this.now(); n.updated_by = email(u);
          this._emit("mission_register", "UPDATE", n, prevN);
          this._deleteRow("mission_register", o, u);
        }
        for (const t of ["missions"].concat(this.forwardPlanning ? ["forecast_missions"] : [])) {
          for (const m of this.t(t).filter((m) => m.number === from)) { const prev = clone(m); m.number = to; this._emit(t, "UPDATE", m, prev); }
        }
        for (const h of this.t("deployment_history").filter((h) => h.mission_number === from)) h.mission_number = to;
        const first = this.t("mission_register").filter((r) => r.number === to).map((r) => r.opened_on).filter(Boolean).sort()[0] || this.now().slice(0, 10);
        this._insertRow("mission_number_history", { old_number: from, new_number: to, valid_from: first, entered_by: email(u), entered_at: this.now() }, u);
      } finally { this._renumbering = false; }
      this.tables.plan_day_stamps = stamps;
      return merged;
    };
    this._installCrewRpcs(email);
    this.rpcs.acknowledge_hold_events = (a, u) => {
      let n = 0;
      for (const r of this.t("forecast_hold_events")) {
        if (a.p_ids.includes(r.id) && !r.acknowledged_at) {
          const prev = clone(r);
          r.acknowledged_at = this.now();
          r.acknowledged_by = email(u);
          this._afterWrite("forecast_hold_events", "UPDATE", r, prev, u);
          n++;
        }
      }
      return n;
    };
  }

  /* ---------- the crew mission link (migration-2026-12-02b-crew-link.sql) ----------
     The same rules as the SQL functions, on the in-memory tables. The PIN is kept as it is (as in
     the database); a phone key is kept as a hash here too, so a test can tell the key was never
     stored. "Today" is this machine's date, as the crew page's is. */
  _installCrewRpcs(email) {
    const err = (code, message) => { const e = new Error(message); e.code = code; return e; };
    const pad = (n) => String(n).padStart(2, "0");
    const today = () => { const d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
    const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
    const hash = (s) => { let h = 2166136261; for (const ch of String(s || "")) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return "h" + h.toString(16) + "-" + String(s || "").length; };
    const minutesAgo = (iso, m) => Date.now() - new Date(iso).getTime() < m * 60e3;
    /* public.crew_setting: one of Settings -> Crew link's values from app_settings, else its default */
    const setting = (key, def, min, max) => {
      const r = this.appSettings && this.t("app_settings").find((x) => x.key === key);
      return r && Number.isInteger(r.value) && r.value >= min && r.value <= max ? r.value : def;
    };
    const sessionMin = () => setting("crew_session_days", 30, 1, 365) * 24 * 60;
    const onRoster = (e, date) => e.active !== false || (!!e.deactivated_on && date < e.deactivated_on);
    const effBoard = (e, date) => {
      const loan = this.t("employee_loans").filter((l) => l.employee_id === e.id && l.start_date <= date && date <= l.end_date).sort((a, b) => ((a.created_at || "") < (b.created_at || "") ? 1 : -1))[0];
      return loan ? loan.to_board_id : e.board_id;
    };
    const normId = (raw) => {
      const s = String(raw || "").toUpperCase().replace(/[\s\-.()]/g, "");
      if (/^T\d{1,6}$/.test(s)) return s;
      if (/^\d{1,6}$/.test(s)) return "T" + s;
      if (/^\+?66\d{8,9}$/.test(s)) return "0" + s.replace(/^\+?66/, "");
      if (/^0\d{8,9}$/.test(s)) return s;
      return null;
    };
    const nameEn = (e) => (e.name_en && e.name_en.trim()) || e.name_th;
    const hm = (t) => (t ? String(t).slice(0, 5) : null);
    const pinOf = (board) => this.t("crew_board_pins").find((p) => p.board_id === board) || null;
    const boardOf = (id) => this.t("boards").find((b) => b.id === id) || {};
    const owner = (token) => {
      const p = this.t("crew_phones").find((x) => x.token_hash === hash(token) && !x.cleared_at);
      if (!p || !minutesAgo(p.last_used_at, sessionMin())) return null;
      const pin = pinOf(p.board_id);
      const e = this.t("employees").find((x) => x.id === p.employee_id);
      if (!pin || pin.epoch !== p.epoch || !e || !onRoster(e, today())) return null;
      return e.id;
    };
    /* the card one assignment row gives (crew_part_card): a mission, a leave, or nothing; a half takes its own hours,
       else the mission's start to 12:00 (morning) or 13:00 to its end (afternoon) */
    const partCard = (r, a, date) => {
      const m = a && a.mission_id ? this.t("missions").find((x) => x.id === a.mission_id) : null;
      if (m) {
        const h = this.t("hosts").find((x) => x.name === m.host) || {};
        const en = this.t("engineers").find((x) => x.id === m.engineer_id);
        const pr = en && en.profile_id ? this.t("profiles").find((x) => x.id === en.profile_id) : null;
        const le = m.lead_employee_id ? this.t("employees").find((x) => x.id === m.lead_employee_id) : null;
        const crewIds = [...new Set(this.t("assignments").filter((x) => x.mission_id === m.id && x.plan_date === date).map((x) => x.employee_id))];
        const oc = r.contract === "oncall";
        // what an on-call card shows: Settings -> Crew link (customer and crew names off, number and remark on, to begin with)
        const ocHide = (key, def) => oc && setting(key, def, 0, 1) === 0;
        const ms = hm(m.start_time), me = hm(m.end_time);
        const start = hm(a.start_time) || (a.part === "pm" ? (ms > "13:00" ? ms : "13:00") : ms);
        const end = hm(a.end_time) || (a.part === "am" ? (me < "12:00" ? me : "12:00") : me);
        return { kind: "mission", date, contract: r.contract, number: ocHide("crew_oc_number", 1) ? null : m.number, host: m.host, location: h.location || null, map_url: h.map_url || null,
          customer: ocHide("crew_oc_customer", 0) ? null : m.customer, shift: m.shift, start, end,
          ppe: [h.note, m.ppe].map((x) => (x || "").trim()).filter(Boolean).join(" + ") || null, remark: ocHide("crew_oc_remark", 1) ? null : (m.remark || "").trim() || null,
          engineer: en ? { name: (pr && (pr.display_name || "").trim()) || en.name, phone: (pr && (pr.phone || "").trim()) || (en.phone || "").trim() || null } : null,
          leader: le ? { th: le.name_th, en: nameEn(le) } : null,
          crew: ocHide("crew_oc_crew", 0) ? null : crewIds.filter((id) => id !== r.id).map((id) => this.t("employees").find((e) => e.id === id)).filter(Boolean)
            .sort((x, y) => x.name_th.localeCompare(y.name_th)).map((o) => ({ th: o.name_th, en: nameEn(o) })),
          crew_count: crewIds.length };
      }
      if (a && a.zone) return { kind: "leave", date, contract: r.contract, zone: a.zone };
      return { kind: "none", date, contract: r.contract };
    };
    /* crew_day_off (migration-2026-12-18): a day_overrides row wins, else the board's weekend days */
    const dayOff = (board, date) => {
      const o = this.t("day_overrides").find((x) => x.board_id === board && x.override_date === date);
      if (o) return !o.is_working;
      return (boardOf(board).weekend_days || [0, 6]).includes(new Date(date + "T00:00:00").getDay());
    };
    const build = (board, date) => this.t("employees")
      .filter((e) => effBoard(e, date) === board && (!e.added_on || e.added_on <= date) && onRoster(e, date))
      .map((r) => {
        const rows = this.t("assignments").filter((x) => x.employee_id === r.id && x.plan_date === date);
        const half = (k) => rows.find((x) => x.part === k) || null;
        const card = half("am") || half("pm")
          ? { kind: "split", date, contract: r.contract, parts: ["am", "pm"].map((k) => ({ ...partCard(r, half(k), date), part: k })) }
          : partCard(r, rows.find((x) => !x.part || x.part === "day") || null, date);
        // a non-working day: nothing on the plan is a day off, not Standby
        if (card.kind === "none" && dayOff(board, date)) card.kind = "off";
        return { employee_id: r.id, card };
      });
    const majorOf = (c) => (c.kind === "split" ? ["split", c.parts.map(majorOf)] : [c.kind, c.zone, c.number, c.host, c.shift, c.start, c.end, c.leader, c.ppe]);
    const major = (c) => JSON.stringify(c ? majorOf(c) : null);
    const was = (c) => (!c ? null : c.kind === "split" ? { kind: "split", parts: c.parts.map((p) => ({ ...was(p), part: p.part })) }
      : { kind: c.kind, zone: c.zone || null, host: c.host || null, number: c.number || null, shift: c.shift || null, start: c.start || null, end: c.end || null });
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const cannot = (empId, board) => {
      const e = this.t("employees").find((x) => x.id === empId);
      if (!e) return "";
      if (!(e.trigo_id || "").trim() && !(e.phone || "").trim()) return "no_id";
      if (e.board_id !== board && !boardOf(e.board_id).crew_link) return "other_board";
      return "";
    };
    const sends = (board, date) => this.t("crew_sends").filter((s) => s.board_id === board && s.plan_date === date).sort((a, b) => a.seq - b.seq);
    const view = (emp, sendId, kind) => this.t("crew_views").find((v) => v.employee_id === emp && v.send_id === sendId && v.kind === kind) || null;
    const phones = (emp) => this.t("crew_phones").filter((p) => {
      const pin = pinOf(p.board_id);
      return p.employee_id === emp && !p.cleared_at && pin && pin.epoch === p.epoch && minutesAgo(p.last_used_at, sessionMin());
    }).length;
    const needEdit = (u, what) => { if (!this._can(u, "board", "edit")) throw err("42501", what + " needs Edit on the Board."); };
    const active = (u) => { const p = u && this.t("profiles").find((x) => x.id === u.id); return !!p && p.status === "active"; };

    this.rpcs.crew_sign_in = (a) => {
      const id = normId(a.p_ident);
      const dkey = "d:" + (a.p_device || "none"), ikey = "i:" + (id || a.p_ident);
      const triesD = setting("crew_tries_browser", 5, 1, 20), triesI = setting("crew_tries_id", 10, 1, 50), lockMin = setting("crew_lock_minutes", 15, 1, 240);
      const recent = (k) => this.t("crew_attempts").filter((x) => x.key === k && minutesAgo(x.at, lockMin));
      const d = recent(dkey), i = recent(ikey);
      if (d.length >= triesD || i.length >= triesI) {
        const last = [...(d.length >= triesD ? d : []), ...(i.length >= triesI ? i : [])].map((x) => x.at).sort().pop();
        return { error: "locked", until: new Date(new Date(last).getTime() + lockMin * 60e3).toISOString() };
      }
      let emp = null;
      if (id && id[0] === "T") emp = this.t("employees").find((e) => (e.trigo_id || "").toUpperCase() === id) || null;
      else if (id) { const hits = this.t("employees").filter((e) => normId(e.phone) === id && onRoster(e, today())); emp = hits.length === 1 ? hits[0] : null; }
      if (emp && !onRoster(emp, today())) emp = null;
      const pin = emp && pinOf(emp.board_id);
      if (!emp || !pin || pin.pin !== String(a.p_pin || "").trim()) {
        this._insertRow("crew_attempts", { key: dkey, at: this.now() }, null);
        this._insertRow("crew_attempts", { key: ikey, at: this.now() }, null);
        return { error: "nomatch", left: Math.max(0, triesD - recent(dkey).length) };
      }
      if (!boardOf(emp.board_id).crew_link) return { error: "off" };
      const was = owner(a.p_token);
      if (was && was !== emp.id) {
        const o = this.t("employees").find((e) => e.id === was);
        const last = this.t("crew_cards").filter((c) => c.employee_id === was && c.card.engineer).map((c) => c.card.engineer).pop() || null;
        return { error: "taken", name_th: o.name_th, name_en: nameEn(o), engineer: last };
      }
      this.tables.crew_attempts = this.t("crew_attempts").filter((x) => x.key !== dkey);
      for (const p of this.t("crew_phones")) if (a.p_token && p.token_hash === hash(a.p_token) && !p.cleared_at) p.cleared_at = this.now();
      const token = (uuid() + uuid()).replace(/-/g, "");
      this._insertRow("crew_phones", { token_hash: hash(token), employee_id: emp.id, board_id: emp.board_id, epoch: pin.epoch, created_at: this.now(), last_used_at: this.now(), cleared_at: null }, null);
      return { token, name_th: emp.name_th, name_en: nameEn(emp) };
    };

    this.rpcs.crew_cards_for = (a) => {
      const emp = owner(a.p_token);
      if (!emp) {
        const p = this.t("crew_phones").find((x) => x.token_hash === hash(a.p_token) && !x.cleared_at);
        const pin = p && pinOf(p.board_id);
        return { error: p && pin && p.epoch < pin.epoch ? "pinchanged" : "signedout" };
      }
      for (const p of this.t("crew_phones")) if (p.token_hash === hash(a.p_token)) p.last_used_at = this.now();
      const e = this.t("employees").find((x) => x.id === emp);
      if (!boardOf(e.board_id).crew_link) return { error: "off" };
      const from = addDays(today(), -1);
      // each board's latest send of a day that ever had a card for the person, its card if it still has one
      // (migration-2026-12-19: someone moved or lent away stops seeing the old board's card once it sends again)
      const days = new Set(this.t("crew_sends").filter((s) => s.plan_date >= from && this.t("crew_cards").some((c) => c.send_id === s.id && c.employee_id === emp))
        .map((s) => s.board_id + "|" + s.plan_date));
      const latest = new Map();
      for (const s of this.t("crew_sends")) {
        const k = s.board_id + "|" + s.plan_date;
        if (!days.has(k)) continue;
        if (!latest.has(k) || latest.get(k).seq < s.seq) latest.set(k, s);
      }
      const cards = [];
      for (const s of [...latest.values()].sort((x, y) => (x.plan_date < y.plan_date ? -1 : 1))) {
        const c = this.t("crew_cards").find((x) => x.send_id === s.id && x.employee_id === emp);
        if (!c) continue;
        if (!s.withdrawn_at && c && !view(emp, s.id, "open")) this._insertRow("crew_views", { employee_id: emp, send_id: s.id, kind: "open", at: this.now() }, null);
        const conf = view(emp, s.id, "confirm");
        cards.push({ send_id: s.id, date: s.plan_date, seq: s.seq, sent_at: s.sent_at, withdrawn: !!s.withdrawn_at,
          card: s.withdrawn_at ? null : clone(c.card), change: s.withdrawn_at ? null : c.change, was: s.withdrawn_at ? null : c.was,
          changed_at: c && c.change ? s.sent_at : null, confirmed_at: conf ? conf.at : null });
      }
      const onBoard = effBoard(e, addDays(today(), 1));
      let next = addDays(today(), 1);
      for (let i = 0; i < 60 && dayOff(effBoard(e, next), next); i++) next = addDays(next, 1);
      return { person: { name_th: e.name_th, name_en: nameEn(e), trigo_id: e.trigo_id || null, contract: e.contract },
        board: boardOf(onBoard).name || null, today: today(), next_day: next, reminder: String(boardOf(onBoard).crew_reminder || "17:00").slice(0, 5), cards };
    };

    this.rpcs.crew_confirm = (a) => {
      const emp = owner(a.p_token);
      if (!emp) return { error: "signedout" };
      if (!this.t("crew_cards").some((c) => c.send_id === a.p_send_id && c.employee_id === emp && c.change === "major")) return { error: "nothing" };
      if (!view(emp, a.p_send_id, "confirm")) this._insertRow("crew_views", { employee_id: emp, send_id: a.p_send_id, kind: "confirm", at: this.now() }, null);
      return { ok: true, at: view(emp, a.p_send_id, "confirm").at };
    };

    this.rpcs.crew_status = (a, u) => {
      if (!active(u)) return null;
      const all = sends(a.p_board, a.p_date);
      const pinSet = !!pinOf(a.p_board);
      const off = dayOff(a.p_board, a.p_date);   // day_off (migration-2026-12-18)
      if (!all.length) return { sent: false, pin_set: pinSet, day_off: off };
      const last = all[all.length - 1];
      const people = this.t("crew_cards").filter((c) => c.send_id === last.id).map((c) => {
        const opened = this.t("crew_views").filter((v) => v.employee_id === c.employee_id && v.kind === "open" && all.some((s) => s.id === v.send_id)).map((v) => v.at).sort()[0] || null;
        const mc = [...all].reverse().map((s) => ({ s, cc: this.t("crew_cards").find((x) => x.send_id === s.id && x.employee_id === c.employee_id && x.change === "major") })).find((x) => x.cc);
        const conf = mc ? view(c.employee_id, mc.s.id, "confirm") : null;
        return { employee_id: c.employee_id, kind: c.card.kind, shift: c.card.shift || null, start: c.card.start || null, host: c.card.host || null,
          cannot: cannot(c.employee_id, a.p_board), opened_at: opened,
          change_send: mc ? mc.s.id : null, change_at: mc ? mc.s.sent_at : null, was: mc ? mc.cc.was : null, confirmed_at: conf ? conf.at : null,
          phones: phones(c.employee_id) };
      });
      const sendsList = all.map((s) => { const cs = this.t("crew_cards").filter((c) => c.send_id === s.id);
        return { seq: s.seq, sent_at: s.sent_at, sent_by: s.sent_by, withdrawn_at: s.withdrawn_at || null, people: cs.filter((c) => c.card.kind !== "off").length,
          major: cs.filter((c) => c.change === "major").length, minor: cs.filter((c) => c.change === "minor").length }; });
      return { sent: true, pin_set: pinSet, day_off: off, seq: last.seq, send_id: last.id, sent_at: last.sent_at, sent_by: last.sent_by, first_sent_at: all[0].sent_at,
        withdrawn: !!last.withdrawn_at, sends: sendsList, people };
    };

    this.rpcs.crew_preview = (a, u) => {
      needEdit(u, "Sending to the crew");
      const all = sends(a.p_board, a.p_date);
      const last = all[all.length - 1] || null;
      const now = build(a.p_board, a.p_date);
      const old = new Map(last ? this.t("crew_cards").filter((c) => c.send_id === last.id).map((c) => [c.employee_id, c.card]) : []);
      const count = (k) => now.filter((n) => n.card.kind === k).length;
      return { last_seq: last ? last.seq : null, last_sent_at: last ? last.sent_at : null, withdrawn: !!(last && last.withdrawn_at), pin_set: !!pinOf(a.p_board),
        counts: { total: now.length - count("off"), mission: count("mission") + count("split"), leave: count("leave"), none: count("none"), off: count("off") },
        cannot: now.filter((n) => n.card.kind !== "off").map((n) => ({ employee_id: n.employee_id, why: cannot(n.employee_id, a.p_board) })).filter((x) => x.why),
        changes: !last ? [] : now.filter((n) => !same(old.get(n.employee_id) || null, n.card)).map((n) => {
          const o = old.get(n.employee_id) || null;
          const op = this.t("crew_views").filter((v) => v.employee_id === n.employee_id && v.send_id === last.id && v.kind === "open").map((v) => v.at).sort()[0] || null;
          return { employee_id: n.employee_id, change: !o || major(o) !== major(n.card) ? "major" : "minor", was: was(o), now: was(n.card), opened_at: op };
        }).concat([...old.entries()].filter(([id, card]) => card.kind !== "off" && !now.some((n) => n.employee_id === id)).map(([id, card]) => ({   // left the board's day (migration-2026-12-19)
          employee_id: id, change: "major", was: was(card), now: null,
          opened_at: this.t("crew_views").filter((v) => v.employee_id === id && v.send_id === last.id && v.kind === "open").map((v) => v.at).sort()[0] || null }))) };
    };

    this.rpcs.crew_send = (a, u) => {
      needEdit(u, "Sending to the crew");
      if (!boardOf(a.p_board).crew_link) throw err("22023", "The crew link is off for this board (Settings -> Boards).");
      if (!pinOf(a.p_board)) throw err("22023", "Set the board PIN before sending.");
      if (a.p_date < today()) throw err("22023", "A past day cannot be sent to the crew.");
      const all = sends(a.p_board, a.p_date);
      const prev = all[all.length - 1] || null;
      const s = this._insertRow("crew_sends", { id: uuid(), board_id: a.p_board, plan_date: a.p_date, seq: (prev ? prev.seq : 0) + 1, sent_at: this.now(), sent_by: email(u), withdrawn_at: null, withdrawn_by: null }, null);
      let maj = 0, min = 0;
      for (const n of build(a.p_board, a.p_date)) {
        const o = prev ? (this.t("crew_cards").find((c) => c.send_id === prev.id && c.employee_id === n.employee_id) || {}).card || null : null;
        let change = null;
        if (prev && !same(o, n.card)) change = !o || major(o) !== major(n.card) ? "major" : "minor";
        if (change === "major") maj++; else if (change === "minor") min++;
        this._insertRow("crew_cards", { send_id: s.id, employee_id: n.employee_id, card: n.card, change, was: change ? was(o) : null }, null);
      }
      return { send_id: s.id, seq: s.seq, major: maj, minor: min };
    };

    this.rpcs.crew_withdraw = (a, u) => {
      needEdit(u, "Withdrawing");
      const all = sends(a.p_board, a.p_date);
      const last = all[all.length - 1];
      if (last && !last.withdrawn_at) { const prev = clone(last); last.withdrawn_at = this.now(); last.withdrawn_by = email(u); this._emit("crew_sends", "UPDATE", last, prev); }
      return null;
    };
    this.rpcs.crew_pin = (a, u) => { needEdit(u, "Showing the PIN"); const p = pinOf(a.p_board); return p ? p.pin : null; };
    this.rpcs.crew_set_pin = (a, u) => {
      needEdit(u, "Changing the PIN");
      if (!/^\d{4}$/.test(a.p_pin || "")) throw err("22023", "The PIN is 4 digits.");
      if (["0000", "1234"].includes(a.p_pin)) throw err("22023", "That PIN is too easy to guess.");
      const p = pinOf(a.p_board);
      if (p && p.pin === a.p_pin) throw err("22023", "That is the current PIN.");
      if (p) Object.assign(p, { pin: a.p_pin, changed_at: this.now(), changed_by: email(u), epoch: p.epoch + (a.p_signout ? 1 : 0) });
      else this._insertRow("crew_board_pins", { board_id: a.p_board, pin: a.p_pin, epoch: 1, changed_at: this.now(), changed_by: email(u) }, null);
      return null;
    };
    this.rpcs.crew_clear_phone = (a, u) => {
      if (!this._can(u, "board", "edit") && !this._can(u, "emplist", "edit")) throw err("42501", "Clearing a phone needs Edit on the Board or on Manpower.");
      let n = 0;
      for (const p of this.t("crew_phones")) if (p.employee_id === a.p_employee && !p.cleared_at) { p.cleared_at = this.now(); n++; }
      return n;
    };
    this.rpcs.crew_person = (a, u) => {
      if (!active(u)) return null;
      const mine = this.t("crew_phones").filter((p) => p.employee_id === a.p_employee && !p.cleared_at);
      const opens = this.t("crew_views").filter((v) => v.employee_id === a.p_employee && v.kind === "open").sort((x, y) => (x.at < y.at ? 1 : -1));
      const confs = this.t("crew_views").filter((v) => v.employee_id === a.p_employee && v.kind === "confirm").sort((x, y) => (x.at < y.at ? 1 : -1));
      const s = opens[0] && this.t("crew_sends").find((x) => x.id === opens[0].send_id);
      return { phones: phones(a.p_employee), first_set_up: mine.map((p) => p.created_at).sort()[0] || null,
        last_open: opens[0] ? { at: opens[0].at, date: s ? s.plan_date : null } : null, last_confirm: confs[0] ? confs[0].at : null };
    };

    /* ---------- crew notes (migration-2026-12-14): who a note reaches on a day, worked out from the plan as it is ---------- */
    const WIDE = ["board", "area", "position", "contract"];
    const notePeople = (n, day) => {
      if (!n || day < n.date_from || day > n.date_to) return [];
      const live = this.t("employees").filter((e) => (!e.added_on || e.added_on <= day) && onRoster(e, day));
      if (n.audience === "people") return live.filter((e) => (n.people || []).includes(e.id)).map((e) => e.id);
      const rows = (e) => this.t("assignments").filter((x) => x.employee_id === e.id && x.plan_date === day);
      const onM = (e, test) => rows(e).some((x) => { const m = x.mission_id && this.t("missions").find((y) => y.id === x.mission_id); return !!m && m.board_id === n.board_id && test(m); });
      return live.filter((e) => effBoard(e, day) === n.board_id).filter((e) => {
        switch (n.audience) {
          case "board": return true;
          case "mission": return onM(e, (m) => String(m.number || "").trim().toUpperCase() === String(n.mission_number || "").trim().toUpperCase());
          case "engineer": return onM(e, (m) => m.engineer_id === n.engineer_id);
          case "leave": return rows(e).some((x) => x.zone);
          case "standby": return !rows(e).length && !dayOff(n.board_id, day);   // nobody is on Standby on a non-working day (migration-2026-12-19)
          case "area": return String(e.area_id || "") === String(n.value || "");
          case "position": return e.position === n.value;
          case "contract": return e.contract === n.value;
          default: return false;
        }
      }).map((e) => e.id);
    };
    const noteRead = (noteId, emp, kind) => this.t("crew_note_reads").find((r) => r.note_id === noteId && r.employee_id === emp && r.kind === kind) || null;
    const noteJson = (n) => {
      const author = this.t("profiles").find((p) => p.id === n.author_id) || null;
      const en = n.engineer_id && this.t("engineers").find((x) => x.id === n.engineer_id);
      const enProf = en && en.profile_id && this.t("profiles").find((p) => p.id === en.profile_id);
      const authorEng = author && this.t("engineers").find((x) => x.profile_id === author.id);
      const area = n.audience === "area" && this.t("service_areas").find((x) => String(x.id) === String(n.value));
      return { id: n.id, board_id: n.board_id, date_from: n.date_from, date_to: n.date_to, body: n.body, must_read: !!n.must_read, audience: n.audience,
        mission_number: n.mission_number || null, engineer_id: n.engineer_id || null, value: n.value || null, board: boardOf(n.board_id).name || null,
        engineer: en ? ((enProf && (enProf.display_name || "").trim()) || en.name) : null, area: area ? area.name : null,
        author: author ? { name: (author.display_name || "").trim() || (author.full_name || "").trim() || String(author.email || "").split("@")[0],
          phone: (author.phone || "").trim() || (authorEng && (authorEng.phone || "").trim()) || null } : null,
        created_at: n.created_at, edited_at: n.edited_at || null };
    };
    const myProfile = (u) => (u && this.t("profiles").find((p) => p.id === u.id)) || null;
    this.rpcs.crew_notes_for = (a) => {
      const emp = owner(a.p_token);
      if (!emp) return { error: "signedout" };
      const e = this.t("employees").find((x) => x.id === emp);
      if (!boardOf(e.board_id).crew_link) return { error: "off" };
      const t0 = today(), last = addDays(t0, 14);
      const out = [];
      for (const n of this.t("crew_notes")) {
        if (n.withdrawn_at || n.date_to < t0 || n.date_from > last) continue;
        const days = [];
        for (let d = n.date_from < t0 ? t0 : n.date_from; d <= n.date_to; d = addDays(d, 1)) if (notePeople(n, d).includes(emp)) days.push(d);
        if (!days.length) continue;
        if (!noteRead(n.id, emp, "open")) this._insertRow("crew_note_reads", { note_id: n.id, employee_id: emp, kind: "open", at: this.now() }, null);
        const c = noteRead(n.id, emp, "confirm");
        out.push(Object.assign(noteJson(n), { days, confirmed_at: c ? c.at : null }));
      }
      out.sort((x, y) => (x.must_read !== y.must_read ? (x.must_read ? -1 : 1) : (x.created_at < y.created_at ? 1 : -1)));
      return { notes: out, today: t0 };
    };
    this.rpcs.crew_note_confirm = (a) => {
      const emp = owner(a.p_token);
      if (!emp) return { error: "signedout" };
      const n = this.t("crew_notes").find((x) => x.id === a.p_note && !x.withdrawn_at && x.must_read);
      let reaches = false;
      if (n) for (let d = n.date_from < today() ? today() : n.date_from; d <= n.date_to && !reaches; d = addDays(d, 1)) reaches = notePeople(n, d).includes(emp);
      if (!reaches) return { error: "nothing" };
      if (!noteRead(n.id, emp, "confirm")) this._insertRow("crew_note_reads", { note_id: n.id, employee_id: emp, kind: "confirm", at: this.now() }, null);
      return { ok: true, at: noteRead(n.id, emp, "confirm").at };
    };
    this.rpcs.crew_note_save = (a, u) => {
      if (!this._can(u, "board", "edit")) throw err("42501", "Writing a crew note needs Edit on the Board.");
      const wide = this._can(u, "crewnotewide", "edit");
      if (WIDE.includes(a.p_audience) && !wide) throw err("42501", "Your role cannot write a crew note to that group. Ask a Manager or an Admin.");
      const body = String(a.p_body || "").trim();
      if (!body) throw err("22023", "Write the note first.");
      if ([...body].length > 300) throw err("22023", "A crew note is at most 300 characters.");
      if (!a.p_from || !a.p_to || a.p_to < a.p_from) throw err("22023", "Check the note's dates.");
      if (addDays(a.p_from, 13) < a.p_to) throw err("22023", "A crew note runs for 14 days at most.");
      if (a.p_to < today()) throw err("22023", "That note's last day has passed.");
      const ok = { people: () => (a.p_people || []).length > 0, mission: () => String(a.p_mission || "").trim() !== "", engineer: () => !!a.p_engineer,
        area: () => !!a.p_value, position: () => ["inspector", "senior_inspector", "technician", "team_leader", "assistant_site_engineer"].includes(a.p_value),
        contract: () => ["permanent", "oncall"].includes(a.p_value) }[a.p_audience];
      if (!["people", "mission", "engineer", "leave", "standby", "board", "area", "position", "contract"].includes(a.p_audience) || (ok && !ok()))
        throw err("23514", 'new row for relation "crew_notes" violates check constraint');
      const me = myProfile(u);
      const fields = { date_from: a.p_from, date_to: a.p_to, body, must_read: !!a.p_must, audience: a.p_audience,
        people: a.p_audience === "people" ? [...a.p_people] : null, mission_number: a.p_audience === "mission" ? String(a.p_mission).trim().toUpperCase() : null,
        engineer_id: a.p_audience === "engineer" ? a.p_engineer : null, value: ["area", "position", "contract"].includes(a.p_audience) ? String(a.p_value) : null };
      // old notes go: 90 days after their last day, with who read them
      const gone = new Set(this.t("crew_notes").filter((n) => n.date_to < addDays(today(), -90)).map((n) => n.id));
      if (gone.size) { this.tables.crew_notes = this.t("crew_notes").filter((n) => !gone.has(n.id)); this.tables.crew_note_reads = this.t("crew_note_reads").filter((r) => !gone.has(r.note_id)); }
      if (!a.p_id) {
        return this._insertRow("crew_notes", Object.assign({ id: uuid(), board_id: a.p_board }, fields,
          { author_id: me ? me.id : null, created_by: email(u), created_at: this.now(), edited_at: null, withdrawn_at: null, withdrawn_by: null }), null).id;
      }
      const old = this.t("crew_notes").find((n) => n.id === a.p_id);
      if (!old || old.withdrawn_at) throw err("P0002", "That note has been withdrawn.");
      if (old.author_id !== (me && me.id) && !wide) throw err("42501", "Only the person who wrote a crew note, a Manager or an Admin can change it.");
      if (WIDE.includes(old.audience) && !wide) throw err("42501", "Your role cannot write a crew note to that group. Ask a Manager or an Admin.");
      const prev = clone(old);
      const changed = body !== old.body || !!a.p_must !== !!old.must_read;
      if (a.p_must && (body !== old.body || !old.must_read)) this.tables.crew_note_reads = this.t("crew_note_reads").filter((r) => !(r.note_id === old.id && r.kind === "confirm"));
      Object.assign(old, fields, { edited_at: changed ? this.now() : old.edited_at || null });
      this._emit("crew_notes", "UPDATE", old, prev);
      return old.id;
    };
    this.rpcs.crew_note_withdraw = (a, u) => {
      const n = this.t("crew_notes").find((x) => x.id === a.p_id);
      if (!n) return null;
      const me = myProfile(u);
      if (!this._can(u, "board", "edit") || (n.author_id !== (me && me.id) && !this._can(u, "crewnotewide", "edit")))
        throw err("42501", "Only the person who wrote a crew note, a Manager or an Admin can withdraw it.");
      if (!n.withdrawn_at) { const prev = clone(n); n.withdrawn_at = this.now(); n.withdrawn_by = email(u); this._emit("crew_notes", "UPDATE", n, prev); }
      return null;
    };
    this.rpcs.crew_notes_status = (a, u) => {
      if (!active(u)) return null;
      const me = myProfile(u), wide = this._can(u, "crewnotewide", "edit"), edit = this._can(u, "board", "edit");
      return this.t("crew_notes").filter((n) => n.board_id === a.p_board && n.date_from <= a.p_date && a.p_date <= n.date_to && !n.withdrawn_at)
        .sort((x, y) => (x.created_at < y.created_at ? -1 : 1))
        .map((n) => Object.assign(noteJson(n), {
          mine: !!me && n.author_id === me.id, people_ids: n.people ? [...n.people] : [],
          can_edit: edit && (n.author_id === (me && me.id) || wide) && (wide || !WIDE.includes(n.audience)),
          people: notePeople(n, a.p_date).sort().map((id) => { const o = noteRead(n.id, id, "open"), c = noteRead(n.id, id, "confirm");
            return { employee_id: id, opened_at: o ? o.at : null, confirmed_at: c ? c.at : null }; }) }));
    };
  }
}

if (typeof module !== "undefined" && module.exports) module.exports = { FakeDb };
else root.FakeDb = FakeDb;

})(typeof window !== "undefined" ? window : globalThis);
