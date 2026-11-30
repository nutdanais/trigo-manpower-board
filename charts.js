/* Overview dashboard charts — hand-drawn inline SVG, no charting library, no build
   step (loaded as a plain <script> between cloud.js and app.js). Two rules drove
   every shape here:

   1. No <foreignObject> anywhere. The Export button rasterizes the board with
      html2canvas, which can't render foreignObject text — every label below is a
      real SVG <text> element instead.
   2. Every mark is a real element with data-tip-* attributes (read by
      wireChartTooltips) plus a <title> child, so hovering, focusing, AND a no-JS
      fallback all show the same value. Tooltips enhance; the legend, direct
      labels and the underlying numbers (still readable in the DOM) never gate.

   Colors are always the LITERAL CSS custom property reference (e.g.
   "var(--chart-assigned)"), embedded as-is into the SVG's fill/stroke
   attributes — never resolved to a hex value in JS. SVG presentation
   attributes participate in the normal CSS cascade in every browser this app
   targets, so the browser re-resolves the var() live whenever the page's
   data-theme flips — no re-render needed for chart colors to follow a dark
   mode toggle. (An earlier version of this file read colors eagerly via
   getComputedStyle() at build time; that baked in whichever theme was active
   the moment the chart was built, so a same-session theme toggle left
   per-board colors — trend lines, leave-by-type segments — stuck on the old
   theme until the next unrelated re-render. Embedding the reference instead
   of the value fixes that structurally, for every chart, permanently.) */
"use strict";

const Charts = (() => {

  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  /* the app's own fixed 8-slot categorical order (see styles.css) — cycle for
     "however many boards/categories" series (leave types, board trend lines) */
  function catColor(i) { return `var(--chart-cat-${(i % 8) + 1})`; }

  /* ---------- sparkline ---------- */
  /* `points`: [number|null, ...], oldest first. A decorative trend indicator
     for a KPI tile, not a full chart — no axes, no gridlines, no tooltip (the
     full Trend chart below carries the interaction; this is a glance). Draws
     one polyline per contiguous run of non-null points (same gap handling as
     lineChart, minus the parts a tile-sized chart has no room for) and marks
     only the last real point, since that's the value the tile's own number
     already states. */
  function sparkline({ points, width = 92, height = 34, color = "var(--primary)" }) {
    const vals = points.filter((v) => v != null);
    if (vals.length < 2) return `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"></svg>`;
    const min = Math.min(...vals), max = Math.max(...vals);
    const range = max - min || 1;
    const n = points.length;
    const padY = 4;
    // padX keeps the end dot (r 3 + its 1.5 outline) inside the drawing, not cut by its edge
    const padX = 4;
    const xAt = (i) => (n <= 1 ? width / 2 : padX + (i / (n - 1)) * (width - 2 * padX));
    const yAt = (v) => height - padY - ((v - min) / range) * (height - 2 * padY);
    let path = "", run = [];
    const flushRun = () => {
      if (run.length > 1) {
        const pts = run.map((i) => `${xAt(i).toFixed(1)},${yAt(points[i]).toFixed(1)}`).join(" ");
        path += `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
      }
      run = [];
    };
    points.forEach((v, i) => { if (v == null) { flushRun(); return; } run.push(i); });
    flushRun();
    let lastIdx = -1;
    for (let i = points.length - 1; i >= 0; i--) if (points[i] != null) { lastIdx = i; break; }
    const dot = lastIdx >= 0
      ? `<circle cx="${xAt(lastIdx).toFixed(1)}" cy="${yAt(points[lastIdx]).toFixed(1)}" r="3" fill="${color}" stroke="var(--panel)" stroke-width="1.5"/>`
      : "";
    return `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="trend sparkline, ${vals.length} points">${path}${dot}</svg>`;
  }

  /* ---------- 100%-stacked horizontal bar ---------- */
  /* `segments`: [{label, value, color, unit?, pct?}]. `scaleMax` lets several bars share one
     scale (e.g. the five leave-type rows, so "40 on Annual" visibly outweighs
     "2 on Exchange"); omit it and the bar always fills its full width instead
     (used for a single board's own deployment mix, which has no useful
     "compared to what" — that board's own total IS the 100%). */
  function stackedBarH({ segments, scaleMax, width = 480, height = 22 }) {
    const total = segments.reduce((s, x) => s + (x.value || 0), 0);
    const denom = scaleMax != null ? scaleMax : total;
    const gap = 2;
    let x = 0, rects = "";
    if (denom > 0) {
      const usable = segments.filter(s => s.value > 0);
      usable.forEach((seg, i) => {
        const raw = (seg.value / denom) * width;
        const w = Math.max(0, raw - (i < usable.length - 1 ? gap : 0));
        // optional per-segment `unit` ("employees") and `pct` (a pre-rounded
        // share, so the tooltip matches a "30% · 70%" line printed under the bar)
        const val = `${seg.value}${seg.unit ? " " + seg.unit : ""}`;
        const pct = seg.pct != null ? seg.pct : (total ? Math.round(seg.value / total * 100) : 0);
        rects += `<rect class="chart-mark" x="${x.toFixed(2)}" y="0" width="${w.toFixed(2)}" height="${height}" rx="3" fill="${seg.color}"
          data-tip-label="${esc(seg.label)}" data-tip-value="${esc(val)}" data-tip-pct="${pct}"
          tabindex="0"><title>${esc(seg.label)}: ${esc(val)}${total ? ` (${pct}%)` : ""}</title></rect>`;
        x += w + gap;
      });
    }
    if (!total) {
      // zero is zero — a full-width placeholder here would read as "100% of
      // something" and defeat the whole point of a shared scaleMax (a
      // 0-person Exchange-leave row must look visibly emptier than a
      // 40-person Annual-leave row, not identical to it). A thin baseline
      // says "no data" without implying any magnitude.
      rects += `<rect x="0" y="${(height / 2 - 1).toFixed(1)}" width="${width}" height="2" rx="1" fill="var(--border)"/>`;
    }
    return `<svg class="chart-svg chart-stackedbar" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" preserveAspectRatio="none" role="img" aria-label="Stacked bar, total ${total}">${rects}</svg>`;
  }

  /* ---------- horizontal bar list (one color per row) ---------- */
  /* `rows`: [{label, value, color}]. Value is printed past the bar's end
     rather than inside it — these rows have short bars at low counts, and a
     label that won't reliably fit inside the mark belongs outside it (or in
     the tooltip), never clipped. */
  function barsH({ rows, max, width = 460, barHeight = 16, rowGap = 10, labelWidth = 108 }) {
    const usableW = width - labelWidth - 40;
    const rowH = barHeight + rowGap;
    const height = Math.max(1, rows.length * rowH - rowGap);
    let body = "";
    rows.forEach((row, i) => {
      const y = i * rowH;
      const w = max > 0 ? (row.value > 0 ? Math.max(3, (row.value / max) * usableW) : 0) : 0;
      body += `
        <text x="0" y="${y + barHeight - 3}" class="chart-axis-label chart-row-label">${esc(row.label)}</text>
        <rect class="chart-mark" x="${labelWidth}" y="${y}" width="${w.toFixed(2)}" height="${barHeight}" rx="4" fill="${row.color}"
          data-tip-label="${esc(row.label)}" data-tip-value="${row.value}" tabindex="0"><title>${esc(row.label)}: ${row.value}</title></rect>
        <text x="${labelWidth + w + 6}" y="${y + barHeight - 3}" class="chart-value-label">${row.value}</text>`;
    });
    return `<svg class="chart-svg chart-barsh" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Bar chart">${body}</svg>`;
  }

  /* ---------- multi-line trend ---------- */
  /* `series`: [{key, label, color, points:[{y, suffix}], visible}]. `visible:false`
     series are skipped entirely — legend-toggle lives in app.js, this just obeys
     it. Gridlines are hairline and recessive; every point is a real hit target
     (see wireChartTooltips), not just the line itself. */
  function lineChart({ series, xLabels, yMax = 100, width = 640, height = 220,
                       refLines = [], emptyLabel = "No boards selected — click a legend entry to show it", dates = null }) {
    const padL = 32, padR = 16, padT = 10, padB = 22;
    const w = width - padL - padR, h = height - padT - padB;
    const n = xLabels.length;
    const xAt = (i) => padL + (n <= 1 ? w / 2 : (i / (n - 1)) * w);
    const yAt = (v) => padT + h - (Math.max(0, Math.min(yMax, v)) / yMax) * h;

    let grid = "";
    for (let g = 0; g <= 4; g++) {
      const v = (yMax / 4) * g;
      const y = yAt(v);
      grid += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + w}" y2="${y.toFixed(1)}" class="chart-grid"/>
        <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" class="chart-axis-label" text-anchor="end">${Math.round(v)}</text>`;
    }
    // as many date labels as fit without colliding — a wider chart shows more,
    // rather than being stuck at the 6 that suited the old fixed 640px width
    const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(w / 64))));
    let xAxis = "";
    xLabels.forEach((lbl, i) => {
      if (i % step !== 0 && i !== n - 1) return;
      xAxis += `<text x="${xAt(i).toFixed(1)}" y="${height - 4}" class="chart-axis-label" text-anchor="middle">${esc(lbl)}</text>`;
    });

    /* Reference rules (the History charts' range average) sit UNDER the data
       so a dashed line never cuts across a dot. Dashed rather than a fainter
       solid: a solid rule at chart width reads as another series. */
    let refs = "";
    for (const rl of refLines) {
      if (rl.y == null) continue;
      const y = yAt(rl.y).toFixed(1);
      refs += `<line x1="${padL}" y1="${y}" x2="${padL + w}" y2="${y}" stroke="${rl.color}" stroke-width="1.5" stroke-dasharray="5 4" opacity=".75" class="chart-ref-line"/>`;
      if (rl.label) refs += `<text x="${padL + w - 2}" y="${(yAt(rl.y) - 4).toFixed(1)}" class="chart-axis-label" text-anchor="end" fill="${rl.color}">${esc(rl.label)}</text>`;
    }

    let marks = "";
    const visible = series.filter(s => s.visible !== false);
    /* Past roughly a quarter's worth of points the dots stop being separable
       hit targets and just thicken the line into a smear — a YTD range is
       ~250 points PER series. The polyline still carries the shape, and the
       shorter ranges people actually hover keep their dots. */
    const showDots = n <= 70;
    for (const s of visible) {
      // a point with y == null is a deliberate gap (a skipped date — weekend,
      // holiday, whatever the caller excluded) — draw one polyline per
      // contiguous run of real points so the line actually breaks there
      // instead of "Math.min(yMax, null)" silently coercing to 0 and drawing
      // a fake dip down to the baseline.
      let run = [];
      const flushRun = () => {
        if (run.length > 1) {
          const pts = run.map(i => `${xAt(i).toFixed(1)},${yAt(s.points[i].y).toFixed(1)}`).join(" ");
          marks += `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="${s.dashed ? 1.6 : 2}"${s.dashed ? ' stroke-dasharray="5 4"' : ""} stroke-linejoin="round" stroke-linecap="round" class="chart-line"/>`;
        }
        run = [];
      };
      s.points.forEach((p, i) => {
        if (p.y == null) { flushRun(); return; }
        run.push(i);
      });
      flushRun();
      if (!showDots) continue;
      s.points.forEach((p, i) => {
        if (p.y == null) return;   // no dot, no tooltip, no "null" text — the date simply isn't plotted
        marks += `<circle class="chart-mark chart-dot"${dates && dates[i] ? ` data-date="${esc(dates[i])}"` : ""} cx="${xAt(i).toFixed(1)}" cy="${yAt(p.y).toFixed(1)}" r="${s.dashed ? 3 : 4}" fill="${s.color}" stroke="var(--panel)" stroke-width="2"
          data-tip-label="${esc(s.label)} — ${esc(xLabels[i])}" data-tip-value="${p.y}${p.suffix || ""}" tabindex="0">
          <title>${esc(s.label)} ${esc(xLabels[i])}: ${p.y}${p.suffix || ""}</title></circle>`;
      });
    }
    // a long range has no dots (they would smear): a transparent hit area per point still opens its day
    if (dates && !showDots) {
      const bandW = w / Math.max(1, n);
      for (const s of visible) s.points.forEach((p, i) => {
        if (p.y == null || !dates[i]) return;
        marks += `<rect class="chart-hit" data-date="${esc(dates[i])}" x="${(xAt(i) - bandW / 2).toFixed(1)}" y="${padT}" width="${bandW.toFixed(1)}" height="${h}" fill="transparent"
          data-tip-label="${esc(s.label)} — ${esc(xLabels[i])}" data-tip-value="${p.y}${p.suffix || ""}"/>`;
      });
    }
    if (!visible.length) {
      marks = `<text x="${width / 2}" y="${height / 2}" text-anchor="middle" class="chart-axis-label">${esc(emptyLabel)}</text>`;
    }
    return `<svg class="chart-svg chart-line-chart" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Trend chart">
      ${grid}${xAxis}${refs}${marks}
    </svg>`;
  }

  /* ---------- day-by-day columns, stacked ---------- */
  /* History's Leave and On-call views: one column per plotted day, `stacks`
     ([{label, color, values}]) piled bottom-up in the order given, on ONE
     y-scale. `ghost` ({label, color, values}) is drawn full height behind each
     column (the on-call people available that day), so "6 of 18" reads as a
     filled part of a pale bar. Every segment is its own hover/focus target
     (chart-mark), its tooltip naming the day and that segment's count; a null
     day draws nothing, like lineChart's gaps. */
  function columnChart({ stacks, ghost = null, xLabels, yMax, width = 640, height = 220, refLines = [], dayTotals = null, line = null, dates = null, notes = null, totals = null, compare = null, suffix = "", grouped = false, barValues = false }) {
    // `grouped` draws the series side by side in each day's slot (Deployed: Total, Permanent and On-call, each
    // from the baseline) instead of piling them up; ghost, totals, notes and compare are for stacked columns.
    // `barValues` (grouped) prints each bar's own figure above it, while the bars are wide enough to hold it.
    // `notes` ([{ values, color, text, pos: "above" | "below" }]) writes a small figure above a column
    // (+3 joiners) or under its baseline (-1 leavers); a column with 0 gets none. Used by Workforce.
    // `totals` ([number|null]) prints each column's total directly above it, in the text colour; the
    // "above" notes then sit one row higher so the two never overlap.
    const hasBelow = !!(notes && notes.some(n => n.pos === "below"));
    const hasAbove = !!(notes && notes.some(n => n.pos !== "below"));
    const TOTAL_ROW = 13;   // one line of 10.5-11px text
    const padL = 32, padR = 16, padT = 10 + (totals || barValues ? TOTAL_ROW : 0) + (hasAbove ? 6 + (totals ? 5 : 0) : hasBelow ? 6 : 0), padB = hasBelow ? 36 : 22;
    const w = width - padL - padR, h = height - padT - padB;
    const n = xLabels.length;
    const band = n ? w / n : w;
    const bw = Math.max(2, Math.min(28, band * 0.66));
    const k = grouped ? Math.max(1, stacks.length) : 1;
    const cw = grouped ? Math.max(2 * k, Math.min(22 * k, band * 0.9)) : bw;   // the width of one day's cluster of bars
    const sub = cw / k;
    // a total over every column needs room: on a long range (a band under ~19px) the numbers would overprint.
    // Workforce's twelve bars stay above that even on a phone (300px wide chart: 21px a bar).
    if (totals && band < 19) totals = null;
    const yAt = (v) => padT + h - (Math.max(0, Math.min(yMax, v)) / yMax) * h;
    const xAt = (i) => padL + i * band + band / 2;
    let grid = "";
    for (let g = 0; g <= 4; g++) {
      const v = (yMax / 4) * g, y = yAt(v);
      grid += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + w}" y2="${y.toFixed(1)}" class="chart-grid"/>
        <text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" class="chart-axis-label" text-anchor="end">${Math.round(v)}</text>`;
    }
    const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(w / 64))));
    let xAxis = "";
    xLabels.forEach((lbl, i) => {
      // the last day too, unless it would sit on top of the label before it
      if (i % step !== 0 && (i !== n - 1 || i % step < step / 2)) return;
      xAxis += `<text x="${xAt(i).toFixed(1)}" y="${height - 4}" class="chart-axis-label" text-anchor="middle">${esc(lbl)}</text>`;
    });
    let marks = "";
    for (let i = 0; i < n; i++) {
      const x = (xAt(i) - bw / 2).toFixed(1);
      const total = dayTotals ? dayTotals[i] : null;
      const head = `${xLabels[i]}${total != null ? ` · ${total}` : ""}`;
      // a day the caller can open (History: click a day to open that board on it)
      const day = dates && dates[i] ? ` data-date="${esc(dates[i])}"` : "";
      // a day with no bar still has to be clickable and reachable from the keyboard: a transparent hit area
      // behind the column carries the date (tabbable only when there is no bar to tab to)
      if (dates && dates[i]) {
        const bars = stacks.some(st => st.values[i]);
        marks += `<rect class="chart-hit"${day} x="${(xAt(i) - band / 2).toFixed(1)}" y="${padT}" width="${band.toFixed(1)}" height="${h}" fill="transparent"${bars ? "" : ' tabindex="0"'}
          data-tip-label="${esc(xLabels[i])}${total != null ? ` · ${esc(total)}` : ""}" data-tip-value="${bars ? "" : "0"}${bars ? "" : esc(suffix)}"><title>${esc(xLabels[i])}</title></rect>`;
      }
      if (ghost && ghost.values[i] != null) {
        const g = ghost.values[i], y = yAt(g);
        marks += `<rect class="chart-mark"${day} x="${x}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${(yAt(0) - y).toFixed(1)}" rx="2" fill="${ghost.color}"
          data-tip-label="${esc(ghost.label)} — ${esc(xLabels[i])}" data-tip-value="${g}"><title>${esc(ghost.label)} ${esc(xLabels[i])}: ${g}</title></rect>`;
      }
      let acc = 0;
      stacks.forEach((st, j) => {
        const v = st.values[i];
        if (!v) return;
        // stacked: piled bottom-up at the column; grouped: its own bar from the baseline, left to right
        const y0 = grouped ? yAt(0) : yAt(acc), y1 = grouped ? yAt(v) : yAt(acc + v);
        const bx = grouped ? (xAt(i) - cw / 2 + j * sub).toFixed(1) : x, bwid = grouped ? Math.max(1, sub - 1) : bw;
        marks += `<rect class="chart-mark"${day} x="${bx}" y="${y1.toFixed(1)}" width="${bwid.toFixed(1)}" height="${(y0 - y1).toFixed(1)}" fill="${st.color}" stroke="var(--panel)" stroke-width="0.75"
          data-tip-label="${esc(st.label)} — ${esc(head)}" data-tip-value="${v}${suffix}" tabindex="0"><title>${esc(st.label)} ${esc(xLabels[i])}: ${v}${suffix}</title></rect>`;
        // under ~10px a bar cannot hold a figure (a long range): the tooltip still has it
        if (grouped && barValues && sub >= 10) marks += `<text x="${(+bx + bwid / 2).toFixed(1)}" y="${(y1 - 3).toFixed(1)}" class="chart-bar-value" text-anchor="middle">${esc(v)}</text>`;
        acc += v;
      });
      // the comparison (same period last year, the period before): a dashed outline of its column, over the bars
      if (compare && compare.values[i] != null) {
        const cv = compare.values[i], cy = yAt(cv);
        marks += `<rect class="chart-compare" x="${x}" y="${cy.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, yAt(0) - cy).toFixed(1)}" rx="2" fill="none" stroke="${compare.color}" stroke-width="1.5" stroke-dasharray="3 2" pointer-events="none"/>`;
      }
    }
    if (totals) {
      for (let i = 0; i < n; i++) {
        const t = totals[i];
        if (!t) continue;   // an empty column (or a null day) gets no "0"
        // above the column, or above the pale `ghost` bar behind it when that reaches higher (a part of a total)
        const top = Math.max(stacks.reduce((a, st) => a + (st.values[i] || 0), 0), ghost && ghost.values[i] != null ? ghost.values[i] : 0);
        marks += `<text x="${xAt(i).toFixed(1)}" y="${(yAt(top) - 5).toFixed(1)}" class="chart-total" text-anchor="middle">${esc(t)}</text>`;
      }
    }
    if (notes) {
      for (let i = 0; i < n; i++) {
        const top = stacks.reduce((a, st) => a + (st.values[i] || 0), 0);
        for (const nt of notes) {
          const v = nt.values[i];
          if (!v) continue;
          const lift = totals && totals[i] ? TOTAL_ROW - 1 : 0;   // clear of the total above this column
          const y = nt.pos === "below" ? yAt(0) + 12 : yAt(top) - 5 - lift;
          marks += `<text x="${xAt(i).toFixed(1)}" y="${y.toFixed(1)}" class="chart-note" text-anchor="middle" fill="${nt.color}">${esc(nt.text)}${v}</text>`;
        }
      }
    }
    let refs = "";
    for (const rl of refLines) {
      if (rl.y == null) continue;
      const y = yAt(rl.y).toFixed(1);
      refs += `<line x1="${padL}" y1="${y}" x2="${padL + w}" y2="${y}" stroke="${rl.color}" stroke-width="1.5" stroke-dasharray="5 4" opacity=".75" class="chart-ref-line"/>`;
      if (rl.label) refs += `<text x="${padL + w - 2}" y="${(yAt(rl.y) - 4).toFixed(1)}" class="chart-axis-label chart-ref-label" text-anchor="end" fill="${rl.color}">${esc(rl.label)}</text>`;
    }
    // a comparison line over the columns (the one-engineer view's average engineer), dashed
    if (line && line.values) {
      const pts = line.values.map((v, i) => (v == null ? null : `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`)).filter(Boolean).join(" ");
      refs += `<polyline points="${pts}" fill="none" stroke="${line.color}" stroke-width="1.8" stroke-dasharray="5 4" class="chart-line"/>`;
      if (line.label) {
        const last = line.values.length - 1;
        refs += `<text x="${padL + w - 2}" y="${(yAt(line.values[last] || 0) - 6).toFixed(1)}" class="chart-axis-label chart-ref-label" text-anchor="end" fill="${line.color}">${esc(line.label)}</text>`;
      }
    }
    // the average rule sits OVER the columns here (columns would hide it), its label haloed
    return `<svg class="chart-svg chart-column-chart" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Day by day chart">
      ${grid}${xAxis}${marks}${refs}
    </svg>`;
  }

  /* ---------- legend (standard HTML UI, not an SVG mark — see dataviz skill) ---------- */
  /* `items`: [{key, label, color, muted}]. `onToggle`, if given, makes every
     entry clickable (used by the trend chart to show/hide a board's line);
     omit it for a plain read-only legend. */
  /* Y-axis top for a COUNT chart. lineChart draws 4 gridlines, so rounding up
     to a multiple of 4 keeps every axis label a whole number instead of
     "3.75". Floor of 4 so a flat-zero day still gets a real axis. */
  function niceMax(values) {
    const max = Math.max(0, ...values.filter(v => v != null));
    return Math.max(4, Math.ceil(max / 4) * 4);
  }

  function legendEl(items, onToggle) {
    const el = document.createElement("div");
    el.className = "chart-legend";
    for (const item of items) {
      const tag = document.createElement(onToggle ? "button" : "span");
      tag.className = "chart-legend-item" + (item.muted ? " muted" : "");
      if (onToggle) tag.type = "button";
      const dot = document.createElement("span");
      dot.className = "chart-legend-dot";
      dot.style.background = item.muted ? "transparent" : item.color;
      dot.style.borderColor = item.color;
      const label = document.createElement("span");
      label.textContent = item.label;   // untrusted-ish (board/employee names) — textContent, never innerHTML
      tag.appendChild(dot);
      tag.appendChild(label);
      if (onToggle) tag.onclick = () => onToggle(item.key);
      el.appendChild(tag);
    }
    return el;
  }

  /* ---------- hover/focus tooltip (shared #chart-tip element) ---------- */
  /* Event-delegated so it only needs wiring once per container after each
     render (charts are rebuilt from scratch on every render(), same as the
     rest of this app's DOM). Reads data-tip-* off whatever .chart-mark was
     actually hit — works for donut arcs, bar segments and line dots alike. */
  function wireChartTooltips(root) {
    if (!root || root.dataset.tipWired) return;
    root.dataset.tipWired = "1";
    const tip = document.getElementById("chart-tip");
    if (!tip) return;
    const show = (target, x, y) => {
      const label = target.dataset.tipLabel;
      if (label == null) return;
      const value = target.dataset.tipValue;
      const pct = target.dataset.tipPct;
      tip.innerHTML = "";
      const v = document.createElement("div");
      v.className = "chart-tip-value";
      v.textContent = pct ? `${value} (${pct}%)` : value;
      const l = document.createElement("div");
      l.className = "chart-tip-label";
      l.textContent = label;
      tip.appendChild(v);
      tip.appendChild(l);
      tip.classList.remove("hidden");
      const margin = 12;
      let left = x + margin, top = y + margin;
      tip.style.left = "0px"; tip.style.top = "0px";   // measure at a stable position first
      const r = tip.getBoundingClientRect();
      if (left + r.width > window.innerWidth - 8) left = x - r.width - margin;
      if (top + r.height > window.innerHeight - 8) top = y - r.height - margin;
      tip.style.left = Math.max(8, left) + "px";
      tip.style.top = Math.max(8, top) + "px";
    };
    const hide = () => tip.classList.add("hidden");
    root.addEventListener("pointermove", (ev) => {
      const mark = ev.target.closest(".chart-mark, .chart-hit");
      if (!mark || !root.contains(mark)) { hide(); return; }
      show(mark, ev.clientX, ev.clientY);
    });
    root.addEventListener("pointerleave", hide, true);
    root.addEventListener("focusin", (ev) => {
      const mark = ev.target.closest(".chart-mark, .chart-hit");
      if (!mark) return;
      const r = mark.getBoundingClientRect();
      show(mark, r.left + r.width / 2, r.top);
    });
    root.addEventListener("focusout", hide);
  }

  return { sparkline, stackedBarH, barsH, lineChart, columnChart, niceMax, legendEl, wireChartTooltips, catColor, esc };
})();
