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
   "Not on map", and drawn hollow at its service area's base when the area has one ("approximate").
   A fourth layer, manpower, draws each service area's roster at the area's base (model.manpower, built by
   area-map.js): a bubble sized by people with a ring split by contract or by status, an optional line to each
   host its people work at in another area, reach rings, a red edge where the area's hosts ask for more people
   than it has, and an area card. It is offered where the page passes it in `layers` (Overview, Manpower tab).
   A model with `period` holds per-day averages over a range (Overview, for roles with History). */
(function (root) {
  "use strict";

  const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const TILE_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
  const LAYERS = [["crew", "Crew today"], ["coverage", "Coverage"], ["engineers", "Engineers"]];
  const MANPOWER = ["manpower", "Manpower"];
  const ALL_LAYERS = LAYERS.concat([MANPOWER]);
  // the ring's colours: the app's own (styles.css), with the same values as a fallback
  const C_PERM = "var(--chart-permanent, #2a78d6)", C_OC = "var(--chart-oncall, #eb6834)";
  const STATUS_C = [["mission", "On mission", "var(--chart-assigned, #2a78d6)"], ["standby", "Standby", "var(--chart-standby, #e34948)"],
    ["leave", "Leave", "var(--chart-leave, #eda100)"], ["free", "On-call free", "var(--oncall-free, #f2a07b)"], ["holiday", "Day off", "var(--stat-hol, #7c6fd0)"]];
  const NIGHT = "#2c4466";

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // over a period a host carries its average people a day (avg) instead of the day's missions
  const people = (h, shift = "all") => h.avg != null ? h.avg : h.missions.filter((m) => shift === "all" || m.shift === shift).reduce((s, m) => s + m.crew, 0);
  const onShift = (h, shift) => h.avg != null ? h.avg > 0 : shift === "all" ? h.missions.length > 0 : h.missions.some((m) => m.shift === shift);
  const isShort = (h) => h.missions.some((m) => m.short || m.noCrew);
  const hasPin = (h) => h.lat != null && h.lng != null;
  const exact = (h) => hasPin(h) && !h.approx;          // its own pin, not its area's base
  const fmtN = (v) => (v == null ? "–" : Number.isInteger(v) ? String(v) : (Math.round(v * 10) / 10).toFixed(1));
  const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);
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
    // an approximate pin (the area's base) is left out of the distance: it would make it up
    return [...by.values()].map((e) => ({ ...e, mapped: e.hosts.filter(exact), spread: spread(e.hosts.filter(exact)) }));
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
      layers: opts.layers || LAYERS,                   // the layers the full bar offers
      // the Manpower layer: the ring's split, the lines to hosts in other areas, the reach rings; the area picked
      mp: { split: opts.mp && opts.mp.split === "status" ? "status" : "contract", lines: !!(opts.mp && opts.mp.lines), rings: !!(opts.mp && opts.mp.rings) },
      selArea: null, selGroup: null, mpSort: null,   // a merged bubble's areas (ids) in the panel; the area list's sort (null: the default)
    };
    /* the board a host is drawn for (its first board that day), and that board's colour */
    const boardOf = (h) => (st.model && st.model.boards || []).find((b) => (h.boardIds || []).includes(b.id)) || null;
    const colourOf = (h) => st.colorBy === "board" ? ((boardOf(h) || {}).color || "#94a3b8") : (h.area ? h.area.color : "#cbd5e1");
    container.classList.add("hmap", "hmap-" + st.mode);
    if (st.side) { container.classList.add("hmap-has-side"); container.classList.toggle("is-folded", !st.sideOpen); }
    const hasSide = st.mode === "full" || st.side;
    container.innerHTML = `
      ${st.mode === "full" ? `<div class="hmap-bar">
        <div class="hmap-seg${st.layers.length < 2 ? " hidden" : ""}" role="group" aria-label="Map layer">${st.layers.map(([k, l]) => `<button type="button" data-layer="${k}">${l}</button>`).join("")}</div>
        <div class="hmap-seg hmap-shift" role="group" aria-label="Shift"><button type="button" data-shift="all">Day + Night</button><button type="button" data-shift="day">Day</button><button type="button" data-shift="night">Night</button></div>
        <div class="hmap-date"><button type="button" class="hmap-day" data-day="-1" aria-label="Previous day">‹</button><span class="hmap-date-label"></span><button type="button" class="hmap-day" data-day="1" aria-label="Next day">›</button></div>
      </div>` : ""}
      <div class="hmap-body">
        <div class="hmap-mapcol"><div class="hmap-map" role="application" aria-label="Map of hosts"></div>
          <div class="hmap-place hidden" role="status"></div>
          <div class="hmap-msg hidden"></div>
          <div class="hmap-mpctl hidden"></div>
          <div class="hmap-empty hidden" role="status"></div>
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
      if (b.dataset.layer) { if (b.disabled) return; st.layer = b.dataset.layer; st.eng = null; draw(); if (opts.onLayer) opts.onLayer(st.layer); }
      else if (b.dataset.mpSplit) { st.mp.split = b.dataset.mpSplit; draw(); if (opts.onMp) opts.onMp({ ...st.mp }); }
      else if (b.dataset.mpToggle) { st.mp[b.dataset.mpToggle] = !st.mp[b.dataset.mpToggle]; draw(); if (opts.onMp) opts.onMp({ ...st.mp }); }
      else if (b.dataset.area !== undefined) { pickArea(b.dataset.area); }
      else if (b.dataset.backArea !== undefined) { st.selArea = null; st.selGroup = null; draw(); }
      else if (b.dataset.mpSort) { st.mpSort = b.dataset.mpSort; drawSide(); }
      else if (b.dataset.showPeople !== undefined) { if (opts.onShowPeople) opts.onShowPeople(b.dataset.showPeople); }
      else if (b.dataset.openAreas !== undefined) { if (opts.onOpenAreas) opts.onOpenAreas(); }
      else if (b.dataset.person) { if (opts.onOpenPerson) opts.onOpenPerson(b.dataset.person); }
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
      if (st.layer === "manpower" && mpModel()) {
        const mp = mpModel(), pa = mp.areas.filter((a) => hasPin(a) && (a.people > 0 || a.demand > 0));
        const pts = pa.map((a) => [a.lat, a.lng]).concat(st.mp.lines ? mp.flows.filter(hasPin).map((f) => [f.lat, f.lng]) : [], (mp.personLines || []).filter(hasPin).map((f) => [f.lat, f.lng]));
        const all = pts.length ? pts : mp.areas.filter(hasPin).map((a) => [a.lat, a.lng]);
        if (all.length === 1) { map.setView(all[0], 11, { animate: false }); return; }
        if (all.length) { map.fitBounds(all, { padding: [50, 50], maxZoom: 13, animate: false }); return; }
      }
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
      const e = st.eng && (st.model && st.model.period ? periodEngineers() : engineersOf(visibleHosts())).find((x) => String(x.id) === String(id));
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
      st.placing = { name, latlng: exact(h) ? L.latLng(h.lat, h.lng) : null };
      // no pin of its own: start at its area's base, close enough that placing it is one click
      if (exact(h)) map.setView([h.lat, h.lng], Math.max(map.getZoom(), 15));
      else if (h.approx) map.setView([h.lat, h.lng], 13);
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
        container.querySelectorAll("[data-layer]").forEach((b) => { const off = !!(st.model && st.model.period) && b.dataset.layer === "coverage"; b.disabled = off; b.title = off ? tt("Today only") : ""; });
        const shiftSeg = $(".hmap-shift");
        if (shiftSeg) shiftSeg.classList.toggle("hidden", st.layer !== "crew" || !!(st.model && st.model.period));
        const dl = $(".hmap-date-label");
        if (dl && st.model) dl.textContent = st.model.dateLabel || "";
        const days = container.querySelectorAll(".hmap-day");
        days.forEach((b) => b.classList.toggle("hidden", !opts.onDay));
        drawLegend();
        drawSide();
      } else if (st.side) {
        container.querySelectorAll("[data-shift]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.shift === st.shift)));
        const shiftSeg = $(".hmap-shift");
        if (shiftSeg) shiftSeg.classList.toggle("hidden", st.layer !== "crew" || !!(st.model && st.model.period));
        if (searchEl) searchEl.closest(".hmap-search").classList.toggle("hidden", st.layer === "manpower");
        drawChips();
        drawSide();
      }
      drawMpCtl();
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
      if (st.layer === "manpower") { lg.innerHTML = legendHtml("manpower", { split: st.mp.split, lines: st.mp.lines, rings: st.mp.rings }); return; }
      const items = st.layer === "crew"
        ? [['<span class="hmap-k-bub">6</span>', st.model && st.model.period ? "People a day at the host (average)" : "People at the host (colour: service area)"], ['<span class="hmap-k-night"></span>', "Night share"],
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
      else if (st.layer === "manpower") drawManpower();
      else drawEngineers();
      if (st.cards && st.layer !== "manpower") drawCards();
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
      return `${h.name}: ${tt(plural(fmtN(n), "person", "people"))}${st.model && st.model.period ? " " + tt("a day") : ""}${isShort(h) ? ", " + tt("short today") : ""}${h.approx ? ", " + tt("approximate") : ""}`;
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
          const html = `<span class="hmap-bub${sel ? " is-sel" : ""}${h.approx ? " is-approx" : ""}" style="--r:${r}px;--c:${c};--ink:${inkOn(c)}"><span class="hmap-ring" style="${ring}"></span><span class="hmap-core">${fmtN(n)}</span>${isShort(h) ? '<span class="hmap-bang">!</span>' : ""}</span>`;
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
          const html = `<span class="hmap-group" style="--r:${r}px;background:conic-gradient(${stops})"><span class="hmap-core">${fmtN(g.n)}</span>${short ? '<span class="hmap-bang">!</span>' : ""}<span class="hmap-count">${esc(tt(`${hosts.length} hosts`))}</span></span>`;
          const title = `${tt(`${hosts.length} hosts`)}, ${tt(plural(fmtN(g.n), "person", "people"))}: ${hosts.map((h) => h.name).join(", ")}. ${tt("Zoom in")}`;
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
      for (const h of list) { const k = h.area ? h.area.name : ""; if (!k || h.approx) continue; (byArea.get(k) || byArea.set(k, { area: h.area, hosts: [] }).get(k)).hosts.push(h); }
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
        const mk = addHostMarker(h, L.divIcon({ className: "hmap-icon", html: `<span class="hmap-mark${sel ? " is-sel" : ""}${h.approx ? " is-approx" : ""}">${shape}</span>`, iconSize: [24, 24], iconAnchor: [12, 12] }), title);
        if (k || sel || map.getZoom() >= 12) toLabel.push([mk, h, k, sel]);
      }
      // the selected host and the ones at risk get their names first
      for (const [mk, h, k] of toLabel.sort((a, b) => (b[3] - a[3]) || (b[2] - a[2]))) label(mk, h, 10, k === 2 ? "is-risk" : "");
      // the areas' names last: a host's own name matters more where there is room for only one
      for (const { area, hosts } of areaLabels) {
        const top = hosts.reduce((a, b) => (b.lat > a.lat ? b : a));
        const lng = hosts.reduce((s, h) => s + h.lng, 0) / hosts.length;
        const n = hosts.reduce((s, h) => s + people(h), 0);
        const text = `${area.name} · ${tt(plural(fmtN(n), "person", "people"))}`, p = map.latLngToContainerPoint([top.lat, lng]);
        // where the label draws: centred on the host, its top 30px above it (iconAnchor below)
        const box = [p.x - text.length * 3.4 - 4, p.y - 32, text.length * 6.8 + 8, 16];
        if (labelBoxes.some(([X, Y, W, H]) => box[0] < X + W && box[0] + box[2] > X && box[1] < Y + H && box[1] + box[3] > Y)) continue;
        labelBoxes.push(box);
        layerGroup.addLayer(L.marker([top.lat, lng], { interactive: false, keyboard: false,
          icon: L.divIcon({ className: "hmap-icon", html: `<span class="hmap-area-lbl">${esc(text)}</span>`, iconSize: [0, 0], iconAnchor: [0, 30] }) }));
      }
    }

    /* Engineers: one route per engineer, pins split between engineers, dashed multi-host missions */
    /* the engineers over a period (model.periodEngineers, from app.js): each with its hosts, the host records joined in
       for their pins; mapped: the hosts with a pin of their own; spread: the km between the two farthest */
    function periodEngineers() {
      const byName = new Map((st.model.hosts || []).map((h) => [h.name, h]));
      return (st.model.periodEngineers || []).map((e) => {
        const hosts = e.hosts.map((x) => ({ ...x, host: byName.get(x.name) || null }));
        const mapped = hosts.filter((x) => x.host && exact(x.host)).map((x) => x.host);
        return { ...e, hosts, mapped, spread: spread(mapped) };
      });
    }
    /* Engineers over a period: each one's hosts joined in a route; the engineer picked shows bubbles sized by the
       average people a day at each host on their missions, labelled with the days that had work there */
    function drawEngineersPeriod() {
      const engs = periodEngineers(), cur = st.eng && engs.find((e) => String(e.id) === String(st.eng));
      for (const e of engs) {
        if (e.mapped.length < 2) continue;
        const dim = cur && cur !== e;
        layerGroup.addLayer(L.polyline(route(e.mapped).map((h) => [h.lat, h.lng]), { color: e.color, weight: cur === e ? 5 : 3, opacity: dim ? 0.1 : 0.8, interactive: false }));
      }
      if (cur) {
        for (const x of cur.hosts.slice().sort((a, b) => b.avg - a.avg)) {
          const h = x.host;
          if (!h || !hasPin(h)) continue;
          const r = Math.max(9, radius(x.avg) - 2);
          const html = `<span class="hmap-engbub${h.approx ? " is-approx" : ""}" style="--r:${r}px;--c:${esc(cur.color)}"><span class="hmap-core">${fmtN(x.avg)}</span></span>`;
          const title = `${h.name}: ${fmtN(x.avg)} ${tt("people a day")} · ${tt(plural(x.days, "day with work", "days with work"))}`;
          const mk = addHostMarker(h, L.divIcon({ className: "hmap-icon", html, iconSize: [2 * r + 8, 2 * r + 8], iconAnchor: [r + 4, r + 4] }), title);
          label(mk, { ...h, name: `${h.name} · ${tt(`${x.days} d`)}` }, r + 2);
        }
        return;
      }
      const at = new Map();
      for (const e of engs) for (const x of e.hosts) if (x.host && hasPin(x.host)) { const k = x.host.name; (at.get(k) || at.set(k, { h: x.host, engs: [] }).get(k)).engs.push(e); }
      for (const { h, engs: es } of at.values()) {
        const step = 360 / es.length, bg = es.length === 1 ? es[0].color : `conic-gradient(${es.map((e, i) => `${e.color} ${i * step}deg ${(i + 1) * step}deg`).join(",")})`;
        const mk = addHostMarker(h, L.divIcon({ className: "hmap-icon", html: `<span class="hmap-eng${st.sel === h.name ? " is-sel" : ""}" style="background:${bg}"></span>`, iconSize: [18, 18], iconAnchor: [9, 9] }),
          `${h.name}: ${es.map((e) => e.name).join(", ")}`);
        if (st.sel === h.name || map.getZoom() >= 12) label(mk, h, 8);
      }
    }
    function drawEngineers() {
      if (st.model.period) { drawEngineersPeriod(); return; }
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

    /* ---------- Manpower: each service area's people at its base ---------- */
    function mpModel() { return (st.model && st.model.manpower) || null; }
    /* the ring's parts, as shares of the area's people */
    function mpSegs(a) {
      if (!a.people) return [];
      return st.mp.split === "status"
        ? STATUS_C.map(([k, , c]) => [a.status[k] / a.people, c])
        : [[a.perm / a.people, C_PERM], [a.oncall / a.people, C_OC]];
    }
    function conic(segs) {
      let at = 0;
      const stops = segs.filter((x) => x[0] > 0).map(([f, c]) => `${c} ${(at * 360).toFixed(1)}deg ${((at += f) * 360).toFixed(1)}deg`);
      return `conic-gradient(${stops.join(",") || "#cbd5e1 0deg 360deg"})`;
    }
    function pickArea(id) {
      // the small Overview map: an area opens its people on the Manpower tab
      if (st.mode === "mini" && !st.side) { if (opts.onShowPeople) opts.onShowPeople(id); return; }
      st.selArea = st.selArea === id ? null : id;
      if (st.selArea) st.selGroup = null;
      if (st.side && !st.sideOpen) setFold(true);
      drawSide(); drawMarkers();
      const a = st.selArea && mpModel() && mpModel().areas.find((x) => x.id === st.selArea);
      // no animation: Overview's maps are made and removed as it redraws (see start())
      if (map && a && hasPin(a) && st.mode !== "full") map.panTo([a.lat, a.lng], { animate: false });
    }
    /* the controls over the map: the ring's split, lines to hosts, reach rings */
    function drawMpCtl() {
      const el = $(".hmap-mpctl"), emptyEl = $(".hmap-empty");
      const on = st.layer === "manpower" && !!mpModel();
      el.classList.toggle("hidden", !on);
      if (!on) { emptyEl.classList.add("hidden"); return; }
      const mp = mpModel(), period = !!(st.model && st.model.period);
      el.innerHTML = `<div class="hmap-seg" role="group" aria-label="Ring split by"><button type="button" data-mp-split="contract" aria-pressed="${st.mp.split === "contract"}">Contract</button><button type="button" data-mp-split="status" aria-pressed="${st.mp.split === "status"}">${period ? "Status" : "Today's status"}</button></div>
        <button type="button" class="hmap-tog" data-mp-toggle="lines" aria-pressed="${st.mp.lines}" title="${esc(tt("A line from each area's base to the hosts its people work at in another area"))}">Lines to hosts</button>
        <button type="button" class="hmap-tog" data-mp-toggle="rings" aria-pressed="${st.mp.rings}" title="${esc(tt("Each base's inner and outer reach ring, and the hosts outside every outer ring"))}">Reach rings</button>`;
      const anyPin = mp.areas.some(hasPin);
      emptyEl.classList.toggle("hidden", anyPin && mp.total > 0);
      emptyEl.innerHTML = !anyPin
        ? `<b>No service area has a location yet</b><span>Add a location to each service area to see your roster on the map.</span>${opts.onOpenAreas ? '<button type="button" class="btn btn-small btn-primary" data-open-areas>Go to Service areas</button>' : '<span class="hmap-muted">Someone who can edit Settings adds them under Service areas.</span>'}`
        : `<b>Nobody to show</b><span>${period ? "No one was on the roster in this period." : "No one on the roster matches."}</span>`;
    }
    function drawManpower() {
      const mp = mpModel();
      if (!mp) return;
      const pinned = mp.areas.filter(hasPin), sel = st.selArea;
      const AM = root.AreaMap;
      // reach rings, and the hosts with work outside every 30 km ring
      if (st.mp.rings) {
        // each area's own rings (Settings → Service areas → Location), else 10 / 20 km: the inner one shaded, the outer dashed
        for (const a of pinned) if (a.people > 0 || a.demand > 0) (a.rings || (AM ? AM.RINGS_KM : [10, 20])).forEach((k, i) => {
          const c = L.circle([a.lat, a.lng], { radius: k * 1000, color: a.color, weight: 1.5, opacity: 0.9, dashArray: i ? "6 6" : null,
            fill: !i, fillColor: a.color, fillOpacity: 0.07, interactive: false });
          layerGroup.addLayer(c);
        });
        for (const f of mp.far || []) {
          if (!hasPin(f)) continue;
          const t = `${f.host}: ${f.km} km ${tt("from")} ${f.area}, ${tt("the nearest base")}`;   // outside every base's outer ring
          const mk = L.marker([f.lat, f.lng], { title: t, alt: t, keyboard: false, icon: L.divIcon({ className: "hmap-icon", html: '<span class="hmap-far"></span>', iconSize: [16, 16], iconAnchor: [8, 8] }) });
          mk.bindTooltip(esc(f.host), { permanent: map.getZoom() >= 10, direction: "right", offset: [8, 0], className: "hmap-label is-risk" });
          layerGroup.addLayer(mk);
        }
      }
      // lines from a base to the hosts its people work at in another area (the area picked: only its own)
      const line = (from, to, w, dashed, dim, tip) => {
        const l = L.polyline([[from.lat, from.lng], [to.lat, to.lng]], { color: "#003a66", weight: w, opacity: dim ? 0.1 : 0.55, dashArray: dashed ? "5 6" : null, lineCap: "round" });
        l.bindTooltip(esc(tip), { sticky: true, className: "hmap-label" });
        layerGroup.addLayer(l);
        layerGroup.addLayer(L.circleMarker([to.lat, to.lng], { radius: 3.5, color: "#fff", weight: 1.5, fillColor: "#003a66", fillOpacity: dim ? 0.15 : 1, interactive: false }));
      };
      if (st.mp.lines) for (const f of mp.flows) {
        const a = pinned.find((x) => x.id === f.areaId);
        if (!a || !hasPin(f)) continue;
        const dim = !!sel && sel !== a.id;
        line(a, f, Math.min(1.5 + f.n * 0.9, 9), f.approx, dim, `${fmtN(f.n)} ${f.n === 1 ? tt("person") : tt("people")} ${tt("from")} ${a.name} ${tt("at")} ${f.host}${mp.period ? " " + tt("a day") : ""}`);
      }
      for (const p of mp.personLines || []) {
        const a = pinned.find((x) => x.id === p.areaId);
        if (a && hasPin(p)) line(a, p, 2.5, true, false, `${p.name} · ${p.host}`);
      }
      // bubbles, the biggest first so a small one sits on top. Bases on one spot (one bubble's centre inside
      // another's) merge into one bubble: the total, the ring split by area, and a list of the areas on a click
      const drawn = pinned.filter((a) => a.people > 0).sort((x, y) => y.people - x.people);
      const groups = [];
      for (const a of drawn) {
        const p = map.latLngToLayerPoint([a.lat, a.lng]), r = radius(a.people);
        const g = groups.find((c) => Math.hypot(c.x - p.x, c.y - p.y) < Math.max(c.r, r));
        if (g) g.items.push(a); else groups.push({ x: p.x, y: p.y, r, items: [a] });
      }
      const plates = [];
      for (const g of groups) {
        if (g.items.length === 1) {
          const a = g.items[0], r = radius(a.people), isSel = sel === a.id;
          const html = `<span class="hmap-mp${isSel ? " is-sel" : ""}${a.short ? " is-short" : ""}" style="--r:${r}px;--c:${a.color};--ink:${inkOn(a.color)}"><span class="hmap-mp-ring" style="background:${conic(mpSegs(a))}"></span><span class="hmap-core">${fmtN(a.people)}</span></span>`;
          const title = `${a.name}: ${fmtN(a.people)} ${tt("people")}${mp.period ? " " + tt("a day") : ""}, ${fmtN(a.oncall)} ${tt("on-call")}${a.short ? ", " + tt("its hosts ask for more people than it has") : ""}`;
          const mk = L.marker([a.lat, a.lng], { icon: L.divIcon({ className: "hmap-icon", html, iconSize: [2 * r + 16, 2 * r + 16], iconAnchor: [r + 8, r + 8] }),
            title, alt: title, keyboard: true, riseOnHover: true, zIndexOffset: 400 });
          mk.on("click", (e) => { L.DomEvent.stopPropagation(e); pickArea(a.id); });
          mk.on("keypress", (e) => { if (isEnter(e)) pickArea(a.id); });
          layerGroup.addLayer(mk);
          const sub = st.mp.split === "contract" ? (a.oncall && a.perm ? `${pct(a.oncall, a.people)}% ${tt("on-call")}` : a.oncall ? tt("all on-call") : "") : (a.short ? tt("short") : "");
          plates.push({ lat: a.lat, lng: a.lng, r, name: a.name, sub });
          continue;
        }
        const items = g.items, tot = Math.round(items.reduce((s, a) => s + a.people, 0) * 10) / 10, r = radius(tot) + 2;
        const lat = items.reduce((s, a) => s + a.lat, 0) / items.length, lng = items.reduce((s, a) => s + a.lng, 0) / items.length;
        const ids = items.map((a) => a.id), shortN = items.filter((a) => a.short).length;
        const isSel = (st.selGroup && st.selGroup.some((id) => ids.includes(id))) || ids.includes(sel);
        const ring = conic(items.map((a) => [tot ? a.people / tot : 0, a.color]));
        const html = `<span class="hmap-mp hmap-mpg${isSel ? " is-sel" : ""}${shortN ? " is-short" : ""}" style="--r:${r}px;--c:#fff;--ink:#1f2937"><span class="hmap-mp-ring" style="background:${ring}"></span><span class="hmap-core">${fmtN(tot)}</span><span class="hmap-mpg-n">${esc(tt(`${items.length} areas`))}</span></span>`;
        const title = `${tt(`${items.length} areas at one base`)}: ${items.map((a) => `${a.name} ${fmtN(a.people)}`).join(", ")}${mp.period ? " " + tt("a day") : ""}${shortN ? `. ${tt(`${shortN} short`)}` : ""}`;
        const mk = L.marker([lat, lng], { icon: L.divIcon({ className: "hmap-icon", html, iconSize: [2 * r + 16, 2 * r + 16], iconAnchor: [r + 8, r + 8] }),
          title, alt: title, keyboard: true, riseOnHover: true, zIndexOffset: 450 });
        const open = () => pickGroup(ids, mk);
        mk.on("click", (e) => { L.DomEvent.stopPropagation(e); open(); });
        mk.on("keypress", (e) => { if (isEnter(e)) open(); });
        layerGroup.addLayer(mk);
        plates.push({ lat, lng, r, name: `${items[0].name} +${items.length - 1}`, sub: shortN ? tt(`${shortN} short`) : "" });
      }
      // the name on a white plate under each bubble, where it does not cover another
      for (const pl of plates) {
        const p = map.latLngToContainerPoint([pl.lat, pl.lng]);
        const w = (pl.name.length + pl.sub.length) * 6.4 + 22, box = [p.x - w / 2, p.y + pl.r + 9, w, 20];
        if (labelBoxes.some(([X, Y, W, H]) => box[0] < X + W && box[0] + box[2] > X && box[1] < Y + H && box[1] + box[3] > Y)) continue;
        labelBoxes.push(box);
        layerGroup.addLayer(L.marker([pl.lat, pl.lng], { interactive: false, keyboard: false, zIndexOffset: 300,
          icon: L.divIcon({ className: "hmap-icon", html: `<span class="hmap-plate"><b data-no-i18n>${esc(pl.name)}</b>${pl.sub ? `<span>${esc(pl.sub)}</span>` : ""}</span>`, iconSize: [0, 0], iconAnchor: [0, -(pl.r + 9)] }) }));
      }
    }
    /* a merged bubble: its areas in the side panel, or, on a small map without one, in a popup over the map */
    function pickGroup(ids, mk) {
      const mp = mpModel();
      if (!mp) return;
      if (st.mode === "mini" && !st.side) {
        const g = ids.map((id) => mp.areas.find((x) => x.id === id)).filter(Boolean);
        const html = `<div class="hmap-pop"><b>${esc(tt(`${g.length} areas at one base`))}</b>${g.map((a) => `<button type="button" class="hmap-pop-row" data-pop-area="${esc(a.id)}"><i class="hmap-edot" style="background:${esc(a.color)}"></i><span data-no-i18n>${esc(a.name)}</span><b>${fmtN(a.people)}</b>${a.short ? `<span class="hmap-tag bad">${esc(tt("Short"))}</span>` : ""}</button>`).join("")}</div>`;
        const pop = L.popup({ closeButton: true, autoPan: true, className: "hmap-popup", offset: [0, -6] }).setLatLng(mk.getLatLng()).setContent(html);
        pop.openOn(map);
        const el = pop.getElement();
        if (el) el.querySelectorAll("[data-pop-area]").forEach((b) => { b.onclick = (ev) => { ev.stopPropagation(); map.closePopup(); pickArea(b.dataset.popArea); }; });
        return;
      }
      const same = st.selGroup && st.selGroup.length === ids.length && ids.every((id) => st.selGroup.includes(id));
      st.selGroup = same && !st.selArea ? null : ids;
      st.selArea = null;
      if (st.side && !st.sideOpen) setFold(true);
      drawSide(); drawMarkers();
    }
    /* the side panel of the Manpower layer: the areas, then one area's card */
    const splitBar = (segs) => `<span class="hmap-splitbar" aria-hidden="true">${segs.filter((x) => x[0] > 0).map(([f, c]) => `<i style="width:${(f * 100).toFixed(1)}%;background:${c}"></i>`).join("")}</span>`;
    /* rows of [label, value, dot colour?, detail?]: a detail (a breakdown by area) gets its own full-width line
       under the row, so a long list never widens the value column and squeezes every label */
    const kv = (rows) => `<dl class="hmap-kv">${rows.map(([k, v, c, d]) => `<dt>${c ? `<i class="hmap-edot" style="background:${c}"></i>` : ""}${k}</dt><dd>${v}</dd>${d ? `<dd class="hmap-kv-sub">${d}</dd>` : ""}`).join("")}</dl>`;
    function mpSub(a) {
      return st.mp.split === "status"
        ? `${fmtN(a.status.mission)} <span>on missions</span> · ${fmtN(a.status.standby)} <span>standby</span> · ${fmtN(a.status.leave)} <span>leave</span> · ${fmtN(a.status.free)} <span>on-call free</span>`
        : `${fmtN(a.perm)} <span>permanent</span> · ${fmtN(a.oncall)} <span>on-call</span>${a.people ? ` (${pct(a.oncall, a.people)}%)` : ""}`;
    }
    /* the sort of the area list: People (today's default), Short (the period's default: person-days short),
       On-call (the share of the work at its hosts on-call people did) or Travel (the average distance to work) */
    const mpSortOf = () => st.mpSort || (mpModel() && mpModel().period ? "short" : "people");
    function mpSorted(list, period) {
      const by = mpSortOf(), nm = (x, y) => x.name.localeCompare(y.name);
      const key = by === "short" ? (x) => (period ? (x.shortPd || 0) * 1000 - x.gap : -x.gap)
        : by === "oncall" ? (x) => (x.oncallShare == null ? -1 : x.oncallShare)
        : by === "km" ? (x) => (x.kmAvg == null ? -1 : x.kmAvg) : (x) => x.people;
      return list.slice().sort((x, y) => key(y) - key(x) || y.people - x.people || nm(x, y));
    }
    /* one square per working day: red where its hosts asked for more than it had, darker by 5 or more */
    const dayStrip = (a) => `<span class="hmap-strip" aria-hidden="true">${(a.daily || []).map((d) => { const g = d.demand - d.people; return `<i class="${g >= 5 ? "is-bad2" : g > 0 ? "is-bad" : d.demand ? "is-ok" : ""}"></i>`; }).join("")}</span>`;
    function mpMeta(a, mp) {
      const bits = [];
      if (mp.period && a.daily && a.shortDays) bits.push(`<span>short</span> ${a.shortDays}/${a.daily.length} <span>days</span> · ${a.shortPd} <span>person-days</span>`);
      if (a.oncallShare != null) bits.push(`<span>on-call</span> ${a.oncallShare}%`);
      if (a.kmAvg != null) bits.push(`${a.kmAvg} km`);
      return (mp.period && a.daily ? dayStrip(a) : "") + (bits.length ? `<span class="hmap-rmeta">${bits.join(" · ")}</span>` : "");
    }
    function drawMpSide() {
      const mp = mpModel();
      if (!mp) { side.innerHTML = '<p class="hmap-muted">Loading…</p>'; return; }
      const a = st.selArea && mp.areas.find((x) => x.id === st.selArea);
      if (a) { side.innerHTML = areaCard(a, mp); return; }
      const g = st.selGroup && st.selGroup.map((id) => mp.areas.find((x) => x.id === id)).filter(Boolean);
      if (g && g.length) { side.innerHTML = groupCard(g, mp); return; }
      const shown = mpSorted(mp.areas.filter((x) => x.people > 0 || x.demand > 0), !!mp.period);
      const oc = mp.areas.reduce((s, x) => s + x.oncall, 0) + mp.noArea.oncall;
      const unpinned = mp.areas.filter((x) => !hasPin(x) && x.people > 0);
      const shortN = mp.areas.filter((x) => x.short).length;
      const sortBtn = (k, l) => `<button type="button" data-mp-sort="${k}" aria-pressed="${mpSortOf() === k}">${l}</button>`;
      side.innerHTML = `<div class="hmap-tiles"><div><b>${fmtN(mp.total)}</b><span>${mp.period ? "people a day" : "people"}</span></div><div><b>${pct(oc, mp.total)}%</b><span>on-call</span></div><div><b class="${shortN ? "bad" : ""}">${shortN}</b><span>areas short</span></div></div>
        ${mp.period ? `<p class="hmap-note">${esc(mp.period.label)}: <span>averages over</span> ${mp.days} <span>working days</span>.</p>` : ""}
        <div class="hmap-sec"><span>Service areas</span><span>${st.mp.split === "contract" ? "Permanent · On-call" : "By status"}</span></div>
        <div class="hmap-seg hmap-mpsort" role="group" aria-label="Sort the areas by">${sortBtn("people", "People")}${sortBtn("short", "Short")}${sortBtn("oncall", "On-call")}${sortBtn("km", "Travel")}</div>
        <div class="hmap-rows">${shown.map((x) => `<button type="button" class="hmap-row" data-area="${esc(x.id)}"><span class="hmap-sw" style="background:${esc(x.color)}"></span>
          <span class="hmap-rname"><span data-no-i18n>${esc(x.name)}</span><span class="hmap-rsub">${splitBar(mpSegs(x))}${mpSub(x)}${mpMeta(x, mp)}</span></span>
          <span class="hmap-rnum">${fmtN(x.people)}${x.short ? ' <span class="hmap-tag bad">Short</span>' : ""}${!hasPin(x) ? ' <span class="hmap-tag warn">Not on map</span>' : ""}</span></button>`).join("") || '<p class="hmap-muted">Nobody on the roster.</p>'}</div>
        ${mp.period && shown.some((x) => x.daily) ? '<p class="hmap-note">One square per working day: red where its hosts asked for more people than it had, darker when short by 5 or more.</p>' : ""}
        ${lendingHtml(mp)}
        ${mp.noArea.people ? `<p class="hmap-note">${fmtN(mp.noArea.people)} <span>${mp.noArea.people === 1 ? "person has" : "people have"} no service area, so ${mp.noArea.people === 1 ? "is" : "are"} not on the map.</span></p>` : ""}
        ${st.mp.rings && (mp.far || []).length ? `<div class="hmap-sec"><span>Far from any base</span><span>${mp.far.length}</span></div>
          <div class="hmap-rows">${mp.far.map((f) => `<div class="hmap-row is-static"><span class="hmap-sw hmap-sw-far"></span><span class="hmap-rname"><span data-no-i18n>${esc(f.host)}</span><span class="hmap-rsub">${f.km} km <span>from</span> <span data-no-i18n>${esc(f.area)}</span>, <span>the nearest base</span></span></span><span class="hmap-rnum">${fmtN(f.n)}</span></div>`).join("")}</div>
          <p class="hmap-note">Hosts with work outside every base's outer ring: where the next on-call people would save the most travel.</p>` : ""}
        ${unpinned.length ? `<div class="hmap-sec"><span>Areas not on map</span><span>${unpinned.length}</span></div>
          <div class="hmap-rows">${unpinned.map((x) => `<button type="button" class="hmap-row" data-area="${esc(x.id)}"><span class="hmap-sw is-empty"></span><span class="hmap-rname"><span data-no-i18n>${esc(x.name)}</span><span class="hmap-rsub">No location yet</span></span><span class="hmap-rnum">${fmtN(x.people)}</span></button>`).join("")}</div>
          ${opts.onOpenAreas ? '<button type="button" class="btn btn-small hmap-read" data-open-areas>Add locations in Settings</button>' : ""}` : ""}`;
    }
    /* Who lends to whom: people of one area at another area's hosts, most first (a day; over a period, person-days) */
    function lendingHtml(mp) {
      const ls = (mp.lending || []).filter((l) => l.pd > 0);
      if (!ls.length) return "";
      const top = ls.slice(0, 8), col = (id) => ((mp.areas.find((x) => x.id === id) || {}).color || "#c3ccd6");
      const max = Math.max(...top.map((l) => l.pd));
      return `<div class="hmap-sec"><span>Who lends to whom</span><span>${mp.period ? "person-days" : "people"}</span></div>
        <div class="hmap-lend">${top.map((l) => `<div class="hmap-lend-row"><span class="hmap-lend-pair"><i class="hmap-edot" style="background:${esc(col(l.from))}"></i><span data-no-i18n>${esc(l.fromName)}</span><span class="hmap-lend-arrow" aria-label="lends to">→</span><i class="hmap-edot" style="background:${esc(col(l.to))}"></i><span data-no-i18n>${esc(l.toName)}</span></span>
          <b>${mp.period ? l.pd : fmtN(l.n)}</b>${mp.period ? `<span class="hmap-muted hmap-lend-per">${fmtN(l.n)} <span>a day</span></span>` : ""}<span class="hmap-meter"><i style="width:${(l.pd / max) * 100}%"></i></span></div>`).join("")}</div>
        ${ls.length > top.length ? `<p class="hmap-note">${esc(tt(`and ${ls.length - top.length} more`))}</p>` : ""}
        <p class="hmap-note">People of one area working at another area's hosts. A steady flow is a case for moving people between the rosters.</p>`;
    }
    /* several areas whose bubbles sit on one spot: the total and each area, to open its own card */
    function groupCard(g, mp) {
      const tot = Math.round(g.reduce((s, a) => s + a.people, 0) * 10) / 10, dem = Math.round(g.reduce((s, a) => s + a.demand, 0) * 10) / 10;
      const per = mp.period ? ` <span>a day</span>` : "";
      return `<button type="button" class="hmap-back" data-back-area>← All areas</button>
        <div class="hmap-card">
          <div class="hmap-sec"><span>${esc(tt(`At one base · ${g.length} areas`))}</span><span>${fmtN(tot)}</span></div>
          ${splitBar(g.map((a) => [tot ? a.people / tot : 0, a.color]))}
          <div class="hmap-rows">${mpSorted(g, !!mp.period).map((a) => `<button type="button" class="hmap-row" data-area="${esc(a.id)}"><span class="hmap-sw" style="background:${esc(a.color)}"></span>
            <span class="hmap-rname"><span data-no-i18n>${esc(a.name)}</span><span class="hmap-rsub"><span>asked for</span> ${fmtN(a.demand)} · <span>has</span> ${fmtN(a.people)}${per}</span></span>
            <span class="hmap-rnum">${fmtN(a.people)}${a.short ? ' <span class="hmap-tag bad">Short</span>' : ""}</span></button>`).join("")}</div>
          <p class="hmap-note"><span>Together: asked for</span> ${fmtN(dem)}, <span>has</span> ${fmtN(tot)}${per}. <span>Click an area for its own card.</span></p>
        </div>`;
    }
    const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const dayLabel = (iso) => { const d = new Date(String(iso) + "T00:00:00"); return isNaN(d) ? String(iso) : `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`; };
    const shortDay = (iso) => { const d = new Date(String(iso) + "T00:00:00"); return isNaN(d) ? String(iso) : `${d.getDate()} ${MON[d.getMonth()]}`; };
    const hex = (c) => (/^#[0-9a-f]{6}$/i.test(String(c || "")) ? c : "#c3ccd6");
    /* Work at its hosts as two bars on one scale: what its hosts asked for (its own people, then each area that lent),
       and its people (at its hosts, lent out, at hosts with no area, not on a mission), with the gap hatched */
    function balance(a, mp) {
      const r = (v) => Math.max(0, Math.round(v * 10) / 10);
      const scale = Math.max(a.demand, a.people, 0.1), w = (v) => (v / scale) * 100;
      const col = (id) => hex((mp.areas.find((x) => x.id === id) || {}).color);
      const seg = (v, c, label, title, cls = "") => (v > 0.04 ? `<i class="${cls}" style="width:${w(v).toFixed(1)}%;background:${c};color:${inkOn(c)}" title="${esc(title)}">${w(v) >= 18 ? `<span>${label}</span>` : ""}</i>` : "");
      const list = (xs) => xs.map((x) => `<span class="hmap-kv-item"><span data-no-i18n>${esc(x.name)}</span> <b>${x.n > 0 && x.n < 0.05 ? "&lt;0.1" : fmtN(x.n)}</b></span>`).join("");
      const elsewhere = r(a.status.mission - a.own - a.lentOut), off = r(a.people - a.status.mission), gap = r(a.demand - a.people);
      const me = `<span data-no-i18n>${esc(a.name)}</span>`;
      const asked = seg(a.own, hex(a.color), `${me} ${fmtN(a.own)}`, `${a.name} ${fmtN(a.own)}`)
        + a.borrowed.map((x) => seg(x.n, x.id ? col(x.id) : "#c3ccd6", `<span data-no-i18n>${esc(x.name)}</span> ${fmtN(x.n)}`, `${x.name} ${fmtN(x.n)}`)).join("");
      const mine = seg(a.own, hex(a.color), `${fmtN(a.own)}`, `${tt("At its hosts")} ${fmtN(a.own)}`) + seg(a.lentOut, "#8a96a8", fmtN(a.lentOut), `${tt("Lent out")} ${fmtN(a.lentOut)}`)
        + seg(elsewhere, "#b8c2d0", fmtN(elsewhere), `${tt("At hosts with no area")} ${fmtN(elsewhere)}`) + seg(off, "#dfe4ea", fmtN(off), `${tt("Not on a mission")} ${fmtN(off)}`)
        + (gap > 0.04 ? `<i class="is-gap" style="width:${w(gap).toFixed(1)}%" title="${esc(`${tt("Short")} ${fmtN(gap)}`)}">${w(gap) >= 18 ? `<span><span>short</span> ${fmtN(gap)}</span>` : ""}</i>` : "");
      const key = (c, label, v, extra = "") => `<span><i class="hmap-edot" style="background:${c}"></i><span>${label}</span> <b>${fmtN(v)}</b>${extra}</span>`;
      return `<div class="hmap-bal">
          <div class="hmap-bal-row"><div class="hmap-bal-top"><span>Asked for at its hosts</span><b>${fmtN(a.demand)}</b></div>
            <div class="hmap-bal-bar">${asked}</div>
            <div class="hmap-bal-key">${key(hex(a.color), "Own people", a.own)}${a.borrowedIn ? `<span><span>Borrowed</span> <b>${fmtN(a.borrowedIn)}</b>${a.borrowed.length ? `: ${list(a.borrowed)}` : ""}</span>` : ""}</div></div>
          <div class="hmap-bal-row"><div class="hmap-bal-top"><span>Its people</span><b>${fmtN(a.people)}</b></div>
            <div class="hmap-bal-bar">${mine}</div>
            <div class="hmap-bal-key">${key(hex(a.color), "At its hosts", a.own)}${a.lentOut ? key("#8a96a8", "Lent out", a.lentOut, a.lent.length ? `: ${list(a.lent)}` : "") : ""}${elsewhere > 0.04 ? key("#b8c2d0", "At hosts with no area", elsewhere) : ""}${off > 0.04 ? key("#dfe4ea", "Not on a mission", off) : ""}</div></div>
        </div>`;
    }
    /* each working day of the period: what its hosts asked for (grey, red above its people) and its people (the line) */
    function dayChart(a) {
      const ds = a.daily || [];
      if (!ds.length) return "";
      const W = 300, H = 104, L0 = 22, R0 = 4, T0 = 6, B0 = 16;
      const max = Math.max(1, ...ds.map((d) => Math.max(d.demand, d.people)));
      const top = max <= 5 ? Math.ceil(max) : Math.ceil(max / 5) * 5;
      const step = (W - L0 - R0) / ds.length, bw = Math.max(1, step - (ds.length > 40 ? 0.5 : 1.5));
      const x = (i) => L0 + i * step, y = (v) => T0 + (H - T0 - B0) * (1 - v / top);
      let svg = `<svg class="hmap-daychart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(tt("Asked for and its people on each working day"))}">`;
      for (const t of [0, top / 2, top]) svg += `<line x1="${L0}" x2="${W - R0}" y1="${y(t)}" y2="${y(t)}" stroke="#e6eaef"/><text x="${L0 - 4}" y="${y(t) + 3.5}" font-size="9" text-anchor="end" fill="#6b7280">${Math.round(t * 10) / 10}</text>`;
      ds.forEach((d, i) => {
        const h = Math.min(d.demand, d.people);
        svg += `<g><title>${esc(`${dayLabel(d.day)}: ${tt("asked for")} ${d.demand}, ${tt("had")} ${d.people}`)}</title>`;
        if (h > 0) svg += `<rect x="${x(i)}" y="${y(h)}" width="${bw}" height="${y(0) - y(h)}" fill="#c7cfdb"/>`;
        if (d.demand > d.people) svg += `<rect x="${x(i)}" y="${y(d.demand)}" width="${bw}" height="${y(d.people) - y(d.demand)}" fill="#d23b33"/>`;
        svg += `<rect x="${x(i)}" y="${T0}" width="${step}" height="${H - T0 - B0}" fill="transparent"/></g>`;
      });
      svg += `<polyline fill="none" stroke="#003a66" stroke-width="1.8" stroke-linejoin="round" points="${ds.map((d, i) => `${(x(i) + bw / 2).toFixed(1)},${y(d.people).toFixed(1)}`).join(" ")}"/>`;
      svg += `<text x="${L0}" y="${H - 3}" font-size="9" fill="#6b7280">${esc(shortDay(ds[0].day))}</text><text x="${W - R0}" y="${H - 3}" font-size="9" text-anchor="end" fill="#6b7280">${esc(shortDay(ds[ds.length - 1].day))}</text>`;
      return svg + "</svg>";
    }
    function areaCard(a, mp) {
      const maps = hasPin(a) && root.HostPin ? root.HostPin.googleMapsAt(a) : "";
      const perW = mp.period ? " a day" : "";
      const statusRows = STATUS_C.filter(([k]) => k !== "holiday" || a.status.holiday > 0).map(([k, l, c]) => [esc(l), fmtN(a.status[k]), c]);
      const posLabel = (mp.positionLabels || {});
      const pos = Object.entries(a.positions || {}).filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1]);
      const ppl = (mp.people || []).filter((p) => p.areaId === a.id);
      const work = a.demand > 0 || a.lentOut > 0;
      const gap = Math.round((a.demand - a.people) * 10) / 10;
      const verdict = !work ? "" : a.demand <= 0
        ? `<div class="hmap-verdict"><b>No work at its hosts</b><span>${esc(tt(`Its people worked at other areas' hosts: ${fmtN(a.lentOut)}${perW}.`))}</span></div>`
        : `<div class="hmap-verdict ${gap > 0.04 ? "is-bad" : "is-ok"}"><b>${esc(tt(gap > 0.04 ? `Short ${fmtN(gap)} people${perW}` : "Enough people"))}</b><span>${esc(tt(`Its hosts asked for ${fmtN(a.demand)}${perW}. It has ${fmtN(a.people)}.`))}</span></div>`;
      const days = mp.period && a.daily ? a.daily.length : 0;
      const periodPart = days && a.demand > 0 ? `<div class="hmap-tiles"><div><b class="${a.shortDays ? "bad" : ""}">${a.shortDays}/${days}</b><span>days short</span></div>
          <div><b class="${a.worst ? "bad" : ""}">${a.worst ? a.worst.n : 0}</b><span>${a.worst ? `<span>short at worst</span> <span class="hmap-nowrap">${esc(dayLabel(a.worst.day))}</span>` : "short at worst"}</span></div>
          <div><b class="${a.shortPd ? "bad" : ""}">${a.shortPd}</b><span>person-days short</span></div></div>
        <div class="hmap-sec"><span>Each working day</span><span></span></div>
        ${dayChart(a)}
        <div class="hmap-chartkey"><span><i style="background:#c7cfdb"></i>Asked for at its hosts</span><span><i style="background:#d23b33"></i>More than it had</span><span><i class="is-line"></i>Its people</span></div>` : "";
      const facts = [];
      if (a.oncallShare != null) facts.push(["Work done by on-call people", `${a.oncallShare}%`, "", "<span>of the work at its hosts</span>"]);
      if (a.kmAvg != null) facts.push(["Distance to work", `${a.kmAvg} km`, "", "<span>on average, in a straight line from the base</span>"]);
      const sentence = a.demand > 0 ? `<p class="hmap-sentence"><span>${esc(tt(`Own people covered ${fmtN(a.own)} of the ${fmtN(a.demand)} people${perW} its hosts asked for.`))}</span>${a.borrowedIn ? ` <span>${esc(tt(`Other areas lent ${fmtN(a.borrowedIn)}.`))}</span>` : ""}${a.lentOut ? ` <span>${esc(tt(`It lent ${fmtN(a.lentOut)} of its own to other areas.`))}</span>` : ""}</p>` : "";
      return `<button type="button" class="hmap-back" data-back-area>← All areas</button>
        <div class="hmap-card">
          <div class="hmap-meta">${areaPill(a)}${!hasPin(a) ? '<span class="hmap-tag warn">Not on map</span>' : a.pinSource === "hosts" ? '<span class="hmap-muted">base at the middle of its hosts</span>' : a.pinSource === "placed" ? '<span class="hmap-muted">base placed by hand</span>' : ""}${a.short ? '<span class="hmap-tag bad">Short</span>' : ""}</div>
          <div class="hmap-big"><b>${fmtN(a.people)}</b><span>${mp.period ? "people a day on the roster" : "people on the roster"}</span></div>
          ${verdict}
          ${periodPart}
          ${work ? `<div class="hmap-sec"><span>Work at its hosts</span><span class="hmap-sec-note">${mp.period ? "a day" : ""}</span></div>${balance(a, mp)}${sentence}` : ""}
          ${facts.length ? kv(facts).replace('class="hmap-kv"', 'class="hmap-kv hmap-facts"') : ""}
          <div class="hmap-sec"><span>Contract</span><span></span></div>
          ${splitBar([[a.people ? a.perm / a.people : 0, C_PERM], [a.people ? a.oncall / a.people : 0, C_OC]])}
          ${kv([["Permanent", fmtN(a.perm), C_PERM], ["On-call", `${fmtN(a.oncall)} · ${pct(a.oncall, a.people)}%`, C_OC]])}
          <div class="hmap-sec"><span>${mp.period ? "Status, a day" : "Today"}</span><span></span></div>
          ${splitBar(STATUS_C.map(([k, , c]) => [a.people ? a.status[k] / a.people : 0, c]))}
          ${kv(statusRows)}
          ${hasPin(a) && a.rings ? `<p class="hmap-note">${esc(`Reach rings: ${a.rings[0]} and ${a.rings[1]} km`)}${a.ringsSet ? "" : ` <span>(the default)</span>`}</p>` : ""}
          ${pos.length ? `<div class="hmap-sec"><span>Permanent by position</span><span></span></div>${kv(pos.map(([k, v]) => [esc(posLabel[k] || (k ? k : "No position")), fmtN(v)]))}` : ""}
          ${ppl.length ? `<div class="hmap-sec"><span>People</span><span>${ppl.length}</span></div><div class="hmap-rows">${ppl.map((p) => `<button type="button" class="hmap-row" data-person="${esc(p.id)}"><span class="hmap-sw" style="background:${p.contract === "oncall" ? C_OC : C_PERM}"></span>
            <span class="hmap-rname"><span data-no-i18n>${esc(p.name)}</span><span class="hmap-rsub"><span>${esc(p.sub || "")}</span>${p.number ? ` · <span data-no-i18n>${esc(p.number)}</span>` : ""}${p.host ? ` · <span data-no-i18n>${esc(p.host)}</span>` : ""}</span></span><span class="hmap-rnum hmap-st-${esc(p.status)}">${esc(p.statusLabel || "")}</span></button>`).join("")}</div>` : ""}
          <div class="hmap-acts">${maps ? `<a class="btn btn-small btn-primary" href="${esc(maps)}" target="_blank" rel="noopener noreferrer">Open in Google Maps ↗</a>` : ""}
            ${opts.onShowPeople && !ppl.length ? `<button type="button" class="btn btn-small" data-show-people="${esc(a.id)}">Show in Manpower</button>` : ""}
            ${!hasPin(a) && opts.onOpenAreas ? '<button type="button" class="btn btn-small" data-open-areas>Add a location</button>' : ""}</div>
        </div>`;
    }

    /* ---------- the side panel ---------- */
    const areaPill = (a) => a ? `<span class="hmap-area" style="background:${esc(a.color)};color:${inkOn(a.color)}">${esc(a.name)}</span>` : "";
    function missionRows(h) {
      return h.missions.filter((m) => st.layer !== "crew" || st.shift === "all" || m.shift === st.shift).map((m) => `<div class="hmap-mrow">
        <span class="hmap-mno" data-no-i18n>${esc(m.number)}</span><span class="hmap-mcrew">${m.crew ? plural(m.crew, "person", "people") : '<span class="hmap-tag bad">No crew</span>'}</span>
        <span class="hmap-msub"><span data-no-i18n>${esc(m.customer)}</span><span class="hmap-shift ${m.shift}">${m.shift === "night" ? "Night" : "Day"} ${esc(m.hours)}</span>${m.engineer ? `<span><i class="hmap-edot" style="background:${esc(m.engineer.color)}"></i><span data-no-i18n>${esc(m.engineer.name)}</span></span>` : ""}${m.short ? '<span class="hmap-tag bad">Not enough manpower</span>' : ""}${m.board && st.model.boardCount > 1 ? `<span class="hmap-muted" data-no-i18n>${esc(m.board)}</span>` : ""}</span></div>`).join("");
    }
    function card(h) {
      if (st.model.period && h.avg != null) return periodCard(h);
      const n = people(h, st.layer === "crew" ? st.shift : "all");
      const maps = h.mapsHref || (exact(h) && root.HostPin ? root.HostPin.googleMapsAt(h) : "");
      const exp = h.experienced == null ? "" : `<div class="hmap-tiles"><div><b class="${h.atRisk ? "bad" : ""}">${h.active}</b><span>experienced</span></div><div><b>${people(h)}</b><span>out today</span></div><div><b>${h.missions.length}</b><span>missions</span></div></div>
        ${h.atRisk ? `<div class="hmap-alert bad">At risk: ${h.active} active ${h.active === 1 ? "person has" : "people have"} ${st.model.expDays} or more days here.</div>` : ""}`;
      return `<button type="button" class="hmap-back" data-back>← All hosts</button>
        <div class="hmap-card"><h4 data-no-i18n>${esc(h.name)}</h4>
          <div class="hmap-meta">${areaPill(h.area)}${h.boards ? `<span data-no-i18n>${esc(h.boards)}</span>` : ""}<span data-no-i18n>${esc(h.location || "")}</span>${!hasPin(h) ? '<span class="hmap-tag warn">Not on map</span>' : h.approx ? `<span class="hmap-tag warn">Approximate: at its area's base</span>` : h.pinSource === "placed" ? '<span class="hmap-muted">pin placed by hand</span>' : ""}</div>
          ${exp}
          ${h.note ? `<div class="hmap-alert warn" data-no-i18n>${esc(h.note)}</div>` : ""}
          <div class="hmap-sec"><span>${plural(h.missions.length, "mission", "missions")}</span><span>${plural(n, "person", "people")}</span></div>
          <div>${missionRows(h) || '<p class="hmap-muted">No missions on this day.</p>'}</div>
          <div class="hmap-acts">${maps ? `<a class="btn btn-small btn-primary" href="${esc(maps)}" target="_blank" rel="noopener noreferrer">Open in Google Maps ↗</a>` : ""}
            ${opts.canEdit && opts.onSavePin ? `<button type="button" class="btn btn-small" data-place="${esc(h.name)}">${exact(h) ? "Move pin" : "Place pin"}</button>` : ""}
            ${opts.onOpenRecord ? `<button type="button" class="btn btn-small" data-record="${esc(h.name)}">Host record</button>` : ""}
            ${st.side && opts.onOpenHost ? `<button type="button" class="btn btn-small" data-open-host="${esc(h.name)}">Open on Host tab</button>` : ""}</div>
        </div>`;
    }
    /* a host over a period: its average a day, the days it had work and its person-days */
    function periodCard(h) {
      const maps = h.mapsHref || (exact(h) && root.HostPin ? root.HostPin.googleMapsAt(h) : "");
      return `<button type="button" class="hmap-back" data-back>← All hosts</button>
        <div class="hmap-card"><h4 data-no-i18n>${esc(h.name)}</h4>
          <div class="hmap-meta">${areaPill(h.area)}${h.boards ? `<span data-no-i18n>${esc(h.boards)}</span>` : ""}<span data-no-i18n>${esc(h.location || "")}</span>${h.approx ? `<span class="hmap-tag warn">Approximate: at its area's base</span>` : ""}</div>
          <div class="hmap-tiles"><div><b>${fmtN(h.avg)}</b><span>people a day</span></div><div><b>${h.daysWorked || 0}</b><span>days with work</span></div><div><b>${h.personDays || 0}</b><span>person-days</span></div></div>
          <p class="hmap-note">${esc(st.model.period.label)}: <span>averages over</span> ${st.model.period.days} <span>working days</span>.</p>
          <div class="hmap-acts">${maps ? `<a class="btn btn-small btn-primary" href="${esc(maps)}" target="_blank" rel="noopener noreferrer">Open in Google Maps ↗</a>` : ""}
            ${opts.onOpenRecord ? `<button type="button" class="btn btn-small" data-record="${esc(h.name)}">Host record</button>` : ""}
            ${st.side && opts.onOpenHost ? `<button type="button" class="btn btn-small" data-open-host="${esc(h.name)}">Open on Host tab</button>` : ""}</div>
        </div>`;
    }
    function row(h, sub, mark, num, label = h.name) {
      if (st.q && !String(label).toLowerCase().includes(st.q) && !String(h.name).toLowerCase().includes(st.q)) return "";
      return `<button type="button" class="hmap-row${st.sel === h.name ? " is-cur" : ""}" data-host="${esc(h.name)}">${mark}<span class="hmap-rname"><span data-no-i18n>${esc(label)}</span><span class="hmap-rsub">${sub}</span></span><span class="hmap-rnum">${num == null ? "" : num}</span></button>`;
    }
    function notOnMap(hosts) {
      const un = hosts.filter((h) => !exact(h));
      if (!un.length) return "";
      const readable = un.filter((h) => h.mapUrl).length;
      return `<div class="hmap-sec"><span>Not on map</span><span>${un.length}</span></div>
        ${opts.canEdit && opts.onReadLinks && readable ? `<button type="button" class="btn btn-small hmap-read" data-read-links>Read pins from ${plural(readable, "link", "links")}</button>` : ""}
        <div class="hmap-rows">${un.map((h) => row(h, h.approx ? `<span>Shown at its area's base</span>${h.mapUrl ? "" : " · <span>No Maps link</span>"}` : h.pinNote ? esc(h.pinNote) : h.mapUrl ? (root.HostPin && root.HostPin.isShortLink(h.mapUrl) ? "Phone link, not read yet" : "Link has no position") : h.location ? "No Maps link" : "No location yet", '<span class="hmap-sw is-empty"></span>',
          opts.canEdit && opts.onSavePin ? "" : null)).join("")}</div>`;
    }
    function drawSide() {
      if (!side || !st.model) return;
      const sel = st.sel && st.model.hosts.find((h) => h.name === st.sel);
      if (sel) { side.innerHTML = card(sel); return; }
      if (st.layer === "manpower") { drawMpSide(); return; }
      const hosts = visibleHosts();
      if (st.layer === "crew" && st.model.period) {
        const tot = Math.round(hosts.reduce((s, h) => s + people(h), 0) * 10) / 10, pd = hosts.reduce((s, h) => s + (h.personDays || 0), 0);
        const max = Math.max(1, ...hosts.map((h) => people(h)));
        const sorted = hosts.filter(hasPin).sort((a, b) => people(b) - people(a) || a.name.localeCompare(b.name));
        side.innerHTML = `<div class="hmap-tiles"><div><b>${fmtN(tot)}</b><span>people a day</span></div><div><b>${hosts.length}</b><span>hosts</span></div><div><b>${pd}</b><span>person-days</span></div></div>
          <p class="hmap-note">${esc(st.model.period.label)}: <span>averages over</span> ${st.model.period.days} <span>working days</span>.</p>
          ${hosts.length ? `<div class="hmap-sec"><span>Hosts by people a day</span><span></span></div>` : `<p class="hmap-muted">No missions in this period.</p>`}
          <div class="hmap-rows">${sorted.map((h) => row(h, `<span class="hmap-meter"><i style="width:${people(h) / max * 100}%"></i></span>`,
            `<span class="hmap-sw" style="background:${esc(colourOf(h))}"></span>`, fmtN(people(h)))).join("")}</div>
          ${notOnMap(hosts)}`;
        return;
      }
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
      } else if (st.model.period) {
        side.innerHTML = engineersPeriodSide();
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

    /* the side panel of Engineers over a period: each engineer by people a day, then the one picked, host by host */
    function engineersPeriodSide() {
      const engs = periodEngineers(), cur = st.eng && engs.find((e) => String(e.id) === String(st.eng)), n = st.model.period.days;
      const kmTag = (e) => { const k = Math.round(e.spread); return e.mapped.length < 2 ? `<span class="hmap-tag">${e.mapped.length ? "1 site" : "not on map"}</span>` : `<span class="hmap-tag ${k >= 60 ? "bad" : k >= 20 ? "warn" : ""}">${k} km</span>`; };
      const rows = engs.map((e) => `<button type="button" class="hmap-row${cur === e ? " is-cur" : ""}" data-eng="${esc(e.id)}" aria-pressed="${cur === e}"><span class="hmap-sw" style="background:${esc(e.color)}"></span><span class="hmap-rname"><span data-no-i18n>${esc(e.name)}</span><span class="hmap-rsub">${plural(e.hosts.length, "host", "hosts")} · ${plural(e.missions, "mission", "missions")} · ${kmTag(e)}</span></span><span class="hmap-rnum">${fmtN(e.avg)}</span></button>`).join("");
      const head = `<p class="hmap-note">${esc(st.model.period.label)}: <span>averages over</span> ${n} <span>working days</span>.</p>`;
      if (!cur) return `${head}<div class="hmap-sec"><span>Engineers by people a day</span><span>${engs.length}</span></div>
        <div class="hmap-rows">${rows || '<p class="hmap-muted">No missions with an engineer in this period.</p>'}</div>
        <p class="hmap-note">Click an engineer to see their hosts over the period, sized by the people on their missions there a day. The distance is the straight line between their two farthest hosts.</p>`;
      const share = (x) => (cur.pd ? Math.round((x.pd / cur.pd) * 100) : 0);
      const top = cur.hosts[0];
      return `<button type="button" class="hmap-back" data-eng="${esc(cur.id)}">← All engineers</button>
        <div class="hmap-card">
          <div class="hmap-meta"><span class="hmap-sw" style="background:${esc(cur.color)}"></span><b class="hmap-card-name" data-no-i18n>${esc(cur.name)}</b>${kmTag(cur)}</div>
          <div class="hmap-tiles"><div><b>${fmtN(cur.avg)}</b><span>people a day</span></div><div><b>${cur.hosts.length}</b><span>hosts</span></div><div><b>${cur.missions}</b><span>missions</span></div></div>
          <table class="hmap-htable"><thead><tr><th>Host</th><th>A day</th><th>Days</th><th>Share</th></tr></thead>
            <tbody>${cur.hosts.map((x) => `<tr${x.host ? ` data-host="${esc(x.name)}"` : ""}><td data-no-i18n>${esc(x.name)}${x.host && exact(x.host) ? "" : ' <span class="hmap-tag warn">Not on map</span>'}</td><td>${fmtN(x.avg)}</td><td>${x.days}</td><td><span class="hmap-share"><span>${share(x)}%</span><span class="hmap-meter"><i style="width:${share(x)}%;background:${esc(cur.color)}"></i></span></span></td></tr>`).join("")}</tbody></table>
          <p class="hmap-note">${esc(tt(`"A day" is over all ${n} working days.`))}${top ? ` <span>${esc(tt(`On the days with work at ${top.name}, it was ${fmtN(top.onDays)} people a day.`))}</span>` : ""}</p>
        </div>`;
    }

    start();
    return {
      update(model) { st.full = model; applyFilter(); if (st.sel && !model.hosts.some((h) => h.name === st.sel)) st.sel = null; draw(); },
      focus(name) { focusHost(name, true); },
      place(name) { if (map) startPlacing(name); else setTimeout(() => this.place(name), 200); },
      setLayer(layer) { if (st.layer === layer) return; st.layer = layer; st.eng = null; draw(); },
      setMp(p) { Object.assign(st.mp, p || {}); draw(); },
      selectArea(id) { st.selArea = id || null; st.selGroup = null; if (st.side && id && !st.sideOpen) setFold(true); draw(); },
      get mp() { return { ...st.mp }; },
      get layer() { return st.layer; },
      resize() { if (map) map.invalidateSize(); },
      setWheel(on) { st.wheel = !!on; if (map && st.mode !== "full") map.scrollWheelZoom[on ? "enable" : "disable"](); },
      fit() { fitAll(); },
      destroy() { destroyed = true; if (map) { try { map.stop(); map.off(); map.remove(); } catch (e) { /* already gone */ } } map = null; container.innerHTML = ""; container.classList.remove("hmap", "hmap-" + st.mode); },
    };
  }

  /* the legend of a layer, for a page that draws its own controls around "mini" maps (Overview) */
  function legendHtml(layer, { riskMax = 2, boards = null, split = "contract", lines = false, rings = false, period = false } = {}) {
    if (layer === "manpower") {
      const ring = (c) => `<span class="hmap-k-ring" style="border-color:${c}"></span>`;
      const items = (split === "status" ? STATUS_C.slice(0, 4).map(([, l, c]) => [ring(c), l]) : [[ring(C_PERM), "Permanent"], [ring(C_OC), "On-call"]])
        .concat([['<span class="hmap-k-bub">8</span>', period ? "People a day in the area (at its base)" : "People in the area (at its base)"], ['<span class="hmap-k-short"></span>', "Its hosts ask for more people than it has"]],
          lines ? [['<span class="hmap-k-line hmap-k-navy"></span>', "Its people at a host in another area"]] : [],
          rings ? [['<span class="hmap-k-rings"></span>', "Each base's reach rings (10 and 20 km unless the area sets its own)"], ['<span class="hmap-far"></span>', "Far from any base"]] : []);
      return items.map(([k, t]) => `<span>${k}${esc(t)}</span>`).join("") + `<span class="hmap-legend-note">Map © OpenStreetMap · straight-line distances</span>`;
    }
    const items = layer === "crew"
      ? (boards ? boards.map((b) => [`<span class="hmap-k-dot" style="background:${esc(b.color)}"></span>`, b.name, true]).concat([['<span class="hmap-k-bub">6</span>', "Sites sized by people out"]])
          : [['<span class="hmap-k-bub">6</span>', "People at the host (colour: service area)"]])
        .concat([['<span class="hmap-k-group">9</span>', "Hosts close together: click to zoom in"], ['<span class="hmap-k-bang">!</span>', "Short today"]])
      : layer === "coverage"
        ? [['<span class="hmap-k-area"></span>', "Service area (people today)"], ['<span class="hmap-k-dot"></span>', "Covered"],
          ['<span class="hmap-k-dia"></span>', `At risk: ${riskMax} or fewer experienced`], ['<span class="hmap-k-tri"></span>', "Short today"]]
        : period
          ? [['<span class="hmap-k-line"></span>', "One engineer's hosts over the period"], ['<span class="hmap-k-split"></span>', "Host shared by two engineers"],
            ['<span class="hmap-k-bub">2.5</span>', "Pick an engineer: people a day at each of their hosts"]]
          : [['<span class="hmap-k-line"></span>', "One engineer's hosts that day"], ['<span class="hmap-k-split"></span>', "Host shared by two engineers"],
            ['<span class="hmap-k-dash"></span>', "One mission at several hosts"]];
    return items.map(([k, t, data]) => `<span>${k}${data ? `<span data-no-i18n>${esc(t)}</span>` : esc(t)}</span>`).join("")
      + `<span class="hmap-legend-note">Map © OpenStreetMap · straight-line distances</span>`;
  }

  const api = { mount, ensureLeaflet, engineersOf, legendHtml, LAYERS, MANPOWER, ALL_LAYERS };
  root.HostMap = api;
})(typeof window !== "undefined" ? window : globalThis);
