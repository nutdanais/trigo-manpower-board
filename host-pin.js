/* Where a host is on the map (the Map view, the host form's pin): reading a pin out of the Google
   Maps link a planner pasted, and deciding what a save keeps.

   Pure logic, no DOM and no database: cloud.js stores lat / lng / pin_source on the host, app.js and
   host-map.js draw it, and the tests (node) run it on real link shapes. The same patterns, in the same
   order, are in supabase/migration-2026-12-01-host-pins.sql, which reads the links already saved. */
(function (root) {
  "use strict";

  const SHORT_HOSTS = ["maps.app.goo.gl", "goo.gl", "g.co"];

  const num = (s) => Number(String(s).trim());
  const valid = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  const pin = (lat, lng, exact) => (valid(lat, lng) ? { lat: round(lat), lng: round(lng), exact } : null);
  /* 6 decimals is about 10 cm: more than a link carries, and it keeps stored values tidy */
  const round = (v) => Math.round(v * 1e6) / 1e6;

  function parseUrl(u) {
    try { return new URL(String(u || "").trim()); } catch (e) { return null; }
  }

  /* A short link from the phone's Share button: its text holds no position, only a server can
     follow it (cloud.resolveMapLink). */
  function isShortLink(u) {
    const url = parseUrl(u);
    if (!url || !/^https?:$/.test(url.protocol)) return false;
    const host = url.hostname.toLowerCase();
    if (host === "maps.app.goo.gl") return true;
    if (host === "goo.gl") return /^\/maps\//.test(url.pathname);
    if (host === "g.co") return /^\/kgs\//.test(url.pathname);
    return false;
  }

  /* The pin a Google Maps link carries, or null.
       { lat, lng, exact }   exact: true for the place's own pin (!3d…!4d…) or coordinates written as the
                             search, false for the map's centre (@lat,lng), which is usually the place but
                             can be off when someone panned before copying the link.
     Also reads through Google's consent page (consent.google.com/…?continue=<the real link>), which is
     where a short link lands when it is followed from a server in Europe. */
  function fromLink(u) {
    const raw = String(u || "").trim();
    if (!raw) return null;
    const url = parseUrl(raw);
    if (url && /(^|\.)consent\.google\./i.test(url.hostname)) {
      const next = url.searchParams.get("continue");
      return next ? fromLink(next) : null;
    }
    const s = raw.replace(/%2C/gi, ",");
    let m = s.match(/!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/);
    if (m) return pin(num(m[1]), num(m[2]), true);
    m = s.match(/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/);
    if (m) return pin(num(m[1]), num(m[2]), false);
    m = s.replace(/\+/g, "").match(/[?&](?:q|query|ll|center|destination)=(?:loc:)?(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/);
    if (m) return pin(num(m[1]), num(m[2]), true);
    // google.com/maps/place/13.0851,100.9149 and /maps/search/13.0851,+100.9149
    m = s.replace(/\+/g, "").match(/\/maps\/(?:place|search)\/(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/);
    if (m) return pin(num(m[1]), num(m[2]), true);
    return null;
  }

  /* A place's position in Google's own page for it: the preview map it is centred on
     (<meta content=".../staticmap?center=13.0851%2C100.9149&..." property="og:image">), else the place's pin.
     The resolve-map-link function reads it this way for a phone link that lands on ".../maps?q=<name>&ftid=...",
     an address that names the place but holds no position. */
  function fromPage(html) {
    const s = String(html || "");
    const m = s.match(/staticmap\?center=(-?\d{1,2}\.\d+)(?:%2C|,)(-?\d{1,3}\.\d+)/i) || s.match(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/);
    return m ? pin(num(m[1]), num(m[2]), false) : null;
  }

  /* "13.0851, 100.9149" typed or pasted as a position (the Place pin box accepts it) */
  function fromText(t) {
    const m = String(t || "").trim().match(/^(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)$/);
    return m ? pin(num(m[1]), num(m[2]), true) : null;
  }

  /* What a host save stores, given what the record had and what the form now says.
       before   { mapUrl, lat, lng, pinSource }   the record as loaded (lat null = no pin)
       mapUrl   the link in the form now
       placed   { lat, lng } when the planner put or moved the pin in this edit, else null
       resolved { lat, lng } read by following a short link in this edit, else null
     Returns { lat, lng, pinSource } (all null = no pin), or null when nothing about the pin changes.
     The rules:
       - a pin placed by hand in this edit always wins;
       - a changed link that carries a position (or a short link that was followed) replaces the pin;
       - a changed link with no position clears a pin that came from the old link (it would point at
         the old place) but keeps one a planner placed;
       - an unchanged link changes nothing. */
  function nextPin({ before = {}, mapUrl = "", placed = null, resolved = null } = {}) {
    if (placed && valid(placed.lat, placed.lng)) return { lat: round(placed.lat), lng: round(placed.lng), pinSource: "placed" };
    const oldUrl = String(before.mapUrl || "").trim(), newUrl = String(mapUrl || "").trim();
    const hadPin = before.lat != null && before.lng != null;
    if (oldUrl === newUrl && hadPin) return null;
    const read = (resolved && valid(resolved.lat, resolved.lng) ? resolved : null) || fromLink(newUrl);
    if (read) {
      if (hadPin && before.lat === round(read.lat) && before.lng === round(read.lng) && before.pinSource === "link") return null;
      return { lat: round(read.lat), lng: round(read.lng), pinSource: "link" };
    }
    if (oldUrl === newUrl) return null;
    if (hadPin && before.pinSource === "placed") return null;
    return hadPin ? { lat: null, lng: null, pinSource: null } : null;
  }

  /* straight-line distance in km (haversine), for "how far apart" on the Engineers layer */
  function distanceKm(a, b) {
    const R = 6371, r = Math.PI / 180;
    const dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r;
    const x = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
  }

  /* the link "Open in Google Maps" uses for a pin: Google opens the map at that point */
  function googleMapsAt(p) {
    return "https://www.google.com/maps/search/?api=1&query=" + p.lat.toFixed(6) + "," + p.lng.toFixed(6);
  }

  const api = { SHORT_HOSTS, fromLink, fromPage, fromText, isShortLink, nextPin, distanceKm, googleMapsAt, valid };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.HostPin = api;
})(typeof window !== "undefined" ? window : globalThis);
