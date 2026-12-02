/* The Manpower layer's numbers (area-map.js): people at their own area's base, the split by contract and by
   status, demand at an area's hosts, the lines to hosts in other areas, averages over a period, hosts far
   from every base, the middle of the hosts, and the nearest free people.
     node --test tests/area-map.test.js */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const AM = require("../area-map.js");

const AREAS = [
  { id: "lcb", name: "LCB", color: "#f4a3c0", lat: 13.095, lng: 100.925, pinSource: "link" },
  { id: "amata", name: "AMATA", color: "#7fb8ec", lat: 13.432, lng: 101.024, pinSource: "link" },
  { id: "well", name: "Wellgrow", color: "#f6a06b", lat: null, lng: null },
];
const HOSTS = {
  MKTH: { name: "MKTH", areaId: "lcb", lat: 13.0851, lng: 100.9149 },
  TTKM: { name: "TTKM", areaId: "amata", lat: 13.446, lng: 101.001 },
  Ayutthaya: { name: "Ayutthaya", areaId: "", lat: 14.32, lng: 100.65 },
  Nowhere: { name: "Nowhere", areaId: "lcb", lat: null, lng: null },
};
const hostOf = (n) => HOSTS[n] || null;
const rec = (id, areaId, contract, status, host = "", position = "inspector") => ({ id, areaId, contract, status, host, position });

test("each person counts at their own area, split by contract and by status", () => {
  const r = AM.tally({ areas: AREAS, hostOf, records: [
    rec("a", "lcb", "permanent", "mission", "MKTH"), rec("b", "lcb", "oncall", "free"), rec("c", "lcb", "permanent", "leave"),
    rec("d", "lcb", "permanent", "standby", "", "team_leader"), rec("e", "amata", "permanent", "mission", "TTKM"), rec("f", "", "oncall", "free"),
  ] });
  const lcb = r.areas.find((a) => a.id === "lcb");
  assert.equal(lcb.people, 4); assert.equal(lcb.perm, 3); assert.equal(lcb.oncall, 1);
  assert.deepEqual(lcb.status, { mission: 1, standby: 1, leave: 1, free: 1, holiday: 0 });
  assert.deepEqual(lcb.positions, { inspector: 2, team_leader: 1 }, "positions count permanent people only");
  assert.equal(r.noArea.people, 1, "a person with no area is counted apart, never at a base");
  assert.equal(r.total, 6);
});

test("demand at an area's hosts, borrowed and lent, and the lines to another area's hosts", () => {
  const r = AM.tally({ areas: AREAS, hostOf, records: [
    rec("a", "lcb", "permanent", "mission", "TTKM"), rec("b", "lcb", "permanent", "mission", "TTKM"), rec("c", "amata", "permanent", "mission", "TTKM"),
    rec("d", "lcb", "permanent", "mission", "MKTH"), rec("e", "", "oncall", "mission", "MKTH"),
  ] });
  const lcb = r.areas.find((a) => a.id === "lcb"), amata = r.areas.find((a) => a.id === "amata");
  assert.equal(amata.demand, 3); assert.equal(amata.own, 1); assert.equal(amata.borrowedIn, 2);
  assert.deepEqual(amata.borrowed, [{ id: "lcb", name: "LCB", n: 2, pd: 2 }]);
  assert.equal(lcb.lentOut, 2); assert.deepEqual(lcb.lent, [{ id: "amata", name: "AMATA", n: 2, pd: 2 }]);
  assert.equal(lcb.demand, 2, "MKTH asks for 2: one of LCB's own, one with no area");
  assert.deepEqual(lcb.borrowed, [{ id: "", name: "No area", n: 1, pd: 1 }]);
  assert.deepEqual(r.flows.map((f) => [f.areaId, f.host, f.n]), [["lcb", "TTKM", 2]], "only people working in another area draw a line");
  assert.equal(amata.gap, -2); assert.equal(amata.short, true, "asks for more people than it has");
  assert.equal(lcb.short, false);
  assert.ok(lcb.kmAvg > 22 && lcb.kmAvg < 32, `two trips of about 40 km and one of 1.5 km average about 27 km, got ${lcb.kmAvg}`);
});

test("over a period every number is per day, to one decimal", () => {
  const records = [];
  for (let d = 0; d < 3; d++) records.push(rec("a" + d, "lcb", "permanent", "mission", "TTKM"), rec("b" + d, "lcb", "oncall", d === 0 ? "mission" : "free", d === 0 ? "MKTH" : ""));
  const r = AM.tally({ areas: AREAS, hostOf, records, days: 3 });
  const lcb = r.areas.find((a) => a.id === "lcb");
  assert.equal(lcb.people, 2); assert.equal(lcb.oncall, 1);
  assert.equal(lcb.status.mission, 1.3); assert.equal(lcb.status.free, 0.7);
  assert.equal(r.flows[0].n, 1);
  assert.equal(r.days, 3);
});

test("hosts with work and no base within 30 km are listed, farthest first; a host without a pin is not", () => {
  const r = AM.tally({ areas: AREAS, hostOf, records: [rec("a", "lcb", "permanent", "mission", "Ayutthaya"), rec("b", "lcb", "permanent", "mission", "Nowhere"), rec("c", "lcb", "permanent", "mission", "MKTH")] });
  assert.equal(r.far.length, 1);
  assert.equal(r.far[0].host, "Ayutthaya"); assert.equal(r.far[0].area, "AMATA");
  assert.ok(r.far[0].km > 90, `about 100 km from AMATA, got ${r.far[0].km}`);
});

test("an area's host count comes from the records; an area with no pin keeps null coordinates", () => {
  const r = AM.tally({ areas: AREAS, hostOf, hostCount: (id) => (id === "lcb" ? 4 : 0), records: [] });
  assert.equal(r.areas.find((a) => a.id === "lcb").hosts, 4);
  const w = r.areas.find((a) => a.id === "well");
  assert.equal(w.lat, null); assert.equal(w.people, 0); assert.equal(w.short, false);
});

test("the middle of the hosts, the nearest base and the distance from a base", () => {
  assert.deepEqual(AM.middleOf([{ lat: 13, lng: 100 }, { lat: 14, lng: 101 }, { lat: null, lng: null }]), { lat: 13.5, lng: 100.5 });
  assert.equal(AM.middleOf([]), null);
  assert.equal(AM.nearestBase(HOSTS.MKTH, AREAS).area.id, "lcb");
  assert.equal(AM.nearestBase(HOSTS.Nowhere, AREAS), null);
  assert.equal(AM.kmFromBase(AREAS[2], HOSTS.MKTH), null, "no base, no distance");
  assert.ok(AM.kmFromBase(AREAS[0], HOSTS.MKTH) < 3);
});

test("free people, nearest base first, those without a known distance last", () => {
  const people = [{ id: "far", areaId: "amata" }, { id: "none", areaId: "well" }, { id: "near", areaId: "lcb" }];
  const areaOf = (p) => AREAS.find((a) => a.id === p.areaId);
  assert.deepEqual(AM.byDistance(people, areaOf, HOSTS.MKTH).map((x) => x.person.id), ["near", "far", "none"]);
});

test("each area's own reach rings: the default 10 / 20 km when none is set; far means outside every base's outer ring", () => {
  assert.deepEqual(AM.ringsOf({}), [10, 20]);
  assert.deepEqual(AM.ringsOf({ ringInner: 6, ringOuter: 12 }), [6, 12]);
  const records = [{ id: "a", areaId: "lcb", contract: "permanent", status: "mission", host: "Ayutthaya" }];
  const plain = AM.tally({ areas: AREAS, hostOf, records });
  assert.deepEqual(plain.areas.find((a) => a.id === "lcb").rings, [10, 20]);
  assert.equal(plain.areas.find((a) => a.id === "lcb").ringsSet, false);
  assert.equal(plain.far.length, 1, "Ayutthaya is about 100 km from AMATA, outside its 20 km ring");
  // AMATA with a 120 km outer ring reaches it: no longer far
  const wide = AM.tally({ areas: AREAS.map((a) => (a.id === "amata" ? { ...a, ringInner: 40, ringOuter: 120 } : a)), hostOf, records });
  assert.deepEqual(wide.areas.find((a) => a.id === "amata").rings, [40, 120]);
  assert.equal(wide.areas.find((a) => a.id === "amata").ringsSet, true);
  assert.equal(wide.far.length, 0);
});

test("over a period with dates: each area's days short, its worst day and person-days short", () => {
  const dates = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"];
  const records = [];
  // AMATA has one person every day; its host TTKM asks for 1, 3, 1 and 4 people (LCB lends the rest)
  const asks = [1, 3, 1, 4];
  dates.forEach((day, i) => {
    records.push({ ...rec("am", "amata", "permanent", "mission", "TTKM"), day });
    for (let k = 1; k < asks[i]; k++) records.push({ ...rec("l" + k, "lcb", k === 1 ? "oncall" : "permanent", "mission", "TTKM"), day });
  });
  const r = AM.tally({ areas: AREAS, hostOf, records, days: 4, dates });
  const amata = r.areas.find((a) => a.id === "amata");
  assert.deepEqual(amata.daily.map((x) => [x.people, x.demand]), [[1, 1], [1, 3], [1, 1], [1, 4]]);
  assert.equal(amata.shortDays, 2);
  assert.equal(amata.shortPd, 5, "2 short on the 3rd and 3 short on the 5th");
  assert.deepEqual(amata.worst, { day: "2026-11-05", n: 3 });
  assert.equal(amata.short, true);
  assert.equal(amata.oncallShare, Math.round((2 / 9) * 100), "LCB's on-call person did 2 of the 9 person-days at TTKM");
  assert.deepEqual(r.lending.map((l) => [l.fromName, l.toName, l.n, l.pd]), [["LCB", "AMATA", 1.3, 5]]);
  assert.deepEqual(r.dates, dates);
  const lcb = r.areas.find((a) => a.id === "lcb");
  assert.equal(lcb.shortDays, 0); assert.equal(lcb.worst, null); assert.equal(lcb.oncallShare, null, "no work at its hosts: no share");
});

test("over a period an area short on more than a quarter of the days counts as short, even when fine on average", () => {
  const dates = ["d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8"];
  const records = [];
  dates.forEach((day, i) => {
    for (let k = 0; k < 4; k++) records.push({ ...rec("am" + k, "amata", "permanent", i < 3 ? "mission" : "standby", i < 3 ? "TTKM" : ""), day });
    if (i < 3) for (let k = 0; k < 2; k++) records.push({ ...rec("l" + k, "lcb", "permanent", "mission", "TTKM"), day });
  });
  const amata = AM.tally({ areas: AREAS, hostOf, records, days: 8, dates }).areas.find((a) => a.id === "amata");
  assert.ok(amata.gap > 0, "on average it has more people than its hosts ask for");
  assert.equal(amata.shortDays, 3);
  assert.equal(amata.short, true, "3 of 8 days short is more than a quarter");
});
