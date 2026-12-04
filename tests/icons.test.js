/* The app icon, web manifest and loading screen are wired together by hand in
   index.html; this catches a renamed or missing file, a manifest pointing at
   nothing, and the loading screen losing its version line.
     node --test tests/icons.test.js */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const exists = (rel) => fs.existsSync(path.join(ROOT, rel.split("?")[0]));
const pngSize = (rel) => {
  const b = fs.readFileSync(path.join(ROOT, rel));
  assert.equal(b.toString("latin1", 1, 4), "PNG", rel + " must be a PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

test("every icon index.html links exists, at the size it claims", () => {
  const links = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*>/g)].map((m) => m[0]);
  assert.ok(links.length >= 4, "svg + png favicons + apple touch icon, found " + links.length);
  for (const tag of links) {
    const href = /href="([^"]+)"/.exec(tag)[1];
    assert.ok(exists(href), href + " is linked but missing");
    const size = /sizes="(\d+)x(\d+)"/.exec(tag);
    if (size) assert.deepEqual(pngSize(href.split("?")[0]), [+size[1], +size[2]], href);
  }
});

test("the manifest is linked and each of its icons exists at its stated size", () => {
  assert.match(html, /<link rel="manifest" href="manifest\.webmanifest/);
  const man = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.webmanifest"), "utf8"));
  assert.equal(man.background_color, "#003a66");
  assert.ok(man.icons.some((i) => i.sizes === "192x192") && man.icons.some((i) => i.sizes === "512x512"));
  assert.ok(man.icons.some((i) => i.purpose === "maskable"), "an Android adaptive icon");
  assert.equal(man.name, "Manpower Board", "the name a phone or desktop install shows");
  assert.equal(man.short_name, "Manpower Board");
  for (const i of man.icons) {
    assert.ok(exists(i.src), i.src + " is in the manifest but missing");
    const [w, h] = i.sizes.split("x").map(Number);
    assert.deepEqual(pngSize(i.src), [w, h], i.src);
  }
});

test("iOS gets the same home-screen name as the manifest", () => {
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="Manpower Board">/);
});

test("the loading screen is the first thing in <body>, shows the version, and is dismissed by app.js", () => {
  const body = html.slice(html.indexOf("<body>"));
  assert.ok(/^<body>\s*(<!--[\s\S]*?-->\s*)?<div id="splash"/.test(body), "#splash must open the body so it paints first");
  const splash = /<div id="splash"[\s\S]*?<img class="splash-logo"[^>]*>\s*<\/div>/.exec(body);
  assert.ok(splash, "splash block");
  assert.match(splash[0], /Version <span data-app-version><\/span>/, "version line under the name");
  const tiles = splash[0].match(/<i\b[^>]*>/g) || [];
  assert.equal(tiles.length, 4, "the app icon's four tiles");
  assert.equal(tiles.filter((t) => /class="g"/.test(t)).length, 1, "one of them green");
  assert.ok(splash[0].indexOf("splash-grid") < splash[0].indexOf("splash-version"), "the version sits below the icon");
  assert.ok(body.indexOf('src="version.js') < body.indexOf("planning.js"), "version.js loads early so the version shows on first paint");
  const app = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
  assert.match(app, /finally \{\s*hideSplash\(\)/, "main() must dismiss the splash even if boot() throws");
});

/* The crew page (crew.html) installs as its own app: its own icons (icons/crew-*) and manifest, so the
   home screen shows "มิชชั่น" in green beside the board's blue Manpower Board. */
const crew = fs.readFileSync(path.join(ROOT, "crew.html"), "utf8");

test("every icon crew.html links exists, at the size it claims, and none is the board's", () => {
  const links = [...crew.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*>/g)].map((m) => m[0]);
  assert.ok(links.length >= 3, "svg + png favicon + apple touch icon, found " + links.length);
  for (const tag of links) {
    const href = /href="([^"]+)"/.exec(tag)[1];
    assert.match(href, /^icons\/crew-/, href + " should be one of the crew icons");
    assert.ok(exists(href), href + " is linked but missing");
    const size = /sizes="(\d+)x(\d+)"/.exec(tag);
    if (size) assert.deepEqual(pngSize(href.split("?")[0]), [+size[1], +size[2]], href);
  }
});

test("the crew manifest is linked, opens the crew page, and each of its icons exists at its stated size", () => {
  assert.match(crew, /<link rel="manifest" href="crew\.webmanifest/);
  const man = JSON.parse(fs.readFileSync(path.join(ROOT, "crew.webmanifest"), "utf8"));
  assert.equal(man.name, "มิชชั่นของฉัน");
  assert.equal(man.short_name, "มิชชั่น", "short enough for a home screen");
  assert.equal(man.start_url, "crew.html");
  assert.ok(new URL(man.start_url, "https://x/").pathname.startsWith(new URL(man.scope, "https://x/").pathname), "start_url inside scope");
  assert.equal(man.display, "standalone");
  assert.ok(man.icons.some((i) => i.purpose === "maskable"), "an Android adaptive icon");
  for (const i of man.icons) {
    assert.match(i.src, /^icons\/crew-/);
    assert.ok(exists(i.src), i.src + " is in the manifest but missing");
    const [w, h] = i.sizes.split("x").map(Number);
    assert.deepEqual(pngSize(i.src), [w, h], i.src);
  }
  assert.match(crew, /<meta name="apple-mobile-web-app-title" content="มิชชั่น">/, "iOS gets the same short name");
  assert.ok(exists("crew-sw.js"), "the service worker crew.html registers");
});
