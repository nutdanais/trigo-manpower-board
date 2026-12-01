/* Host pins through the real cloud.js (migration-2026-12-01-host-pins.sql): a pin is saved with the host,
   an older caller that sends no pin leaves it alone, a merge keeps the kept host's pin or takes the other
   one's, half a pin is refused, and a database without the migration still saves the rest of the host
   and says the pin was dropped.
     node --test tests/host-pins-cloud.test.js */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCloud, FakeDb } = require("./fake/load-cloud");

function setup(opts = {}) {
  const db = new FakeDb(opts);
  db.seed("hosts", [
    { name: "MKTH", location: "Laem Chabang", map_url: "https://www.google.com/maps/place/MKTH/data=!3d13.0851!4d100.9149", archived: false, lat: 13.0851, lng: 100.9149, pin_source: "link" },
    { name: "Sakuda", location: "Laem Chabang", map_url: "", archived: false },
  ]);
  const { cloud, context } = loadCloud({ db });
  return { db, cloud, context };
}
const row = (db, name) => db.t("hosts").find((h) => h.name === name);

test("hosts load with their pin; a host without one reads null", async () => {
  const { cloud } = setup();
  await cloud._loadHosts();
  const m = cloud.data.hosts.find((h) => h.name === "MKTH"), s = cloud.data.hosts.find((h) => h.name === "Sakuda");
  assert.deepEqual([m.lat, m.lng, m.pinSource], [13.0851, 100.9149, "link"]);
  assert.deepEqual([s.lat, s.lng, s.pinSource], [null, null, null]);
  assert.equal(cloud.data.hostPinsReady, true);
});

test("a pin is saved with the host; a save without one leaves it as it was", async () => {
  const { db, cloud } = setup();
  await cloud._loadHosts();
  await cloud.saveHost({ name: "Sakuda", location: "Laem Chabang", mapUrl: "", areaId: "", archived: false, note: "", pin: { lat: 13.07, lng: 100.931, pinSource: "placed" } });
  assert.deepEqual([row(db, "Sakuda").lat, row(db, "Sakuda").lng, row(db, "Sakuda").pin_source], [13.07, 100.931, "placed"]);
  // Archive (or any older caller) sends the record without a pin: the pin stays
  await cloud.saveHost({ name: "Sakuda", location: "Laem Chabang", mapUrl: "", areaId: "", archived: true, note: "" });
  assert.equal(row(db, "Sakuda").lat, 13.07);
  assert.equal(row(db, "Sakuda").archived, true);
  // all null clears it
  await cloud.saveHost({ name: "Sakuda", location: "", mapUrl: "", areaId: "", archived: false, note: "", pin: { lat: null, lng: null, pinSource: null } });
  assert.deepEqual([row(db, "Sakuda").lat, row(db, "Sakuda").pin_source], [null, null]);
});

test("half a pin, or one out of range, is refused as the database refuses it", async () => {
  const { cloud } = setup();
  await cloud._loadHosts();
  const refused = (e) => /hosts_pin/.test(e.message);
  await assert.rejects(cloud.saveHost({ name: "Sakuda", pin: { lat: 13.07, lng: null, pinSource: "placed" } }), refused);
  await assert.rejects(cloud.saveHost({ name: "Sakuda", pin: { lat: 95, lng: 100, pinSource: "placed" } }), refused);
});

test("a merge keeps the kept host's pin, or takes the other one's when it has none", async () => {
  const a = setup();
  await a.cloud._loadHosts();
  await a.cloud.mergeHost("MKTH", "Sakuda");   // Sakuda has no pin: it takes MKTH's
  assert.deepEqual([row(a.db, "Sakuda").lat, row(a.db, "Sakuda").lng, row(a.db, "Sakuda").pin_source], [13.0851, 100.9149, "link"]);
  const b = setup();
  await b.cloud._loadHosts();
  await b.cloud.saveHost({ name: "Sakuda", pin: { lat: 13.07, lng: 100.931, pinSource: "placed" } });
  await b.cloud.mergeHost("MKTH", "Sakuda");   // Sakuda has its own: it keeps it
  assert.deepEqual([row(b.db, "Sakuda").lat, row(b.db, "Sakuda").pin_source], [13.07, "placed"]);
});

test("Bulk edit by file can set or clear a pin", async () => {
  const { db, cloud } = setup();
  await cloud._loadHosts();
  await cloud.applyHostImport({ rows: [{ kind: "update", rowNumber: 2, name: "Sakuda", patch: { pin: { lat: 13.07, lng: 100.931, pinSource: "placed" } } },
    { kind: "update", rowNumber: 3, name: "MKTH", patch: { pin: null } }] });
  assert.equal(row(db, "Sakuda").lat, 13.07);
  assert.equal(row(db, "MKTH").lat, null);
});

test("a database without the migration saves the rest of the host and reports the pin as dropped", async () => {
  const db = new FakeDb({ hostPins: false });
  db.seed("hosts", [{ name: "Sakuda", location: "Laem Chabang", map_url: "", archived: false }]);
  const { cloud } = loadCloud({ db });
  await cloud._loadHosts();
  assert.equal(cloud.data.hostPinsReady, false);
  assert.equal(cloud.data.hosts[0].lat, null);
  const res = await cloud.saveHost({ name: "Sakuda", location: "Si Racha", mapUrl: "", areaId: "", archived: false, note: "gate 2", pin: { lat: 13.07, lng: 100.931, pinSource: "placed" } });
  assert.deepEqual([...res.skipped], ["lat"]);
  assert.equal(row(db, "Sakuda").location, "Si Racha");
  assert.equal(row(db, "Sakuda").note, "gate 2");
  assert.equal("lat" in row(db, "Sakuda"), false);
  // a save without a pin is not reported at all
  assert.deepEqual([...(await cloud.saveHost({ name: "Sakuda", location: "Si Racha" })).skipped], []);
});

test("a short link is followed only when it is one, and a missing function gives no pin", async () => {
  const { cloud, context } = setup();
  context.window.HostPin = require("../host-pin.js");
  assert.equal(await cloud.resolveMapLink("https://www.google.com/maps/search/?api=1&query=X"), null);
  assert.equal(await cloud.resolveMapLink("https://maps.app.goo.gl/abc"), null, "the test client has no functions: null, not an error");
});

test("reading a short link says why it failed: the function missing, refusing the app, or Google refusing it", async () => {
  const { cloud, context, sb } = (() => { const db = new FakeDb(); const r = loadCloud({ db }); return r; })();
  context.window.HostPin = require("../host-pin.js");
  const answer = (status, body) => { sb.functions.invoke = async () => ({ data: null, error: { context: { status, text: async () => JSON.stringify(body) } } }); };
  answer(401, { msg: "Invalid JWT" });
  assert.match((await cloud.readMapLink("https://maps.app.goo.gl/abc")).problem, /before the link reader ran \(401: Invalid JWT\)[\s\S]*Verify JWT off/);
  answer(401, { source: "@supabase/server", code: "INVALID_API_KEY", message: '[@supabase/server] The apikey header matched no key configured for auth mode(s): "publishable", "secret".' });
  assert.match((await cloud.readMapLink("https://maps.app.goo.gl/abc")).problem, /only accepts the publishable key[\s\S]*Netlify/);
  answer(401, { error: "Sign in to the board to read map links." });
  assert.match((await cloud.readMapLink("https://maps.app.goo.gl/abc")).problem, /could not confirm your sign-in[\s\S]*Logs/);
  answer(404, {});
  assert.match((await cloud.readMapLink("https://maps.app.goo.gl/abc")).problem, /not deployed/);
  answer(502, { error: "Google refused the request from the server (its unusual-traffic page).", blocked: true });
  assert.match((await cloud.readMapLink("https://maps.app.goo.gl/abc")).problem, /unusual-traffic/);
  sb.functions.invoke = async () => ({ data: { url: "https://www.google.com/maps/place/X/@13.9,101.5,15z/data=!3d13.909413!4d101.568096" }, error: null });
  // (objects made inside the test's VM: compared as JSON)
  assert.equal(JSON.stringify(await cloud.readMapLink("https://maps.app.goo.gl/abc")), JSON.stringify({ pin: { lat: 13.909413, lng: 101.568096, exact: true }, problem: null }));
  assert.equal(JSON.stringify(await cloud.resolveMapLink("https://maps.app.goo.gl/abc")), JSON.stringify({ lat: 13.909413, lng: 101.568096, exact: true }));
  sb.functions.invoke = async () => ({ data: { url: "https://www.google.com/maps?q=Somewhere&ftid=0x1:0x2" }, error: null });
  assert.equal(JSON.stringify(await cloud.readMapLink("https://maps.app.goo.gl/abc")), JSON.stringify({ pin: null, problem: null }), "no position, no problem");
});
