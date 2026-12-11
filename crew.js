/* The crew page (crew.html): each person sees only their own mission, from the copy a planner sent.
   design/crew-mission-link-final.html is the design; supabase/migration-2026-12-02b-crew-link.sql the
   three functions it calls (crew_sign_in, crew_cards_for, crew_confirm); migration-2026-12-14-crew-notes.sql the two for
   crew notes (crew_notes_for, crew_note_confirm): a note from the engineer shows as a yellow slip above the ticket.

   What it keeps in this browser (localStorage), and nothing else:
     crew.token   the key crew_sign_in gave this browser (the person it is set up for)
     crew.device  a random id, for the try limit
     crew.cache   the last answer, so the card opens with no signal
     crew.lang    th (the default) or en
   The pure parts (cardsToShow, normId, the date words) are exported for tests/crew-page.test.js. */
(function (root) {
  "use strict";

  /* ---------- words ---------- */
  const TH = {
    title: "มิชชั่นของฉัน", loading: "กำลังโหลด…", install: "เพิ่มไว้บนหน้าจอโฮม",
    signTitle: "ดูมิชชั่นของคุณ", idLabel: "รหัส TRIGO หรือเบอร์มือถือ", idHint: "เช่น T1047 หรือ 086 551 2390",
    recogId: (id) => "รหัส TRIGO " + id, recogPhone: "เบอร์มือถือ", recogNo: "พิมพ์รหัส TRIGO (T และตัวเลข) หรือเบอร์มือถือ",
    pinLabel: "PIN ของบอร์ด (4 หลัก)", show: "แสดง PIN", hide: "ซ่อน PIN", signBtn: "ดูมิชชั่นของฉัน", signing: "กำลังตรวจ…",
    signNote: "รับ PIN จากวิศวกร พิมพ์ครั้งเดียว ครั้งต่อไปโทรศัพท์เครื่องนี้จะเปิดมิชชั่นของคุณทันที และเปิดได้เฉพาะของคุณ · เปิดลิงก์จากข้อความที่ปักหมุดในกลุ่มทุกครั้ง",
    nomatch: (n) => "ข้อมูลไม่ตรงกัน · ตรวจรหัสหรือเบอร์มือถือ และ PIN ของบอร์ด" + (n > 0 ? " · เหลืออีก " + n + " ครั้ง" : ""),
    locked: (t) => "ลองเกินจำนวน · ล็อกถึง " + t + " · สอบถาม PIN ปัจจุบันจากวิศวกร",
    off: "บอร์ดของคุณยังไม่ใช้ระบบนี้ · วิศวกรจะส่งแผนให้เหมือนเดิม",
    taken: (n) => "โทรศัพท์นี้ตั้งไว้ให้ " + n, takenWhy: "หนึ่งเครื่องเปิดได้หนึ่งคน · ให้วิศวกรล้างการตั้งค่า แล้วเข้าสู่ระบบใหม่",
    pinchanged: "PIN ของบอร์ดเปลี่ยนแล้ว · พิมพ์รหัสหรือเบอร์มือถือ และ PIN ใหม่จากวิศวกร",
    netErr: "เชื่อมต่อไม่ได้ · ลองอีกครั้ง",
    permanent: "ประจำ", oncall: "ออนคอล",
    today: "วันนี้", tonight: "คืนนี้", tomorrow: "พรุ่งนี้",
    day: "กะกลางวัน", night: "กะกลางคืน",
    openMap: "เปิดแผนที่", callEng: "โทรหาวิศวกร", start: "เริ่ม", end: "เลิก", where: "สถานที่", when: "เวลา",
    customer: "ลูกค้า", number: "หมายเลขมิชชั่น", ppe: "PPE", ppeRemind: "อย่าลืม PPE", remark: "หมายเหตุ", leader: "หัวหน้าทีม", crew: "ทีมงาน", engineer: "วิศวกร",
    people: (n) => n + " คน",
    sent: (t) => "ส่งให้ทีมงาน " + t, sentAgain: (t) => "ส่งใหม่ " + t, notMe: "นี่ไม่ใช่ฉัน",
    notSent: "แผนพรุ่งนี้ยังไม่ได้ส่ง", notSentNext: (d) => "แผนวัน" + d + " ยังไม่ได้ส่ง", notSentSub: (t) => "ปกติภายใน " + t, checkAgain: "ตรวจอีกครั้ง",
    nothingSent: "ยังไม่มีแผนที่ส่ง", nothingSentSub: "วิศวกรจะส่งแผนเมื่อพร้อม · เปิดลิงก์นี้อีกครั้งภายหลัง",
    changed: (t) => "มิชชั่นของคุณเปลี่ยนเมื่อ " + t, was: (s) => "เดิม " + s, now: (s) => "ตอนนี้ " + s, gotIt: "รับทราบ",
    confirmed: (t) => "คุณรับทราบการเปลี่ยนแปลงเมื่อ " + t, wasTag: "เดิม", nowTag: "ใหม่", newMark: "ใหม่", timeMark: "เวลาใหม่", what: "งาน", detailsChanged: "รายละเอียดเปลี่ยน · ดูการ์ดด้านล่าง", updated: (t) => "อัปเดต " + t,
    offline: "ไม่มีสัญญาณ", saved: (t) => "บันทึกไว้ " + t + " · อาจมีการเปลี่ยนแปลง", refresh: "รีเฟรช",
    leave: { annual: "ลาพักร้อน", sick: "ลาป่วย", business: "ลากิจ", unpaid: "ลาไม่รับค่าจ้าง", exchange: "สลับวันหยุด" },
    leaveSub: "วันทำงานถัดไปจะแสดงเมื่อส่งแผนแล้ว",
    standby: "สแตนด์บาย", standbySub: "ยังไม่มีมิชชั่น · เปิดโทรศัพท์ไว้ วิศวกรอาจโทรหา",
    dayOff: "วันหยุด", dayOffSub: "วันนั้นคุณไม่มีงาน",
    revised: "กำลังแก้ไขแผน", revisedSub: "ตรวจอีกครั้งภายหลัง · วิศวกรจะแจ้งในกลุ่ม",
    notMeTitle: (n) => "โทรศัพท์นี้ตั้งไว้ให้ " + n, notMeBody: "หนึ่งเครื่องเปิดได้หนึ่งคน ถ้านี่ไม่ใช่โทรศัพท์ของคุณ ให้วิศวกรล้างการตั้งค่าโทรศัพท์นี้ แล้วเข้าสู่ระบบด้วยรหัสของคุณ",
    back: "กลับ", newPhone: (n, p) => "ติดต่อ " + n + (p ? " " + p : ""),
    am: "ช่วงเช้า", pm: "ช่วงบ่าย", splitDay: "แบ่งครึ่งวัน", moveTo: (h) => "ช่วงบ่ายย้ายไป " + h, lunch: (a, b) => "พักเที่ยง " + a + "–" + b, free: "ว่าง · วิศวกรอาจโทรหา",
    mustRead: "สำคัญ", noteTo: { people: "ถึงคุณ", leave: "ผู้ที่ลา", standby: "สแตนด์บาย", oncall: "พนักงานออนคอล", permanent: "พนักงานประจำ", position: "ตามตำแหน่ง" },
    noteCrew: (n) => "ทีม " + n, noteEng: (n) => "ทีมของ " + n, noteBoard: (n) => "ทุกคนใน " + n, noteArea: (n) => "พื้นที่ " + n,
    moreNotes: (n) => "โน้ตอีก " + n + " รายการ", edited: (t) => "แก้ไข " + t, noteOk: (t) => "รับทราบแล้ว " + t, noteCall: (n) => "โทร " + n, noteDays: (a, b) => a + " – " + b,
    dow: ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"],
    mon: ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."],
  };
  const EN = {
    title: "My mission", loading: "Loading…", install: "Add to your home screen (guide in Thai)",
    signTitle: "See your mission", idLabel: "TRIGO ID or mobile number", idHint: "e.g. T1047 or 086 551 2390",
    recogId: (id) => "TRIGO ID " + id, recogPhone: "Mobile number", recogNo: "Type your TRIGO ID (T and digits) or your mobile number",
    pinLabel: "Board PIN (4 digits)", show: "Show PIN", hide: "Hide PIN", signBtn: "Show my mission", signing: "Checking…",
    signNote: "Get the PIN from your engineer. You type it once; after that this phone opens your mission straight away, and only yours. Always open the link from the pinned message in the group.",
    nomatch: (n) => "Those details don't match. Check your ID or mobile number and the board PIN." + (n > 0 ? " " + n + (n === 1 ? " try" : " tries") + " left." : ""),
    locked: (t) => "Too many tries. Locked until " + t + ". Ask your engineer for the current PIN.",
    off: "Not in use for your board yet. Your engineer will share the plan as before.",
    taken: (n) => "This phone is set up for " + n, takenWhy: "Each phone opens one person. Ask your engineer to clear it, then sign in.",
    pinchanged: "The board PIN has changed. Type your ID or mobile number and the new PIN from your engineer.",
    netErr: "Couldn't connect. Try again.",
    permanent: "Permanent", oncall: "On-call",
    today: "Today", tonight: "Tonight", tomorrow: "Tomorrow",
    day: "Day", night: "Night",
    openMap: "Open map", callEng: "Call engineer", start: "Start", end: "End", where: "Where", when: "Time",
    customer: "Customer", number: "Mission no.", ppe: "PPE", ppeRemind: "Don't forget PPE", remark: "Remark", leader: "Leader", crew: "Crew", engineer: "Engineer",
    people: (n) => n + (n === 1 ? " person" : " people"),
    sent: (t) => "Sent to crew " + t, sentAgain: (t) => "Sent again " + t, notMe: "This isn't me",
    notSent: "Tomorrow's plan isn't sent yet", notSentNext: (d) => d + " plan isn't sent yet", notSentSub: (t) => "Usually by " + t + ".", checkAgain: "Check again",
    nothingSent: "No plan has been sent yet", nothingSentSub: "Your engineer sends it when it's ready. Open this link again later.",
    changed: (t) => "Your mission changed at " + t, was: (s) => "Was " + s + ".", now: (s) => "Now " + s + ".", gotIt: "Got it",
    confirmed: (t) => "You confirmed the change at " + t, wasTag: "Was", nowTag: "Now", newMark: "New", timeMark: "New time", what: "Plan", detailsChanged: "Details changed. See the card below.", updated: (t) => "Updated " + t,
    offline: "No signal", saved: (t) => "Saved " + t + ". It may have changed since.", refresh: "Refresh",
    leave: { annual: "Annual Leave", sick: "Sick Leave", business: "Business Leave", unpaid: "Unpaid Leave", exchange: "Exchange Working Day" },
    leaveSub: "Your next working day after that shows once it's sent.",
    standby: "Standby", standbySub: "No mission yet. Keep your phone on; your engineer may call.",
    dayOff: "Day off", dayOffSub: "You're not working that day.",
    revised: "Plan being revised", revisedSub: "Check again later. Your engineer will tell the group.",
    notMeTitle: (n) => "This phone is set up for " + n, notMeBody: "Each phone opens one person. If this isn't your phone, ask your engineer to clear it, then sign in with your own ID.",
    back: "Back", newPhone: (n, p) => "Contact " + n + (p ? " " + p : ""),
    am: "Morning", pm: "Afternoon", splitDay: "Split day", moveTo: (h) => "Afternoon: move to " + h, lunch: (a, b) => "Lunch " + a + "–" + b, free: "Free · your engineer may call",
    mustRead: "Must read", noteTo: { people: "To you", leave: "On leave", standby: "Standby", oncall: "On-call staff", permanent: "Permanent staff", position: "By position" },
    noteCrew: (n) => "Crew of " + n, noteEng: (n) => "Crews of " + n, noteBoard: (n) => "Everyone on " + n, noteArea: (n) => "Area " + n,
    moreNotes: (n) => n + (n === 1 ? " more note" : " more notes"), edited: (t) => "Edited " + t, noteOk: (t) => "Got it at " + t, noteCall: (n) => "Call " + n, noteDays: (a, b) => a + " – " + b,
    dow: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    mon: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  };

  /* ---------- pure helpers (tested) ---------- */
  const pad = (n) => String(n).padStart(2, "0");
  const isoOf = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n); return isoOf(d); };
  /* "t-1047" -> {kind:"id", value:"T1047"}; "086-551-2390" / "+66 86 551 2390" -> {kind:"phone"}; else null */
  function normId(raw) {
    const s = String(raw || "").toUpperCase().replace(/[\s\-.()]/g, "");
    if (/^T\d{1,6}$/.test(s)) return { kind: "id", value: s };
    if (/^\d{1,6}$/.test(s)) return { kind: "id", value: "T" + s };
    if (/^\+?66\d{8,9}$/.test(s)) return { kind: "phone", value: "0" + s.replace(/^\+?66/, "") };
    if (/^0\d{8,9}$/.test(s)) return { kind: "phone", value: s };
    return null;
  }
  /* when a card's shift ends: a day shift at its end time, a night shift (end before start) the
     next morning; leave, Standby and a withdrawn day at the end of their date */
  /* a split day (migration-2026-12-13) is timed by its parts on a mission: the first start, the last end */
  function timed(card) {
    if (!card || card.kind !== "split") return card;
    const ms = (card.parts || []).filter((p) => p.kind === "mission" && p.start);
    return ms.length ? { kind: "mission", shift: "day", start: ms[0].start, end: ms[ms.length - 1].end } : card;
  }
  function cardEnd(c) {
    const card = timed(c.card);
    if (!card || card.kind !== "mission" || !card.end) return new Date(addDays(c.date, 1) + "T00:00:00");
    const endDay = card.start && card.end <= card.start ? addDays(c.date, 1) : c.date;
    return new Date(endDay + "T" + card.end + ":00");
  }
  function cardStart(c) {
    const card = timed(c.card);
    return new Date(c.date + "T" + (card && card.kind === "mission" && card.start ? card.start : "00:00") + ":00");
  }
  /* the cards still to come or still running, first to start first. A day off on a holiday (kind 'off',
     migration-2026-12-18) shows only when it is a change, for someone taken off that day's plan */
  function cardsToShow(cards, now) {
    return (cards || []).filter((c) => cardEnd(c) > now && !(c.card && c.card.kind === "off" && !c.change))
      .sort((a, b) => cardStart(a) - cardStart(b));
  }
  /* "Today" / "Tonight" / "Tomorrow" / "Mon 7 Dec" */
  function dayWord(c, now, L) {
    const today = isoOf(now);
    const night = c.card && c.card.kind === "mission" && c.card.shift === "night";
    if (c.date === today) return night ? L.tonight : L.today;
    if (c.date === addDays(today, 1)) return L.tomorrow;
    return shortDate(c.date, L);
  }
  /* "Tomorrow's plan isn't sent yet", or, when the next working day is later (a Friday evening), "Mon 14 Dec plan isn't sent yet" */
  function notSentWord(d, now, L) {
    const next = d.next_day;
    if (!next || next === addDays(isoOf(now), 1)) return L.notSent;
    return L.notSentNext(shortDate(next, L));
  }
  function shortDate(iso, L) {
    const d = new Date(iso + "T00:00:00");
    return L.dow[d.getDay()] + " " + d.getDate() + " " + L.mon[d.getMonth()];
  }
  function hm(ts) { const d = new Date(ts); return isNaN(d) ? "" : pad(d.getHours()) + ":" + pad(d.getMinutes()); }

  /* crew notes (migration-2026-12-14): the notes that reach the person on a day, must-read ones first */
  function notesForDay(notes, date) {
    return (notes || []).filter((n) => (n.days || []).includes(date))
      .sort((a, b) => (a.must_read !== b.must_read ? (a.must_read ? -1 : 1) : String(b.created_at).localeCompare(String(a.created_at))));
  }
  /* the notes for none of the days a card is shown for (a day not sent yet): shown on their own */
  function looseNotes(notes, dates) {
    const shown = new Set(dates || []);
    return (notes || []).filter((n) => !(n.days || []).some((d) => shown.has(d)));
  }
  /* a note's text, escaped, with its web addresses made into links (nothing else is markup) */
  function linkify(text) {
    const e = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    return String(text == null ? "" : text).split(/(https?:\/\/[^\s<>"']+)/g).map((part, i) => {
      if (i % 2 === 0) return e(part);
      const tail = (part.match(/[.,;:!?)]+$/) || [""])[0];
      const url = part.slice(0, part.length - tail.length);
      return `<a href="${e(url)}" target="_blank" rel="noopener">${e(url)}</a>${e(tail)}`;
    }).join("");
  }

  const api = { normId, cardsToShow, notSentWord, cardEnd, dayWord, shortDate, timed, notesForDay, looseNotes, linkify, TH, EN };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.CrewPage = api;

  /* ---------- the page ---------- */
  /* the demo keeps its own keys, so opening crew.html?demo never signs the real page out on that phone;
     and its sign-in is per tab, so two tabs can be two people (the language is kept for every tab) */
  const DEMO = /(^|[?&])demo(=|&|$)/.test(location.search);
  const PFX = DEMO ? "crewdemo." : "crew.";
  const box = (k) => { try { return DEMO && k !== "lang" ? sessionStorage : localStorage; } catch (e) { return null; } };
  const store = {
    get(k) { try { return box(k).getItem(PFX + k); } catch (e) { return null; } },
    set(k, v) { try { if (v == null) box(k).removeItem(PFX + k); else box(k).setItem(PFX + k, v); } catch (e) { /* private window: works without */ } },
  };
  let LANG = store.get("lang") === "en" ? "en" : "th";
  let L = LANG === "en" ? EN : TH;
  const main = document.getElementById("cr-main");
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nm = (p) => (p ? (LANG === "en" ? p.en || p.th : p.th || p.en) : "");
  const P = {
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
    crown: '<path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z"/>',
    map: '<path d="M12 21s6.5-5.8 6.5-11.2a6.5 6.5 0 0 0-13 0C5.5 15.2 12 21 12 21z"/><circle cx="12" cy="9.8" r="2.4"/>',
    phone: '<path d="M5 3.5h3.5l1.8 4.6-2.3 1.4a11 11 0 0 0 6.5 6.5l1.4-2.3 4.6 1.8V19a2 2 0 0 1-2 2A16.5 16.5 0 0 1 3 5.5a2 2 0 0 1 2-2z"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v5h-5"/>',
    eye: '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>',
    eyeoff: '<path d="M3 3l18 18M10.6 5.6A10 10 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a17 17 0 0 1-3.3 4M6.4 6.9C3.6 8.7 2 12 2 12s3.6 6.5 10 6.5a9.6 9.6 0 0 0 4.2-1"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
    shield: '<path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4M9.5 13.5l5 5M14.5 13.5l-5 5"/>',
    edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    nosignal: '<path d="M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 12.6a10 10 0 0 1 4.2-2.3M19 12.6a10 10 0 0 0-2.7-1.8M2 9a15 15 0 0 1 4.4-2.8M22 9a15 15 0 0 0-11.3-3.9"/><circle cx="12" cy="20" r=".8" fill="currentColor"/>',
  };
  const ic = (n) => `<span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${P[n]}</svg></span>`;

  const cfg = root.SUPABASE_CONFIG || {};
  let sb = null;
  try { sb = root.supabase && cfg.url ? root.supabase.createClient(cfg.url, cfg.anonKey, { auth: { persistSession: false, autoRefreshToken: false } }) : null; } catch (e) { sb = null; }
  const rpc = async (fn, args) => {
    if (!sb) throw new Error("no connection");
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw error;
    return data;
  };
  let device = store.get("device");
  if (!device) { device = Math.random().toString(36).slice(2) + Date.now().toString(36); store.set("device", device); }

  const state = { view: "loading", data: null, savedAt: null, offline: false, pick: null, err: "", taken: null, busy: false, showPin: false, ident: "", pin: "" };

  function setLang(l) {
    LANG = l; L = l === "en" ? EN : TH; store.set("lang", l);
    document.documentElement.lang = l;
    document.title = L.title + " · TRIGO";
    document.getElementById("cr-title").textContent = L.title;
    document.getElementById("cr-lang-th").setAttribute("aria-pressed", String(l === "th"));
    document.getElementById("cr-lang-en").setAttribute("aria-pressed", String(l === "en"));
    render();
  }

  /* ---------- loading the cards ---------- */
  async function load() {
    const token = store.get("token");
    if (!token) { state.view = "signin"; render(); return; }
    try {
      const res = await rpc("crew_cards_for", { p_token: token });
      if (res && res.error) {
        if (res.error === "off") { state.view = "signin"; state.err = L.off; }
        else { store.set("token", null); store.set("cache", null); state.view = "signin"; state.err = res.error === "pinchanged" ? L.pinchanged : ""; }
        render(); return;
      }
      // crew notes (migration-2026-12-14): read beside the cards; a database without them, or no signal, shows none
      try { const nr = await rpc("crew_notes_for", { p_token: token }); res.notes = nr && Array.isArray(nr.notes) ? nr.notes : []; }
      catch (x) { res.notes = []; }
      state.data = res; state.offline = false; state.savedAt = new Date().toISOString();
      store.set("cache", JSON.stringify({ at: state.savedAt, data: res }));
      state.view = "cards";
    } catch (e) {
      const cache = (() => { try { return JSON.parse(store.get("cache") || "null"); } catch (x) { return null; } })();
      if (cache && cache.data) { state.data = cache.data; state.savedAt = cache.at; state.offline = true; state.view = "cards"; }
      else { state.view = "signin"; state.err = L.netErr; }
    }
    render();
  }

  async function signIn(ev) {
    ev.preventDefault();
    const id = normId(state.ident);
    if (!id) { state.err = L.recogNo; render(); return; }
    if (!/^\d{4}$/.test(state.pin)) { state.err = L.nomatch(0); render(); return; }
    state.busy = true; state.err = ""; render();
    try {
      const res = await rpc("crew_sign_in", { p_ident: state.ident, p_pin: state.pin, p_device: device, p_token: store.get("token") || null });
      state.busy = false;
      if (res && res.token) { store.set("token", res.token); state.pin = ""; state.ident = ""; await load(); return; }
      const e = (res && res.error) || "nomatch";
      if (e === "locked") state.err = L.locked(hm(res.until));
      else if (e === "off") state.err = L.off;
      else if (e === "taken") { state.taken = res; state.view = "notme"; }
      else state.err = L.nomatch(res && res.left != null ? res.left : 0);
    } catch (x) { state.busy = false; state.err = L.netErr; }
    render();
  }

  async function confirmChange(sendId) {
    try {
      const res = await rpc("crew_confirm", { p_token: store.get("token"), p_send_id: sendId });
      if (res && res.ok) {
        const c = state.data.cards.find((x) => x.send_id === sendId);
        if (c) c.confirmed_at = res.at;
        store.set("cache", JSON.stringify({ at: state.savedAt, data: state.data }));
      }
    } catch (e) { /* no signal: the button stays, try again later */ }
    render();
  }

  async function confirmNote(id) {
    try {
      const res = await rpc("crew_note_confirm", { p_token: store.get("token"), p_note: id });
      if (res && res.ok) {
        const n = (state.data.notes || []).find((x) => x.id === id);
        if (n) n.confirmed_at = res.at;
        store.set("cache", JSON.stringify({ at: state.savedAt, data: state.data }));
      }
    } catch (e) { /* no signal: the button stays, try again later */ }
    render();
  }

  /* ---------- drawing ---------- */
  function signinHtml() {
    const id = normId(state.ident);
    const recog = !state.ident ? `<span class="cr-recog no">${esc(L.idHint)}</span>`
      : id ? `<span class="cr-recog">${ic("check")}${esc(id.kind === "id" ? L.recogId(id.value) : L.recogPhone)}</span>`
      : `<span class="cr-recog no">${esc(L.recogNo)}</span>`;
    return `<form class="cr-main" id="cr-form" style="padding:0" novalidate>
      <h1 class="cr-h1">${esc(L.signTitle)}</h1>
      ${demoHint()}
      <div class="cr-field"><label for="cr-id">${esc(L.idLabel)}</label>
        <input class="cr-input" id="cr-id" name="id" autocomplete="username" autocapitalize="characters" spellcheck="false" value="${esc(state.ident)}">${recog}</div>
      <div class="cr-field"><label for="cr-pin">${esc(L.pinLabel)}</label>
        <div class="cr-pinwrap"><input class="cr-input" id="cr-pin" name="pin" type="${state.showPin ? "text" : "password"}" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" value="${esc(state.pin)}">
        <button type="button" class="cr-eye" id="cr-eye" aria-label="${esc(state.showPin ? L.hide : L.show)}" aria-pressed="${state.showPin}">${ic(state.showPin ? "eyeoff" : "eye")}</button></div></div>
      ${state.err ? `<p class="cr-err" role="alert">${esc(state.err)}</p>` : ""}
      <button type="submit" class="cr-btn" ${state.busy ? "disabled" : ""}>${esc(state.busy ? L.signing : L.signBtn)}</button>
      <p class="cr-note">${esc(L.signNote)}</p>
    </form>`;
  }
  /* the demo's list of sample people to sign in as, and on the card a way back to it (demo/crew-demo.js) */
  function demoHint() { const d = root.__crewDemo; return d ? d.panel(LANG, L) : ""; }
  function demoBar() { const d = root.__crewDemo; return d ? d.bar(LANG, state.data && state.data.person) : ""; }
  function signOut() {
    store.set("token", null); store.set("cache", null);
    state.data = null; state.view = "signin"; state.err = ""; state.taken = null; state.pick = null;
    render();
  }
  function signInAs(ident, pin) {
    signOut();
    state.ident = ident; state.pin = pin;
    return signIn({ preventDefault() {} });
  }
  function notMeHtml() {
    const t = state.taken || {};
    const name = LANG === "en" ? t.name_en || t.name_th : t.name_th;
    const eng = t.engineer;
    return `<div class="cr-banner bad"><b>${esc(L.notMeTitle(name || ""))}</b><span>${esc(L.notMeBody)}</span>
      ${eng && eng.phone ? `<a class="cr-btn sec" href="tel:${esc(String(eng.phone).replace(/[^\d+]/g, ""))}">${ic("phone")}${esc(L.newPhone(eng.name || "", eng.phone))}</a>` : ""}</div>
      <button type="button" class="cr-btn sec" id="cr-back">${esc(L.back)}</button>`;
  }
  function whoHtml(d) {
    const p = d.person || {};
    const oc = p.contract === "oncall";
    const name = LANG === "en" ? p.name_en || p.name_th : p.name_th;
    const ini = (String(name || "").replace(/^[เแโใไ]/, "").charAt(0) || "?").toUpperCase();
    return `<div class="cr-who"><span class="cr-av" aria-hidden="true">${esc(ini)}</span><span class="cr-who-t"><b>${esc(name)}</b>
      <span class="cr-who-s">${p.trigo_id ? `<span>${esc(p.trigo_id)}</span>` : ""}<span class="cr-pill${oc ? " oc" : ""}">${esc(oc ? L.oncall : L.permanent)}</span>${d.board ? `<span>${esc(d.board)}</span>` : ""}</span></span></div>`;
  }
  /* what a major change changed, as old -> new rows: the place, the time, or leave / Standby <-> a mission
     (was holds kind, zone, host, number, shift, start, end; a PPE or leader change has no row) */
  function changeRows(w, card) {
    if (!w || !card) return [];
    const isM = (x) => x.kind === "mission";
    const one = (x) => (isM(x) ? x.host : x.kind === "leave" ? L.leave[x.zone] || x.zone : x.kind === "off" ? L.dayOff : L.standby);
    const state = (x) => (x.kind === "split" ? (x.parts || []).map((p) => L[p.part] + " " + one(p)).join(" · ") : one(x));
    // a split day: the rows of each half that changed, named by its half (key "am:place", "pm:time" mark that part)
    if (w.kind === "split" && card.kind === "split") {
      const out = [];
      for (const p of card.parts || []) {
        const wp = (w.parts || []).find((x) => x.part === p.part) || { kind: "none" };
        for (const r of changeRows(wp, p)) out.push({ ...r, key: p.part + ":" + r.key, k: L[p.part] + " · " + r.k });
      }
      return out;
    }
    if (w.kind === "split" || card.kind === "split") return state(w) === state(card) ? [] : [{ key: "place", k: L.what, was: state(w), now: state(card) }];
    if (!isM(w) || !isM(card)) return state(w) === state(card) ? [] : [{ key: "place", k: L.what, was: state(w), now: state(card) }];
    const rows = [];
    if (w.host !== card.host || (w.number || null) !== (card.number || null))
      rows.push({ key: "place", k: L.where, was: w.host || "—", wasSub: w.number || "", now: card.host || "—", nowSub: card.number || "" });
    if (w.start !== card.start || w.end !== card.end || (w.shift || "day") !== (card.shift || "day")) {
      const t = (x) => (x.shift === "night" ? L.night : L.day) + " · " + (x.start || "") + "–" + (x.end || "");
      rows.push({ key: "time", k: L.when, was: t(w), now: t(card) });
    }
    return rows;
  }
  function diffHtml(rows) {
    if (!rows.length) return `<span>${esc(L.detailsChanged)}</span>`;
    return `<div class="cr-diff">${rows.map((r) => `<div class="cr-diff-row"><small>${esc(r.k)}</small>
      <div class="was"><i>${esc(L.wasTag)}</i><s>${esc(r.was)}${r.wasSub ? ` <span>${esc(r.wasSub)}</span>` : ""}</s></div>
      <div class="arr" aria-hidden="true">${ic("down")}</div>
      <div class="now"><i>${esc(L.nowTag)}</i><b>${esc(r.now)}${r.nowSub ? ` <span>${esc(r.nowSub)}</span>` : ""}</b></div></div>`).join("")}</div>`;
  }
  function mapUrl(card) {
    if (card.map_url && /^https?:\/\//i.test(card.map_url)) return card.map_url;
    return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent([card.host, card.location].filter(Boolean).join(" "));
  }
  function cardHtml(c, now) {
    const card = c.card;
    const sentWord = c.seq > 1 ? L.sentAgain(hm(c.sent_at)) : L.sent(hm(c.sent_at));
    const foot = `<div class="cr-foot"><span>${esc(sentWord)}</span><button type="button" class="cr-link" id="cr-notme">${esc(L.notMe)}</button></div>`;
    let top = "";
    const rows = c.change === "major" ? changeRows(c.was, card) : [];
    // the parts of the ticket to mark: amber until Got it, a quiet mark after
    const mark = (key) => (rows.some((r) => r.key === key) ? (c.confirmed_at ? " cr-chg seen" : " cr-chg") : "");
    const badge = (key, word) => (mark(key) ? `<span class="cr-new${c.confirmed_at ? " seen" : ""}">${esc(word)}</span>` : "");
    if (c.change === "major" && !c.confirmed_at) {
      top = `<div class="cr-banner chg"><b class="cr-chg-h"><span class="cr-chg-ic" aria-hidden="true">!</span>${esc(L.changed(hm(c.changed_at || c.sent_at)))}</b>${diffHtml(rows)}
        <button type="button" class="cr-btn navy" data-confirm="${esc(c.send_id)}">${ic("check")}${esc(L.gotIt)}</button></div>`;
    } else if (c.change === "major") {
      top = `<div class="cr-banner done"><b>${ic("check")} ${esc(L.confirmed(hm(c.confirmed_at)))}</b>${diffHtml(rows)}</div>`;
    } else if (c.change === "minor") {
      top = `<div class="cr-banner info"><b>${esc(L.updated(hm(c.sent_at)))}</b></div>`;
    }
    // leave, Standby and a withdrawn day: the same ticket top (the day and the date), tinted by kind,
    // then what it means in large type
    const plain = (kind, icon, title, note) => {
      const word = dayWord(c, now, L), date = shortDate(c.date, L);
      return `<div class="cr-card cr-k-${kind}">
        <div class="cr-top"><div class="cr-when"><span class="cr-wl">${word === date ? "" : `<b class="cr-dayword">${esc(word)}</b>`}</span>
          <span class="cr-date"><small>${esc(date.split(" ")[0])}</small><b>${esc(date.split(" ").slice(1).join(" "))}</b></span></div></div>
        <div class="cr-perf" aria-hidden="true"><i></i></div>
        <div class="cr-plain"><span class="cr-kic" aria-hidden="true">${ic(icon)}</span><span><span class="cr-big ${kind}">${esc(title)}</span><span class="cr-note">${esc(note)}</span></span></div>
      </div>${foot}`;
    };
    if (c.withdrawn) return plain("wait", "edit", L.revised, L.revisedSub);
    if (card.kind === "split") return top + splitHtml(c, now, rows, foot);
    if (card.kind === "leave") return top + plain("leave", "cal", L.leave[card.zone] || card.zone, L.leaveSub);
    if (card.kind === "off") return top + plain("off", "cal", L.dayOff, L.dayOffSub);
    if (card.kind !== "mission") return top + plain("sb", "phone", L.standby, L.standbySub);
    const night = card.shift === "night";
    const endDate = card.end && card.start && card.end <= card.start ? addDays(c.date, 1) : c.date;
    const eng = card.engineer || {};
    const tel = eng.phone ? "tel:" + String(eng.phone).replace(/[^\d+]/g, "") : "";
    const word = dayWord(c, now, L), date = shortDate(c.date, L);
    // the names when the card carries them (on-call cards leave them out unless Settings -> Crew link shows them), else the count
    const names = Array.isArray(card.crew) ? card.crew.map(nm).filter(Boolean) : null;
    const count = names && names.length ? names.length : card.crew_count || 0;
    const initial = (n) => (String(n).replace(/^[เแโใไ]/, "").charAt(0) || "?").toUpperCase();
    const crew = names && names.length
      ? `<details class="cr-team"><summary><span>${esc(L.crew)} · ${esc(L.people(count))}</span><span class="cr-faces" aria-hidden="true">${names.slice(0, 4).map((n) => `<i>${esc(initial(n))}</i>`).join("")}</span>${ic("chev")}</summary>
          <span class="cr-crew">${names.map((n) => `<span><i aria-hidden="true">${esc(initial(n))}</i>${esc(n)}</span>`).join("")}</span></details>`
      : `<div class="cr-row"><dt>${esc(L.crew)}</dt><dd>${count ? esc(L.people(count)) : "—"}</dd></div>`;
    // customer and mission number share a row; either one alone takes the whole row
    const pair = [card.customer ? ["", L.customer, card.customer] : null, card.number ? ["cr-no", L.number, card.number] : null].filter(Boolean);
    const cell = (x) => `<div class="cr-cell ${x[0]}"><dt>${esc(x[1])}</dt><dd>${esc(x[2])}</dd></div>`;
    const sub = (d) => (night ? `<em>${esc(shortDate(d, L).split(" ")[0])}</em>` : "");
    return top + `<article class="cr-card${night ? " night" : ""}">
      <div class="cr-top">
        <div class="cr-when"><span class="cr-wl">${word === date ? "" : `<b class="cr-dayword">${esc(word)}</b>`}<span class="cr-tags">${badge("time", L.timeMark)}<span class="cr-chip ${night ? "night" : "day"}">${ic(night ? "moon" : "sun")}${esc(night ? L.night : L.day)}</span></span></span>
          <span class="cr-date"><small>${esc(date.split(" ")[0])}</small><b>${esc(date.split(" ").slice(1).join(" "))}</b></span></div>
        <div class="cr-time${mark("time")}">
          <div><small>${esc(L.start)}</small><b>${esc(card.start)}</b>${sub(c.date)}</div>
          <span class="cr-arrow">${ic("arrow")}</span>
          <div class="to"><small>${esc(L.end)}</small><b>${esc(card.end)}</b>${sub(endDate)}</div>
        </div>
      </div>
      <div class="cr-perf" aria-hidden="true"><i></i></div>
      <div class="cr-where${mark("place")}"><small>${esc(L.where)}${badge("place", L.newMark)}</small><div class="cr-host">${esc(card.host)}</div>${card.location ? `<div class="cr-loc">${esc(card.location)}</div>` : ""}</div>
      ${card.ppe ? `<div class="cr-ppe">${ic("shield")}<span><small>${esc(L.ppeRemind)}</small><b>${esc(String(card.ppe).split(/\s*[,،、]\s*/).filter(Boolean).join(" · "))}</b></span></div>` : ""}
      <dl class="cr-rows">
        ${pair.length ? `<div class="cr-pair${pair.length === 1 ? " one" : ""}">${pair.map(cell).join("")}</div>` : ""}
        ${card.remark ? `<div class="cr-row"><dt>${esc(L.remark)}</dt><dd>${esc(card.remark)}</dd></div>` : ""}
        ${card.leader ? `<div class="cr-row"><dt>${esc(L.leader)}</dt><dd>${ic("crown")} ${esc(nm(card.leader))}</dd></div>` : ""}
        ${eng.name && !tel ? `<div class="cr-row"><dt>${esc(L.engineer)}</dt><dd>${esc(eng.name)}</dd></div>` : ""}
        ${crew}
      </dl>
    </article>${foot}
    <div class="cr-dock${tel ? "" : " one"}">
      ${tel ? `<a class="cr-btn call" href="${esc(tel)}" aria-label="${esc(L.callEng + " " + (eng.name || "") + " " + eng.phone)}"><span class="nm">${ic("phone")}<b>${esc(eng.name || L.callEng)}</b></span><small>${esc(eng.phone)}</small></a>` : ""}
      <a class="cr-btn map" href="${esc(mapUrl(card))}" target="_blank" rel="noopener">${ic("map")}${esc(L.openMap)}</a>
    </div>`;
  }
  /* A split day (design/split-day-options.html, phone P1): one ticket, the morning then the afternoon, each with its
     hours, where, and (on a mission) the engineer's call and the map; between them the move to the afternoon's place.
     A part that changed (a major change) is marked like the rest of the ticket. */
  function splitHtml(c, now, rows, foot) {
    const card = c.card;
    const parts = card.parts || [];
    const t = timed(card);
    const word = dayWord(c, now, L), date = shortDate(c.date, L);
    const changed = (part) => rows.some((r) => r.key.startsWith(part + ":")) || rows.some((r) => !r.key.includes(":"));
    const partHtml = (p) => {
      const mk = changed(p.part) ? (c.confirmed_at ? " cr-chg seen" : " cr-chg") : "";
      const tag = `<span class="cr-part-tag ${p.part}">${esc(L[p.part])}</span>`;
      if (p.kind === "leave") {
        return `<section class="cr-part cr-part-${p.part} leave${mk}">${tag}<div class="cr-part-big leave">${ic("cal")}${esc(L.leave[p.zone] || p.zone)}</div></section>`;
      }
      if (p.kind !== "mission") {
        return `<section class="cr-part cr-part-${p.part} sb${mk}">${tag}<div class="cr-part-big sb">${ic("phone")}${esc(L.standby)}</div><span class="cr-note">${esc(L.free)}</span></section>`;
      }
      const eng = p.engineer || {};
      const tel = eng.phone ? "tel:" + String(eng.phone).replace(/[^\d+]/g, "") : "";
      const names = Array.isArray(p.crew) ? p.crew.map(nm).filter(Boolean) : null;
      const count = names && names.length ? names.length : p.crew_count || 0;
      const facts = [p.number ? `<span class="cr-no">${esc(p.number)}</span>` : "", p.customer ? `<span>${esc(p.customer)}</span>` : "",
        count && !(names && names.length) ? `<span>${esc(L.crew)} ${esc(L.people(count))}</span>` : "", p.leader ? `<span>${ic("crown")} ${esc(nm(p.leader))}</span>` : ""].filter(Boolean);
      return `<section class="cr-part cr-part-${p.part}${mk}">
        <div class="cr-part-head">${tag}<span class="cr-part-time">${esc(p.start)}–${esc(p.end)}</span></div>
        <div class="cr-host">${esc(p.host)}</div>${p.location ? `<div class="cr-loc">${esc(p.location)}</div>` : ""}
        ${facts.length ? `<div class="cr-part-facts">${facts.join("")}</div>` : ""}
        ${p.ppe ? `<div class="cr-ppe">${ic("shield")}<span><small>${esc(L.ppeRemind)}</small><b>${esc(String(p.ppe).split(/\s*[,،、]\s*/).filter(Boolean).join(" · "))}</b></span></div>` : ""}
        ${p.remark ? `<div class="cr-part-remark"><small>${esc(L.remark)}</small> ${esc(p.remark)}</div>` : ""}
        ${names && names.length ? `<details class="cr-team"><summary><span>${esc(L.crew)} · ${esc(L.people(count))}</span>${ic("chev")}</summary><span class="cr-crew">${names.map((n) => `<span>${esc(n)}</span>`).join("")}</span></details>` : ""}
        <div class="cr-part-acts">
          ${tel ? `<a class="cr-btn call sm" href="${esc(tel)}" aria-label="${esc(L.callEng + " " + (eng.name || "") + " " + eng.phone)}">${ic("phone")}<b>${esc(eng.name || L.callEng)}</b></a>` : eng.name ? `<span class="cr-part-eng">${esc(L.engineer)} ${esc(eng.name)}</span>` : ""}
          <a class="cr-btn map sm" href="${esc(mapUrl(p))}" target="_blank" rel="noopener">${ic("map")}${esc(L.openMap)}</a>
        </div>
      </section>`;
    };
    // the move between the halves: where the afternoon is, and the break between the morning's end and its start
    const [am, pm] = [parts.find((p) => p.part === "am"), parts.find((p) => p.part === "pm")];
    const move = pm && pm.kind === "mission" && (!am || am.kind !== "mission" || am.host !== pm.host)
      ? `<div class="cr-move" aria-hidden="false">${ic("down")}<span><b>${esc(L.moveTo(pm.host))}</b>${am && am.kind === "mission" && am.end && pm.start ? `<small>${esc(L.lunch(am.end, pm.start))}</small>` : ""}</span></div>`
      : `<div class="cr-perf" aria-hidden="true"><i></i></div>`;
    return `<article class="cr-card cr-split">
      <div class="cr-top">
        <div class="cr-when"><span class="cr-wl">${word === date ? "" : `<b class="cr-dayword">${esc(word)}</b>`}<span class="cr-tags"><span class="cr-chip split">${esc(L.splitDay)}</span></span></span>
          <span class="cr-date"><small>${esc(date.split(" ")[0])}</small><b>${esc(date.split(" ").slice(1).join(" "))}</b></span></div>
        ${t && t.kind === "mission" ? `<div class="cr-time"><div><small>${esc(L.start)}</small><b>${esc(t.start)}</b></div><span class="cr-arrow">${ic("arrow")}</span><div class="to"><small>${esc(L.end)}</small><b>${esc(t.end)}</b></div></div>` : ""}
      </div>
      <div class="cr-perf" aria-hidden="true"><i></i></div>
      ${am ? partHtml(am) : ""}
      ${move}
      ${pm ? partHtml(pm) : ""}
    </article>${foot}`;
  }
  /* a crew note: a yellow slip above the ticket; a must-read one has a red edge and Got it */
  function noteTo(n) {
    switch (n.audience) {
      case "people": return L.noteTo.people;
      case "mission": return L.noteCrew(n.mission_number || "");
      case "engineer": return L.noteEng(n.engineer || "");
      case "board": return L.noteBoard(n.board || "");
      case "area": return L.noteArea(n.area || "");
      case "contract": return n.value === "permanent" ? L.noteTo.permanent : L.noteTo.oncall;
      default: return L.noteTo[n.audience] || "";
    }
  }
  function noteHtml(n, withDays) {
    const a = n.author || {};
    const tel = a.phone ? "tel:" + String(a.phone).replace(/[^\d+]/g, "") : "";
    const days = n.days || [];
    const range = withDays && days.length ? (days.length === 1 ? shortDate(days[0], L) : L.noteDays(shortDate(days[0], L), shortDate(days[days.length - 1], L))) : "";
    return `<section class="cr-slip${n.must_read ? " must" : ""}${n.must_read && n.confirmed_at ? " done" : ""}" aria-label="${esc(n.must_read ? L.mustRead : noteTo(n))}">
      <div class="cr-note-h">${n.must_read ? `<span class="cr-note-flag">${esc(L.mustRead)}</span>` : ""}<b>${esc(a.name || "")}</b><span class="cr-note-to">${esc(noteTo(n))}</span>
        <span class="cr-note-t">${esc(n.edited_at ? L.edited(hm(n.edited_at)) : hm(n.created_at))}</span></div>
      <p class="cr-note-b">${linkify(n.body)}</p>
      ${range ? `<span class="cr-note-days">${ic("cal")}${esc(range)}</span>` : ""}
      ${n.must_read && !n.confirmed_at ? `<button type="button" class="cr-btn navy cr-note-ok" data-note-ok="${esc(n.id)}">${ic("check")}${esc(L.gotIt)}</button>` : ""}
      ${n.must_read && n.confirmed_at ? `<span class="cr-note-done">${ic("check")}${esc(L.noteOk(hm(n.confirmed_at)))}</span>` : ""}
      ${tel ? `<a class="cr-note-call" href="${esc(tel)}">${ic("phone")}${esc(L.noteCall(a.name || ""))}</a>` : ""}
    </section>`;
  }
  /* two slips at most above the ticket, so its time and place stay near the top; the rest fold under "2 more notes".
     A must-read note not yet confirmed always shows. */
  function notesHtml(list, withDays) {
    if (!list.length) return "";
    const order = list.slice().sort((a, b) => Number(!!b.must_read && !b.confirmed_at) - Number(!!a.must_read && !a.confirmed_at));
    const open = order.filter((n, i) => i < 2 || (n.must_read && !n.confirmed_at));
    const rest = order.filter((n) => !open.includes(n));
    return `<div class="cr-notes">${open.map((n) => noteHtml(n, withDays)).join("")}` +
      (rest.length ? `<details class="cr-more"><summary>${ic("chev")}${esc(L.moreNotes(rest.length))}</summary><div class="cr-notes">${rest.map((n) => noteHtml(n, withDays)).join("")}</div></details>` : "") + `</div>`;
  }

  function cardsHtml() {
    const d = state.data || {};
    const now = new Date();
    const show = cardsToShow(d.cards, now);
    const today = isoOf(now);
    let out = demoBar() + whoHtml(d);
    if (state.offline) {
      out += `<div class="cr-banner off"><div class="row"><b>${ic("nosignal")} ${esc(L.offline)}</b><button type="button" class="cr-link" data-refresh>${ic("refresh")}${esc(L.refresh)}</button></div><span>${esc(L.saved(hm(state.savedAt)))}</span></div>`;
    }
    const notes = d.notes || [];
    if (!show.length) {
      return out + notesHtml(looseNotes(notes, []), true) + `<div class="cr-banner info"><div class="row"><b>${esc(L.nothingSent)}</b><button type="button" class="cr-link" data-refresh>${ic("refresh")}${esc(L.checkAgain)}</button></div><span>${esc(L.nothingSentSub)}</span></div>`;
    }
    // a day still to come counts as sent even when its card is a day off the page leaves out (migration-2026-12-18);
    // the banner names the next working day of the person's board (next_day, migration-2026-12-19), and its reminder time
    if (!(d.cards || []).some((c) => c.date > today && !c.withdrawn)) {
      out += `<div class="cr-banner info"><div class="row"><b>${esc(notSentWord(d, now, L))}</b><button type="button" class="cr-link" data-refresh>${ic("refresh")}${esc(L.checkAgain)}</button></div><span>${esc(L.notSentSub(d.reminder || "17:00"))}</span></div>`;
    }
    // notes for a day that has no card yet (tomorrow, not sent): under the banner, with their days
    out += notesHtml(looseNotes(notes, show.map((c) => c.date)), true);
    const keyOf = (c) => c.date + "|" + c.send_id;
    let pick = show.find((c) => keyOf(c) === state.pick) || show[0];
    if (show.length > 1) {
      out += `<div class="cr-days" role="group">${show.map((c) => {
        const card = timed(c.card);
        const sub = card && card.kind === "mission" ? shortDate(c.date, L).split(" ")[0] + " " + card.start : shortDate(c.date, L);
        return `<button type="button" data-pick="${esc(keyOf(c))}" aria-pressed="${c === pick}">${esc(dayWord(c, now, L))}<small>${esc(sub)}</small></button>`;
      }).join("")}</div>`;
    }
    // the picked day's notes, above its ticket (P1)
    return out + notesHtml(notesForDay(notes, pick.date), false) + cardHtml(pick, now);
  }
  /* the quiet link to the Thai install guide (design/crew-install/); crew.css hides it once the page runs
     from the home-screen icon (display-mode: standalone, or iOS's navigator.standalone) */
  function installHtml() {
    return `<p class="cr-install"><a href="design/crew-install/" id="cr-install"><img src="icons/crew-favicon.svg" alt="">${esc(L.install)}</a></p>`;
  }
  function render() {
    if (state.view === "loading") { main.innerHTML = `<p class="cr-loading">${esc(L.loading)}</p>`; return; }
    main.innerHTML = (state.view === "signin" ? signinHtml() : state.view === "notme" ? notMeHtml() : cardsHtml()) + installHtml();
    main.classList.toggle("has-dock", !!main.querySelector(".cr-dock"));
    wire();
  }
  function wire() {
    const form = document.getElementById("cr-form");
    if (form) {
      form.onsubmit = signIn;
      const id = document.getElementById("cr-id"), pin = document.getElementById("cr-pin");
      id.oninput = () => {
        state.ident = id.value;
        const n = normId(id.value);
        const r = id.parentElement.querySelector(".cr-recog");
        if (r) r.outerHTML = !id.value ? `<span class="cr-recog no">${esc(L.idHint)}</span>` : n ? `<span class="cr-recog">${ic("check")}${esc(n.kind === "id" ? L.recogId(n.value) : L.recogPhone)}</span>` : `<span class="cr-recog no">${esc(L.recogNo)}</span>`;
      };
      pin.oninput = () => { state.pin = pin.value.replace(/\D/g, "").slice(0, 4); if (pin.value !== state.pin) pin.value = state.pin; };
      document.getElementById("cr-eye").onclick = () => { state.showPin = !state.showPin; render(); const p = document.getElementById("cr-pin"); if (p) p.focus(); };
    }
    for (const b of main.querySelectorAll("[data-refresh]")) b.onclick = () => { state.view = "loading"; render(); load(); };
    for (const b of main.querySelectorAll("[data-pick]")) b.onclick = () => { state.pick = b.dataset.pick; render(); };
    for (const b of main.querySelectorAll("[data-confirm]")) b.onclick = () => { b.disabled = true; confirmChange(b.dataset.confirm); };
    for (const b of main.querySelectorAll("[data-note-ok]")) b.onclick = () => { b.disabled = true; confirmNote(b.dataset.noteOk); };
    const notme = document.getElementById("cr-notme");
    if (notme) notme.onclick = () => {
      const p = (state.data && state.data.person) || {};
      const lastEng = ((state.data && state.data.cards) || []).map((c) => c.card && c.card.engineer).filter(Boolean).pop() || null;
      state.taken = { name_th: p.name_th, name_en: p.name_en, engineer: lastEng };
      state.view = "notme"; render();
    };
    if (root.__crewDemo) root.__crewDemo.wire(main, { signInAs, signOut });
    const back = document.getElementById("cr-back");
    if (back) back.onclick = () => { state.view = store.get("token") && state.data ? "cards" : "signin"; state.err = ""; render(); };
  }

  if (root.navigator && root.navigator.standalone) document.documentElement.classList.add("standalone");   // iOS home-screen app
  document.getElementById("cr-lang-th").onclick = () => setLang("th");
  document.getElementById("cr-lang-en").onclick = () => setLang("en");
  // back to the page after a while: the plan may have been sent or changed since
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && state.view === "cards") load(); });
  // the demo: the board demo in another tab sent or changed something
  root.__crewRefresh = () => { if (state.view === "cards") load(); else if (state.view === "signin" && !state.busy) render(); };
  setLang(LANG);
  load();
})(typeof window !== "undefined" ? window : globalThis);
