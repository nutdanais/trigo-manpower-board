/* The demo's one sample database, shared by every demo tab in this browser.

   The board's demo (/?demo) and the crew page's demo (crew.html?demo) both open it, so what a trainer
   changes and sends on the board is what the crew page shows, and a crew member opening the plan or
   pressing Got it shows on the board's Crew link steps. Loaded after fake-db.js and seed.js.

   How: the whole in-memory database is kept in this browser's localStorage (nothing leaves the
   browser). Every write is saved there; a tab that sees another tab's save (the storage event, or a
   changed revision when it next reads) takes the new tables in and tells its page which tables
   changed, the way Realtime tells a second user. So it behaves like several people on one database.

   It lasts for today and this app version: the sample data is worked out from today's date, so a new
   day (or a new release) starts again from the seed. Reload keeps it; Reset (or Sign out on the board)
   starts every demo tab again from the seed. If the browser will not keep it (a private window that
   refuses storage, or no room), each tab simply has its own database as before. */
(function (root) {
  "use strict";

  const KEY = "trigoDemo.db", REV = "trigoDemo.rev";
  const pad = (n) => String(n).padStart(2, "0");
  const today = () => { const d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  const ver = String(root.APP_VERSION || "");
  const rid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  const ls = (() => { try { const s = root.localStorage; s.getItem(REV); return s; } catch (e) { return null; } })();

  /* stored column by column (each table's column names once, then a list of values per row): about 1.3 million
     characters instead of 2.1, well inside what Safari on a phone keeps for a site. A column a row does not
     have is kept as NONE, so a row comes back exactly as it went in. */
  const NONE = "\u0000-";
  const pack = (tables) => {
    const o = {};
    for (const [name, rows] of Object.entries(tables)) {
      const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
      o[name] = { c: cols, r: rows.map((r) => cols.map((c) => (c in r ? r[c] : NONE))) };
    }
    return o;
  };
  const unpack = (packed) => {
    const o = {};
    for (const [name, t] of Object.entries(packed)) {
      o[name] = t.r.map((vals) => { const r = {}; t.c.forEach((c, i) => { if (vals[i] !== NONE) r[c] = vals[i]; }); return r; });
    }
    return o;
  };

  function readSnap() {
    if (!ls) return null;
    try {
      const s = JSON.parse(ls.getItem(KEY) || "null");
      if (!(s && s.day === today() && s.ver === ver && s.packed && s.gen)) return null;
      s.tables = unpack(s.packed);
      return s;
    } catch (e) { return null; }
  }

  function open() {
    const db = new root.FakeDb();
    const listeners = [];
    let gen, rev = null, last = "", shared = !!ls;

    const snap = readSnap();
    if (snap) {
      db.tables = snap.tables; db.clock = snap.clock || 0; gen = snap.gen;
      rev = ls.getItem(REV);
      last = JSON.stringify(db.tables);
    } else {
      root.DemoSeed.seed(db);
      gen = rid();
      save(true);
    }

    function save(force) {
      const json = JSON.stringify(db.tables);
      if (!force && json === last) return;
      last = json;
      if (!shared) return;
      try {
        const packed = pack(db.tables);
        ls.setItem(KEY, '{"day":' + JSON.stringify(today()) + ',"ver":' + JSON.stringify(ver) + ',"gen":' + JSON.stringify(gen) +
          ',"clock":' + db.clock + ',"packed":' + JSON.stringify(packed) + "}");
        rev = rid();
        ls.setItem(REV, rev);
        // this tab's rows take the columns in the stored order too, so a later comparison with another tab's copy
        // sees only real changes (no write is under way: exec has returned)
        db.tables = unpack(packed);
        last = JSON.stringify(db.tables);
      } catch (e) {
        // no room, or storage refused: carry on with this tab's own database
        shared = false;
        try { ls.removeItem(KEY); ls.removeItem(REV); } catch (x) { /* nothing more to do */ }
        if (root.console) console.warn("Demo: this browser would not keep the sample data, so this tab has its own copy.", e);
      }
    }

    /* another tab saved: take its tables in, and say what changed (row by row, like Realtime) */
    function pull() {
      if (!shared) return;
      const now = ls.getItem(REV);
      if (!now || now === rev) return;
      const s = readSnap();
      rev = now;
      if (!s) return;
      if (s.gen !== gen) { for (const fn of listeners) fn({ reset: true, tables: [] }); return; }
      const before = db.tables, changed = [];
      for (const name of new Set([...Object.keys(before), ...Object.keys(s.tables)])) {
        const a = before[name] || [], b = s.tables[name] || [];
        if (JSON.stringify(a) !== JSON.stringify(b)) changed.push({ name, a, b });
      }
      db.tables = s.tables;
      db.clock = Math.max(db.clock, s.clock || 0);
      last = JSON.stringify(db.tables);
      if (!changed.length) return;
      for (const { name, a, b } of changed) {
        const key = (r) => (r && r.id != null ? "id:" + r.id : "row:" + JSON.stringify(r));
        const old = new Map(a.map((r) => [key(r), r]));
        const nu = new Map(b.map((r) => [key(r), r]));
        for (const [k, r] of nu) {
          const o = old.get(k);
          if (!o) db._emit(name, "INSERT", r, null);
          else if (JSON.stringify(o) !== JSON.stringify(r)) db._emit(name, "UPDATE", r, o);
        }
        for (const [k, o] of old) if (!nu.has(k)) db._emit(name, "DELETE", null, o);
      }
      const names = changed.map((c) => c.name);
      for (const fn of listeners) fn({ reset: false, tables: names });
    }

    if (ls) root.addEventListener("storage", (e) => { if (e.key === REV || e.key === null) pull(); });

    return {
      db,
      get shared() { return shared; },
      /* one query from this page: catch up with the other tabs first, then save what it wrote */
      exec(q, user) {
        pull();
        try { return db.exec(q, user); }
        finally { if (q.op !== "select") save(false); }
      },
      /* a write made straight on db (outside exec) */
      save: () => save(false),
      pull,
      onChange(fn) { listeners.push(fn); },
      /* start every demo tab again from the seed */
      reset() {
        if (ls) { try { ls.removeItem(KEY); ls.removeItem(REV); } catch (e) { /* the reload starts fresh anyway */ } }
        root.location.reload();
      },
    };
  }

  root.DemoShared = { open, KEY, REV };
})(window);
