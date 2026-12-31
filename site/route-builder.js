/**
 * Route builder page (create.html): the map, the controls and saving.
 * Geometry lives in route-geometry.js (RouteGeometry); this file is wiring only.
 */
(function () {
  "use strict";

  const G = window.RouteGeometry;
  const S = window.RouteBuilderState;
  const API_BASE = (typeof window.ROWNATIVE_API !== "undefined" && window.ROWNATIVE_API) ? window.ROWNATIVE_API : "/api";
  const OVERPASS_URLS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
  const LAST_VIEW_KEY = "rownative-builder-view";

  const $ = (id) => document.getElementById(id);
  const els = {
    status: $("status"), step: $("step-hint"), review: $("review"),
    sumLength: $("sum-length"), sumGates: $("sum-gates"), sumSnap: $("sum-snap"),
    errors: $("errors"), warnings: $("warnings"), bridges: $("bridges"),
    name: $("course-name"), notes: $("course-notes"), country: $("course-country"), visibility: $("visibility"),
    save: $("save-btn"), saveResult: $("save-result"), downloads: document.querySelectorAll("[data-download]"),
    lengthControls: $("length-controls"), lengthPreset: $("length-preset"), lengthCustom: $("length-custom"),
    direction: $("direction"), flowHint: $("flow-hint"),
    keepControls: $("keep-controls"), keepSide: $("keep-side"),
    via: $("via-btn"), retrace: $("retrace-btn"), clear: $("clear-btn"),
    signinPrompt: $("signin-prompt"),
  };

  const state = {
    signedIn: false,
    editingId: null,
    mode: "finish",
    start: null, finish: null, vias: [],
    turnAt: null, // the turn point clicked in "Out and back round a turn point" mode
    snapNote: "",
    features: null, grid: null, waterBbox: null,
    course: null, check: null, outWarnings: [],
    viaMode: false,
    autoName: "",
    countries: [], index: [],
  };

  // ── Map ──────────────────────────────────────────────────────────────────────
  const map = L.map("map", { zoomControl: true });
  // Base map, satellite, sea marks and High contrast, as on the course map (map-layers.js).
  const layers = window.RownativeMapLayers.add(map, { onHighContrast: () => drawCourse() });
  const waterLayer = L.layerGroup().addTo(map);
  const courseLayer = L.layerGroup().addTo(map);
  const markerLayer = L.layerGroup().addTo(map);

  function restoreView() {
    try {
      const v = JSON.parse(localStorage.getItem(LAST_VIEW_KEY) || "null");
      if (v && Number.isFinite(v.lat) && Number.isFinite(v.lon)) { map.setView([v.lat, v.lon], v.z || 14); return; }
    } catch (e) { /* ignore */ }
    map.setView([51.5, -0.12], 5);
  }
  map.on("moveend", () => {
    const c = map.getCenter();
    try { localStorage.setItem(LAST_VIEW_KEY, JSON.stringify({ lat: c.lat, lon: c.lng, z: map.getZoom() })); } catch (e) { /* ignore */ }
  });

  const pin = (cls, label) => L.divIcon({ className: "", html: `<div class="builder-pin ${cls}">${label || ""}</div>`, iconSize: [22, 22], iconAnchor: [11, 11] });

  // ── Status helpers ───────────────────────────────────────────────────────────
  function setStatus(text, busy) {
    els.status.textContent = text || "";
    els.status.classList.toggle("busy", !!busy);
  }

  function setList(ul, items) {
    ul.textContent = "";
    for (const t of items) {
      const li = document.createElement("li");
      li.textContent = t;
      ul.appendChild(li);
    }
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  const fmtLen = (m) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km` : `${Math.round(m)} m`);

  function requestedLength() {
    if (els.lengthPreset.value === "custom") return Math.max(100, Math.min(25000, Number(els.lengthCustom.value) || 0));
    return Number(els.lengthPreset.value);
  }

  /**
   * What each mode asks for after the start: a second point (the finish, or a turn point to go
   * round) or a length and direction.
   */
  const MODES = {
    finish: { second: "finish", label: "finish", usesLength: false },
    length: { second: null, usesLength: true },
    oab: { second: null, usesLength: true, twoWay: true },
    turn: { second: "turnAt", label: "turn point", usesLength: false, twoWay: true },
  };
  const modeInfo = () => MODES[state.mode] || MODES.finish;
  function showModeControls() {
    els.lengthControls.classList.toggle("hidden", !modeInfo().usesLength);
    els.keepControls.classList.toggle("hidden", !modeInfo().twoWay);
  }
  const secondPoint = () => (modeInfo().second ? state[modeInfo().second] : null);

  function updateStepHint() {
    let t;
    if (!state.start) t = "Click the map on the water to place the start.";
    else if (state.viaMode) t = "Click the map to add a via-point. Drag any marker to move it.";
    else if (state.mode === "turn" && !state.turnAt) t = "Click the turn point (a buoy, say): the course goes round it and back.";
    else if (modeInfo().second && !secondPoint()) t = "Click the finish.";
    else if (modeInfo().second) t = `Click again to move the ${modeInfo().label}, or drag the markers.`;
    else t = "Change the length or direction, or drag the start.";
    els.step.textContent = t;
  }

  // ── OpenStreetMap water ──────────────────────────────────────────────────────
  async function fetchOverpass(bbox) {
    const body = "data=" + encodeURIComponent(G.buildOverpassQuery(bbox));
    let lastErr = null;
    for (const url of OVERPASS_URLS) {
      try {
        const res = await fetch(url, { method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (json.remark && /timed out|runtime error/i.test(json.remark)) throw new Error(json.remark);
        return json;
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error(`Could not load water from OpenStreetMap (${lastErr && lastErr.message}). Try again in a minute.`);
  }

  /** Make sure the water grid covers every point with marginM around them. */
  async function ensureWater(points, marginM) {
    const need = G.bboxAround(points, marginM);
    if (state.waterBbox && G.bboxContains(state.waterBbox, need)) return;
    const grow = G.bboxAround(points, marginM * 1.3);
    setStatus("Loading water from OpenStreetMap…", true);
    const json = await fetchOverpass(grow);
    setStatus("Mapping rowable water…", true);
    await new Promise((r) => setTimeout(r, 0));
    state.features = G.parseOverpass(json);
    state.grid = G.createWaterGrid(state.features, grow);
    state.waterBbox = grow;
    drawWater();
    if (!state.features.areas.length && !state.features.lines.length) {
      throw new Error("OpenStreetMap has no rivers, canals or lakes mapped here.");
    }
  }

  /** Paint the grid: blue where a single scull fits, orange where the water is too narrow. */
  function drawWater() {
    waterLayer.clearLayers();
    const g = state.grid;
    if (!g) return;
    const canvas = document.createElement("canvas");
    canvas.width = g.cols;
    canvas.height = g.rows;
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(g.cols, g.rows);
    const d = img.data;
    for (let i = 0; i < g.cols * g.rows; i++) {
      if (!g.water[i]) continue;
      const o = i * 4;
      if (g.blocked[i]) { d[o] = 200; d[o + 1] = 30; d[o + 2] = 30; d[o + 3] = 200; }
      else if (g.clear[i] < G.MIN_WATER_WIDTH_M / 2) { d[o] = 235; d[o + 1] = 140; d[o + 2] = 0; d[o + 3] = 150; }
      else { d[o] = 0; d[o + 1] = 120; d[o + 2] = 220; d[o + 3] = 70; }
    }
    ctx.putImageData(img, 0, 0);
    const b = g.bbox;
    L.imageOverlay(canvas.toDataURL(), [[b.south, b.west], [b.north, b.east]], { opacity: 1, interactive: false, className: "builder-water" }).addTo(waterLayer);
  }

  // ── Tracing ──────────────────────────────────────────────────────────────────
  function placeName(p) {
    return state.features ? G.describePlace(state.features, p).replace(/ \([-0-9., ]+\)$/, "") : "";
  }

  function builderParams() {
    return {
      mode: state.mode,
      start: state.start,
      finish: state.mode === "finish" ? state.finish : null,
      turn: state.mode === "turn" ? state.turnAt : null,
      vias: state.vias,
      lengthM: modeInfo().usesLength ? requestedLength() : null,
      direction: modeInfo().usesLength ? els.direction.value : null,
      keep: modeInfo().twoWay ? els.keepSide.value : null,
    };
  }

  function noteSnap(plan) {
    if (!plan.start) return;
    state.start = plan.start;
    state.snapNote = plan.startSnapM > 0.5 ? `snapped ${Math.round(plan.startSnapM)} m onto the water` : "on the water";
    const where = placeName(state.start);
    if (where) state.snapNote += ` (${where})`;
    const flow = G.flowDirectionAt(state.features, state.start);
    els.flowHint.textContent = flow ? `Downstream here follows ${flow.name || "the mapped waterway"}.` : "No mapped river flows past the start: pick a compass direction.";
  }

  let traceSeq = 0;
  async function retrace() {
    const seq = ++traceSeq;
    state.snapNote = "";
    state.course = null;
    state.check = null;
    courseLayer.clearLayers();
    els.saveResult.classList.add("hidden");
    drawMarkers();
    updateStepHint();
    updateSave();
    if (!state.start || (modeInfo().second && !secondPoint())) {
      els.review.classList.add("hidden");
      setStatus("");
      return;
    }
    try {
      const params = builderParams();
      await ensureWater(G.planPoints(params), G.waterMarginM(params));
      if (seq !== traceSeq) return;
      setStatus("Tracing the line along the water…", true);
      await new Promise((r) => setTimeout(r, 0));
      const meta = { name: els.name.value.trim(), notes: els.notes.value.trim(), country: els.country.value };
      const plan = G.planCourse(state.features, params, meta, { grid: state.grid });
      if (seq !== traceSeq) return;
      noteSnap(plan);
      if (!plan.ok) throw new Error(plan.error);
      if (plan.finish) state.finish = plan.finish;
      state.course = plan.course;
      state.check = plan.check;
      state.outWarnings = plan.warnings;
      state.turnPoint = plan.turnPoint;
      setStatus("");
      showReview();
      drawCourse();
      drawMarkers();
    } catch (e) {
      if (seq !== traceSeq) return;
      setStatus("");
      els.review.classList.remove("hidden");
      els.sumLength.textContent = "—";
      els.sumGates.textContent = "—";
      els.sumSnap.textContent = state.snapNote || "—";
      setList(els.errors, [e.message || String(e)]);
      setList(els.warnings, []);
      els.bridges.classList.add("hidden");
      updateSave();
    }
  }

  function showReview() {
    const c = state.course, chk = state.check;
    els.review.classList.remove("hidden");
    els.sumLength.textContent = `${fmtLen(chk.lengthM)} traced · ${fmtLen(c.distance_m)} gate to gate`;
    els.sumGates.textContent = `${c.polygons.length} (Start, ${Math.max(0, c.polygons.length - 2)} gates, Finish)`;
    els.sumSnap.textContent = state.snapNote;
    setList(els.errors, chk.errors);
    setList(els.warnings, state.outWarnings.concat(chk.warnings));
    if (chk.bridges.length) {
      els.bridges.textContent = `Bridges on the way: ${chk.bridges.join(", ")}. They are listed in the notes.`;
      els.bridges.classList.remove("hidden");
    } else {
      els.bridges.classList.add("hidden");
    }
    // Name the course until the rower types a name of their own.
    const typed = els.name.value.trim();
    if (!typed || typed === state.autoName) {
      state.autoName = G.courseName(placeName(state.start), state.mode, builderParams().lengthM, chk.lengthM);
      els.name.value = state.autoName;
    }
    if (!els.country.value) guessCountry(state.start);
    updateSave();
  }

  function drawMarkers() {
    markerLayer.clearLayers();
    const add = (p, cls, label, onMove) => {
      const m = L.marker([p.lat, p.lon], { icon: pin(cls, label), draggable: true, keyboard: true, title: cls }).addTo(markerLayer);
      m.on("dragend", () => { const ll = m.getLatLng(); onMove({ lat: ll.lat, lon: ll.lng }); retrace(); });
      return m;
    };
    if (state.start) add(state.start, "start", "S", (p) => { state.start = p; });
    state.vias.forEach((v, i) => add(v, "via", "", (p) => { state.vias[i] = p; }).on("contextmenu", () => { state.vias.splice(i, 1); retrace(); }));
    if (state.mode === "finish" && state.finish) add(state.finish, "finish", "F", (p) => { state.finish = p; });
    if (state.mode === "turn" && state.turnAt) add(state.turnAt, "turn", "T", (p) => { state.turnAt = p; });
  }

  function drawCourse() {
    courseLayer.clearLayers();
    const c = state.course;
    if (!c) return;
    const bad = state.check && state.check.errors.length;
    // High contrast: bolder gates and line that stand out on satellite or a muted base map.
    const hc = layers.highContrast;
    for (const poly of c.polygons) {
      const isEnd = poly.order === 0 || poly.order === c.polygons.length - 1;
      const gateColour = hc ? "#e65c00" : "#0a7";
      L.polygon(poly.points.map((p) => [p.lat, p.lon]), {
        color: isEnd ? (poly.order === 0 ? "#1b8a3a" : "#b3261e") : gateColour,
        weight: hc ? 4 : 2, fillOpacity: hc ? 0.45 : 0.35, interactive: true,
      }).bindTooltip(escapeHtml(poly.name)).addTo(courseLayer);
    }
    const lineColour = bad ? "#c33" : hc ? "#ffd400" : "#0b3d91";
    L.polyline(c.path.map((p) => [p.lat, p.lon]), { color: lineColour, weight: hc ? 6 : 4, opacity: 0.9 }).addTo(courseLayer);
    if (state.mode === "oab" && state.turnPoint) {
      L.marker([state.turnPoint.lat, state.turnPoint.lon], { icon: pin("turn", "T"), interactive: false }).addTo(courseLayer);
    }
    const end = c.path[c.path.length - 1];
    if (state.mode === "length") L.marker([end.lat, end.lon], { icon: pin("finish", "F"), interactive: false }).addTo(courseLayer);
    const b = L.latLngBounds(c.path.map((p) => [p.lat, p.lon]));
    if (!map.getBounds().contains(b)) map.fitBounds(b.pad(0.15));
  }

  // ── Save, downloads, country ─────────────────────────────────────────────────
  function canSave() {
    return state.signedIn && state.course && state.check && !state.check.errors.length && els.name.value.trim() && els.country.value;
  }

  function updateSave() {
    els.save.disabled = !canSave();
    els.save.textContent = S.saveLabel(state.editingId);
    els.save.title = !state.signedIn ? "Sign in with intervals.icu to save"
      : state.editingId ? "Saves over the course you saved or opened. Clear to start a new one." : "";
    const canDownload = S.downloadsAllowed(state.course, state.check);
    els.downloads.forEach((b) => {
      b.disabled = !canDownload;
      b.title = canDownload ? "" : "Fix the problems listed above to download the course";
    });
  }

  function currentCourse() {
    const c = JSON.parse(JSON.stringify(state.course));
    c.name = els.name.value.trim() || c.name;
    c.country = els.country.value;
    let notes = els.notes.value.trim();
    if (state.check && state.check.bridges.length && !/Bridges:/.test(notes)) {
      notes = (notes ? notes + "\n" : "") + `Bridges: ${state.check.bridges.join(", ")}.`;
    }
    if (notes) c.notes = notes; else delete c.notes;
    return c;
  }

  function download(kind) {
    if (!S.downloadsAllowed(state.course, state.check)) return;
    const c = currentCourse();
    const safe = (c.name || "course").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60);
    const body = kind === "json" ? JSON.stringify(c, null, 2) + "\n" : kind === "kml" ? G.courseToKml(c) : G.courseToGpx(c);
    const type = kind === "json" ? "application/json" : kind === "kml" ? "application/vnd.google-earth.kml+xml" : "application/gpx+xml";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([body], { type }));
    a.download = `${safe}.${kind}`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function showSaveResult(nodes, isError) {
    els.saveResult.textContent = "";
    nodes.forEach((n) => els.saveResult.appendChild(typeof n === "string" ? document.createTextNode(n) : n));
    els.saveResult.classList.toggle("error", !!isError);
    els.saveResult.classList.remove("hidden");
  }

  function link(href, text) {
    const a = document.createElement("a");
    a.href = window.rownativeAppendToHref ? window.rownativeAppendToHref(href) : href;
    a.textContent = text;
    return a;
  }

  async function save() {
    if (!canSave()) return;
    els.save.disabled = true;
    const payload = { course: currentCourse(), visibility: els.visibility.value, params: builderParams() };
    const req = S.saveRequest(state.editingId, API_BASE);
    try {
      const res = await fetch(req.url, {
        method: req.method,
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) { showSaveResult(["Your sign-in has expired. ", link("/oauth/authorize", "Sign in again"), "."], true); return; }
      if (!res.ok) { showSaveResult([`Not saved: ${data.error || res.statusText}`], true); return; }
      state.editingId = data.route.id;
      history.replaceState(null, "", window.rownativeAppendToHref ? window.rownativeAppendToHref(`create.html?id=${encodeURIComponent(data.route.id)}`) : `create.html?id=${encodeURIComponent(data.route.id)}`);
      const parts = [`Saved as ${data.route.course.name} (${fmtLen(data.route.course.distance_m)}). `, link("my-routes.html", "Open My courses"), " to share it, download it or submit it to the library."];
      showSaveResult(parts, false);
    } catch (e) {
      showSaveResult([`Not saved: ${e.message || "network error"}`], true);
    } finally {
      updateSave();
    }
  }

  async function loadCountries() {
    try {
      const res = await fetch("./index.json");
      const idx = await res.json();
      state.index = Array.isArray(idx) ? idx : (idx.courses || []);
    } catch (e) {
      state.index = [];
    }
    const set = new Set(state.index.map((c) => c.country).filter(Boolean));
    state.countries = Array.from(set).sort((a, b) => a.localeCompare(b));
    els.country.textContent = "";
    const blank = document.createElement("option");
    blank.value = "";
    blank.textContent = "Choose a country…";
    els.country.appendChild(blank);
    for (const c of state.countries) {
      const o = document.createElement("option");
      o.value = c;
      o.textContent = c;
      els.country.appendChild(o);
    }
    const other = document.createElement("option");
    other.value = "__other";
    other.textContent = "Other…";
    els.country.appendChild(other);
  }

  /** Guess from the nearest library course (within 100 km); the rower can change it. */
  function guessCountry(p) {
    let best = null, bd = 100000;
    for (const c of state.index) {
      if (!Number.isFinite(c.center_lat) || !c.country) continue;
      const d = G.haversineM(p.lat, p.lon, c.center_lat, c.center_lon);
      if (d < bd) { bd = d; best = c.country; }
    }
    if (best) els.country.value = best;
  }

  els.country.addEventListener("change", () => {
    if (els.country.value !== "__other") { updateSave(); return; }
    const v = (window.prompt("Country name or code") || "").trim();
    if (v) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = v;
      els.country.insertBefore(o, els.country.lastChild);
      els.country.value = v;
    } else {
      els.country.value = "";
    }
    updateSave();
  });

  // ── Auth ─────────────────────────────────────────────────────────────────────
  async function checkAuth() {
    let data = { athleteId: null };
    try {
      const res = await fetch(API_BASE + "/me", { credentials: "include" });
      data = await res.json();
    } catch (e) { /* treat as signed out */ }
    state.signedIn = !!data.athleteId;
    $("sign-in-link").classList.toggle("hidden", state.signedIn);
    $("sign-out-link").classList.toggle("hidden", !state.signedIn);
    $("user-info").classList.toggle("hidden", !state.signedIn);
    $("user-info").textContent = state.signedIn ? "Signed in" : "";
    $("my-routes-link").classList.toggle("hidden", !state.signedIn);
    $("my-times-link").classList.toggle("hidden", !state.signedIn);
    els.signinPrompt.classList.toggle("hidden", state.signedIn);
    updateSave();
    return state.signedIn;
  }

  async function loadForEdit(id) {
    try {
      const res = await fetch(`${API_BASE}/me/routes/${encodeURIComponent(id)}`, { credentials: "include" });
      if (!res.ok) throw new Error(res.status === 404 ? "That course was not found among yours." : `HTTP ${res.status}`);
      const { route } = await res.json();
      state.editingId = route.id;
      const p = route.params || {};
      els.name.value = route.course.name || "";
      els.notes.value = (route.course.notes || "").replace(/\n?Bridges: .*$/, "");
      els.visibility.value = route.visibility === "link" ? "link" : "private";
      if (route.course.country) {
        if (![...els.country.options].some((o) => o.value === route.course.country)) {
          const o = document.createElement("option");
          o.value = o.textContent = route.course.country;
          els.country.insertBefore(o, els.country.lastChild);
        }
        els.country.value = route.course.country;
      }
      const path = route.course.path || [];
      state.mode = p.mode || "finish";
      document.querySelector(`input[name="mode"][value="${state.mode}"]`).checked = true;
      showModeControls();
      state.start = p.start || path[0] || null;
      state.finish = p.finish || path[path.length - 1] || null;
      state.turnAt = p.turn || null;
      state.vias = p.vias || [];
      if (p.lengthM) {
        const opt = [...els.lengthPreset.options].find((o) => Number(o.value) === p.lengthM);
        if (opt) els.lengthPreset.value = opt.value;
        else { els.lengthPreset.value = "custom"; els.lengthCustom.value = p.lengthM; els.lengthCustom.classList.remove("hidden"); }
      }
      if (p.direction) els.direction.value = p.direction;
      if (p.keep) els.keepSide.value = p.keep;
      if (state.start) map.setView([state.start.lat, state.start.lon], 14);
      retrace();
    } catch (e) {
      setStatus(`Could not open the course: ${e.message}`);
    }
  }

  // ── Events ───────────────────────────────────────────────────────────────────
  map.on("click", (e) => {
    const p = { lat: e.latlng.lat, lon: e.latlng.lng };
    if (!state.start) state.start = p;
    else if (state.viaMode) state.vias.push(p);
    else if (modeInfo().second) state[modeInfo().second] = p;
    else state.start = p;
    retrace();
  });

  document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener("change", () => {
    state.mode = r.value;
    showModeControls();
    retrace();
  }));
  els.lengthPreset.addEventListener("change", () => {
    els.lengthCustom.classList.toggle("hidden", els.lengthPreset.value !== "custom");
    retrace();
  });
  els.lengthCustom.addEventListener("change", retrace);
  els.direction.addEventListener("change", retrace);
  els.keepSide.addEventListener("change", retrace);
  els.via.addEventListener("click", () => {
    state.viaMode = !state.viaMode;
    els.via.setAttribute("aria-pressed", String(state.viaMode));
    map.getContainer().classList.toggle("via-mode", state.viaMode);
    updateStepHint();
  });
  els.retrace.addEventListener("click", retrace);
  els.clear.addEventListener("click", () => {
    S.clearBuilder(state, els);
    history.replaceState(null, "", `${location.pathname}${S.addressWithoutId(location.search)}${location.hash}`);
    els.via.setAttribute("aria-pressed", "false");
    map.getContainer().classList.remove("via-mode");
    retrace();
  });
  els.name.addEventListener("input", updateSave);
  els.save.addEventListener("click", save);
  els.downloads.forEach((b) => b.addEventListener("click", () => download(b.dataset.download)));

  // Test hook: lets the page's own tests read the built course without scraping the DOM.
  window.rownativeRouteBuilder = { state, retrace, map };

  restoreView();
  updateStepHint();
  Promise.all([checkAuth(), loadCountries()]).then(() => {
    const id = new URLSearchParams(location.search).get("id");
    if (id) loadForEdit(id);
  });
})();
