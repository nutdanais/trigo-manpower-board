/* The crew page's demo (crew.html?demo): the crew mission link on invented sample data, with no database.
   Loaded by crew.html after fake-db.js, fake-client.js, seed.js and shared-db.js, and before crew.js.

   It opens the same sample database as the board's demo (/?demo) in this browser (demo/shared-db.js):
   send or change a plan on the board demo and the crew page shows it; open a card or press Got it here
   and the board's Crew link steps show it. The page is the public one, so nobody is signed in: every
   call goes to the database as the public key would.

   To try what different people see, the sign-in page lists sample people with their sign-in (TRIGO ID,
   or the mobile number for on-call) and their board's PIN: tap one to sign in as them. Each tab keeps
   its own sign-in, so two tabs can be two people. The seed: Non-Rayong (PIN 4821) has its next working
   day sent twice with two changes between; Rayong (PIN 3690) has it sent once. */
(function (root) {
  "use strict";
  const shared = root.DemoShared.open();
  const db = shared.db;
  root.__demo = { db, shared };
  root.SUPABASE_CONFIG = { url: "demo", anonKey: "demo" };
  root.__fakeSession = null;
  root.__fakeSupabaseExec = (q) => shared.exec(q, null);

  // the board demo started over: so does this page. A send, a change or a new PIN there: show it here.
  const SEEN = /^(crew_sends|crew_cards|crew_board_pins|boards|employees|employee_loans|app_settings)$/;
  shared.onChange((c) => {
    if (c.reset) { location.reload(); return; }
    if (c.tables.some((t) => SEEN.test(t)) && root.__crewRefresh) root.__crewRefresh();
  });

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad = (n) => String(n).padStart(2, "0");
  const today = () => { const d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  const T = {
    th: { demo: "เดโม", lead: "ข้อมูลตัวอย่าง ไม่ใช่ข้อมูลจริง ใช้ข้อมูลชุดเดียวกับบอร์ดเดโม แตะชื่อเพื่อเข้าสู่ระบบเป็นคนนั้น",
      pins: "PIN ของแต่ละบอร์ด", all: (n) => `ทุกคน (${n})`, board: "บอร์ดเดโม ↗", reset: "เริ่มใหม่", as: "กำลังดูในฐานะ", other: "เปลี่ยนคน",
      off: "ลิงก์ปิดอยู่", chg: "เปลี่ยนแล้ว ยังไม่กดรับทราบ", chgOk: "เปลี่ยนแล้ว รับทราบแล้ว", oc: "ออนคอล", day: "กลางวัน", night: "กลางคืน",
      sb: "สแตนด์บาย", none: "ยังไม่ได้ส่ง", leave: "ลา", minor: "อัปเดต", tip: "เปิดบอร์ดเดโมในอีกแท็บ แก้แผนแล้วกดส่งให้ทีม หน้านี้จะเปลี่ยนตาม" },
    en: { demo: "Demo", lead: "Invented sample data, the same as the board demo's. Tap a person to sign in as them.",
      pins: "Each board's PIN", all: (n) => `Everyone (${n})`, board: "Board demo ↗", reset: "Reset", as: "Viewing as", other: "Switch person",
      off: "link off", chg: "changed, Got it not pressed", chgOk: "changed, confirmed", oc: "on-call", day: "day", night: "night",
      sb: "standby", none: "nothing sent yet", leave: "leave", minor: "updated", tip: "Open the board demo in another tab, change the plan and send it to the crew: this page follows." },
  };

  /* who can sign in, and what each would see: read straight from the sample database */
  function people() {
    const t = today();
    const onRoster = (e) => e.active !== false || (!!e.deactivated_on && t < e.deactivated_on);
    const pins = new Map(db.t("crew_board_pins").map((p) => [p.board_id, p.pin]));
    const boards = db.t("boards").filter((b) => b.crew_link && pins.has(b.id));
    const latest = new Map();   // employee -> their card in the latest send of the latest day sent
    const sends = db.t("crew_sends").filter((s) => s.plan_date >= t && !s.withdrawn_at).sort((a, b) => (a.plan_date + pad(a.seq)).localeCompare(b.plan_date + pad(b.seq)));
    for (const s of sends) for (const c of db.t("crew_cards").filter((x) => x.send_id === s.id)) latest.set(c.employee_id, { s, c });
    const conf = new Set(db.t("crew_views").filter((v) => v.kind === "confirm").map((v) => v.employee_id + "|" + v.send_id));
    const out = [];
    for (const b of boards) {
      for (const e of db.t("employees").filter((x) => x.board_id === b.id && onRoster(x))) {
        const oc = e.contract === "oncall";
        const ident = oc ? (e.phone || e.trigo_id) : (e.trigo_id || e.phone);
        if (!ident) continue;
        const l = latest.get(e.id);
        const card = l && l.c.card;
        let kind = !card ? "none" : card.kind === "mission" ? (card.shift === "night" ? "night" : "day") : card.kind === "leave" ? "leave" : "sb";
        const change = l && l.c.change === "major" ? (conf.has(e.id + "|" + l.s.id) ? "chgOk" : "chg") : l && l.c.change === "minor" ? "minor" : "";
        out.push({ name: e.name_th, nameEn: (e.name_en || "").trim() || e.name_th, ident, pin: pins.get(b.id), board: b.name, boardId: b.id, oc, kind, change, host: card && card.host, zone: card && card.zone });
      }
    }
    return { out, boards: boards.map((b) => ({ name: b.name, pin: pins.get(b.id) })) };
  }

  /* a handful that between them show every kind of card, then everyone */
  function featured(list) {
    const picks = [], used = new Set();
    const take = (fn) => { const p = list.find((x) => !used.has(x.ident) && fn(x)); if (p) { picks.push(p); used.add(p.ident); } };
    take((p) => p.change === "chg" && !p.oc);
    take((p) => p.oc && p.change);
    take((p) => p.oc && p.kind !== "none");
    take((p) => p.kind === "night" && !p.oc);
    take((p) => p.kind === "day" && !p.oc && !p.change && p.boardId === "b1");
    take((p) => p.kind === "leave");
    take((p) => p.kind === "sb");
    take((p) => p.boardId !== "b1" && (p.kind === "day" || p.kind === "night") && !p.oc);
    take((p) => p.boardId !== "b1" && p.oc);
    take((p) => p.kind === "none");
    return picks;
  }

  function row(p, L, lang, page) {
    const leave = (page && page.leave && page.leave[p.zone]) || (L.leave + (p.zone ? " " + p.zone : ""));
    const what = p.kind === "day" || p.kind === "night" ? `${p.host || ""} · ${L[p.kind]}` : p.kind === "leave" ? leave : L[p.kind];
    const tags = [p.oc ? `<i class="oc">${esc(L.oc)}</i>` : "", p.change ? `<i class="${p.change === "chg" ? "chg" : ""}">${esc(L[p.change])}</i>` : ""].join("");
    return `<li><button type="button" data-demo-as="${esc(p.ident)}" data-demo-pin="${esc(p.pin)}">
      <span class="nm">${esc(lang === "en" ? p.nameEn : p.name)}${tags}</span>
      <small><b>${esc(p.ident)}</b> · PIN <b>${esc(p.pin)}</b> · ${esc(p.board)} · ${esc(what)}</small></button></li>`;
  }

  const foot = (L) => `<p class="cr-demo-foot"><a href="./?demo" target="trigo-board-demo">${esc(L.board)}</a><button type="button" class="cr-link" data-demo-reset>${esc(L.reset)}</button></p>`;

  root.__crewDemo = {
    /* the sign-in page: who to try (page: the crew page's own words, for the kinds of leave) */
    panel(lang, page) {
      const L = T[lang] || T.th;
      const { out, boards } = people();
      const top = featured(out);
      return `<div class="cr-demo" id="cr-demo">
        <p><b>${esc(L.demo)}</b> · ${esc(L.lead)}</p>
        <p>${esc(L.pins)}: ${boards.map((b) => `${esc(b.name)} <b>${esc(b.pin)}</b>`).join(" · ")}</p>
        <ul class="cr-demo-list">${top.map((p) => row(p, L, lang, page)).join("")}</ul>
        <details><summary>${esc(L.all(out.length))}</summary><ul class="cr-demo-list">${out.map((p) => row(p, L, lang, page)).join("")}</ul></details>
        <p class="cr-demo-tip">${esc(L.tip)}</p>
        ${foot(L)}
      </div>`;
    },
    /* the cards page: a way back to the list */
    bar(lang, person) {
      const L = T[lang] || T.th;
      const nm = person ? (lang === "en" ? person.name_en || person.name_th : person.name_th) : "";
      return `<div class="cr-demo cr-demo-bar" id="cr-demo"><span><b>${esc(L.demo)}</b> · ${esc(L.as)} ${esc(nm)}</span>
        <button type="button" class="cr-link" data-demo-switch>${esc(L.other)}</button>${foot(L)}</div>`;
    },
    wire(el, page) {
      for (const b of el.querySelectorAll("[data-demo-as]")) b.onclick = () => page.signInAs(b.dataset.demoAs, b.dataset.demoPin);
      for (const b of el.querySelectorAll("[data-demo-switch]")) b.onclick = () => page.signOut();
      for (const b of el.querySelectorAll("[data-demo-reset]")) b.onclick = () => shared.reset();
    },
    people: () => people().out,
  };
})(window);
