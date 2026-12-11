/* Crew notes, planner side (design/crew-notes-options.html: route N3, live, phone design P1). Loaded after app.js and
   crew-planner.js, and uses their helpers (D, feat, can, state, cloud, icon, escapeHtml, toast, openModal...).

   A note is a short message (up to 300 characters) from an engineer to one person, a mission's crew, an engineer's crews,
   the people on leave or on Standby, or (for a role with "Crew notes to wider groups") the whole board, a service area, a
   position or a contract. It shows on each person's phone, above their plan, as soon as it is posted: there is no Send.
   A must-read note asks each person to press Got it.

   Three ways in, one composer: the mission card's menu ("Note to crew…"), a person's or a selection's menu ("Note to…"),
   and the fifth crew-link step, Notes, whose details list the day's notes with who has opened them and who pressed Got it.
   The data is cloud.notesOn (crew_notes_status); posting is cloud.saveCrewNote / withdrawCrewNote. The profile's own Notes
   stay a private record about the person and never reach the phone. */
(function () {
  "use strict";

  const CN = (window.CrewNotes = {});
  const MAX = 300, DAYS = 14;
  const WIDE = ["board", "area", "position", "contract"];

  /* ---------- when notes are offered ---------- */
  function on(boardId = D().activeBoardId) {
    return !!boardId && !isNonBoardView() && !isForecastView() && cloud.notesOnBoard(boardId) && state.date >= todayStr();
  }
  CN.on = on;
  CN.canWrite = (boardId = D().activeBoardId) => on(boardId) && can("board", "edit");
  const wide = () => can("crewnotewide", "edit");
  const notes = (boardId = D().activeBoardId, date = state.date) => cloud.notesOn(boardId, date) || [];
  CN.notes = notes;

  const hm = (ts) => { const d = new Date(ts); return isNaN(d) ? "" : String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
  const empOf = (id) => D().employees.find((e) => e.id === id) || null;
  const nameOf = (id) => { const e = empOf(id); return e ? e.name : "?"; };
  const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const span = (s) => `<span data-no-i18n>${escapeHtml(s)}</span>`;
  const dspan = (s) => `<span>${escapeHtml(s)}</span>`;   // a date: the page translates its day and month
  const daysText = (n) => (n.date_from === n.date_to ? `${fmtDow(n.date_from)} ${fmtDayMon(n.date_from)}` : `${fmtDayMon(n.date_from)} – ${fmtDayMon(n.date_to)}`);

  /* the audience in words: "Crew of AMATA.26.0004", "Standby", "Somchai, Wichai +2" */
  function audienceHtml(n) {
    switch (n.audience) {
      case "people": {
        const ids = n.people_ids || (n.people || []).map((p) => p.employee_id || p);
        const names = ids.map(nameOf);
        return names.length <= 2 ? span(names.join(", ")) : `${span(names.slice(0, 2).join(", "))} +${names.length - 2}`;
      }
      case "mission": return `Crew of ${span(n.mission_number || "")}`;
      case "engineer": return `Crews of ${span(n.engineer || (D().engineers.find((e) => e.id === n.engineer_id) || {}).name || "")}`;
      case "leave": return "On leave";
      case "standby": return "Standby";
      case "board": return `Everyone on ${span(n.board || (D().boards.find((b) => b.id === n.board_id) || {}).name || "the board")}`;
      case "area": return `Service area ${span(n.area || (D().areas.find((a) => a.id === n.value) || {}).name || "")}`;
      case "position": return `Position ${span((POSITIONS[n.value] || {}).label || n.value || "")}`;
      case "contract": return n.value === "oncall" ? "On-call staff" : "Permanent staff";
      default: return "";
    }
  }
  CN.audienceHtml = audienceHtml;

  /* ---------- who a note would reach on the day on screen, from the board as it is (the composer's preview) ----------
     The database works the same out each time someone opens their page (crew_note_people), on each of the note's days. */
  function reach(boardId, a) {
    const plan = peekPlan(boardId);
    const roster = D().employees.filter((e) => worksOn(e, boardId) && onRoster(e));
    if (a.audience === "people") return (a.people || []).map(empOf).filter(Boolean);
    const placed = new Set();
    for (const m of plan.missions) for (const id of m.members || []) placed.add(id);
    const onLeave = new Set();
    for (const [z, ids] of Object.entries(plan.zones || {})) if (LEAVE_ZONES.includes(z)) for (const id of ids || []) { onLeave.add(id); placed.add(id); }
    const onM = (test) => { const s = new Set(); for (const m of plan.missions) if (!m.hidden && test(m)) for (const id of m.members || []) s.add(id); return s; };
    let ids;
    switch (a.audience) {
      case "mission": ids = onM((m) => String(m.number).trim().toUpperCase() === String(a.missionNumber || "").trim().toUpperCase()); break;
      case "engineer": ids = onM((m) => m.engineerId === a.engineerId); break;
      case "leave": ids = onLeave; break;
      // nobody is on Standby on a non-working day: the people with nothing on are off (migration-2026-12-19)
      case "standby": return isNonWorkingDate(state.date, boardId) ? [] : roster.filter((e) => !placed.has(e.id));
      case "board": return roster;
      case "area": return roster.filter((e) => e.areaId === a.value);
      case "position": return roster.filter((e) => e.position === a.value);
      case "contract": return roster.filter((e) => e.contract === a.value);
      default: return [];
    }
    return roster.filter((e) => ids.has(e.id));
  }
  CN.reach = reach;

  /* ---------- the fifth step ---------- */
  CN.step = function (boardId) {
    const list = notes(boardId);
    if (!list.length) return { cls: "", sub: "None" };
    // each person counts once, however many of the day's notes reach them (a note to everyone plus one to their
    // mission is still one person), so the numbers sit beside Crew opened's "81 of 121" without reading as more people
    // than the board has. Read: they have opened every note that reaches them. Got it: every must-read one.
    const who = new Map();   // employee id -> { all, open, must, ok }
    for (const n of list) for (const p of n.people || []) {
      const w = who.get(p.employee_id) || { all: 0, open: 0, must: 0, ok: 0 };
      w.all++; if (p.opened_at) w.open++;
      if (n.must_read) { w.must++; if (p.confirmed_at) w.ok++; }
      who.set(p.employee_id, w);
    }
    const ws = [...who.values()];
    const people = ws.length;
    const opened = ws.filter((w) => w.open === w.all).length;
    const mustN = ws.filter((w) => w.must).length;
    const mustOk = ws.filter((w) => w.must && w.ok === w.must).length;
    const sub = `${plural(list.length, "note", "notes")} · ${opened} of ${people} read` + (mustN ? ` · Got it ${mustOk} of ${mustN}` : "");
    return { cls: mustN && mustOk < mustN ? "warn" : people && opened === people ? "done" : "now", sub };
  };

  /* ---------- the step's details: the day's notes ---------- */
  let whoOpen = null;   // the note whose names are listed
  CN.popHtml = function (boardId) {
    const list = notes(boardId);
    const write = CN.canWrite(boardId);
    const head = `<div class="cs-h cn-h"><b>Crew notes · ${dspan(fmtDow(state.date) + " " + fmtDayMon(state.date))}</b>` +
      `<span class="cn-acts">${list.length ? `<button type="button" class="btn cs-btn-sm" data-cn="copy">${icon("copy")} Group message</button>` : ""}` +
      (write ? `<button type="button" class="btn cs-btn-sm btn-primary" data-cn="new">${icon("plus")} New note</button>` : "") + `</span></div>`;
    if (!list.length) {
      return head + `<p class="cs-note">No notes for this day. A note shows on each person's phone, above their plan, as soon as it is posted. ` +
        `To write to one person or a few, right-click them on the board and choose Note to….</p>`;
    }
    return head + `<div class="cn-list">` + list.map((n) => {
      const ppl = n.people || [];
      const opened = ppl.filter((p) => p.opened_at).length;
      const ok = ppl.filter((p) => p.confirmed_at).length;
      const author = n.author ? n.author.name : "";
      const counts = `<span class="cn-count">${icon("eye")} Opened ${opened} of ${ppl.length}</span>` +
        (n.must_read ? `<span class="cn-count${ok < ppl.length ? " warn" : " ok"}">${icon("check")} Got it ${ok} of ${ppl.length}</span>` : "");
      const names = whoOpen === n.id ? `<div class="cn-who">` + (ppl.length ? ppl.slice().sort((a, b) => (a.confirmed_at ? 2 : a.opened_at ? 1 : 0) - (b.confirmed_at ? 2 : b.opened_at ? 1 : 0)).map((p) => {
        const st = n.must_read && p.confirmed_at ? `<span class="cs-ok">${icon("check")} Got it ${hm(p.confirmed_at)}</span>`
          : p.opened_at ? `<span class="cn-op">Opened ${hm(p.opened_at)}</span>` : `<span class="cs-muted">Not yet</span>`;
        return `<div class="cn-row"><button type="button" class="cs-lnk" data-cs-person="${escapeHtml(p.employee_id)}" data-no-i18n>${escapeHtml(nameOf(p.employee_id))}</button>${st}</div>`;
      }).join("") : `<p class="cs-note">Nobody is in this group on this day.</p>`) + `</div>` : "";
      return `<div class="cn-item${n.must_read ? " must" : ""}">
        <div class="cn-top"><span class="cn-to">${icon(n.audience === "people" ? "person" : n.audience === "mission" ? "clipboard" : "users")}<span>${audienceHtml(n)}</span></span>` +
        `${n.must_read ? `<span class="cn-flag">Must read</span>` : ""}<span class="cn-days">${dspan(daysText(n))}</span></div>
        <p class="cn-body" data-no-i18n>${escapeHtml(n.body)}</p>
        <div class="cn-foot"><span class="cn-by">${author ? span(author) + " · " : ""}${span(hm(n.created_at))}${n.edited_at ? ` · edited ${span(hm(n.edited_at))}` : ""}</span>${counts}` +
        `<button type="button" class="cs-lnk" data-cn="who" data-cn-id="${escapeHtml(n.id)}" aria-expanded="${whoOpen === n.id}">${whoOpen === n.id ? "Hide names" : "Names"}</button>` +
        (n.can_edit && write ? `<button type="button" class="btn cs-btn-sm" data-cn="edit" data-cn-id="${escapeHtml(n.id)}">${icon("edit")} Edit</button>` : "") + `</div>${names}</div>`;
    }).join("") + `</div>`;
  };

  /* a click inside the steps' details (crew-planner.js hands on everything with data-cn) */
  CN.act = function (el, boardId) {
    const what = el.dataset.cn, id = el.dataset.cnId;
    if (what === "new") compose(boardId, defaultAudience(boardId));
    else if (what === "edit") { const n = notes(boardId).find((x) => x.id === id); if (n) compose(boardId, null, n); }
    else if (what === "who") { whoOpen = whoOpen === id ? null : id; renderStats(); }
    else if (what === "copy") copyMessage(boardId);
  };

  /* the line the group chat gets when there are notes for the day (Thai only, like the group message) */
  const LINE = "มีโน้ตใหม่จากวิศวกร · เปิดลิงก์เดิมเพื่ออ่าน";
  CN.LINE = LINE;
  function copyMessage(boardId) {
    const link = window.CrewPlanner ? CrewPlanner.crewLink() : "";
    const text = LINE + (link ? `: ${link}` : "");
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(
      () => toast("Message copied: paste it in the group.", "info"),
      () => toast("Couldn't copy. Select the text and copy it by hand.", "warn"));
  }
  /* the group message after Send to crew gets the line when the day has notes */
  CN.messageLine = (boardId, date) => ((cloud.notesOn(boardId, date) || []).length ? LINE : "");

  function defaultAudience(boardId) {
    const me = myEngineer();
    if (me && peekPlan(boardId).missions.some((m) => !m.hidden && m.engineerId === me.id)) return { audience: "engineer", engineerId: me.id };
    // a non-working day has no Standby: start with the crew of the first mission, or everyone on leave
    if (isNonWorkingDate(state.date, boardId)) {
      const m = peekPlan(boardId).missions.find((x) => !x.hidden);
      return m ? { audience: "mission", missionNumber: m.number } : { audience: "leave" };
    }
    return { audience: "standby" };
  }

  /* ---------- the composer ---------- */
  function modal() {
    let m = document.getElementById("modal-crew-note");
    if (m) return m;
    m = document.createElement("div");
    m.className = "modal hidden";
    m.id = "modal-crew-note";
    m.setAttribute("role", "dialog");
    m.setAttribute("aria-modal", "true");
    m.setAttribute("aria-labelledby", "cn-modal-title");
    document.getElementById("modal-backdrop").appendChild(m);
    return m;
  }

  /* a: { audience, people, missionNumber, engineerId, value }; edit: a note from crew_notes_status */
  function compose(boardId, a, edit) {
    if (!CN.canWrite(boardId)) { toast("Crew notes need the crew link on for this board, a day from today on, and Edit on the Board.", "info"); return; }
    const f = edit
      ? { audience: edit.audience, people: edit.audience === "people" ? (edit.people_ids || []) : [], missionNumber: edit.mission_number || "",
          engineerId: edit.engineer_id || "", value: edit.value || "", body: edit.body, from: edit.date_from, to: edit.date_to, must: !!edit.must_read }
      : Object.assign({ people: [], missionNumber: "", engineerId: "", value: "", body: "", from: state.date, to: state.date, must: false }, a || {});
    // a note to people keeps them when it is edited: the database has the list, the status only today's people
    if (edit && edit.audience === "people" && !f.people.length) f.people = (edit.people || []).map((p) => p.employee_id);
    const plan = peekPlan(boardId);
    const missions = plan.missions.filter((m) => !m.hidden).slice().sort((x, y) => String(x.number).localeCompare(String(y.number)));
    const engs = D().engineers.filter((e) => missions.some((m) => m.engineerId === e.id));
    if (f.audience === "mission" && !f.missionNumber && missions[0]) f.missionNumber = missions[0].number;
    if (f.audience === "engineer" && !f.engineerId && engs[0]) f.engineerId = engs[0].id;
    const canWide = wide();
    const lockedWide = edit && WIDE.includes(edit.audience) && !canWide;
    const m = modal();
    const opt = (v, label, sel) => `<option value="${escapeHtml(v)}"${sel ? " selected" : ""}>${label}</option>`;
    const choices = [
      f.people.length ? ["people", f.people.length === 1 ? `${escapeHtml(nameOf(f.people[0]))}` : `${f.people.length} people picked`] : null,
      ["mission", "A mission's crew"], ["engineer", "An engineer's crews"], ["leave", "Everyone on leave"], ["standby", "Everyone on Standby"],
      ...(canWide ? [["board", "Everyone on this board"], ["area", "A service area"], ["position", "A position"], ["contract", "On-call or permanent staff"]] : []),
    ].filter(Boolean);
    m.innerHTML = `<h3><span id="cn-modal-title">${edit ? "Edit crew note" : "New crew note"}</span><button type="button" class="modal-close" data-cn-close aria-label="Close">&times;</button></h3>
      <p class="cs-sub">It shows on each person's phone, above their plan, as soon as you post it.</p>
      <div class="cn-form">
        <label class="cn-l" for="cn-aud">To</label>
        <div class="cn-to-row"><select id="cn-aud">${choices.map(([v, l]) => opt(v, l, v === f.audience)).join("")}</select>
          <select id="cn-mission" class="cn-sub-sel">${missions.map((x) => opt(x.number, `${escapeHtml(x.number)} · ${escapeHtml(x.host)}`, x.number === f.missionNumber)).join("") || opt("", "No missions on this day", true)}</select>
          <select id="cn-eng" class="cn-sub-sel">${engs.map((e) => opt(e.id, escapeHtml(e.name), e.id === f.engineerId)).join("") || opt("", "No engineer has a mission", true)}</select>
          <select id="cn-area" class="cn-sub-sel">${D().areas.map((x) => opt(x.id, escapeHtml(x.name), x.id === f.value)).join("")}</select>
          <select id="cn-pos" class="cn-sub-sel">${Object.keys(POSITIONS).map((k) => opt(k, escapeHtml(POSITIONS[k].label), k === f.value)).join("")}</select>
          <select id="cn-con" class="cn-sub-sel">${opt("oncall", "On-call", f.value !== "permanent")}${opt("permanent", "Permanent", f.value === "permanent")}</select></div>
        <p class="cn-reach" id="cn-reach" aria-live="polite"></p>
        <label class="cn-l" for="cn-body">Note</label>
        <div><textarea id="cn-body" rows="4" maxlength="${MAX}" placeholder="e.g. Gate 3 is closed. Use Gate 5 and exchange your card at the guard house.">${escapeHtml(f.body)}</textarea>
          <div class="cn-lim"><span id="cn-count">0</span> / ${MAX}</div></div>
        <span class="cn-l">Days</span>
        <div class="cn-days-row"><label>From <input type="date" id="cn-from" value="${escapeHtml(f.from)}" min="${todayStr()}"></label>
          <label>To <input type="date" id="cn-to" value="${escapeHtml(f.to)}"></label><small class="cs-muted">up to ${DAYS} days; it leaves the phone after the last one</small></div>
        <span class="cn-l"></span>
        <label class="cn-must"><input type="checkbox" id="cn-must"${f.must ? " checked" : ""}> <span><b>Must read</b> · each person is asked to press Got it, and the board shows who has</span></label>
        <p class="cn-err" id="cn-err" role="alert"></p>
      </div>
      <div class="modal-actions">${edit ? `<button type="button" class="btn btn-danger" id="cn-withdraw">${icon("trash")} Withdraw</button><span class="cn-grow"></span>` : ""}
        <button type="button" class="btn" data-cn-close>Cancel</button>
        <button type="button" class="btn btn-primary" id="cn-post">${edit ? "Save note" : "Post note"}</button></div>`;
    const $m = (s) => m.querySelector(s);
    const aud = $m("#cn-aud"), body = $m("#cn-body");
    if (lockedWide) {
      aud.disabled = true;
      aud.innerHTML = opt(edit.audience, "This group", true);
    }
    const subFor = { mission: "#cn-mission", engineer: "#cn-eng", area: "#cn-area", position: "#cn-pos", contract: "#cn-con" };
    const current = () => {
      const k = aud.value;
      const o = { audience: k, people: f.people };
      if (k === "mission") o.missionNumber = $m("#cn-mission").value;
      if (k === "engineer") o.engineerId = $m("#cn-eng").value;
      if (k === "area") o.value = $m("#cn-area").value;
      if (k === "position") o.value = $m("#cn-pos").value;
      if (k === "contract") o.value = $m("#cn-con").value;
      return o;
    };
    const update = () => {
      for (const [k, sel] of Object.entries(subFor)) $m(sel).classList.toggle("hidden", aud.value !== k);
      $m("#cn-count").textContent = [...body.value].length;
      const from = $m("#cn-from").value;
      $m("#cn-to").min = from || todayStr();
      if (from) $m("#cn-to").max = addDays(from, DAYS - 1);
      const who = reach(boardId, current());
      const oc = who.filter((e) => e.contract === "oncall").length;
      const day = `${fmtDow(state.date)} ${fmtDayMon(state.date)}`;
      $m("#cn-reach").innerHTML = !who.length && aud.value === "standby" && isNonWorkingDate(state.date, boardId)
        ? `Nobody is on Standby on ${dspan(day)}<br><span>It's a day off for this board, so the people with nothing on are off. On a working day of the note, it reaches Standby as usual.</span>`
        : !who.length ? `Nobody in this group on ${dspan(day)}<br><span>A group is worked out on each day of the note, so people placed later still get it.</span>`
        : `Reaches ${plural(who.length, "person", "people")} on ${dspan(day)}` +
          (aud.value === "people" ? `: ${span(who.slice(0, 4).map((e) => e.name).join(", "))}${who.length > 4 ? ` +${who.length - 4}` : ""}` : "") +
          (oc ? `<br><span>${plural(oc, "is on-call", "are on-call")}: they see the note in full, whatever Settings → Crew link leaves off their card.</span>` : "");
    };
    aud.onchange = update;
    for (const sel of Object.values(subFor)) $m(sel).onchange = update;
    body.oninput = update;
    $m("#cn-from").onchange = () => { const fr = $m("#cn-from").value, to = $m("#cn-to"); if (fr && (!to.value || to.value < fr)) to.value = fr; if (fr && to.value > addDays(fr, DAYS - 1)) to.value = addDays(fr, DAYS - 1); update(); };
    $m("#cn-to").onchange = update;
    for (const b of m.querySelectorAll("[data-cn-close]")) b.onclick = closeModal;
    const err = (t) => { $m("#cn-err").textContent = t; };
    $m("#cn-post").onclick = () => {
      const o = current();
      const text = body.value.trim();
      const from = $m("#cn-from").value, to = $m("#cn-to").value;
      if (!text) return err("Write the note first.");
      if ([...text].length > MAX) return err(`A note is at most ${MAX} characters.`);
      if (!from || !to || to < from) return err("Check the days: the last one can't be before the first.");
      if (to > addDays(from, DAYS - 1)) return err(`A note runs for ${DAYS} days at most.`);
      if (to < todayStr()) return err("Those days have passed.");
      if (o.audience === "mission" && !o.missionNumber) return err("There is no mission on this day to write to.");
      if (o.audience === "engineer" && !o.engineerId) return err("No engineer has a mission on this day.");
      $m("#cn-post").disabled = true;
      safely(async () => {
        try {
          await cloud.saveCrewNote(Object.assign(o, { id: edit ? edit.id : null, boardId, from, to, body: text, mustRead: $m("#cn-must").checked }));
        } finally { $m("#cn-post").disabled = false; }
        closeModal();
        toast(edit ? "Note saved. Phones show the new words now." : "Note posted. It shows on their phones now.", "info");
        await refreshAndRender();
      });
    };
    const wd = $m("#cn-withdraw");
    if (wd) wd.onclick = () => showConfirm("Withdraw this note?", "It leaves every phone at once. Who has read it is kept until the note is deleted, 90 days after its last day.",
      () => safely(async () => { await cloud.withdrawCrewNote(edit.id, boardId); toast("Note withdrawn.", "info"); await refreshAndRender(); }), null, "Withdraw note", true);
    openModal("#modal-crew-note");
    update();
    body.focus();
  }
  CN.compose = (a, boardId = D().activeBoardId) => compose(boardId, a);
  CN.edit = (id, boardId = D().activeBoardId) => { const n = notes(boardId).find((x) => x.id === id); if (n) compose(boardId, null, n); };

  /* the mission card's yellow tag: how many of the day's notes go to its crew */
  CN.missionCount = (m, boardId = D().activeBoardId) => (on(boardId) ? notes(boardId).filter((n) => n.audience === "mission" && String(n.mission_number || "").toUpperCase() === String(m.number || "").trim().toUpperCase()).length : 0);
})();
