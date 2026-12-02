/* The Manpower layer's numbers: each service area's people at its home base on the map (the area's pin,
   migration-2026-12-02-area-pins.sql), for one day or averaged over a period.

   Pure logic, no DOM and no database: app.js turns the plans (today) or the History range (a period) into
   person-days, this file counts them per area, host-map.js draws the result, and the tests (node) run it.

   A person-day is { id, areaId, contract, position, status, host, day }:
     status   "mission" (on a mission, at `host`), "leave", "standby" (permanent, free on a working day),
              "free" (on-call, not called in) or "holiday" (permanent, the board's day off)
     host     the host's name when on a mission, else ""
     day      the date (over a period: each area's days short, its worst day and person-days short), optional
   Each person counts at THEIR OWN area's base (design/service-area-map-proposal.html, D1); where they worked
   is the host's area, which gives the area's demand and the lines between areas. */
(function (root) {
  "use strict";

  const STATUSES = ["mission", "standby", "leave", "free", "holiday"];
  const RINGS_KM = [10, 20];       // the reach rings around a base when its area sets none (service_areas.ring_inner_km / ring_outer_km)
  const FAR_KM = RINGS_KM[1];      // the default outer ring: a host outside every base's outer ring is "far from any base"
  /* an area's reach rings in km: its own, else the default */
  const ringsOf = (a) => [a && a.ringInner != null ? Number(a.ringInner) : RINGS_KM[0], a && a.ringOuter != null ? Number(a.ringOuter) : RINGS_KM[1]];
  const HP = () => root.HostPin || (typeof require === "function" ? require("./host-pin.js") : null);
  const hasPin = (p) => !!p && p.lat != null && p.lng != null;
  const km = (a, b) => HP().distanceKm(a, b);
  const r1 = (v) => Math.round(v * 10) / 10;

  /* the middle of some pins ("Use the middle of its hosts"): the mean, fine over a province */
  function middleOf(points) {
    const ps = (points || []).filter(hasPin);
    if (!ps.length) return null;
    const lat = ps.reduce((s, p) => s + Number(p.lat), 0) / ps.length, lng = ps.reduce((s, p) => s + Number(p.lng), 0) / ps.length;
    return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
  }

  /* the nearest pinned base to a point: { area, km } or null */
  function nearestBase(point, areas) {
    if (!hasPin(point)) return null;
    let best = null;
    for (const a of areas || []) if (hasPin(a)) { const d = km(point, a); if (!best || d < best.km) best = { area: a, km: d }; }
    return best;
  }

  /* how far a person's base is from a host, in km (null when either has no pin) */
  function kmFromBase(area, hostPin) {
    return hasPin(area) && hasPin(hostPin) ? km(area, hostPin) : null;
  }

  /* Count person-days per area.
       areas      [{ id, name, color, lat, lng, pinSource, mapUrl, ringInner, ringOuter }]  the service areas
       records    person-days (above), for every day in the window
       days       how many days the records cover (1 for a single day): every number is per day
       dates      the working days in order, over a period (records carry `day`): the per-day series follow them
       hostOf     (name) -> { name, areaId, lat, lng, approx } | null   the host record (pin may be approximate)
       hostCount  (areaId) -> host records in the area
     Returns { areas, noArea, flows, far, days, total }:
       areas[i]   the area and, per day: people, perm, oncall, status{…}, positions{key: n} (permanent),
                  demand (people at its hosts), own (of them, its own people), borrowedIn, lentOut,
                  lent [{ id, name, n }] / borrowed [{ id, name, n }], gap (people less demand), kmAvg
                  (mean distance from the base to the hosts its people worked at), hosts (records),
                  rings [inner, outer] km (its own or the default) and ringsSet (its own), oncallShare (the % of
                  the work at its hosts that on-call people did, null with no demand), pd (person-days in all:
                  people, demand, borrowedIn, lentOut); lent / borrowed items also carry pd.
                  Over a period (dates given): daily [{ day, people, demand }], shortDays (days its hosts asked
                  for more than it had), shortPd (person-days short in all) and worst { day, n } (or null); short
                  is also true when it was short on more than a quarter of the days, so a peaky area still shows
       noArea     the same for people with no service area (no base, never drawn)
       flows      [{ areaId, host, lat, lng, approx, n }] people of an area at a host in ANOTHER area, per day
       far        [{ host, lat, lng, km, area, n }] hosts with work outside every base's outer ring (km and area: the
                  nearest base), farthest first
       lending    [{ from, fromName, to, toName, n, pd }] people of one area working at another area's hosts, per day
                  (n) and in person-days (pd), most first
       dates      the dates given (over a period), else [] */
  function tally({ areas = [], records = [], days = 1, dates = null, hostOf = () => null, hostCount = () => 0 } = {}) {
    const n = Math.max(1, days);
    const daily = Array.isArray(dates) && dates.length > 0;
    const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
    const byId = new Map();
    const blank = (a) => ({ id: a ? a.id : "", name: a ? a.name : "No area", color: a ? a.color : "#c3ccd6",
      lat: a && hasPin(a) ? Number(a.lat) : null, lng: a && hasPin(a) ? Number(a.lng) : null, pinSource: a ? a.pinSource || null : null, mapUrl: a ? a.mapUrl || "" : "",
      rings: ringsOf(a), ringsSet: !!(a && (a.ringInner != null || a.ringOuter != null)),
      people: 0, perm: 0, oncall: 0, status: Object.fromEntries(STATUSES.map((s) => [s, 0])), positions: {},
      demand: 0, own: 0, lentOut: 0, borrowedIn: 0, lentTo: new Map(), borrowedFrom: new Map(), kmSum: 0, kmN: 0, hosts: a ? hostCount(a.id) : 0,
      demandOncall: 0, dayPeople: new Map(), dayDemand: new Map() });
    for (const a of areas) byId.set(a.id, blank(a));
    const noArea = blank(null);
    const of = (id) => byId.get(id) || noArea;
    const flows = new Map(), hostWork = new Map();
    for (const r of records) {
      const a = of(r.areaId || "");
      a.people++;
      if (daily && r.day) bump(a.dayPeople, r.day);
      if (r.contract === "oncall") a.oncall++; else { a.perm++; const k = r.position || ""; a.positions[k] = (a.positions[k] || 0) + 1; }
      if (STATUSES.includes(r.status)) a.status[r.status]++;
      if (r.status !== "mission" || !r.host) continue;
      const h = hostOf(r.host);
      const hName = h ? h.name : String(r.host).trim();
      const hw = hostWork.get(hName) || hostWork.set(hName, { host: hName, pin: h && hasPin(h) ? h : null, n: 0 }).get(hName);
      hw.n++;
      if (a !== noArea && h && hasPin(h) && hasPin(a)) { a.kmSum += km(a, h); a.kmN++; }
      const hostArea = h && h.areaId ? byId.get(h.areaId) : null;
      if (!hostArea) continue;
      hostArea.demand++;
      if (r.contract === "oncall") hostArea.demandOncall++;
      if (daily && r.day) bump(hostArea.dayDemand, r.day);
      if (hostArea === a) { hostArea.own++; continue; }
      hostArea.borrowedIn++;
      hostArea.borrowedFrom.set(a.id, (hostArea.borrowedFrom.get(a.id) || 0) + 1);
      if (a === noArea) continue;
      a.lentOut++;
      a.lentTo.set(hostArea.id, (a.lentTo.get(hostArea.id) || 0) + 1);
      const fk = a.id + ">" + hName;
      const f = flows.get(fk) || flows.set(fk, { areaId: a.id, host: hName, lat: h.lat, lng: h.lng, approx: !!h.approx, n: 0 }).get(fk);
      f.n++;
    }
    const name = (id) => (id ? (byId.get(id) || {}).name || "?" : "No area");
    const finish = (a) => {
      const per = (v) => r1(v / n);
      const item = (id, v) => ({ id, name: name(id), n: per(v), pd: v });
      const out = {
        id: a.id, name: a.name, color: a.color, lat: a.lat, lng: a.lng, pinSource: a.pinSource, mapUrl: a.mapUrl, hosts: a.hosts,
        rings: a.rings, ringsSet: a.ringsSet,
        people: per(a.people), perm: per(a.perm), oncall: per(a.oncall),
        status: Object.fromEntries(STATUSES.map((s) => [s, per(a.status[s])])),
        positions: Object.fromEntries(Object.entries(a.positions).map(([k, v]) => [k, per(v)])),
        demand: per(a.demand), own: per(a.own), borrowedIn: per(a.borrowedIn), lentOut: per(a.lentOut),
        lent: [...a.lentTo].map(([id, v]) => item(id, v)).sort((x, y) => y.pd - x.pd),
        borrowed: [...a.borrowedFrom].map(([id, v]) => item(id, v)).sort((x, y) => y.pd - x.pd),
        kmAvg: a.kmN ? Math.round(a.kmSum / a.kmN) : null,
        oncallShare: a.demand ? Math.round((a.demandOncall / a.demand) * 100) : null,
        pd: { people: a.people, demand: a.demand, borrowedIn: a.borrowedIn, lentOut: a.lentOut },
      };
      out.gap = r1(out.people - out.demand);
      out.short = out.demand > 0 && out.gap < -0.05;   // the same line as Boards & areas' Gap: asks for more than it has
      if (daily) {
        out.daily = dates.map((d) => ({ day: d, people: a.dayPeople.get(d) || 0, demand: a.dayDemand.get(d) || 0 }));
        const gaps = out.daily.map((x) => ({ day: x.day, n: x.demand - x.people })).filter((x) => x.n > 0);
        out.shortDays = gaps.length;
        out.shortPd = gaps.reduce((t, x) => t + x.n, 0);
        out.worst = gaps.length ? gaps.reduce((w, x) => (x.n > w.n ? x : w)) : null;
        if (out.shortDays > dates.length / 4) out.short = true;
      }
      return out;
    };
    const list = [...byId.values()].map(finish);
    const lending = [];
    for (const a of list) for (const l of a.lent) lending.push({ from: a.id, fromName: a.name, to: l.id, toName: l.name, n: l.n, pd: l.pd });
    lending.sort((x, y) => y.pd - x.pd || x.fromName.localeCompare(y.fromName));
    const pinned = list.filter(hasPin);
    const far = [];
    for (const w of hostWork.values()) {
      if (!w.pin || w.pin.approx || !pinned.length) continue;
      const near = nearestBase(w.pin, pinned);
      // far: outside every base's own outer ring (a base with a wide ring can reach a host a nearer one cannot)
      const reached = pinned.some((a) => km(w.pin, a) <= a.rings[1]);
      if (near && !reached) far.push({ host: w.host, lat: Number(w.pin.lat), lng: Number(w.pin.lng), km: Math.round(near.km), area: near.area.name, n: r1(w.n / n) });
    }
    far.sort((a, b) => b.km - a.km || b.n - a.n);
    return {
      areas: list, noArea: finish(noArea), days: n,
      flows: [...flows.values()].map((f) => ({ ...f, n: r1(f.n / n) })).filter((f) => f.n > 0).sort((a, b) => b.n - a.n),
      far, total: r1(records.length / n), lending, dates: daily ? dates.slice() : [],
    };
  }

  /* the free people for a mission, nearest base first: [{ person, km }] — km null when unknown (sorted last) */
  function byDistance(people, areaOf, hostPin) {
    return people.map((p) => ({ person: p, km: kmFromBase(areaOf(p), hostPin) }))
      .sort((a, b) => (a.km == null) - (b.km == null) || (a.km || 0) - (b.km || 0));
  }

  const api = { STATUSES, RINGS_KM, FAR_KM, ringsOf, middleOf, nearestBase, kmFromBase, tally, byDistance };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AreaMap = api;
})(typeof window !== "undefined" ? window : globalThis);
