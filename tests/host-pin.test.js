/* Reading a host's pin from its Google Maps link, and what a save keeps (host-pin.js).
     node --test tests/host-pin.test.js */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const HP = require("../host-pin.js");

test("a full place link: the place's own pin wins over the map centre", () => {
  const u = "https://www.google.com/maps/place/MKTH/@13.0849,100.9148,17z/data=!3m1!4b1!4m6!3m5!1s0x31!8m2!3d13.0851!4d100.9149!16s%2Fg%2F11";
  assert.deepEqual(HP.fromLink(u), { lat: 13.0851, lng: 100.9149, exact: true });
});

test("a link with only the map centre is read, marked not exact", () => {
  assert.deepEqual(HP.fromLink("https://www.google.com/maps/@12.7001,101.1602,15z"), { lat: 12.7001, lng: 101.1602, exact: false });
  assert.deepEqual(HP.fromLink("https://www.google.co.th/maps/place/Siam+Auto/@12.975,101.215,16z?hl=th"), { lat: 12.975, lng: 101.215, exact: false });
});

test("coordinates written as the search or the address", () => {
  assert.deepEqual(HP.fromLink("https://www.google.com/maps/search/?api=1&query=13.0851,100.9149"), { lat: 13.0851, lng: 100.9149, exact: true });
  assert.deepEqual(HP.fromLink("https://www.google.com/maps/search/?api=1&query=13.0851%2C100.9149"), { lat: 13.0851, lng: 100.9149, exact: true });
  assert.deepEqual(HP.fromLink("https://maps.google.com/?q=13.43,101.02"), { lat: 13.43, lng: 101.02, exact: true });
  assert.deepEqual(HP.fromLink("https://maps.google.com/maps?ll=13.43,101.02&z=15"), { lat: 13.43, lng: 101.02, exact: true });
  assert.deepEqual(HP.fromLink("https://www.google.com/maps/place/13.4301,101.0202"), { lat: 13.4301, lng: 101.0202, exact: true });
  assert.deepEqual(HP.fromLink("https://www.google.com/maps/search/13.4301,+101.0202"), { lat: 13.4301, lng: 101.0202, exact: true });
  assert.deepEqual(HP.fromLink("https://www.google.com/maps/dir/?api=1&destination=13.5,100.7"), { lat: 13.5, lng: 100.7, exact: true });
});

test("a search by name, a short link, junk and the 0,0 placeholder hold no pin", () => {
  assert.equal(HP.fromLink("https://www.google.com/maps/search/?api=1&query=Sakuda%20Laem%20Chabang"), null);
  assert.equal(HP.fromLink("https://maps.app.goo.gl/3kQ9xT7abc"), null);
  assert.equal(HP.fromLink(""), null);
  assert.equal(HP.fromLink(null), null);
  assert.equal(HP.fromLink("not a link"), null);
  assert.equal(HP.fromLink("https://www.google.com/maps/@0.0,0.0,3z"), null);
  assert.equal(HP.fromLink("https://www.google.com/maps/@95.1,100.0,3z"), null, "latitude out of range");
});

test("Google's consent page is read through to the real link", () => {
  const real = "https://www.google.com/maps/place/X/@13.1,100.9,17z/data=!3d13.0851!4d100.9149";
  const consent = "https://consent.google.com/ml?continue=" + encodeURIComponent(real) + "&gl=DE&hl=en";
  assert.deepEqual(HP.fromLink(consent), { lat: 13.0851, lng: 100.9149, exact: true });
});

test("short links are recognised; ordinary links are not", () => {
  assert.equal(HP.isShortLink("https://maps.app.goo.gl/3kQ9xT7abc"), true);
  assert.equal(HP.isShortLink("https://goo.gl/maps/AbCdEf"), true);
  assert.equal(HP.isShortLink("https://g.co/kgs/AbC"), true);
  assert.equal(HP.isShortLink("https://goo.gl/other"), false);
  assert.equal(HP.isShortLink("https://www.google.com/maps/place/X"), false);
  assert.equal(HP.isShortLink("javascript:alert(1)"), false);
  assert.equal(HP.isShortLink(""), false);
});

test("a position typed as text", () => {
  assert.deepEqual(HP.fromText("13.0851, 100.9149"), { lat: 13.0851, lng: 100.9149, exact: true });
  assert.deepEqual(HP.fromText("13.0851 100.9149"), { lat: 13.0851, lng: 100.9149, exact: true });
  assert.equal(HP.fromText("Laem Chabang"), null);
});

test("what a save keeps", () => {
  const link = "https://www.google.com/maps/place/X/data=!3d13.0851!4d100.9149";
  const other = "https://www.google.com/maps/place/Y/data=!3d12.7!4d101.16";
  const search = "https://www.google.com/maps/search/?api=1&query=Y";
  const fromLink = { mapUrl: link, lat: 13.0851, lng: 100.9149, pinSource: "link" };
  const placedPin = { mapUrl: search, lat: 13.2, lng: 100.95, pinSource: "placed" };
  // a pin placed in this edit always wins
  assert.deepEqual(HP.nextPin({ before: fromLink, mapUrl: link, placed: { lat: 13.1, lng: 100.9 } }), { lat: 13.1, lng: 100.9, pinSource: "placed" });
  // unchanged link: nothing changes
  assert.equal(HP.nextPin({ before: fromLink, mapUrl: link }), null);
  assert.equal(HP.nextPin({ before: placedPin, mapUrl: search }), null);
  // a new link with a position replaces the pin, even a placed one
  assert.deepEqual(HP.nextPin({ before: placedPin, mapUrl: other }), { lat: 12.7, lng: 101.16, pinSource: "link" });
  // a new link with no position clears a pin read from the old link…
  assert.deepEqual(HP.nextPin({ before: fromLink, mapUrl: search }), { lat: null, lng: null, pinSource: null });
  assert.deepEqual(HP.nextPin({ before: fromLink, mapUrl: "" }), { lat: null, lng: null, pinSource: null });
  // …but keeps one a planner placed
  assert.equal(HP.nextPin({ before: placedPin, mapUrl: "https://maps.app.goo.gl/abc" }), null);
  // a followed short link counts as the link's position
  assert.deepEqual(HP.nextPin({ before: placedPin, mapUrl: "https://maps.app.goo.gl/abc", resolved: { lat: 12.9, lng: 101.2 } }), { lat: 12.9, lng: 101.2, pinSource: "link" });
  // a host with no pin and an unreadable new link: nothing to store
  assert.equal(HP.nextPin({ before: { mapUrl: "" }, mapUrl: search }), null);
  // a host with no pin whose unchanged link carries one (saved before the migration read it)
  assert.deepEqual(HP.nextPin({ before: { mapUrl: link }, mapUrl: link }), { lat: 13.0851, lng: 100.9149, pinSource: "link" });
});

test("distance and the Google Maps link for a pin", () => {
  const km = HP.distanceKm({ lat: 13.731, lng: 100.754 }, { lat: 12.85, lng: 101.18 });
  assert.ok(km > 100 && km < 112, `Lat Krabang to Nikhom Phatthana is about 108 km, got ${km}`);
  assert.equal(HP.googleMapsAt({ lat: 13.0851, lng: 100.9149 }), "https://www.google.com/maps/search/?api=1&query=13.085100,100.914900");
});

test("a place's page: the preview map's centre, else the place's pin; nothing else", () => {
  const page = '<meta content="https://maps.google.com/maps/api/staticmap?center=13.0851%2C100.9149&amp;zoom=15&amp;size=900x900" property="og:image">';
  assert.deepEqual(HP.fromPage(page), { lat: 13.0851, lng: 100.9149, exact: false });
  assert.deepEqual(HP.fromPage('...data=!4m2!3d12.7001!4d101.1602...'), { lat: 12.7001, lng: 101.1602, exact: false });
  assert.equal(HP.fromPage("<html>no map here, 13.08 and 100.91 as words</html>"), null);
  assert.equal(HP.fromPage(""), null);
});

test("the function's own patterns match host-pin.js on the same links and pages", () => {
  const fs = require("fs"), path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "..", "supabase", "functions", "resolve-map-link", "index.ts"), "utf8");
  // run the function's fromAddress / fromPage / valid as plain JavaScript (they use no Deno or TypeScript-only parts)
  const body = ["fromAddress", "fromPage", "valid"].map((n) => {
    const at = src.indexOf(`function ${n}(`); const end = src.indexOf("\n}\n", at) + 2;
    return src.slice(at, end).replace(/: string|: number|: \[number, number\] \| null/g, "");
  }).join("\n");
  const fn = new Function(body + "; return { fromAddress, fromPage };")();
  for (const u of ["https://www.google.com/maps/place/X/@13.08,100.91,17z/data=!3d13.0851!4d100.9149", "https://www.google.com/maps/@12.7001,101.1602,15z",
    "https://www.google.com/maps/search/?api=1&query=13.43%2C101.02", "https://www.google.com/maps/place/13.4301,101.0202", "https://maps.google.com/maps?q=Sakuda&ftid=0x3102:0x9a"]) {
    const a = fn.fromAddress(u), b = HP.fromLink(u);
    assert.deepEqual(a, b ? [b.lat, b.lng] : null, u);
  }
  const page = 'x staticmap?center=13.0851%2C100.9149&amp;zoom=15 y';
  assert.deepEqual(fn.fromPage(page), [13.0851, 100.9149]);
});
