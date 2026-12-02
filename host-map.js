/* The Map: boards, hosts and missions on OpenStreetMap, drawn with Leaflet (vendor/leaflet.min.js,
   loaded the first time a map opens). Three layers over one map:
     crew       Crew today (the default): a bubble per host sized by the people out that day, in the
                host's service-area colour, a dark arc for the night share, a red ! on a short mission;
                hosts close together merge into a group that zooms in on click
     coverage   Coverage and risk: service areas as soft territories with today's headcount, a red
                diamond on a host at risk (few experienced people), an amber triangle on one short today
     engineers  Engineers: each engineer's hosts that day joined in a route, the distance between their
                two farthest, and a dashed line between the hosts of one mission at several hosts
   app.js builds the model (hostMapModel) from the plans, the host records and the experience rule; this
   file only draws it, with the side list, the host card and Place pin. Mounted three ways: the Host tab's
   Map view and the board's Map button ("full", with the side panel) and Overview's Host coverage ("mini").
   Pins come from the host record (lat / lng, see host-pin.js); a host without one is listed under
   "Not on map". */
(function (root) {
  "use strict";

  const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const TILE_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
  const LAYERS = [["crew", "Crew today"], ["coverage", "Coverage"], ["engineers", "Engineers"]];
  const NIGHT = "#2c4466";

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const people = (h, shift = "all") => h.missions.filter((m) => shift === "all" || m.shift === shift).reduce((s, m) => s + m.crew, 0);
  const onShift = (h, shift) => shift === "all" ? h.missions.length > 0 : h.missions.some((m) => m.shift === shift);
  const isShort = (h) => h.missions.some((m) => m.short || m.noCrew);
  const hasPin = (h) => h.lat != null && h.lng != null;
  const radius = (n) => 9 + Math.sqrt(n) * 2.6;
  /* Marker titles and the text inside markers carry host names, which are data: the marker and label panes
     are kept out of the page translator (data-no-i18n) and their few words are translated here instead. */
  const tt = (s) => (root.I18N && root.I18N.t ? root.I18N.t(s) : s);
  const isEnter = (e) => !!(e && e.originalEvent && (e.originalEvent.key === "Enter" || e.originalEvent.keyCode === 13));
  /* ink on a service-area colour: the same light/dark rule as the app's pills */
  function inkOn(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
    if (!m) return "#1f2937";
    const n = parseInt(m[1], 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? "#1f2937" : "#ffffff";
  }

  /* ---------- loading Leaflet once ---------- */
  let loading = null;
  function ensureLeaflet() {
    if (root.L && root.L.map) return Promise.resolve(root.L);
    if (loading) return loading;
    const v = root.APP_VERSION ? "?v=" + encodeURIComponent(root.APP_VERSION) : "";
    loading = new Promise((resolve, reject) => {
      if (!document.querySelector('link[data-leaflet]')) {
        const css = document.createElement("link");
        css.rel = "stylesheet"; css.href = "vendor/leaflet.css" + v; css.dataset.leaflet = "1";
        document.head.appendChild(css);
      }
      const s = document.createElement("script");
      s.src = "vendor/leaflet.min.js" + v;
      s.onload = () => (root.L && root.L.map ? resolve(root.L) : reject(new Error("The map could not start.")));
      s.onerror = () => { loading = null; reject(new Error("The map could not be loaded.")); };
      document.head.appendChild(s);
    });
    return loading;
  }

  /* ---------- geometry ---------- */
  function hull(points) {   // points: [[x, y, ref]] -> convex hull, counter-clockwise
    const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3) return p;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (const q of p.slice().reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  }
  const km = (a, b) => (root.HostPin ? root.HostPin.distanceKm(a, b) : 0);
  function route(hosts) {   // nearest neighbour from the northernmost: a readable line, not an optimal tour
    const left = hosts.slice().sort((a, b) => b.lat - a.lat), out = [left.shift()];
    while (left.length) { const last = out[out.length - 1]; left.sort((a, b) => km(last, a) - km(last, b)); out.push(left.shift()); }
    return out;
  }
  function spread(hosts) { let m = 0; for (const a of hosts) for (const b of hosts) m = Math.max(m, km(a, b)); return m; }

  /* the engineers of a model: id -> { id, name, color, hosts: [host], crew } */
  function engineersOf(hosts) {
    const by = new Map();
    for (const h of hosts) for (const m of h.missions) {
      if (!m.engineer) continue;
      const e = by.get(m.engineer.id) || { ...m.engineer, hosts: [], crew: 0, missions: 0 };
      if (!e.hosts.includes(h)) e.hosts.push(h);
      e.crew += m.crew; e.missions++;
      by.set(m.engineer.id, e);
    }
    return [...by.values()].map((e) => ({ ...e, mapped: e.hosts.filter(hasPin), spread: spread(e.hosts.filter(hasPin)) }));
  }

  /* ---------- the view ---------- */
  function mount(container, opts = {}) {
    const st = {
      mode: opts.mode || "full",                       // "full" (map + side panel) or "mini" (the map alone)
      layer: opts.layer || "crew", shift: "all", sel: null, eng: null, placing: null,
      model: null, fitted: false,
      // Overview: hosts in their board's colour, each board's areas shaded in it, and a card per board
      colorBy: opts.colorBy === "board" ? "board" : "area", cards: !!opts.cards,
      wheel: !!opts.wheel,                             // a "mini" map zooms with the wheel only when asked (Overview's expanded map)
      // a "mini" map with the side panel (Overview's expanded map): a site opens its card in the panel instead of
      // leaving, and a board card or chip narrows only this map (only: the board ids shown, null for all)
      side: opts.mode !== "full" && !!opts.side, sideOpen: opts.sideOpen !== false, only: null, q: "", full: null,
    };
    /* the board a host is drawn for (its first board that day), and that board's colour */
    const boardOf = (h) => (st.model && st.model.boards || []).find((b) => (h.boardIds || []).includes(b.id)) || null;
    const colourOf = (h) => st.colorBy === "board" ? ((boardOf(h) || {}).color || "#94a3b8") : (h.area ? h.area.color : "#cbd5e1");
    container.classList.add("hmap", "hmap-" + st.mode);
    if (st.side) { container.classList.add("hmap-has-side"); container.classList.toggle("is-folded", !st.sideOpen); }
    const hasSide = st.mode === "full" || st.side;
    container.innerHTML = `
      ${st.mode === "full" ? `<div class="hmap-bar">
        <div class="hmap-seg" role="group" aria-label="Map layer">${LAYERS.map(([k, l]) => `<button type="button" data-layer="${k}">${l}</button>`).join("")}</div>
        <div class="hmap-seg hmap-shift" role="group" aria-label="Shift"><button type="button" data-shift="all">Day + Night</button><button type="button" data-shift="day">Day</button><button type="button" data-shift="night">Night</button></div>
        <div class="hmap-date"><button type="button" class="hmap-day" data-day="-1" aria-label="Previous day">‹</button><span class="hmap-date-label"></span><button type="button" class="hmap-day" data-day="1" aria-label="Next day">›</button></div>
      </div>` : ""}
      <div class="hmap-body">
        <div class="hmap-mapcol"><div class="hmap-map" role="application" aria-label="Map of hosts"></div>
          <div class="hmap-place hidden" role="status"></div>
          <div class="hmap-msg hidden"></div>
          ${st.side ? `<button type="button" class="hmap-fold" data-fold aria-expanded="${st.sideOpen}" aria-label="${st.sideOpen ? "Hide the list" : "Show the list"}" title="${st.sideOpen ? "Hide the list" : "Show the list"}">${st.sideOpen ? "›" : "‹"}</button>` : ""}
        </div>
        ${st.mode === "full" ? `<aside class="hmap-side" aria-live="polite"></aside>` : ""}
        ${st.side ? `<aside class="hmap-sidebox"><div class="hmap-side-head">
            <div class="hmap-chips" role="group" aria-label="Boards on the map"></div>
            <div class="hmap-seg hmap-shift" role="group" aria-label="Shift"><button type="button" data-shift="all">Day + Night</button><button type="button" data-shift="day">Day</button><button type="button" data-shift="night">Night</button></div>
            <label class="hmap-search"><span class="sr-only">Search a host</span><input type="search" placeholder="Search a host…" autocomplete="off"></label>
          </div><div class="hmap-side" aria-live="polite"></div></aside>` : ""}
      </div>
      ${st.mode === "full" ? `<div class="hmap-legend"></div>` : ""}`;
    const $ = (s) => container.querySelector(s);
    const mapEl = $(".hmap-map"), side = $(".hmap-side"), chipsEl = $(".hmap-chips"), searchEl = $(".hmap-search input"), placeBar = $(".hmap-place"), msg = $(".hmap-msg");
    let map = null, L = null, layerGroup = null, areaPane = null, placeMarker = null, destroyed = false;

    container.addEventListener("click", (ev) => {
      const b = ev.target.closest("button, [data-host]");
      if (!b || !container.contains(b)) return;
      if (b.dataset.layer) { st.layer = b.dataset.layer; st.eng = null; draw(); if (opts.onLayer) opts.onLayer(st.layer); }
      else if (b.dataset.shift) { st.shift = b.dataset.shift; st.sel = null; draw(); }
      else if (b.dataset.day) { if (opts.onDay) opts.onDay(+b.dataset.day); }
      else if (b.dataset.back !== undefined) { st.sel = null; draw(); }
      else if (b.dataset.eng) { toggleEngineer(b.dataset.eng); }
      else if (b.dataset.place) { startPlacing(b.dataset.place); }
      else if (b.dataset.record) { if (opts.onOpenRecord) opts.onOpenRecord(b.dataset.record); }
      else if (b.dataset.readLinks !== undefined) { if (opts.onReadLinks) opts.onReadLinks(); }
      else if (b.dataset.fit !== undefined) { fitAll(); }
      else if (b.dataset.fold !== undefined) { setFold(!st.sideOpen); }
      else if (b.dataset.only !== undefined) { showOnly(b.dataset.only ? [b.dataset.only] : null, true); }
      else if (b.dataset.openHost) { if (opts.onOpenHost) opts.onOpenHost(b.dataset.openHost); }
      else if (b.dataset.host) { focusHost(b.dataset.host, true); }
    });

    if (searchEl) searchEl.addEventListener("input", () => { st.q = searchEl.value.trim().toLowerCase(); if (!st.sel) drawSide(); });

    /* the side panel of a "mini" map: fold it away for the whole map, or open it (a site's card opens it) */
    function setFold(open) {
      st.sideOpen = !!open;
      container.classList.toggle("is-folded", !st.sideOpen);
      const f = $(".hmap-fold");
      if (f) { f.textContent = st.sideOpen ? "›" : "‹"; f.setAttribute("aria-expanded", String(st.sideOpen)); f.title = tt(st.sideOpen ? "Hide the list" : "Show the list"); f.setAttribute("aria-label", f.title); }
      if (map) requestAnimationFrame(() => { if (map) { map.invalidateSize(); drawMarkers(); } });
    }
    /* only these boards on this map (null: all of them); a board's card picked again shows all */
    function showOnly(ids, fit) {
      const all = ((st.full && st.full.boards) || []).map((b) => b.id);
      let next = ids && ids.length ? ids.filter((id) => all.includes(id)) : null;
      if (next && (next.length === all.length || !next.length)) next = null;
      if (next && st.only && next.length === 1 && st.only.length === 1 && st.only[0] === next[0]) next = null;
      st.only = next;
      applyFilter();
      if (st.sel && !st.model.hosts.some((h) => h.name === st.sel)) st.sel = null;
      draw();
      if (fit) fitAll();
    }
    /* the model this map draws: the whole one, or its missions on the boards shown */
    function applyFilter() {
      const m = st.full;
      if (!m || !st.only) { st.model = m; return; }
      const on = new Set(st.only);
      const hosts = m.hosts.map((h) => {
        const missions = h.missions.filter((x) => on.has(x.boardId));
        return missions.length ? { ...h, missions, boardIds: (h.boardIds || []).filter((id) => on.has(id)) } : null;
      }).filter(Boolean);
      st.model = { ...m, hosts, boards: (m.boards || []).filter((b) => on.has(b.id)), boardCount: on.size };
    }

    function showMsg(text) { msg.textContent = text || ""; msg.classList.toggle("hidden", !text); }

    async function start() {
      try { L = await ensureLeaflet(); } catch (e) { showMsg((e && e.message) || "The map could not be loaded."); return; }
      if (destroyed) return;
      map = L.map(mapEl, { zoomControl: true, attributionControl: true, scrollWheelZoom: st.mode === "full" || st.wheel, worldCopyJump: false, minZoom: 5, maxZoom: 18, zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 120,
        // a "mini" map is made and removed as the Overview redraws: without zoom animation none is left running on a
        // removed map (Leaflet's own error, "_leaflet_pos" of undefined)
        zoomAnimation: st.mode === "full", markerZoomAnimation: st.mode === "full", fadeAnimation: st.mode === "full" })
        .setView([13.2, 100.95], 9);
      L.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_ATTR, crossOrigin: true }).addTo(map);
      // the service areas are drawn in their own pane at one opacity, so where a territory's wide edge
      // overlaps its own fill it does not double up
      areaPane = map.createPane("hmAreas");
      areaPane.style.zIndex = 350;
      areaPane.style.opacity = "0.28";
      layerGroup = L.layerGroup().addTo(map);
      for (const pane of ["markerPane", "tooltipPane"]) map.getPane(pane).setAttribute("data-no-i18n", "");
      if (map.attributionControl) map.attributionControl.getContainer().setAttribute("data-no-i18n", "");
      const Fit = L.Control.extend({ options: { position: "topleft" }, onAdd() {
        const d = L.DomUtil.create("div", "leaflet-bar hmap-fit");
        d.innerHTML = '<a href="#" role="button" title="Show all hosts" aria-label="Show all hosts">⤢</a>';
        L.DomEvent.on(d, "click", (e) => { L.DomEvent.preventDefault(e); fitAll(); });
        L.DomEvent.disableClickPropagation(d);
        return d;
      } });
      map.addControl(new Fit());
      // groups and labels are worked out in screen space: redraw after every zoom (a fit is animated, so the first
      // drawing is measured at the old zoom)
      map.on("zoomend", () => drawMarkers());
      if (st.cards) map.on("moveend", () => drawMarkers());
      map.on("click", (e) => { if (st.placing) movePlace(e.latlng); else if (st.sel && hasSide) { st.sel = null; drawSide(); drawMarkers(); } });
      // the container may have been laid out after the map was made (a tab that just opened): size the map
      // first, then fit the hosts, or the first view is fitted to a box of the wrong size
      requestAnimationFrame(() => { if (!map) return; map.invalidateSize(); if (st.model) draw(); });
    }

    function visibleHosts() {
      const m = st.model;
      if (!m) return [];
      if (st.layer === "coverage") return m.hosts.filter((h) => !h.archived || h.missions.length);
      return m.hosts.filter((h) => onShift(h, st.shift));
    }

    function fitAll() {
      if (!map) return;
      const pts = visibleHosts().filter(hasPin).map((h) => [h.lat, h.lng]);
      const all = pts.length ? pts : (st.model ? st.model.hosts.filter(hasPin).map((h) => [h.lat, h.lng]) : []);
      if (all.length === 1) map.setView(all[0], 13, { animate: false });
      else if (all.length) map.fitBounds(all, { padding: [30, 30], maxZoom: 14, animate: false });
    }

    function focusHost(name, zoom) {
      const h = st.model && st.model.hosts.find((x) => x.name === name);
      if (!h) return;
      st.sel = name;
      if (map && hasPin(h) && zoom) map.setView([h.lat, h.lng], Math.max(map.getZoom(), 13));
      draw();
      if (opts.onSelect) opts.onSelect(name);
    }

    function toggleEngineer(id) {
      st.eng = st.eng === id ? null : id;
      st.sel = null;
      const e = st.eng && engineersOf(visibleHosts()).find((x) => String(x.id) === String(id));
      if (map && e && e.mapped.length) {
        if (e.mapped.length === 1) map.setView([e.mapped[0].lat, e.mapped[0].lng], 13);
        else map.fitBounds(e.mapped.map((h) => [h.lat, h.lng]), { padding: [40, 40], maxZoom: 14 });
      }
      draw();
    }

    /* ---------- Place pin ---------- */
    function startPlacing(name) {
      const h = st.model && st.model.hosts.find((x) => x.name === name);
      if (!h || !map) return;
      st.placing = { name, latlng: hasPin(h) ? L.latLng(h.lat, h.lng) : null };
      if (hasPin(h)) map.setView([h.lat, h.lng], Math.max(map.getZoom(), 15));
      drawPlace();
    }
    function movePlace(latlng) { if (st.placing) { st.placing.latlng = latlng; drawPlace(); } }
    function stopPlacing() {
      st.placing = null;
      if (placeMarker) { placeMarker.remove(); placeMarker = null; }
      placeBar.classList.add("hidden");
      mapEl.classList.remove("is-placing");
    }
    function drawPlace() {
      const p = st.placing;
      mapEl.classList.add("is-placing");
      placeBar.classList.remove("hidden");
      placeBar.innerHTML = `<div class="hmap-place-text"><b>${p.latlng ? "Drag the pin or click the map to move it" : "Click the map where this host is"}</b>
        <span data-no-i18n>${esc(p.name)}</span>${p.latlng ? ` <span class="hmap-coords">${p.latlng.lat.toFixed(5)}, ${p.latlng.lng.toFixed(5)}</span>` : ""}</div>
        <label class="hmap-place-paste"><span class="sr-only">Position or Google Maps link</span><input type="text" class="hmap-paste" placeholder="or paste 13.0851, 100.9149 or a Google Maps link" autocomplete="off"></label>
        <div class="hmap-place-acts"><button type="button" class="btn btn-small" data-cancel-place>Cancel</button><button type="button" class="btn btn-small btn-primary" data-save-place ${p.latlng ? "" : "disabled"}>Save pin</button></div>`;
      placeBar.querySelector("[data-cancel-place]").onclick = () => stopPlacing();
      placeBar.querySelector("[data-save-place]").onclick = async () => {
        if (!st.placing || !st.placing.latlng || !opts.onSavePin) return;
        const { name, latlng } = st.placing;
        const btn = placeBar.querySelector("[data-save-place]");
        btn.disabled = true;
        try { await opts.onSavePin(name, { lat: latlng.lat, lng: latlng.lng }); stopPlacing(); }
        catch (e) { btn.disabled = false; }
      };
      const paste = placeBar.querySelector(".hmap-paste");
      paste.onkeydown = (ev) => {
        if (ev.key !== "Enter") return;
        ev.preventDefault();
        const v = paste.value.trim(), HP = root.HostPin;
        const at = HP && (HP.fromText(v) || HP.fromLink(v));
        if (!at) { paste.setCustomValidity("Not a position or a Google Maps link with one"); paste.reportValidity(); return; }
        paste.setCustomValidity("");
        st.placing.latlng = L.latLng(at.lat, at.lng);
        map.setView(st.placing.latlng, Math.max(map.getZoom(), 15));
        drawPlace();
      };
      if (!p.latlng) { if (placeMarker) { placeMarker.remove(); placeMarker = null; } return; }
      if (!placeMarker) {
        placeMarker = L.marker(p.latlng, { draggable: true, autoPan: true, title: p.name, keyboard: true,
          icon: L.divIcon({ className: "hmap-pin-icon", html: '<span class="hmap-pin"></span>', iconSize: [26, 34], iconAnchor: [13, 33] }) }).addTo(map);
        placeMarker.on("dragend", () => { st.placing.latlng = placeMarker.getLatLng(); drawPlace(); });
      } else placeMarker.setLatLng(p.latlng);
    }

    /* ---------- drawing ---------- */
    function draw() {
      if (st.mode === "full") {
        container.querySelectorAll("[data-layer]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.layer === st.layer)));
        container.querySelectorAll("[data-shift]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.shift === st.shift)));
        const shiftSeg = $(".hmap-shift");
        if (shiftSeg) shiftSeg.classList.toggle("hidden", st.layer !== "crew");
        const dl = $(".hmap-date-label");
        if (dl && st.model) dl.textContent = st.model.dateLabel || "";
        const days = container.querySelectorAll(".hmap-day");
        days.forEach((b) => b.classList.toggle("hidden", !opts.onDay));
        drawLegend();
        drawSide();
      } else if (st.side) {
        container.querySelectorAll("[data-shift]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.shift === st.shift)));
        const shiftSeg = $(".hmap-shift");
        if (shiftSeg) shiftSeg.classList.toggle("hidden", st.layer !== "crew");
        drawChips();
        drawSide();
      }
      if (!map) return;
      if (!st.fitted && st.model && mapEl.clientWidth > 0) { st.fitted = true; map.invalidateSize(); fitAll(); }
      drawMarkers();
    }

    /* the boards on this map, each a chip that shows or hides it (one always stays) */
    function drawChips() {
      if (!chipsEl) return;
      const bs = (st.full && st.full.boards) || [];
      chipsEl.classList.toggle("hidden", bs.length < 2);
      if (bs.length < 2) { chipsEl.innerHTML = ""; return; }
      const on = (id) => !st.only || st.only.includes(id);
      chipsEl.innerHTML = bs.map((b) => `<button type="button" class="hmap-chip${on(b.id) ? " is-on" : ""}" data-chip="${esc(b.id)}" aria-pressed="${on(b.id)}"><i style="background:${esc(b.color)}"></i><span data-no-i18n>${esc(b.name)}</span></button>`).join("")
        + (st.only ? `<button type="button" class="hmap-chip-all" data-only="">All boards</button>` : "");
      chipsEl.querySelectorAll("[data-chip]").forEach((c) => { c.onclick = (ev) => {
        ev.stopPropagation();
        const id = c.dataset.chip, cur = st.only || bs.map((b) => b.id);
        const next = cur.includes(id) ? cur.filter((x) => x !== id) : cur.concat(id);
        if (next.length) showOnly(next, true);
      }; });
    }

    function drawLegend() {
      const lg = $(".hmap-legend");
      if (!lg) return;
      const items = st.layer === "crew"
        ? [['<span class="hmap-k-bub">6</span>', "People at the host (colour: service area)"], ['<span class="hmap-k-night"></span>', "Night share"],
          ['<span class="hmap-k-group">9</span>', "Hosts close together: click to zoom in"], ['<span class="hmap-k-bang">!</span>', "Short today"]]
        : st.layer === "coverage"
          ? [['<span class="hmap-k-area"></span>', "Service area (people today)"], ['<span class="hmap-k-dot"></span>', "Covered"],
            ['<span class="hmap-k-dia"></span>', `At risk: ${st.model ? st.model.riskMax : 2} or fewer experienced`], ['<span class="hmap-k-tri"></span>', "Short today"]]
          : [['<span class="hmap-k-line"></span>', "One engineer's hosts that day"], ['<span class="hmap-k-split"></span>', "Host shared by two engineers"],
            ['<span class="hmap-k-dash"></span>', "One mission at several hosts"]];
      lg.innerHTML = items.map(([k, t]) => `<span>${k}${esc(t)}</span>`).join("")
        + `<span class="hmap-legend-note">Map © OpenStreetMap · straight-line distances</span>`;
    }

    /* permanent name labels, drawn only where they do not overlap one already drawn (zoom in for the rest);
       markers themselves are kept clear too */
    let labelBoxes = [];
    function label(mk, h, offset, cls = "") {
      const p = map.latLngToContainerPoint([h.lat, h.lng]);
      const w = String(h.name).length * 6.6 + 14, x = p.x + offset, box = [x, p.y - 9, w, 18];
      if (labelBoxes.some(([X, Y, W, H]) => box[0] < X + W && box[0] + box[2] > X && box[1] < Y + H && box[1] + box[3] > Y)) return;
      labelBoxes.push(box);
      mk.bindTooltip(esc(h.name), { permanent: true, direction: "right", offset: [offset, 0], className: "hmap-label" + (cls ? " " + cls : "") });
    }
    function drawMarkers() {
      if (!map || !st.model || destroyed) return;
      layerGroup.clearLayers();
      labelBoxes = [];
      if (st.layer === "crew") drawCrew();
      else if (st.layer === "coverage") drawCoverage();
      else drawEngineers();
      if (st.cards) drawCards();
    }

    /* Overview: one card per board, on its busiest area, with the board's numbers (model.boards). A click
       shows only that board (opts.onBoard). */
    function drawCards() {
      const W = mapEl.clientWidth, Hh = mapEl.clientHeight, CARD_W = 170, placed = [];
      for (const b of st.model.boards || []) {
        const hs = st.model.hosts.filter((h) => hasPin(h) && (h.boardIds || []).includes(b.id) && h.missions.length);
        if (!hs.length) continue;
        // beside the board's sites, not on them: on the side of their box with more room, at its middle
        const pts = hs.map((h) => map.latLngToContainerPoint([h.lat, h.lng]));
        const minX = Math.min(...pts.map((q) => q.x)), maxX = Math.max(...pts.map((q) => q.x));
        const midY = (Math.min(...pts.map((q) => q.y)) + Math.max(...pts.map((q) => q.y))) / 2;
        let side = (minX + maxX) / 2 < W / 2 ? "left" : "right";
        if (side === "left" && minX - CARD_W - 30 < 0) side = "right";
        else if (side === "right" && maxX + CARD_W + 30 > W) side = "left";
        const x = side === "left" ? minX - 26 : maxX + 26;
        let y = Math.min(Math.max(midY, 60), Hh - 60);
        // a second card on the same side moves down rather than covering the first
        while (placed.some((q) => q.side === side && Math.abs(q.y - y) < 100)) y += 100;
        placed.push({ side, y });
        const at = map.containerPointToLatLng([x, y]);
        const chips = (b.short ? `<span class="hmap-tag warn">${esc(tt(`${b.short} short`))}</span>` : "")
          + (b.risk ? `<span class="hmap-tag bad">${esc(tt(`${b.risk} at risk`))}</span>` : "");
        const html = `<span class="hmap-bcard is-${side}" style="--c:${esc(b.color)}"><b data-no-i18n>${esc(b.name)}</b>`
          + `<span class="hmap-bc-row"><span><b>${b.util}%</b> ${esc(tt("utilized"))}</span><span><b>${b.out}</b> ${esc(tt("out"))}</span></span>`
          + `<span class="hmap-bc-row"><span><b>${b.missions}</b> ${esc(tt("missions"))}</span><span><b>${hs.length}</b> ${esc(tt("sites"))}</span></span>`
          + (chips ? `<span class="hmap-bc-chips">${chips}</span>` : "") + `</span>`;
        const title = st.side && st.only ? tt("Show all boards") : st.model.boards.length > 1 ? tt(`Show only ${b.name}`) : b.name;
        const mk = L.marker(at, { icon: L.divIcon({ className: "hmap-icon hmap-bcard-icon", html, iconSize: [0, 0], iconAnchor: [0, 0] }),
          title, alt: title, keyboard: true, riseOnHover: true, zIndexOffset: 1000 });
        const pick = () => { if (st.side) showOnly([b.id], true); else if (opts.onBoard) opts.onBoard(b.id); };
        mk.on("click", (e) => { L.DomEvent.stopPropagation(e); pick(); });
        mk.on("keypress", (e) => { if (isEnter(e)) pick(); });
        layerGroup.addLayer(mk);
      }
    }
    /* Overview's Crew today: each board's service areas shaded in the board's colour */
    function drawBoardAreas(list) {
      for (const b of st.model.boards || []) {
        const byArea = new Map();
        for (const h of list) if ((h.boardIds || []).includes(b.id)) { const k = h.area ? h.area.name : ""; (byArea.get(k) || byArea.set(k, []).get(k)).push([h.lat, h.lng]); }
        for (const pts of byArea.values()) {
          const shape = hull(pts);
          const style = { pane: "hmAreas", color: b.color, fillColor: b.color, fillOpacity: 1, opacity: 1, weight: 30, lineJoin: "round", lineCap: "round", interactive: false };
          layerGroup.addLayer(shape.length >= 2 ? L.polygon(shape, style) : L.circleMarker(shape[0], { ...style, radius: 16, weight: 0 }));
        }
      }
    }

    function hostTitle(h) {
      const n = people(h, st.shift);
      return `${h.name}: ${tt(plural(n, "person", "people"))}${isShort(h) ? ", " + tt("short today") : ""}`;
    }
    function addHostMarker(h, icon, title) {
      const mk = L.marker([h.lat, h.lng], { icon, title, keyboard: true, riseOnHover: true, alt: title });
      mk.on("click", (e) => { L.DomEvent.stopPropagation(e); if (st.placing) return; select(h.name); });
      // a marker is focusable (keyboard: true); Enter opens it like a click
      mk.on("keypress", (e) => { if (isEnter(e)) select(h.name); });
      layerGroup.addLayer(mk);
      return mk;
    }
    function select(name) {
      if (st.mode === "mini" && !st.side) { if (opts.onOpenHost) opts.onOpenHost(name); return; }
      st.sel = name;
      if (st.side && !st.sideOpen) setFold(true);
      drawSide(); drawMarkers();
      if (opts.onSelect) opts.onSelect(name);
    }

    /* Crew today: bubbles, grouped by screen distance at this zoom */
    function drawCrew() {
      const list = visibleHosts().filter(hasPin);
      if (st.colorBy === "board") drawBoardAreas(list);
      const items = list.map((h) => { const p = map.latLngToLayerPoint([h.lat, h.lng]); return { h, x: p.x, y: p.y, n: people(h, st.shift), c: colourOf(h) }; });
      const groups = [];
      for (const it of items.sort((a, b) => b.n - a.n)) {
        // in a board's colour, hosts only group with hosts of the same board
        const g = groups.find((c) => (st.colorBy !== "board" || c.c === it.c) && Math.hypot(c.x - it.x, c.y - it.y) < radius(c.n) + radius(it.n) + 6);
        if (g && map.getZoom() < 15) { g.items.push(it); g.n += it.n; }
        else groups.push({ x: it.x, y: it.y, n: it.n, c: it.c, items: [it] });
      }
      for (const g of groups) {
        if (g.items.length === 1) {
          const { h, n } = g.items[0], r = radius(n), night = people(h, "night"), sel = st.sel === h.name;
          const c = colourOf(h);
          const ring = st.shift === "all" && night && n ? `background:conic-gradient(${NIGHT} 0 ${Math.round(night / n * 360)}deg, transparent 0)` : "";
          const html = `<span class="hmap-bub${sel ? " is-sel" : ""}" style="--r:${r}px;--c:${c};--ink:${inkOn(c)}"><span class="hmap-ring" style="${ring}"></span><span class="hmap-core">${n}</span>${isShort(h) ? '<span class="hmap-bang">!</span>' : ""}</span>`;
          const icon = L.divIcon({ className: "hmap-icon", html, iconSize: [2 * r + 8, 2 * r + 8], iconAnchor: [r + 4, r + 4] });
          const mk = addHostMarker(h, icon, hostTitle(h));
          if (sel || map.getZoom() >= 12) label(mk, h, r);
        } else {
          const r = radius(g.n) + 2, hosts = g.items.map((i) => i.h);
          const ll = L.latLngBounds(hosts.map((h) => [h.lat, h.lng])), c = ll.getCenter();
          // the ring is split by service area, by people
          const by = new Map();
          for (const i of g.items) { const k = colourOf(i.h); by.set(k, (by.get(k) || 0) + Math.max(i.n, 0.5)); }
          const tot = [...by.values()].reduce((s, v) => s + v, 0);
          let a = 0; const stops = [...by.entries()].map(([col, v]) => { const s = `${col} ${a}deg ${(a += v / tot * 360)}deg`; return s; }).join(",");
          const short = hosts.some(isShort);
          const html = `<span class="hmap-group" style="--r:${r}px;background:conic-gradient(${stops})"><span class="hmap-core">${g.n}</span>${short ? '<span class="hmap-bang">!</span>' : ""}<span class="hmap-count">${esc(tt(`${hosts.length} hosts`))}</span></span>`;
          const title = `${tt(`${hosts.length} hosts`)}, ${tt(plural(g.n, "person", "people"))}: ${hosts.map((h) => h.name).join(", ")}. ${tt("Zoom in")}`;
          const mk = L.marker(c, { icon: L.divIcon({ className: "hmap-icon", html, iconSize: [2 * r + 8, 2 * r + 8], iconAnchor: [r + 4, r + 4] }), title, alt: title, keyboard: true, riseOnHover: true });
          const zoomIn = () => map.fitBounds(ll.pad(0.4), { maxZoom: 15 });
          mk.on("click", (e) => { L.DomEvent.stopPropagation(e); zoomIn(); });
          mk.on("keypress", (e) => { if (isEnter(e)) zoomIn(); });
          layerGroup.addLayer(mk);
        }
      }
    }

    /* Coverage and risk: territories, then markers by status */
    function drawCoverage() {
      const list = visibleHosts().filter(hasPin), riskMax = st.model.riskMax;
      const byArea = new Map();
      for (const h of list) { const k = h.area ? h.area.name : ""; if (!k) continue; (byArea.get(k) || byArea.set(k, { area: h.area, hosts: [] }).get(k)).hosts.push(h); }
      const areaLabels = [];
      for (const { area, hosts } of byArea.values()) {
        const pts = hosts.map((h) => [h.lat, h.lng]);
        const shape = hull(pts);
        const style = { pane: "hmAreas", color: area.color, fillColor: area.color, fillOpacity: 1, opacity: 1, weight: 34, lineJoin: "round", lineCap: "round", interactive: false };
        layerGroup.addLayer(shape.length >= 2 ? L.polygon(shape, style) : L.circleMarker(shape[0], { ...style, radius: 20, weight: 0 }));
        areaLabels.push({ area, hosts });
      }
      const rank = (h) => (h.atRisk ? 2 : isShort(h) ? 1 : 0);
      const toLabel = [];
      for (const h of list.slice().sort((a, b) => rank(a) - rank(b))) {
        const k = rank(h), sel = st.sel === h.name;
        const shape = k === 2 ? `<span class="hmap-dia"></span>` : k === 1 ? '<span class="hmap-tri"></span>' : '<span class="hmap-dot"></span>';
        const title = `${h.name}${h.atRisk ? ": " + tt(`at risk, ${h.active} experienced on the roster (${riskMax} or fewer)`) : ""}${isShort(h) ? ", " + tt("short today") : ""}`;
        const mk = addHostMarker(h, L.divIcon({ className: "hmap-icon", html: `<span class="hmap-mark${sel ? " is-sel" : ""}">${shape}</span>`, iconSize: [24, 24], iconAnchor: [12, 12] }), title);
        if (k || sel || map.getZoom() >= 12) toLabel.push([mk, h, k, sel]);
      }
      // the selected host and the ones at risk get their names first
      for (const [mk, h, k] of toLabel.sort((a, b) => (b[3] - a[3]) || (b[2] - a[2]))) label(mk, h, 10, k === 2 ? "is-risk" : "");
      // the areas' names last: a host's own name matters more where there is room for only one
      for (const { area, hosts } of areaLabels) {
        const top = hosts.reduce((a, b) => (b.lat > a.lat ? b : a));
        const lng = hosts.reduce((s, h) => s + h.lng, 0) / hosts.length;
        const n = hosts.reduce((s, h) => s + people(h), 0);
        const text = `${area.name} · ${tt(plural(n, "person", "people"))}`, p = map.latLngToContainerPoint([top.lat, lng]);
        // where the label draws: centred on the host, its top 30px above it (iconAnchor below)
        const box = [p.x - text.length * 3.4 - 4, p.y - 32, text.length * 6.8 + 8, 16];
        if (labelBoxes.some(([X, Y, W, H]) => box[0] < X + W && box[0] + box[2] > X && box[1] < Y + H && box[1] + box[3] > Y)) continue;
        labelBoxes.push(box);
        layerGroup.addLayer(L.marker([top.lat, lng], { interactive: false, keyboard: false,
          icon: L.divIcon({ className: "hmap-icon", html: `<span class="hmap-area-lbl">${esc(text)}</span>`, iconSize: [0, 0], iconAnchor: [0, 30] }) }));
      }
    }

    /* Engineers: one route per engineer, pins split between engineers, dashed multi-host missions */
    function drawEngineers() {
      const list = visibleHosts().filter(hasPin), engs = engineersOf(visibleHosts());
      for (const e of engs) {
        if (e.mapped.length < 2) continue;
        const dim = st.eng && String(st.eng) !== String(e.id);
        layerGroup.addLayer(L.polyline(route(e.mapped).map((h) => [h.lat, h.lng]), { color: e.color, weight: st.eng === String(e.id) ? 5 : 3.5, opacity: dim ? 0.12 : 0.85, interactive: false }));
      }
      for (const l of st.model.links || []) {
        const hs = l.hosts.map((n) => list.find((h) => h.name === n)).filter(Boolean);
        if (hs.length < 2) continue;
        const line = L.polyline(hs.map((h) => [h.lat, h.lng]), { color: "#003a66", weight: 2, dashArray: "6 5", opacity: st.eng ? 0.25 : 1 });
        line.bindTooltip(esc(l.number), { sticky: true, className: "hmap-label" });
        layerGroup.addLayer(line);
      }
      for (const h of list) {
        const ids = [...new Set(h.missions.filter((m) => m.engineer).map((m) => String(m.engineer.id)))];
        const cols = ids.map((id) => h.missions.find((m) => m.engineer && String(m.engineer.id) === id).engineer.color);
        if (!cols.length) cols.push("#94a3b8");
        const step = 360 / cols.length, bg = cols.length === 1 ? cols[0] : `conic-gradient(${cols.map((c, i) => `${c} ${i * step}deg ${(i + 1) * step}deg`).join(",")})`;
        const dim = st.eng && !ids.includes(String(st.eng)), sel = st.sel === h.name;
        const names = ids.map((id) => h.missions.find((m) => m.engineer && String(m.engineer.id) === id).engineer.name);
        const mk = addHostMarker(h, L.divIcon({ className: "hmap-icon", html: `<span class="hmap-eng${sel ? " is-sel" : ""}${dim ? " is-dim" : ""}" style="background:${bg}"></span>`, iconSize: [18, 18], iconAnchor: [9, 9] }),
          `${h.name}${names.length ? ": " + names.join(", ") : ""}`);
        if ((st.eng && !dim) || sel || map.getZoom() >= 12) label(mk, h, 8);
      }
    }

    /* ---------- the side panel ---------- */
    const areaPill = (a) => a ? `<span class="hmap-area" style="background:${esc(a.color)};color:${inkOn(a.color)}">${esc(a.name)}</span>` : "";
    function missionRows(h) {
      return h.missions.filter((m) => st.layer !== "crew" || st.shift === "all" || m.shift === st.shift).map((m) => `<div class="hmap-mrow">
        <span class="hmap-mno" data-no-i18n>${esc(m.number)}</span><span class="hmap-mcrew">${m.crew ? plural(m.crew, "person", "people") : '<span class="hmap-tag bad">No crew</span>'}</span>
        <span class="hmap-msub"><span data-no-i18n>${esc(m.customer)}</span><span class="hmap-shift ${m.shift}">${m.shift === "night" ? "Night" : "Day"} ${esc(m.hours)}</span>${m.engineer ? `<span><i class="hmap-edot" style="background:${esc(m.engineer.color)}"></i><span data-no-i18n>${esc(m.engineer.name)}</span></span>` : ""}${m.short ? '<span class="hmap-tag bad">Not enough manpower</span>' : ""}${m.board && st.model.boardCount > 1 ? `<span class="hmap-muted" data-no-i18n>${esc(m.board)}</span>` : ""}</span></div>`).join("");
    }
    function card(h) {
      const n = people(h, st.layer === "crew" ? st.shift : "all");
      const maps = h.mapsHref || (hasPin(h) && root.HostPin ? root.HostPin.googleMapsAt(h) : "");
      const exp = h.experienced == null ? "" : `<div class="hmap-tiles"><div><b class="${h.atRisk ? "bad" : ""}">${h.active}</b><span>experienced</span></div><div><b>${people(h)}</b><span>out today</span></div><div><b>${h.missions.length}</b><span>missions</span></div></div>
        ${h.atRisk ? `<div class="hmap-alert bad">At risk: ${h.active} active ${h.active === 1 ? "person has" : "people have"} ${st.model.expDays} or more days here.</div>` : ""}`;
      return `<button type="button" class="hmap-back" data-back>← All hosts</button>
        <div class="hmap-card"><h4 data-no-i18n>${esc(h.name)}</h4>
          <div class="hmap-meta">${areaPill(h.area)}${h.boards ? `<span data-no-i18n>${esc(h.boards)}</span>` : ""}<span data-no-i18n>${esc(h.location || "")}</span>${!hasPin(h) ? '<span class="hmap-tag warn">Not on map</span>' : h.pinSource === "placed" ? '<span class="hmap-muted">pin placed by hand</span>' : ""}</div>
          ${exp}
          ${h.note ? `<div class="hmap-alert warn" data-no-i18n>${esc(h.note)}</div>` : ""}
          <div class="hmap-sec"><span>${plural(h.missions.length, "mission", "missions")}</span><span>${plural(n, "person", "people")}</span></div>
          <div>${missionRows(h) || '<p class="hmap-muted">No missions on this day.</p>'}</div>
          <div class="hmap-acts">${maps ? `<a class="btn btn-small btn-primary" href="${esc(maps)}" target="_blank" rel="noopener noreferrer">Open in Google Maps ↗</a>` : ""}
            ${opts.canEdit && opts.onSavePin ? `<button type="button" class="btn btn-small" data-place="${esc(h.name)}">${hasPin(h) ? "Move pin" : "Place pin"}</button>` : ""}
            ${opts.onOpenRecord ? `<button type="button" class="btn btn-small" data-record="${esc(h.name)}">Host record</button>` : ""}
            ${st.side && opts.onOpenHost ? `<button type="button" class="btn btn-small" data-open-host="${esc(h.name)}">Open on Host tab</button>` : ""}</div>
        </div>`;
    }
    function row(h, sub, mark, num, label = h.name) {
      if (st.q && !String(label).toLowerCase().includes(st.q) && !String(h.name).toLowerCase().includes(st.q)) return "";
      return `<button type="button" class="hmap-row${st.sel === h.name ? " is-cur" : ""}" data-host="${esc(h.name)}">${mark}<span class="hmap-rname"><span data-no-i18n>${esc(label)}</span><span class="hmap-rsub">${sub}</span></span><span class="hmap-rnum">${num == null ? "" : num}</span></button>`;
    }
    function notOnMap(hosts) {
      const un = hosts.filter((h) => !hasPin(h));
      if (!un.length) return "";
      const readable = un.filter((h) => h.mapUrl).length;
      return `<div class="hmap-sec"><span>Not on map</span><span>${un.length}</span></div>
        ${opts.canEdit && opts.onReadLinks && readable ? `<button type="button" class="btn btn-small hmap-read" data-read-links>Read pins from ${plural(readable, "link", "links")}</button>` : ""}
        <div class="hmap-rows">${un.map((h) => row(h, h.pinNote ? esc(h.pinNote) : h.mapUrl ? (root.HostPin && root.HostPin.isShortLink(h.mapUrl) ? "Phone link, not read yet" : "Link has no position") : h.location ? "No Maps link" : "No location yet", '<span class="hmap-sw is-empty"></span>',
          opts.canEdit && opts.onSavePin ? "" : null)).join("")}</div>`;
    }
    function drawSide() {
      if (!side || !st.model) return;
      const sel = st.sel && st.model.hosts.find((h) => h.name === st.sel);
      if (sel) { side.innerHTML = card(sel); return; }
      const hosts = visibleHosts();
      if (st.layer === "crew") {
        const tot = hosts.reduce((s, h) => s + people(h, st.shift), 0), night = hosts.reduce((s, h) => s + people(h, "night"), 0);
        const max = Math.max(1, ...hosts.map((h) => people(h, st.shift)));
        const sorted = hosts.filter(hasPin).sort((a, b) => people(b, st.shift) - people(a, st.shift) || a.name.localeCompare(b.name));
        side.innerHTML = `<div class="hmap-tiles"><div><b>${tot}</b><span>people out</span></div><div><b>${hosts.length}</b><span>hosts</span></div><div><b>${st.shift === "day" ? "–" : night}</b><span>on night</span></div></div>
          ${hosts.length ? `<div class="hmap-sec"><span>Hosts by people</span><span>${st.shift === "all" ? "Day + Night" : st.shift === "day" ? "Day" : "Night"}</span></div>` : `<p class="hmap-muted">No missions on this day${st.model.boardCount === 1 ? " on this board" : ""}.</p>`}
          <div class="hmap-rows">${sorted.map((h) => row(h, `<span class="hmap-meter"><i style="width:${people(h, st.shift) / max * 100}%"></i></span>`,
            `<span class="hmap-sw" style="background:${esc(colourOf(h))}"></span>`, `${people(h, st.shift)}${isShort(h) ? ' <span class="hmap-tag bad">Short</span>' : ""}`)).join("")}</div>
          ${notOnMap(hosts)}`;
      } else if (st.layer === "coverage") {
        const risk = hosts.filter((h) => h.atRisk).sort((a, b) => a.active - b.active || a.name.localeCompare(b.name));
        const short = hosts.filter(isShort);
        const dia = '<span class="hmap-sw hmap-sw-dia"></span>', tri = '<span class="hmap-sw hmap-sw-tri"></span>';
        const known = hosts.some((h) => h.experienced != null);
        side.innerHTML = `<div class="hmap-tiles"><div><b class="bad">${known ? risk.length : "…"}</b><span>at risk</span></div><div><b class="warn">${short.length}</b><span>short today</span></div><div><b>${hosts.filter((h) => !hasPin(h)).length}</b><span>not on map</span></div></div>
          <div class="hmap-sec"><span>At risk · ${st.model.riskMax} or fewer experienced</span><span>${risk.length}</span></div>
          <div class="hmap-rows">${risk.map((h) => row(h, `${h.active} experienced · ${people(h)} out today`, dia, areaPill(h.area))).join("") || `<p class="hmap-muted">${known ? "None" : "Reading experience…"}</p>`}</div>
          <div class="hmap-sec"><span>Short today</span><span>${short.length}</span></div>
          <div class="hmap-rows">${short.map((h) => { const m = h.missions.find((x) => x.short || x.noCrew); return row(h, m.short ? `<span data-no-i18n>${esc(m.number)}</span> · Not enough manpower` : `<span data-no-i18n>${esc(m.number)}</span> has no crew`, tri, areaPill(h.area)); }).join("") || '<p class="hmap-muted">None</p>'}</div>
          ${(st.model.loans || []).length ? `<div class="hmap-sec"><span>Between boards</span><span>${st.model.loans.reduce((s, l) => s + l.count, 0)}</span></div>${st.model.loans.map((l) => `<p class="hmap-note">${esc(`${plural(l.count, "person", "people")} lent from ${l.from} to ${l.to}`)}</p>`).join("")}` : ""}
          ${notOnMap(hosts)}`;
      } else {
        const engs = engineersOf(hosts).sort((a, b) => b.spread - a.spread || a.name.localeCompare(b.name));
        const cur = st.eng && engs.find((e) => String(e.id) === String(st.eng));
        const kmTag = (e) => { const k = Math.round(e.spread); return e.mapped.length < 2 ? `<span class="hmap-tag">${e.mapped.length ? "1 site" : "not on map"}</span>` : `<span class="hmap-tag ${k >= 60 ? "bad" : k >= 20 ? "warn" : ""}">${k} km</span>`; };
        side.innerHTML = `<div class="hmap-sec"><span>Engineers on this day</span><span>farthest apart</span></div>
          <div class="hmap-rows">${engs.map((e) => `<button type="button" class="hmap-row${cur === e ? " is-cur" : ""}" data-eng="${esc(e.id)}" aria-pressed="${cur === e}"><span class="hmap-sw" style="background:${esc(e.color)}"></span><span class="hmap-rname"><span data-no-i18n>${esc(e.name)}</span><span class="hmap-rsub">${plural(e.hosts.length, "host", "hosts")} · ${plural(e.crew, "person", "people")}${e.hosts.length > e.mapped.length ? ` · ${e.hosts.length - e.mapped.length} not on map` : ""}</span></span><span class="hmap-rnum">${kmTag(e)}</span></button>`).join("") || '<p class="hmap-muted">No missions on this day.</p>'}</div>
          ${cur ? `<div class="hmap-sec"><span data-no-i18n>${esc(cur.name)}</span><button type="button" class="hmap-back" data-eng="${esc(cur.id)}">Show all</button></div>
            <div class="hmap-rows">${cur.hosts.map((h) => row(h, h.missions.filter((m) => m.engineer && String(m.engineer.id) === String(cur.id)).map((m) => `<span data-no-i18n>${esc(m.number)}</span> · ${m.shift === "night" ? "Night" : "Day"}`).join(", "),
              `<span class="hmap-sw" style="background:${h.area ? esc(h.area.color) : "#cbd5e1"}"></span>`, h.missions.filter((m) => m.engineer && String(m.engineer.id) === String(cur.id)).reduce((s, m) => s + m.crew, 0))).join("")}</div>`
            : '<p class="hmap-note">Click an engineer to show only their sites. The distance is the straight line between their two farthest hosts that day.</p>'}
          ${(st.model.links || []).length ? `<div class="hmap-sec"><span>One mission, several hosts</span><span>${st.model.links.length}</span></div><div class="hmap-rows">${st.model.links.map((l) => {
            const hs = l.hosts.map((n) => st.model.hosts.find((h) => h.name === n)).filter(Boolean), mapped = hs.filter(hasPin);
            const d = mapped.length >= 2 ? ` · ${Math.round(spread(mapped))} km` : "";
            return hs.length ? row(hs[0], `${hs.map((h) => `<span data-no-i18n>${esc(h.name)}</span>`).join(" and ")}${d}`, '<span class="hmap-sw is-dash"></span>', "", l.number) : "";
          }).join("")}</div>` : ""}`;
      }
    }

    start();
    return {
      update(model) { st.full = model; applyFilter(); if (st.sel && !model.hosts.some((h) => h.name === st.sel)) st.sel = null; draw(); },
      focus(name) { focusHost(name, true); },
      place(name) { if (map) startPlacing(name); else setTimeout(() => this.place(name), 200); },
      setLayer(layer) { if (st.layer === layer) return; st.layer = layer; st.eng = null; draw(); },
      get layer() { return st.layer; },
      resize() { if (map) map.invalidateSize(); },
      setWheel(on) { st.wheel = !!on; if (map && st.mode !== "full") map.scrollWheelZoom[on ? "enable" : "disable"](); },
      fit() { fitAll(); },
      destroy() { destroyed = true; if (map) { try { map.stop(); map.off(); map.remove(); } catch (e) { /* already gone */ } } map = null; container.innerHTML = ""; container.classList.remove("hmap", "hmap-" + st.mode); },
    };
  }

  /* the legend of a layer, for a page that draws its own controls around "mini" maps (Overview) */
  function legendHtml(layer, { riskMax = 2, boards = null } = {}) {
    const items = layer === "crew"
      ? (boards ? boards.map((b) => [`<span class="hmap-k-dot" style="background:${esc(b.color)}"></span>`, b.name, true]).concat([['<span class="hmap-k-bub">6</span>', "Sites sized by people out"]])
          : [['<span class="hmap-k-bub">6</span>', "People at the host (colour: service area)"]])
        .concat([['<span class="hmap-k-group">9</span>', "Hosts close together: click to zoom in"], ['<span class="hmap-k-bang">!</span>', "Short today"]])
      : layer === "coverage"
        ? [['<span class="hmap-k-area"></span>', "Service area (people today)"], ['<span class="hmap-k-dot"></span>', "Covered"],
          ['<span class="hmap-k-dia"></span>', `At risk: ${riskMax} or fewer experienced`], ['<span class="hmap-k-tri"></span>', "Short today"]]
        : [['<span class="hmap-k-line"></span>', "One engineer's hosts that day"], ['<span class="hmap-k-split"></span>', "Host shared by two engineers"],
          ['<span class="hmap-k-dash"></span>', "One mission at several hosts"]];
    return items.map(([k, t, data]) => `<span>${k}${data ? `<span data-no-i18n>${esc(t)}</span>` : esc(t)}</span>`).join("")
      + `<span class="hmap-legend-note">Map © OpenStreetMap · straight-line distances</span>`;
  }

  const api = { mount, ensureLeaflet, engineersOf, legendHtml, LAYERS };
  root.HostMap = api;
})(typeof window !== "undefined" ? window : globalThis);
