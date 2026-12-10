/* Cloud data layer — Supabase backend (replaces the old localStorage `store`).
   Exposes the same shape app.js already expects: cloud.data.{areas,engineers,employees,boards,plans,activeBoardId}
   Reads are synchronous from an in-memory cache; writes go to Supabase and the cache is
   refreshed afterwards (both from our own write and from other users via Realtime). */

"use strict";

const sb = window.supabase.createClient(window.SUPABASE_CONFIG.url, window.SUPABASE_CONFIG.anonKey);

/* zone keys shared with app.js (loaded after this script) */
const ONCALL_TERMS_MIGRATION = "On-call terms (Daily / Monthly) need a one-time database update (migration-2026-11-27-oncall-terms.sql) before they can be saved.";
const ZONES = ["annual", "sick", "business", "unpaid", "exchange"]; // "standby" is computed (permanent + unassigned), not a manual zone

function todayStrISO() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function addDaysISO(iso, n) {
  const d = new Date(iso + "T00:00:00");
  d.setDate(d.getDate() + n);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
const hhmm = (t) => (t || "08:00:00").slice(0, 5);
const dowOf = (iso) => new Date(iso + "T00:00:00").getDay();
const boardWeekendDays = (boardId) => {
  const b = cloud.data.boards.find((x) => x.id === boardId);
  return (b && b.weekendDays && b.weekendDays.length !== undefined) ? b.weekendDays : [0, 6];
};
/* is this date a weekend by the board's configured weekend days (ignores overrides) */
const isWeekendDate = (iso, boardId = cloud.data.activeBoardId) =>
  boardWeekendDays(boardId).includes(dowOf(iso));
/* a per-date override, if any, for this board */
const findOverride = (iso, boardId = cloud.data.activeBoardId) =>
  cloud.data.overrides.find((o) => o.date === iso && o.boardId === boardId);
const hasOverride = (iso, boardId = cloud.data.activeBoardId) => !!findOverride(iso, boardId);
/* final answer: is this a non-working day (weekend/holiday) for this board?
   an override wins over the board's default weekend config */
const isNonWorkingDate = (iso, boardId = cloud.data.activeBoardId) => {
  const o = findOverride(iso, boardId);
  return o ? !o.isWorking : isWeekendDate(iso, boardId);
};
const emptyZones = () => Object.fromEntries(ZONES.map((z) => [z, []]));

/* PostgREST caps an unbounded .select() at the project's default row limit
   (1000, typically) — silently, with NO error, just a truncated result. Any
   query whose row count scales with headcount × days (utilization trend,
   host coverage) can exceed that once the org/history is big enough, and
   only the wider ranges (14D/30D vs. 7D) tend to cross the line — which
   looks exactly like "the value for the same day changes with the range"
   even though every date's own bucket is computed correctly from whatever
   rows actually came back. `buildQuery` is called fresh per page since a
   query builder can't be re-run once it's fired. */
const FETCH_PAGE_SIZE = 1000;
async function fetchAllPages(buildQuery) {
  let all = [];
  let from = 0;
  for (;;) {
    const { data, error } = await buildQuery().range(from, from + FETCH_PAGE_SIZE - 1);
    if (error) throw error;
    all = all.concat(data || []);
    if (!data || data.length < FETCH_PAGE_SIZE) return all;
    from += FETCH_PAGE_SIZE;
  }
}

/* The job details are lists of small records kept as jsonb. Whatever comes back (or goes in) is tidied the same way:
   only the known keys, trimmed text, and nothing for a row that is empty. */
const _t = (v) => String(v == null ? "" : v).trim();
function cleanParts(v) {
  return (Array.isArray(v) ? v : []).map((p) => ({ no: _t(p && p.no), name: _t(p && p.name), note: _t(p && p.note) })).filter((p) => p.no || p.name || p.note);
}
function cleanContacts(v) {
  return (Array.isArray(v) ? v : []).map((c) => ({ name: _t(c && c.name), email: _t(c && c.email) })).filter((c) => c.name || c.email);
}
function cleanStrings(v) {
  return [...new Set((Array.isArray(v) ? v : []).map(_t).filter(Boolean))];
}
/* a rate line: what it is for, an amount, a currency and the unit it is counted in (per hour, per piece ...) */
const RATE_UNITS = ["hour", "day", "piece", "month", "fixed"];
const RATE_CURRENCIES = ["THB", "USD", "EUR", "CNY", "RMB"];
function cleanRates(v) {
  return (Array.isArray(v) ? v : []).map((r) => {
    const raw = _t(r && r.amount).replace(/,/g, "");
    const n = Number(raw);
    return {
      label: _t(r && r.label), amount: raw !== "" && Number.isFinite(n) && n >= 0 ? n : raw,
      currency: _t(r && r.currency).toUpperCase(), unit: _t(r && r.unit).toLowerCase(),
    };
  }).filter((r) => r.label || r.amount !== "");
}
/* a pace is pieces per hour, or the word N/A; `for` says which part (empty = the whole job) */
function cleanPace(v) {
  return (Array.isArray(v) ? v : []).map((p) => {
    const raw = _t(p && p.pace);
    const n = Number(raw.replace(/,/g, ""));
    const pace = /^n\/?a$/i.test(raw) ? "N/A" : raw !== "" && Number.isFinite(n) && n >= 0 ? n : raw;
    return { for: _t(p && p.for), pace };
  }).filter((p) => p.for || p.pace !== "");
}

/* What each optional feature needs in the database: tables, and "table.column" for a column a
   later migration added. A feature is on when all of its names are there (cloud._loadFeatures). */
const FEATURE_NEEDS = {
  // the day stamps behind "carried from" and the stale banner
  stamps: ["plan_day_stamps"],
  // forward planning (migration-2026-09-24)
  forecast: ["forecast_missions", "forecast_assignments", "forecast_hold_events"],
  capacity: ["capacity_demand"],
  // the merge review's decision log and alerts (migration-2026-09-29): without it, Review & merge still works, it just can't tell anyone
  mergeLog: ["forecast_missions", "forecast_assignments", "forecast_hold_events", "plan_day_stamps", "forecast_merge_decisions"],
  // lending people to another board (migration-2026-10-20)
  loans: ["employee_loans"],
  // highlighting a mission (migration-2026-10-28)
  highlight: ["missions.highlight"],
  // the head of a mission's crew (migration-2026-11-16)
  lead: ["missions.lead_employee_id"],
  // why someone left the roster (migration-2026-11-04): the Resigned choice needs the column
  exitReason: ["employees.exit_reason"],
  // the Missions tab: the register, its number history and the Site Admin role (migration-2026-11-09)
  missions: ["mission_register", "mission_number_history"],
  // a mission at several hosts (migration-2026-11-19): the hosts list on the register, the "Confirm host" flag on a day's
  // card, and the day's key with the host in it (one mission at two hosts on one day = two cards)
  missionHosts: ["mission_register", "mission_number_history", "mission_register.hosts", "missions.host_unconfirmed"],
  // the job details of a mission, the Mission lists and the host contacts (migration-2026-12-09)
  missionDetails: ["mission_register", "mission_register.customer_code", "mission_register.wi_status", "mission_lists", "hosts.contacts"],
  // the admin and invoicing details of a mission: the rates and the notes are kept apart, for the roles that may see money,
  // and the management fee and transport in a table of their own with a right of its own (migration-2026-12-10)
  missionAdmin: ["mission_register", "mission_register.invoicing_type", "mission_rates", "mission_fees", "mission_notes"],
  missionSuffix: ["mission_register", "mission_suffixes", "mission_suffixes.suffix"],
  // the fields an Engineer must fill in when opening a new mission, chosen in Settings (migration-2026-12-12)
  missionRequired: ["mission_required_fields"],
  // the sites a mission number may start with, made in Settings -> Sites (migration-2026-12-14)
  sites: ["sites"],
  // a person's saved views of the Missions tab (migration-2026-12-16)
  missionViews: ["mission_register", "mission_views"],
  // views shared with everybody who has the Missions tab, the "Share mission views" right and the starter views (migration-2026-12-17)
  missionViewShare: ["mission_register", "mission_views", "mission_views.visibility"],
  // shared settings, e.g. the days that make someone experienced at a host (migration-2026-11-09b)
  appSettings: ["app_settings"],
  // the "my part is planned" ticks on a board's day (migration-2026-11-12)
  ready: ["plan_day_ready"],
  // the crew mission link (migration-2026-12-02b): Send to crew and the four steps on the board
  crew: ["crew_sends", "boards.crew_link"],
  // split days (migration-2026-12-13): a morning and an afternoon on a date, each a mission or a leave
  splitDay: ["assignments.part", "deployment_history.part"],
  // crew notes (migration-2026-12-14): a note from an engineer that shows on the crew's own phone
  crewNotes: ["crew_sends", "boards.crew_link", "crew_notes", "crew_note_reads"],
};

/* A person's day, as setAssignment takes it and currentAssignmentOf gives it:
     null                      nothing (Standby, or off on a holiday)
     { missionId } | { zone }  the whole day
     { split: { am, pm, amStart, amEnd, pmStart, pmEnd } }
                               a split day: am and pm are each { missionId } | { zone } | null (that half free);
                               the times are "HH:MM" or null (the default hours, SPLIT_AT)
   normalizeDay folds a split whose halves are the same, or both empty, back into the plain shape. */
const SPLIT_AT = { amEnd: "12:00", pmStart: "13:00" };
function samePlace(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (a.missionId || null) === (b.missionId || null) && (a.zone || null) === (b.zone || null);
}
function normalizeDay(day) {
  if (!day || !day.split) return day && (day.missionId || day.zone) ? day : null;
  const { am, pm } = day.split;
  if (!am && !pm) return null;
  if (samePlace(am, pm)) return am.missionId ? { missionId: am.missionId } : { zone: am.zone };
  return day;
}
/* the hours of a half on a mission: its own, else the mission's start to 12:00 (morning) or 13:00 to its end */
function halfHours(part, mission, start, end) {
  const ms = (mission && mission.startTime) || "08:00", me = (mission && mission.endTime) || "17:00";
  if (part === "am") return [start || ms, end || (me < SPLIT_AT.amEnd ? me : SPLIT_AT.amEnd)];
  return [start || (ms > SPLIT_AT.pmStart ? ms : SPLIT_AT.pmStart), end || me];
}

/* the settings app_settings holds (migration-2026-11-09b): the key, where it lands in data.settings, and the
   whole numbers it may take (the database's check constraint says the same) */
const APP_SETTINGS = {
  host_experienced_days: { prop: "hostExperiencedDays", min: 1, max: 365, label: "Days" },
  host_at_risk_max:      { prop: "hostAtRiskMax",       min: 0, max: 99,  label: "The number of people" },
  // the mission number's site code length (Settings -> Mission numbers, migration-2026-11-11)
  mission_prefix_length: { prop: "missionPrefixLength", min: 2, max: 10,  label: "Shortest site code" },
  // the crew link (Settings -> Crew link, migration-2026-12-02b): the try limit, how long a phone stays signed in,
  // and what an on-call person's card shows (1 shown, 0 left out). The crew_* functions read the same keys.
  crew_tries_browser: { prop: "crewTriesBrowser", min: 1, max: 20,  label: "Wrong tries from one browser" },
  crew_tries_id:      { prop: "crewTriesId",      min: 1, max: 50,  label: "Wrong tries for one ID" },
  crew_lock_minutes:  { prop: "crewLockMinutes",  min: 1, max: 240, label: "Minutes locked" },
  crew_session_days:  { prop: "crewSessionDays",  min: 1, max: 365, label: "Days a phone stays signed in" },
  crew_oc_customer:   { prop: "crewOcCustomer",   min: 0, max: 1,   label: "Customer on on-call cards" },
  crew_oc_crew:       { prop: "crewOcCrew",       min: 0, max: 1,   label: "Crew names on on-call cards" },
  crew_oc_number:     { prop: "crewOcNumber",     min: 0, max: 1,   label: "Mission number on on-call cards" },
  crew_oc_remark:     { prop: "crewOcRemark",     min: 0, max: 1,   label: "Remark on on-call cards" },
};

/* what a refused write to mission_views says, in words (the database's own text for the rest) */
function missionViewError(error, name) {
  const m = (error && error.message) || "";
  if (error && error.code === "23505" && /owner_name/.test(m)) return `You already have a view called "${name}". Pick another name.`;
  if (error && error.code === "23505" && /shared_name/.test(m)) return `A shared view is already called "${name}". Pick another name.`;
  if (error && error.code === "23514") return "A view's name is 1 to 60 characters.";
  if (error && error.code === "42501") return "Your role cannot save or share this view.";
  return m || "The view could not be saved.";
}
/* what a refused write to the sites table says, in words (the database's own text for the rest) */
function siteError(error, code) {
  const m = String((error && error.message) || "");
  if (error && error.code === "23505") return `${String(code || "").trim().toUpperCase()} is already a site.`;
  if (error && error.code === "23514" && /sites_code_check/.test(m)) return "A site code is 2 to 10 capital letters or digits, starting with a letter.";
  if (error && error.code === "42501") return "Your role cannot change the sites.";
  return m || "The site could not be saved.";
}
/* the fields the Settings -> Required fields list can make required when an Engineer opens a new mission. The names are the
   app's own and are what mission_required_fields.field stores; app.js says where each one is on the form. */
const REQUIRED_FIELD_KEYS = ["ppe", "remark", "customerCode", "prescriber", "customerContacts", "description", "partNumber", "partName",
  "system", "subSystem", "missionType", "operation", "breakpoint", "agreedPace", "wishedPace"];

const cloud = {
  data: { areas: [], engineers: [], employees: [], boards: [], plans: {}, overrides: [], locks: [], hosts: [],
          /* who is signed in, what the roles are, and the role x area matrix.
             `me.legacy` is set when the user-management migration has not been
             run yet — see _loadIdentity. `users` stays null until something
             actually asks for the people list (the Users pane), so a Viewer
             never fetches rows RLS would refuse anyway. */
          me: null, roles: [], perms: {}, users: null,
          /* everyone from Engineer upwards, by display name — what the Engineer
             box on a mission searches. Read through the engineer_directory()
             function rather than the profiles table: RLS shows a browser only
             its own profile row, and this deliberately carries no email or
             account status with it. Empty before migration-2026-09-06. */
          directory: [],
          /* Forward planning (migration-2026-09-24). `features` says which of
             its tables exist on this database — each part of the feature hides
             itself until its migration has been run, rather than erroring.
             `forecast` is the forecast plan cache, kept apart from `plans` so a
             forecast edit never throws away the confirmed plans and vice versa.
             `holdEvents` are the unacknowledged "someone took your hold" rows,
             with `holdMissions` naming the forecast missions they point at. */
          features: { stamps: false, forecast: false, capacity: false, mergeLog: false, loans: false, highlight: false, lead: false, missions: false, missionHosts: false, appSettings: false },
          /* shared settings (migration-2026-11-09b, table app_settings): { hostExperiencedDays, hostAtRiskMax }.
             A setting nobody has changed is absent here, and app.js uses its own default. */
          settings: {},
          /* the Mission register (migration-2026-11-09): one row per board + number + shift
             (see loadMissionRegister), and every new-year number entered */
          register: [],
          numberHistory: [],
          /* the lists behind the job details' dropdowns (migration-2026-12-09, Settings -> Mission lists) */
          missionLists: [],
          /* employee_loans (migration-2026-10-20): [{id, employeeId, toBoardId,
             startDate, endDate, note, createdBy}] — see boardOn below */
          loans: [],
          forecast: {},
          holdEvents: [],
          holdMissions: {},
          capacity: null,
          activeBoardId: null },
  _listeners: [],
  _currentDate: () => todayStrISO(),

  onChange(fn) { this._listeners.push(fn); },
  // optional payload, currently only set by the missions/assignments realtime
  // handlers ({boardId, updatedBy}) — every other caller still calls notify()
  // with nothing, and existing listeners that ignore the argument are unaffected
  notify(payload) { for (const fn of this._listeners) fn(payload); },

  /* ---------- auth ---------- */
  async getSession() {
    const { data } = await sb.auth.getSession();
    return data.session;
  },
  /* same pattern lockDay already used for locked_by — stamp the acting
     user's email into updated_by on every missions/assignments write, so
     the realtime "changed by someone else" toast has something to compare
     against (see _attributionFromPayload) */
  async _currentEmail() {
    const { data: { session } } = await sb.auth.getSession();
    return (session && session.user && session.user.email) || "unknown";
  },
  onAuthChange(fn) { sb.auth.onAuthStateChange((_event, session) => fn(session)); },
  async signIn(email, password) {
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
  },
  async signOut() { await sb.auth.signOut(); },

  /* Self-service sign-up. The @trigo-group.com rule is enforced by a trigger on
     auth.users, not here — this only passes the display name along so the
     admin approving the request sees a name rather than just an address. */
  async requestAccess(email, password, fullName) {
    const { error } = await sb.auth.signUp({
      email: email.trim().toLowerCase(),
      password,
      options: { data: { full_name: (fullName || "").trim() }, emailRedirectTo: window.location.origin },
    });
    if (error) throw error;
  },
  /* There is no "forgot password" here — that needs email, and this deployment
     has none. An admin reissues a password instead (setUserPassword below).
     Changing your own password, though, only needs the session you are already
     signed in with, so it keeps working. */
  async updatePassword(password) {
    const { error } = await sb.auth.updateUser({ password });
    if (error) throw error;
    // If this was an admin-issued password being replaced, the person has now
    // done what the flag was asking for. Best-effort: the password is changed
    // either way, and the flag would only cost them one extra prompt.
    try {
      await sb.rpc("clear_must_change_password");
      if (this.data.me) this.data.me.mustChangePassword = false;
    } catch (e) { /* pre-migration, or offline */ }
  },
  /* Names only — the RPC takes no role or status argument, so this cannot be
     turned into a way to promote yourself. A blank display name is not an
     error: the database fills it back in from the full name, which is how
     somebody resets to the automatic "Somchai.P". Because of that the caller
     cannot know the new value, so the profile is re-read rather than patched
     in place. */
  async updateMyProfile(fullName, displayName, phone) {
    let { error } = await sb.rpc("update_my_profile", {
      p_full_name: fullName,
      p_display_name: displayName == null ? null : displayName,
      p_phone: phone == null ? null : phone,
    });
    // before migration-2026-09-06 the function only took a name. Saving one is
    // still the useful half of this form, so fall back to it rather than
    // failing the whole save on a database that hasn't been updated yet.
    if (error && this._tableMissing(error)) {
      ({ error } = await sb.rpc("update_my_profile", { p_full_name: fullName }));
    }
    if (error) throw error;
    await this._loadIdentity();
    await this._loadDirectory();
  },

  /* ---------- identity: who am I, and what may I do ---------- */
  /* Loads the caller's profile, the role list and the permission matrix in one
     round trip. Before migration-2026-09-04b has been run none of those tables
     exist; rather than break, we fall back to `legacy` — app.js reads that as
     "allow everything", which is exactly how the app behaved before roles
     existed. The fallback is deliberately narrow: only a missing TABLE takes
     it, any other error is thrown. */
  async _loadIdentity() {
    const { data: { session } } = await sb.auth.getSession();
    const user = session && session.user;
    if (!user) { this.data.me = null; this.data.roles = []; this.data.perms = {}; return; }

    const [prof, roles, perms] = await Promise.all([
      sb.from("profiles").select("*").eq("id", user.id).maybeSingle(),
      sb.from("roles").select("*").order("rank"),
      sb.from("role_permissions").select("*"),
    ]);
    const errs = [prof.error, roles.error, perms.error].filter(Boolean);
    if (errs.some((e) => this._tableMissing(e))) {
      this.data.me = { id: user.id, email: user.email, fullName: null, displayName: null, roleKey: null, status: "active", legacy: true };
      this.data.roles = [];
      this.data.perms = {};
      return;
    }
    if (errs.length) throw errs[0];

    this.data.roles = (roles.data || []).map((r) => ({ key: r.key, label: r.label, rank: r.rank, protected: r.protected }));
    this.data.perms = {};
    for (const row of perms.data || []) {
      (this.data.perms[row.role_key] || (this.data.perms[row.role_key] = {}))[row.area] = row.level;
    }
    // No row means the migration ran but this account predates it (or the
    // backfill was skipped). "missing" is its own state so the sign-in screen
    // can say something true rather than showing an empty board.
    this.data.me = prof.data
      ? this._toProfile(prof.data)
      : { id: user.id, email: user.email, fullName: null, displayName: null, roleKey: null, status: "missing" };
  },

  _toProfile(r) {
    return {
      id: r.id, email: r.email, fullName: r.full_name, displayName: r.display_name || null,
      phone: r.phone || "", roleKey: r.role_key, status: r.status,
      requestedAt: r.requested_at, approvedAt: r.approved_at, approvedBy: r.approved_by,
      lastSeenAt: r.last_seen_at, createdAt: r.created_at,
      mustChangePassword: !!r.must_change_password,
    };
  },

  /* Best-effort: a failure here must never stop a sign-in. */
  async touchLastSeen() {
    try { await sb.rpc("touch_last_seen"); } catch (e) { /* pre-migration, or offline */ }
  },

  /* ---------- the people list (Settings -> Users) ---------- */
  /* Only ever called from the Users pane. RLS returns just the caller's own row
     to anyone without the Users area, so this cannot leak the roster. */
  async loadUsers() {
    const { data, error } = await sb.from("profiles").select("*").order("email");
    if (error) { if (this._tableMissing(error)) { this.data.users = []; return; } throw error; }
    this.data.users = data.map((r) => this._toProfile(r));
  },

  async saveUser(id, vals) {
    const patch = { updated_at: new Date().toISOString() };
    if (vals.fullName !== undefined) patch.full_name = (vals.fullName || "").trim() || null;
    // null, not skipped: blanking the box is how an admin hands the name back
    // to the database's own "Somchai.P" rule
    if (vals.displayName !== undefined) patch.display_name = (vals.displayName || "").trim() || null;
    if (vals.roleKey !== undefined) patch.role_key = vals.roleKey;
    if (vals.status !== undefined) {
      patch.status = vals.status;
      if (vals.status === "active") {
        patch.approved_at = new Date().toISOString();
        patch.approved_by = await this._currentEmail();
      }
    }
    let { error } = await sb.from("profiles").update(patch).eq("id", id);
    // same fallback as updateMyProfile: no display_name column yet means the
    // rest of the row (role, status, name) should still save
    if (error && this._tableMissing(error) && patch.display_name !== undefined) {
      delete patch.display_name;
      ({ error } = await sb.from("profiles").update(patch).eq("id", id));
    }
    if (error) throw error;
    await this.loadUsers();
    // a role change or a renamed person changes who the Engineer box offers
    await this._loadDirectory();
  },

  async setRolePermission(roleKey, area, level) {
    const { error } = await sb.from("role_permissions")
      .upsert({ role_key: roleKey, area, level }, { onConflict: "role_key,area" });
    if (error) throw error;
    await this._loadIdentity();
  },

  /* Creating an account, reissuing its password and destroying it all happen in
     auth.users, which the browser can never touch, so all three go through the
     admin-users Edge Function and its service_role key. Everything else on this
     page — approve, reject, change role, disable — is a plain table write under
     RLS, which is why the Users pane still half-works before it is deployed. */
  async _invokeAdmin(action, payload) {
    const { data, error } = await sb.functions.invoke("admin-users", { body: { action, ...payload } });
    if (error) {
      let detail = "";
      try { detail = (await error.context.json()).error || ""; } catch (e) { /* not a JSON body */ }
      throw new Error(detail || error.message || "The admin-users function is not available.");
    }
    if (data && data.error) throw new Error(data.error);
    return data;
  },

  /* Both of these come back with a password the caller must show once and then
     forget: it is never stored anywhere the app can read it again. */
  async createUser(email, fullName, displayName, roleKey) {
    const res = await this._invokeAdmin("create", { email: email.trim().toLowerCase(), fullName, displayName, roleKey });
    await this.loadUsers();
    await this._loadDirectory();
    return res;
  },
  async setUserPassword(id) {
    const res = await this._invokeAdmin("set-password", { id });
    await this.loadUsers();
    return res;
  },
  async deleteUser(id) {
    await this._invokeAdmin("delete", { id });
    await this.loadUsers();
    await this._loadDirectory();
  },

  /* ---------- initial load ---------- */
  /* Two waves of reads that run side by side, not one read after another: each read is a
     round trip to Supabase, and on a slow line it is those round trips, not the amount of
     data, that keep the loading screen up. Row level security works from the session's
     token, so nothing here has to wait for _loadIdentity; app.js reads the role only once
     init() has finished. The second wave is what depends on which migrations the database
     has (_loadFeatures). */
  async init(getCurrentDate) {
    this._currentDate = getCurrentDate;
    await Promise.all([this._loadIdentity(), this._loadAreas(), this._loadEngineers(), this._loadBoards(), this._loadEmployees(),
      this._loadOverrides(), this._loadLocks(), this._loadHosts(), this._loadDirectory(), this._loadFeatures()]);
    await Promise.all([this.loadHoldEvents(), this._loadLoans(), this.loadMissionRegister(), this.loadMissionLists(), this.loadMissionMoney(), this.loadMissionSuffixes(), this.loadMissionRequired(), this.loadSites(), this.loadMissionViews(), this._loadSettings()]);
    if (!this.data.activeBoardId && this.data.boards.length) this.data.activeBoardId = this.data.boards[0].id;
    this._subscribeRealtime();
  },

  /* Which optional tables and columns this database has, so a feature whose migration has
     not been run switches itself off instead of breaking. One call to app_schema_has
     (migration-2026-12-03) answers every name at once; a database without that function
     reads each table or column instead, all at the same time. A read that fails for any
     other reason (network, RLS) also leaves its feature off for this session, with a
     warning: a half-working forecast layer would be worse than none.
     A new optional migration only adds its names to FEATURE_NEEDS: app_schema_has takes any
     table or "table.column" and needs no change. */
  async _loadFeatures() {
    const names = [...new Set(Object.values(FEATURE_NEEDS).flat())];
    let present = null;
    try {
      const { data, error } = await sb.rpc("app_schema_has", { p_names: names });
      if (!error && Array.isArray(data)) present = new Set(data);
      else if (error && !this._tableMissing(error) && !/function|PGRST202/i.test(`${error.code} ${error.message}`)) console.warn("app_schema_has failed:", error.message || error);
    } catch (e) { /* the function is not there, or the call failed: read each one instead */ }
    if (!present) {
      const probe = async (name) => {
        const [table, col] = name.split(".");
        const { error } = await sb.from(table).select(col || "*").limit(1);
        if (!error) return true;
        if (!this._tableMissing(error)) console.warn(`${table} unavailable:`, error.message || error);
        return false;
      };
      const found = await Promise.all(names.map(probe));
      present = new Set(names.filter((_n, i) => found[i]));
    }
    const features = {};
    for (const [key, needs] of Object.entries(FEATURE_NEEDS)) features[key] = needs.every((n) => present.has(n));
    this.data.features = features;
  },

  async _loadAreas() {
    const { data, error } = await sb.from("service_areas").select("*").order("name");
    if (error) throw error;
    // the home base on the map (migration-2026-12-02-area-pins.sql); a database without it has no "lat" key
    this.data.areas = data.map((a) => ({ id: a.id, name: a.name, color: a.color, mapUrl: a.map_url || "",
      lat: a.lat == null ? null : Number(a.lat), lng: a.lng == null ? null : Number(a.lng), pinSource: a.pin_source || null,
      // the reach rings around the base, in km; null = the default (area-map.js RINGS_KM)
      ringInner: a.ring_inner_km == null ? null : Number(a.ring_inner_km), ringOuter: a.ring_outer_km == null ? null : Number(a.ring_outer_km) }));
    this.data.areaPinsReady = !(data || []).length || "lat" in data[0];
  },
  async _loadEngineers() {
    const { data, error } = await sb.from("engineers").select("*").order("name");
    if (error) throw error;
    this.data.engineers = data.map((e) => ({
      id: e.id, color: e.color, profileId: e.profile_id || null,
      // what the record itself says. For a linked engineer these are the
      // fallback only — _mergeEngineerAccounts below puts the account's own
      // name and phone on `name`/`phone`, so every reader keeps working
      // without knowing accounts exist.
      ownName: e.name, ownPhone: e.phone || "",
      name: e.name, phone: e.phone || "",
    }));
    this._mergeEngineerAccounts();
  },

  /* Everyone the Engineer box may offer: active accounts from Engineer upwards,
     by display name. Read through the engineer_directory() function because RLS
     shows a browser only its own profiles row — and the function deliberately
     returns no email or account status, just what a name picker needs.
     Tolerates the function not existing yet (before migration-2026-09-06), in
     which case the app falls back to the engineers table alone. */
  async _loadDirectory() {
    try {
      const { data, error } = await sb.rpc("engineer_directory");
      if (error) throw error;
      this.data.directory = (data || []).map((d) => ({
        id: d.id, displayName: d.display_name || "", fullName: d.full_name || "",
        phone: d.phone || "", roleKey: d.role_key, rank: d.rank,
        engineerId: d.engineer_id || null,
      }));
    } catch (e) {
      if (!this._tableMissing(e)) {
        console.warn("engineer_directory unavailable (run migration-2026-09-06-display-names.sql):", e.message || e);
      }
      this.data.directory = [];
    }
    this._mergeEngineerAccounts();
  },

  /* A linked engineer answers with their account's display name and phone —
     the mission card, the Overview and the print sheet all read `name`/`phone`
     and none of them need to know where it came from. An engineer with no
     account (or a directory that hasn't loaded) keeps the record's own values. */
  _mergeEngineerAccounts() {
    const byProfile = new Map((this.data.directory || []).map((d) => [d.id, d]));
    for (const e of this.data.engineers) {
      const acct = e.profileId ? byProfile.get(e.profileId) : null;
      e.account = acct || null;
      e.name = (acct && acct.displayName) || e.ownName;
      e.phone = (acct && acct.phone) || e.ownPhone;
    }
  },

  /* The engineers table stores a person's mission colour, so somebody picked on
     a mission (or added in Settings → Engineer) who has no record yet gets one
     here. The RPC does the permission check and picks an unused colour. */
  async ensureEngineerForProfile(profileId) {
    const { data, error } = await sb.rpc("ensure_engineer_for_profile", { p_profile_id: profileId });
    if (error) throw error;
    await this._loadEngineers();
    await this._loadDirectory();
    return data;
  },
  async _loadBoards() {
    const { data, error } = await sb.from("boards").select("*").order("created_at");
    if (error) throw error;
    this.data.boards = data.map((b) => ({ id: b.id, name: b.name, weekendDays: b.weekend_days || [0, 6],
      // the crew mission link (migration-2026-12-02b): on or off, and when an unsent day turns amber
      crewLink: !!b.crew_link, crewReminder: String(b.crew_reminder || "17:00").slice(0, 5),
      // the board's own group messages (Settings -> Boards); "" = the app's default text
      crewMessage: b.crew_message || "", crewMessageAgain: b.crew_message_again || "" }));
  },
  async _loadEmployees() {
    const { data, error } = await sb.from("employees").select("*").order("name_th");
    if (error) {
      if (/name_th/.test(error.message || "")) throw new Error("The database needs a one-time update before this version of the app can run: run supabase/migration-2026-10-05-employee-english-name.sql in the Supabase SQL Editor.");
      throw error;
    }
    // active is carried through as-is (undefined pre-migration, true/false after)
    // and NOT filtered out here — a deactivated employee's past mission/zone
    // assignments still need to resolve through D().employees when rendering
    // history. app.js filters to "active only" at the specific call sites
    // where "current roster" (not "who was really there") is the right idea.
    this.data.employees = data.map((e) => ({ id: e.id, name: e.name_th, nameEn: e.name_en || "", contract: e.contract, oncallTerms: e.contract === "oncall" && (e.oncall_terms === "daily" || e.oncall_terms === "monthly") ? e.oncall_terms : "", position: e.position || "", phone: e.phone || "", startDate: e.start_date || "", addedOn: e.added_on || "", trigoId: e.trigo_id || "", areaId: e.area_id, boardId: e.board_id, active: e.active, deactivatedOn: e.deactivated_on || "", exitReason: e.exit_reason || "" }));
  },
  /* Is `e` on the roster on `date`, as far as being deactivated goes? Someone active
     counts on every date. Someone deactivated counts on the days BEFORE the day they
     were deactivated (employees.deactivated_on, set by setEmployeesActive) and not from
     that day on, so a day that read 100% when it happened still reads 100% once it is
     in the past, and today is out the day it is done. A deactivated person with no date
     yet (before migration-2026-10-26, until its back-fill dates them) keeps the old rule:
     out today, counted on every past date. Reactivating clears the date, so they count
     on every date again, the days they were away included. The one rule behind the
     board, the Overview and the History / Trend charts (app.js onRoster, getUtilizationRange). */
  rosterOn(e, date) {
    if (e.active !== false) return true;
    return e.deactivatedOn ? date < e.deactivatedOn : date < todayStrISO();
  },
  /* ---------- loans: someone lent to another board for a few days ----------
     An employee belongs to ONE board (employees.board_id). A loan only says
     where they work on the dates it covers, both included: boardOn() is that
     rule, and every "who is on this board on this date" read goes through it.
     The day after a loan ends the person is back on their own board, with
     nothing to undo. Loans never overlap for one person (setLoan trims, and
     the database refuses an overlap since migration-2026-10-27). */
  async _loadLoans() {
    if (!this.data.features.loans) { this.data.loans = []; return; }
    const { data, error } = await sb.from("employee_loans").select("*").order("start_date");
    if (error) { console.warn("employee_loans unavailable:", error.message || error); this.data.loans = []; return; }
    this.data.loans = (data || []).map((l) => ({
      id: l.id, employeeId: l.employee_id, toBoardId: l.to_board_id, startDate: l.start_date, endDate: l.end_date,
      note: l.note || "", createdBy: l.created_by || "",
    }));
  },
  loanOn(employeeId, date) {
    for (const l of this.data.loans) if (l.employeeId === employeeId && l.startDate <= date && date <= l.endDate) return l;
    return null;
  },
  /* the board someone works on that day: the board they are lent to, else their own */
  boardOn(emp, date) {
    if (!emp) return null;
    const l = this.data.loans.length ? this.loanOn(emp.id, date) : null;
    return l ? l.toBoardId : emp.boardId;
  },

  /* Lend `ids` to `toBoardId` from `from` to `until` (both included), or with
     toBoardId null bring them home for those dates. Any loan of theirs that
     overlaps the range is trimmed to make room (the dialog says so first).
     Their assignments on those dates are cleared: a mission on their own board
     is no longer theirs to work, and a mission on the board they leave is not
     either — they start on the new board's Standby. Returns nothing. */
  async setLoan(ids, toBoardId, from, until, note) {
    if (!ids.length) return;
    const byId = new Map(this.data.employees.map((e) => [e.id, e]));
    for (const l of this.data.loans.filter((x) => ids.includes(x.employeeId) && x.startDate <= until && x.endDate >= from)) {
      if (l.startDate < from) {
        // keeps its days before the range, and its days after it as a loan of their own
        const { error } = await sb.from("employee_loans").update({ end_date: addDaysISO(from, -1) }).eq("id", l.id);
        if (error) throw error;
        if (l.endDate > until) {
          const { error: tErr } = await sb.from("employee_loans").insert({
            employee_id: l.employeeId, to_board_id: l.toBoardId, start_date: addDaysISO(until, 1), end_date: l.endDate,
            note: l.note || null, created_by: l.createdBy || null,
          });
          if (tErr) throw await this._loanRefused(tErr);
        }
      } else if (l.endDate > until) {
        const { error } = await sb.from("employee_loans").update({ start_date: addDaysISO(until, 1) }).eq("id", l.id);
        if (error) throw error;
      } else {
        const { error } = await sb.from("employee_loans").delete().eq("id", l.id);
        if (error) throw error;
      }
    }
    const { error: aErr } = await sb.from("assignments").delete().in("employee_id", ids).gte("plan_date", from).lte("plan_date", until);
    if (aErr) throw aErr;
    const rows = ids.filter((id) => toBoardId && byId.get(id) && byId.get(id).boardId !== toBoardId)
      .map((id) => ({ employee_id: id, to_board_id: toBoardId, start_date: from, end_date: until, note: note || null, created_by: null }));
    if (rows.length) {
      const by = await this._currentEmail();
      const { error } = await sb.from("employee_loans").insert(rows.map((r) => ({ ...r, created_by: by })));
      if (error) throw await this._loanRefused(error);
    }
    await this._loadLoans();
    this._invalidatePlans();
  },
  /* employee_loans_no_overlap (migration-2026-10-27) refused a loan: another
     save for the same person landed after this browser read the loans (Lend
     clicked twice, or two people lending them at once). Reload them so the
     board shows the loan that won, and say so instead of the database text. */
  async _loanRefused(error) {
    if (!error || error.code !== "23P01") return error;
    await this._loadLoans();
    this._invalidatePlans();
    return new Error("Their loans were changed somewhere else at the same time. The board now shows the latest; check it and try again.");
  },
  /* "Change loan dates": a new last day (and note) for one loan. Days it gives
     up are cleared on the borrowing board (they are back home then); days it
     takes on are cleared on their own board, and a later loan of theirs that
     the new days run into gives way. */
  async updateLoan(loan, { endDate, note }) {
    const id = loan.employeeId;
    const clear = async (from, until) => {
      if (from > until) return;
      const { error } = await sb.from("assignments").delete().eq("employee_id", id).gte("plan_date", from).lte("plan_date", until);
      if (error) throw error;
    };
    if (endDate > loan.endDate) {
      for (const l of this.data.loans.filter((x) => x.employeeId === id && x.id !== loan.id && x.startDate <= endDate && x.endDate > loan.endDate)) {
        const { error } = l.endDate > endDate
          ? await sb.from("employee_loans").update({ start_date: addDaysISO(endDate, 1) }).eq("id", l.id)
          : await sb.from("employee_loans").delete().eq("id", l.id);
        if (error) throw error;
      }
      await clear(addDaysISO(loan.endDate, 1), endDate);
    } else {
      await clear(addDaysISO(endDate, 1), loan.endDate);
    }
    const { error } = await sb.from("employee_loans").update({ end_date: endDate, note: note || null }).eq("id", loan.id);
    if (error) throw await this._loanRefused(error);
    await this._loadLoans();
    this._invalidatePlans();
  },

  /* End the loans of `ids` from `date` on: back on their own board that day.
     Their assignments on the borrowing board from that date are cleared. */
  async endLoans(ids, date) {
    // one at a time: each person's own last loan day bounds what is cleared,
    // so nobody loses assignments on their own board after their loan
    for (const id of ids) {
      const mine = this.data.loans.filter((l) => l.employeeId === id && l.endDate >= date);
      if (!mine.length) continue;
      const until = mine.reduce((m, l) => (l.endDate > m ? l.endDate : m), date);
      await this.setLoan([id], null, date, until);
    }
  },

  async _loadOverrides() {
    // tolerate the table not existing yet (before the workweek migration is run) —
    // the app still works, overrides just stay empty until the migration + redeploy.
    try {
      const { data, error } = await sb.from("day_overrides").select("board_id, override_date, is_working");
      if (error) throw error;
      this.data.overrides = (data || []).map((o) => ({ boardId: o.board_id, date: o.override_date, isWorking: o.is_working }));
    } catch (e) {
      console.warn("day_overrides table unavailable (run the workweek migration):", e.message || e);
      this.data.overrides = [];
    }
  },
  async _loadLocks() {
    // tolerate the lock columns not existing yet (before the locking migration
    // is run) — the app still works, "Lock board" just no-ops until then.
    try {
      const { data, error } = await sb.from("plan_days")
        .select("board_id, plan_date, locked_by, locked_at").not("locked_by", "is", null);
      if (error) throw error;
      this.data.locks = (data || []).map((r) => ({ boardId: r.board_id, date: r.plan_date, lockedBy: r.locked_by, lockedAt: r.locked_at }));
    } catch (e) {
      if (!this._planDaysMissing(e)) console.warn("plan_days locking unavailable (run the locking migration):", e.message || e);
      this.data.locks = [];
    }
  },
  /* Host master records (location + map link) for the Host List tab. Tolerates
     the table not existing yet (before migration-2026-09-02-hosts is run), the
     same way _loadOverrides does: the tab still lists every host the board
     knows about from missions/deployment history, those hosts just can't carry
     a location until the migration + redeploy. */
  async _loadHosts() {
    try {
      // select * rather than a column list so a database that hasn't run the
      // area_id migration yet simply reads back no area, instead of failing the
      // whole query on the one column it doesn't have
      const { data, error } = await sb.from("hosts").select("*").order("name");
      if (error) throw error;
      this.data.hosts = (data || []).map((h) => ({
        id: h.id, name: h.name, location: h.location || "", mapUrl: h.map_url || "",
        areaId: h.area_id || "", archived: !!h.archived, note: h.note || "",
        // the pin on the Map (migration-2026-12-01-host-pins.sql): null until read from the link or placed
        lat: h.lat == null ? null : Number(h.lat), lng: h.lng == null ? null : Number(h.lng), pinSource: h.pin_source || null,
        // the host's contacts, shared by every mission there (migration-2026-12-09): [{ name, email }]
        contacts: cleanContacts(h.contacts),
      }));
      // false on a database that has not run the pins migration (select * returns no lat column)
      this.data.hostPinsReady = !(data || []).length || "lat" in data[0];
    } catch (e) {
      if (!this._tableMissing(e)) console.warn("hosts table unavailable (run migration-2026-09-02-hosts.sql):", e.message || e);
      this.data.hosts = [];
    }
  },

  /* ---------- plan (missions + assignments) for one board+date ---------- */
  /* A PURE READ — loading a board+date never writes to the database. There is
     no auto carry-forward / seeding here: a future day stays empty until a user
     explicitly brings the last working day's plan into it (the "Carry over" /
     "Reset Board" button → resetBoardFromLastWorkingDay). This is deliberate.
     The old design seeded the day during the load, so merely opening or
     exporting a board — or a Realtime ping, or a tab refocus — could rewrite a
     plan and broadcast that revert to everyone, including the planner. That was
     the "adjusted board disappears when another user logs in" bug. Making the
     load read-only removes the whole class of problem: only deliberate user
     actions ever change a plan. */
  async ensurePlanLoaded(boardId, date, opts = {}) {
    const { force = false } = opts;
    if (!boardId) return { missions: [], zones: emptyZones(), updatedAt: null };
    if (!this.data.plans[boardId]) this.data.plans[boardId] = {};
    if (this.data.plans[boardId][date] && !force) return this.data.plans[boardId][date];
    // a write that lands while this load is reading clears the cache
    // (_invalidatePlans); the rows read here may predate it, so they are then
    // returned but not cached, and the next load reads the written state
    const bucket = this.data.plans[boardId];
    // the two reads go out together: neither needs the other's answer
    const [missionRows, assignRows] = await Promise.all([
      this._readRows(sb.from("missions").select("*").eq("board_id", boardId).eq("plan_date", date)),
      this._readRows(sb.from("assignments").select("*").eq("plan_date", date)),
    ]);
    const plan = this._buildPlan(boardId, date, missionRows, assignRows);
    if (this.data.plans[boardId] === bucket) bucket[date] = plan;
    return plan;
  },

  /* ensurePlanLoaded for several boards on one date (the Overview, the org chart, the maps):
     the day's missions of all of them in one read and the day's assignments once, instead of
     both reads for every board. A board already in the cache is not read again. */
  async ensurePlansLoaded(boardIds, date) {
    const wanted = [...new Set(boardIds.filter(Boolean))];
    for (const id of wanted) if (!this.data.plans[id]) this.data.plans[id] = {};
    const todo = wanted.filter((id) => !this.data.plans[id][date]);
    if (todo.length === 1) { await this.ensurePlanLoaded(todo[0], date); return; }
    if (!todo.length) return;
    const buckets = new Map(todo.map((id) => [id, this.data.plans[id]]));
    const [missionRows, assignRows] = await Promise.all([
      this._readRows(sb.from("missions").select("*").in("board_id", todo).eq("plan_date", date)),
      this._readRows(sb.from("assignments").select("*").eq("plan_date", date)),
    ]);
    for (const id of todo) {
      const plan = this._buildPlan(id, date, missionRows.filter((m) => m.board_id === id), assignRows);
      if (this.data.plans[id] === buckets.get(id)) buckets.get(id)[date] = plan;
    }
  },

  async _readRows(query) {
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  },

  /* One board's plan for one date from the day's mission rows (that board's) and assignment rows (every board's) */
  _buildPlan(boardId, date, missionRows, assignRows) {
    // who works on this board that day: its own people, less anyone lent
    // elsewhere, plus anyone lent to it (boardOn)
    const boardEmpIds = new Set(this.data.employees.filter((e) => this.boardOn(e, date) === boardId).map((e) => e.id));

    const plan = { missions: [], zones: emptyZones(), halves: {}, updatedAt: null };
    const missionMap = {};
    for (const m of missionRows || []) {
      const obj = {
        id: m.id, number: m.number, host: m.host, customer: m.customer, shift: m.shift, hostUnconfirmed: !!m.host_unconfirmed,
        startTime: hhmm(m.start_time), endTime: hhmm(m.end_time), engineerId: m.engineer_id,
        ppe: m.ppe || "", remark: m.remark || "", hidden: !!m.hidden, members: [],
        highlight: m.highlight || null, highlightNote: m.highlight_note || "",
        leadId: m.lead_employee_id || null,   // the head of the crew (migration-2026-11-16)
        updatedBy: m.updated_by || "", updatedAt: m.updated_at || null,
      };
      missionMap[m.id] = obj;
      plan.missions.push(obj);
    }
    let latest = null;
    for (const a of assignRows) {
      if (!boardEmpIds.has(a.employee_id)) continue;
      this._placeRow(plan, missionMap, a);
      if (!latest || a.updated_at > latest) latest = a.updated_at;
    }
    this._settleHalves(plan, missionMap);
    for (const m of missionRows || []) if (!latest || m.updated_at > latest) latest = m.updated_at;
    plan.updatedAt = latest;
    return plan;
  },

  /* One assignment row onto a plan being built. A half (part 'am' / 'pm', migration-2026-12-13) puts the person
     on its mission's members (or its leave tab) like a whole day, and also into plan.halves[empId], which says what
     each half is; a person with both halves on one mission is listed there once. */
  _placeRow(plan, missionMap, a) {
    const emp = a.employee_id;
    const part = a.part === "am" || a.part === "pm" ? a.part : null;
    const place = a.mission_id && missionMap[a.mission_id] ? { missionId: a.mission_id } : a.zone && plan.zones[a.zone] ? { zone: a.zone } : null;
    if (!place) return;
    const list = place.missionId ? missionMap[place.missionId].members : plan.zones[place.zone];
    if (!list.includes(emp)) list.push(emp);
    if (!part) return;
    if (!plan.halves) plan.halves = {};
    const h = plan.halves[emp] || (plan.halves[emp] = { am: null, pm: null, amStart: null, amEnd: null, pmStart: null, pmEnd: null });
    h[part] = place;
    h[part + "Start"] = (a.start_time ? hhmm(a.start_time) : null);
    h[part + "End"] = (a.end_time ? hhmm(a.end_time) : null);
  },
  /* After every row is placed: a split whose halves are the same place is a whole day after all (merging two
     mission numbers can do that), and each mission and leave tab learns which of its people are there for a half
     (mission.halfOf / plan.zoneHalf: { [empId]: "am" | "pm" }). */
  _settleHalves(plan, missionMap) {
    plan.zoneHalf = {};
    for (const m of Object.values(missionMap)) m.halfOf = {};
    for (const [emp, h] of Object.entries(plan.halves || {})) {
      if (samePlace(h.am, h.pm)) { delete plan.halves[emp]; continue; }
      for (const part of ["am", "pm"]) {
        const p = h[part];
        if (p && p.missionId && missionMap[p.missionId]) missionMap[p.missionId].halfOf[emp] = part;
        else if (p && p.zone) plan.zoneHalf[emp] = part;
      }
    }
  },

  /* True when an error means the plan_days table isn't there yet (migration not
     run) — lets the lock code degrade gracefully instead of breaking. */
  _planDaysMissing(error) {
    const code = error && error.code;
    const msg = (error && error.message) || "";
    return code === "42P01" || code === "PGRST205" ||
      (/plan_days/i.test(msg) && /(does not exist|schema cache|could not find)/i.test(msg));
  },

  /* Same idea as _planDaysMissing, generalized to any table: true when an error
     means the table itself isn't there yet (migration not run), as opposed to
     some other failure worth surfacing. */
  _tableMissing(error) {
    const code = error && error.code;
    const msg = (error && error.message) || "";
    return code === "42P01" || code === "PGRST205" || /(does not exist|schema cache|could not find)/i.test(msg);
  },

  /* upsert mission rows guarding against duplicates (board_id,plan_date,number,shift).
     Requires the missions_unique_number_shift constraint from migration-2026-07-15;
     if that hasn't been run yet, Postgres rejects the ON CONFLICT target (42P10) —
     fall back to a plain insert so the app still works, just without the guard,
     exactly like before that migration existed. */
  /* the key a day's card is matched by on insert: number + shift, and the host too once the database allows one
     mission at two hosts on one day (migration-2026-11-19); the old key until then, since a conflict target has to
     match a constraint that exists */
  _missionConflictCols() {
    return this.data.features && this.data.features.missionHosts ? "board_id,plan_date,number,shift,host" : "board_id,plan_date,number,shift";
  },
  async _upsertMissionsGuarded(rows) {
    if (!rows.length) return;
    // a column of migration-2026-11-19 on a database that has not run it
    if (!(this.data.features && this.data.features.missionHosts)) rows = rows.map(({ host_unconfirmed, ...rest }) => rest);
    const { error } = await sb.from("missions")
      .upsert(rows, { onConflict: this._missionConflictCols(), ignoreDuplicates: true });
    if (!error) return;
    // a column-level migration (remark, hidden, ...) hasn't been run yet on this
    // database - read the missing column's name out of Postgres's error message
    // and retry without it, so saves still work either way.
    const missingCol = this._missingColumnFromError(error);
    if (missingCol && rows.some((r) => missingCol in r)) {
      return this._upsertMissionsGuarded(rows.map((r) => { const { [missingCol]: _drop, ...rest } = r; return rest; }));
    }
    const noConstraintYet = error.code === "42P10" || /no unique or exclusion constraint/i.test(error.message || "");
    if (!noConstraintYet) throw error;
    const { error: fallbackErr } = await sb.from("missions").insert(rows);
    if (fallbackErr) throw fallbackErr;
  },

  /* Postgres reports a missing column as e.g. "column missions.hidden does not
     exist" (or, on insert/upsert, "Could not find the 'hidden' column of
     'missions' in the schema cache" from PostgREST) - pull the column name out
     of either shape so callers can retry without it. Returns null if the error
     doesn't look like a missing-column error at all. */
  _missingColumnFromError(error) {
    const msg = (error && error.message) || "";
    if (!/column/i.test(msg)) return null;
    let m = msg.match(/column\s+"?(?:[\w]+"?\.)?"?(\w+)"?\b[^]*does not exist/i);
    if (m) return m[1];
    m = msg.match(/find the .([\w]+). column/i);
    if (m) return m[1];
    return null;
  },

  /* ---------- carry-over: one read, two outcomes ----------
     The carry-over used to be one function that read the source day and wrote
     the destination. It is split so the same rules can also produce a PREVIEW
     — what a fresh carry would put on a day, computed in memory with no writes
     — which is what "Review changes" diffs a day against (see PlanDiff in
     planning.js). Both paths share _carrySource / _carryPlacements, so the
     preview can never drift from what a real carry would do; the write path
     is unchanged row for row (tests/carry-parity.test.js holds it to that). */
  async _carrySource(boardId, srcDate, destDate) {
    let { data: srcMissions, error: mErr } = await sb.from("missions").select("*").eq("board_id", boardId).eq("plan_date", srcDate);
    if (mErr) throw mErr;
    // a mission closed before the destination day is never carried onto it (the database
    // refuses the insert too, skip_closed_mission): the preview has to agree
    if (destDate) srcMissions = (srcMissions || []).filter((m) => !this.isClosedOn(boardId, m.number, m.shift, destDate));
    const { data: srcAssignments, error: aErr } = await sb.from("assignments").select("*").eq("plan_date", srcDate);
    if (aErr) throw aErr;
    return { srcMissions: srcMissions || [], srcAssignments: srcAssignments || [] };
  },

  /* Which employees the carry brings across, and where to. `destMissions` are
     the destination's missions ({id, number, shift}); a source mission maps to
     the destination mission with the same number+shift (matching by content,
     not id, since ids differ per day). Returns [{employeeId, missionId, zone,
     srcMission}] — missionId set for a mission placement, zone for leave. */
  _carryPlacements(boardId, srcMissions, srcAssignments, destMissions, destDate) {
    const idMap = {};
    for (const sm of srcMissions) {
      // the same number + shift + host; when the mission is only once on each day, number + shift alone (the planner
      // may have set another host on a day that already had its missions: the crew still comes across)
      const same = (destMissions || []).filter((dm) => dm.number === sm.number && dm.shift === sm.shift);
      const match = same.find((dm) => dm.host === sm.host)
        || (same.length === 1 && srcMissions.filter((x) => x.number === sm.number && x.shift === sm.shift).length === 1 ? same[0] : null);
      if (match) idMap[sm.id] = match.id;
    }
    // active !== false — a new day's plan is a "current roster" operation,
    // unlike a historical read (ensurePlanLoaded's own boardEmpIds, above,
    // deliberately does NOT filter this way). Employees load unfiltered now
    // (see _loadEmployees), so a deactivated employee's old assignment would
    // otherwise get carried into a brand new day — exactly what deactivating
    // them should prevent.
    // ...and the people who work on this board on the DESTINATION day (a loan
    // that ends on the source day sends its person home here; without a
    // destDate, as for a forecast, everyone counts on their own board)
    const onBoard = (e) => (destDate ? this.boardOn(e, destDate) : e.boardId) === boardId;
    const boardEmpIds = new Set(this.data.employees.filter((e) => onBoard(e) && e.active !== false).map((e) => e.id));
    const srcMissionById = Object.fromEntries(srcMissions.map((m) => [m.id, m]));
    const out = [];
    for (const a of srcAssignments) {
      if (!boardEmpIds.has(a.employee_id)) continue;
      if (a.mission_id) {
        const mapped = idMap[a.mission_id];
        if (!mapped) continue;   // that mission isn't on the destination day → leave the employee on standby
        out.push({ employeeId: a.employee_id, missionId: mapped, zone: null, srcMission: srcMissionById[a.mission_id] || null, ...this._carryPart(a) });
      } else if (a.zone) {
        out.push({ employeeId: a.employee_id, missionId: null, zone: a.zone, srcMission: null, ...this._carryPart(a) });
      }
    }
    return out;
  },

  /* the half a source row is, carried as it is (migration-2026-12-13); nothing for a whole day, so a carry
     without split days is the same, row for row, as before them */
  _carryPart(a) {
    if (a.part !== "am" && a.part !== "pm") return {};
    return { part: a.part, startTime: a.start_time ? hhmm(a.start_time) : null, endTime: a.end_time ? hhmm(a.end_time) : null };
  },

  /* What "Carry over" from srcDate would put on an EMPTY day — same shape as
     ensurePlanLoaded returns, no writes. Mission ids are placeholders
     ("preview:<number>|<shift>|<host>"); PlanDiff matches by number+shift (+host for a mission twice on a day). */
  async buildCarryPreview(boardId, srcDate, destDate) {
    const { srcMissions, srcAssignments } = await this._carrySource(boardId, srcDate, destDate);
    const plan = { missions: [], zones: emptyZones(), halves: {}, updatedAt: null, sourceDate: srcDate };
    const byId = {};
    const previewId = (m) => "preview:" + m.number + "|" + m.shift + "|" + m.host;
    const virtualDest = srcMissions.map((m) => ({ id: previewId(m), number: m.number, shift: m.shift, host: m.host }));
    for (const m of srcMissions) {
      const obj = {
        id: previewId(m), number: m.number, host: m.host, customer: m.customer, shift: m.shift,
        hostUnconfirmed: this._carryNeedsHostConfirm(boardId, m),
        startTime: hhmm(m.start_time), endTime: hhmm(m.end_time), engineerId: m.engineer_id,
        ppe: m.ppe || "", remark: m.remark || "", hidden: !!m.hidden, members: [],
        highlight: null, highlightNote: "",   // a carry never copies a highlight (setMissionHighlight)
        leadId: null,   // set below, once the crew is placed (_carryLeads)
      };
      if (byId[obj.id]) continue;   // a duplicate number+shift+host (pre-2026-07-15 data) carries once
      byId[obj.id] = obj;
      plan.missions.push(obj);
    }
    const placements = this._carryPlacements(boardId, srcMissions, srcAssignments, virtualDest, destDate);
    for (const p of placements) {
      this._placeRow(plan, byId, { employee_id: p.employeeId, mission_id: p.missionId, zone: p.zone, part: p.part || "day",
        start_time: p.startTime || null, end_time: p.endTime || null });
    }
    this._settleHalves(plan, byId);
    for (const [missionId, empId] of this._carryLeads(placements)) byId[missionId].leadId = empId;
    return plan;
  },

  /* The write path behind Carry over / Reset Board. */
  async applyCarry(boardId, srcDate, destDate) {
    const updatedBy = await this._currentEmail();
    const { srcMissions, srcAssignments } = await this._carrySource(boardId, srcDate, destDate);

    // Only a day with NO missions of its own gets yesterday's missions seeded in.
    // If the planner has already created/edited missions (or remarks) for this
    // day, leave those untouched and carry over ONLY the employees — so pre-set
    // mission details survive while the previous day's people still come across.
    let { data: destMissions, error: destErr } = await sb
      .from("missions").select("id, number, shift, host").eq("board_id", boardId).eq("plan_date", destDate);
    if (destErr) throw destErr;

    if ((!destMissions || destMissions.length === 0) && srcMissions.length) {
      const inserts = srcMissions.map((m) => ({
        board_id: boardId, plan_date: destDate, number: m.number, host: m.host, customer: m.customer,
        shift: m.shift, start_time: m.start_time, end_time: m.end_time, engineer_id: m.engineer_id,
        ppe: m.ppe, remark: m.remark, hidden: m.hidden, updated_by: updatedBy,
        // a mission with several hosts is carried to the host it was at, to be confirmed on the card.
        // Every row names the column, true or false: in a batch PostgREST writes NULL (not the default) for a
        // column some rows leave out, and host_unconfirmed is NOT NULL. _upsertMissionsGuarded drops it on a
        // database without migration-2026-11-19.
        host_unconfirmed: this._carryNeedsHostConfirm(boardId, m),
      }));
      // guarded upsert makes this safe to run twice at once (e.g. the holiday
      // toggle's own refresh racing with the Realtime-triggered one): whichever
      // call gets there first wins, the other silently skips instead of
      // inserting a second copy of the same mission.
      await this._upsertMissionsGuarded(inserts);
      ({ data: destMissions } = await sb
        .from("missions").select("id, number, shift, host").eq("board_id", boardId).eq("plan_date", destDate));
    }

    const assignInserts = [];
    const historyInserts = [];
    const split = !!(this.data.features && this.data.features.splitDay);
    const placements = this._carryPlacements(boardId, srcMissions, srcAssignments, destMissions, destDate);
    for (const p of placements) {
      const row = { employee_id: p.employeeId, plan_date: destDate, mission_id: p.missionId, zone: p.zone, updated_by: updatedBy };
      // every row names the part once the database has split days: in a batch PostgREST writes NULL for a column
      // some rows leave out, and part is NOT NULL
      if (split) Object.assign(row, { part: p.part || "day", start_time: p.part ? p.startTime : null, end_time: p.part ? p.endTime : null });
      assignInserts.push(row);
      // same content as the source mission (it was just cloned onto destDate),
      // so no extra lookup needed — see cloud.js's _writeDeploymentHistory for
      // why this is a plain-text snapshot rather than a mission_id FK
      const sm = p.srcMission;
      if (p.missionId && sm) historyInserts.push({ employee_id: p.employeeId, plan_date: destDate, mission_number: sm.number, host: sm.host, customer: sm.customer, board_id: boardId,
        ...(split ? { part: p.part || "day" } : {}) });
    }
    if (assignInserts.length) {
      // insert-only (never overwrite): the caller already guarantees the target
      // day has no assignments, and ignoreDuplicates keeps a racing/duplicate
      // copy from clobbering a plan someone just made.
      const key = split ? "employee_id,plan_date,part" : "employee_id,plan_date";
      let { error } = await sb.from("assignments").upsert(assignInserts, { onConflict: key, ignoreDuplicates: true });
      if (error && this._missingColumnFromError(error) === "updated_by") {
        const stripped = assignInserts.map(({ updated_by, ...rest }) => rest);
        ({ error } = await sb.from("assignments").upsert(stripped, { onConflict: key, ignoreDuplicates: true }));
      }
      if (error) throw error;
    }
    if (historyInserts.length) {
      // best-effort, same as _writeDeploymentHistory: never block carry-over on this
      const { error } = await sb.from("deployment_history").upsert(historyInserts, { onConflict: split ? "employee_id,plan_date,part" : "employee_id,plan_date" });
      if (error) console.error("deployment_history bulk write failed (Host Record may be missing these entries):", error);
    }
    // the Leader comes across with the crew: once they are placed (the database
    // refuses a head who is not on the mission), and never over a head the day already has
    for (const [missionId, empId] of this._carryLeads(placements)) {
      const { error } = await sb.from("missions").update({ lead_employee_id: empId }).eq("id", missionId).is("lead_employee_id", null);
      if (error) console.error("carrying the Leader failed:", error);
    }
  },

  /* Every host a mission is done at: its own host and the ones listed on the Missions list (migration-2026-11-19). */
  registerHosts(boardId, number, shift) {
    const r = this.registerFor(boardId, number, shift);
    if (!r) return [];
    return [...new Set([r.host, ...(r.hosts || [])].map((h) => String(h || "").trim()).filter(Boolean))];
  },
  /* A carried-over (or copied) card of a mission that has several hosts keeps the previous day's host and asks to be
     confirmed (the "Confirm host" chip) until somebody confirms or changes it. */
  _carryNeedsHostConfirm(boardId, m) {
    return !!(this.data.features && this.data.features.missionHosts) && this.registerHosts(boardId, m.number, m.shift).length > 1;
  },

  /* The Leaders a carry brings across: [destMissionId, employeeId] for each source mission
     whose head the carry places on the matching destination mission. Shared by the preview and
     the real carry, so they agree. Nothing without the column (migration-2026-11-16). */
  _carryLeads(placements) {
    if (!this.data.features.lead) return [];
    return placements.filter((p) => p.missionId && p.srcMission && p.srcMission.lead_employee_id === p.employeeId)
      .map((p) => [p.missionId, p.employeeId]);
  },

  /* ---------- mutations ---------- */
  /* Drop the in-memory plan cache so the editing client re-reads fresh data on
     its next render. Writes must NOT rely on the Realtime echo of their own
     change to refresh the view — that echo is delayed or dropped when a mobile
     tab is backgrounded or the network flips, which left saved edits invisible
     until a full reload. Realtime stays the cross-user sync layer; this makes a
     client always see its own write immediately. */
  _invalidatePlans() { this.data.plans = {}; },

  /* "Carry over" / "Reset Board": the ONLY way a plan is carried forward — there
     is no automatic seeding anymore. Explicitly clear this board's plan for
     `date` and re-clone the latest working-day plan (missions + employee
     assignments) into it. On an empty day this is a plain carry-over; on a day
     that already has content it is a destructive replace, which is why the UI
     confirms first. Returns the source date used, or null if there was no prior
     working-day plan to copy. */
  async resetBoardFromLastWorkingDay(boardId, date) {
    const srcDate = await this.findLatestWeekdayMissionDate(boardId, date);
    if (!srcDate) return null;
    const boardEmpIds = this.data.employees.filter((e) => this.boardOn(e, date) === boardId).map((e) => e.id);
    // clear the day first so the copy is a clean full clone, not a merge
    if (boardEmpIds.length) {
      const { error: aErr } = await sb.from("assignments").delete().eq("plan_date", date).in("employee_id", boardEmpIds);
      if (aErr) throw aErr;
    }
    const { error: mErr } = await sb.from("missions").delete().eq("board_id", boardId).eq("plan_date", date);
    if (mErr) throw mErr;
    await this.applyCarry(boardId, srcDate, date);
    await this._stampCarry(boardId, date, srcDate);
    this._invalidatePlans();
    return srcDate;
  },

  /* Where someone is on a date: null (Standby), { missionId } or { zone } for the whole day, or
     { split: { am, pm, ... } } for a morning and an afternoon (see normalizeDay at the top of this file). A split
     needs migration-2026-12-13; a whole day replaces any halves the person had, and a split replaces a whole day. */
  async setAssignment(employeeId, date, target) {
    target = normalizeDay(target);
    const split = !!(this.data.features && this.data.features.splitDay);
    if (target && target.split && !split) throw new Error("Split day needs supabase/migration-2026-12-13-split-day.sql to be run first.");
    const mine = () => sb.from("assignments").delete().eq("employee_id", employeeId).eq("plan_date", date);
    if (!target) {
      const { error } = await mine();
      if (error) throw error;
      this._invalidatePlans();
      return;
    }
    const updatedBy = await this._currentEmail();
    const upsert = async (row) => {
      const key = split ? "employee_id,plan_date,part" : "employee_id,plan_date";
      let { error } = await sb.from("assignments").upsert({ ...row, updated_by: updatedBy }, { onConflict: key });
      if (error && this._missingColumnFromError(error) === "updated_by") {
        ({ error } = await sb.from("assignments").upsert(row, { onConflict: key }));
      }
      if (error) throw error;
    };
    const place = (p) => ({ mission_id: (p && p.missionId) || null, zone: (p && p.zone) || null });
    if (!target.split) {
      // the halves go first: the database refuses a whole day next to a half (assignments_part_check)
      if (split) {
        const { error } = await mine().neq("part", "day");
        if (error) throw error;
      }
      await upsert({ employee_id: employeeId, plan_date: date, ...place(target), ...(split ? { part: "day", start_time: null, end_time: null } : {}) });
      if (target.missionId) await this._writeDeploymentHistory(employeeId, date, target.missionId, split ? "day" : null);
    } else {
      const s = target.split;
      // the whole day first, for the same reason, and any half the new day leaves empty
      const drop = ["day", ...["am", "pm"].filter((k) => !s[k])];
      const { error } = await mine().in("part", drop);
      if (error) throw error;
      for (const k of ["am", "pm"]) {
        if (!s[k]) continue;
        await upsert({ employee_id: employeeId, plan_date: date, part: k, ...place(s[k]),
          start_time: s[k + "Start"] || null, end_time: s[k + "End"] || null });
      }
      for (const k of ["am", "pm"]) if (s[k] && s[k].missionId) await this._writeDeploymentHistory(employeeId, date, s[k].missionId, k);
    }
    this._invalidatePlans();
  },

  /* ---------- deployment_history writer (see migration-2026-08-31) ---------- */
  /* Snapshots a mission's host/number/customer as plain text at the moment an
     employee is assigned to it — the whole point is that this record must
     survive the mission later being hidden or deleted, so it can't be a
     foreign key. Reads the mission from the in-memory plan cache when it's
     already there (the common case: you can only assign someone to a mission
     that's rendered on screen) to avoid an extra round trip; falls back to a
     direct lookup otherwise. Never throws — an audit-log write must not block
     or error out the actual assignment, including on a DB that hasn't run the
     migration yet (relation-does-not-exist), so failures are just logged. */
  async _writeDeploymentHistory(employeeId, date, missionId, part = null) {
    try {
      const emp = this.data.employees.find((e) => e.id === employeeId);
      let boardId = emp && this.boardOn(emp, date);   // the board they worked on that day
      const cachedPlan = boardId && this.data.plans[boardId] && this.data.plans[boardId][date];
      let mission = cachedPlan && cachedPlan.missions.find((m) => m.id === missionId);
      if (!mission) {
        const { data } = await sb.from("missions").select("number, host, customer, board_id").eq("id", missionId).maybeSingle();
        if (!data) return;   // mission vanished between the assignment write and this lookup
        mission = data;
        boardId = boardId || data.board_id;
      }
      // with split days (part set) the record is one row per part: a whole day replaces the halves of that date
      // and a half replaces the whole day, so the date says where they worked as it was last planned
      if (part) {
        const other = part === "day" ? ["am", "pm"] : ["day"];
        await sb.from("deployment_history").delete().eq("employee_id", employeeId).eq("plan_date", date).in("part", other);
      }
      const { error } = await sb.from("deployment_history").upsert({
        employee_id: employeeId, plan_date: date, mission_number: mission.number,
        host: mission.host, customer: mission.customer, board_id: boardId, ...(part ? { part } : {}),
      }, { onConflict: part ? "employee_id,plan_date,part" : "employee_id,plan_date" });
      if (error) console.error("deployment_history write failed (Host Record may be missing this entry):", error);
    } catch (e) {
      console.error("deployment_history write failed (Host Record may be missing this entry):", e);
    }
  },

  /* Postgres unique_violation (23505) on missions_unique_number_shift → a friendlier message */
  _friendlyMissionError(error) {
    if (error && error.code === "23505") {
      // the day's key is number + shift + host (one mission at two hosts on one day is two cards): the same host twice is refused
      const withHost = this.data.features && this.data.features.missionHosts;
      return new Error(withHost
        ? "This mission is already on this shift for this date at this host. Pick another host or shift, or edit the existing card instead."
        : "A mission with this number already exists on this shift for this date. Use a different shift, or edit the existing mission instead.");
    }
    return error;
  },

  async saveMission(boardId, date, missionId, vals) {
    const updatedBy = await this._currentEmail();
    let row = {
      number: vals.number, host: vals.host, customer: vals.customer, shift: vals.shift,
      start_time: vals.startTime, end_time: vals.endTime, engineer_id: vals.engineerId,
      ppe: vals.ppe || null, remark: vals.remark || null,
      updated_at: new Date().toISOString(), updated_by: updatedBy,
    };
    // saving a card is confirming its host (the "Confirm host" chip, migration-2026-11-19)
    if (missionId && this.data.features && this.data.features.missionHosts) row.host_unconfirmed = false;
    const attempt = (r) => missionId
      ? sb.from("missions").update(r).eq("id", missionId)
      : sb.from("missions").insert({ ...r, board_id: boardId, plan_date: date }).select("id").single();
    // remark and updated_by are both optional (migrations that may not have
    // run yet) — shed whichever column Postgres reports missing and retry,
    // same guarded pattern as _upsertMissionsGuarded, so saves still work
    // either way
    let error, data;
    for (let i = 0; i < 3; i++) {
      ({ error, data } = await attempt(row));
      if (!error) break;
      const missingCol = this._missingColumnFromError(error);
      if (!missingCol || !(missingCol in row)) break;
      const { [missingCol]: _drop, ...rest } = row;
      row = rest;
    }
    if (error) throw this._friendlyMissionError(error);
    this._invalidatePlans();
    // the new mission's id, for a caller that places people on it straight away
    return missionId || (data && data.id) || null;
  },
  /* Confirm or change the host of one card (the "Confirm host" chip): the card's host, and it no longer asks to be
     confirmed. The same mission at the same host on that day is refused by the database (the day's key has the host). */
  async setMissionHost(missionId, host) {
    const row = { host, updated_at: new Date().toISOString(), updated_by: await this._currentEmail() };
    if (this.data.features && this.data.features.missionHosts) row.host_unconfirmed = false;
    let { error } = await sb.from("missions").update(row).eq("id", missionId);
    if (error && this._missingColumnFromError(error) === "updated_by") { const { updated_by, ...rest } = row; ({ error } = await sb.from("missions").update(rest).eq("id", missionId)); }
    if (error) throw this._friendlyMissionError(error);
    this._invalidatePlans();
  },
  async deleteMission(missionId) {
    const { error } = await sb.from("missions").delete().eq("id", missionId);
    if (error) throw error;
    this._invalidatePlans();
  },

  /* Move a mission (or a copy of it) to another board on its own date — the
     mission card's quick panel. `number` renames it on the way when given.
     Move: the row itself changes board, so its id, history stamps and Realtime
     echo stay one row; its crew are this board's people, who can't be on
     another board's mission, so their assignments to it are removed (Standby).
     The mission is written FIRST, so a number clash on the target fails before
     anyone is taken off it. Copy: a new row on the target, the original and its
     crew untouched. Returns the id of the mission now on the target board. */
  async moveMissionToBoard(missionId, { targetBoardId, number, copy = false }) {
    const updatedBy = await this._currentEmail();
    let row, attempt;
    if (copy) {
      const { data: src, error: sErr } = await sb.from("missions").select("*").eq("id", missionId).single();
      if (sErr) throw sErr;
      row = {
        board_id: targetBoardId, plan_date: src.plan_date, number: number || src.number, host: src.host, customer: src.customer,
        shift: src.shift, start_time: src.start_time, end_time: src.end_time, engineer_id: src.engineer_id,
        ppe: src.ppe, remark: src.remark, hidden: false, updated_by: updatedBy,
      };
      attempt = (r) => sb.from("missions").insert(r).select("id").single();
    } else {
      row = { board_id: targetBoardId, hidden: false, updated_at: new Date().toISOString(), updated_by: updatedBy };
      if (number) row.number = number;
      attempt = (r) => sb.from("missions").update(r).eq("id", missionId);
    }
    // same optional-column shedding as saveMission (remark / hidden / updated_by
    // may predate their migrations on an older database)
    let error, data;
    for (let i = 0; i < 4; i++) {
      ({ error, data } = await attempt(row));
      if (!error) break;
      const missingCol = this._missingColumnFromError(error);
      if (!missingCol || !(missingCol in row)) break;
      const { [missingCol]: _drop, ...rest } = row;
      row = rest;
    }
    if (error) throw this._friendlyMissionError(error);
    if (!copy) {
      const { error: aErr } = await sb.from("assignments").delete().eq("mission_id", missionId);
      if (aErr) throw aErr;
    }
    this._invalidatePlans();
    return copy ? data && data.id : missionId;
  },

  /* ---------- weekend "Add Mission" import ---------- */
  /* most recent weekday (strictly before `beforeDate`) that has missions on this board */
  async findLatestWeekdayMissionDate(boardId, beforeDate) {
    const { data, error } = await sb
      .from("missions").select("plan_date")
      .eq("board_id", boardId).lt("plan_date", beforeDate)
      .order("plan_date", { ascending: false }).limit(60);
    if (error) throw error;
    return [...new Set((data || []).map((r) => r.plan_date))].find((d) => !isNonWorkingDate(d, boardId)) || null;
  },
  async getMissionsForDate(boardId, date) {
    const { data, error } = await sb
      .from("missions").select("*").eq("board_id", boardId).eq("plan_date", date).order("number");
    if (error) throw error;
    return (data || []).map((m) => ({
      id: m.id, number: m.number, host: m.host, customer: m.customer, shift: m.shift, hostUnconfirmed: !!m.host_unconfirmed,
      startTime: hhmm(m.start_time), endTime: hhmm(m.end_time), engineerId: m.engineer_id, ppe: m.ppe || "",
      hidden: !!m.hidden,
    }));
  },
  /* copy chosen missions (definitions only, no member assignments) onto targetDate.
     Returns how many were actually added vs. skipped because that number+shift
     already exists on the target date. */
  async importMissions(boardId, targetDate, missionIds) {
    if (!missionIds.length) return { added: 0, skipped: 0 };
    const { data: rows, error } = await sb.from("missions").select("*").in("id", missionIds);
    if (error) throw error;
    const inserts = rows.map((m) => ({
      board_id: boardId, plan_date: targetDate, number: m.number, host: m.host, customer: m.customer,
      shift: m.shift, start_time: m.start_time, end_time: m.end_time, engineer_id: m.engineer_id, ppe: m.ppe,
      remark: m.remark, hidden: false,   // an explicitly imported mission is always visible
      host_unconfirmed: this._carryNeedsHostConfirm(boardId, m),   // always named: see applyCarry
    }));
    const before = await sb.from("missions").select("id", { count: "exact", head: true }).eq("board_id", boardId).eq("plan_date", targetDate);
    await this._upsertMissionsGuarded(inserts);
    const after = await sb.from("missions").select("id", { count: "exact", head: true }).eq("board_id", boardId).eq("plan_date", targetDate);
    const added = (after.count || 0) - (before.count || 0);
    return { added, skipped: inserts.length - added };
  },

  /* ---------- hide/unhide missions (declutter without deleting) ---------- */
  /* Hiding a mission that still has people on it first returns them to Standby
     (their assignments for this mission are deleted outright, not moved to a
     zone - "unassigned" is exactly what Standby already means) so nobody
     becomes invisible and the stats stay truthful. missionIds are already
     date-scoped (each day has its own mission rows), so this only ever touches
     the day the mission belongs to. */
  async setMissionsHidden(missionIds, hidden) {
    if (!missionIds.length) return;
    if (hidden) {
      const { error: aErr } = await sb.from("assignments").delete().in("mission_id", missionIds);
      if (aErr) throw aErr;
    }
    const updatedBy = await this._currentEmail();
    let { error } = await sb.from("missions").update({ hidden, updated_by: updatedBy }).in("id", missionIds);
    if (error && this._missingColumnFromError(error) === "updated_by") {
      ({ error } = await sb.from("missions").update({ hidden }).in("id", missionIds));
    }
    if (error) {
      const missingCol = this._missingColumnFromError(error);
      if (missingCol === "hidden") {
        throw new Error("Hiding missions needs a one-time database update (migration-2026-08-13-hidden-missions.sql) before it can be used.");
      }
      throw error;
    }
    this._invalidatePlans();
  },

  /* Highlight one mission on its day, or clear it with highlight = null.
     highlight is "new" (new customer), "focus" (focus activity), "short" (not
     enough manpower) or "other", which carries a short note. Nothing else copies it: Carry over, Duplicate,
     Copy to board and Copy from weekday all start without one, so a highlight
     belongs to the day it was set on. A move keeps it (same row). */
  async setMissionHighlight(missionId, highlight, note) {
    const row = { highlight: highlight || null, highlight_note: highlight === "other" ? (note || "").trim().slice(0, 40) || null : null };
    const updatedBy = await this._currentEmail();
    let { error } = await sb.from("missions").update({ ...row, updated_by: updatedBy }).eq("id", missionId);
    if (error && this._missingColumnFromError(error) === "updated_by") {
      ({ error } = await sb.from("missions").update(row).eq("id", missionId));
    }
    if (error) {
      const missingCol = this._missingColumnFromError(error);
      if (missingCol === "highlight" || missingCol === "highlight_note") {
        throw new Error("Highlighting missions needs a one-time database update (migration-2026-10-28-mission-highlight.sql) before it can be used.");
      }
      // a database that has the columns but not this reason yet (check_violation)
      if (error.code === "23514" && /missions_highlight_kind/.test(error.message || "")) {
        throw new Error("This reason needs a one-time database update (migration-2026-10-28b-highlight-not-enough-manpower.sql) before it can be used.");
      }
      throw error;
    }
    this._invalidatePlans();
  },

  /* Make one person the head of a mission's crew, or clear it with employeeId = null. One column,
     so a new head replaces the old one. The database refuses a head who is not on the mission that
     day, and clears the head when they leave it (migration-2026-11-16-mission-crew-head.sql). */
  async setMissionLead(missionId, employeeId) {
    const row = { lead_employee_id: employeeId || null };
    const updatedBy = await this._currentEmail();
    let { error } = await sb.from("missions").update({ ...row, updated_by: updatedBy }).eq("id", missionId);
    if (error && this._missingColumnFromError(error) === "updated_by") {
      ({ error } = await sb.from("missions").update(row).eq("id", missionId));
    }
    if (error) {
      if (this._missingColumnFromError(error) === "lead_employee_id") {
        throw new Error("Setting a Leader needs a one-time database update (migration-2026-11-16-mission-crew-head.sql) before it can be used.");
      }
      if (error.code === "23514" && /missions_lead_on_crew/.test(error.message || "")) {
        this._invalidatePlans();
        throw new Error("They are no longer on this mission's crew, so they can't be its Leader. The board has been refreshed.");
      }
      throw error;
    }
    this._invalidatePlans();
  },

  /* ---------- per-date working/non-working override (per board) ---------- */
  /* Force `date` on `boardId` to working or non-working. If the requested state
     already matches the board's default weekend config, we just drop any override;
     otherwise we store one. Turning a day non-working clears that board's missions
     for the day so it starts empty like a weekend. */
  async setDayWorking(boardId, date, isWorking) {
    const matchesDefault = isWorking === !isWeekendDate(date, boardId);
    if (matchesDefault) {
      const { error } = await sb.from("day_overrides")
        .delete().eq("board_id", boardId).eq("override_date", date);
      if (error) throw error;
    } else {
      const { error } = await sb.from("day_overrides").upsert(
        { board_id: boardId, override_date: date, is_working: isWorking },
        { onConflict: "board_id,override_date" });
      if (error) throw error;
    }
    if (!isWorking) {
      const { error: delErr } = await sb.from("missions").delete().eq("board_id", boardId).eq("plan_date", date);
      if (delErr) throw delErr;
    }
    await this._loadOverrides();
  },

  /* ---------- lock/unlock a finished day's board (view-only for everyone) ---------- */
  /* Locking never creates a new row type — it sets locked_by/locked_at on the
     same plan_days row the auto-seed marker lives on, and never deletes that
     row, so unlocking can't re-arm the "adjusted board disappears" bug. */
  async lockDay(boardId, date) {
    const { data: { session } } = await sb.auth.getSession();
    const email = (session && session.user && session.user.email) || "unknown";
    const { error } = await sb.from("plan_days").upsert(
      { board_id: boardId, plan_date: date, locked_by: email, locked_at: new Date().toISOString() },
      { onConflict: "board_id,plan_date" });
    if (error) {
      if (this._missingColumnFromError(error) || this._planDaysMissing(error)) {
        throw new Error("Locking a board needs a one-time database update (migration-2026-08-14b-plan-day-locks.sql) before it can be used.");
      }
      throw error;
    }
    await this._loadLocks();
  },
  async unlockDay(boardId, date) {
    const { error } = await sb.from("plan_days")
      .update({ locked_by: null, locked_at: null })
      .eq("board_id", boardId).eq("plan_date", date);
    if (error) throw error;
    await this._loadLocks();
  },

  async saveEmployee(employeeId, vals) {
    const name = vals.name.trim();
    const existing = employeeId ? this.data.employees.find((e) => e.id === employeeId) : null;
    // The name is the FULL name only; the TRIGO ID has its own field. Checked for a new
    // person and whenever the name is changed — someone saved earlier under a short name
    // can still be edited (phone, board, ...) without being forced to retype it.
    if (!existing || existing.name.trim() !== name) {
      const why = EmployeeId.checkFullName(name);
      if (why) throw new Error(why);
    }
    const trigoId = vals.trigoId === undefined ? undefined : EmployeeId.normalizeTrigoId(vals.trigoId);
    if (trigoId === null) throw new Error('The TRIGO ID must be the letter T and digits, like T329.');
    // Two people may share a name only when both have a TRIGO ID to tell them apart
    // (checked against the synced cache, not a hard DB constraint — the soft rule keeps
    // a real pair of namesakes from ever needing their records merged). An ID is unique.
    const finalId = trigoId === undefined ? (existing ? existing.trigoId : "") : trigoId;
    if (EmployeeId.nameClash(this.data.employees, name, finalId, employeeId)) {
      throw new Error(`An employee named "${name}" already exists. Give each of them their TRIGO ID to tell them apart.`);
    }
    const idOwner = trigoId ? EmployeeId.idClash(this.data.employees, trigoId, employeeId) : null;
    if (idOwner) throw new Error(`The TRIGO ID ${trigoId} already belongs to ${idOwner.name}.`);
    // name is the Thai name (employees.name_th, required); the English name is optional and blank clears it
    const nameEn = vals.nameEn === undefined ? undefined : String(vals.nameEn).replace(/\s+/g, " ").trim();
    const baseRow = { name_th: name, ...(nameEn === undefined ? {} : { name_en: nameEn || null }), contract: vals.contract, area_id: vals.areaId, board_id: vals.boardId };
    // newest optional columns first, falling back to fewer columns if a migration
    // hasn't been run yet on this database — so saves keep working either way
    // added_on: blank on a NEW employee is left out so the column default (today)
    // applies; blank on an edit clears it ("counted on every date")
    const addedRow = (employeeId || vals.addedOn) ? { added_on: vals.addedOn || null } : {};
    const trigoRow = (trigoId !== undefined && (employeeId || trigoId)) ? { trigo_id: trigoId || null } : {};
    const withStart = { ...baseRow, position: vals.position || null, phone: vals.phone || null, start_date: vals.startDate || null };
    const candidates = [
      ...(Object.keys(trigoRow).length ? [{ ...withStart, ...addedRow, ...trigoRow }] : []),
      ...(addedRow.added_on !== undefined ? [{ ...withStart, ...addedRow }] : []),
      withStart,
      { ...baseRow, position: vals.position || null, phone: vals.phone || null },
      { ...baseRow, position: vals.position || null },
      baseRow,
    ];
    // on-call terms (Daily / Monthly / not set): cleared for a permanent person. Tried first on every
    // candidate, and dropped like the other new columns when migration-2026-11-27 hasn't been run.
    const termsRow = vals.oncallTerms === undefined ? null
      : { oncall_terms: vals.contract === "oncall" && (vals.oncallTerms === "daily" || vals.oncallTerms === "monthly") ? vals.oncallTerms : null };
    if (termsRow) candidates.unshift(...candidates.map((c) => ({ ...c, ...termsRow })));
    const attempt = (row) => employeeId
      ? sb.from("employees").update(row).eq("id", employeeId)
      : sb.from("employees").insert(row);
    let error;
    for (const row of candidates) {
      ({ error } = await attempt(row));
      if (!error || !/column/i.test(error.message || "")) break;
      // a start date someone typed must never be dropped silently by the fallback
      if (vals.startDate && this._missingColumnFromError(error) === "start_date") {
        throw new Error("Start dates need a one-time database update (migration-2026-10-02-start-date.sql) before they can be saved.");
      }
      if (vals.addedOn && this._missingColumnFromError(error) === "added_on") {
        throw new Error("The 'added to board' date needs a one-time database update (migration-2026-10-02b-added-on.sql) before it can be saved.");
      }
      if (trigoId && this._missingColumnFromError(error) === "trigo_id") {
        throw new Error("TRIGO IDs need a one-time database update (migration-2026-10-03-trigo-id.sql) before they can be saved.");
      }
      if (termsRow && termsRow.oncall_terms && this._missingColumnFromError(error) === "oncall_terms") {
        throw new Error(ONCALL_TERMS_MIGRATION);
      }
    }
    if (error) {
      if (error.code === "23505" && /trigo/i.test(error.message || "")) throw new Error(`The TRIGO ID ${trigoId} is already used by another employee.`);
      throw error;
    }
    await this._loadEmployees();
  },
  /* The single way an employee goes on/off the roster — the Manpower List's
     Status column, the right-click menu and the Edit Employee modal all land
     here. Flips `active` rather than deleting the row: a hard DELETE cascades
     (assignments.employee_id references employees(id) on delete cascade —
     schema.sql) and silently wipes every past mission/zone assignment for that
     person, which is exactly the "rewrites finished plans" problem this
     exists to avoid.

     There is deliberately no pre-migration fallback. The earlier archive
     helpers (removed) fell back to that hard DELETE when the `active` column was
     missing, which meant the one path that was supposed to protect history
     could destroy it instead. Failing with a clear "run the migration"
     message is strictly better than silently doing the destructive thing. */
  /* `reason` (only when turning someone off): "resigned" marks a leaver (employees.exit_reason,
     migration-2026-11-04); anything else is "inactive for now" and stores no reason. Turning
     someone on clears it. A person who is already off keeps the date they have; picking Resigned
     for them only adds the reason (a bulk Deactivate over a mixed selection), and "inactive for
     now" never takes a reason away. */
  async setEmployeesActive(ids, active, reason) {
    if (!ids.length) return;
    const resigned = !active && reason === "resigned";
    if (resigned && !this.data.features.exitReason) {
      throw new Error("Resigned needs a one-time database update (migration-2026-11-04-employee-exit.sql) before it can be used.");
    }
    // Turning someone off stamps today as the first day they are off the roster
    // (deactivated_on), so every earlier day keeps them; turning them on clears it.
    let targets = ids;
    let patch = { active: true, deactivated_on: null, exit_reason: null };
    const alreadyOff = [];
    if (!active) {
      targets = ids.filter((id) => { const e = this.data.employees.find((x) => x.id === id); return !e || e.active !== false; });
      if (resigned) for (const id of ids) { const e = this.data.employees.find((x) => x.id === id); if (e && e.active === false && e.exitReason !== "resigned") alreadyOff.push(id); }
      patch = { active: false, deactivated_on: todayStrISO(), exit_reason: resigned ? "resigned" : null };
    }
    if (!targets.length && !alreadyOff.length) return;
    // a column whose migration has not been run yet is left out of the update, one at a time
    const send = async (rows, ids2) => {
      let body = { ...rows };
      for (;;) {
        const { error } = await sb.from("employees").update(body).in("id", ids2);
        if (!error) return null;
        const col = this._missingColumnFromError(error);
        if (col && col in body && Object.keys(body).length > 1) { delete body[col]; continue; }
        return error;
      }
    };
    let error = targets.length ? await send(patch, targets) : null;
    if (!error && alreadyOff.length) error = await send({ exit_reason: "resigned" }, alreadyOff);
    if (error) {
      if (this._missingColumnFromError(error) === "active") {
        throw new Error('Run supabase/migration-2026-08-23-employee-active.sql in the Supabase SQL editor to use Active/Inactive.');
      }
      throw error;
    }
    await this._loadEmployees();
  },
  /* bulk-set the position of one or many employees */
  async setEmployeesPosition(ids, position) {
    if (!ids.length) return;
    const { error } = await sb.from("employees").update({ position: position || null }).in("id", ids);
    if (error) {
      if (/position/i.test(error.message || "") && /column/i.test(error.message || "")) {
        throw new Error("Employee positions need a one-time database update (migration-2026-07-16-position.sql) before they can be saved.");
      }
      throw error;
    }
    await this._loadEmployees();
  },
  /* bulk-set the contract type of one or many employees. terms (on-call only): "daily" | "monthly" sets
     the on-call terms too; left out, an on-call person keeps theirs. Permanent always clears them. */
  async setEmployeesContract(ids, contract, terms) {
    if (!ids.length) return;
    const patch = { contract };
    if (contract !== "oncall") patch.oncall_terms = null;
    else if (terms === "daily" || terms === "monthly") patch.oncall_terms = terms;
    let { error } = await sb.from("employees").update(patch).in("id", ids);
    if (error && this._missingColumnFromError(error) === "oncall_terms") {
      if (patch.oncall_terms) throw new Error(ONCALL_TERMS_MIGRATION);
      ({ error } = await sb.from("employees").update({ contract }).in("id", ids));   // before the migration: the contract alone
    }
    if (error) throw error;
    await this._loadEmployees();
  },
  /* bulk-set the service area of one or many employees */
  async setEmployeesArea(ids, areaId) {
    if (!ids.length) return;
    const { error } = await sb.from("employees").update({ area_id: areaId }).in("id", ids);
    if (error) throw error;
    await this._loadEmployees();
  },
  async moveEmployeeToBoard(employeeId, targetBoardId, date) {
    // a move for good ends any loan from that day: they now belong there
    await this.endLoans([employeeId], date);
    await sb.from("assignments").delete().eq("employee_id", employeeId).eq("plan_date", date);
    await this._clearForecastPlacements([employeeId], date);
    const { error } = await sb.from("employees").update({ board_id: targetBoardId }).eq("id", employeeId);
    if (error) throw error;
    this._invalidatePlans();
    await this._loadEmployees();
  },
  /* bulk move-to-board (Manpower List multi-select) — same date-scoped assignment
     clear as the single-employee version, just batched. Skips ids already on
     targetBoardId: a mixed-board selection moved to one of its own boards would
     otherwise still wipe that day's assignment for the employees who don't move. */
  async moveEmployeesToBoard(ids, targetBoardId, date) {
    const movingIds = ids.filter((id) => {
      const e = this.data.employees.find((x) => x.id === id);
      return e && e.boardId !== targetBoardId;
    });
    if (!movingIds.length) return;
    await this.endLoans(movingIds, date);   // as moveEmployeeToBoard
    await sb.from("assignments").delete().in("employee_id", movingIds).eq("plan_date", date);
    await this._clearForecastPlacements(movingIds, date);
    const { error } = await sb.from("employees").update({ board_id: targetBoardId }).in("id", movingIds);
    if (error) throw error;
    this._invalidatePlans();
    await this._loadEmployees();
  },

  /* A forecast placement belongs to the old board's forecast mission — moving
     the person to another board takes them off it for the date on screen,
     same as their confirmed assignment above. Best-effort. */
  async _clearForecastPlacements(ids, date) {
    if (!this.data.features.forecast || !ids.length) return;
    const { error } = await sb.from("forecast_assignments").delete().in("employee_id", ids).eq("plan_date", date);
    if (error) console.warn("forecast placement not cleared on board move:", error.message || error);
    this._invalidateForecast();
  },

  /* ---------- bulk edit by file (Manpower List -> Bulk edit) ----------
     `plan` is what bulk-edit.js's planEmployees() produced and the person
     reviewed; only its "update" rows (and, when asked, its "create" rows) are
     written. There is no transaction across rows in this client, so the safety
     is elsewhere: the plan is fully validated first, every failure is reported
     per row instead of aborting the batch, and the whole thing is idempotent -
     re-uploading the same file only changes what still differs.
     Board moves go through moveEmployeesToBoard (so the day on screen is
     cleared exactly as a single move does) and Active/Inactive through
     setEmployeesActive; everything else is one UPDATE per person. Returns
     { updated, created, failed:[{rowNumber, name, message}] }. */
  async applyEmployeeImport(plan, { moveDate, createNew = false } = {}) {
    const rows = (plan && plan.rows) || [];
    const updates = rows.filter((r) => r.kind === "update");
    const creates = createNew ? rows.filter((r) => r.kind === "create") : [];
    const failed = [];
    const bad = new Set();
    const fail = (r, e) => { bad.add(r.rowNumber); failed.push({ rowNumber: r.rowNumber, name: r.name, message: (e && e.message) || String(e) }); };

    // 1. board moves, one call per destination board
    const moves = new Map();
    for (const r of updates) if (r.patch.boardId) { if (!moves.has(r.patch.boardId)) moves.set(r.patch.boardId, []); moves.get(r.patch.boardId).push(r); }
    for (const [boardId, group] of moves) {
      try { await this.moveEmployeesToBoard(group.map((r) => r.id), boardId, moveDate); }
      catch (e) { group.forEach((r) => fail(r, e)); }
    }
    // 2. Active / Inactive, one call per direction
    for (const flag of [false, true]) {
      const group = updates.filter((r) => r.patch.active === flag && !bad.has(r.rowNumber));
      if (!group.length) continue;
      try { await this.setEmployeesActive(group.map((r) => r.id), flag); }
      catch (e) { group.forEach((r) => fail(r, e)); }
    }
    // 3. the other fields: one UPDATE per person, a few at a time
    const nz = (v) => (v === "" || v === undefined ? null : v);
    const friendly = (e) => (e && e.code === "23505" && /trigo/i.test(e.message || "") ? new Error("That TRIGO ID is already used by another employee.")
      : this._missingColumnFromError(e) === "trigo_id" ? new Error("TRIGO IDs need a one-time database update (migration-2026-10-03-trigo-id.sql).")
      : this._missingColumnFromError(e) === "oncall_terms" ? new Error(ONCALL_TERMS_MIGRATION) : e);
    const dbPatch = (p) => {
      const o = {};
      if (p.name !== undefined) o.name_th = p.name;
      if (p.nameEn !== undefined) o.name_en = nz(p.nameEn);
      if (p.trigoId !== undefined) o.trigo_id = nz(p.trigoId);
      if (p.contract !== undefined) o.contract = p.contract;
      if (p.oncallTerms !== undefined) o.oncall_terms = nz(p.oncallTerms);
      if (p.position !== undefined) o.position = nz(p.position);
      if (p.phone !== undefined) o.phone = nz(p.phone);
      if (p.startDate !== undefined) o.start_date = nz(p.startDate);
      if (p.addedOn !== undefined) o.added_on = nz(p.addedOn);
      if (p.areaId !== undefined) o.area_id = p.areaId;
      return o;
    };
    const pool = async (items, fn, n = 5) => {
      let i = 0;
      await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
        while (i < items.length) { const item = items[i++]; await fn(item); }
      }));
    };
    await pool(updates.filter((r) => !bad.has(r.rowNumber)), async (r) => {
      const patch = dbPatch(r.patch);
      if (!Object.keys(patch).length) return;
      const { error } = await sb.from("employees").update(patch).eq("id", r.id);
      if (error) fail(r, friendly(error));
    });
    // 4. new people. A blank "on the board from" is left out so the column default (today) applies.
    await pool(creates, async (r) => {
      const c = r.create;
      const row = { name_th: c.name, name_en: nz(c.nameEn), trigo_id: nz(c.trigoId), contract: c.contract, position: nz(c.position), phone: nz(c.phone), start_date: nz(c.startDate), area_id: c.areaId, board_id: c.boardId };
      if (c.addedOn) row.added_on = c.addedOn;
      if (c.oncallTerms) row.oncall_terms = c.oncallTerms;
      if (c.active === false) row.active = false;
      const { error } = await sb.from("employees").insert(row);
      if (error) fail(r, friendly(error));
    });
    await this._loadEmployees();
    this._invalidatePlans();
    return {
      updated: updates.filter((r) => !bad.has(r.rowNumber)).length,
      created: creates.filter((r) => !bad.has(r.rowNumber)).length,
      failed,
    };
  },

  async createBoard(name, weekendDays) {
    const { data, error } = await sb.from("boards")
      .insert({ name, weekend_days: weekendDays || [0, 6] }).select("*").single();
    if (error) throw error;
    await this._loadBoards();
    return data.id;
  },
  async renameBoard(boardId, name) {
    const { error } = await sb.from("boards").update({ name }).eq("id", boardId);
    if (error) throw error;
    await this._loadBoards();
  },
  /* which days of the week are this board's normal weekend — set once at
     board creation (see createBoard) and, until now, never editable after
     that. An empty array is valid and means "no weekly day off" (a board
     that runs every day); it's the caller's job to confirm that's intended,
     not this function's. */
  async saveBoardWeekendDays(boardId, weekendDays) {
    const { error } = await sb.from("boards").update({ weekend_days: weekendDays }).eq("id", boardId);
    if (error) throw error;
    await this._loadBoards();
  },

  /* Everything on the board (missions, plans, overrides, forecasts) goes with
     it via ON DELETE CASCADE; RLS lets this through only with `boarddelete`. */
  async deleteBoard(boardId) {
    const { data, error } = await sb.from("boards").delete().eq("id", boardId).select("id");
    if (error) throw error;
    if (!data || !data.length) throw new Error("The board was not deleted — your role may not be allowed to delete boards.");
    await this._loadBoards();
  },

  async saveEngineerField(id, field, value) {
    const { error } = await sb.from("engineers").update({ [field]: value }).eq("id", id);
    if (error) throw error;
    await this._loadEngineers();
    await this._loadDirectory();
  },
  /* Adding an engineer means naming an account: everyone with the Engineer role
     is on the list already, and this is for the manager or admin who also runs
     missions of their own. ensureEngineerForProfile is idempotent, so adding
     somebody who is already there is a no-op rather than a duplicate. */
  async addEngineer(profileId) {
    if (!profileId) throw new Error("Pick the person to add.");
    return this.ensureEngineerForProfile(profileId);
  },
  async deleteEngineer(id) {
    const { error } = await sb.from("engineers").delete().eq("id", id);
    if (error) throw error;
    await this._loadEngineers();
    await this._loadDirectory();
  },

  async saveAreaField(id, field, value) {
    const { error } = await sb.from("service_areas").update({ [field]: value }).eq("id", id);
    if (error) throw error;
    await this._loadAreas();
  },
  /* Settings → Service areas asks for the name and colour first, so the row is
     born with them rather than as a "New Area" placeholder that gets renamed in
     a second write (which could fail and leave the placeholder behind). With no
     arguments it still adds the old placeholder. */
  /* An area's home base: its Google Maps link, its pin ({ lat, lng, pinSource }, all null = no pin) and its reach
     rings ({ inner, outer } in km, null for the default; undefined leaves them). Throws "migration" when the database
     has not run migration-2026-12-02-area-pins.sql (the columns are missing). */
  async saveAreaLocation(id, { mapUrl, pin, rings }) {
    const row = { map_url: String(mapUrl || "").trim() || null };
    if (pin !== undefined) Object.assign(row, { lat: pin ? pin.lat : null, lng: pin ? pin.lng : null, pin_source: pin ? pin.pinSource : null });
    if (rings !== undefined) Object.assign(row, { ring_inner_km: rings && rings.inner != null ? rings.inner : null, ring_outer_km: rings && rings.outer != null ? rings.outer : null });
    const { error } = await sb.from("service_areas").update(row).eq("id", id);
    if (error) {
      if (this._missingColumnFromError(error)) { const e = new Error("migration"); e.code = "migration"; throw e; }
      throw error;
    }
    await this._loadAreas();
  },
  async addArea(name, color) {
    const { error } = await sb.from("service_areas").insert({ name: (name || "").trim() || "New Area", color: color || "#9ca3af" });
    if (error) throw error;
    await this._loadAreas();
  },
  async deleteArea(id) {
    const { error } = await sb.from("service_areas").delete().eq("id", id);
    if (error) throw error;
    await this._loadAreas();
  },

  /* ---------- daily stats range (Overview Trend + History charts) ---------- */
  /* Two bulk queries (not one per day) covering `boardIds` over
     [fromDate, toDate] inclusive. Returns { [boardId]: { [date]: { assigned,
     leave, headcount, oncallAssigned, oncallLeave, oncallHeadcount,
     missions, staffedMissions, byEngineer, holiday } } } with
     an entry for EVERY calendar date in range — working day, weekend, and
     holiday alike. Different charts need different subsets of dates (the
     utilization trend skips non-working days; the on-call availability trend
     skips only each board's weekly weekend, deliberately keeping holidays —
     see renderOverview() in app.js), so the "which dates count" decision is
     made by each chart at render time, not baked in here.
     `missions` counts the missions (hidden ones left out) on that board+date,
     staffed or not: 0 means nobody planned the board that day, and the History /
     Trend charts leave such a board-day out ("not planned") rather than count its
     whole roster as Standby.
     `staffedMissions` counts the missions on that board+date that have at
     least one (active, non-hidden) person on them, and `byEngineer` breaks
     those same missions down as { [engineerId|""]: { missions, crew,
     permCrew, oncallCrew } } — "" being missions with no engineer set,
     permCrew+oncallCrew always summing to crew. Both feed the History
     charts; an EMPTY mission counts for neither, since "a mission nobody
     was sent to" is not deployment.
     `leaveBy` splits `leave` by type ({ annual, sick, business, unpaid,
     exchange }), and `leaveEmp` / `oncallEmp` say WHO was on leave (and on
     which type) and which on-call people were on a mission: History's Leave
     and On-call views and their name lists. `roster`, `workEmp` and
     `nightEmp` say who was on the board, on a mission and on a night
     mission (Worked : Leave and the People table), `crews` lists the people on
     each staffed mission (the newcomer-only flag), `areaCrew` the crew by the
     service area of the mission's host (Boards & areas), and each `byEngineer`
     entry also counts its `nightMissions` and missions per host (`hosts`)
     for the one-engineer view.
     Caveats (surfaced in the UI, not hidden here): headcount/oncallHeadcount
     use each employee's CURRENT board membership - board moves aren't tracked
     historically - but only from the day they were added to the app
     (employees.added_on), so a bulk add never rewrites earlier days, and
     only until the day they were deactivated (employees.deactivated_on) - and
     hidden missions on that date are excluded from `assigned`/`oncallAssigned`, matching what the board
     itself shows today. `byEngineer` is the one genuinely historical
     dimension in here: engineer_id lives on the mission row for that date,
     so it is who actually ran the job, not who runs it now. */
  async getUtilizationRange(boardIds, fromDate, toDate) {
    if (!boardIds.length) return {};
    const [missionRows, assignRows] = await Promise.all([
      fetchAllPages(() => sb.from("missions").select("id, board_id, plan_date, hidden, engineer_id, shift, host")
        .in("board_id", boardIds).gte("plan_date", fromDate).lte("plan_date", toDate)),
      fetchAllPages(() => sb.from("assignments").select("employee_id, plan_date, mission_id, zone")
        .gte("plan_date", fromDate).lte("plan_date", toDate)),
    ]);

    const missionBoard = new Map();      // mission id -> board id
    const missionDate = new Map();       // mission id -> plan date
    const missionEngineer = new Map();   // mission id -> engineer id ("" = none set)
    const missionHidden = new Set();     // mission ids that are hidden on their date
    const missionNight = new Set();      // mission ids on the night shift
    const missionHost = new Map();       // mission id -> host
    for (const m of missionRows) {
      if (m.shift === "night") missionNight.add(m.id);
      missionHost.set(m.id, m.host || "");
      missionBoard.set(m.id, m.board_id);
      missionDate.set(m.id, m.plan_date);
      missionEngineer.set(m.id, m.engineer_id || "");
      if (m.hidden) missionHidden.add(m.id);
    }
    // A deactivated employee drops out from the day they were deactivated, and a
    // date BEFORE that is a record of who was actually there, so it keeps showing
    // them (rosterOn: the same rule as onRoster() in app.js). Applied per DATE:
    // keying it once on the window's end made deactivating someone today shrink the
    // headcount of every earlier day in the History / sparkline window, and counting
    // every deactivated person on every past date (the rule before deactivated_on)
    // made a day that read 100% when it happened read about 90% the day after.
    const today = todayStrISO();
    const empById = new Map(this.data.employees.map((e) => [e.id, e]));
    const isActiveEmp = (id, date) => { const e = empById.get(id); return e ? this.rosterOn(e, date) : date < today; };
    const empBoard = new Map(this.data.employees.map((e) => [e.id, e.boardId]));
    const empContract = new Map(this.data.employees.map((e) => [e.id, e.contract]));
    // An employee only counts from the day they were added to the app
    // (employees.added_on; blank = always counted), so people added later
    // don't inflate headcount — and therefore Standby — for earlier days.
    // Same per-day rule as onRoster() in app.js.
    const empAddedOn = new Map(this.data.employees.filter((e) => e.addedOn).map((e) => [e.id, e.addedOn]));
    const isCounted = (id, date) => isActiveEmp(id, date) && !(empAddedOn.has(id) && empAddedOn.get(id) > date);
    // by the board each person worked on that DATE (a loan moves them for its days)
    const headcountOn = (boardId, date) => this.data.employees.filter((e) => this.boardOn(e, date) === boardId && isCounted(e.id, date));

    // seed every calendar date for every requested board so each chart has a
    // full axis to work from, even on dates with zero assignments
    const result = Object.fromEntries(boardIds.map((id) => [id, {}]));
    for (let d = fromDate; d <= toDate; d = addDaysISO(d, 1)) {
      for (const boardId of boardIds) {
        const emps = headcountOn(boardId, d);
        result[boardId][d] = {
          roster: emps.map((e) => e.id),   // who was on this board that day (Worked : Leave's available days)
          workEmp: {},                     // { employeeId: 1 } — on a (non-hidden) mission that day
          nightEmp: {},                    // { employeeId: 1 } — on a night mission that day
          hostEmp: {},                     // { employeeId: host } — the host of their mission that day (Overview map over a period)
          assigned: 0, leave: 0, headcount: emps.length,
          oncallAssigned: 0, oncallLeave: 0, oncallHeadcount: emps.filter((e) => e.contract === "oncall").length,
          missions: 0, staffedMissions: 0, byEngineer: {},
          leaveBy: Object.fromEntries(ZONES.map((z) => [z, 0])),   // leave by type: sums to `leave`
          leaveEmp: {},    // { employeeId: leave type } — who was on leave that day
          oncallEmp: {},   // { employeeId: 1 } — on-call people on a (non-hidden) mission that day
          crews: [],       // one list of employee ids per staffed mission that day (People: "newcomer-only mission")
          areaCrew: {},    // { areaId|"": { crew, ownArea } }: crew on missions whose HOST sits in that service area, and how many of them are of that area (Boards & areas)
          holiday: isNonWorkingDate(d, boardId),   // weekend or holiday override: unassigned permanent staff are off, not on standby
        };
      }
    }
    // a board with no mission at all on a date was not planned that day
    for (const m of missionRows) {
      if (m.hidden) continue;
      const bucket = result[m.board_id] && result[m.board_id][m.plan_date];
      if (bucket) bucket.missions++;
    }
    // A split day (migration-2026-12-13) is two rows for one person and date: the person still counts once, as on a
    // mission if either half is on a (non-hidden) mission, else as on leave. Mission rows go first so they win.
    const counted = new Set();
    const onMission = (a) => !!a.mission_id && !missionHidden.has(a.mission_id);
    const rowsInOrder = [...assignRows].sort((x, y) => Number(!onMission(x)) - Number(!onMission(y)));
    for (const a of rowsInOrder) {
      if (!isCounted(a.employee_id, a.plan_date)) continue;   // keep the numerator consistent with the headcount denominator above
      const isOncall = empContract.get(a.employee_id) === "oncall";
      const once = a.employee_id + "|" + a.plan_date;
      const again = counted.has(once);
      if (a.mission_id) {
        // Bucket by the MISSION's own board, not the employee's current one —
        // a mission that ran on Rayong on this date belongs to Rayong's trend
        // regardless of which board the employee is on today. Using the
        // employee's current board here used to require the two to match and
        // silently dropped the assignment otherwise ("employee has since
        // moved boards"), which could zero out an entire board's trend if
        // its whole current roster had since been reassigned.
        if (missionHidden.has(a.mission_id)) continue;
        const boardId = missionBoard.get(a.mission_id);
        const bucket = boardId && result[boardId] && result[boardId][a.plan_date];
        if (!bucket) continue;
        if (!again) bucket.assigned++;
        counted.add(once);
        bucket.workEmp[a.employee_id] = 1;
        if (missionHost.get(a.mission_id) && !bucket.hostEmp[a.employee_id]) bucket.hostEmp[a.employee_id] = missionHost.get(a.mission_id);
        if (missionNight.has(a.mission_id)) bucket.nightEmp[a.employee_id] = 1;
        if (isOncall) { if (!again) bucket.oncallAssigned++; bucket.oncallEmp[a.employee_id] = 1; }
      } else if (a.zone && ZONES.includes(a.zone)) {
        if (again) continue;   // the other half is on a mission, or is the leave already counted
        counted.add(once);
        // A leave/zone entry isn't tied to a mission, so its board comes from
        // the employee: the board they worked on that day (a loan), else their
        // CURRENT board (permanent board moves aren't tracked historically here).
        const emp = empById.get(a.employee_id);
        const boardId = emp ? this.boardOn(emp, a.plan_date) : empBoard.get(a.employee_id);
        const bucket = boardId && result[boardId] && result[boardId][a.plan_date];
        if (!bucket) continue;
        bucket.leave++;
        bucket.leaveBy[a.zone]++;
        bucket.leaveEmp[a.employee_id] = a.zone;
        if (isOncall) bucket.oncallLeave++;
      }
    }

    /* Second pass, per MISSION rather than per person: how many missions
       actually had someone on them, and how that splits by responsible
       engineer. Counted here and not in the loop above because the unit is
       the mission — incrementing per assignment would count a 5-person
       mission five times. A mission row is one card on one board on one
       date, so a mission NUMBER that runs both a day and a night shift is
       two missions here, exactly as the board and the single-day "By
       engineer" table already show it. */
    const hostArea = new Map(this.data.hosts.map((h) => [h.name, h.areaId || ""]));   // a mission's host (by name) -> its service area
    const empArea = new Map(this.data.employees.map((e) => [e.id, e.areaId]));
    const crewByMission = new Map();   // mission id -> {crew, permCrew, oncallCrew, ids}
    for (const a of assignRows) {
      if (!a.mission_id || !isCounted(a.employee_id, a.plan_date)) continue;
      if (missionHidden.has(a.mission_id)) continue;
      const m = crewByMission.get(a.mission_id) || { crew: 0, permCrew: 0, oncallCrew: 0, ids: [] };
      m.crew++;
      m.ids.push(a.employee_id);
      if (empContract.get(a.employee_id) === "oncall") m.oncallCrew++; else m.permCrew++;
      crewByMission.set(a.mission_id, m);
    }
    for (const [missionId, m] of crewByMission) {
      const boardId = missionBoard.get(missionId);
      const bucket = boardId && result[boardId] && result[boardId][missionDate.get(missionId)];
      if (!bucket) continue;
      bucket.staffedMissions++;
      bucket.crews.push(m.ids);
      const hostAreaId = hostArea.get(missionHost.get(missionId)) || "";
      const ac = bucket.areaCrew[hostAreaId] || (bucket.areaCrew[hostAreaId] = { crew: 0, ownArea: 0 });
      ac.crew += m.ids.length;
      if (hostAreaId) ac.ownArea += m.ids.filter((id) => empArea.get(id) === hostAreaId).length;
      const engId = missionEngineer.get(missionId) || "";
      const rec = bucket.byEngineer[engId] ||
        (bucket.byEngineer[engId] = { missions: 0, crew: 0, permCrew: 0, oncallCrew: 0, nightMissions: 0, hosts: {}, hostCrew: {} });
      rec.missions++;
      if (missionNight.has(missionId)) rec.nightMissions++;
      const host = missionHost.get(missionId);
      if (host) rec.hosts[host] = (rec.hosts[host] || 0) + 1;
      if (host) rec.hostCrew[host] = (rec.hostCrew[host] || 0) + m.crew;   // people at the host on this engineer's missions (the Engineers map over a period)
      rec.crew += m.crew;
      rec.permCrew += m.permCrew;
      rec.oncallCrew += m.oncallCrew;
    }
    return result;
  },

  /* ---------- per-employee utilization (Manpower List's 30D column, Worked : Leave) ---------- */
  /* Same two bulk queries as getUtilizationRange, bucketed by employee instead
     of by board. Returns { people, planned }:
       people[employeeId] = { workedDates:Set, leaveDates:Set, exchangeDates:Set,
                              workedOn:Map(date -> {board, night}), leaveZone:Map(date -> zone) }
       planned = Set of "boardId|date" for every board-day with at least one
                 non-hidden mission (a board-day nobody planned is "not planned").
     Raw date sets, not percentages, because the denominator is each employee's
     own board's working days, and only app.js knows the weekend / holiday rules.
     `planned` and `workedOn` are what lets app.js count Worked and Leave on
     PLANNED working days only, History's rule (the utilization column keeps
     its own rule and reads the plain sets). A hidden mission doesn't count as
     work; that's the only other exclusion — this is per-employee, so unlike
     getUtilizationRange there's no board-level headcount denominator that
     active status could throw off. */
  async getEmployeeUtilization(fromDate, toDate) {
    const [missionRows, assignRows] = await Promise.all([
      fetchAllPages(() => sb.from("missions").select("id, board_id, plan_date, hidden, shift")
        .gte("plan_date", fromDate).lte("plan_date", toDate)),
      fetchAllPages(() => sb.from("assignments").select("employee_id, plan_date, mission_id, zone")
        .gte("plan_date", fromDate).lte("plan_date", toDate)),
    ]);

    const missionHidden = new Set();
    const missionInfo = new Map();   // mission id -> {board, night}
    const planned = new Set();
    for (const m of missionRows) {
      if (m.hidden) { missionHidden.add(m.id); continue; }
      missionInfo.set(m.id, { board: m.board_id, night: m.shift === "night" });
      planned.add(m.board_id + "|" + m.plan_date);
    }
    const empBoard = new Map(this.data.employees.map((e) => [e.id, e.boardId]));

    const people = {};
    // exchangeDates: the Exchange Working Days among leaveDates (worked back, so not leave in Worked : Leave)
    const rec = (id) => (people[id] = people[id] || { workedDates: new Set(), leaveDates: new Set(), exchangeDates: new Set(), workedOn: new Map(), leaveZone: new Map() });
    for (const a of assignRows) {
      if (!empBoard.has(a.employee_id)) continue;   // employee record no longer exists at all
      if (a.mission_id) {
        // A mission worked is a mission worked, whichever board the employee
        // is on today — same fix as getUtilizationRange above (see its
        // comment): cross-checking against their CURRENT board here used to
        // silently drop the day from workedDates for anyone who's since
        // moved boards, undercounting exactly the person this 30D column
        // exists to show.
        if (missionHidden.has(a.mission_id)) continue;
        const r = rec(a.employee_id), info = missionInfo.get(a.mission_id);
        r.workedDates.add(a.plan_date);
        if (info) {
          const prev = r.workedOn.get(a.plan_date);
          r.workedOn.set(a.plan_date, { board: prev ? prev.board : info.board, night: !!(prev && prev.night) || info.night });
        }
      } else if (a.zone && ZONES.includes(a.zone)) {
        const r = rec(a.employee_id);
        r.leaveDates.add(a.plan_date);
        r.leaveZone.set(a.plan_date, a.zone);
        if (a.zone === "exchange") r.exchangeDates.add(a.plan_date);
      }
    }
    // a split day (migration-2026-12-13) with a leave half and a mission half is a day worked, as Overview counts it
    for (const r of Object.values(people)) {
      for (const d of r.workedDates) if (r.leaveDates.delete(d)) { r.leaveZone.delete(d); r.exchangeDates.delete(d); }
    }
    return { people, planned };
  },

  /* ---------- per-employee host history (Manpower List's Host Record tab) ---------- */
  /* Reads deployment_history (migration-2026-08-31), not assignments/missions
     directly — a hidden mission deletes its assignment rows outright (see
     setMissionsHidden) and a deleted mission cascades the same way, so a live
     join would lose exactly the history this tab exists to preserve.
     deployment_history is written once per (employee, date) the moment an
     assignment is made (see _writeDeploymentHistory / applyCarry) and
     never deleted by the board's normal hide/unassign/delete flows. Not
     date-bounded like the 30D util figure — this answers "which hosts has
     this person ever worked". Degrades to an empty history (instead of
     throwing) on a database that hasn't run the migration yet, so the tab
     reads "No mission history yet." rather than a raw Postgres error. */
  async getEmployeeHostHistory(employeeId) {
    const { data, error } = await sb.from("deployment_history")
      .select("plan_date, mission_number, host, customer")
      .eq("employee_id", employeeId)
      .order("plan_date", { ascending: false });
    if (error) {
      if (this._tableMissing(error)) return [];
      throw error;
    }
    return (data || []).map((r) => ({ date: r.plan_date, host: r.host, number: r.mission_number, customer: r.customer }));
  },

  /* ---------- per-employee notes (Note tab, employee_notes table) ---------- */
  /* Free-text remarks about an employee — not tied to any date, assignment or
     mission, unlike deployment_history. One row per note, newest first.
     Degrades to an empty list (instead of throwing) on a database that
     hasn't run migration-2026-09-16 yet. */
  async getEmployeeNotes(employeeId) {
    const { data, error } = await sb.from("employee_notes")
      .select("id, note, created_by, created_at")
      .eq("employee_id", employeeId)
      .order("created_at", { ascending: false });
    if (error) {
      if (this._tableMissing(error)) return [];
      throw error;
    }
    return (data || []).map((r) => ({ id: r.id, note: r.note, createdBy: r.created_by, createdAt: r.created_at }));
  },
  async addEmployeeNote(employeeId, note) {
    const createdBy = await this._currentEmail();
    const { error } = await sb.from("employee_notes").insert({ employee_id: employeeId, note, created_by: createdBy });
    if (error) throw error;
  },
  async deleteEmployeeNote(id) {
    const { error } = await sb.from("employee_notes").delete().eq("id", id);
    if (error) throw error;
  },

  /* ---------- host coverage (Overview's "Host coverage risk" module) ---------- */
  /* The inverse of getEmployeeHostHistory: for each host in the given list,
     how many days each employee has been deployed there ({ [host]: { days:
     { [employeeId]: n } } }). Reads the same deployment_history rows, grouped
     by host instead of by employee; app.js hostExperience turns the days into
     "experienced" and "at risk".
     Degrades to an empty coverage map (not an error) pre-migration, same as
     getEmployeeHostHistory. */
  /* `upTo` (optional, an ISO date) counts only deployments on or before that
     day, so a past date's Overview reads the coverage it really had then —
     people added (and sent to a host) afterwards must not thin out its risk list. */
  async getHostCoverageForHosts(hosts, upTo) {
    if (!hosts || !hosts.length) return {};
    let data;
    try {
      data = await fetchAllPages(() => {
        const q = sb.from("deployment_history").select("host, employee_id").in("host", hosts);
        return upTo ? q.lte("plan_date", upTo) : q;
      });
    } catch (error) {
      if (this._tableMissing(error)) return {};
      throw error;
    }
    // days[host][employee]: one deployment_history row per person per day, so a count of rows is
    // the days they have worked there. The Overview's Host coverage and the Host tab's skills matrix
    // both read experience from this (app.js hostExperience), never from a person count.
    const daysByHost = {};
    for (const row of data || []) {
      const d = daysByHost[row.host] || (daysByHost[row.host] = {});
      d[row.employee_id] = (d[row.employee_id] || 0) + 1;
    }
    const out = {};
    for (const host of hosts) out[host] = { days: daysByHost[host] || {} };
    return out;
  },

  /* Who worked at one host, per day: the deployment_history rows [{ employee_id, plan_date, mission_number }] the
     Host panel's People and History tabs read. [] where the table is not there yet. */
  async getHostHistory(host) {
    try {
      return (await fetchAllPages(() => sb.from("deployment_history").select("employee_id, plan_date, mission_number").in("host", [host]))) || [];
    } catch (error) {
      if (this._tableMissing(error)) return [];
      throw error;
    }
  },

  /* ---------- host master records (Host List tab) ---------- */
  /* Upsert by NAME, which is this table's key — see migration-2026-09-02-hosts.
     `name` is what ties the row to the missions and deployment_history rows
     that carry the same text, so it is never rewritten by an edit here: the
     modal keeps it read-only for a host that already exists on the board.
     Renaming one would silently orphan it from its own history. */
  /* Returns { skipped: [column, ...] } — columns whose value was dropped
     because this database hasn't run the migration that adds them (area_id →
     2026-09-03, archived → 2026-09-04). Shedding the column Postgres reports
     missing and retrying is the same guarded pattern saveMission uses: an
     un-migrated column must never block the rest of the save. Only a column
     the user actually set is reported — dropping a null nobody asked for is
     not worth a warning — and app.js turns what is left into a warning toast,
     because silently losing something they typed would be worse. */
  /* `pin` is optional: { lat, lng, pinSource } (all null clears the pin) or undefined to leave it as
     it is — an upsert only writes the columns it is given, so every older caller keeps the pin. */
  async saveHost({ name, location, mapUrl, areaId, archived, note, pin }) {
    const clean = String(name || "").trim();
    if (!clean) throw new Error("A host needs a name.");
    let row = {
      name: clean,
      location: String(location || "").trim() || null,
      map_url: String(mapUrl || "").trim() || null,
      area_id: areaId || null,
      archived: !!archived,
      note: String(note || "").trim() || null,
      updated_at: new Date().toISOString(),
    };
    if (pin !== undefined && pin !== null) Object.assign(row, { lat: pin.lat, lng: pin.lng, pin_source: pin.pinSource });
    // a dropped column only matters to the user if it carried a real value
    const meaningful = { area_id: !!areaId, archived: !!archived, lat: !!(pin && pin.lat != null) };
    const skipped = [];
    let error;
    // one try per column a database might not have yet (area_id, archived, lat, lng, pin_source), and one more
    for (let i = 0; i < 6; i++) {
      ({ error } = await sb.from("hosts").upsert(row, { onConflict: "name" }));
      if (!error) break;
      const missing = this._missingColumnFromError(error);
      if (!missing || !(missing in row)) break;
      if (meaningful[missing]) skipped.push(missing);
      const { [missing]: _drop, ...rest } = row;
      row = rest;
    }
    if (error) {
      if (this._tableMissing(error)) {
        throw new Error("Saving a host needs a one-time database update (migration-2026-09-02-hosts.sql) before it can be used.");
      }
      throw error;
    }
    await this._loadHosts();
    return { skipped };
  },

  /* A short link from the phone's Share button (maps.app.goo.gl/…) carries no position in its text;
     the resolve-map-link function follows it and returns the full address, which HostPin.fromLink
     reads. Returns { lat, lng, exact } or null — null also when the function is not deployed yet, in
     which case the host simply waits under "Not on map" for a planner to place its pin. */
  async resolveMapLink(url) {
    return (await this.readMapLink(url)).pin;
  },
  /* The same, saying why when there is no pin: { pin, problem } where problem is null (read, or the link
     holds no position) or a sentence for the planner: the function is missing, refused the app, or Google
     refused it. Read pins shows it, so a failure is not mistaken for a link without a position. */
  async readMapLink(url) {
    const HP = window.HostPin;
    if (!HP || !HP.isShortLink(url)) return { pin: null, problem: null };
    let data = null, error = null;
    try { ({ data, error } = await sb.functions.invoke("resolve-map-link", { body: { url } })); }
    catch (e) { return { pin: null, problem: "The link reader could not be reached." }; }
    if (error) {
      const res = error.context || {}, status = res.status || 0;
      let detail = "";
      try { const t = await res.text(); try { const j = JSON.parse(t); detail = j.error || j.msg || j.message || t; } catch (e) { detail = t; } } catch (e) { /* no body */ }
      detail = String(detail || "").slice(0, 160);
      if (status === 404) return { pin: null, problem: "The link reader (resolve-map-link) is not deployed in Supabase." };
      // 401 from the function itself (its own sign-in check) or from Supabase's gateway (Verify JWT still on, or the old code)
      if (status === 401 && /^Sign in to the board/.test(detail)) return { pin: null, problem: "The link reader could not confirm your sign-in (401). Its log in Supabase (Edge Functions → resolve-map-link → Logs) says why." };
      // the app's key is the older anon key (eyJ…), and the function only accepts the newer kind (sb_publishable_…)
      if (status === 401 && /apikey header|INVALID_API_KEY|publishable/i.test(detail)) return { pin: null, problem: "The link reader only accepts the publishable key (sb_publishable_…), and the app still uses the older anon key. Put the publishable key in the app's Supabase key on Netlify." };
      if (status === 401) return { pin: null, problem: `Supabase refused the call before the link reader ran (401${detail ? ": " + detail : ""}). Turn Verify JWT off for resolve-map-link and deploy its latest version.` };
      return { pin: null, problem: detail || `The link reader failed (${status || "no answer"}).` };
    }
    if (!data || !data.url) return { pin: null, problem: data && data.error ? data.error : null };
    // read from Google's page for the place when its address holds no position (a link shared from the phone)
    if (data.lat != null && data.lng != null && HP.valid(Number(data.lat), Number(data.lng))) return { pin: { lat: Number(data.lat), lng: Number(data.lng), exact: false }, problem: null };
    return { pin: HP.fromLink(data.url), problem: data.blocked ? data.error || "Google refused the request." : null };
  },

  /* Fold a duplicate or misspelled host into the real one. The host name lives
     as plain snapshot text on missions and deployment_history (that's what
     keeps history intact when a mission is hidden or deleted), so a merge is a
     rewrite of that text plus the removal of the losing master record — after
     which the wrong spelling is gone from the Host List, from every past and
     future mission card, and the two hosts' inspector day counts are one
     host's again.

     Safe as a plain UPDATE: `host` is part of no unique constraint on either
     table (deployment_history is keyed on employee+date, missions on
     board+date+number+shift), so rewriting it can't collide with an existing
     row. Not wrapped in a transaction — PostgREST has no client-side one — but
     each step is idempotent, so a failure halfway leaves a partial merge that
     re-running completes.

     Details the loser carries and the winner lacks (location, map link, area,
     note) move across rather than being thrown away: somebody typed them
     about this site, and which of the two spellings they typed them under is
     an accident. */
  /* NOTE both names are used VERBATIM, never trimmed: the whole point is to
     fold names like "Fortune " into "Fortune", and trimming the source would
     turn exactly that case into a merge-into-itself. These strings are the
     literal text stored on the rows being rewritten. */
  /* Rename a host everywhere it appears.

     hosts.name is not just a label — it is the key tying this record to the
     mission and deployment rows carrying the same text, which is why the name
     was read-only until now. So a rename is not an UPDATE of one column: it is
     the same rewrite mergeHost performs, minus the joining of two histories.
     Do it in the same order mergeHost uses — the rows the board reads first,
     then the record — so a failure part-way leaves missions under a name with
     no record (harmless: the Host List assembles those rows anyway) rather
     than a record pointing at nothing.

     Landing on a name that is already in use is refused rather than merged.
     That case IS a merge — two histories joining for good, with its own
     confirmation and its own rules about which record's details survive — and
     silently doing it because someone mistyped a rename would be the worst
     possible way to trigger it. */
  async renameHost(fromName, toName) {
    const from = String(fromName == null ? "" : fromName);
    const to = String(toName == null ? "" : toName).trim();
    if (!from.trim() || !to) throw new Error("A rename needs both the old and the new name.");
    if (from === to) return;

    // Checked against the database rather than this browser's cache: another
    // planner may have created that host since this list was last loaded.
    const { data: recClash, error: rErr } = await sb.from("hosts").select("id").eq("name", to).limit(1);
    if (rErr && !this._tableMissing(rErr)) throw rErr;
    // ...and a host can exist on mission rows alone, with no record at all —
    // renaming onto one of those would join two sets of missions just as
    // quietly, so it counts as taken too.
    const { data: misClash, error: mcErr } = await sb.from("missions").select("id").eq("host", to).limit(1);
    if (mcErr) throw mcErr;
    if ((recClash && recClash.length) || (misClash && misClash.length)) {
      throw new Error(`"${to}" is already a host. To combine them, use "Merge into another host" instead.`);
    }

    const { error: mErr } = await sb.from("missions").update({ host: to }).eq("host", from);
    if (mErr) throw mErr;
    const { error: dErr } = await sb.from("deployment_history").update({ host: to }).eq("host", from);
    if (dErr && !this._tableMissing(dErr)) throw dErr;
    await this._renameForecastHost(from, to);

    // A host known only from its missions has no row here to rename; the
    // caller's saveHost then creates one under the new name.
    const rec = this.data.hosts.find((h) => h.name === from);
    if (rec) {
      const { error } = await sb.from("hosts")
        .update({ name: to, updated_at: new Date().toISOString() }).eq("id", rec.id);
      if (error && !this._tableMissing(error)) throw error;
    }

    this._invalidatePlans();
    await this._loadHosts();
  },

  /* Forecast missions carry the host as the same plain text, so a rename or
     merge has to reach them too — or the forecast would re-introduce the old
     spelling the day it is merged. A role without forecast edit can still
     rename a host (Host list), so a refusal here is logged, not thrown. */
  async _renameForecastHost(from, to) {
    if (!this.data.features.forecast) return;
    const { error } = await sb.from("forecast_missions").update({ host: to }).eq("host", from);
    if (error && !this._tableMissing(error)) console.warn("forecast host rename skipped:", error.message || error);
    this._invalidateForecast();
  },

  async mergeHost(fromName, toName) {
    const from = String(fromName == null ? "" : fromName);
    const to = String(toName == null ? "" : toName);
    if (!from.trim() || !to.trim()) throw new Error("Merging needs two hosts.");
    if (from === to) throw new Error("A host can't be merged into itself.");

    const fromRec = this.data.hosts.find((h) => h.name === from) || null;
    const toRec = this.data.hosts.find((h) => h.name === to) || null;

    // 1. the board's own rows first — this is what's on screen
    const { error: mErr } = await sb.from("missions").update({ host: to }).eq("host", from);
    if (mErr) throw mErr;
    // 2. the durable history (absent on a database that never ran that migration)
    const { error: hErr } = await sb.from("deployment_history").update({ host: to }).eq("host", from);
    if (hErr && !this._tableMissing(hErr)) throw hErr;
    await this._renameForecastHost(from, to);

    // 3. carry over anything only the losing record knows, then drop it
    if (fromRec) {
      const carry = {};
      if (fromRec.location && !(toRec && toRec.location)) carry.location = fromRec.location;
      if (fromRec.mapUrl && !(toRec && toRec.mapUrl)) carry.map_url = fromRec.mapUrl;
      if (fromRec.areaId && !(toRec && toRec.areaId)) carry.area_id = fromRec.areaId;
      if (fromRec.note && !(toRec && toRec.note)) carry.note = fromRec.note;
      // the kept host keeps its own pin; it takes the other one's only when it has none
      if (fromRec.lat != null && !(toRec && toRec.lat != null)) Object.assign(carry, { lat: fromRec.lat, lng: fromRec.lng, pin_source: fromRec.pinSource });
      // the winner may have no record at all yet (a host known only from its
      // missions) — then the merge creates one out of the loser's details
      if (!toRec || Object.keys(carry).length) {
        let row = { name: to, ...carry, updated_at: new Date().toISOString() };
        let error;
        for (let i = 0; i < 6; i++) {
          ({ error } = await sb.from("hosts").upsert(row, { onConflict: "name" }));
          if (!error) break;
          const missing = this._missingColumnFromError(error);
          if (!missing || !(missing in row)) break;
          const { [missing]: _drop, ...rest } = row;
          row = rest;
        }
        if (error && !this._tableMissing(error)) throw error;
      }
      const { error: dErr } = await sb.from("hosts").delete().eq("name", from);
      if (dErr && !this._tableMissing(dErr)) throw dErr;
    }

    this._invalidatePlans();
    await this._loadHosts();
  },
  /* Deletes only the master record (location / map link), never the host's
     mission or deployment history — the name lives on those rows as plain
     text, so the Host List keeps listing it, just without a location. */
  async deleteHost(id) {
    const { error } = await sb.from("hosts").delete().eq("id", id);
    if (error) throw error;
    await this._loadHosts();
  },

  /* Bulk edit by file for hosts (Host List -> Bulk edit). Same contract as
     applyEmployeeImport: only reviewed rows are written, failures are reported
     per row. The host NAME is the key and is never changed here (a rename has to
     rewrite its missions - see renameHost), so every write is an upsert on the
     name carrying only the columns the file set. */
  async applyHostImport(plan, { createNew = false } = {}) {
    const rows = (plan && plan.rows) || [];
    const updates = rows.filter((r) => r.kind === "update");
    const creates = createNew ? rows.filter((r) => r.kind === "create") : [];
    const failed = [];
    const nz = (v) => (v === "" || v === undefined ? null : v);
    const dbPatch = (p) => {
      const o = {};
      if (p.location !== undefined) o.location = nz(p.location);
      if (p.mapUrl !== undefined) o.map_url = nz(p.mapUrl);
      if (p.note !== undefined) o.note = nz(p.note);
      if (p.areaId !== undefined) o.area_id = p.areaId || null;
      if (p.archived !== undefined) o.archived = !!p.archived;
      if (p.pin !== undefined) Object.assign(o, { lat: p.pin ? p.pin.lat : null, lng: p.pin ? p.pin.lng : null, pin_source: p.pin ? p.pin.pinSource : null });
      return o;
    };
    const jobs = [
      ...updates.map((r) => ({ r, row: { name: r.name, ...dbPatch(r.patch) } })),
      ...creates.map((r) => ({ r, row: { name: r.name, ...dbPatch(r.create) } })),
    ];
    const bad = new Set();
    let i = 0;
    const now = new Date().toISOString();
    await Promise.all(Array.from({ length: Math.min(5, jobs.length) }, async () => {
      while (i < jobs.length) {
        const { r, row } = jobs[i++];
        const { error } = await sb.from("hosts").upsert({ ...row, updated_at: now }, { onConflict: "name" });
        if (error) {
          bad.add(r.rowNumber);
          const msg = this._tableMissing(error)
            ? "Saving hosts needs a one-time database update (migration-2026-09-02-hosts.sql) before it can be used."
            : (error.message || String(error));
          failed.push({ rowNumber: r.rowNumber, name: r.name, message: msg });
        }
      }
    }));
    await this._loadHosts();
    return {
      updated: updates.filter((r) => !bad.has(r.rowNumber)).length,
      created: creates.filter((r) => !bad.has(r.rowNumber)).length,
      failed,
    };
  },

  /* ---------- host directory (Host List tab) ---------- */
  /* One pass over the two tables that know about hosts, aggregated by host name:
       - deployment_history: who worked there and on how many days. One row per
         (employee, date) by construction, so counting rows IS counting days —
         and it survives a mission being hidden or deleted, which is the whole
         reason the Host Record tab reads it instead of assignments/missions.
       - missions: which boards the host appears on, how many missions, and the
         hosts that exist on the board but have never been staffed (those have
         no deployment_history rows at all, and would otherwise be missing from
         a list whose job is to be the full roster of sites).
     Returns { [host]: { boards: {[boardId]: missions}, employees: {[empId]: days},
     missionCount, firstDate, lastDate } } — raw counts, not display strings:
     app.js owns resolving ids to names and formatting.
     Both reads degrade to empty (not an error) on a database that hasn't run
     the deployment-history migration, same as getEmployeeHostHistory. */
  async getHostDirectory() {
    const [histRows, missionRows] = await Promise.all([
      (async () => {
        try {
          return await fetchAllPages(() => sb.from("deployment_history")
            .select("host, employee_id, plan_date, board_id"));
        } catch (error) {
          if (this._tableMissing(error)) return [];
          throw error;
        }
      })(),
      fetchAllPages(() => sb.from("missions").select("host, board_id, plan_date, hidden")),
    ]);

    const out = {};
    const rec = (host) => (out[host] = out[host] ||
      { boards: {}, employees: {}, lastBy: {}, missionCount: 0, firstDate: null, lastDate: null });
    const stamp = (r, date) => {
      if (!date) return;
      if (!r.firstDate || date < r.firstDate) r.firstDate = date;
      if (!r.lastDate || date > r.lastDate) r.lastDate = date;
    };
    // A hidden mission still proves the host is on that board — hiding takes a
    // mission off one day's board, it doesn't unmake the relationship.
    for (const m of missionRows || []) {
      if (!m.host) continue;
      const r = rec(m.host);
      r.missionCount++;
      if (m.board_id) r.boards[m.board_id] = (r.boards[m.board_id] || 0) + 1;
      stamp(r, m.plan_date);
    }
    const empExists = new Set(this.data.employees.map((e) => e.id));
    for (const h of histRows || []) {
      if (!h.host) continue;
      const r = rec(h.host);
      // an employee record that no longer exists can't be named, so it would
      // render as a blank chip — count the day only where there's a person
      if (empExists.has(h.employee_id)) {
        r.employees[h.employee_id] = (r.employees[h.employee_id] || 0) + 1;
        // the last day each person worked there (the Host tab's skills matrix)
        if (h.plan_date && (!r.lastBy[h.employee_id] || h.plan_date > r.lastBy[h.employee_id])) r.lastBy[h.employee_id] = h.plan_date;
      }
      if (h.board_id && !r.boards[h.board_id]) r.boards[h.board_id] = 0;   // board known, mission row gone
      stamp(r, h.plan_date);
    }
    return out;
  },

  /* ================= Forward planning (migration-2026-09-24) ================= */

  /* ---------- plan-day stamps: "the day this was copied from has changed" ---------- */
  /* Best-effort, like deployment history: the carry itself has already
     happened and must not be reported as failed because its bookkeeping
     couldn't be written. The RPC stamps the server's clock (see stamp_carry). */
  async _stampCarry(boardId, destDate, srcDate) {
    if (!this.data.features.stamps || !srcDate) return;
    const { error } = await sb.rpc("stamp_carry", { p_board_id: boardId, p_plan_date: destDate, p_carried_from: srcDate });
    if (error) console.warn("stamp_carry failed (the staleness banner may not show for this day):", error.message || error);
  },

  /* Everything the board needs to decide on its two banners for one
     board+date, in as few reads as possible:
       stamp         the day's own plan_day_stamps row (or null)
       stale         set when the day was carried over and EITHER its source
                     day has been edited since (compared against the SOURCE's
                     stamp — the carry itself bumps this day's own stamp) OR a
                     newer working day now exists between the source and this
                     day. `source` is the day a fresh carry would use now.
     opts.stale: whether to run the staleness check at all (the caller has
     already ruled out past, locked and non-working days). */
  async getPlanSignals(boardId, date, opts = {}) {
    const out = { stamp: null, stale: null };
    if (!this.data.features.stamps || !boardId) return out;
    const { data: stamp, error } = await sb.from("plan_day_stamps").select("*")
      .eq("board_id", boardId).eq("plan_date", date).maybeSingle();
    if (error) { console.warn("plan_day_stamps read failed:", error.message || error); return out; }
    out.stamp = stamp || null;
    if (!opts.stale || !stamp || !stamp.carried_from || !stamp.carried_at) return out;
    const [srcRes, latest] = await Promise.all([
      sb.from("plan_day_stamps").select("last_edited_at, last_edited_by")
        .eq("board_id", boardId).eq("plan_date", stamp.carried_from).maybeSingle(),
      this.findLatestWeekdayMissionDate(boardId, date),
    ]);
    const src = srcRes && srcRes.data;
    const edited = !!(src && src.last_edited_at && new Date(src.last_edited_at) > new Date(stamp.carried_at));
    const newerDate = latest && latest > stamp.carried_from ? latest : null;
    if (edited || newerDate) {
      out.stale = {
        carriedFrom: stamp.carried_from, carriedAt: stamp.carried_at,
        edited, sourceEditedAt: src ? src.last_edited_at : null, sourceEditedBy: src ? src.last_edited_by : null,
        newerDate, source: newerDate || stamp.carried_from,
      };
    }
    return out;
  },

  /* ---------- PlanDiff apply: write the ticked items onto a confirmed day ---------- */
  /* Only through the existing mutations (saveMission, setAssignment,
     setMissionsHidden, deleteMission), so deployment history, updated_by and
     the stamps all behave exactly as they do for a hand edit — including
     writing deployment history for applied mission placements and nothing else.

     Refuses to start if the day was locked while the review was open: the
     lock is re-read from the database, not trusted from this browser's cache.

     opts.carriedFrom  stamp this day as re-synced from that date afterwards
     opts.forecastMerge stamp the day's forecast as merged afterwards */
  async applyPlanDiff(boardId, date, diff, opts = {}) {
    await this._loadLocks();
    if (this.data.locks.some((l) => l.boardId === boardId && l.date === date)) {
      throw new Error("This day was locked while you were reviewing it, so nothing was changed. Unlock it first if it still needs these changes.");
    }
    const steps = PlanDiff.plan(diff);
    const idByKey = new Map([...diff.baseByKey].map(([k, m]) => [k, m.id]));
    const hiddenIds = new Set([...diff.baseByKey.values()].filter((m) => m.hidden).map((m) => m.id));
    const vals = (m) => ({
      number: m.number, host: m.host, customer: m.customer, shift: m.shift,
      startTime: m.startTime, endTime: m.endTime, engineerId: m.engineerId || null,
      ppe: m.ppe || "", remark: m.remark || "",
    });
    const summary = { added: 0, updated: 0, placed: 0, removed: 0 };

    for (const it of steps.adds) {
      const id = await this.saveMission(boardId, date, null, vals(it.mission));
      idByKey.set(it.key, id);
      for (const mem of it.members) await this.setAssignment(mem.empId, date, { missionId: id });
      summary.added++;
      summary.placed += it.members.length;
    }
    for (const it of steps.updates) {
      await this.saveMission(boardId, date, it.baseId, { ...vals(it.mission), number: it.baseMission.number, shift: it.baseMission.shift });
      if (it.changes.some((c) => c.field === "hidden")) { await this.setMissionsHidden([it.baseId], false); hiddenIds.delete(it.baseId); }
      summary.updated++;
    }
    for (const it of steps.placements) {
      let target = null;
      if (it.to.kind === "mission") {
        const id = idByKey.get(it.to.key);
        if (!id) continue;
        // placing someone on a hidden mission would make them invisible
        if (hiddenIds.has(id)) { await this.setMissionsHidden([id], false); hiddenIds.delete(id); }
        target = { missionId: id };
      } else if (it.to.kind === "zone") {
        target = { zone: it.to.zone };
      }
      await this.setAssignment(it.empId, date, target);
      summary.placed++;
    }
    for (const it of steps.removes) {
      await this.deleteMission(it.baseId);
      summary.removed++;
    }
    if (opts.carriedFrom) await this._stampCarry(boardId, date, opts.carriedFrom);
    if (opts.forecastMerge) await this.stampForecastMerged(boardId, date);
    this._invalidatePlans();
    return summary;
  },

  /* ---------- Capacity tab ----------
     A private what-if: the tab only READS the board. A person's requests are
     kept in their own browser (app.js, capSandbox) and never written here.
     The capacity_demand table of the earlier shared sheet is left as it is
     in the database; the app no longer reads or writes it. */

  /* The raw rows the Capacity grid derives everything from: confirmed rows
     and forecast rows over the whole range (who is on leave, who is named,
     and how many people each mission has: Sandbox.baseline). Which of the two
     counts for a given date is decided per board by Capacity.aggregate — the
     horizon is a working-day rule only the app knows. Read-only. */
  async getCapacityInputs(fromDate, toDate) {
    const [cAssign, cMissions, fAssign, fMissions] = await Promise.all([
      fetchAllPages(() => sb.from("assignments").select("employee_id, plan_date, mission_id, zone")
        .gte("plan_date", fromDate).lte("plan_date", toDate)),
      fetchAllPages(() => sb.from("missions").select("id, board_id, plan_date, number, shift, host, customer, hidden")
        .gte("plan_date", fromDate).lte("plan_date", toDate)),
      this.data.features.forecast
        ? fetchAllPages(() => sb.from("forecast_assignments").select("employee_id, plan_date, forecast_mission_id, zone")
            .gte("plan_date", fromDate).lte("plan_date", toDate))
        : Promise.resolve([]),
      this.data.features.forecast
        ? fetchAllPages(() => sb.from("forecast_missions").select("id, board_id, plan_date, number, shift, host, customer")
            .gte("plan_date", fromDate).lte("plan_date", toDate))
        : Promise.resolve([]),
    ]);
    return { confirmed: { assignments: cAssign, missions: cMissions }, forecast: { assignments: fAssign, missions: fMissions } };
  },

  /* ---------- Forecast layer ---------- */
  _invalidateForecast() { this.data.forecast = {}; },

  /* Same plan shape as ensurePlanLoaded, from the forecast tables, plus:
       holds     { [empId]: heldBy } — who holds each placed person
       authors   everyone who created or edited a mission, or holds someone
       isForecast true */
  async ensureForecastLoaded(boardId, date, opts = {}) {
    const empty = { missions: [], zones: emptyZones(), updatedAt: null, holds: {}, authors: [], isForecast: true };
    if (!boardId || !this.data.features.forecast) return empty;
    if (!this.data.forecast[boardId]) this.data.forecast[boardId] = {};
    if (this.data.forecast[boardId][date] && !opts.force) return this.data.forecast[boardId][date];

    const [mRes, aRes] = await Promise.all([
      sb.from("forecast_missions").select("*").eq("board_id", boardId).eq("plan_date", date),
      sb.from("forecast_assignments").select("*").eq("plan_date", date),
    ]);
    if (mRes.error) throw mRes.error;
    if (aRes.error) throw aRes.error;
    const boardEmpIds = new Set(this.data.employees.filter((e) => e.boardId === boardId).map((e) => e.id));
    const plan = { ...empty, zones: emptyZones(), holds: {} };
    const byId = {};
    const authors = new Set();
    let latest = null;
    for (const m of mRes.data || []) {
      const obj = {
        id: m.id, number: m.number, host: m.host, customer: m.customer, shift: m.shift,
        startTime: hhmm(m.start_time), endTime: hhmm(m.end_time), engineerId: m.engineer_id,
        ppe: m.ppe || "", remark: m.remark || "", hidden: false, members: [],
        createdBy: m.created_by || null, updatedBy: m.updated_by || null,
      };
      byId[m.id] = obj;
      plan.missions.push(obj);
      if (m.created_by) authors.add(m.created_by);
      if (m.updated_by) authors.add(m.updated_by);
      if (!latest || m.updated_at > latest) latest = m.updated_at;
    }
    for (const a of aRes.data || []) {
      if (!boardEmpIds.has(a.employee_id)) continue;
      if (a.forecast_mission_id && byId[a.forecast_mission_id]) byId[a.forecast_mission_id].members.push(a.employee_id);
      else if (a.zone && plan.zones[a.zone]) plan.zones[a.zone].push(a.employee_id);
      else continue;
      plan.holds[a.employee_id] = a.held_by || null;
      if (a.held_by) authors.add(a.held_by);
      if (!latest || a.updated_at > latest) latest = a.updated_at;
    }
    plan.authors = [...authors].sort();
    plan.updatedAt = latest;
    this.data.forecast[boardId][date] = plan;
    return plan;
  },

  async saveForecastMission(boardId, date, missionId, vals) {
    const me = await this._currentEmail();
    const row = {
      number: vals.number, host: vals.host, customer: vals.customer, shift: vals.shift,
      start_time: vals.startTime, end_time: vals.endTime, engineer_id: vals.engineerId,
      ppe: vals.ppe || null, remark: vals.remark || null,
      updated_at: new Date().toISOString(), updated_by: me,
    };
    const res = missionId
      ? await sb.from("forecast_missions").update(row).eq("id", missionId)
      : await sb.from("forecast_missions").insert({ ...row, board_id: boardId, plan_date: date, created_by: me }).select("id").single();
    if (res.error) throw this._friendlyMissionError(res.error);
    this._invalidateForecast();
    return missionId || (res.data && res.data.id) || null;
  },
  async deleteForecastMission(missionId) {
    const { error } = await sb.from("forecast_missions").delete().eq("id", missionId);
    if (error) throw error;
    this._invalidateForecast();
  },

  /* Place (or, with a null target, remove) one person in a forecast. Goes
     through set_forecast_assignment so taking someone out of another
     engineer's hold and recording that it happened are one transaction.
     Returns {changed, taken_from} — taken_from is the engineer who lost them. */
  async setForecastAssignment(employeeId, date, target) {
    const { data, error } = await sb.rpc("set_forecast_assignment", {
      p_employee_id: employeeId, p_plan_date: date,
      p_mission_id: (target && target.missionId) || null, p_zone: (target && target.zone) || null,
    });
    if (error) throw error;
    this._invalidateForecast();
    return data || {};
  },

  /* Write a whole plan (PlanDiff plan shape) into an EMPTY forecast day: the
     missions first, then everyone onto them by number+shift, held by the
     current user. Insert-only — never overwrites a forecast someone made. */
  async _writeForecastPlan(boardId, date, plan) {
    const me = await this._currentEmail();
    const now = new Date().toISOString();
    const missions = (plan.missions || []).filter((m) => !m.hidden);
    if (missions.length) {
      const { error } = await sb.from("forecast_missions").upsert(missions.map((m) => ({
        board_id: boardId, plan_date: date, number: m.number, host: m.host, customer: m.customer, shift: m.shift,
        start_time: m.startTime, end_time: m.endTime, engineer_id: m.engineerId || null,
        ppe: m.ppe || null, remark: m.remark || null, created_by: me, updated_by: me, updated_at: now,
      })), { onConflict: this._missionConflictCols(), ignoreDuplicates: true });
      if (error) throw error;
    }
    const { data: dest, error: dErr } = await sb.from("forecast_missions").select("id, number, shift, host")
      .eq("board_id", boardId).eq("plan_date", date);
    if (dErr) throw dErr;
    const idOf = new Map((dest || []).map((m) => [m.number + "|" + m.shift + "|" + m.host, m.id]));
    const active = new Set(this.data.employees.filter((e) => e.boardId === boardId && e.active !== false).map((e) => e.id));
    const rows = [];
    for (const m of missions) {
      const id = idOf.get(m.number + "|" + m.shift + "|" + m.host);
      if (!id) continue;
      for (const empId of m.members || []) if (active.has(empId)) rows.push({ employee_id: empId, plan_date: date, forecast_mission_id: id, zone: null, held_by: me, updated_at: now });
    }
    for (const z of ZONES) {
      for (const empId of ((plan.zones || {})[z] || [])) if (active.has(empId)) rows.push({ employee_id: empId, plan_date: date, forecast_mission_id: null, zone: z, held_by: me, updated_at: now });
    }
    if (rows.length) {
      const { error } = await sb.from("forecast_assignments").upsert(rows, { onConflict: "employee_id,plan_date", ignoreDuplicates: true });
      if (error) throw error;
    }
    this._invalidateForecast();
  },

  async _forecastDayIsEmpty(boardId, date) {
    const plan = await this.ensureForecastLoaded(boardId, date, { force: true });
    return !plan.missions.length && ZONES.every((z) => !plan.zones[z].length);
  },

  /* "Start from confirmed": a forecast for `date` built from the latest
     confirmed working day, through the same carry rules as Carry over
     (buildCarryPreview) — and nothing else: no deployment history, no stamps.
     Returns the source date, or null when there is no confirmed day to copy. */
  async startForecastFromConfirmed(boardId, date) {
    if (!(await this._forecastDayIsEmpty(boardId, date))) throw new Error("This day already has a forecast. Edit it directly instead.");
    const srcDate = await this.findLatestWeekdayMissionDate(boardId, date);
    if (!srcDate) return null;
    await this._writeForecastPlan(boardId, date, await this.buildCarryPreview(boardId, srcDate));
    return srcDate;
  },

  /* "Add Mission" on a forecast day: the missions an engineer picks from the
     latest confirmed working day (srcDate), not the whole board. keys are
     "number|shift". With withCrew, each mission's people come along as
     Carry over would place them, held by the current user — but only people
     still unplaced on this forecast day: someone another engineer already
     holds here stays where they are (forecast_assignments is one row per
     person per day and the write never overwrites). A number+shift the
     forecast already has is skipped, never overwritten.
     -> { added, skipped, crewPlaced, crewKept } */
  /* The key of one card in the forecast Add Mission picker: number + shift + host, since one mission can be at two
     hosts on a day (two cards, migration-2026-11-19). openForecastAddModal and the add below share it. */
  forecastPickKey(m) { return m.number + "|" + m.shift + "|" + (m.host || ""); },
  async addForecastMissionsFromConfirmed(boardId, date, srcDate, keys, { withCrew = true } = {}) {
    const want = new Set(keys);
    const hk = (m) => this.forecastPickKey(m);
    const preview = await this.buildCarryPreview(boardId, srcDate);
    const picked = preview.missions.filter((m) => !m.hidden && want.has(hk(m)));
    const before = await this.ensureForecastLoaded(boardId, date, { force: true });
    const have = new Set(before.missions.map(hk));
    const fresh = picked.filter((m) => !have.has(hk(m)))
      .map((m) => (withCrew ? m : { ...m, members: [] }));
    if (!fresh.length) return { added: 0, skipped: picked.length, crewPlaced: 0, crewKept: 0 };
    await this._writeForecastPlan(boardId, date, { missions: fresh, zones: {} });
    const after = await this.ensureForecastLoaded(boardId, date, { force: true });
    const freshKeys = new Set(fresh.map(hk));
    const active = new Set(this.data.employees.filter((e) => e.boardId === boardId && e.active !== false).map((e) => e.id));
    const wanted = fresh.reduce((n, m) => n + m.members.filter((id) => active.has(id)).length, 0);
    const crewPlaced = after.missions.filter((m) => freshKeys.has(hk(m)))
      .reduce((n, m) => n + m.members.length, 0);
    return { added: fresh.length, skipped: picked.length - fresh.length, crewPlaced, crewKept: Math.max(0, wanted - crewPlaced) };
  },

  /* "Copy forecast to next N working days": copies into each date whose
     forecast is still empty for this board, and skips the rest — a date
     someone has already started forecasting is theirs, not overwritten. */
  async copyForecastToDates(boardId, srcDate, dates) {
    const src = await this.ensureForecastLoaded(boardId, srcDate, { force: true });
    const copied = [], skipped = [];
    for (const d of dates) {
      if (await this._forecastDayIsEmpty(boardId, d)) { await this._writeForecastPlan(boardId, d, src); copied.push(d); }
      else skipped.push(d);
    }
    this._invalidateForecast();
    return { copied, skipped };
  },

  /* "Review & merge" with a decision for every difference (PlanDiff merge
     model). Writes the chosen side through applyPlanDiff — the same path, and
     the same lock check, as every other review — then records the decisions:
     one log row each, plus an alert to each engineer whose forecast was not
     used (record_forecast_merge, which also stamps the day as merged). `rows`
     is PlanDiff.decisionRows(): the log needs the app's own words for places.

     The board is already written when the record is made, so a failure there
     doesn't undo anything: it is reported back (logged: false) and the day is
     still stamped, so the banner doesn't offer the same merge twice. */
  async applyForecastMerge(boardId, date, model, rows) {
    const diff = PlanDiff.toDiff(model);
    const summary = await this.applyPlanDiff(boardId, date, diff);
    summary.logged = false;
    summary.alerts = 0;
    if (this.data.features.mergeLog) {
      const { data, error } = await sb.rpc("record_forecast_merge", { p_board_id: boardId, p_plan_date: date, p_items: rows });
      if (error) console.warn("record_forecast_merge failed (no decision log or alerts for this merge):", error.message || error);
      else { summary.logged = true; summary.alerts = (data && data.events) || 0; }
    }
    if (!summary.logged) await this.stampForecastMerged(boardId, date);
    this._invalidatePlans();
    return summary;
  },

  /* Every decision made when this day's forecast was merged, newest merge first. */
  async loadMergeDecisions(boardId, date) {
    if (!this.data.features.mergeLog) return [];
    const { data, error } = await sb.from("forecast_merge_decisions").select("*")
      .eq("board_id", boardId).eq("plan_date", date).order("merged_at", { ascending: false });
    if (error) { console.warn("forecast_merge_decisions read failed:", error.message || error); return []; }
    return data || [];
  },

  async stampForecastMerged(boardId, date) {
    if (!this.data.features.stamps) return;
    const { error } = await sb.rpc("stamp_forecast_merge", { p_board_id: boardId, p_plan_date: date });
    if (error) console.warn("stamp_forecast_merge failed (the forecast banner may stay up):", error.message || error);
  },

  /* ---------- lost holds ---------- */
  /* Unacknowledged events only — an acknowledged one has done its job. The
     forecast missions they point at are read alongside so a flag can say
     "from your mission 123 (5 Oct)" without another round trip per event. */
  async loadHoldEvents() {
    if (!this.data.features.forecast) { this.data.holdEvents = []; return; }
    const { data, error } = await sb.from("forecast_hold_events").select("*")
      .is("acknowledged_at", null).order("taken_at", { ascending: false }).limit(500);
    if (error) { console.warn("forecast_hold_events read failed:", error.message || error); return; }
    this.data.holdEvents = (data || []).map((r) => ({
      id: r.id, employeeId: r.employee_id, date: r.plan_date,
      fromMissionId: r.from_forecast_mission_id, fromZone: r.from_zone, fromHeldBy: r.from_held_by,
      toMissionId: r.to_forecast_mission_id, toZone: r.to_zone, takenBy: r.taken_by, takenAt: r.taken_at,
      // 'taken': someone moved a person out of this hold on the forecast;
      // 'merge': the forecast was not used when the day was confirmed
      // (detail says what was not used; reason is the planner's, if given)
      kind: r.kind || "taken", reason: r.reason || null, detail: r.detail || null, mergeId: r.merge_id || null,
    }));
    const ids = [...new Set(this.data.holdEvents.flatMap((e) => [e.fromMissionId, e.toMissionId]).filter(Boolean))];
    this.data.holdMissions = {};
    if (ids.length) {
      const { data: ms } = await sb.from("forecast_missions").select("id, number, shift, board_id, plan_date, host, customer, engineer_id").in("id", ids);
      for (const m of ms || []) this.data.holdMissions[m.id] = { number: m.number, shift: m.shift, boardId: m.board_id, date: m.plan_date, host: m.host, customer: m.customer, engineerId: m.engineer_id };
    }
  },
  async acknowledgeHoldEvents(ids) {
    if (!ids.length) return;
    const { error } = await sb.rpc("acknowledge_hold_events", { p_ids: ids });
    if (error) throw error;
    await this.loadHoldEvents();
  },

  /* Resolve {boardId, planDate, updatedBy} from a missions/assignments
     realtime payload — app.js compares updatedBy to the viewing user's own
     email, and boardId+planDate to what's currently on screen, to decide
     whether to toast "changed by someone else". missions rows carry board_id
     directly; assignments rows don't (schema.sql), so resolve it via the
     employee cache instead. Pre-migration (no updated_by column yet) every
     row.updated_by is simply undefined, so this returns null and nothing
     toasts — same silent-refetch behavior as before this feature existed.
     DELETE payloads only carry the primary key by default (no table here has
     REPLICA IDENTITY FULL), so a deleted row can't be attributed — also null. */
  _attributionFromPayload(payload) {
    const row = payload && payload.new;
    if (!row || !row.updated_by) return null;
    const emp = this.data.employees.find((e) => e.id === row.employee_id);
    const boardId = row.board_id || (emp && this.boardOn(emp, row.plan_date));
    return boardId ? { boardId, planDate: row.plan_date, updatedBy: row.updated_by } : null;
  },

  /* ---------- the Mission register: the Missions tab (migration-2026-11-09) ----------
     One row per board + mission number + shift, kept in step with the daily rows by the
     database (sync_mission_register): this side only reads it, closes / reopens a mission,
     enters new-year numbers and adds missions to a day from it. */
  _registerFromRow(r) {
    return {
      id: r.id, boardId: r.board_id, number: r.number, shift: r.shift, host: r.host || "", customer: r.customer || "",
      // every host the mission is done at (one customer, several hosts; migration-2026-11-19); empty = just `host`
      hosts: Array.isArray(r.hosts) ? r.hosts.filter(Boolean) : [],
      startTime: r.start_time ? hhmm(r.start_time) : "", endTime: r.end_time ? hhmm(r.end_time) : "", engineerId: r.engineer_id || null,
      ppe: r.ppe || "", remark: r.remark || "", status: r.status, openedOn: r.opened_on || null, lastOn: r.last_on || null,
      closedOn: r.closed_on || null, closedBy: r.closed_by || "", closedAt: r.closed_at || null, closeNote: r.close_note || "",
      source: r.source || "board", updatedAt: r.updated_at || null,
      // when the mission was first registered: a temporary number's three days count from here
      createdAt: r.created_at || null,
      // the job details (migration-2026-12-09): once per mission, the same on every row with the number
      ...(r.wi_status === undefined ? {} : {
        customerCode: r.customer_code || "", prescriber: r.prescriber || "", description: r.description || "",
        parts: cleanParts(r.parts), system: r.system || "", subSystem: r.sub_system || "", missionType: r.mission_type || "",
        operation: r.operation || "",
        breakpoint: { qty: r.breakpoint_qty == null ? null : Number(r.breakpoint_qty), unit: r.breakpoint_unit || "", tbc: !!r.breakpoint_tbc },
        agreedPace: cleanPace(r.agreed_pace), wishedPace: cleanPace(r.wished_pace),
        customerContacts: cleanContacts(r.customer_contacts), wiStatus: r.wi_status || "Waiting",
      }),
      // the admin and invoicing details (migration-2026-12-10); the money itself is in mission_rates
      ...(r.invoicing_type === undefined ? {} : {
        dataEntry: r.data_entry || "", moStatus: r.mo_status || "", financeDocs: cleanStrings(r.finance_docs), financeRemark: r.finance_remark || "",
        invoicingType: r.invoicing_type || "", rateProfile: r.rate_profile || "", riskAnalysis: r.risk_analysis || "",
        invoiceTiming: r.invoice_timing || "",
      }),
    };
  },
  /* ---------- shared settings (migration-2026-11-09b) ----------
     One row per setting in app_settings. Only the settings the app knows are read, and a value
     that is not a whole number of days in range is ignored, so a hand-edited row cannot make
     every host "experienced" or nobody. Without the table the settings stay empty and the app
     keeps its defaults. */
  async _loadSettings() {
    if (!this.data.features.appSettings) { this.data.settings = {}; return; }
    const { data, error } = await sb.from("app_settings").select("key,value");
    if (error) throw error;
    const out = {};
    for (const r of data || []) {
      const rule = APP_SETTINGS[r.key];
      if (rule && Number.isInteger(r.value) && r.value >= rule.min && r.value <= rule.max) out[rule.prop] = r.value;
    }
    this.data.settings = out;
    // the mission number rules follow the site code length (mission-number.js); 5 until it is changed
    if (typeof MissionNumber !== "undefined") MissionNumber.setPrefixLength(out.missionPrefixLength);
  },
  /* one known setting, for everyone. Needs Edit on Settings. */
  async _saveSetting(key, value) {
    const rule = APP_SETTINGS[key];
    if (!this.data.features.appSettings) throw new Error("The database needs a one-time update before this can be saved: run supabase/migration-2026-11-09b-app-settings.sql in the Supabase SQL Editor.");
    if (!Number.isInteger(value) || value < rule.min || value > rule.max) throw new Error(`${rule.label} must be a whole number from ${rule.min} to ${rule.max}.`);
    const { error } = await sb.from("app_settings").upsert(
      { key, value, updated_at: new Date().toISOString(), updated_by: await this._currentEmail() },
      { onConflict: "key" });
    if (error) throw error;
    await this._loadSettings();
  },
  /* one of the crew link's settings (crew_tries_browser, crew_session_days, crew_oc_customer...) */
  saveCrewSetting(key, n) { return this._saveSetting(key, n); },
  /* days at a host that make someone experienced there */
  saveHostExperiencedDays(days) { return this._saveSetting("host_experienced_days", days); },
  /* a host is at risk when this many or fewer ACTIVE people are experienced there */
  saveHostAtRiskMax(n) { return this._saveSetting("host_at_risk_max", n); },
  /* ---------- "my part is planned" ticks (migration-2026-11-12) ----------
     One row per ticked engineer per board per day in plan_day_ready. Read per board and day, the
     first time that day is shown, and kept until Realtime says a tick changed somewhere. Without
     the table there are no ticks and the board shows no "Planned" line. */
  async ensureReadyLoaded(boardId, date) {
    if (!this.data.features.ready || !boardId || !date) return;
    const cache = this.data.ready || (this.data.ready = {});
    const key = boardId + "|" + date;
    if (cache[key]) return;
    const { data, error } = await sb.from("plan_day_ready").select("engineer_id, ticked_by, ticked_at").eq("board_id", boardId).eq("plan_date", date);
    if (error) { console.warn("plan_day_ready unavailable:", error.message || error); return; }
    const out = {};
    for (const r of data || []) out[r.engineer_id] = { by: r.ticked_by || "", at: r.ticked_at || "" };
    cache[key] = out;
  },
  /* { [engineerId]: { by, at } } for a board's day, or null before it has been read */
  readyOn(boardId, date) { return (this.data.ready || {})[boardId + "|" + date] || null; },
  /* tick (on) or untick an engineer for a board's day. Ticking twice is not an error: the tick
     is there either way. The database decides who may (public.can_tick_ready). */
  async setReady(boardId, date, engineerId, on) {
    if (!this.data.features.ready) throw new Error("The database needs a one-time update before this can be saved: run supabase/migration-2026-11-12-plan-day-ready.sql in the Supabase SQL Editor.");
    if (on) {
      const { error } = await sb.from("plan_day_ready").insert({ board_id: boardId, plan_date: date, engineer_id: engineerId, ticked_by: await this._currentEmail() });
      if (error && error.code !== "23505") throw error;
    } else {
      const { error } = await sb.from("plan_day_ready").delete().eq("board_id", boardId).eq("plan_date", date).eq("engineer_id", engineerId);
      if (error) throw error;
    }
    if (this.data.ready) delete this.data.ready[boardId + "|" + date];
    await this.ensureReadyLoaded(boardId, date);
  },
  /* ---------- the crew mission link (migration-2026-12-02b-crew-link.sql) ----------
     Read per board and day: crew_status (the four steps: the latest send, and per person who opened it
     and who confirmed a change) for anyone, and crew_preview (what Send would send, and what changed
     since the last send) for someone who can edit the board. Both are dropped when Realtime says a
     send or a view changed, and the preview also when the board's missions or crew change. */
  crewOnBoard(boardId) {
    const b = this.data.boards.find((x) => x.id === boardId);
    return !!(this.data.features.crew && b && b.crewLink);
  },
  async ensureCrewLoaded(boardId, date, { preview = false } = {}) {
    if (!this.crewOnBoard(boardId) || !date) return;
    const key = boardId + "|" + date;
    const st = this.data.crew || (this.data.crew = {});
    const pv = this.data.crewPreview || (this.data.crewPreview = {});
    const jobs = [];
    if (!(key in st)) jobs.push(sb.rpc("crew_status", { p_board: boardId, p_date: date }).then(({ data, error }) => {
      if (error) { console.warn("crew_status unavailable:", error.message || error); st[key] = null; return; }
      st[key] = data;
    }));
    if (preview && !(key in pv)) jobs.push(sb.rpc("crew_preview", { p_board: boardId, p_date: date }).then(({ data, error }) => {
      pv[key] = error ? null : data;
    }));
    await Promise.all(jobs);
  },
  crewStatusOn(boardId, date) { return ((this.data.crew || {})[boardId + "|" + date]) || null; },
  crewPreviewOn(boardId, date) { return ((this.data.crewPreview || {})[boardId + "|" + date]) || null; },
  _crewForget(boardId, date) {
    if (this.data.crew) delete this.data.crew[boardId + "|" + date];
    if (this.data.crewPreview) delete this.data.crewPreview[boardId + "|" + date];
  },
  async _crewRpc(fn, args) {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw new Error(error.message || String(error));
    return data;
  },
  /* a fresh preview, for the Send dialog (never the cached one) */
  async crewPreview(boardId, date) {
    const data = await this._crewRpc("crew_preview", { p_board: boardId, p_date: date });
    (this.data.crewPreview || (this.data.crewPreview = {}))[boardId + "|" + date] = data;
    return data;
  },
  async crewSend(boardId, date) {
    const out = await this._crewRpc("crew_send", { p_board: boardId, p_date: date });
    this._crewForget(boardId, date);
    await this.ensureCrewLoaded(boardId, date, { preview: true });
    return out;
  },
  async crewWithdraw(boardId, date) {
    await this._crewRpc("crew_withdraw", { p_board: boardId, p_date: date });
    this._crewForget(boardId, date);
    await this.ensureCrewLoaded(boardId, date, { preview: true });
  },
  crewPin(boardId) { return this._crewRpc("crew_pin", { p_board: boardId }); },
  async crewSetPin(boardId, pin, signout) {
    await this._crewRpc("crew_set_pin", { p_board: boardId, p_pin: pin, p_signout: !!signout });
    // the steps keep what they read; only "a PIN is set" changes (the PIN table sends no Realtime events)
    for (const [k, v] of Object.entries(this.data.crew || {})) if (k.startsWith(boardId + "|") && v) v.pin_set = true;
    for (const [k, v] of Object.entries(this.data.crewPreview || {})) if (k.startsWith(boardId + "|") && v) v.pin_set = true;
  },
  /* ---------- crew notes (migration-2026-12-14-crew-notes.sql) ----------
     The notes of a board's day, each with who it reaches that day and who has read it (crew_notes_status), read per board
     and day and dropped when Realtime says a note or a read changed, or when the day's missions or crew change (a group is
     worked out from the plan). Written through crew_note_save and crew_note_withdraw. */
  notesOnBoard(boardId) { return !!(this.data.features.crewNotes && this.crewOnBoard(boardId)); },
  async ensureNotesLoaded(boardId, date) {
    if (!this.notesOnBoard(boardId) || !date) return;
    const key = boardId + "|" + date;
    const busy = this._notesBusy || (this._notesBusy = {});
    // one read at a time: a second caller waits for the read already under way; a read that Realtime dropped while it
    // was under way (a note or a read changed meanwhile) is done again
    for (let i = 0; i < 3; i++) {
      const nt = this.data.notes || (this.data.notes = {});
      if (key in nt) return;
      if (!busy[key]) {
        busy[key] = sb.rpc("crew_notes_status", { p_board: boardId, p_date: date }).then(({ data, error }) => {
          if (error) console.warn("crew_notes_status unavailable:", error.message || error);
          if (this.data.notes === nt) nt[key] = error ? null : Array.isArray(data) ? data : [];
        }).finally(() => { delete busy[key]; });
      }
      await busy[key];
    }
  },
  notesOn(boardId, date) { const v = (this.data.notes || {})[boardId + "|" + date]; return Array.isArray(v) ? v : null; },
  _notesForget(boardId) {
    if (!this.data.notes) return;
    if (!boardId) { this.data.notes = {}; return; }
    for (const k of Object.keys(this.data.notes)) if (k.startsWith(boardId + "|")) delete this.data.notes[k];
  },
  /* post (no id) or change a note: { id, boardId, from, to, body, mustRead, audience, people, missionNumber, engineerId, value } */
  async saveCrewNote(n) {
    const id = await this._crewRpc("crew_note_save", {
      p_id: n.id || null, p_board: n.boardId, p_from: n.from, p_to: n.to, p_body: n.body, p_must: !!n.mustRead,
      p_audience: n.audience, p_people: n.audience === "people" ? n.people : null,
      p_mission: n.audience === "mission" ? n.missionNumber : null, p_engineer: n.audience === "engineer" ? n.engineerId : null,
      p_value: ["area", "position", "contract"].includes(n.audience) ? n.value : null });
    this._notesForget(n.boardId);
    return id;
  },
  async withdrawCrewNote(id, boardId) {
    await this._crewRpc("crew_note_withdraw", { p_id: id });
    this._notesForget(boardId);
  },
  crewClearPhone(employeeId) { return this._crewRpc("crew_clear_phone", { p_employee: employeeId }); },
  crewPerson(employeeId) { return this._crewRpc("crew_person", { p_employee: employeeId }); },
  /* Settings -> Boards: the crew link switch and the reminder time ("HH:MM") */
  async saveBoardCrew(boardId, { crewLink, crewReminder, crewMessage, crewMessageAgain }) {
    const patch = {};
    if (crewLink !== undefined) patch.crew_link = !!crewLink;
    if (crewReminder !== undefined) patch.crew_reminder = crewReminder;
    // a blank message goes back to the default text
    if (crewMessage !== undefined) patch.crew_message = String(crewMessage || "").trim() || null;
    if (crewMessageAgain !== undefined) patch.crew_message_again = String(crewMessageAgain || "").trim() || null;
    const { error } = await sb.from("boards").update(patch).eq("id", boardId);
    if (error) throw error;
    await this._loadBoards();
  },
  /* how many characters a mission number's site code has (BANGN: 5) */
  saveMissionPrefixLength(n) { return this._saveSetting("mission_prefix_length", n); },
  async loadMissionRegister() {
    if (!this.data.features.missions) { this.data.register = []; this.data.numberHistory = []; return; }
    const [reg, hist] = await Promise.all([
      fetchAllPages(() => sb.from("mission_register").select("*").order("number")),
      sb.from("mission_number_history").select("*").order("valid_from"),
    ]);
    if (hist.error) throw hist.error;
    this.data.register = (reg || []).map((r) => this._registerFromRow(r));
    this.data.numberHistory = (hist.data || []).map((h) => ({ oldNumber: h.old_number, newNumber: h.new_number, validFrom: h.valid_from, enteredBy: h.entered_by || "", enteredAt: h.entered_at }));
  },
  /* ---------- the job details of a mission, the Mission lists and the host contacts (migration-2026-12-09) ----------
     The details are once per MISSION (the team's answer of 8 Dec): a save changes every register row with the number, so
     Day and Night, and a mission on two boards, agree. They need the 'missions' area (Engineer and up, Site Admin). */
  async loadMissionLists() {
    if (!(this.data.features && this.data.features.missionDetails)) { this.data.missionLists = []; return; }
    const { data, error } = await sb.from("mission_lists").select("*").order("kind").order("parent").order("sort").order("value");
    if (error) throw error;
    this.data.missionLists = (data || []).map((l) => ({ id: l.id, kind: l.kind, value: l.value, parent: l.parent || "", sort: l.sort || 0, active: l.active !== false }));
  },
  /* the values of one list, in order; `parent` narrows the sub-systems to one System; `keep` is a value that is
     offered even when it has been switched off, so a mission that already has it still shows it */
  missionListValues(kind, { parent, keep } = {}) {
    const rows = (this.data.missionLists || []).filter((l) => l.kind === kind && (l.active || l.value === keep) && (parent === undefined || l.parent === parent));
    return [...new Set(rows.map((l) => l.value))];
  },
  /* One save, for every row of the mission. `d` holds only the fields to change, in the app's own names. */
  async saveMissionDetails(number, d) {
    if (!(this.data.features && this.data.features.missionDetails)) throw new Error("Saving the job details needs a one-time database update (migration-2026-12-09-mission-details.sql).");
    const patch = {};
    const text = (v) => { const t = String(v == null ? "" : v).trim(); return t || null; };
    if ("customerCode" in d) patch.customer_code = text(d.customerCode) && String(d.customerCode).trim().toUpperCase().replace(/\s+/g, "");
    if ("prescriber" in d) patch.prescriber = text(d.prescriber);
    if ("description" in d) patch.description = text(d.description);
    if ("parts" in d) patch.parts = cleanParts(d.parts);
    if ("system" in d) patch.system = text(d.system);
    if ("subSystem" in d) patch.sub_system = text(d.subSystem);
    if ("missionType" in d) patch.mission_type = text(d.missionType);
    if ("operation" in d) patch.operation = text(d.operation);
    if ("breakpoint" in d) {
      const b = d.breakpoint || {};
      patch.breakpoint_tbc = !!b.tbc;
      patch.breakpoint_qty = b.tbc || b.qty === "" || b.qty == null ? null : Number(b.qty);
      patch.breakpoint_unit = b.tbc ? null : text(b.unit);
    }
    if ("agreedPace" in d) patch.agreed_pace = cleanPace(d.agreedPace);
    if ("wishedPace" in d) patch.wished_pace = cleanPace(d.wishedPace);
    if ("customerContacts" in d) patch.customer_contacts = cleanContacts(d.customerContacts);
    if ("wiStatus" in d) patch.wi_status = d.wiStatus || "Waiting";
    if (!Object.keys(patch).length) return 0;
    const by = await this._currentEmail();
    const { data, error } = await sb.from("mission_register").update({ ...patch, updated_at: new Date().toISOString(), updated_by: by }).eq("number", number).select("id");
    if (error) throw error;
    // RLS shows a role that may not edit as "0 rows changed", not as an error
    if (!(data || []).length) throw new Error("Your role cannot change the job details of this mission.");
    await this.loadMissionRegister();
    return data.length;
  },
  /* The host's contacts: [{ name, email }]. Shared by every mission at the host. */
  async saveHostContacts(hostName, contacts) {
    if (!(this.data.features && this.data.features.missionDetails)) throw new Error("Saving host contacts needs a one-time database update (migration-2026-12-09-mission-details.sql).");
    const { data, error } = await sb.from("hosts").update({ contacts: cleanContacts(contacts), updated_at: new Date().toISOString() }).eq("name", hostName).select("id");
    if (error) throw error;
    if (!(data || []).length) throw new Error(`${hostName} is not in the Host list, or your role cannot change it.`);
    await this._loadHosts();
  },
  /* ---------- the admin and invoicing details of a mission (migration-2026-12-10) ----------
     The plain fields (DATA ENTRY, MO status, documents sent to finance, invoicing type, rate profile, risk analysis,
     invoice timing) are on the register rows like the job details. The rates (customer rates, Rate/Piece) and the notes
     are in two tables only the roles with the "Mission admin and rates" right can read; the management fee and the
     transport are in a third that has its own right, "Mission fee and transport" (an Engineer reads it to begin with).
     For a role without the right the rows come back empty, so this side never has to decide who may see them. */
  async loadMissionMoney() {
    this.data.missionRates = {};
    this.data.missionFees = {};
    this.data.missionNotes = [];
    if (!(this.data.features && this.data.features.missionAdmin)) return;
    const [rates, fees, notes] = await Promise.all([
      fetchAllPages(() => sb.from("mission_rates").select("*")),
      fetchAllPages(() => sb.from("mission_fees").select("*")),
      fetchAllPages(() => sb.from("mission_notes").select("*").order("created_at")),
    ]);
    for (const r of rates || []) {
      this.data.missionRates[r.register_id] = {
        registerId: r.register_id, customerRates: cleanRates(r.customer_rates), pieceRates: cleanRates(r.piece_rates), updatedAt: r.updated_at || null,
      };
    }
    for (const f of fees || []) {
      this.data.missionFees[f.register_id] = { registerId: f.register_id, managementFee: f.management_fee || "", transport: f.transport || "", updatedAt: f.updated_at || null };
    }
    this.data.missionNotes = (notes || []).map((n) => ({ id: n.id, registerId: n.register_id, body: n.body, createdAt: n.created_at, createdBy: n.created_by || "" }));
  },
  /* the register rows of a mission, the most recently changed first */
  _rowsOfMission(number) {
    return (this.data.register || []).filter((r) => r.number === number).sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  },
  /* What the screen shows for a mission: the money of its most recently changed row (a save changes all of them) and
     the notes of every row, oldest first. */
  missionMoneyFor(number) {
    const rows = this._rowsOfMission(number);
    const ids = new Set(rows.map((r) => r.id));
    const rates = rows.map((r) => (this.data.missionRates || {})[r.id]).find(Boolean) || { customerRates: [], pieceRates: [] };
    const fees = rows.map((r) => (this.data.missionFees || {})[r.id]).find(Boolean) || { managementFee: "", transport: "" };
    const notes = (this.data.missionNotes || []).filter((n) => ids.has(n.registerId)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    return { customerRates: rates.customerRates, pieceRates: rates.pieceRates, managementFee: fees.managementFee, transport: fees.transport, notes };
  },
  /* the plain admin fields, once per mission: one save for every row with the number */
  async saveMissionAdmin(number, d) {
    if (!(this.data.features && this.data.features.missionAdmin)) throw new Error("Saving the admin and invoicing details needs a one-time database update (migration-2026-12-10-mission-admin.sql).");
    const patch = {};
    const text = (v) => _t(v) || null;
    if ("dataEntry" in d) patch.data_entry = text(d.dataEntry);
    if ("moStatus" in d) patch.mo_status = text(d.moStatus);
    if ("financeDocs" in d) patch.finance_docs = cleanStrings(d.financeDocs);
    if ("financeRemark" in d) patch.finance_remark = text(d.financeRemark);
    if ("invoicingType" in d) patch.invoicing_type = text(d.invoicingType);
    if ("rateProfile" in d) patch.rate_profile = text(d.rateProfile);
    if ("riskAnalysis" in d) patch.risk_analysis = text(d.riskAnalysis);
    if ("invoiceTiming" in d) patch.invoice_timing = text(d.invoiceTiming);
    if (!Object.keys(patch).length) return 0;
    const by = await this._currentEmail();
    const { data, error } = await sb.from("mission_register").update({ ...patch, updated_at: new Date().toISOString(), updated_by: by }).eq("number", number).select("id");
    if (error) throw error;
    if (!(data || []).length) throw new Error("Your role cannot change the admin and invoicing details of this mission.");
    await this.loadMissionRegister();
    return data.length;
  },
  /* The rates, once per mission: a rates row for every register row with the number (so a renumber or a merge, which move
     rows, take it along). `d` holds only the parts to change. */
  async saveMissionRates(number, d) {
    if (!(this.data.features && this.data.features.missionAdmin)) throw new Error("Saving the rates needs a one-time database update (migration-2026-12-10-mission-admin.sql).");
    let rows = this._rowsOfMission(number);
    if (!rows.length) { await this.loadMissionRegister(); rows = this._rowsOfMission(number); }
    if (!rows.length) throw new Error(`Mission ${number} is not in the register.`);
    const current = this.missionMoneyFor(number);
    const next = {
      customerRates: "customerRates" in d ? cleanRates(d.customerRates) : current.customerRates,
      pieceRates: "pieceRates" in d ? cleanRates(d.pieceRates) : current.pieceRates,
    };
    const by = await this._currentEmail();
    const now = new Date().toISOString();
    const { data, error } = await sb.from("mission_rates").upsert(rows.map((r) => ({
      register_id: r.id, customer_rates: next.customerRates, piece_rates: next.pieceRates, updated_at: now, updated_by: by,
    })), { onConflict: "register_id" }).select("register_id");
    if (error) {
      if (/row-level security/i.test(error.message || "")) throw new Error("Your role cannot change the rates of this mission.");
      throw error;
    }
    if (!(data || []).length) throw new Error("Your role cannot change the rates of this mission.");
    await this.loadMissionMoney();
    return data.length;
  },
  /* The management fee and the transportation and additional cost, once per mission like the rates, under their own right. */
  async saveMissionFees(number, d) {
    if (!(this.data.features && this.data.features.missionAdmin)) throw new Error("Saving the fee and transport needs a one-time database update (migration-2026-12-10-mission-admin.sql).");
    let rows = this._rowsOfMission(number);
    if (!rows.length) { await this.loadMissionRegister(); rows = this._rowsOfMission(number); }
    if (!rows.length) throw new Error(`Mission ${number} is not in the register.`);
    const current = this.missionMoneyFor(number);
    const next = {
      managementFee: "managementFee" in d ? _t(d.managementFee) : current.managementFee,
      transport: "transport" in d ? _t(d.transport) : current.transport,
    };
    const by = await this._currentEmail();
    const now = new Date().toISOString();
    const { data, error } = await sb.from("mission_fees").upsert(rows.map((r) => ({
      register_id: r.id, management_fee: next.managementFee || null, transport: next.transport || null, updated_at: now, updated_by: by,
    })), { onConflict: "register_id" }).select("register_id");
    if (error) {
      if (/row-level security/i.test(error.message || "")) throw new Error("Your role cannot change the fee and transport of this mission.");
      throw error;
    }
    if (!(data || []).length) throw new Error("Your role cannot change the fee and transport of this mission.");
    await this.loadMissionMoney();
    return data.length;
  },
  async addMissionNote(number, body) {
    if (!(this.data.features && this.data.features.missionAdmin)) throw new Error("Notes need a one-time database update (migration-2026-12-10-mission-admin.sql).");
    const text = _t(body);
    if (!text) throw new Error("Write the note first.");
    const row = this._rowsOfMission(number)[0];
    if (!row) throw new Error(`Mission ${number} is not in the register.`);
    const { error } = await sb.from("mission_notes").insert({ register_id: row.id, body: text, created_by: await this._currentEmail() });
    if (error) {
      if (/row-level security/i.test(error.message || "")) throw new Error("Your role cannot add notes to this mission.");
      throw error;
    }
    await this.loadMissionMoney();
  },
  async deleteMissionNote(id) {
    const { data, error } = await sb.from("mission_notes").delete().eq("id", id).select("id");
    if (error) throw error;
    if (!(data || []).length) throw new Error("Your role cannot delete this note.");
    await this.loadMissionMoney();
  },
  /* ---------- The fields a new mission must have (migration-2026-12-12-mission-required-fields.sql) ----------
     One row per required field, in the app's own names (REQUIRED_FIELD_KEYS). Everybody signed in reads the list, because the
     New mission form asks for what is on it; the "Mission required fields" right (Admin and Manager to begin with) changes it.
     A name the app does not know is ignored. Without the table nothing is required. */
  async loadMissionRequired() {
    this.data.missionRequired = [];
    if (!(this.data.features && this.data.features.missionRequired)) return;
    const { data, error } = await sb.from("mission_required_fields").select("field");
    if (error) throw error;
    this.data.missionRequired = (data || []).map((r) => r.field).filter((f) => REQUIRED_FIELD_KEYS.includes(f));
  },
  /* the required fields, as a list of keys */
  requiredFields() { return [...(this.data.missionRequired || [])]; },
  isRequiredField(key) { return (this.data.missionRequired || []).includes(key); },
  async setRequiredField(key, on) {
    if (!(this.data.features && this.data.features.missionRequired)) throw new Error("Required fields need a one-time database update (migration-2026-12-12-mission-required-fields.sql).");
    if (!REQUIRED_FIELD_KEYS.includes(key)) throw new Error("That field cannot be made required.");
    if (on) {
      const { error } = await sb.from("mission_required_fields").upsert({ field: key, created_by: await this._currentEmail() }, { onConflict: "field", ignoreDuplicates: true });
      if (error) throw error;
    } else {
      const { error } = await sb.from("mission_required_fields").delete().eq("field", key);
      if (error) throw error;
    }
    await this.loadMissionRequired();
    // RLS shows a role that may not change the list as "nothing changed", not as an error: say so
    if (this.isRequiredField(key) !== !!on) throw new Error("Your role cannot change the required fields.");
  },
  /* ---------- Sites (migration-2026-12-14-sites.sql) ----------
     The sites a mission number may start with: the code (BANGN, HEVMITH) and the full name. Everybody signed in reads the list;
     the "Sites" right (Admin, Manager, Engineer and Site Admin to begin with) adds, renames and removes. Once there is a site,
     the mission number rules (mission-number.js) take only the codes on the list, and so does the database. A site that a
     mission number starts with cannot be removed. Without the table, or with no site on it, any code in the right form works. */
  async loadSites() {
    this.data.sites = [];
    if (!(this.data.features && this.data.features.sites)) { if (typeof MissionNumber !== "undefined") MissionNumber.setSites([]); return; }
    const { data, error } = await sb.from("sites").select("code, name, created_at, created_by, updated_at, updated_by").order("code");
    if (error) throw error;
    this.data.sites = (data || []).map((r) => ({ code: r.code, name: r.name || "", createdAt: r.created_at, createdBy: r.created_by, updatedAt: r.updated_at, updatedBy: r.updated_by }));
    if (typeof MissionNumber !== "undefined") MissionNumber.setSites(this.data.sites.map((s) => s.code));
  },
  /* ---------- Saved Missions views (migration-2026-12-16-mission-views.sql) ----------
     A person's own views of the Missions tab: a name, a definition (column keys in order, filters, Open / Closed / All, group,
     sort) and one that opens first. Row level security returns only the signed-in person's rows. A view holds no mission
     values, so it shows nobody more than their role may read. */
  async loadMissionViews() {
    this.data.missionViews = [];
    if (!(this.data.features && this.data.features.missionViews)) return;
    const share = !!this.data.features.missionViewShare;
    const { data, error } = await sb.from("mission_views").select("id, name, definition, is_default, sort_order, created_at, updated_at" + (share ? ", owner_id, visibility" : "")).order("sort_order").order("name");
    if (error) throw error;
    this.data.missionViews = (data || []).map((r) => ({ id: r.id, name: r.name || "", definition: r.definition && typeof r.definition === "object" ? r.definition : {}, isDefault: !!r.is_default, sortOrder: r.sort_order || 0, createdAt: r.created_at, updatedAt: r.updated_at || null,
      shared: share && r.visibility === "shared", ownerId: share ? r.owner_id || null : null }));
  },
  /* the signed-in person's id (a shared view they made is theirs to stop sharing) */
  myId() { return (this.data.me && this.data.me.id) || null; },
  missionViews() { return [...(this.data.missionViews || [])]; },
  _needMissionViews() {
    if (!(this.data.features && this.data.features.missionViews)) throw new Error("Saved views need a one-time database update (migration-2026-12-16-mission-views.sql).");
  },
  async saveMissionView({ id, name, definition, isDefault, shared }) {
    this._needMissionViews();
    const row = { name: String(name || "").trim(), definition: definition || {} };
    if (isDefault !== undefined) row.is_default = !!isDefault;
    if (this.data.features.missionViewShare && shared !== undefined) { row.visibility = shared ? "shared" : "private"; if (shared) row.is_default = false; }
    else if (shared) throw new Error("Sharing views needs a one-time database update (migration-2026-12-17-shared-mission-views.sql).");
    let res;
    if (id) res = await sb.from("mission_views").update(row).eq("id", id).select("id");
    else res = await sb.from("mission_views").insert({ ...row, sort_order: (this.data.missionViews || []).reduce((m, v) => Math.max(m, v.sortOrder), 0) + 1 }).select("id");
    if (res.error) throw new Error(missionViewError(res.error, row.name));
    if (!(res.data || []).length) throw new Error("Your role cannot save views.");
    await this.loadMissionViews();
    return res.data[0].id;
  },
  async setDefaultMissionView(id) {
    this._needMissionViews();
    // clearing is one update, setting another: the database also keeps a person's default to one row
    const cur = (this.data.missionViews || []).find((v) => v.isDefault);
    if (cur && cur.id !== id) { const r = await sb.from("mission_views").update({ is_default: false }).eq("id", cur.id).select("id"); if (r.error) throw new Error(missionViewError(r.error, cur.name)); }
    if (id) { const r = await sb.from("mission_views").update({ is_default: true }).eq("id", id).select("id"); if (r.error) throw new Error(missionViewError(r.error, "")); }
    await this.loadMissionViews();
  },
  async deleteMissionView(id) {
    this._needMissionViews();
    const { error } = await sb.from("mission_views").delete().eq("id", id).select("id");
    if (error) throw new Error(missionViewError(error, ""));
    await this.loadMissionViews();
  },
  /* the sites, by code */
  sites() { return [...(this.data.sites || [])]; },
  siteName(code) { const s = (this.data.sites || []).find((x) => x.code === code); return s ? s.name : ""; },
  _needSites() {
    if (!(this.data.features && this.data.features.sites)) throw new Error("Sites need a one-time database update (migration-2026-12-14-sites.sql).");
  },
  async addSite(code, name) {
    this._needSites();
    const { error } = await sb.from("sites").insert({ code: String(code || "").trim().toUpperCase(), name: String(name || "").trim() });
    if (error) throw new Error(siteError(error, code));
    await this.loadSites();
  },
  async renameSite(code, name) {
    this._needSites();
    const { data, error } = await sb.from("sites").update({ name: String(name || "").trim() }).eq("code", code).select("code");
    if (error) throw new Error(siteError(error, code));
    if (!(data || []).length) throw new Error("Your role cannot change the sites.");
    await this.loadSites();
  },
  async removeSite(code) {
    this._needSites();
    const { data, error } = await sb.from("sites").delete().eq("code", code).select("code");
    if (error) throw new Error(siteError(error, code));
    if (!(data || []).length) throw new Error("Your role cannot change the sites.");
    await this.loadSites();
  },
  /* ---------- The monthly suffix (migration-2026-12-11-mission-suffix.sql) ----------
     One period per suffix of a mission number: the suffix in force is the open one. Everybody signed in reads them; the
     Admin team (the missionadmin right) starts them. The crew never sees the suffix: the board keeps the yearly number. */
  async loadMissionSuffixes() {
    this.data.missionSuffixes = [];
    if (!(this.data.features && this.data.features.missionSuffix)) return;
    const rows = await fetchAllPages(() => sb.from("mission_suffixes").select("*").order("number").order("suffix"));
    this.data.missionSuffixes = (rows || []).map((x) => ({
      id: x.id, number: x.number, suffix: x.suffix, month: x.month, startsOn: x.starts_on, endsOn: x.ends_on || null,
      plan: x.plan === "close" ? "close" : "continue", etraqCreated: !!x.etraq_created, etraqMarkedAt: x.etraq_marked_at || null,
      etraqMarkedBy: x.etraq_marked_by || "", reason: x.reason || "", createdAt: x.created_at || null, createdBy: x.created_by || "",
    }));
  },
  /* the periods of one number, oldest first */
  suffixesOf(number) {
    return (this.data.missionSuffixes || []).filter((x) => x.number === number).sort((a, b) => (a.suffix < b.suffix ? -1 : a.suffix > b.suffix ? 1 : 0));
  },
  /* the suffix in force (the open period) of a number, or null */
  currentSuffix(number) {
    return (this.data.missionSuffixes || []).find((x) => x.number === number && !x.endsOn) || null;
  },
  /* the next suffix after the last one of a number: AA when it has none, AB after AA, BA after AZ; null after ZZ */
  nextSuffixOf(number) {
    const mine = this.suffixesOf(number);
    const last = mine.length ? mine[mine.length - 1].suffix : null;
    if (!last) return "AA";
    if (last === "ZZ") return null;
    return last[1] === "Z" ? String.fromCharCode(last.charCodeAt(0) + 1) + "A" : last[0] + String.fromCharCode(last.charCodeAt(1) + 1);
  },
  _needSuffix() {
    if (!(this.data.features && this.data.features.missionSuffix)) throw new Error("The monthly suffix needs a one-time database update (migration-2026-12-11-mission-suffix.sql).");
  },
  /* The next suffix of an open mission from `startsOn`; the one in force ends the day before. `suffix` is for the first one of a
     mission that already has a suffix in Etraq. Returns the suffix. */
  async startMissionSuffix(number, startsOn, reason, suffix) {
    this._needSuffix();
    const { data, error } = await sb.rpc("start_mission_suffix", { p_number: number, p_starts_on: startsOn, p_reason: reason || null, p_suffix: suffix || null });
    if (error) throw error;
    await this.loadMissionSuffixes();
    return data;
  },
  /* The monthly routine, all or nothing. items: [{ number, plan: "continue" | "close", finish? }]. Returns { started, closed }. */
  async startMonthlySuffixes(month, items) {
    this._needSuffix();
    const { data, error } = await sb.rpc("start_monthly_suffixes", { p_month: month, p_items: items });
    if (error) throw error;
    this._invalidatePlans();
    await this.loadMissionRegister();
    await this.loadMissionSuffixes();
    return { started: (data && data.started) || 0, closed: (data && data.closed) || 0 };
  },
  /* Continue or Close at month end, for the suffix in force */
  async setSuffixPlan(id, plan) {
    this._needSuffix();
    const { data, error } = await sb.from("mission_suffixes").update({ plan: plan === "close" ? "close" : "continue", updated_at: new Date().toISOString() }).eq("id", id).select("id");
    if (error) throw error;
    if (!(data || []).length) throw new Error("Your role cannot change suffixes.");
    await this.loadMissionSuffixes();
  },
  /* the "Created in Etraq" tick */
  async setSuffixEtraq(id, done) {
    this._needSuffix();
    const by = await this._currentEmail();
    const now = new Date().toISOString();
    const { data, error } = await sb.from("mission_suffixes")
      .update({ etraq_created: !!done, etraq_marked_at: done ? now : null, etraq_marked_by: done ? by : null, updated_at: now }).eq("id", id).select("id");
    if (error) throw error;
    if (!(data || []).length) throw new Error("Your role cannot change suffixes.");
    await this.loadMissionSuffixes();
  },
  /* Add values to a list. `items`: [{ value, parent? }]; a value already there is left alone. Returns how many were added. */
  async addMissionListItems(kind, items) {
    const have = new Set((this.data.missionLists || []).filter((l) => l.kind === kind).map((l) => l.parent + "\u0001" + l.value.toLowerCase()));
    let sort = Math.max(0, ...(this.data.missionLists || []).filter((l) => l.kind === kind).map((l) => l.sort)) + 1;
    const rows = [];
    for (const it of items || []) {
      const value = String(it.value || "").trim().replace(/\s+/g, " ");
      let parent = kind === "subsystem" ? String(it.parent || "").trim().replace(/\s+/g, " ") : "";
      // a System typed in other capitals is the System that is there
      const sys = parent && (this.data.missionLists || []).find((l) => l.kind === "system" && l.value.toLowerCase() === parent.toLowerCase());
      if (sys) parent = sys.value;
      if (!value || (kind === "subsystem" && !parent)) continue;
      const key = parent + "\u0001" + value.toLowerCase();
      if (have.has(key)) continue;
      have.add(key);
      rows.push({ kind, value, parent, sort: sort++, updated_by: await this._currentEmail() });
    }
    if (!rows.length) return 0;
    const { error } = await sb.from("mission_lists").insert(rows);
    if (error) throw error;
    await this.loadMissionLists();
    return rows.length;
  },
  async updateMissionListItem(id, patch) {
    const row = { updated_at: new Date().toISOString(), updated_by: await this._currentEmail() };
    if (patch.value !== undefined) row.value = String(patch.value).trim().replace(/\s+/g, " ");
    if (patch.active !== undefined) row.active = !!patch.active;
    if (patch.sort !== undefined) row.sort = patch.sort;
    const was = (this.data.missionLists || []).find((l) => l.id === id);
    const { data, error } = await sb.from("mission_lists").update(row).eq("id", id).select("id");
    if (error) throw error;
    if (!(data || []).length) throw new Error("Your role cannot change the Mission lists.");
    // a renamed System takes its sub-systems with it (missions keep the words they were saved with)
    if (was && was.kind === "system" && row.value && row.value !== was.value) {
      const { error: e2 } = await sb.from("mission_lists").update({ parent: row.value }).eq("kind", "subsystem").eq("parent", was.value);
      if (e2) throw e2;
    }
    await this.loadMissionLists();
  },
  async deleteMissionListItem(id) {
    const { data, error } = await sb.from("mission_lists").delete().eq("id", id).select("id");
    if (error) throw error;
    if (!(data || []).length) throw new Error("Your role cannot change the Mission lists.");
    await this.loadMissionLists();
  },
  /* What the Missions tab needs to say how each mission has been staffed lately: for the last
     `spanDays` days up to `today`, every mission row with how many people were on it and whether it
     was hidden, grouped by board + number + shift, and each board's working dates (weekends and
     holidays left out). MissionActivity.summarise (mission-activity.js) turns this into the average
     crew and the "no crew for N working days" count. Two reads, like getUtilizationRange.
     `date` is the day on screen: the Crew column shows who is on each mission that day, so a day outside
     the six weeks (a future day, an old one) is read too, on its own.
     Returns { rows: { "board|number|shift": { [date]: { crew, hidden } } }, working: { [boardId]: [date…] } }. */
  async getMissionActivity(today, spanDays = 42, date = null) {
    const out = { rows: {}, working: {} };
    if (!this.data.features.missions) return out;
    const from = addDaysISO(today, -(spanDays - 1));
    const outside = !!date && (date < from || date > today);
    // a highlight (the gold frame on the board) is a column from migration-2026-10-28
    const cols = "id, board_id, plan_date, number, shift, hidden" + (this.data.features.highlight ? ", highlight, highlight_note" : "");
    const read = (lo, hi) => Promise.all([
      fetchAllPages(() => sb.from("missions").select(cols).gte("plan_date", lo).lte("plan_date", hi)),
      fetchAllPages(() => sb.from("assignments").select("employee_id, plan_date, mission_id").gte("plan_date", lo).lte("plan_date", hi)),
    ]);
    const [win, extra] = await Promise.all([read(from, today), outside ? read(date, date) : Promise.resolve([[], []])]);
    const missionRows = [...(win[0] || []), ...(extra[0] || [])];
    const assignRows = [...(win[1] || []), ...(extra[1] || [])];
    const empById = new Map(this.data.employees.map((e) => [e.id, e]));
    // the same rule as the Overview's headcount: a person counts from the day they were added until they were deactivated
    const counts = (id, date) => {
      const e = empById.get(id);
      return !!e && this.rosterOn(e, date) && !(e.addedOn && e.addedOn > date);
    };
    const byId = new Map();
    for (const m of missionRows || []) {
      const key = `${m.board_id}|${m.number}|${m.shift || "day"}`;
      const rows = (out.rows[key] = out.rows[key] || {});
      const cell = (rows[m.plan_date] = rows[m.plan_date] || { crew: 0, hidden: false, highlight: null, note: "" });
      if (m.hidden) cell.hidden = true;
      if (m.highlight) { cell.highlight = m.highlight; cell.note = m.highlight_note || ""; }
      byId.set(m.id, { cell, date: m.plan_date });
    }
    for (const a of assignRows || []) {
      const m = a.mission_id && byId.get(a.mission_id);
      if (m && counts(a.employee_id, m.date)) m.cell.crew++;
    }
    for (const b of this.data.boards) {
      const w = [];
      for (let d = from; d <= today; d = addDaysISO(d, 1)) if (!isNonWorkingDate(d, b.id)) w.push(d);
      out.working[b.id] = w;
    }
    return out;
  },
  /* Who has worked on one mission, all time: deployment_history keeps a row per person and day, and it
     survives the mission being hidden or deleted. Matched by board and any of the mission's numbers (last
     year's too). Returns [{ employeeId, days, last }], most days first. */
  async getMissionPeople(boardId, numbers) {
    return this.missionPeopleOf(await this.getMissionHistory(boardId, numbers));
  },
  /* The same deployment_history rows, one per person and day, for the mission panel's Crew and History tabs:
     [{ employee_id, plan_date }]. [] where the table is not there yet. */
  async getMissionHistory(boardId, numbers) {
    try {
      return (await fetchAllPages(() => sb.from("deployment_history").select("employee_id, plan_date")
        .eq("board_id", boardId).in("mission_number", numbers))) || [];
    } catch (error) {
      if (this._tableMissing(error)) return [];
      throw error;
    }
  },
  /* rows -> [{ employeeId, days, first, last }], most days first */
  missionPeopleOf(rows) {
    const by = new Map();
    for (const r of rows || []) {
      const x = by.get(r.employee_id) || by.set(r.employee_id, { employeeId: r.employee_id, dates: new Set(), first: "", last: "" }).get(r.employee_id);
      x.dates.add(r.plan_date);
      if (r.plan_date > x.last) x.last = r.plan_date;
      if (!x.first || r.plan_date < x.first) x.first = r.plan_date;
    }
    return [...by.values()].map((x) => ({ employeeId: x.employeeId, days: x.dates.size, first: x.first, last: x.last }))
      .sort((a, b) => b.days - a.days || b.last.localeCompare(a.last));
  },
  /* The crew a mission had the last time it had one before `before` (YYYY-MM-DD): the mission's own days on
     this board and shift, by any of its numbers (last year's too), newest first, and the first of them that
     had people on it. Looks back over its last 60 days on the board. Returns { date, employeeIds } or null. */
  async getMissionLastCrew(boardId, numbers, shift, before) {
    const { data: days, error } = await sb.from("missions").select("id, plan_date")
      .eq("board_id", boardId).in("number", numbers).eq("shift", shift).lt("plan_date", before)
      .order("plan_date", { ascending: false }).limit(60);
    if (error) throw error;
    if (!days || !days.length) return null;
    const { data: rows, error: aErr } = await sb.from("assignments").select("employee_id, mission_id").in("mission_id", days.map((d) => d.id));
    if (aErr) throw aErr;
    for (const d of days) {
      const crew = (rows || []).filter((a) => a.mission_id === d.id).map((a) => a.employee_id);
      if (crew.length) return { date: d.plan_date, employeeIds: crew };
    }
    return null;
  },
  /* the number a mission had before `number` (last year's), or null */
  previousNumber(number) {
    const h = (this.data.numberHistory || []).filter((x) => x.newNumber === number).pop();
    return h ? h.oldNumber : null;
  },
  /* the number `number` replaced, while the board still shows it beside the new one (the first
     two weeks after the new number was entered, MissionNumber.showsOldNumber); else null.
     Only a number that was really somebody's gets this: a new-year number, or the Etraq number that
     replaced a temporary one. A typo corrected (a stray dot or space, "108") is not a new number, so
     nothing is shown beside it, though the history keeps it for numberChain and the search.
     enteredAt is the server's timestamp, read as a date in the browser's own time zone. */
  recentOldNumber(number, today) {
    const h = (this.data.numberHistory || []).filter((x) => x.newNumber === number).pop();
    if (!h || typeof MissionNumber === "undefined") return null;
    if (MissionNumber.kindOf(h.oldNumber) === "bad") return null;
    const t = new Date(h.enteredAt);
    const entered = isNaN(t) ? String(h.enteredAt || "").slice(0, 10)
      : t.getFullYear() + "-" + String(t.getMonth() + 1).padStart(2, "0") + "-" + String(t.getDate()).padStart(2, "0");
    return MissionNumber.showsOldNumber(entered, today) ? h.oldNumber : null;
  },
  /* every number one mission has had, oldest first, ending with `number` */
  numberChain(number) {
    const chain = [number];
    let cur = number;
    for (let guard = 0; guard < 50; guard++) {
      const prev = this.previousNumber(cur);
      if (!prev || chain.includes(prev)) break;
      chain.unshift(prev);
      cur = prev;
    }
    return chain;
  },
  registerFor(boardId, number, shift) {
    return (this.data.register || []).find((r) => r.boardId === boardId && r.number === number && r.shift === shift) || null;
  },
  /* true when that mission is closed and `date` is after its last working day */
  isClosedOn(boardId, number, shift, date) {
    const r = this.registerFor(boardId, number, shift);
    return !!(r && r.status === "closed" && r.closedOn && date > r.closedOn);
  },
  async closeMission(id, closedOn, note) {
    const { error } = await sb.rpc("close_mission", { p_id: id, p_closed_on: closedOn, p_note: note || null });
    if (error) throw error;
    this._invalidatePlans();
    await this.loadMissionRegister();
    await this.loadMissionSuffixes();   // a mission closed on every board and shift ends its suffix
  },
  async reopenMission(id) {
    const { error } = await sb.rpc("reopen_mission", { p_id: id });
    if (error) throw error;
    await this.loadMissionRegister();
    await this.loadMissionSuffixes();
  },
  /* items: [{ old, new }]; every day from validFrom on takes the new number. Returns how many changed. */
  async renumberMissions(items, validFrom) {
    const { data, error } = await sb.rpc("renumber_missions", { p_items: items, p_valid_from: validFrom });
    if (error) throw error;
    this._invalidatePlans();
    this._invalidateForecast && this._invalidateForecast();
    await this.loadMissionRegister();
    await this.loadMissionSuffixes();   // the old number's suffix ends; the new number starts again at AA
    return data || 0;
  },
  /* A wrong or temporary mission number corrected on every day: the Missions list rows (all boards,
     both shifts), the board and forecast days and the Host Record (migration-2026-11-11). Engineer and
     up, and Site Admin. Returns how many Missions list rows changed. */
  async replaceMissionNumber(oldNumber, newNumber, { merge = false } = {}) {
    // merge: the new number is already the same job's other spelling (same board and shift): merge_mission_number
    const fn = merge ? "merge_mission_number" : "replace_mission_number";
    const { data, error } = await sb.rpc(fn, { p_old: oldNumber, p_new: newNumber });
    if (error) {
      if (merge && (error.code === "PGRST202" || error.code === "42883" || /merge_mission_number/.test(error.message || "") && /find|exist/i.test(error.message || ""))) {
        throw new Error("The database needs a one-time update before two missions can be merged: run supabase/migration-2026-11-18b-merge-mission-number.sql in the Supabase SQL Editor.");
      }
      // a database without the migration: PostgREST cannot find the function
      if (error.code === "PGRST202" || error.code === "42883" || /replace_mission_number/.test(error.message || "") && /find|exist/i.test(error.message || "")) {
        throw new Error("The database needs a one-time update before a mission number can be corrected: run supabase/migration-2026-11-11-mission-number-rules.sql in the Supabase SQL Editor.");
      }
      throw error;
    }
    this._invalidatePlans();
    this._invalidateForecast && this._invalidateForecast();
    await this.loadMissionRegister();
    await this.loadMissionSuffixes();   // a corrected or merged number takes its suffixes along
    return data || 0;
  },
  /* Put register missions on a day, with the details the register holds (no crew). A mission
     already on that day, or closed before it, is skipped. Returns { added, skipped }. */
  async addMissionsFromRegister(boardId, date, ids, hostByRegisterId = {}) {
    const rows = (this.data.register || []).filter((r) => ids.includes(r.id) && r.boardId === boardId && r.status === "open");
    if (!rows.length) return { added: 0, skipped: ids.length, sameHost: [] };
    const updatedBy = await this._currentEmail();
    const night = (r) => r.shift === "night";
    // a mission with several hosts goes on the day at the host the person chose (one card per host: the same mission at
    // a second host on the same day is another card; the same host twice is refused, and reported in `sameHost`)
    const { data: onDay, error: dayErr } = await sb.from("missions").select("number, shift, host").eq("board_id", boardId).eq("plan_date", date);
    if (dayErr) throw dayErr;
    const have = new Set((onDay || []).map((m) => m.number + "|" + m.shift + "|" + m.host));
    const sameHost = [], picked = [];
    for (const r of rows) {
      const host = (hostByRegisterId[r.id] || r.host || "").trim();
      if (have.has(r.number + "|" + r.shift + "|" + host)) { sameHost.push({ number: r.number, shift: r.shift, host }); continue; }
      have.add(r.number + "|" + r.shift + "|" + host);
      picked.push({ r, host });
    }
    const inserts = picked.map(({ r, host }) => ({
      board_id: boardId, plan_date: date, number: r.number, host, customer: r.customer, shift: r.shift,
      start_time: r.startTime || (night(r) ? "20:00" : "08:00"), end_time: r.endTime || (night(r) ? "05:00" : "17:00"),
      engineer_id: r.engineerId, ppe: r.ppe || null, remark: r.remark || null, updated_by: updatedBy,
    }));
    const count = async () => (await sb.from("missions").select("id", { count: "exact", head: true }).eq("board_id", boardId).eq("plan_date", date)).count || 0;
    const before = await count();
    await this._upsertMissionsGuarded(inserts);
    const added = (await count()) - before;
    this._invalidatePlans();
    await this.loadMissionRegister();
    return { added, skipped: ids.length - added, sameHost };
  },

  /* The hosts a mission is done at (one customer, several hosts): the Missions list row's list. `hosts` is every host,
     the mission's own included; one host (or none) means a plain single-host mission. Needs migration-2026-11-19. */
  async setRegisterHosts(boardId, number, shift, hosts) {
    if (!(this.data.features && this.data.features.missionHosts)) return;
    const list = [...new Set((hosts || []).map((h) => String(h || "").trim()).filter(Boolean))];
    const { error } = await sb.from("mission_register").update({ hosts: list.length > 1 ? list : [], updated_at: new Date().toISOString() })
      .eq("board_id", boardId).eq("number", number).eq("shift", shift);
    if (error) throw error;
    await this.loadMissionRegister();
  },

  /* Bulk edit on the Missions tab (bulk-edit.js planMissions): new missions (source 'list', no
     day yet), changed details, then reopen, close and the new-year numbers through their RPCs.
     One row failing does not stop the rest; uploading the same file again only changes what
     still differs. Returns { updated, created, failed }. */
  /* The workbook import (mission-import.js): applies the plan the Admin read in the preview. Missions new to the app are added to
     the Missions LIST of `boardId` on `shift` (source "list": on no day, ready for an Engineer to bring onto the board); the
     ones already there are only filled. Each mission is saved on its own, so one that fails is listed and the rest still go in;
     running it again fills what is missing and adds nothing twice. Returns { created, filled, periods, previous, notes, failed[] }. */
  async applyWorkbookImport(plan, { boardId, shift, onBoardDate = "" }) {
    const missions = ((plan && plan.missions) || []).filter((m) => m.kind === "create" || m.kind === "fill");
    const out = { created: 0, filled: 0, periods: 0, previous: 0, notes: 0, failed: [], previousUnavailable: false };
    const by = await this._currentEmail();
    const now = new Date().toISOString();
    for (const m of missions) {
      try {
        if (m.kind === "create") {
          if (!boardId || !["day", "night"].includes(shift)) throw new Error("Choose the board and the shift for the new missions.");
          const r = m.register || {};
          const row = {
            board_id: boardId, number: m.number, shift, source: "list", status: r.status === "closed" ? "closed" : "open", updated_by: by,
            customer: r.customer || null, host: r.host || null, engineer_id: r.engineerId || null, opened_on: r.openedOn || null,
          };
          if (r.hosts && r.hosts.length > 1) row.hosts = r.hosts;
          if (row.status === "closed") { row.closed_on = r.closedOn || null; row.closed_by = "Workbook import"; row.closed_at = r.closedOn ? r.closedOn + "T12:00:00Z" : now; }
          const { error } = await sb.from("mission_register").insert(row);
          if (error) throw error.code === "23505" ? new Error(`${m.number} is already on that board's Missions list`) : error;
          out.created++;
        } else if (m.existingId && Object.keys(m.register || {}).length) {
          const r = m.register;
          const patch = {};
          if ("customer" in r) patch.customer = r.customer;
          if ("host" in r) patch.host = r.host;
          if ("hosts" in r) patch.hosts = r.hosts;
          if ("engineerId" in r) patch.engineer_id = r.engineerId;
          if ("openedOn" in r) patch.opened_on = r.openedOn;
          if (Object.keys(patch).length) {
            const { data, error } = await sb.from("mission_register").update({ ...patch, updated_at: now, updated_by: by }).eq("id", m.existingId).select("id");
            if (error) throw error;
            if (!(data || []).length) throw new Error("Your role cannot change this mission.");
          }
          out.filled++;
        } else out.filled++;
        // the job details and the admin fields are once per mission; the money has its own rights
        if (m.details && Object.keys(m.details).length) await this.saveMissionDetails(m.number, m.details);
        if (m.admin && Object.keys(m.admin).length) await this.saveMissionAdmin(m.number, m.admin);
        if (m.money && Object.keys(m.money).length) await this.saveMissionRates(m.number, m.money);
        if (m.fees && Object.keys(m.fees).length) await this.saveMissionFees(m.number, m.fees);
        if (m.note) { await this.addMissionNote(m.number, m.note); out.notes++; }
        if (m.periods && m.periods.length) {
          const { error } = await sb.from("mission_suffixes").insert(m.periods.map((p) => ({
            number: m.number, suffix: p.suffix, month: p.month, starts_on: p.startsOn, ends_on: p.endsOn || null, plan: p.plan === "close" ? "close" : "continue",
            reason: "Imported from the workbook", created_by: by, updated_by: by,
          })));
          if (error) throw error;
          out.periods += m.periods.length;
        }
        if (m.previous && !out.previousUnavailable) {
          const { error } = await sb.rpc("record_previous_number", { p_new: m.number, p_old: m.previous });
          if (error) {
            if (error.code === "PGRST202" || /could not find the function/i.test(error.message || "")) out.previousUnavailable = true;
            else throw error;
          } else out.previous++;
        }
      } catch (e) {
        out.failed.push({ number: m.number, message: (e && e.message) || String(e) });
      }
    }
    await this.loadMissionRegister();
    await this.loadMissionSuffixes();
    await this.loadMissionMoney();
    // "straight onto the board": every new mission that came in open goes on the chosen day, with no crew (the same as Add to board)
    if (onBoardDate && boardId) {
      const numbers = new Set(missions.filter((m) => m.kind === "create" && !(m.register && m.register.status === "closed") && !out.failed.some((f) => f.number === m.number)).map((m) => m.number));
      const rows = (this.data.register || []).filter((r) => r.boardId === boardId && r.shift === shift && r.status === "open" && numbers.has(r.number));
      out.onBoard = 0;
      if (rows.length) {
        try {
          const res = await this.addMissionsFromRegister(boardId, onBoardDate, rows.map((r) => r.id), {});
          out.onBoard = res.added;
        } catch (e) { out.onBoardError = (e && e.message) || String(e); }
      }
    }
    return out;
  },
  async applyMissionImport(plan, { createNew = false } = {}) {
    const rows = (plan && plan.rows) || [];
    const updates = rows.filter((r) => r.kind === "update");
    const creates = createNew ? rows.filter((r) => r.kind === "create") : [];
    const failed = [];
    const bad = new Set();
    const by = await this._currentEmail();
    const fail = (r, error) => { bad.add(r.rowNumber); failed.push({ rowNumber: r.rowNumber, name: r.name, message: (error && error.message) || String(error) }); };
    const dbFields = (p) => {
      const o = {};
      if (p.customer !== undefined) o.customer = p.customer || null;
      if (p.host !== undefined) o.host = p.host || null;
      if (p.engineerId !== undefined) o.engineer_id = p.engineerId || null;
      if (p.startTime) o.start_time = p.startTime;
      if (p.endTime) o.end_time = p.endTime;
      if (p.openedOn) o.opened_on = p.openedOn;
      return o;
    };
    for (const r of creates) {
      const c = r.create;
      const { error } = await sb.from("mission_register").insert({
        board_id: c.boardId, number: c.number, shift: c.shift, source: "list", status: "open", updated_by: by, ...dbFields(c),
      });
      if (error) { fail(r, error.code === "23505" ? { message: `${c.number} (${c.shift}) is already on that board's Missions list` } : error); continue; }
      // the job details are once per mission: written to every row of the number, this new one included
      if (c.details && Object.keys(c.details).length) {
        try { await this.saveMissionDetails(c.number, c.details); } catch (e) { fail(r, e); }
      }
      // the admin and invoicing details (migration-2026-12-10), and the money, for the roles that may change them
      if (c.admin) { try { await this.saveMissionAdmin(c.number, c.admin); } catch (e) { fail(r, e); } }
      if (c.money) { try { await this.saveMissionRates(c.number, c.money); } catch (e) { fail(r, e); } }
      if (c.fees) { try { await this.saveMissionFees(c.number, c.fees); } catch (e) { fail(r, e); } }
    }
    const regNumber = (id) => ((this.data.register || []).find((x) => x.id === id) || {}).number;
    const updatedNumber = (r) => regNumber(r.id);
    for (const r of updates) {
      const patch = dbFields(r.patch);
      if (Object.keys(patch).length) {
        const { error } = await sb.from("mission_register").update({ ...patch, updated_at: new Date().toISOString(), updated_by: by }).eq("id", r.id);
        if (error) { fail(r, error); continue; }
      }
      if (r.patch.details) {
        try { await this.saveMissionDetails(updatedNumber(r), r.patch.details); } catch (e) { fail(r, e); continue; }
      }
      if (r.patch.admin) {
        try { await this.saveMissionAdmin(updatedNumber(r), r.patch.admin); } catch (e) { fail(r, e); continue; }
      }
      if (r.patch.money) {
        try { await this.saveMissionRates(updatedNumber(r), r.patch.money); } catch (e) { fail(r, e); continue; }
      }
      if (r.patch.fees) {
        try { await this.saveMissionFees(updatedNumber(r), r.patch.fees); } catch (e) { fail(r, e); continue; }
      }
      if (r.reopen) { const { error } = await sb.rpc("reopen_mission", { p_id: r.id }); if (error) { fail(r, error); continue; } }
      if (r.close) { const { error } = await sb.rpc("close_mission", { p_id: r.id, p_closed_on: r.close.date, p_note: "Closed by Bulk edit" }); if (error) { fail(r, error); continue; } }
    }
    // the new-year numbers: one per old number, grouped by the year they start
    const seen = new Set();
    const byFrom = {};
    for (const r of updates) {
      if (!r.renumber || bad.has(r.rowNumber) || seen.has(r.renumber.old)) continue;
      seen.add(r.renumber.old);
      // 1 January of the new number's year, as the New-year numbers dialog works it out. A site code may have digits
      // in it (ESIE1.27.0001), so it is read by MissionNumber, never by a letters-only pattern.
      const from = MissionNumber.validFrom(r.renumber.new);
      if (!from) { fail(r, { message: `New number: ${r.renumber.new} is not in the form PREFIX.YY.NNNN` }); continue; }
      (byFrom[from] = byFrom[from] || []).push(r);
    }
    for (const [from, list] of Object.entries(byFrom)) {
      const { error } = await sb.rpc("renumber_missions", { p_items: list.map((r) => ({ old: r.renumber.old, new: r.renumber.new })), p_valid_from: from });
      if (error) for (const r of list) fail(r, error);
    }
    this._invalidatePlans();
    await this.loadMissionRegister();
    return {
      updated: updates.filter((r) => !bad.has(r.rowNumber)).length,
      created: creates.filter((r) => !bad.has(r.rowNumber)).length,
      failed,
    };
  },

  /* ---------- realtime ---------- */
  _subscribeRealtime() {
    // Drop all cached plans on any missions/assignments change — app.js's own
    // onChange handler reloads exactly what the current view needs before redrawing.
    const refreshPlanAndNotify = async (payload) => {
      this.data.plans = {};
      this.data.crewPreview = {};   // what Send to crew would send has changed with the board
      this.data.notes = {};         // a group note reaches whoever is in the group now
      this.notify(this._attributionFromPayload(payload));
    };
    const ch = sb.channel("db-changes");
    // Forward planning — registered only when its tables exist: a
    // postgres_changes filter naming a table that isn't there can make the
    // server refuse the whole channel, which would take the existing live
    // updates down with it on a database that hasn't run the migration.
    // Forecast events drop only the FORECAST cache: the confirmed plans on
    // screen elsewhere don't change because somebody moved a tentative hold.
    if (this.data.features.forecast) {
      const forecastChanged = () => { this._invalidateForecast(); this.notify({ forecast: true }); };
      ch.on("postgres_changes", { event: "*", schema: "public", table: "forecast_missions" }, forecastChanged)
        .on("postgres_changes", { event: "*", schema: "public", table: "forecast_assignments" }, forecastChanged)
        .on("postgres_changes", { event: "*", schema: "public", table: "forecast_hold_events" }, async (payload) => {
          await this.loadHoldEvents();
          // the INSERT carries the whole row: app.js toasts it to the one
          // user whose hold was taken (from_held_by), nobody else
          this.notify({ holdEvent: payload && payload.eventType === "INSERT" ? payload.new : null });
        });
    }
    if (this.data.features.loans) {
      // a loan moves people between boards for its dates: every cached plan may change
      ch.on("postgres_changes", { event: "*", schema: "public", table: "employee_loans" }, async (payload) => {
        await this._loadLoans();
        this.data.plans = {};
        this.notify(this._attributionFromPayload(payload));
      });
    }
    if (this.data.features.missions) {
      // the Missions tab, and which missions carry over
      ch.on("postgres_changes", { event: "*", schema: "public", table: "mission_register" }, async () => { await this.loadMissionRegister(); this.notify({ register: true }); });
    }
    if (this.data.features.missionDetails) {
      // a list changed in Settings: the dropdowns of everyone who has the Job details open follow
      ch.on("postgres_changes", { event: "*", schema: "public", table: "mission_lists" }, async () => { await this.loadMissionLists(); this.notify({ lists: true }); });
    }
    if (this.data.features.missionAdmin) {
      // rates, fees and notes: only a role that may see them is sent the rows (row level security), the others get nothing
      const moneyChanged = async () => { await this.loadMissionMoney(); this.notify({ money: true }); };
      ch.on("postgres_changes", { event: "*", schema: "public", table: "mission_rates" }, moneyChanged)
        .on("postgres_changes", { event: "*", schema: "public", table: "mission_fees" }, moneyChanged)
        .on("postgres_changes", { event: "*", schema: "public", table: "mission_notes" }, moneyChanged);
    }
    if (this.data.features.missionViews) {
      ch.on("postgres_changes", { event: "*", schema: "public", table: "mission_views" }, async () => { await this.loadMissionViews(); this.notify({ missionViews: true }); });
    }
    if (this.data.features.sites) {
      ch.on("postgres_changes", { event: "*", schema: "public", table: "sites" }, async () => { await this.loadSites(); this.notify({ sites: true }); });
    }
    if (this.data.features.missionRequired) {
      ch.on("postgres_changes", { event: "*", schema: "public", table: "mission_required_fields" }, async () => { await this.loadMissionRequired(); this.notify({ required: true }); });
    }
    if (this.data.features.missionSuffix) {
      ch.on("postgres_changes", { event: "*", schema: "public", table: "mission_suffixes" }, async () => { await this.loadMissionSuffixes(); this.notify({ suffixes: true }); });
    }
    if (this.data.features.appSettings) {
      // a changed rule redraws the Host tab, Overview and the report for everybody
      ch.on("postgres_changes", { event: "*", schema: "public", table: "app_settings" }, async () => { await this._loadSettings(); this.notify({ settings: true }); });
    }
    if (this.data.features.crew) {
      // a send, a withdraw, someone opening their card or pressing Got it: the four steps are read again
      const crewChanged = () => { this.data.crew = {}; this.data.crewPreview = {}; this.notify({ crew: true }); };
      ch.on("postgres_changes", { event: "*", schema: "public", table: "crew_sends" }, crewChanged)
        .on("postgres_changes", { event: "*", schema: "public", table: "crew_views" }, crewChanged);
    }
    if (this.data.features.crewNotes) {
      // a note posted, changed or withdrawn, someone opening it or pressing Got it: the day's notes are read again
      const notesChanged = () => { this.data.notes = {}; this.notify({ notes: true }); };
      ch.on("postgres_changes", { event: "*", schema: "public", table: "crew_notes" }, notesChanged)
        .on("postgres_changes", { event: "*", schema: "public", table: "crew_note_reads" }, notesChanged);
    }
    if (this.data.features.ready) {
      // somebody ticked or unticked: drop what was read, the day on screen is read again
      ch.on("postgres_changes", { event: "*", schema: "public", table: "plan_day_ready" }, () => { this.data.ready = {}; this.notify({ ready: true }); });
    }
    ch
      .on("postgres_changes", { event: "*", schema: "public", table: "employees" }, async () => { await this._loadEmployees(); this.notify(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "boards" }, async () => { await this._loadBoards(); this.notify(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "engineers" }, async () => { await this._loadEngineers(); this.notify(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "service_areas" }, async () => { await this._loadAreas(); this.notify(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "hosts" }, async () => { await this._loadHosts(); this.notify(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "missions" }, refreshPlanAndNotify)
      .on("postgres_changes", { event: "*", schema: "public", table: "assignments" }, refreshPlanAndNotify)
      .on("postgres_changes", { event: "*", schema: "public", table: "day_overrides" }, async () => { await this._loadOverrides(); this.data.plans = {}; this.notify(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "plan_days" }, async () => { await this._loadLocks(); this.notify(); })
      // A role change, an approval or a matrix edit has to reach an open
      // browser: someone demoted mid-session should lose the tab there and
      // then, not at their next refresh. The people list is only reloaded if
      // something has already asked for it (the Users pane is open).
      .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, async () => {
        await this._loadIdentity();
        // a renamed person, a new engineer or a role change all move the
        // Engineer box's list — and a linked engineer's name and phone with it
        await this._loadDirectory();
        if (this.data.users) await this.loadUsers();
        this.notify();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "role_permissions" }, async () => { await this._loadIdentity(); this.notify(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "roles" }, async () => { await this._loadIdentity(); this.notify(); })
      .subscribe();
  },
};
