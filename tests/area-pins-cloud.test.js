/* Service-area locations through the real cloud.js (migration-2026-12-02-area-pins.sql): an area loads with its
   link and pin, a location is saved and cleared, half a pin or an unknown source is refused as the database
   refuses it, the History range says where each person worked (hostEmp, the Overview map over a period), and a
   database without the migration loads the areas and refuses a location with "migration".
     node --test tests/area-pins-cloud.test.js */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCloud, FakeDb } = require("./fake/load-cloud");

function setup(opts = {}) {
  const db = new FakeDb(opts);
  db.seed("service_areas", [
    { id: "a-lcb", name: "LCB", color: "#f4a3c0", map_url: "https://www.google.com/maps/place/LCB/data=!3d13.095!4d100.925", lat: 13.095, lng: 100.925, pin_source: "link" },
    { id: "a-well", name: "Wellgrow", color: "#f6a06b" },
  ]);
  const { cloud } = loadCloud({ db });
  return { db, cloud };
}
const row = (db, id) => db.t("service_areas").find((a) => a.id === id);

test("areas load with their link and pin; an area without one reads null", async () => {
  const { cloud } = setup();
  await cloud._loadAreas();
  const l = cloud.data.areas.find((a) => a.id === "a-lcb"), w = cloud.data.areas.find((a) => a.id === "a-well");
  assert.deepEqual([l.lat, l.lng, l.pinSource], [13.095, 100.925, "link"]);
  assert.match(l.mapUrl, /maps\/place\/LCB/);
  assert.deepEqual([w.lat, w.lng, w.pinSource, w.mapUrl], [null, null, null, ""]);
  assert.equal(cloud.data.areaPinsReady, true);
});

test("a location is saved with its source, then cleared; the areas reload", async () => {
  const { db, cloud } = setup();
  await cloud._loadAreas();
  await cloud.saveAreaLocation("a-well", { mapUrl: "", pin: { lat: 13.58, lng: 101.05, pinSource: "hosts" } });
  assert.deepEqual([row(db, "a-well").lat, row(db, "a-well").lng, row(db, "a-well").pin_source, row(db, "a-well").map_url], [13.58, 101.05, "hosts", null]);
  assert.equal(cloud.data.areas.find((a) => a.id === "a-well").pinSource, "hosts");
  await cloud.saveAreaLocation("a-well", { mapUrl: "https://maps.app.goo.gl/abc", pin: null });
  assert.deepEqual([row(db, "a-well").lat, row(db, "a-well").pin_source, row(db, "a-well").map_url], [null, null, "https://maps.app.goo.gl/abc"]);
  // a save that sends no pin leaves the pin as it was
  await cloud.saveAreaLocation("a-lcb", { mapUrl: "https://example.com/x" });
  assert.equal(row(db, "a-lcb").lat, 13.095);
});

test("reach rings are saved per area, cleared back to the default, and an inner ring outside the outer is refused", async () => {
  const { db, cloud } = setup();
  await cloud._loadAreas();
  assert.deepEqual([cloud.data.areas[0].ringInner, cloud.data.areas[0].ringOuter], [null, null]);
  await cloud.saveAreaLocation("a-lcb", { mapUrl: row(db, "a-lcb").map_url, rings: { inner: 10, outer: 25 } });
  assert.deepEqual([row(db, "a-lcb").ring_inner_km, row(db, "a-lcb").ring_outer_km], [10, 25]);
  assert.equal(row(db, "a-lcb").lat, 13.095, "the pin is left alone");
  assert.deepEqual([cloud.data.areas.find((a) => a.id === "a-lcb").ringInner, cloud.data.areas.find((a) => a.id === "a-lcb").ringOuter], [10, 25]);
  await cloud.saveAreaLocation("a-lcb", { mapUrl: "", rings: { inner: null, outer: null } });
  assert.deepEqual([row(db, "a-lcb").ring_inner_km, row(db, "a-lcb").ring_outer_km], [null, null]);
  await assert.rejects(cloud.saveAreaLocation("a-lcb", { mapUrl: "", rings: { inner: 30, outer: 20 } }), (e) => /service_areas_rings_check/.test(e.message));
});

test("half a pin, out of range or an unknown source is refused as the database refuses it", async () => {
  const { cloud } = setup();
  await cloud._loadAreas();
  const refused = (e) => /service_areas_pin/.test(e.message);
  await assert.rejects(cloud.saveAreaLocation("a-well", { mapUrl: "", pin: { lat: 13.5, lng: null, pinSource: "placed" } }), refused);
  await assert.rejects(cloud.saveAreaLocation("a-well", { mapUrl: "", pin: { lat: 95, lng: 100, pinSource: "placed" } }), refused);
  await assert.rejects(cloud.saveAreaLocation("a-well", { mapUrl: "", pin: { lat: 13.5, lng: 100.9, pinSource: "guess" } }), refused);
});

test("a database without the migration loads the areas and refuses a location with \"migration\"", async () => {
  const db = new FakeDb({ areaPins: false });
  db.seed("service_areas", [{ id: "a-lcb", name: "LCB", color: "#f4a3c0" }]);
  const { cloud } = loadCloud({ db });
  await cloud._loadAreas();
  assert.equal(cloud.data.areaPinsReady, false);
  assert.equal(cloud.data.areas[0].lat, null);
  await assert.rejects(cloud.saveAreaLocation("a-lcb", { mapUrl: "https://maps.app.goo.gl/abc", pin: { lat: 13, lng: 100, pinSource: "link" } }), (e) => e.message === "migration");
  assert.equal("map_url" in db.t("service_areas")[0], false, "nothing written");
});

test("the History range says which host each person worked at that day", async () => {
  const db = new FakeDb();
  db.seed("boards", [{ id: "b1", name: "Non-Rayong", weekend_days: [0, 6] }]);
  db.seed("service_areas", [{ id: "a-lcb", name: "LCB", color: "#f4a3c0" }]);
  db.seed("employees", [{ id: "e1", name_th: "Somchai", contract: "permanent", board_id: "b1", area_id: "a-lcb" }, { id: "e2", name_th: "Pichai", contract: "oncall", board_id: "b1", area_id: "a-lcb" }]);
  db.seed("missions", [{ id: "m1", board_id: "b1", plan_date: "2026-11-30", number: "M-1", shift: "day", host: "MKTH", hidden: false }]);
  db.seed("assignments", [{ employee_id: "e1", plan_date: "2026-11-30", mission_id: "m1", zone: null }]);
  const { cloud } = loadCloud({ db });
  await cloud._loadEmployees();
  await cloud._loadHosts();
  const r = await cloud.getUtilizationRange(["b1"], "2026-11-30", "2026-11-30");
  assert.equal(JSON.stringify(r.b1["2026-11-30"].hostEmp), JSON.stringify({ e1: "MKTH" }));
});
