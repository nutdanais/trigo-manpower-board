// node --test tests/*.test.js
// Crew notes (migration-2026-12-14) through the real cloud.js and the demo's FakeDb: who may write to which group,
// who a note reaches on a day, what the phone gets, Got it, changing and withdrawing a note, and the phone page's
// own helpers (crew.js). The SQL itself is checked in tests/sql/crew-notes.test.sh. Fixtures are fake names.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCloud, FakeDb } = require("./fake/load-cloud");
const CrewPage = require("../crew.js");

const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const T0 = day(0), T1 = day(1);

const ENG = { id: "u-eng", email: "eng.a@example.com" };
const ENG2 = { id: "u-eng2", email: "eng.b@example.com" };
const MGR = { id: "u-mgr", email: "mgr@example.com" };

function setup(opts = {}) {
  const db = new FakeDb(opts);
  db.seed("profiles", [
    { id: ENG.id, email: ENG.email, role_key: "engineer", status: "active", display_name: "Eng A", phone: "081-000-0001" },
    { id: ENG2.id, email: ENG2.email, role_key: "engineer", status: "active", display_name: "Eng B" },
    { id: MGR.id, email: MGR.email, role_key: "manager", status: "active", display_name: "Manager M" },
  ]);
  db.seed("role_permissions", [
    { role_key: "engineer", area: "board", level: "edit" }, { role_key: "engineer", area: "crewnotewide", level: "none" },
    { role_key: "manager", area: "board", level: "edit" }, { role_key: "manager", area: "crewnotewide", level: "edit" },
  ]);
  db.seed("boards", [{ id: "b1", name: "Board One", crew_link: true }, { id: "b2", name: "Board Two", crew_link: true }]);
  db.seed("engineers", [{ id: "g1", name: "Eng A", profile_id: ENG.id }, { id: "g2", name: "Eng B", profile_id: ENG2.id }]);
  db.seed("employees", [
    { id: "e1", trigo_id: "T001", name_th: "Person A", contract: "permanent", position: "inspector", board_id: "b1", active: true },
    { id: "e2", trigo_id: "T002", name_th: "Person B", contract: "permanent", position: "technician", board_id: "b1", active: true },
    { id: "e3", trigo_id: "T003", name_th: "Person C", contract: "oncall", position: "inspector", board_id: "b1", active: true },
    { id: "e4", trigo_id: "T004", name_th: "Person D", contract: "permanent", position: "inspector", board_id: "b1", active: true },
    { id: "e9", trigo_id: "T009", name_th: "Person Z", contract: "permanent", position: "inspector", board_id: "b2", active: true },
  ]);
  db.seed("missions", [
    { id: "m1", board_id: "b1", plan_date: T0, number: "ABCDE.26.0001", host: "H", customer: "C", shift: "day", engineer_id: "g1" },
    { id: "m2", board_id: "b1", plan_date: T0, number: "ABCDE.26.0002", host: "H", customer: "C", shift: "day", engineer_id: "g2" },
    { id: "m1b", board_id: "b1", plan_date: T1, number: "ABCDE.26.0001", host: "H", customer: "C", shift: "day", engineer_id: "g1" },
  ]);
  // today: e1 on m1, e2 on m2, e3 on leave, e4 on Standby; tomorrow: e2 on m1 (same number), the rest on Standby
  db.seed("assignments", [
    { employee_id: "e1", plan_date: T0, mission_id: "m1", zone: null },
    { employee_id: "e2", plan_date: T0, mission_id: "m2", zone: null },
    { employee_id: "e3", plan_date: T0, mission_id: null, zone: "annual" },
    { employee_id: "e2", plan_date: T1, mission_id: "m1b", zone: null },
  ]);
  db.seed("crew_board_pins", [{ board_id: "b1", pin: "1234", epoch: 1, changed_at: new Date().toISOString(), changed_by: MGR.email }]);
  return db;
}
const as = (db, user) => {
  const env = loadCloud({ db, user });
  env.cloud.data.features = { crew: true, crewNotes: true };
  env.cloud.data.boards = [{ id: "b1", crewLink: true }, { id: "b2", crewLink: true }];
  return env.cloud;
};
const note = (o) => Object.assign({ boardId: "b1", from: T0, to: T0, body: "Gate 3 is closed: use gate 5", mustRead: false }, o);
const phone = (db, trigo) => db.rpcs.crew_sign_in({ p_ident: trigo, p_pin: "1234", p_device: "dev-" + trigo });
const status = async (cloud, date = T0) => { cloud._notesForget("b1"); await cloud.ensureNotesLoaded("b1", date); return cloud.notesOn("b1", date); };
const reach = (rows, id) => rows.find((n) => n.id === id).people.map((p) => p.employee_id);

test("crew notes: each group reaches the people the plan puts in it on that day", async () => {
  const db = setup();
  const mgr = as(db, MGR);
  const ids = {};
  ids.people = await mgr.saveCrewNote(note({ audience: "people", people: ["e1", "e4"] }));
  ids.mission = await mgr.saveCrewNote(note({ audience: "mission", missionNumber: " abcde.26.0001 " }));
  ids.engineer = await mgr.saveCrewNote(note({ audience: "engineer", engineerId: "g2" }));
  ids.leave = await mgr.saveCrewNote(note({ audience: "leave" }));
  ids.standby = await mgr.saveCrewNote(note({ audience: "standby" }));
  ids.board = await mgr.saveCrewNote(note({ audience: "board" }));
  ids.position = await mgr.saveCrewNote(note({ audience: "position", value: "technician" }));
  ids.contract = await mgr.saveCrewNote(note({ audience: "contract", value: "oncall" }));
  const rows = await status(mgr);
  assert.equal(rows.length, 8);
  assert.deepEqual(reach(rows, ids.people), ["e1", "e4"]);
  assert.deepEqual(reach(rows, ids.mission), ["e1"], "the mission number is matched whatever its case and spaces");
  assert.deepEqual(reach(rows, ids.engineer), ["e2"]);
  assert.deepEqual(reach(rows, ids.leave), ["e3"]);
  assert.deepEqual(reach(rows, ids.standby), ["e4"]);
  assert.deepEqual(reach(rows, ids.board), ["e1", "e2", "e3", "e4"], "not the other board's people");
  assert.deepEqual(reach(rows, ids.position), ["e2"]);
  assert.deepEqual(reach(rows, ids.contract), ["e3"]);
});

test("crew notes: a group is worked out again on each day of the note", async () => {
  const db = setup();
  const eng = as(db, ENG);
  const id = await eng.saveCrewNote(note({ audience: "mission", missionNumber: "ABCDE.26.0001", to: T1 }));
  assert.deepEqual(reach(await status(eng, T0), id), ["e1"]);
  assert.deepEqual(reach(await status(eng, T1), id), ["e2"], "tomorrow the mission's crew is someone else");
});

test("crew notes: an engineer writes to people, crews, leave and Standby; the wider groups need crewnotewide", async () => {
  const db = setup();
  const eng = as(db, ENG);
  for (const a of [{ audience: "people", people: ["e1"] }, { audience: "mission", missionNumber: "ABCDE.26.0002" }, { audience: "engineer", engineerId: "g1" }, { audience: "leave" }, { audience: "standby" }])
    assert.ok(await eng.saveCrewNote(note(a)), a.audience);
  for (const a of [{ audience: "board" }, { audience: "position", value: "inspector" }, { audience: "contract", value: "oncall" }])
    await assert.rejects(eng.saveCrewNote(note(a)), /Ask a Manager or an Admin/, a.audience);
  const viewer = { id: "u-view", email: "view@example.com" };
  db.seed("profiles", [{ id: viewer.id, email: viewer.email, role_key: "viewer", status: "active" }]);
  db.seed("role_permissions", [{ role_key: "viewer", area: "board", level: "view" }]);
  await assert.rejects(as(db, viewer).saveCrewNote(note({ audience: "standby" })), /needs Edit on the Board/);
});

test("crew notes: the text and the dates are checked", async () => {
  const db = setup();
  const eng = as(db, ENG);
  const a = { audience: "standby" };
  await assert.rejects(eng.saveCrewNote(note(Object.assign({ body: "   " }, a))), /Write the note first/);
  await assert.rejects(eng.saveCrewNote(note(Object.assign({ body: "ก".repeat(301) }, a))), /at most 300 characters/);
  assert.ok(await eng.saveCrewNote(note(Object.assign({ body: "ก".repeat(300) }, a))), "300 Thai letters are fine");
  await assert.rejects(eng.saveCrewNote(note(Object.assign({ to: day(14) }, a))), /14 days at most/);
  assert.ok(await eng.saveCrewNote(note(Object.assign({ to: day(13) }, a))), "14 days counting the first is fine");
  await assert.rejects(eng.saveCrewNote(note(Object.assign({ from: day(-3), to: day(-1) }, a))), /last day has passed/);
  await assert.rejects(eng.saveCrewNote(note({ audience: "people", people: [] })), /check constraint/);
});

test("crew notes: the phone gets its notes, with the days they reach it; opening is counted once", async () => {
  const db = setup();
  const mgr = as(db, MGR);
  const all = await mgr.saveCrewNote(note({ audience: "board", mustRead: true, to: T1, body: "Toolbox talk 07:45" }));
  const crew = await mgr.saveCrewNote(note({ audience: "mission", missionNumber: "ABCDE.26.0001", to: T1 }));
  await mgr.saveCrewNote(note({ audience: "standby" }));
  const { token } = phone(db, "T002");
  const got = db.rpcs.crew_notes_for({ p_token: token });
  assert.deepEqual(got.notes.map((n) => n.id), [all, crew], "must read first; the Standby note is not for e2");
  assert.deepEqual(got.notes.find((n) => n.id === crew).days, [T1], "e2 is on that mission tomorrow only");
  assert.deepEqual(got.notes[0].author, { name: "Manager M", phone: null });
  db.rpcs.crew_notes_for({ p_token: token });
  assert.equal(db.t("crew_note_reads").filter((r) => r.employee_id === "e2" && r.kind === "open").length, 2, "one open per note, not per visit");
  const st = await status(mgr);
  assert.ok(st.find((n) => n.id === all).people.find((p) => p.employee_id === "e2").opened_at);
  assert.equal(st.find((n) => n.id === all).people.find((p) => p.employee_id === "e1").opened_at, null);
  assert.deepEqual(db.rpcs.crew_notes_for({ p_token: "nope" }), { error: "signedout" });
});

test("crew notes: Got it is for a must-read note that reaches the person, and changing its words asks again", async () => {
  const db = setup();
  const mgr = as(db, MGR);
  const must = await mgr.saveCrewNote(note({ audience: "board", mustRead: true }));
  const plain = await mgr.saveCrewNote(note({ audience: "board" }));
  const other = await mgr.saveCrewNote(note({ audience: "standby", mustRead: true }));
  const { token } = phone(db, "T001");
  assert.ok(db.rpcs.crew_note_confirm({ p_token: token, p_note: must }).ok);
  assert.deepEqual(db.rpcs.crew_note_confirm({ p_token: token, p_note: plain }), { error: "nothing" }, "a plain note has no Got it");
  assert.deepEqual(db.rpcs.crew_note_confirm({ p_token: token, p_note: other }), { error: "nothing" }, "not e1's note");
  assert.ok(db.rpcs.crew_notes_for({ p_token: token }).notes.find((n) => n.id === must).confirmed_at);
  // the same words again keep the Got it; new words clear it
  await mgr.saveCrewNote(note({ id: must, audience: "board", mustRead: true }));
  assert.ok(db.rpcs.crew_notes_for({ p_token: token }).notes.find((n) => n.id === must).confirmed_at);
  await mgr.saveCrewNote(note({ id: must, audience: "board", mustRead: true, body: "Gate 3 is open again" }));
  const n = db.rpcs.crew_notes_for({ p_token: token }).notes.find((x) => x.id === must);
  assert.equal(n.confirmed_at, null);
  assert.ok(n.edited_at);
});

test("crew notes: only the writer or a Manager changes or withdraws a note, and a withdrawn note is gone from the phone", async () => {
  const db = setup();
  const a = as(db, ENG), b = as(db, ENG2), mgr = as(db, MGR);
  const id = await a.saveCrewNote(note({ audience: "standby" }));
  let row = (await status(b)).find((n) => n.id === id);
  assert.equal(row.can_edit, false);
  assert.equal(row.mine, false);
  assert.equal((await status(a)).find((n) => n.id === id).can_edit, true);
  await assert.rejects(b.saveCrewNote(note({ id, audience: "standby", body: "Changed" })), /Only the person who wrote/);
  await assert.rejects(b.withdrawCrewNote(id, "b1"), /Only the person who wrote/);
  await mgr.saveCrewNote(note({ id, audience: "standby", body: "Changed by the manager" }));
  const wide = await mgr.saveCrewNote(note({ audience: "board" }));
  assert.equal((await status(a)).find((n) => n.id === wide).can_edit, false, "an engineer cannot change a note to the whole board");
  const { token } = phone(db, "T004");
  assert.equal(db.rpcs.crew_notes_for({ p_token: token }).notes.length, 2);
  await a.withdrawCrewNote(id, "b1");
  assert.deepEqual(db.rpcs.crew_notes_for({ p_token: token }).notes.map((n) => n.id), [wide]);
  assert.equal((await status(a)).some((n) => n.id === id), false);
});

test("crew notes: with the crew link off the phone gets none; without the migration the feature is off", async () => {
  const db = setup();
  const mgr = as(db, MGR);
  await mgr.saveCrewNote(note({ audience: "board" }));
  const { token } = phone(db, "T001");
  db.t("boards").find((b) => b.id === "b1").crew_link = false;
  assert.deepEqual(db.rpcs.crew_notes_for({ p_token: token }), { error: "off" });

  const old = loadCloud({ db: new FakeDb({ crewNotes: false }) }).cloud;
  await old._loadFeatures();
  assert.equal(old.data.features.crew, true);
  assert.equal(old.data.features.crewNotes, false);
});

test("crew page: the notes of a day, must read first, and the ones for no day shown", () => {
  const notes = [
    { id: "a", days: ["2026-12-11"], must_read: false, created_at: "2026-12-10T08:00:00Z" },
    { id: "b", days: ["2026-12-11", "2026-12-12"], must_read: true, created_at: "2026-12-09T08:00:00Z" },
    { id: "c", days: ["2026-12-11"], must_read: false, created_at: "2026-12-10T09:00:00Z" },
    { id: "d", days: ["2026-12-13"], must_read: false, created_at: "2026-12-10T09:00:00Z" },
  ];
  assert.deepEqual(CrewPage.notesForDay(notes, "2026-12-11").map((n) => n.id), ["b", "c", "a"], "must read, then newest");
  assert.deepEqual(CrewPage.notesForDay(notes, "2026-12-14"), []);
  assert.deepEqual(CrewPage.looseNotes(notes, ["2026-12-11", "2026-12-12"]).map((n) => n.id), ["d"]);
  assert.deepEqual(CrewPage.looseNotes(notes, []).map((n) => n.id), ["a", "b", "c", "d"]);
  assert.deepEqual(CrewPage.notesForDay(null, "2026-12-11"), []);
});

test("crew page: a note's text is escaped and only its web addresses become links", () => {
  assert.equal(CrewPage.linkify("<b>Gate</b> & 5"), "&lt;b&gt;Gate&lt;/b&gt; &amp; 5");
  assert.equal(CrewPage.linkify("Map: https://example.com/a?b=1."),
    'Map: <a href="https://example.com/a?b=1" target="_blank" rel="noopener">https://example.com/a?b=1</a>.');
  assert.equal(CrewPage.linkify('javascript:alert(1) "x"'), "javascript:alert(1) &quot;x&quot;");
  assert.equal(CrewPage.linkify(null), "");
});
