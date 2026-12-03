/* The crew page's service worker (registered by crew.html with scope "./crew"). It keeps the page's own
   files on the phone so that the home-screen icon opens with no signal; the last card then comes from
   crew.cache in localStorage, marked "Saved 05:52, may have changed", as it already did in a browser tab.

   Network first, always: with a signal every file comes fresh from the server (the ?v= strings and
   _headers' no-cache rules keep working as before), and each answer refreshes the copy kept here.
   Only with no signal is the kept copy used. Only this site's own GET requests are touched: the database
   (Supabase) and Google Fonts go straight to the network, so nothing from the database is cached here. */
"use strict";
const CACHE = "crew-v1";
const SHELL = ["crew.html", "crew.css", "crew.js", "version.js", "config.js", "vendor/supabase-2.120.0.min.js",
  "crew.webmanifest", "icons/crew-favicon.svg", "icons/crew-apple-touch-180.png", "icons/crew-icon-192.png"];

self.addEventListener("install", (e) => {
  // one file missing (config.js in a test server) must not stop the rest being kept
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("crew-") && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(fetch(req).then((res) => {
    if (res.ok && res.type === "basic") { const copy = res.clone(); caches.open(CACHE).then((c) => c.delete(req, { ignoreSearch: true }).then(() => c.put(req, copy))); }   // one copy per file, the latest ?v=
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true })
    .then((hit) => hit || (req.mode === "navigate" ? caches.match("crew.html", { ignoreSearch: true }) : undefined))
    .then((hit) => hit || Response.error())));
});
