/* The crew mission link, planner side (design/crew-mission-link-final.html, "Planner screens":
   option A, with option B's crew flow behind Crew opened). Loaded after app.js, like present.js and
   report.js, and uses its helpers (D, feat, can, state, cloud, icon, escapeHtml, toast, openModal...).

   On a board with the crew link on (Settings -> Boards), the board's day shows four connected steps
   in place of the "Planned" line: Plan -> Send -> Crew opened -> Changes. Done steps are green, the
   current one is highlighted, and only the current step carries a button. A step opens its details
   under the line: Plan the engineers' ticks (the same ticks as before), Send who sent and when, the
   PIN, the group message and Withdraw, Crew opened the flow of the crew (sent -> opened / not yet ->
   nothing to do / to call) with a dot per person, and Changes who confirmed a change with Got it.
   The data is cloud.crewStatusOn / crewPreviewOn (crew_status / crew_preview); the crew themselves
   use crew.html. */
(function () {
  "use strict";

  const CP = (window.CrewPlanner = {});
  let open = null;            // which step's details are open: "plan" | "send" | "opened" | "changes"
  let openWhere = null;       // "desk" | "phone"
  let pinShown = {};          // boardId -> the PIN, once Show was pressed in this session
  let pinChangedAt = {};      // boardId -> { pin, signout }: changed in this session since the last send
  const EARLY = "08:00";      // a not-opened person who starts before this is someone to call

  /* ---------- when the steps show ---------- */
  /* a non-working day (the board's weekend, or the Holiday switch) shows them once it has missions, or was sent, and
     only once the database gives a day off its own card (crew_status says day_off: migration-2026-12-18), so a
     holiday is never sent with Standby cards for the people who are off */
  function stepsOn(boardId) {
    if (!boardId || !cloud.crewOnBoard(boardId) || isForecastView()) return false;
    if (state.date < todayStr()) return false;
    const st = cloud.crewStatusOn(boardId, state.date);
    if (!st) return false;
    return !isNonWorkingDate(state.date, boardId) || st.sent || ("day_off" in st && plannedHoliday(boardId, state.date));
  }
  /* a non-working day with missions on its plan (only a loaded plan counts) */
  function plannedHoliday(boardId, date) {
    if (!isNonWorkingDate(date, boardId)) return false;
    const plan = D().plans[boardId] && D().plans[boardId][date];
    return !!(plan && plan.missions.some((m) => !m.hidden));
  }
  /* the days the crew link reminds about: the next working day, and tomorrow when it is a planned holiday */
  function dueDates(boardId) {
    const tomorrow = addDays(todayStr(), 1);
    const next = nextWorkingDates(boardId, todayStr(), 1)[0];
    const st = cloud.crewStatusOn(boardId, tomorrow);
    const holiday = plannedHoliday(boardId, tomorrow) && !!st && "day_off" in st;
    return [...new Set([holiday ? tomorrow : null, next].filter(Boolean))];
  }
  CP.dueDates = dueDates;
  CP.stepsOn = stepsOn;

  const hm = (ts) => { const d = new Date(ts); return isNaN(d) ? "" : String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
  const nowHM = () => hm(Date.now());
  const empOf = (id) => D().employees.find((e) => e.id === id) || null;
  const nameOf = (id) => { const e = empOf(id); return e ? e.name : "?"; };
  const dayName = (iso) => `${fmtDow(iso)} ${fmtDayMon(iso)}`;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  /* everything the four steps say, from the status, the preview and the ticks */
  function model(boardId, date) {
    const st = cloud.crewStatusOn(boardId, date) || { sent: false };
    const pv = cloud.crewPreviewOn(boardId, date);
    const engs = readyEngineers(boardId);
    const ticks = cloud.readyOn(boardId, date) || {};
    const ticked = engs.filter((e) => ticks[e.id]).length;
    const board = D().boards.find((b) => b.id === boardId) || {};
    // a person who is off on a holiday (card 'off') counts only when that is a change they are asked to confirm
    const people = (st.people || []).filter((p) => p.kind !== "off" || p.change_send);
    const reach = people.filter((p) => !p.cannot);
    const opened = reach.filter((p) => p.opened_at);
    const notOpened = reach.filter((p) => !p.opened_at);
    const early = notOpened.filter((p) => p.kind === "mission" && p.start && p.start < EARLY);
    const later = notOpened.filter((p) => !early.includes(p));
    const changed = reach.filter((p) => p.change_send);
    const unconfirmed = changed.filter((p) => !p.confirmed_at);
    const openedUnconf = opened.filter((p) => unconfirmed.includes(p));
    const nothing = opened.filter((p) => !unconfirmed.includes(p));
    const pending = pv && st.sent ? (pv.changes || []) : [];
    const late = !st.sent && (date === todayStr() || (dueDates(boardId).includes(date) && nowHM() >= (board.crewReminder || "17:00")));
    return { st, pv, engs, ticks, ticked, planDone: engs.length > 0 && ticked === engs.length, board, people, reach, opened, notOpened, early, later,
      changed, unconfirmed, openedUnconf, nothing, pending, late, toCall: openedUnconf.length + early.length };
  }
  CP.model = model;

  /* ---------- the four steps ---------- */
  function stepHtml(key, cls, n, title, sub, btn) {
    const isOpen = open === key;
    return `<div class="cs-st ${cls}${isOpen ? " cs-open" : ""}"><button type="button" class="cs-hit" data-cs="${key}" aria-expanded="${isOpen}">` +
      `<span class="cs-c">${cls.includes("done") ? icon("check") : n}</span><span class="cs-t"><b>${title}</b><span>${sub}</span></span></button>${btn || ""}</div>`;
  }
  const link = (done) => `<i class="cs-link${done ? " done" : ""}" aria-hidden="true"></i>`;
  function stepsHtml(boardId) {
    const m = model(boardId, state.date);
    const st = m.st, mayEdit = can("board", "edit") && !isReadOnlyCrew();
    // 1 Plan
    const waiting = m.engs.filter((e) => !m.ticks[e.id]);
    const planSub = !m.engs.length ? "No missions yet"
      : m.planDone ? `${m.ticked} of ${m.engs.length} planned`
      : `${m.ticked} of ${m.engs.length} planned · waiting for ${waiting.slice(0, 2).map((e) => `<span data-no-i18n>${escapeHtml(e.name)}</span>`).join(", ")}${waiting.length > 2 ? ` +${waiting.length - 2}` : ""}`;
    const planCls = m.planDone ? "done" : st.sent ? "" : "now";
    // 2 Send
    let sendCls, sendSub, sendBtn = "";
    const changedN = m.pending.length;
    if (!st.sent) {
      sendCls = m.late ? "warn" : m.planDone ? "now" : "";
      sendSub = m.late ? `${escapeHtml(m.board.crewReminder || "17:00")} · not sent yet` : m.planDone ? "Ready to send" : "Not sent yet";
      if (mayEdit) sendBtn = `<button type="button" class="btn cs-btn-sm ${m.planDone || m.late ? "btn-primary" : ""} cs-act" data-cs-act="send">Send to crew</button>`;
    } else if (st.withdrawn) {
      sendCls = "warn"; sendSub = "Withdrawn";
      if (mayEdit) sendBtn = `<button type="button" class="btn cs-btn-sm btn-primary cs-act" data-cs-act="again">Send again</button>`;
    } else if (changedN) {
      sendCls = "warn"; sendSub = `Changed since sent · ${plural(changedN, "person", "people")}`;
      if (mayEdit) sendBtn = `<button type="button" class="btn cs-btn-sm btn-primary cs-act" data-cs-act="again">Send again</button>`;
    } else {
      sendCls = "done"; sendSub = st.seq > 1 ? `${hm(st.first_sent_at)} · again ${hm(st.sent_at)}` : `Sent ${hm(st.sent_at)}`;
    }
    // 3 Crew opened
    const openedSub = !st.sent ? "—" : `${m.opened.length} of ${m.reach.length}${m.toCall ? ` · ${m.toCall} to call` : ""}`;
    const openedCls = !st.sent ? "" : m.toCall ? "warn" : m.opened.length === m.reach.length ? "done" : "now";
    // 4 Changes
    const chSub = !st.sent || !m.changed.length ? "None" : `${m.changed.length - m.unconfirmed.length} of ${m.changed.length} confirmed`;
    const chCls = !st.sent || !m.changed.length ? "" : m.unconfirmed.length ? "warn" : "done";
    const title = (t) => (st.sent && t === "Send" ? "Sent" : t);
    return stepHtml("plan", planCls, 1, "Plan", planSub) + link(m.planDone) +
      stepHtml("send", sendCls, 2, title("Send"), sendSub, sendBtn) + link(sendCls === "done") +
      stepHtml("opened", openedCls, 3, "Crew opened", openedSub) + link(openedCls === "done") +
      stepHtml("changes", chCls, 4, "Changes", chSub) + notesStep(boardId, chCls === "done" || chCls === "");
  }
  /* 5 Notes (crew-notes.js): the day's crew notes and how many have read them, once the database has them */
  function notesStep(boardId, linkDone) {
    if (!window.CrewNotes || !cloud.notesOnBoard(boardId) || !cloud.notesOn(boardId, state.date)) return "";
    const n = CrewNotes.step(boardId);
    return link(linkDone && n.cls === "done") + stepHtml("notes", n.cls, 5, "Notes", n.sub);
  }
  /* a locked or a past day: the steps are shown, nothing can be sent */
  function isReadOnlyCrew() { return state.date < todayStr() || isLocked(D().activeBoardId, state.date); }

  /* ---------- the details under the steps ---------- */
  function popHtml(boardId) {
    const m = model(boardId, state.date);
    if (open === "plan") {
      if (!m.engs.length) return `<p class="cs-note">No engineer has a mission on this day yet.</p>`;
      const me = myEngineer();
      const mine = me && m.engs.some((e) => e.id === me.id) ? me : null;
      // one tile per engineer, in as many columns as the mission cards below (the board's masonry rule)
      const plan = peekPlan(boardId);
      const tile = (e) => {
        const ms = plan.missions.filter((x) => !x.hidden && x.engineerId === e.id);
        const crew = ms.reduce((n, x) => n + ((x.members || []).length), 0);
        const t = m.ticks[e.id];
        const meta = `<span class="cs-tk-meta">${plural(ms.length, "mission", "missions")} · ${crew} crew${t ? ` · ticked ${hm(t.at)}` : ""}</span>`;
        return readyTick(e, m.ticks, !!mine && mine.id === e.id).replace(/<\/button>$/, meta + "</button>");
      };
      return `<div class="cs-h"><b>Plan · ${m.ticked} of ${m.engs.length} planned</b><span class="cs-note">${readyNote(m.engs, mine)}</span></div>` +
        `<div class="cs-ticks" role="group" aria-label="Planned, by engineer" style="--cs-cols:${tickCols()}">` + m.engs.map(tile).join("") + `</div>`;
    }
    if (open === "send") return sendPopHtml(boardId, m);
    if (open === "opened") return openedPopHtml(m);
    if (open === "changes") return changesPopHtml(m);
    if (open === "notes" && window.CrewNotes) return CrewNotes.popHtml(boardId);
    return "";
  }
  /* Send's details (design/crew-send-panel-options.html, layout B with C's timeline): three tiles, Sent (every send
     of the day as a timeline; on a phone the latest only until the tile is tapped), Share with the crew (the group
     message and the link) and Board PIN, then amber strips for who can't sign in and anyone on 3 or more phones. */
  let timelineOpen = false;   // the phone's Sent tile: folded to the latest send until tapped
  const whoName = (email) => who(email).replace(/(^|\.)([a-z])/g, (a, d, c) => d + c.toUpperCase());   // "nattaya.s" -> "Nattaya.S"
  function timelineHtml(st, phone) {
    const sends = st.sends || [];
    const items = [];
    for (const s of sends) {
      const changed = s.seq > 1 ? ` · ${plural(s.major || 0, "person changed", "people changed")}${s.minor ? ` · ${plural(s.minor, "small edit", "small edits")}` : ""}` : ` · ${plural(s.people || 0, "person", "people")}`;
      items.push(`<li class="${s.seq > 1 && s.major ? "chg" : ""}"><time>${hm(s.sent_at)}</time><span>${s.seq > 1 ? "Sent again" : "Sent"} by <span data-no-i18n>${escapeHtml(whoName(s.sent_by))}</span>${changed}</span></li>`);
      if (s.withdrawn_at) items.push(`<li class="wd"><time>${hm(s.withdrawn_at)}</time><span>Withdrawn</span></li>`);
    }
    const shown = phone && !timelineOpen ? items.slice(-1) : items;
    return `<ol class="cs-tl">${shown.join("")}</ol>`;
  }
  function sendPopHtml(boardId, m) {
    const st = m.st, mayEdit = can("board", "edit") && !isReadOnlyCrew();
    const phone = openWhere === "phone";
    const cannot = m.people.filter((p) => p.cannot);
    const many = m.people.filter((p) => p.phones >= 3);
    const n = (st.sends || []).length;
    // Sent: the timeline (on a phone the tile's head unfolds it), Withdraw quiet at the foot
    const sentHead = phone && n > 1
      ? `<button type="button" class="cs-tile-k cs-tile-tog" data-cs-do="timeline" aria-expanded="${timelineOpen}">${icon("check")}<span>Sent</span><small>${plural(n, "send", "sends")}</small>${icon("chevron-down")}</button>`
      : `<span class="cs-tile-k">${icon("check")}<span>${st.sent ? "Sent" : "Not sent yet"}</span>${n > 1 ? `<small>${plural(n, "send", "sends")}</small>` : ""}</span>`;
    const sentTile = `<div class="cs-tile cs-tile-sent${timelineOpen ? " open" : ""}">${sentHead}` +
      (st.sent ? timelineHtml(st, phone) : `<p class="cs-note">${m.late ? "Past the reminder time." : "Nothing sent for this day yet."}</p>`) +
      `<div class="cs-tile-acts">${!st.sent && mayEdit ? `<button type="button" class="btn cs-btn-sm btn-primary" data-cs-act="send">Send to crew</button>` : ""}` +
      (mayEdit && st.sent && !st.withdrawn ? `<button type="button" class="cs-lnk cs-danger" data-cs-do="withdraw">Withdraw…</button>` : "") + `</div></div>`;
    const shareTile = `<div class="cs-tile"><span class="cs-tile-k">${icon("copy")}<span>Share with the crew</span></span>` +
      `<p class="cs-note">The group message, in Thai, with the link to <span data-no-i18n>crew.html</span>.</p>` +
      `<div class="cs-tile-acts">${st.sent && !st.withdrawn ? `<button type="button" class="btn cs-btn-sm btn-primary" data-cs-do="message">${icon("clipboard")} ${phone && navigator.share ? "Share message" : "Copy message"}</button>` : ""}` +
      `<button type="button" class="btn cs-btn-sm" data-cs-do="preview">${icon("eye")} Preview message</button>` +
      `<button type="button" class="btn cs-btn-sm" data-cs-do="copylink">${icon("copy")} Copy link</button></div></div>`;
    const shown = pinShown[boardId];
    const pinTile = `<div class="cs-tile"><span class="cs-tile-k">${icon("lock")}<span>Board PIN</span></span>` +
      (!mayEdit ? `<p class="cs-note">Planners who can edit the board see the PIN.</p>`
        : !st.pin_set ? `<p class="cs-note">No PIN yet. Set one before sending.</p><div class="cs-tile-acts"><button type="button" class="btn cs-btn-sm btn-primary" data-cs-do="pin">Set PIN…</button></div>`
        : `<span class="cs-tile-v cs-pin" data-no-i18n>${shown ? escapeHtml(shown) : "••••"}</span><div class="cs-tile-acts">` +
          `<button type="button" class="btn cs-btn-sm" data-cs-do="${shown ? "hidepin" : "showpin"}">${icon(shown ? "eye-off" : "eye")} ${shown ? "Hide" : "Show"}</button>` +
          `<button type="button" class="btn cs-btn-sm" data-cs-do="pin">Change PIN…</button></div>`) + `</div>`;
    const strip = (html, act) => `<div class="cs-strip">${icon("alert")}<span>${html}</span>${act || ""}</div>`;
    const strips = (cannot.length ? strip(`${plural(cannot.length, "person can't", "people can't")} sign in: ` +
        cannot.map((p) => personLink(p.employee_id) + (p.cannot === "other_board" ? " <small>(lent from another board)</small>" : " <small>(no TRIGO ID or mobile number)</small>")).join(", ")) : "") +
      (many.length ? strip(`Signed in on 3 or more phones: ` + many.map((p) => `${personLink(p.employee_id)} <small>${p.phones}</small>`).join(", ")) : "");
    return `<div class="cs-h"><b>${st.sent ? (st.withdrawn ? "Withdrawn" : "Sent to crew") : "Not sent yet"} · <span>${escapeHtml(dayName(state.date))}</span></b></div>` +
      `<div class="cs-tiles">${sentTile}${shareTile}${pinTile}</div>` + strips;
  }
  function pinHtml(boardId, set) {
    if (!set) return `<span class="cs-muted">No PIN yet</span> <button type="button" class="cs-lnk" data-cs-do="pin">Set PIN…</button>`;
    const shown = pinShown[boardId];
    return `<span class="cs-pin" data-no-i18n>${shown ? escapeHtml(shown) : "••••"}</span> ` +
      `<button type="button" class="cs-lnk" data-cs-do="${shown ? "hidepin" : "showpin"}">${icon(shown ? "eye-off" : "eye")} ${shown ? "Hide" : "Show"}</button> ` +
      `<button type="button" class="cs-lnk" data-cs-do="pin">Change PIN…</button>`;
  }
  const personLink = (id) => `<button type="button" class="cs-lnk" data-cs-person="${escapeHtml(id)}" data-no-i18n>${escapeHtml(nameOf(id))}</button>`;

  /* As many columns as the mission cards: the board's own rule (layoutMasonry in app.js), worked out from
     the missions grid's width, so a wider screen shows more ticks side by side, as it shows more cards. */
  function tickCols() {
    const grid = document.getElementById("missions-grid");
    const W = (grid && grid.clientWidth) || 0;
    if (!W) return 1;
    return Math.max(1, Math.floor((W + MASONRY_GAP) / (MASONRY_MIN_CARD + MASONRY_GAP)));
  }
  // the board re-packs its cards when the grid's width changes; the ticks follow it
  if (window.ResizeObserver) {
    let raf = 0;
    const watch = () => {
      const grid = document.getElementById("missions-grid");
      if (!grid) return;
      new ResizeObserver(() => {
        if (raf) return;
        raf = requestAnimationFrame(() => { raf = 0; for (const el of document.querySelectorAll(".cs-ticks")) el.style.setProperty("--cs-cols", tickCols()); });
      }).observe(grid);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch); else watch();
  }

  /* B: the crew as a flow, sent -> opened / not yet -> nothing to do, changed not confirmed, starts before 08:00, later start */
  function flowSvg(m) {
    const total = Math.max(1, m.reach.length), H = 170, unit = H / total, gap = 12;
    const h = (n) => (n ? Math.max(4, n * unit) : 0);
    const X1 = 40, X2 = 250, X3 = 460;
    const op = h(m.opened.length), no = h(m.notOpened.length);
    const n1 = [10, 10 + H];
    const n2o = [10, 10 + op], n2n = [10 + op + gap, 10 + op + gap + no];
    const c3 = [["nothing", m.nothing.length, "var(--cs-ok)", "Nothing to do"], ["unconf", m.openedUnconf.length, "var(--cs-warn)", "Changed, not confirmed"],
      ["early", m.early.length, "var(--cs-bad)", "Starts before 08:00"], ["later", m.later.length, "#9aa4b1", "Later start"]];
    let y = 10; const n3 = {};
    for (const [k, n] of c3) { if (!n) continue; n3[k] = [y, y + h(n)]; y += h(n) + gap; }
    const band = (x1, a1, b1, x2, a2, b2, col) => { const mid = (x1 + x2) / 2; return `<path d="M${x1} ${a1} C${mid} ${a1} ${mid} ${a2} ${x2} ${a2} L${x2} ${b2} C${mid} ${b2} ${mid} ${b1} ${x1} ${b1} Z" fill="${col}" opacity=".35"/>`; };
    const node = (x, r, col) => `<rect x="${x}" y="${r[0]}" width="14" height="${Math.max(2, r[1] - r[0])}" rx="3" fill="${col}"/>`;
    const lbl = (x, yy, t, n, col, key) => `<text x="${x}" y="${yy}" font-size="12.5" font-weight="700" fill="${col}"${key ? ` data-cs-group="${key}" class="cs-flow-lbl"` : ""}>${t}<tspan font-weight="500" fill="var(--muted)"> ${n}</tspan></text>`;
    let out = "";
    const s1o = [10, 10 + op], s1n = [10 + op, 10 + H];
    if (op) out += band(X1 + 14, s1o[0], s1o[1], X2, n2o[0], n2o[1], "var(--cs-ok)");
    if (no) out += band(X1 + 14, s1n[0], s1n[1], X2, n2n[0], n2n[1], "#9aa4b1");
    // opened -> nothing to do, changed not confirmed; not yet -> early, later
    let yo = n2o[0], yn = n2n[0];
    for (const [k, n, col] of c3) {
      if (!n) continue;
      const from = k === "nothing" || k === "unconf" ? "o" : "n";
      const w = n * unit;
      const a = from === "o" ? yo : yn;
      if (from === "o") yo += w; else yn += w;
      out += band(X2 + 14, a, a + Math.max(2, w), X3, n3[k][0], n3[k][1], col);
    }
    out += node(X1, n1, "var(--navy, #062a44)");
    if (op) out += node(X2, n2o, "var(--cs-ok)");
    if (no) out += node(X2, n2n, "#9aa4b1");
    for (const [k, n, col, label] of c3) if (n) out += node(X3, n3[k], col) + lbl(X3 + 22, (n3[k][0] + n3[k][1]) / 2 + 4, label, n + (k === "unconf" || k === "early" ? " · call" : ""), col === "#9aa4b1" ? "var(--text)" : col, k === "unconf" || k === "early" ? k : null);
    out += `<text x="${X1 + 7}" y="${10 + H + 18}" font-size="12.5" font-weight="700" text-anchor="middle" fill="var(--text)">Sent</text><text x="${X1 + 7}" y="${10 + H + 33}" font-size="12" text-anchor="middle" fill="var(--muted)">${m.reach.length}</text>`;
    if (op) out += lbl(X2 + 22, (n2o[0] + n2o[1]) / 2 + 4, "Opened", m.opened.length, "var(--text)");
    if (no) out += lbl(X2 + 22, (n2n[0] + n2n[1]) / 2 + 4, "Not yet", m.notOpened.length, "var(--text)");
    const height = Math.max(10 + H + 40, y + 10);
    return `<svg class="cs-flow" viewBox="0 0 680 ${height}" role="img" aria-label="${m.reach.length} sent, ${m.opened.length} opened, ${m.notOpened.length} not yet, ${m.toCall} to call">${out}</svg>`;
  }
  function callRows(list, extra) {
    return list.slice().sort((a, b) => String(a.start || "99").localeCompare(String(b.start || "99"))).map((p) => {
      const e = empOf(p.employee_id) || {};
      return `<div class="cs-call"><time>${escapeHtml(p.start || "—")}</time><span>${personLink(p.employee_id)}${p.host ? ` · <span data-no-i18n>${escapeHtml(p.host)}</span>` : ""}${extra ? extra(p) : ""}</span>` +
        `${e.phone ? telLink(e.phone, "cs-tel") : `<small class="cs-muted">no number</small>`}</div>`;
    }).join("");
  }
  /* the same flow on a phone: one bar split into its four groups, then the groups as lines */
  function flowBars(m) {
    const parts = [["nothing", m.nothing.length, "var(--cs-ok)", "Nothing to do"], ["unconf", m.openedUnconf.length, "var(--cs-warn)", "Changed, not confirmed"],
      ["early", m.early.length, "var(--cs-bad)", "Starts before 08:00"], ["later", m.later.length, "#9aa4b1", "Later start"]].filter((p) => p[1]);
    return `<div class="cs-stack cs-stack-flow" aria-hidden="true">${parts.map(([, n, col]) => `<i style="flex:${n};background:${col}"></i>`).join("")}</div>` +
      `<div class="cs-flowrows">${parts.map(([k, n, col, label]) => `<span${k === "unconf" || k === "early" ? ` data-cs-group="${k}"` : ""}><i style="background:${col}"></i>${label} <b>${n}</b></span>`).join("")}</div>`;
  }
  function openedPopHtml(m) {
    if (!m.st.sent) return `<p class="cs-note">Nothing has been sent yet. Once it is, this shows who opened their card.</p>`;
    const dots = [...m.nothing.map((p) => (p.change_send ? "ok" : "")), ...m.openedUnconf.map(() => "c"), ...m.early.map(() => "e"), ...m.later.map(() => "n")];
    return `<div class="cs-h"><b>${m.opened.length} of ${m.reach.length} opened</b>${m.toCall ? `<span class="cs-callpill">${icon("alert")} ${m.toCall} to call</span>` : ""}</div>` +
      (openWhere === "phone" ? flowBars(m) : flowSvg(m)) +
      `<div class="cs-dots" aria-hidden="true">${dots.map((c) => `<i class="${c}"></i>`).join("")}</div>` +
      `<div class="cs-legend"><span><i></i>Opened, nothing to do</span><span><i class="ok"></i>Changed and confirmed</span><span><i class="c"></i>Changed, not confirmed</span><span><i class="e"></i>Not opened, starts before 08:00</span><span><i class="n"></i>Not opened, later start</span></div>` +
      (m.early.length ? `<div class="cs-group" id="cs-g-early"><b>Starts before 08:00, not opened · ${m.early.length}</b>${callRows(m.early)}</div>` : "") +
      (m.openedUnconf.length ? `<div class="cs-group" id="cs-g-unconf"><b>Changed, not confirmed · ${m.openedUnconf.length}</b>${callRows(m.openedUnconf, (p) => ` · opened ${hm(p.opened_at)}`)}</div>` : "") +
      (m.later.length ? `<details class="cs-group"><summary>Later start, not opened yet · ${m.later.length}</summary>${callRows(m.later)}</details>` : "");
  }
  function ring(n, of) {
    const r = 22, c = 2 * Math.PI * r, f = of ? n / of : 0;
    return `<svg class="cs-ring" viewBox="0 0 54 54" aria-hidden="true"><circle cx="27" cy="27" r="${r}" fill="none" stroke="var(--border)" stroke-width="6"/>` +
      `<circle cx="27" cy="27" r="${r}" fill="none" stroke="${f === 1 ? "var(--cs-ok)" : "var(--cs-warn)"}" stroke-width="6" stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 27 27)" stroke-linecap="round"/>` +
      `<text x="27" y="31" text-anchor="middle" font-size="12" font-weight="700" fill="var(--text)">${Math.round(f * 100)}%</text></svg>`;
  }
  /* a card's place in a word (the "was" and "now" of a change): its host, Leave or Standby; a split day
     (migration-2026-12-13) names both halves, "AM Host A · PM Host B" */
  function placeWord(w) {
    if (!w) return "—";
    if (w.kind === "split") return (w.parts || []).map((p) => (p.part === "am" ? "AM " : "PM ") + placeWord(p)).join(" · ");
    return w.kind === "mission" ? (w.host || "?") : w.kind === "leave" ? "Leave" : w.kind === "off" ? "Day off" : "Standby";
  }
  function changesPopHtml(m) {
    if (!m.changed.length) return `<p class="cs-note">No changes since the first send. When someone's host, mission, shift, hours, Leader, leave or PPE changes and you send again, they are asked to press Got it, and this shows who did.</p>`;
    const done = m.changed.length - m.unconfirmed.length;
    return `<div class="cs-h"><b>Changes · ${done} of ${m.changed.length} confirmed</b></div>` +
      `<div class="cs-ringrow">${ring(done, m.changed.length)}<span class="cs-note">Only the people whose plan changed are asked to confirm. Whoever has confirmed needs no call.</span></div>` +
      m.changed.slice().sort((a, b) => (a.confirmed_at ? 1 : 0) - (b.confirmed_at ? 1 : 0)).map((p) => {
        const e = empOf(p.employee_id) || {};
        const was = placeWord(p.was);
        const now = p.kind === "split" ? "Split day" : p.host || (p.kind === "leave" ? "Leave" : p.kind === "off" ? "Day off" : "Standby");
        return `<div class="cs-call"><time>${escapeHtml(p.start || "—")}</time><span>${personLink(p.employee_id)} · <span data-no-i18n>${escapeHtml(was)}</span> → <span data-no-i18n>${escapeHtml(now)}</span>` +
          `${!p.confirmed_at && p.opened_at ? ` · opened ${hm(p.opened_at)}` : ""}</span>` +
          (p.confirmed_at ? `<span class="cs-ok">${icon("check")} ${hm(p.confirmed_at)}</span>` : e.phone ? telLink(e.phone, "cs-tel") : `<small class="cs-muted">no number</small>`) + `</div>`;
      }).join("");
  }

  /* ---------- drawing (desktop: on the "By area" line; phone: under the summary card) ---------- */
  CP.renderSteps = function (areaBar) {
    const boardId = D().activeBoardId;
    if (!stepsOn(boardId)) return false;
    const desk = document.createElement("div");
    desk.id = "crew-steps";
    desk.className = "cs-wrap";
    desk.innerHTML = `<div class="cs-bar" role="group" aria-label="Crew link">${stepsHtml(boardId)}</div>` + (open && openWhere === "desk" ? `<div class="cs-pop">${popHtml(boardId)}</div>` : "");
    areaBar.appendChild(desk);
    const ph = document.getElementById("m-ready");
    if (ph) ph.innerHTML = `<div class="cs-wrap cs-phone"><div class="cs-bar cs-vert" role="group" aria-label="Crew link">${stepsHtml(boardId)}</div>` +
      (open && openWhere === "phone" ? `<div class="cs-pop">${popHtml(boardId)}</div>` : "") + `</div>`;
    for (const root of [desk, ph]) if (root) wire(root, root === ph ? "phone" : "desk", boardId);
    return true;
  };
  function redraw() { renderStats(); }
  /* open one step's details from elsewhere (a mission card's crew-note tag opens Notes) */
  CP.openStep = function (key) {
    open = key; openWhere = phoneLike() ? "phone" : "desk"; redraw();
    const el = document.getElementById(openWhere === "phone" ? "m-ready" : "crew-steps");
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
  function wire(root, where, boardId) {
    root.onclick = (ev) => {
      const note = ev.target.closest("[data-cn]");
      if (note && window.CrewNotes) { ev.stopPropagation(); CrewNotes.act(note, boardId); return; }
      const hit = ev.target.closest("[data-cs]");
      if (hit) { ev.stopPropagation(); const k = hit.dataset.cs; if (open === k && openWhere === where) { open = null; } else { open = k; openWhere = where; } redraw(); return; }
      const act = ev.target.closest("[data-cs-act]");
      if (act) { ev.stopPropagation(); openSend(boardId, act.dataset.csAct); return; }
      const tk = ev.target.closest("[data-ready]");
      if (tk && !tk.disabled) { ev.stopPropagation(); toggleReady(tk.dataset.ready); return; }
      const per = ev.target.closest("[data-cs-person]");
      if (per) { ev.stopPropagation(); openProfile(per.dataset.csPerson); return; }
      const grp = ev.target.closest("[data-cs-group]");
      if (grp) { const g = root.querySelector("#cs-g-" + grp.dataset.csGroup); if (g) g.scrollIntoView({ behavior: "smooth", block: "nearest" }); return; }
      const d = ev.target.closest("[data-cs-do]");
      if (!d) return;
      ev.stopPropagation();
      const what = d.dataset.csDo;
      if (what === "copylink") copyText(crewLink(), "Link copied.");
      else if (what === "showpin") safely(async () => { pinShown[boardId] = await cloud.crewPin(boardId); redraw(); });
      else if (what === "hidepin") { delete pinShown[boardId]; redraw(); }
      else if (what === "pin") openPin(boardId, null);
      else if (what === "message") shareMessage(groupMessage(boardId, state.date, "first", {}));
      else if (what === "preview") openPreview(boardId);
      else if (what === "timeline") { timelineOpen = !timelineOpen; redraw(); }
      else if (what === "withdraw") confirmWithdraw(boardId);
    };
  }
  /* closes on a click elsewhere or Escape, like the ticks' list */
  document.addEventListener("click", (ev) => {
    if (!open || ev.target.closest("#crew-steps, #m-ready, #modal-crew, #modal-backdrop")) return;
    open = null; redraw();
  });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && open && document.getElementById("modal-backdrop").classList.contains("hidden")) { open = null; redraw(); } });

  /* ---------- the group message (Thai only), copy or share ---------- */
  function crewLink() {
    const u = new URL("crew.html", window.location.href);
    if (/(^|[?&])demo(=|&|$)/.test(window.location.search)) u.search = "?demo";
    return u.toString();
  }
  CP.crewLink = crewLink;
  const TH_DOW = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัส", "ศุกร์", "เสาร์"];
  const TH_MON = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
  function thDay(iso) { const d = new Date(iso + "T00:00:00"); return `วัน${TH_DOW[d.getDay()]}ที่ ${d.getDate()} ${TH_MON[d.getMonth()]}`; }
  /* The group message: the board's own wording from Settings -> Boards, else these. {board} {day} {link} in the
     first; {day} {time} {changed} {link} in the one after Send again. The new PIN's line is added below when ticked. */
  const DEFAULT_MESSAGE = "แผนงาน {board} {day}\nดูมิชชั่นของคุณที่ลิงก์เดิม: {link}";
  const DEFAULT_MESSAGE_AGAIN = "แผน{day} อัปเดต {time} · มิชชั่นเปลี่ยน {changed} คน\nเปิดลิงก์ดูอีกครั้ง: {link}";
  CP.DEFAULT_MESSAGE = DEFAULT_MESSAGE;
  CP.DEFAULT_MESSAGE_AGAIN = DEFAULT_MESSAGE_AGAIN;
  function fillMessage(tpl, vals) { return String(tpl).replace(/\{(board|day|link|time|changed)\}/g, (all, k) => (vals[k] != null ? String(vals[k]) : all)); }
  CP.fillMessage = fillMessage;
  CP.sampleValues = (boardName) => ({ board: boardName || "", day: thDay(nextWorkingDates(D().activeBoardId && !isNonBoardView() ? D().activeBoardId : (D().boards[0] || {}).id, todayStr(), 1)[0] || todayStr()), link: crewLink(), time: nowHM(), changed: 2 });
  function groupMessage(boardId, date, kind, o) {
    const b = D().boards.find((x) => x.id === boardId) || { name: "" };
    const vals = { board: b.name, day: thDay(date), link: crewLink(), time: o.at || nowHM(), changed: o.changed || 0 };
    // a day with crew notes says so in the group, so people open the link to read them
    const noteLine = window.CrewNotes ? CrewNotes.messageLine(boardId, date) : "";
    if (kind === "again") return fillMessage(b.crewMessageAgain || DEFAULT_MESSAGE_AGAIN, vals) + (noteLine ? "\n" + noteLine : "");
    let s = fillMessage(b.crewMessage || DEFAULT_MESSAGE, vals) + (noteLine ? "\n" + noteLine : "");
    if (o.pin) s += `\nPIN ใหม่ของบอร์ด: ${o.pin} ` + (o.signout ? "ทุกคนต้องพิมพ์ PIN ใหม่อีกครั้ง" : "ใช้เฉพาะตอนเข้าครั้งแรกหรือเปลี่ยนเครื่อง โทรศัพท์ที่ตั้งไว้แล้วใช้ได้ตามเดิม");
    return s;
  }
  CP.groupMessage = groupMessage;
  const phoneLike = () => !!(window.matchMedia && window.matchMedia("(max-width: 640px)").matches);
  async function copyText(text, done) {
    try { await navigator.clipboard.writeText(text); toast(done || "Copied.", "info"); }
    catch (e) { toast("Couldn't copy. Select the text and copy it by hand.", "warn"); }
  }
  async function shareMessage(text) {
    if (phoneLike() && navigator.share) {
      try { await navigator.share({ text }); return; } catch (e) { if (e && e.name === "AbortError") return; }
    }
    await copyText(text, "Message copied: paste it in the group.");
  }

  /* Preview message: the group message exactly as Copy message copies it (the board's wording from Settings -> Boards,
     the day in Thai, the link). Copy is offered only once the day is sent, as in the tile, so no one pastes a link
     to a plan the crew can't open yet. */
  function openPreview(boardId) {
    const date = state.date;
    const st = (cloud.crewStatusOn(boardId, date) || { sent: false });
    const text = groupMessage(boardId, date, "first", {});
    const live = st.sent && !st.withdrawn;
    const share = phoneLike() && navigator.share;
    const m = frame("Group message", `<span>What the crew get in the group chat for</span> <span data-no-i18n>${escapeHtml(dayName(date))}</span>.`,
      `<div class="cs-msg" data-no-i18n>${escapeHtml(text)}</div>` +
      `<p class="cs-note">${live ? "The wording is set per board in Settings → Boards." : "You can copy it once this day is sent to the crew. The wording is set per board in Settings → Boards."}</p>`,
      `<button type="button" class="btn" data-crew-close>Close</button>` +
      (live ? `<button type="button" class="btn btn-primary" id="crew-preview-copy">${icon("clipboard")} ${share ? "Share message" : "Copy message"}</button>` : ""));
    const c = m.querySelector("#crew-preview-copy");
    if (c) c.onclick = () => { shareMessage(text); closeModal(); };
  }
  CP.openPreview = openPreview;

  /* ---------- the dialog: Send, Send again, Change PIN ---------- */
  function modal() {
    let m = document.getElementById("modal-crew");
    if (m) return m;
    m = document.createElement("div");
    m.className = "modal hidden";
    m.id = "modal-crew";
    m.setAttribute("role", "dialog");
    m.setAttribute("aria-modal", "true");
    m.setAttribute("aria-labelledby", "crew-modal-title");
    document.getElementById("modal-backdrop").appendChild(m);
    return m;
  }
  function frame(title, sub, body, foot) {
    const m = modal();
    m.innerHTML = `<h3><span id="crew-modal-title">${title}</span><button type="button" class="modal-close" data-crew-close aria-label="Close">&times;</button></h3>` +
      (sub ? `<p class="cs-sub">${sub}</p>` : "") + `<div class="cs-body">${body}</div><div class="modal-actions">${foot}</div>`;
    for (const b of m.querySelectorAll("[data-crew-close]")) b.onclick = closeModal;
    openModal("#modal-crew");
    return m;
  }
  CP.openSend = (boardId, mode) => openSend(boardId, mode);
  async function openSend(boardId, mode) {
    const date = state.date;
    const m = frame(mode === "again" ? "Send again" : `Send ${escapeHtml(dayName(date))} to the crew`, "", `<p class="cs-note">Loading…</p>`, "");
    let pv;
    try { pv = await cloud.crewPreview(boardId, date); } catch (e) { m.querySelector(".cs-body").innerHTML = `<p class="settings-error">${escapeHtml(e.message || String(e))}</p>`; return; }
    const board = D().boards.find((b) => b.id === boardId) || {};
    const mm = model(boardId, date);
    const notTicked = mm.engs.filter((e) => !mm.ticks[e.id]);
    const again = mode === "again" || (pv.last_seq && !pv.withdrawn && mode !== "send");
    const c = pv.counts || {};
    const pinRow = `<div class="cs-pinrow"><span class="cs-muted">Board PIN</span>${pinHtml(boardId, pv.pin_set)}</div>`;
    const cannot = (pv.cannot || []);
    const cannotHtml = cannot.length ? `<details class="cs-quiet"><summary>${icon("alert")} ${plural(cannot.length, "person can't", "people can't")} sign in <span class="cs-lnk">See who</span></summary>` +
      `<p>${cannot.map((x) => personLink(x.employee_id) + (x.why === "other_board" ? " <small>(lent from a board without the crew link)</small>" : " <small>(no TRIGO ID or mobile number)</small>")).join(", ")}</p></details>` : "";
    const ticksHtml = notTicked.length ? `<p class="cs-warnline">${icon("alert")}<span>Not ticked Planned yet: <span data-no-i18n>${escapeHtml(notTicked.map((e) => e.name).join(", "))}</span></span></p>` : "";
    const changed = pinChangedAt[boardId];
    let body, foot;
    if (!again) {
      // a holiday (migration-2026-12-18) also counts the people who are off (in the legend only: the bar is who has something on)
      const parts = [["mission", c.mission, "On a mission", "var(--primary)"], ["leave", c.leave, "Leave", "#7a3fb0"], ["none", c.none, "Standby", "var(--cs-warn)"],
        ...(c.off ? [["off", c.off, "Day off", "var(--border)"]] : [])];
      body = `<div class="cs-stack">${parts.filter((p) => p[1] && p[0] !== "off").map(([k, n, , col]) => `<i style="flex:${n};background:${col}">${k === "mission" ? `${n} on a mission` : n}</i>`).join("")}</div>` +
        `<div class="cs-legend">${parts.map(([, n, l, col]) => `<span><i style="background:${col}"></i>${l} ${n || 0}</span>`).join("")}</div>` +
        pinRow + ticksHtml + cannotHtml +
        `<label class="cs-check"><input type="checkbox" id="crew-incl-pin" ${changed ? "checked" : ""}> Put the board PIN in the group message</label>` +
        `<p class="cs-note">The crew sees this copy until you send again. Edits you make after sending don't reach them on their own. ${pv.withdrawn ? "The last send was withdrawn; this sends a new copy." : ""}</p>`;
      foot = `<button type="button" class="btn" data-crew-close>Cancel</button><button type="button" class="btn btn-primary" id="crew-go" ${pv.pin_set ? "" : "disabled"}>${phoneLike() && navigator.share ? "Send &amp; share" : "Send &amp; copy message"}</button>`;
    } else {
      const majors = (pv.changes || []).filter((x) => x.change === "major"), minors = (pv.changes || []).filter((x) => x.change === "minor");
      const place = (w) => (!w ? "Not on the plan" : w.kind === "mission" ? `${escapeHtml(w.host)}<small>${escapeHtml(w.number || "")}</small>`
        : w.kind === "split" ? escapeHtml(placeWord(w)) : w.kind === "leave" ? "Leave" : w.kind === "off" ? "Day off" : "Standby");
      body = (majors.length ? majors.map((x) => `<div class="cs-pair"><span class="cs-who">${personLink(x.employee_id)}${x.opened_at ? ` <small>· opened the old plan at ${hm(x.opened_at)}</small>` : ""}</span>` +
          `<span class="cs-from" data-no-i18n>${place(x.was)}</span>${icon("arrow-right")}<span class="cs-to" data-no-i18n>${place(x.now)}</span></div>`).join("")
        : `<p class="cs-note">No one's host, mission, shift, hours, Leader, leave or PPE changed.</p>`) +
        `<div class="cs-quietline"><span>${minors.length ? plural(minors.length, "small edit updates", "small edits update") + " quietly" : "No small edits"}</span>` +
        `<label class="cs-check"><input type="checkbox" id="crew-post" ${majors.length > 5 ? "checked" : ""}> Post in the group</label></div>` +
        pinRow + ticksHtml + cannotHtml;
      foot = `<button type="button" class="btn" data-crew-close>Cancel</button><button type="button" class="btn btn-primary" id="crew-go" ${(pv.changes || []).length || pv.withdrawn ? "" : "disabled"}>Send again</button>`;
    }
    const sub = `<span data-no-i18n>${escapeHtml(board.name || "")}</span> · ${escapeHtml(dayName(date))} · ${again ? `changes since ${hm(pv.last_sent_at)}` : plural(c.total || 0, "person", "people")}`;
    const box = frame(again ? `Send again: ${plural((pv.changes || []).filter((x) => x.change === "major").length, "change", "changes")}` : `Send ${escapeHtml(dayName(date))} to the crew`, sub, body, foot);
    box.onclick = (ev) => {
      const per = ev.target.closest("[data-cs-person]");
      if (per) { ev.preventDefault(); closeModal(); openProfile(per.dataset.csPerson); return; }
      const d = ev.target.closest("[data-cs-do]");
      if (!d) return;
      if (d.dataset.csDo === "showpin") safely(async () => { pinShown[boardId] = await cloud.crewPin(boardId); box.querySelector(".cs-pinrow").innerHTML = `<span class="cs-muted">Board PIN</span>${pinHtml(boardId, true)}`; });
      else if (d.dataset.csDo === "hidepin") { delete pinShown[boardId]; box.querySelector(".cs-pinrow").innerHTML = `<span class="cs-muted">Board PIN</span>${pinHtml(boardId, true)}`; }
      else if (d.dataset.csDo === "pin") openPin(boardId, again ? "again" : "send");
    };
    const go = box.querySelector("#crew-go");
    if (go) go.onclick = () => {
      go.disabled = true;
      const inclPin = !again && box.querySelector("#crew-incl-pin") && box.querySelector("#crew-incl-pin").checked;
      const post = again && box.querySelector("#crew-post") && box.querySelector("#crew-post").checked;
      const majorsN = (pv.changes || []).filter((x) => x.change === "major").length;
      safely(async () => {
        try {
          await cloud.crewSend(boardId, date);
        } catch (e) { go.disabled = false; throw e; }
        closeModal();
        open = null;
        let pin = null;
        if (inclPin) pin = pinShown[boardId] || (pinChangedAt[boardId] && pinChangedAt[boardId].pin) || (await cloud.crewPin(boardId));
        const msg = again ? (post ? groupMessage(boardId, date, "again", { changed: majorsN }) : null)
          : groupMessage(boardId, date, "first", { pin, signout: !!(pinChangedAt[boardId] && pinChangedAt[boardId].signout) });
        delete pinChangedAt[boardId];
        toast(again ? `Sent again. ${plural(majorsN, "person is", "people are")} asked to confirm.` : `Sent to the crew: ${dayName(date)}.`, "info");
        if (msg) await shareMessage(msg);
        redraw();
      });
    };
  }

  /* Change PIN: a new random one suggested; keep phones set up, or sign every phone out */
  function suggestPin(not) {
    for (let i = 0; i < 50; i++) {
      const p = String(Math.floor(Math.random() * 10000)).padStart(4, "0");
      if (!["0000", "1234"].includes(p) && p !== not && !/^(\d)\1{3}$/.test(p)) return p;
    }
    return "5039";
  }
  function openPin(boardId, backTo) {
    const b = D().boards.find((x) => x.id === boardId) || {};
    const box = frame("Change the board PIN", `<span data-no-i18n>${escapeHtml(b.name || "")}</span>`,
      `<label class="cs-field"><span>New PIN</span><input id="crew-newpin" inputmode="numeric" maxlength="4" autocomplete="off" value="${suggestPin(pinShown[boardId])}"></label>` +
      `<p class="cs-note">Suggested at random. You can type your own. 0000, 1234 and the current PIN are refused.</p>` +
      `<div class="cs-radio"><label><input type="radio" name="crew-mode" value="keep" checked><span><b>Phones already set up keep working</b><small>Only new sign-ins need the new PIN. Use this for a routine change.</small></span></label>` +
      `<label><input type="radio" name="crew-mode" value="signout"><span><b>Sign out every phone on this board</b><small>Everyone types the new PIN again. Use this if the PIN got out.</small></span></label></div>` +
      `<p class="settings-error hidden" id="crew-pin-err"></p>`,
      `<button type="button" class="btn" id="crew-pin-cancel">Cancel</button><button type="button" class="btn btn-primary" id="crew-pin-go">Change PIN</button>`);
    const back = () => { if (backTo) openSend(boardId, backTo); else { closeModal(); redraw(); } };
    box.querySelector("#crew-pin-cancel").onclick = back;
    const input = box.querySelector("#crew-newpin");
    input.oninput = () => { input.value = input.value.replace(/\D/g, "").slice(0, 4); };
    box.querySelector("#crew-pin-go").onclick = async () => {
      const pin = input.value, signout = box.querySelector('input[name="crew-mode"]:checked').value === "signout";
      const err = box.querySelector("#crew-pin-err");
      try {
        await cloud.crewSetPin(boardId, pin, signout);
        pinShown[boardId] = pin;
        pinChangedAt[boardId] = { pin, signout };
        toast(signout ? "PIN changed. Every phone on this board signs in again." : "PIN changed.", "info");
        back();
      } catch (e) { err.textContent = e.message || String(e); err.classList.remove("hidden"); }
    };
    input.focus();
    input.select();
  }

  function confirmWithdraw(boardId) {
    const date = state.date;
    showConfirm(`Withdraw the plan for ${dayName(date)}?`,
      `The crew will see "Plan being revised. Check again later." instead of their card for ${dayName(date)}, until you send again. Nothing on the board changes. For a send made too early or for the wrong day.`,
      () => safely(async () => { await cloud.crewWithdraw(boardId, date); open = null; toast("Withdrawn. The crew sees the plan as being revised.", "info"); redraw(); }),
      null, "Withdraw");
  }

  /* ---------- the Profile's Crew link row ---------- */
  /* Overview's attention card: the boards whose next working day is past its reminder time and not sent */
  CP.lateBoards = function (boards) {
    if (!feat().crew) return [];
    return boards.filter((b) => cloud.crewOnBoard(b.id)).flatMap((b) => dueDates(b.id).map((date) => {
      const st = cloud.crewStatusOn(b.id, date);
      const board = D().boards.find((x) => x.id === b.id) || b;
      return st && !st.sent && nowHM() >= (board.crewReminder || "17:00") ? { board, date } : null;
    })).filter(Boolean);
  };

  /* one of the facts on top of the Profile's Overview, filled in once crew_person answers */
  CP.profileFact = function (e) {
    if (!feat().crew || !D().boards.some((b) => b.crewLink)) return null;
    setTimeout(() => fillProfile(e.id), 0);
    return { icon: "eye", label: "Crew link", html: `<span class="cs-prof" data-crew-prof="${escapeHtml(e.id)}">…</span>` };
  };
  async function fillProfile(id, tries = 0) {
    const el = document.querySelector(`[data-crew-prof="${CSS.escape(id)}"]`);
    // the Profile puts its fields on the page after it builds them: look again for a moment
    if (!el) { if (tries < 20) setTimeout(() => fillProfile(id, tries + 1), 100); return; }
    let r;
    try { r = await cloud.crewPerson(id); } catch (e) { el.textContent = "—"; return; }
    if (!r) { el.textContent = "—"; return; }
    const parts = [];
    parts.push(r.phones ? `${plural(r.phones, "phone", "phones")}${r.first_set_up ? `, set up ${escapeHtml(fmtDayMon(String(r.first_set_up).slice(0, 10)))}` : ""}` : "No phone set up");
    if (r.last_open) parts.push(`last opened ${escapeHtml(fmtDayMon(String(r.last_open.at).slice(0, 10)))} ${hm(r.last_open.at)}`);
    if (r.last_confirm) parts.push(`confirmed a change ${hm(r.last_confirm)}`);
    const mayClear = r.phones && (can("board", "edit") || can("emplist", "edit"));
    el.innerHTML = parts.join(" · ") + (mayClear ? ` · <button type="button" class="cs-lnk" data-crew-clear>Clear phone</button>` +
      ` <a class="cs-lnk cs-how" href="${escapeHtml(typeof helpUrl === "function" ? helpUrl("fix-clear-phone") : "design/user-guide/#fix-clear-phone")}" target="_blank" rel="noopener">When to clear?</a>` : "");
    const btn = el.querySelector("[data-crew-clear]");
    if (btn) btn.onclick = () => safely(async () => {
      const n = await cloud.crewClearPhone(id);
      toast(n ? "Phone cleared. It can be set up for someone else now." : "No phone to clear.", "info");
      fillProfile(id);
    });
  }

  /* This file loads after app.js, and with a quick database the board may already be drawn by now,
     with the plain Planned line: draw the stats line again so the steps take its place. */
  try {
    if (cloud && cloud.data && D().activeBoardId && document.getElementById("area-bar") && stepsOn(D().activeBoardId)) renderStats();
  } catch (e) { /* not signed in yet: the first draw will use the steps */ }
})();
