/**
 * Route builder geometry (no DOM, no network): turns OpenStreetMap water into a rowable
 * line and the line into a course file in the courses/SCHEMA.md shape.
 *
 * Pipeline:
 *   parseOverpass(json)          -> water areas, waterway lines, barriers, locks, restrictions
 *   createWaterGrid(features)    -> raster of rowable water with distance-to-bank per cell
 *   snapToWater / trace*         -> centre-seeking shortest path on that raster, smoothed
 *   buildCourse / buildOutAndBack-> Start, Gate n, Finish polygons + path + distance_m
 *   validateCourse               -> the same checks as scripts/validate_course.py
 *
 * The grid lives in Web Mercator so the water overlay lines up with the map tiles exactly;
 * distances on it are scaled by cos(lat0) to read in metres. Final lengths use haversine.
 *
 * Used by site/create.html in the browser and by test/route-geometry.test.js under node.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.RouteGeometry = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ── Limits (mirroring scripts/validate_course.py and courses #34) ─────────────
  const EARTH_RADIUS = 6371000;
  const MIN_COURSE_LENGTH_M = 100;
  const MAX_COURSE_LENGTH_M = 25000;
  const MAX_CONSECUTIVE_GAP_M = 25000;
  const PATH_GATE_TOLERANCE_M = 250;
  const POLYGON_EXTENT_WARN_M = 500;
  const PATH_LIKE_MIN_VERTICES = 12;
  const PATH_LIKE_MIN_EXTENT_M = 1000;
  const DISTANCE_MISMATCH_WARN_FRACTION = 0.1;
  const DISTANCE_MISMATCH_WARN_MIN_M = 50;

  /** A single scull with blades is 6–7 m wide: refuse water narrower than this. */
  const MIN_WATER_WIDTH_M = 8;
  const MIN_CLEARANCE_M = MIN_WATER_WIDTH_M / 2;
  /** Banks closer than this (m) start to cost more, so the line keeps to the middle of rivers. */
  const CENTRE_PULL_M = 25;
  /**
   * Straights keep this far off the banks where there is room (courses#35), and 90% of the
   * water's half-width where there isn't.
   */
  const BANK_CLEARANCE_M = 50;
  const KEEP_CLEARANCE = 0.9;
  /** Before string-pulling, the searched line moves up to this far towards the middle of the water. */
  const CENTRE_CLIMB_M = 150;
  /** Corners between straights are rounded over at most this distance either side. */
  const CORNER_ROUND_M = 25;
  /** A via-point is approached on a straight from at most this far back along the line... */
  const VIA_APPROACH_M = [200, 150, 100, 70, 50, 35, 25, 15];
  /** ...and its corner rounded so the line passes within this of the point (courses#48). */
  const VIA_ROUND_MISS_M = 8;
  /** Out and back: the outbound lane is moved onto a via-point until it passes this close... */
  const VIA_LANE_MISS_M = 5;
  /** ...in at most this many builds. */
  const VIA_LANE_TRIES = 4;
  /** How far back along the line a swing out past the finish is looked for. */
  const END_LOOKBACK_M = 600;
  /** String-pulling gives up on a straight after this many cells it can't see in a row. */
  const SMOOTH_LOOKAHEAD_CELLS = 150;
  /** A start or finish further than this from rowable water is refused. */
  const MAX_SNAP_M = 150;
  const STAKE_RADIUS_M = 10;
  const STAKE_ROOM_M = 20;
  /** The stake turn reaches at most this far past the turn point, however far apart the lanes. */
  const STAKE_RADIUS_MAX_M = 20;
  /** Out-and-back lanes sit at most this far either side of the centre line... */
  const OAB_LANE_MAX_M = 50;
  /** ...and their gates stop this short of it, so the two lanes' gates never touch. */
  const LANE_GAP_M = 1;
  /** Angles round the stake turn (0 = outbound lane, PI/2 = past the stake) that get a gate. */
  const ARC_GATE_ANGLES = [Math.PI / 6, Math.PI / 3];
  /** Never load water further than this around the points. */
  const MAX_WATER_MARGIN_M = 20000;
  /** The outbound leg is traced this much longer than half the out-and-back. */
  const OAB_LEG_MARGIN_M = 60;
  const GATE_MIN_HALF_M = 10;
  const GATE_MAX_HALF_M = 150;
  const GATE_DEPTH_M = 15;
  const GATE_MAX_SPACING_M = 500;
  const GATE_MIN_SPACING_M = 20;
  /** Allowed shortfall of the gate chord against the traced path between two gates. */
  const GATE_CHORD_SLACK = 0.002;
  /** Thinning a winding course to MAX_GATES may shorten its gate-to-gate distance this much. */
  const MAX_GATE_SHORTFALL = 0.008;
  /** The worker stores at most this many polygons per course. */
  const MAX_GATES = 300;
  const PATH_STEP_M = 15;
  const MAX_GRID_CELLS = 6000000;
  const MIN_CELL_M = 3;
  /** Fine re-check grids cover the line this much at a time, with this margin either side. */
  const FINE_CHUNK_M = 1500;
  const FINE_MARGIN_M = 150;
  /** Water this close to a lock gate or chamber counts as passable, whatever its width. */
  const LOCK_PASS_M = 30;

  const DEFAULT_LINE_WIDTH_M = { river: 20, canal: 12, tidal_channel: 15, fairway: 40, stream: 3 };
  const AREA_WATERWAYS = new Set(["riverbank", "dock", "boatyard"]);
  const LINE_WATERWAYS = new Set(Object.keys(DEFAULT_LINE_WIDTH_M));
  const REFUSE_BARRIERS = new Set(["dam", "weir", "waterfall"]);

  // ── Small geometry helpers ─────────────────────────────────────────────────────
  const rad = (d) => (d * Math.PI) / 180;
  const deg = (r) => (r * 180) / Math.PI;

  function haversineM(lat1, lon1, lat2, lon2) {
    const p1 = rad(lat1), p2 = rad(lat2);
    const dp = rad(lat2 - lat1), dl = rad(lon2 - lon1);
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return EARTH_RADIUS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  const distLL = (a, b) => haversineM(a.lat, a.lon, b.lat, b.lon);

  function pathLengthM(path) {
    let t = 0;
    for (let i = 1; i < path.length; i++) t += distLL(path[i - 1], path[i]);
    return t;
  }

  function round6(v) {
    return Math.round(v * 1e6) / 1e6;
  }

  /** Local equirectangular frame (metres) around a reference point, for small shapes. */
  function localFrame(ref) {
    const k = (Math.PI / 180) * EARTH_RADIUS;
    const c = Math.cos(rad(ref.lat));
    return {
      toXY: (p) => ({ x: (p.lon - ref.lon) * k * c, y: (p.lat - ref.lat) * k }),
      toLL: (x, y) => ({ lat: ref.lat + y / k, lon: ref.lon + x / (k * c) }),
    };
  }

  // ── Validator port (scripts/validate_course.py) ────────────────────────────────
  function stripDuplicateClosingVertex(points) {
    const out = [];
    for (const p of points) {
      const last = out[out.length - 1];
      if (last && last.lat === p.lat && last.lon === p.lon) continue;
      out.push(p);
    }
    if (out.length >= 4 && out[0].lat === out[out.length - 1].lat && out[0].lon === out[out.length - 1].lon) {
      out.pop();
    }
    return out;
  }

  function polygonCentroid(points) {
    let la = 0, lo = 0;
    for (const p of points) { la += p.lat; lo += p.lon; }
    return { lat: la / points.length, lon: lo / points.length };
  }

  function polygonExtentM(points) {
    const pts = stripDuplicateClosingVertex(points);
    let m = 0;
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) m = Math.max(m, distLL(pts[i], pts[j]));
    }
    return m;
  }

  function pointToSegmentM(lat, lon, a, b) {
    const k = (Math.PI / 180) * EARTH_RADIUS;
    const c = Math.cos(rad(lat));
    const ax = (a.lon - lon) * k * c, ay = (a.lat - lat) * k;
    const bx = (b.lon - lon) * k * c, by = (b.lat - lat) * k;
    const dx = bx - ax, dy = by - ay;
    if (dx === 0 && dy === 0) return Math.hypot(ax, ay);
    let t = -(ax * dx + ay * dy) / (dx * dx + dy * dy);
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(ax + t * dx, ay + t * dy);
  }

  function pathMinDistanceM(path, lat, lon) {
    if (path.length === 1) return haversineM(lat, lon, path[0].lat, path[0].lon);
    let m = Infinity;
    for (let i = 0; i < path.length - 1; i++) m = Math.min(m, pointToSegmentM(lat, lon, path[i], path[i + 1]));
    return m;
  }

  function polygonAreaSigned(points) {
    const n = points.length;
    if (n < 3) return 0;
    let t = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      t += points[i].lon * points[j].lat - points[j].lon * points[i].lat;
    }
    return t / 2;
  }

  function segmentsIntersect(a1, a2, b1, b2) {
    const cross = (o, a, b) => (a.lon - o.lon) * (b.lat - o.lat) - (a.lat - o.lat) * (b.lon - o.lon);
    const onSeg = (p, q, r) =>
      Math.min(q.lat, r.lat) <= p.lat && p.lat <= Math.max(q.lat, r.lat) &&
      Math.min(q.lon, r.lon) <= p.lon && p.lon <= Math.max(q.lon, r.lon);
    const o1 = cross(a1, a2, b1), o2 = cross(a1, a2, b2), o3 = cross(b1, b2, a1), o4 = cross(b1, b2, a2);
    if (o1 * o2 < 0 && o3 * o4 < 0) return true;
    if (o1 === 0 && onSeg(b1, a1, a2)) return true;
    if (o2 === 0 && onSeg(b2, a1, a2)) return true;
    if (o3 === 0 && onSeg(a1, b1, b2)) return true;
    if (o4 === 0 && onSeg(a2, b1, b2)) return true;
    return false;
  }

  function polygonSelfIntersects(points) {
    const n = points.length;
    if (n < 4) return false;
    for (let i = 0; i < n; i++) {
      for (let k = i + 1; k < n; k++) {
        const j = (i + 1) % n, l = (k + 1) % n;
        if (i === k || i === l || j === k || j === l) continue;
        if (segmentsIntersect(points[i], points[j], points[k], points[l])) return true;
      }
    }
    return false;
  }

  function pointInPolygonLL(pt, points) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const xi = points[i].lon, yi = points[i].lat, xj = points[j].lon, yj = points[j].lat;
      if ((yi > pt.lat) !== (yj > pt.lat) && pt.lon < ((xj - xi) * (pt.lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  /** { south, west, north, east } around every point of every ring. */
  function ringsBox(rings) {
    const b = { south: Infinity, west: Infinity, north: -Infinity, east: -Infinity };
    for (const r of rings) {
      for (const p of r) {
        b.south = Math.min(b.south, p.lat); b.north = Math.max(b.north, p.lat);
        b.west = Math.min(b.west, p.lon); b.east = Math.max(b.east, p.lon);
      }
    }
    return b;
  }

  function bboxesOverlap(a, b) {
    const box = (pts) => {
      let a0 = Infinity, a1 = -Infinity, o0 = Infinity, o1 = -Infinity;
      for (const p of pts) { a0 = Math.min(a0, p.lat); a1 = Math.max(a1, p.lat); o0 = Math.min(o0, p.lon); o1 = Math.max(o1, p.lon); }
      return [a0, a1, o0, o1];
    };
    const A = box(a), B = box(b);
    return !(A[1] < B[0] || B[1] < A[0] || A[3] < B[2] || B[3] < A[2]);
  }

  function polygonsOverlap(a, b) {
    if (!bboxesOverlap(a, b)) return false;
    for (const p of a) if (pointInPolygonLL(p, b)) return true;
    for (const p of b) if (pointInPolygonLL(p, a)) return true;
    for (let i = 0; i < a.length; i++) {
      for (let j = 0; j < b.length; j++) {
        if (segmentsIntersect(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
      }
    }
    return false;
  }

  function polygonChainLengthM(polygons) {
    const cs = polygons.map((p) => polygonCentroid(stripDuplicateClosingVertex(p.points)));
    let t = 0;
    for (let i = 1; i < cs.length; i++) t += distLL(cs[i - 1], cs[i]);
    return t;
  }

  const isNum = (v) => typeof v === "number" && Number.isFinite(v);

  /**
   * Same rules as validate_course.py: returns { ok, error, warnings }.
   * A course the builder saves must come back ok with no warnings.
   */
  function validateCourse(data) {
    const fail = (error) => ({ ok: false, error, warnings: [] });
    if (!data || typeof data !== "object" || Array.isArray(data)) return fail("Top-level JSON must be an object");
    for (const key of ["id", "name", "country", "center_lat", "center_lon", "distance_m", "status", "polygons"]) {
      if (!(key in data)) return fail(`Missing required field: ${key}`);
    }
    if (data.status !== "provisional" && data.status !== "established") return fail(`Invalid status: ${data.status}`);
    if (!Array.isArray(data.polygons)) return fail("polygons must be an array");
    if (data.polygons.length < 2) return fail("At least two polygons required");
    const polygons = data.polygons.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    for (let i = 0; i < polygons.length; i++) {
      const poly = polygons[i];
      if (!poly || !("name" in poly) || !("order" in poly) || !("points" in poly)) return fail(`Polygon ${i}: missing name, order, or points`);
      if (!Array.isArray(poly.points)) return fail(`Polygon ${i} (${poly.name}): points must be array`);
      if (poly.points.length < 3) return fail(`Polygon ${i} (${poly.name}): at least 3 points required`);
      for (let j = 0; j < poly.points.length; j++) {
        const p = poly.points[j];
        if (!p || !("lat" in p) || !("lon" in p)) return fail(`Polygon ${i} (${poly.name}) point ${j}: lat and lon required`);
        if (!isNum(p.lat) || !isNum(p.lon)) return fail(`Polygon ${i} (${poly.name}) point ${j}: lat/lon must be numbers`);
      }
      const geo = stripDuplicateClosingVertex(poly.points);
      if (geo.length < 3) return fail(`Polygon ${i} (${poly.name}): at least 3 distinct vertices required`);
      if (Math.abs(polygonAreaSigned(geo)) < 1e-12) return fail(`Polygon ${i} (${poly.name}): zero area (degenerate)`);
      if (polygonSelfIntersects(geo)) return fail(`Polygon ${i} (${poly.name}): self-intersecting edges`);
    }
    const cs = polygons.map((p) => polygonCentroid(stripDuplicateClosingVertex(p.points)));
    let total = 0;
    for (let i = 1; i < cs.length; i++) {
      const d = distLL(cs[i - 1], cs[i]);
      if (d > MAX_CONSECUTIVE_GAP_M) return fail(`Consecutive polygon gap ${d.toFixed(0)}m > ${MAX_CONSECUTIVE_GAP_M}m (between polygon ${i - 1} and ${i})`);
      total += d;
    }
    if (total < MIN_COURSE_LENGTH_M) return fail(`Course length ${total.toFixed(0)}m < ${MIN_COURSE_LENGTH_M}m`);
    if (total > MAX_COURSE_LENGTH_M) return fail(`Course length ${total.toFixed(0)}m > ${MAX_COURSE_LENGTH_M}m`);
    for (let i = 0; i < polygons.length; i++) {
      for (let j = i + 1; j < polygons.length; j++) {
        if (polygonsOverlap(stripDuplicateClosingVertex(polygons[i].points), stripDuplicateClosingVertex(polygons[j].points))) {
          return fail(`Polygons ${i} (${polygons[i].name}) and ${j} (${polygons[j].name}) overlap`);
        }
      }
    }
    if (data.path !== undefined && data.path !== null) {
      const err = validatePath(data.path, polygons);
      if (err) return fail(err);
    }
    return { ok: true, error: null, warnings: courseWarnings(data) };
  }

  function validatePath(path, polygons) {
    if (!Array.isArray(path)) return "path must be an array of {lat, lon} points";
    if (path.length < 2) return "path: at least 2 points required";
    for (let j = 0; j < path.length; j++) {
      const p = path[j];
      if (!p || typeof p !== "object" || !("lat" in p) || !("lon" in p)) return `path point ${j}: lat and lon required`;
      if (!isNum(p.lat) || !isNum(p.lon)) return `path point ${j}: lat/lon must be numbers`;
      if (p.lat < -90 || p.lat > 90 || p.lon < -180 || p.lon > 180) return `path point ${j}: lat/lon out of range`;
    }
    for (let j = 0; j < path.length - 1; j++) {
      const d = distLL(path[j], path[j + 1]);
      if (d > MAX_CONSECUTIVE_GAP_M) return `path: gap ${d.toFixed(0)}m > ${MAX_CONSECUTIVE_GAP_M}m between points ${j} and ${j + 1}`;
    }
    for (let i = 0; i < polygons.length; i++) {
      const pts = stripDuplicateClosingVertex(polygons[i].points);
      const c = polygonCentroid(pts);
      const tol = Math.max(PATH_GATE_TOLERANCE_M, polygonExtentM(pts));
      const d = pathMinDistanceM(path, c.lat, c.lon);
      if (d > tol) return `path passes ${d.toFixed(0)}m from polygon ${i} (${polygons[i].name}); must be within ${tol.toFixed(0)}m`;
    }
    return null;
  }

  function courseWarnings(data) {
    const warnings = [];
    const polygons = (data.polygons || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    polygons.forEach((poly, i) => {
      const pts = stripDuplicateClosingVertex(poly.points);
      const extent = polygonExtentM(pts);
      if (pts.length >= PATH_LIKE_MIN_VERTICES && extent >= PATH_LIKE_MIN_EXTENT_M) {
        warnings.push(`polygon ${i} (${poly.name}) looks like a traced route (${pts.length} vertices, ${extent.toFixed(0)}m across); store it in \`path\` instead`);
      } else if (extent > POLYGON_EXTENT_WARN_M) {
        warnings.push(`polygon ${i} (${poly.name}) is ${extent.toFixed(0)}m across (> ${POLYGON_EXTENT_WARN_M}m); check for a stray vertex`);
      }
    });
    const orders = polygons.map((p) => p.order);
    if (polygons.length && orders.some((o, i) => o !== i)) warnings.push(`polygon orders are [${orders.join(", ")}]; expected 0..${polygons.length - 1}`);
    if (polygons.length >= 2 && isNum(data.distance_m)) {
      const chain = polygonChainLengthM(polygons);
      const diff = Math.abs(data.distance_m - chain);
      if (chain > 0 && diff > DISTANCE_MISMATCH_WARN_MIN_M && diff / chain > DISTANCE_MISMATCH_WARN_FRACTION) {
        warnings.push(`distance_m is ${data.distance_m.toFixed(0)} but the polygon chain measures ${chain.toFixed(0)}m`);
      }
    }
    return warnings;
  }

  // ── OpenStreetMap water ────────────────────────────────────────────────────────
  /** Overpass QL for everything the builder needs inside a bbox {south, west, north, east}. */
  function buildOverpassQuery(b) {
    const bb = `(${b.south.toFixed(5)},${b.west.toFixed(5)},${b.north.toFixed(5)},${b.east.toFixed(5)})`;
    return `[out:json][timeout:90];
(
  way["natural"="water"]${bb};
  relation["natural"="water"]${bb};
  way["waterway"~"^(riverbank|dock|boatyard)$"]${bb};
  relation["waterway"="riverbank"]${bb};
  way["landuse"~"^(reservoir|basin)$"]${bb};
  way["waterway"~"^(river|canal|tidal_channel|fairway|stream)$"]${bb};
  node["waterway"~"^(dam|weir|waterfall|lock_gate)$"]${bb};
  way["waterway"~"^(dam|weir|waterfall|lock_gate)$"]${bb};
  node["lock"="yes"]${bb};
  way["lock"="yes"]${bb};
  way["bridge"]["bridge"!="no"]["highway"]${bb};
  way["bridge"]["bridge"!="no"]["railway"]${bb};
  way["leisure"="nature_reserve"]${bb};
  relation["leisure"="nature_reserve"]${bb};
  way["landuse"="military"]${bb};
  way["boat"="no"]${bb};
  way["access"="no"]["natural"="water"]${bb};
);
out geom;`;
  }

  const geomLL = (g) => (g || []).map((p) => ({ lat: p.lat, lon: p.lon }));

  /** Join open ways into closed rings (multipolygon members arrive in pieces). */
  function assembleRings(segments) {
    const rings = [];
    const pool = segments.filter((s) => s.length >= 2).map((s) => s.slice());
    const same = (a, b) => Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lon - b.lon) < 1e-9;
    while (pool.length) {
      let ring = pool.shift();
      let grew = true;
      while (!same(ring[0], ring[ring.length - 1]) && grew) {
        grew = false;
        for (let i = 0; i < pool.length; i++) {
          const s = pool[i];
          const end = ring[ring.length - 1];
          if (same(end, s[0])) ring = ring.concat(s.slice(1));
          else if (same(end, s[s.length - 1])) ring = ring.concat(s.slice(0, -1).reverse());
          else if (same(ring[0], s[s.length - 1])) ring = s.slice(0, -1).concat(ring);
          else if (same(ring[0], s[0])) ring = s.slice(1).reverse().concat(ring);
          else continue;
          pool.splice(i, 1);
          grew = true;
          break;
        }
      }
      if (ring.length >= 4) rings.push(ring);
    }
    return rings;
  }

  function featureName(tags) {
    if (!tags) return null;
    return tags.name || tags["name:en"] || tags.ref || null;
  }

  function isWaterArea(tags) {
    if (!tags) return false;
    if (tags.natural === "water") return true;
    if (AREA_WATERWAYS.has(tags.waterway)) return true;
    if (tags.landuse === "reservoir" || tags.landuse === "basin") return true;
    return false;
  }

  /**
   * Split an Overpass `out geom` reply into what the builder uses. Unknown shapes are skipped.
   * Returns { areas, lines, barriers, locks, bridges, restrictions }.
   */
  function parseOverpass(json) {
    const out = { areas: [], lines: [], barriers: [], locks: [], bridges: [], restrictions: [] };
    for (const el of (json && json.elements) || []) {
      const tags = el.tags || {};
      const name = featureName(tags);
      if (el.type === "node") {
        const pt = { lat: el.lat, lon: el.lon };
        if (REFUSE_BARRIERS.has(tags.waterway)) out.barriers.push({ kind: tags.waterway, name, coords: [pt], tags });
        else if (tags.waterway === "lock_gate" || tags.lock === "yes") out.locks.push({ name, coords: [pt], tags });
        continue;
      }
      if (el.type === "way") {
        const coords = geomLL(el.geometry);
        if (coords.length < 2) continue;
        const closed = coords.length >= 4 && coords[0].lat === coords[coords.length - 1].lat && coords[0].lon === coords[coords.length - 1].lon;
        if (REFUSE_BARRIERS.has(tags.waterway)) out.barriers.push({ kind: tags.waterway, name, coords, tags });
        if (tags.waterway === "lock_gate" || tags.lock === "yes") out.locks.push({ name, coords, tags });
        if (tags.bridge && tags.bridge !== "no" && (tags.highway || tags.railway)) out.bridges.push({ name, coords, tags });
        if (tags.leisure === "nature_reserve" || tags.landuse === "military" || tags.boat === "no" || (tags.access === "no" && tags.natural === "water")) {
          out.restrictions.push({ name, rings: closed ? [coords] : [], line: closed ? null : coords, tags });
        }
        if (isWaterArea(tags) && closed) out.areas.push({ name, rings: [coords], tags });
        else if (LINE_WATERWAYS.has(tags.waterway)) {
          out.lines.push({ name, coords, tags });
          // A culverted or tunnelled reach is water no boat can row: refuse it like a weir,
          // along its whole length and across the waterway's width.
          const under = undergroundKind(tags);
          if (under) out.barriers.push({ kind: under, name, coords, tags, alongM: lineWidthM(tags) / 2 + 2 });
        }
        continue;
      }
      if (el.type === "relation") {
        const outers = [], inners = [];
        for (const m of el.members || []) {
          if (m.type !== "way" || !m.geometry) continue;
          (m.role === "inner" ? inners : outers).push(geomLL(m.geometry));
        }
        const rings = assembleRings(outers).concat(assembleRings(inners));
        if (!rings.length) continue;
        if (isWaterArea(tags)) out.areas.push({ name, rings, tags });
        if (tags.leisure === "nature_reserve") out.restrictions.push({ name, rings, line: null, tags });
      }
    }
    return out;
  }

  /**
   * "culvert" or "tunnel" for a waterway that runs underground, else null. covered=yes alone
   * is left rowable: OSM uses it for a river under a wide bridge or deck, as on the Svratka
   * where it enters the Brno reservoir.
   */
  function undergroundKind(tags) {
    if (tags.tunnel === "culvert") return "culvert";
    if (tags.tunnel && tags.tunnel !== "no") return "tunnel";
    return null;
  }

  /** Width (m) of a waterway line: its width tag, else a typical width for its kind. */
  function lineWidthM(tags) {
    return parseWidthM(tags, DEFAULT_LINE_WIDTH_M[tags.waterway] || 10);
  }

  function parseWidthM(tags, fallback) {
    const raw = tags && tags.width;
    if (raw) {
      const v = parseFloat(String(raw).replace(",", "."));
      if (Number.isFinite(v) && v > 0 && v < 2000) return v;
    }
    return fallback;
  }

  // ── Water raster ───────────────────────────────────────────────────────────────
  const mercX = (lon) => EARTH_RADIUS * rad(lon);
  const mercY = (lat) => EARTH_RADIUS * Math.log(Math.tan(Math.PI / 4 + rad(lat) / 2));
  const invMercLon = (x) => deg(x / EARTH_RADIUS);
  const invMercLat = (y) => deg(2 * Math.atan(Math.exp(y / EARTH_RADIUS)) - Math.PI / 2);

  const EDT_INF = 1e20; // "no land seen yet" in the distance transform

  /** 1-D squared Euclidean distance transform (Felzenszwalb & Huttenlocher). */
  function edt1d(f, n, d, v, z) {
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
  }

  /** Scanline fill one area's rings together (even-odd, so islands stay land). */
  function fillArea(rings, water, cols, rows) {
    const edges = [];
    let y0 = Infinity, y1 = -Infinity;
    for (const pts of rings) {
      for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i], q = pts[i + 1];
        if (p.y === q.y) continue;
        edges.push(p.y < q.y ? [p.x, p.y, q.x, q.y] : [q.x, q.y, p.x, p.y]);
        y0 = Math.min(y0, p.y, q.y);
        y1 = Math.max(y1, p.y, q.y);
      }
    }
    const r0 = Math.max(0, Math.floor(y0)), r1 = Math.min(rows - 1, Math.ceil(y1));
    const xs = [];
    for (let r = r0; r <= r1; r++) {
      const yc = r + 0.5;
      xs.length = 0;
      for (const e of edges) {
        if (yc < e[1] || yc >= e[3]) continue;
        xs.push(e[0] + ((yc - e[1]) * (e[2] - e[0])) / (e[3] - e[1]));
      }
      xs.sort((a1, b1) => a1 - b1);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const c0 = Math.max(0, Math.ceil(xs[i] - 0.5)), c1 = Math.min(cols - 1, Math.floor(xs[i + 1] - 0.5));
        for (let c = c0; c <= c1; c++) water[r * cols + c] = 1;
      }
    }
  }

  /**
   * Visit every cell within halfM of a polyline (in grid coordinates), calling
   * fn(cellIndex, distanceM). skip(x, y) leaves out sample points along the line.
   */
  function stampLine(pts, halfM, S, cols, rows, fn, skip) {
    const rCells = Math.max(0.5, halfM / S);
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i], q = pts[i + 1];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      const steps = Math.max(1, Math.ceil(len * 2));
      for (let s = 0; s <= steps; s++) {
        const x = p.x + ((q.x - p.x) * s) / steps, y = p.y + ((q.y - p.y) * s) / steps;
        const ri = Math.ceil(rCells);
        if (x < -ri - 1 || y < -ri - 1 || x > cols + ri + 1 || y > rows + ri + 1) continue;
        if (skip && skip(x, y)) continue;
        for (let dy = -ri; dy <= ri; dy++) {
          for (let dx = -ri; dx <= ri; dx++) {
            const c = Math.floor(x) + dx, r = Math.floor(y) + dy;
            if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
            const dd = Math.hypot(c + 0.5 - x, r + 0.5 - y);
            if (dd <= rCells) fn(r * cols + c, dd * S);
          }
        }
      }
    }
  }

  /**
   * Squared distance, in cells, from every cell to the nearest land cell centre (exact
   * Euclidean distance transform, two 1-D passes).
   */
  function landDistance2(water, cols, rows) {
    const n = cols * rows;
    const d2 = new Float64Array(n);
    for (let i = 0; i < n; i++) d2[i] = water[i] ? EDT_INF : 0;
    const mx = Math.max(cols, rows);
    const f = new Float64Array(mx), d = new Float64Array(mx), v = new Int32Array(mx), z = new Float64Array(mx + 1);
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) f[r] = d2[r * cols + c];
      edt1d(f, rows, d, v, z);
      for (let r = 0; r < rows; r++) d2[r * cols + c] = d[r];
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) f[c] = d2[r * cols + c];
      edt1d(f, cols, d, v, z);
      for (let c = 0; c < cols; c++) d2[r * cols + c] = d[c];
    }
    return d2;
  }

  /**
   * Rasterise the water inside bbox. Each cell holds whether it is water and its clearance:
   * the distance in metres to the nearest bank. Dams, weirs and waterfalls are marked blocked.
   */
  function createWaterGrid(features, bbox, opts) {
    const o = opts || {};
    const lat0 = (bbox.south + bbox.north) / 2;
    const k = Math.cos(rad(lat0)); // Mercator metres -> ground metres near lat0
    const minX = mercX(bbox.west) * k, maxX = mercX(bbox.east) * k;
    const minY = mercY(bbox.south) * k, maxY = mercY(bbox.north) * k;
    const area = (maxX - minX) * (maxY - minY);
    const S = Math.max(o.cellM || MIN_CELL_M, Math.sqrt(area / (o.maxCells || MAX_GRID_CELLS)));
    const cols = Math.max(2, Math.ceil((maxX - minX) / S));
    const rows = Math.max(2, Math.ceil((maxY - minY) / S));
    const n = cols * rows;
    const water = new Uint8Array(n);
    const lineClear = new Float32Array(n);
    const blocked = new Uint8Array(n);

    const toXY = (p) => ({ x: (mercX(p.lon) * k - minX) / S, y: (maxY - mercY(p.lat) * k) / S });
    const toLL = (cx, cy) => ({ lat: invMercLat((maxY - cy * S) / k), lon: invMercLon((minX + cx * S) / k) });

    for (const a of features.areas) fillArea(a.rings.map((ring) => ring.map(toXY)), water, cols, rows);

    // Waterway lines become corridors as wide as their width tag (or a typical width), except
    // where they run inside a mapped water area: there the area's banks decide (courses#35).
    const areaBoxes = features.areas.map((a) => ({ a, box: ringsBox(a.rings) }));
    const inArea = (x, y) => {
      const p = toLL(x, y);
      for (const { a, box } of areaBoxes) {
        if (p.lat < box.south || p.lat > box.north || p.lon < box.west || p.lon > box.east) continue;
        if (a.rings.filter((r) => pointInPolygonLL(p, r)).length % 2 === 1) return true;
      }
      return false;
    };
    const stamp = (coords, halfM, fn, skip) => stampLine(coords.map(toXY), halfM, S, cols, rows, fn, skip);
    for (const l of features.lines) {
      const w = lineWidthM(l.tags);
      stamp(l.coords, w / 2, (i, dM) => {
        water[i] = 1;
        lineClear[i] = Math.max(lineClear[i], w / 2 - dM);
      }, inArea);
    }
    // Lock chambers are often narrower than a scull's blades (6 m on the Forth and Clyde),
    // but crews pass them by locking through, which checkRoute warns about: let the line
    // through the water around a lock.
    const lockPass = new Uint8Array(n);
    for (const l of features.locks) stamp(l.coords.length === 1 ? [l.coords[0], l.coords[0]] : l.coords, LOCK_PASS_M, (i) => { lockPass[i] = 1; });
    for (const b of features.barriers) {
      if (b.coords.length === 1) {
        stamp([b.coords[0], b.coords[0]], 8, (i) => { blocked[i] = 1; });
      } else {
        stamp(b.coords, Math.max(S, 4, b.alongM || 0), (i) => { blocked[i] = 1; });
      }
    }

    const d2 = landDistance2(water, cols, rows);
    const clear = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (!water[i]) continue;
      const e = d2[i] >= EDT_INF ? Math.max(cols, rows) * S : Math.sqrt(d2[i]) * S - S / 2;
      clear[i] = Math.max(e, lineClear[i], S / 2, lockPass[i] ? MIN_CLEARANCE_M : 0);
    }

    return {
      bbox, cols, rows, S, water, clear, blocked,
      toXY, toLL,
      lockPass,
      cellOf(p) {
        const xy = toXY(p);
        const c = Math.floor(xy.x), r = Math.floor(xy.y);
        if (c < 0 || r < 0 || c >= cols || r >= rows) return -1;
        return r * cols + c;
      },
      cellCentre(i) {
        return toLL((i % cols) + 0.5, Math.floor(i / cols) + 0.5);
      },
      clearanceAt(p) {
        const i = this.cellOf(p);
        return i < 0 ? 0 : clear[i];
      },
      contains(p) {
        return p.lat > bbox.south && p.lat < bbox.north && p.lon > bbox.west && p.lon < bbox.east;
      },
    };
  }

  /** Nearest rowable cell to a point. Returns { point, distM, cell } or null beyond maxM. */
  function snapToWater(grid, p, maxM) {
    const limit = maxM == null ? MAX_SNAP_M : maxM;
    const xy = grid.toXY(p);
    const c0 = Math.floor(xy.x), r0 = Math.floor(xy.y);
    const R = Math.ceil(limit / grid.S) + 1;
    let best = -1, bestD = Infinity;
    for (let dr = -R; dr <= R; dr++) {
      for (let dc = -R; dc <= R; dc++) {
        const c = c0 + dc, r = r0 + dr;
        if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) continue;
        const i = r * grid.cols + c;
        if (grid.clear[i] < MIN_CLEARANCE_M || grid.blocked[i]) continue;
        const dd = Math.hypot(c + 0.5 - xy.x, r + 0.5 - xy.y) * grid.S;
        if (dd < bestD) { bestD = dd; best = i; }
      }
    }
    if (best < 0 || bestD > limit) return null;
    const inside = grid.clear[grid.cellOf(p)] >= MIN_CLEARANCE_M;
    return { point: inside ? { lat: p.lat, lon: p.lon } : grid.cellCentre(best), distM: inside ? 0 : bestD, cell: inside ? grid.cellOf(p) : best };
  }

  // ── Shortest paths on the raster ───────────────────────────────────────────────
  class MinHeap {
    constructor() { this.k = []; this.v = []; }
    get size() { return this.k.length; }
    push(key, val) {
      const k = this.k, v = this.v;
      let i = k.length;
      k.push(key); v.push(val);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (k[p] <= key) break;
        k[i] = k[p]; v[i] = v[p]; i = p;
      }
      k[i] = key; v[i] = val;
    }
    pop() {
      const k = this.k, v = this.v;
      const top = v[0];
      const lk = k.pop(), lv = v.pop();
      if (k.length) {
        let i = 0;
        const n = k.length;
        for (;;) {
          let m = i;
          const l = 2 * i + 1, r = l + 1;
          if (l < n && k[l] < (m === i ? lk : k[m])) m = l;
          if (r < n && k[r] < (m === i ? lk : k[m])) m = r;
          if (m === i) break;
          k[i] = k[m]; v[i] = v[m]; i = m;
        }
        k[i] = lk; v[i] = lv;
      }
      return top;
    }
  }

  const NEIGHBOURS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];

  function stepCost(grid, i, base) {
    const c = grid.clear[i];
    const pull = c >= CENTRE_PULL_M ? 0 : (CENTRE_PULL_M - c) / CENTRE_PULL_M;
    return base * (1 + 3 * pull * pull);
  }

  /**
   * Dijkstra / A* over rowable cells. minClear = narrowest half-width allowed; ignoreBlocked
   * lets the line cross dams/weirs (only used to explain why no route exists).
   * Returns { parent, cost, geo } typed arrays, or a path when goal is given.
   */
  function search(grid, startCell, goalCell, o) {
    const { cols, rows, S } = grid;
    const n = cols * rows;
    const minClear = o.minClear == null ? MIN_CLEARANCE_M : o.minClear;
    const cost = new Float64Array(n).fill(Infinity);
    const geo = new Float32Array(n);
    const parent = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n);
    const heap = new MinHeap();
    const gc = goalCell >= 0 ? goalCell % cols : 0, gr = goalCell >= 0 ? Math.floor(goalCell / cols) : 0;
    const h = (i) => (goalCell >= 0 ? Math.hypot((i % cols) - gc, Math.floor(i / cols) - gr) * S : 0);
    cost[startCell] = 0;
    heap.push(h(startCell), startCell);
    const maxGeo = o.maxGeoM || Infinity;
    while (heap.size) {
      const i = heap.pop();
      if (done[i]) continue;
      done[i] = 1;
      if (i === goalCell) break;
      if (geo[i] > maxGeo) continue;
      const c = i % cols, r = (i - c) / cols;
      for (const [dc, dr, w] of NEIGHBOURS) {
        const nc = c + dc, nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        const j = nr * cols + nc;
        if (done[j] || grid.clear[j] < minClear) continue;
        if (!o.ignoreBlocked && grid.blocked[j]) continue;
        const nc2 = cost[i] + stepCost(grid, j, w * S);
        if (nc2 < cost[j]) {
          cost[j] = nc2;
          geo[j] = geo[i] + w * S;
          parent[j] = i;
          heap.push(nc2 + h(j), j);
        }
      }
    }
    return { parent, cost, geo };
  }

  function cellsToPath(grid, parent, endCell) {
    const cells = [];
    for (let i = endCell; i >= 0; i = parent[i]) cells.push(i);
    cells.reverse();
    return cells;
  }

  /**
   * Name of the water at a point, for messages that "name the place": the named water area
   * that contains it, else the nearest named river or canal, else nearby named water.
   */
  function describePlace(features, p) {
    const at = `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
    const insideArea = (a) => a.rings.filter((r) => pointInPolygonLL(p, r)).length % 2 === 1;
    for (const a of features.areas) if (a.name && insideArea(a)) return `${a.name} (${at})`;
    let best = null, bestD = Infinity;
    const consider = (name, coords, limit) => {
      if (!name) return;
      for (let i = 0; i < coords.length - 1; i++) {
        const d = pointToSegmentM(p.lat, p.lon, coords[i], coords[i + 1]);
        if (d < bestD && d <= limit) { bestD = d; best = name; }
      }
    };
    for (const l of features.lines) if (l.tags.waterway !== "stream") consider(l.name, l.coords, 300);
    if (!best) for (const a of features.areas) for (const r of a.rings) consider(a.name, r, 1000);
    return best ? `${best} (${at})` : at;
  }

  /**
   * Line-of-sight over the raster: every sample on a->b has clearance >= need (or, given
   * needB, >= a need that ramps from need at a to needB at b) and no barrier.
   */
  function clearLine(grid, a, b, need, needB) {
    const pa = grid.toXY(a), pb = grid.toXY(b);
    const steps = Math.max(1, Math.ceil(Math.hypot(pb.x - pa.x, pb.y - pa.y) * 2));
    const nb = needB == null ? need : needB;
    for (let s = 0; s <= steps; s++) {
      const x = pa.x + ((pb.x - pa.x) * s) / steps, y = pa.y + ((pb.y - pa.y) * s) / steps;
      const c = Math.floor(x), r = Math.floor(y);
      if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) return false;
      const i = r * grid.cols + c;
      if (grid.clear[i] < need + ((nb - need) * s) / steps || grid.blocked[i]) return false;
    }
    return true;
  }

  /**
   * Turn a staircase of cells into a rowable line: as few straights as the water allows, each
   * keeping the clearance the searched line had (up to CENTRE_PULL_M), joined by short
   * rounded turns; then resample every PATH_STEP_M. On wide water that gives long straights
   * and distinct turns; on a river the clearance it must keep makes the line follow the bends.
   */
  /** taper: { start, end } — that end of the cells is a via-point (see below). */
  function smoothCells(grid, cells, taper) {
    if (cells.length < 3) return cells.map((i) => grid.cellCentre(i));
    // Corners sit on the middle of the water, so straights between them can swing wide.
    // Near a via-point end a corner may climb only as far as it is from the via-point, so the
    // line eases out to the point instead of reaching the middle and hooking back (courses#48).
    const o = taper || {};
    const along = [0];
    for (let k = 1; k < cells.length; k++) along.push(along[k - 1] + distLL(grid.cellCentre(cells[k - 1]), grid.cellCentre(cells[k])));
    const total = along[along.length - 1];
    const climbLimit = (k) => Math.min(o.start ? along[k] : Infinity, o.end ? total - along[k] : Infinity);
    const mid = cells.map((c, k) => (k === 0 || k === cells.length - 1 ? c : climbToMiddle(grid, c, climbLimit(k))));
    const pts = mid.map((i) => grid.cellCentre(i));
    const need = mid.map((i) => Math.max(MIN_CLEARANCE_M, Math.min(grid.clear[i], BANK_CLEARANCE_M) * KEEP_CLEARANCE));
    const corners = [pts[0]];
    let i = 0;
    while (i < pts.length - 1) {
      // Greedy furthest visible point: fewest straights. Stop looking once a long run of
      // points can't be seen (the water has turned away).
      let j = i + 1;
      for (let t = j + 1; t < pts.length; t++) {
        if (clearLine(grid, pts[i], pts[t], need[i], need[t])) j = t;
        else if (t - j > SMOOTH_LOOKAHEAD_CELLS) break;
      }
      corners.push(pts[j]);
      i = j;
    }
    return resampleOnWater(grid, roundCorners(grid, corners), PATH_STEP_M);
  }

  /** Walk uphill on clearance from cell i (towards the middle of the water), up to CENTRE_CLIMB_M or maxM. */
  function climbToMiddle(grid, i, maxM) {
    const { cols, rows, clear, blocked } = grid;
    const maxSteps = Math.ceil(Math.min(CENTRE_CLIMB_M, maxM == null ? Infinity : maxM) / grid.S);
    let cur = i;
    for (let step = 0; step < maxSteps; step++) {
      const c = cur % cols, r = (cur - c) / cols;
      let best = cur;
      for (const [dc, dr] of NEIGHBOURS) {
        const nc = c + dc, nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        const j = nr * cols + nc;
        if (!blocked[j] && clear[j] > clear[best]) best = j;
      }
      if (best === cur) break;
      cur = best;
    }
    return cur;
  }

  /** Round each corner of a polyline over up to CORNER_ROUND_M either side, where the water allows. */
  function roundCorners(grid, pts) {
    if (pts.length < 3) return pts;
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      const ab = distLL(a, b), bc = distLL(b, c);
      const d = Math.min(CORNER_ROUND_M, ab / 3, bc / 3);
      const lerp = (p, q, f) => ({ lat: p.lat + (q.lat - p.lat) * f, lon: p.lon + (q.lon - p.lon) * f });
      const p1 = lerp(b, a, d / ab), p2 = lerp(b, c, d / bc);
      const arc = [];
      for (let k = 0; k <= 6; k++) {
        const u = k / 6;
        // Quadratic Bezier p1 -> b -> p2.
        arc.push({
          lat: (1 - u) * (1 - u) * p1.lat + 2 * u * (1 - u) * b.lat + u * u * p2.lat,
          lon: (1 - u) * (1 - u) * p1.lon + 2 * u * (1 - u) * b.lon + u * u * p2.lon,
        });
      }
      let ok = d > 0.5;
      for (let k = 1; ok && k < arc.length; k++) ok = clearLine(grid, arc[k - 1], arc[k], MIN_CLEARANCE_M);
      if (ok) out.push(...arc); else out.push(b);
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  /**
   * resample() cuts corners between the original vertices; on narrow water that chord can
   * graze a bank. Put back the original vertices wherever a resampled leg would.
   */
  function resampleOnWater(grid, pts, step) {
    const res = resample(pts, step);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + distLL(pts[i - 1], pts[i]));
    const out = [res[0]];
    let along = 0, v = 1;
    for (let k = 1; k < res.length; k++) {
      const next = k === res.length - 1 ? cum[cum.length - 1] : Math.min(along + step, cum[cum.length - 1]);
      const between = [];
      while (v < pts.length - 1 && cum[v] < next) between.push(pts[v++]);
      if (between.length && !clearLine(grid, out[out.length - 1], res[k], MIN_CLEARANCE_M)) out.push(...between);
      out.push(res[k]);
      along = next;
    }
    return out;
  }

  function resample(pts, step) {
    if (pts.length < 2) return pts.slice();
    const out = [pts[0]];
    let carry = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const d = distLL(a, b);
      let t = step - carry;
      while (t < d) {
        const f = t / d;
        out.push({ lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f });
        t += step;
      }
      carry = d - (t - step);
    }
    const last = pts[pts.length - 1];
    if (distLL(out[out.length - 1], last) > 0.5) out.push(last);
    else out[out.length - 1] = last;
    return out;
  }

  /** Add points so no leg is longer than step, keeping every original vertex. */
  function densify(pts, step) {
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const k = Math.ceil(distLL(a, b) / step);
      for (let j = 1; j < k; j++) out.push({ lat: a.lat + ((b.lat - a.lat) * j) / k, lon: a.lon + ((b.lon - a.lon) * j) / k });
      out.push(b);
    }
    return out;
  }

  /** Cut a path at exactly lengthM along it. */
  function cutAt(path, lengthM) {
    const out = [path[0]];
    let acc = 0;
    for (let i = 1; i < path.length; i++) {
      const d = distLL(path[i - 1], path[i]);
      if (acc + d >= lengthM) {
        const f = d > 0 ? (lengthM - acc) / d : 0;
        out.push({ lat: path[i - 1].lat + (path[i].lat - path[i - 1].lat) * f, lon: path[i - 1].lon + (path[i].lon - path[i - 1].lon) * f });
        return out;
      }
      acc += d;
      out.push(path[i]);
    }
    return out;
  }

  /** Explain why no rowable route joins two cells: a weir, narrow water, or land. */
  function explainNoRoute(grid, features, a, b) {
    // Route again over any water, through barriers: whatever that line meets first is why.
    const any = search(grid, a, b, { ignoreBlocked: true, minClear: 0.01 });
    if (any.parent[b] < 0) return "Start and finish are not joined by mapped water: the line would have to cross land.";
    const cells = cellsToPath(grid, any.parent, b);
    for (const i of cells) {
      if (!grid.blocked[i]) continue;
      const p = grid.cellCentre(i);
      let bar = null, bd = Infinity;
      for (const x of features.barriers) for (const q of x.coords) { const d = distLL(p, q); if (d < bd) { bd = d; bar = x; } }
      const what = bar ? bar.kind : "barrier";
      const nm = bar && bar.name ? ` "${bar.name}"` : "";
      return `The line would cross a ${what}${nm} at ${describePlace(features, p)}. Rowing boats can't pass a ${what}.`;
    }
    let worst = cells[0];
    for (const i of cells) if (grid.clear[i] < grid.clear[worst]) worst = i;
    const w = Math.max(1, Math.round(grid.clear[worst] * 2));
    return `The water is only about ${w} m wide at ${describePlace(features, grid.cellCentre(worst))}; a single scull needs at least ${MIN_WATER_WIDTH_M} m.`;
  }

  /**
   * Start + finish (+ via points): trace a centre-seeking line along the water.
   * points: [{lat, lon}] already snapped. Returns { ok, path, error }.
   */
  function tracePoints(grid, features, points) {
    let path = [];
    const viaAt = [];
    for (let k = 0; k < points.length - 1; k++) {
      const a = grid.cellOf(points[k]), b = grid.cellOf(points[k + 1]);
      if (a < 0 || b < 0) return { ok: false, error: "A point is outside the loaded water. Move it closer or reload." };
      const res = search(grid, a, b, {});
      if (res.parent[b] < 0 && a !== b) return { ok: false, error: explainNoRoute(grid, features, a, b) };
      // Smooth leg by leg, so string-pulling can't pull the line off a via-point (courses#35).
      const taper = { start: k > 0, end: k < points.length - 2 };
      const leg = a === b ? [points[k], points[k + 1]] : smoothCells(grid, cellsToPath(grid, res.parent, b), taper);
      leg[0] = points[k];
      leg[leg.length - 1] = points[k + 1];
      path = path.length ? path.concat(leg.slice(1)) : leg;
      if (k < points.length - 2) viaAt.push(path.length - 1);
    }
    const eased = easeVias(grid, path, viaAt);
    return { ok: true, path: easeEnd(grid, eased.path, eased.viaAt) };
  }

  /** The point lengthM along pts from index i, forwards (dir 1) or back (dir -1), or null if pts ends first. */
  function pointFrom(pts, i, lengthM, dir) {
    let acc = 0;
    for (let j = i; j + dir >= 0 && j + dir < pts.length; j += dir) {
      const d = distLL(pts[j], pts[j + dir]);
      if (acc + d >= lengthM) {
        const f = d > 0 ? (lengthM - acc) / d : 0;
        return { idx: j + dir, point: { lat: pts[j].lat + (pts[j + dir].lat - pts[j].lat) * f, lon: pts[j].lon + (pts[j + dir].lon - pts[j].lon) * f } };
      }
      acc += d;
    }
    return null;
  }

  /**
   * Line up each via-point (courses#48). The searched line keeps to the middle of the water and
   * meets a via-point near a bank only at the last moment, with a spur out to it and back. Instead,
   * approach and leave it on straights from as far back as the water allows (VIA_APPROACH_M),
   * never past the neighbouring via-points or the ends, then round its corner so the line passes
   * within VIA_ROUND_MISS_M of it. viaAt: the indices of the via-points in path, in order.
   */
  function easeVias(grid, path, viaAt) {
    if (!viaAt.length) return { path, viaAt };
    const cum = [0];
    for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + distLL(path[i - 1], path[i]));
    const out = [], marks = [];
    let from = 0;
    viaAt.forEach((v, k) => {
      const prev = k > 0 ? cum[viaAt[k - 1]] : 0, next = k < viaAt.length - 1 ? cum[viaAt[k + 1]] : cum[cum.length - 1];
      const room = Math.min((cum[v] - prev) / (k > 0 ? 2 : 1), (next - cum[v]) / (k < viaAt.length - 1 ? 2 : 1)) - 1;
      const V = path[v];
      let best = null;
      for (const D of VIA_APPROACH_M) {
        if (D > room) continue;
        const a = pointFrom(path, v, D, -1), b = pointFrom(path, v, D, 1);
        if (a && b && clearLine(grid, a.point, V, MIN_CLEARANCE_M) && clearLine(grid, V, b.point, MIN_CLEARANCE_M)) { best = { a, b, D }; break; }
      }
      if (!best) {
        for (let i = from; i <= v; i++) out.push(path[i]);
        marks.push(out[out.length - 1]);
        from = v + 1;
        return;
      }
      for (let i = from; i <= best.a.idx; i++) out.push(path[i]);
      out.push(best.a.point);
      const corner = viaCorner(grid, best.a.point, V, best.b.point);
      out.push(...corner);
      marks.push(corner[Math.floor(corner.length / 2)]);
      out.push(best.b.point);
      from = best.b.idx;
    });
    for (let i = from; i < path.length; i++) out.push(path[i]);
    const dense = densify(out, PATH_STEP_M);
    return { path: dense, viaAt: marks.map((m) => dense.indexOf(m)) };
  }

  /**
   * Come in to the finish on a straight (courses#48). The searched line can swing out past a
   * finish near a bank and come back to it; cut that off with the furthest-back point, up to
   * END_LOOKBACK_M along the line (not past the last via-point), that sees the finish within
   * VIA_APPROACH_M[0] across clear water.
   */
  function easeEnd(grid, path, viaAt) {
    const n = path.length - 1, stop = viaAt.length ? viaAt[viaAt.length - 1] : 0;
    const E = path[n];
    let back = 0, best = -1;
    for (let i = n - 1; i > stop; i--) {
      back += distLL(path[i], path[i + 1]);
      if (back > END_LOOKBACK_M) break;
      if (distLL(path[i], E) <= VIA_APPROACH_M[0] && clearLine(grid, path[i], E, MIN_CLEARANCE_M)) best = i;
    }
    return best >= 0 && best < n - 1 ? densify(path.slice(0, best + 1).concat([E]), PATH_STEP_M) : path;
  }

  /** A rounded corner at V between straights from a and to b: passes within VIA_ROUND_MISS_M of V, else V itself. */
  function viaCorner(grid, a, V, b) {
    const f = localFrame(V);
    const pa = f.toXY(a), pb = f.toXY(b);
    const la = Math.hypot(pa.x, pa.y), lb = Math.hypot(pb.x, pb.y);
    const cosI = (pa.x * pb.x + pa.y * pb.y) / (la * lb || 1);
    const turn = Math.PI - Math.acos(Math.max(-1, Math.min(1, cosI)));
    if (turn < 0.05) return [V];
    // A quadratic Bezier with its control point at V passes 0.5 * d * sin(turn/2) from V.
    const d = Math.min(0.9 * Math.min(la, lb), (2 * VIA_ROUND_MISS_M) / Math.sin(turn / 2));
    const p1 = f.toLL((pa.x / la) * d, (pa.y / la) * d), p2 = f.toLL((pb.x / lb) * d, (pb.y / lb) * d);
    const arc = [];
    for (let k = 0; k <= 12; k++) {
      const u = k / 12;
      arc.push({
        lat: (1 - u) * (1 - u) * p1.lat + 2 * u * (1 - u) * V.lat + u * u * p2.lat,
        lon: (1 - u) * (1 - u) * p1.lon + 2 * u * (1 - u) * V.lon + u * u * p2.lon,
      });
    }
    for (let k = 1; k < arc.length; k++) if (!clearLine(grid, arc[k - 1], arc[k], MIN_CLEARANCE_M)) return [V];
    return arc;
  }

  /** Downstream direction (unit vector east/north) of the mapped waterway nearest to p, or null. */
  function flowDirectionAt(features, p, maxM) {
    let best = null, bestD = maxM == null ? 300 : maxM;
    const f = localFrame(p);
    for (const l of features.lines) {
      if (l.tags.waterway === "fairway" || l.tags.waterway === "stream") continue;
      for (let i = 0; i < l.coords.length - 1; i++) {
        const d = pointToSegmentM(p.lat, p.lon, l.coords[i], l.coords[i + 1]);
        if (d < bestD) {
          bestD = d;
          const a = f.toXY(l.coords[i]), b = f.toXY(l.coords[i + 1]);
          const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          best = { x: (b.x - a.x) / len, y: (b.y - a.y) / len, name: l.name };
        }
      }
    }
    return best;
  }

  const COMPASS = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };

  /**
   * Start + length: grow a shortest-path tree from the start, pick the branch heading the
   * requested way, smooth it and cut it at exactly lengthM.
   * direction: "upstream" | "downstream" | one of COMPASS keys.
   * Returns { ok, path, error, shortBy, maxLengthM }.
   */
  function traceLength(grid, features, start, lengthM, direction) {
    const s = grid.cellOf(start);
    if (s < 0) return { ok: false, error: "The start is outside the loaded water." };
    const tree = search(grid, s, -1, { maxGeoM: lengthM * 1.8 });
    const frame = localFrame(start);
    let dir = null, useDeparture = false;
    if (direction === "upstream" || direction === "downstream") {
      const flow = flowDirectionAt(features, start);
      if (!flow) return { ok: false, error: "No mapped river or canal flows past the start, so upstream/downstream is unknown here. Pick a compass direction instead." };
      dir = direction === "downstream" ? flow : { x: -flow.x, y: -flow.y };
      useDeparture = true;
    } else {
      const b = rad(COMPASS[direction] == null ? 0 : COMPASS[direction]);
      dir = { x: Math.sin(b), y: Math.cos(b) };
    }
    const departureCell = (i) => {
      const target = Math.min(150, tree.geo[i] / 2);
      let j = i;
      while (tree.parent[j] >= 0 && tree.geo[j] > target) j = tree.parent[j];
      return j;
    };
    const score = (i) => {
      const ref = useDeparture ? departureCell(i) : i;
      const xy = frame.toXY(grid.cellCentre(ref));
      const len = Math.hypot(xy.x, xy.y) || 1;
      return (xy.x * dir.x + xy.y * dir.y) / len;
    };
    const n = grid.cols * grid.rows;
    let bestFar = -1, bestFarGeo = 0;
    for (const lo of [1.12, 1.3, 1.6]) {
      let best = -1, bestScore = -Infinity;
      for (let i = 0; i < n; i++) {
        const g = tree.geo[i];
        if (tree.parent[i] < 0 || g < lengthM * lo || g > lengthM * (lo + 0.2)) continue;
        const sc = score(i) - 0.15 * (tree.cost[i] / g - 1);
        if (sc > bestScore) { bestScore = sc; best = i; }
      }
      if (best < 0 || bestScore < 0.2) continue;
      const path = smoothCells(grid, cellsToPath(grid, tree.parent, best));
      path[0] = start;
      const len = pathLengthM(path);
      if (len >= lengthM) return { ok: true, path: resample(cutAt(path, lengthM), PATH_STEP_M) };
    }
    // Water runs out first: report the longest line that heads the right way.
    for (let i = 0; i < n; i++) {
      if (tree.parent[i] < 0 || tree.geo[i] <= bestFarGeo) continue;
      if (score(i) < 0.2) continue;
      bestFar = i;
      bestFarGeo = tree.geo[i];
    }
    if (bestFar < 0) return { ok: false, error: `No rowable water heads ${direction} from the start.`, maxLengthM: 0 };
    const path = smoothCells(grid, cellsToPath(grid, tree.parent, bestFar));
    path[0] = start;
    // The candidate windows above start at 1.12 x lengthM of raster distance; water that ends
    // between lengthM and that still holds the whole course.
    if (pathLengthM(path) >= lengthM) return { ok: true, path: resample(cutAt(path, lengthM), PATH_STEP_M) };
    const maxLen = Math.floor(pathLengthM(path));
    return {
      ok: false,
      maxLengthM: maxLen,
      path,
      error: `The water ends after about ${maxLen} m heading ${direction}${maxLen ? ` (near ${describePlace(features, path[path.length - 1])})` : ""}. Try ${maxLen} m, or an out-and-back.`,
    };
  }

  // ── Widths across the line ─────────────────────────────────────────────────────
  function tangentAt(path, i) {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)];
    const f = localFrame(path[i]);
    const pa = f.toXY(a), pb = f.toXY(b);
    const len = Math.hypot(pb.x - pa.x, pb.y - pa.y) || 1;
    return { x: (pb.x - pa.x) / len, y: (pb.y - pa.y) / len };
  }

  /** Distance (m) from p along unit vector (east, north) to the first non-water cell, max maxM. */
  function rayToBank(grid, p, v, maxM) {
    const f = localFrame(p);
    const step = Math.max(1, grid.S / 2);
    for (let d = 0; d <= maxM; d += step) {
      const q = f.toLL(v.x * d, v.y * d);
      const i = grid.cellOf(q);
      if (i < 0 || !grid.water[i]) return d;
    }
    return maxM;
  }

  /** Water width either side of the line at path[i]: { left, right, t, n } (n points right). */
  function widthsAt(grid, path, i) {
    const t = tangentAt(path, i);
    const nr = { x: t.y, y: -t.x };
    const right = rayToBank(grid, path[i], nr, 400);
    const left = rayToBank(grid, path[i], { x: -nr.x, y: -nr.y }, 400);
    return { left, right, t, n: nr };
  }

  /** Quadrilateral centred on p: halfWidth across the line, depth along it. 4 points, unclosed. */
  function gateQuad(p, t, n, halfWidth, depth) {
    const f = localFrame(p);
    const hd = depth / 2;
    const corners = [
      [n.x * halfWidth + t.x * hd, n.y * halfWidth + t.y * hd],
      [-n.x * halfWidth + t.x * hd, -n.y * halfWidth + t.y * hd],
      [-n.x * halfWidth - t.x * hd, -n.y * halfWidth - t.y * hd],
      [n.x * halfWidth - t.x * hd, n.y * halfWidth - t.y * hd],
    ];
    return corners.map(([x, y]) => {
      const q = f.toLL(x, y);
      return { lat: round6(q.lat), lon: round6(q.lon) };
    });
  }

  /**
   * Where the gates go: one at the start, then the furthest point that keeps the gate chord
   * within GATE_CHORD_SLACK of the traced length and under GATE_MAX_SPACING_M, then the finish.
   */
  function gateStations(path, endIndex, slack, maxSpacing) {
    const sl = slack == null ? GATE_CHORD_SLACK : slack;
    const maxSp = maxSpacing == null ? GATE_MAX_SPACING_M : maxSpacing;
    const last = endIndex == null ? path.length - 1 : endIndex;
    const cum = [0];
    for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + distLL(path[i - 1], path[i]));
    const stations = [0];
    let i = 0;
    while (i < last) {
      let j = i + 1;
      for (let t = i + 1; t <= last; t++) {
        const along = cum[t] - cum[i];
        if (along > maxSp) break;
        if (along - distLL(path[i], path[t]) > sl * along && along > GATE_MIN_SPACING_M) break;
        j = t;
      }
      if (last - j > 0 && cum[last] - cum[j] < GATE_MIN_SPACING_M) j = last;
      stations.push(j);
      i = j;
    }
    return { stations, cum };
  }

  /**
   * gateStations, thinned to maxCount (default MAX_GATES) when a winding course needs more (the worker refuses
   * more, courses#35): drop, one at a time, the gate whose loss shortens the gate-to-gate
   * distance least, while the total shortfall stays under MAX_GATE_SHORTFALL of the line and
   * no gap grows past maxSpacing.
   */
  function cappedStations(dense, endIndex, slack, maxSpacing, maxCount) {
    const maxSp = maxSpacing == null ? GATE_MAX_SPACING_M : maxSpacing;
    const cap = maxCount == null ? MAX_GATES : maxCount;
    const { stations, cum } = gateStations(dense, endIndex, slack, maxSp);
    if (stations.length <= cap) return stations;
    const last = stations[stations.length - 1];
    const shortfall = (a, b) => cum[b] - cum[a] - distLL(dense[a], dense[b]);
    let total = 0;
    for (let k = 1; k < stations.length; k++) total += shortfall(stations[k - 1], stations[k]);
    const budget = MAX_GATE_SHORTFALL * cum[last];
    const st = stations.slice();
    while (st.length > cap) {
      let best = -1, bestCost = Infinity;
      for (let k = 1; k < st.length - 1; k++) {
        if (cum[st[k + 1]] - cum[st[k - 1]] > maxSp) continue;
        const cost = shortfall(st[k - 1], st[k + 1]) - shortfall(st[k - 1], st[k]) - shortfall(st[k], st[k + 1]);
        if (cost < bestCost) { bestCost = cost; best = k; }
      }
      if (best < 0 || total + bestCost > budget) break;
      total += bestCost;
      st.splice(best, 1);
    }
    return st;
  }

  function overlapsAny(quad, others) {
    for (const o of others) if (polygonsOverlap(quad, o)) return true;
    return false;
  }

  /** Fit a gate that overlaps none placed so far: shrink depth, then width. */
  /**
   * A gate at p, as wide as asked, made shallower if it would overlap a placed gate. A gate
   * that still doesn't fit is dropped (null), never narrowed: on a tight turn a narrow gate
   * squeezed between two full-width ones is just a trap (courses#35 review). Its neighbours
   * are close by, so the distance hardly changes.
   */
  function fitGate(p, t, n, halfWidth, placed) {
    for (const depth of [GATE_DEPTH_M, 8, 4]) {
      const q = gateQuad(p, t, n, halfWidth, depth);
      if (!overlapsAny(q, placed)) return q;
    }
    return null;
  }

  function finishCourse(meta, polygons, path) {
    const cs = polygons.map((p) => polygonCentroid(p.points));
    const course = {
      id: meta.id || "draft",
      name: meta.name || "Untitled course",
      country: meta.country || "",
      center_lat: round6(cs.reduce((s, c) => s + c.lat, 0) / cs.length),
      center_lon: round6(cs.reduce((s, c) => s + c.lon, 0) / cs.length),
      distance_m: Math.round(polygonChainLengthM(polygons)),
      notes: meta.notes || "",
      status: "provisional",
      submitted_by: meta.submittedBy || "rownative.icu route builder",
      polygons,
      path: path.map((p) => ({ lat: round6(p.lat), lon: round6(p.lon) })),
    };
    if (!course.notes) delete course.notes;
    return course;
  }

  /**
   * Course from a one-way traced path: Start, Gate 1..n, Finish across the water.
   * Returns { course, problems } where problems lists gates that could not be fitted.
   */
  function buildCourse(grid, path, meta) {
    const dense = densify(path, 5);
    const stations = cappedStations(dense);
    const polygons = [];
    const quads = [];
    const problems = [];
    const gateAt = (si) => {
      const w = widthsAt(grid, dense, si);
      const half = Math.max(GATE_MIN_HALF_M, Math.min(GATE_MAX_HALF_M, Math.max(w.left, w.right) + 5));
      return { w, half, q: fitGate(dense[si], w.t, w.n, half, quads) };
    };
    stations.forEach((si, k) => {
      const isEnd = k === 0 || k === stations.length - 1;
      let { w, half, q } = gateAt(si);
      if (!q && isEnd) q = gateQuad(dense[si], w.t, w.n, half, 4);
      // A full-width gate that doesn't fit here may fit a little way along the line, between
      // the gates either side: the nearest spot keeps the turn timed without a mini gate.
      const prev = isEnd ? si : stations[k - 1], next = isEnd ? si : stations[k + 1];
      for (let d = 1; !q && (si - d > prev || si + d < next); d++) {
        if (si + d < next) q = gateAt(si + d).q;
        if (!q && si - d > prev) q = gateAt(si - d).q;
      }
      if (!q) { problems.push(si); return; }
      quads.push(q);
      polygons.push({ name: "", order: 0, points: q });
    });
    polygons.forEach((p, i) => {
      p.order = i;
      p.name = i === 0 ? "Start" : i === polygons.length - 1 ? "Finish" : `Gate ${i}`;
    });
    return { course: finishCourse(meta || {}, polygons, path), problems };
  }

  /**
   * Out-and-back of totalM: row out along `outPath` keeping to one side, round a stake
   * (radius >= STAKE_RADIUS_M) and come back on the other side to the start.
   * Returns { ok, course, path, warnings, error }.
   */
  /**
   * One side's lane offset from the centre line at each station of an out-and-back: the
   * middle of that side's water, at most OAB_LANE_MAX_M out and never within 5 m of the bank.
   * Each lane's gates span from the centre line to twice the offset, so wide water gets wide,
   * forgiving gates (worker#11). Eroded (window minimum) then averaged, so the lane is smooth
   * and never further out than the bank allows. W[i] is widthsAt's { left, right }.
   */
  function laneOffsets(W, side) {
    const raw = W.map((w) => Math.max(2, Math.min(OAB_LANE_MAX_M, w[side] / 2, w[side] - 5)));
    const win = 12;
    const lo = raw.map((_, i) => {
      let m = Infinity;
      for (let k = Math.max(0, i - win); k <= Math.min(raw.length - 1, i + win); k++) m = Math.min(m, raw[k]);
      return m;
    });
    return lo.map((_, i) => {
      let s = 0, c = 0;
      for (let k = Math.max(0, i - win); k <= Math.min(lo.length - 1, i + win); k++) { s += lo[k]; c++; }
      return s / c;
    });
  }

  /**
   * A gate on the stake turn of an out-and-back, at angle a round the turn point (0 = the
   * outbound lane, pi/2 = beyond the stake, pi = the return lane). Pushed into quads when it fits.
   */
  function stakeArcGate(A, laneOut, laneBack, a, quads) {
    const lane = Math.cos(a) >= 0 ? laneOut : laneBack;
    const f = localFrame(A.T);
    const across = Math.cos(a) * lane, along = Math.sin(a) * A.r;
    const p = f.toLL(across * A.n.x + along * A.t.x, across * A.n.y + along * A.t.y);
    const dx = -Math.sin(a) * lane * A.n.x + Math.cos(a) * A.r * A.t.x, dy = -Math.sin(a) * lane * A.n.y + Math.cos(a) * A.r * A.t.y;
    const len = Math.hypot(dx, dy) || 1;
    const tg = { x: dx / len, y: dy / len };
    const q = fitGate(p, tg, { x: tg.y, y: -tg.x }, Math.max(4, Math.min(lane, A.r) * 0.5), quads);
    if (q) quads.push(q);
    return q;
  }

  /**
   * An out-and-back along outPath: out on one lane, round a stake, back on the other. With
   * totalM, the turn goes where the whole row is totalM long; with totalM null, at the end of
   * outPath (a turn point the rower chose, such as a real buoy).
   */
  function buildOutAndBack(grid, features, outPath, totalM, meta) {
    const dense = resample(outPath, 5);
    // Lane offsets from the centre line, either side, smoothed along the path.
    const W = dense.map((_, i) => widthsAt(grid, dense, i));
    const laneR = laneOffsets(W, "right"), laneL = laneOffsets(W, "left");
    const offset = (i, d) => {
      const f = localFrame(dense[i]);
      const n = W[i].n;
      return f.toLL(n.x * d, n.y * d);
    };
    const cum = [0];
    for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + distLL(dense[i - 1], dense[i]));

    const assemble = (endIdx) => {
      const out = [], back = [];
      // On the inside of a tight corner of the centre line the offset points fold back on
      // themselves; keep only those that move on along the line (courses#39).
      const onward = (lane, p, i, dir) => {
        if (!lane.length) return true;
        const f = localFrame(p), q = f.toXY(lane[lane.length - 1]);
        return -(q.x * W[i].t.x + q.y * W[i].t.y) * dir > 0.5;
      };
      for (let i = 0; i <= endIdx; i++) { const p = offset(i, laneR[i]); if (onward(out, p, i, 1) || i === endIdx) out.push(p); }
      for (let i = endIdx; i >= 0; i--) { const p = offset(i, -laneL[i]); if (onward(back, p, i, -1) || i === 0) back.push(p); }
      const T = dense[endIdx];
      const f = localFrame(T);
      const t = W[endIdx].t, n = W[endIdx].n;
      // Round the stake: from the outbound lane, past the far side of the turn point at
      // r >= STAKE_RADIUS_M, to the return lane (the two lanes can sit at different offsets).
      const r = Math.max(STAKE_RADIUS_M, Math.min(laneR[endIdx], laneL[endIdx], STAKE_RADIUS_MAX_M));
      const arc = [];
      for (let k = 0; k <= 12; k++) {
        const a = (Math.PI * k) / 12;
        const across = Math.cos(a) * (Math.cos(a) >= 0 ? laneR[endIdx] : laneL[endIdx]);
        const x = across * n.x + Math.sin(a) * t.x * r;
        const y = across * n.y + Math.sin(a) * t.y * r;
        arc.push(f.toLL(x, y));
      }
      const path = resampleOnWater(grid, out.concat(arc.slice(1, -1), back), PATH_STEP_M);
      return { out, arc, back, r, T, t, n, path };
    };
    const lengthOf = (endIdx) => pathLengthM(assemble(endIdx).path);
    let endIdx = dense.length - 1;
    if (totalM != null) {
      if (lengthOf(endIdx) < totalM) {
        return { ok: false, error: `There is only room for an out-and-back of about ${lengthLabelKm(lengthOf(endIdx))} here.` };
      }
      // Bisect for the first turn index whose whole row reaches totalM.
      let lo = 1;
      while (endIdx - lo > 1) {
        const mid = (lo + endIdx) >> 1;
        if (lengthOf(mid) < totalM) lo = mid; else endIdx = mid;
      }
      // Lanes trimmed at a tight corner (see assemble) make the length step unevenly: take the
      // nearest turn index whose length is closest to totalM.
      let bestErr = Math.abs(lengthOf(endIdx) - totalM);
      for (const j of [endIdx - 2, endIdx - 1, endIdx + 1, endIdx + 2]) {
        if (j < 1 || j > dense.length - 1) continue;
        const err = Math.abs(lengthOf(j) - totalM);
        if (err < bestErr) { bestErr = err; endIdx = j; }
      }
    }
    const A = assemble(endIdx);
    const warnings = [];
    const room = W[endIdx].left + W[endIdx].right;
    if (room < STAKE_ROOM_M) warnings.push(`Only about ${Math.round(room)} m of water at the turn (${describePlace(features, A.T)}); a stake turn needs ${STAKE_ROOM_M} m.`);

    // Gates: half-width gates on each lane at the same stations, never touching the centre line.
    // Lanes wander more than the centre line, so gates sit closer together than one-way.
    // Two lane gates per station, plus the turn's five.
    const stations = cappedStations(dense, endIdx, GATE_CHORD_SLACK / 4, GATE_MAX_SPACING_M / 2, Math.floor((MAX_GATES - 5) / 2));
    // Lane gates stop short of the turn point by half a gate depth plus a margin: past it
    // the stake turn has gates of its own.
    const turnClear = GATE_DEPTH_M / 2 + 4;
    const st = stations.filter((s, k) => k === 0 || cum[endIdx] - cum[s] >= turnClear);
    // One more pair as close to the stake as that allows.
    let nearTurn = endIdx;
    while (nearTurn > 0 && cum[endIdx] - cum[nearTurn] < turnClear) nearTurn--;
    if (nearTurn > st[st.length - 1] && cum[nearTurn] - cum[st[st.length - 1]] >= GATE_MIN_SPACING_M) st.push(nearTurn);

    // The stake gate lies beyond the turn point, along the course, so every line round the
    // stake crosses it. It goes in first: the other gates make way for it.
    const apex = localFrame(A.T).toLL(A.t.x * A.r, A.t.y * A.r);
    const turnQuad = gateQuad(apex, A.n, A.t, Math.max(4, A.r - 2), 8);
    const quads = [turnQuad], outPolys = [], backPolys = [];
    for (const s of st) {
      const w = W[s];
      const tBack = { x: -w.t.x, y: -w.t.y }, nBack = { x: -w.n.x, y: -w.n.y };
      const qo = fitGate(offset(s, laneR[s]), w.t, w.n, Math.max(2, laneR[s] - LANE_GAP_M), quads);
      if (qo) quads.push(qo);
      const qb = fitGate(offset(s, -laneL[s]), tBack, nBack, Math.max(2, laneL[s] - LANE_GAP_M), quads);
      if (qb) quads.push(qb);
      if (qo && qb) { outPolys.push(qo); backPolys.push(qb); }
      else { if (qo) quads.splice(quads.indexOf(qo), 1); if (qb) quads.splice(quads.indexOf(qb), 1); }
    }
    // Gates on the stake turn either side of the stake gate, so the gate-to-gate distance
    // follows the turn instead of cutting across it.
    const arcGate = (a) => stakeArcGate(A, laneR[endIdx], laneL[endIdx], a, quads);
    const arcOut = ARC_GATE_ANGLES.map((a) => arcGate(a)).filter(Boolean);
    const arcBack = ARC_GATE_ANGLES.map((a) => arcGate(Math.PI - a)).filter(Boolean).reverse();
    const polygons = [];
    outPolys.forEach((q) => polygons.push({ points: q }));
    arcOut.forEach((q) => polygons.push({ points: q }));
    polygons.push({ points: turnQuad, turn: true });
    arcBack.forEach((q) => polygons.push({ points: q }));
    backPolys.slice().reverse().forEach((q) => polygons.push({ points: q }));
    polygons.forEach((p, i) => {
      p.order = i;
      p.name = i === 0 ? "Start" : i === polygons.length - 1 ? "Finish" : p.turn ? "Turn" : `Gate ${i}`;
      delete p.turn;
    });
    const fullPath = A.path;
    const course = finishCourse(meta || {}, polygons.map((p) => ({ name: p.name, order: p.order, points: p.points })), fullPath);
    return { ok: true, course, path: fullPath, warnings, turnPoint: A.T };
  }

  /**
   * A line of lengthM from start heading `direction`, through the via-points first: trace
   * start -> vias, then on from the last via-point for the rest of the length (courses#35).
   * Returns traceLength's shape: { ok, path, error, maxLengthM }.
   */
  function traceThroughVias(grid, features, start, vias, lengthM, direction) {
    if (!vias || !vias.length) return traceLength(grid, features, start, lengthM, direction);
    const head = tracePoints(grid, features, [start].concat(vias));
    if (!head.ok) return head;
    const headM = pathLengthM(head.path);
    if (headM >= lengthM) {
      return { ok: false, maxLengthM: 0, error: `The via-points are further than the ${Math.round(lengthM)} m along the water (about ${Math.round(headM)} m). Move them closer or ask for more.` };
    }
    const tail = traceLength(grid, features, vias[vias.length - 1], lengthM - headM, direction);
    if (!tail.ok && !tail.path) return tail;
    const path = head.path.concat(tail.path.slice(1));
    if (tail.ok) return { ok: true, path };
    const maxLen = Math.floor(pathLengthM(path));
    return { ok: false, path, maxLengthM: maxLen, error: `Past the last via-point the water ends after about ${maxLen} m in all, heading ${direction}. Try ${maxLen} m, or an out-and-back.` };
  }

  /**
   * Out-and-back of totalM from start: trace the outbound leg heading `direction` (through
   * any via-points), then lay the lanes and the stake turn on it. When the water ends before
   * the leg the tracer asked for (half the length plus a margin), the longest line that way
   * is still tried: the turn only needs about half the length (worker#11, Brno reservoir).
   */
  function traceOutAndBack(grid, features, start, totalM, direction, meta, vias) {
    const out = traceThroughVias(grid, features, start, vias, totalM / 2 + OAB_LEG_MARGIN_M, direction);
    if (!out.ok && !(out.path && out.maxLengthM > 0)) {
      return { ok: false, error: out.error.replace(/Try \d+ m, or an out-and-back\./, "Try a shorter out-and-back.") };
    }
    return buildOutAndBack(grid, features, out.path, totalM, meta);
  }

  /**
   * Out and back through via-points (courses#39). A via-point shapes the centre line, but the
   * lanes sit up to OAB_LANE_MAX_M either side of it, so the course missed the point the rower
   * clicked. Build, see where the course passes each via-point (on the lane on its side: going
   * out, or coming back for a point on the return side), move the centre line's via-point by
   * that miss (on the water) and build again, up to VIA_LANE_TRIES times, keeping the build that
   * passes closest. build(vias) returns buildOutAndBack's shape.
   */
  function laneThroughVias(grid, vias, build) {
    let used = vias.slice(), best = null, bestMiss = Infinity;
    for (let tryNo = 0; tryNo < (vias.length ? VIA_LANE_TRIES : 1); tryNo++) {
      const res = build(used);
      if (!res.ok) return best || res;
      if (!vias.length) return res;
      const near = vias.map((v) => nearestOnPath(res.course.path, v));
      const miss = Math.max(...near.map((q, k) => distLL(q, vias[k])));
      if (miss < bestMiss) { best = res; bestMiss = miss; }
      if (miss <= VIA_LANE_MISS_M) break;
      const next = used.map((u, k) => {
        const f = localFrame(u), q = f.toXY(near[k]), v = f.toXY(vias[k]);
        const moved = f.toLL(v.x - q.x, v.y - q.y);
        const c = grid.cellOf(moved);
        return c >= 0 && grid.clear[c] >= MIN_CLEARANCE_M ? moved : u;
      });
      if (next.every((m, k) => m === used[k])) break;
      used = next;
    }
    return best;
  }

  /** The point on a polyline nearest p. */
  function nearestOnPath(path, p) {
    const f = localFrame(p);
    let best = path[0], bd = Infinity;
    for (let i = 0; i < path.length - 1; i++) {
      const a = f.toXY(path[i]), b = f.toXY(path[i + 1]);
      const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
      const t = L > 0 ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / L)) : 0;
      const x = a.x + t * dx, y = a.y + t * dy, d = Math.hypot(x, y);
      if (d < bd) { bd = d; best = f.toLL(x, y); }
    }
    return best;
  }

  /** How much water (m) to load around the points for these builder parameters. */
  function waterMarginM(params) {
    if (params.mode === "finish" || params.mode === "turn") return 1500;
    const reach = params.mode === "oab" ? params.lengthM / 2 : params.lengthM;
    return Math.min(MAX_WATER_MARGIN_M, reach * 0.75 + 1000);
  }

  /** The points the water must cover for these builder parameters. */
  function planPoints(params) {
    const pts = [params.start].concat(params.vias || []);
    if (params.mode === "finish" && params.finish) pts.push(params.finish);
    if (params.mode === "turn" && params.turn) pts.push(params.turn);
    return pts;
  }

  /** Fine (MIN_CELL_M) water grids covering a path, a chunk of FINE_CHUNK_M at a time. */
  function fineGridsAlong(features, path) {
    const grids = [];
    let chunk = [path[0]], acc = 0;
    for (let i = 1; i < path.length; i++) {
      acc += distLL(path[i - 1], path[i]);
      chunk.push(path[i]);
      if (acc >= FINE_CHUNK_M || i === path.length - 1) {
        grids.push(createWaterGrid(features, bboxAround(chunk, FINE_MARGIN_M), { cellM: MIN_CELL_M }));
        chunk = [path[i]];
        acc = 0;
      }
    }
    return grids;
  }

  class PlanError extends Error {}

  function snapOrRefuse(grid, p, label) {
    const s = snapToWater(grid, p);
    if (!s) throw new PlanError(`The ${label} is not on rowable water: there is no water at least ${MIN_WATER_WIDTH_M} m wide within ${MAX_SNAP_M} m.`);
    return s;
  }

  /**
   * Everything the builder page does between "the points moved" and "show the review":
   * snap the points, trace the line for the mode, lay the gates and run the realism checks.
   *
   * params: { mode: "finish" | "length" | "oab", start, finish, vias, lengthM, direction }
   * meta:   { id, name, notes, country } for the course file
   * opts.grid: a water grid that already covers the points (built here when absent)
   *
   * Returns { ok, course, check, warnings, turnPoint, start, startSnapM, finish } or
   * { ok: false, error, start, startSnapM } with the snapped start when it got that far.
   */
  function planCourse(features, params, meta, opts) {
    const o = opts || {};
    const grid = o.grid || createWaterGrid(features, bboxAround(planPoints(params), waterMarginM(params) * 1.3));
    const vias = params.vias || [];
    let s0 = null;
    try {
      s0 = snapOrRefuse(grid, params.start, "start");
      const viaPts = vias.map((v, i) => snapOrRefuse(grid, v, `via-point ${i + 1}`).point);
      let res, finish = null, checkOpts = {};
      if (params.mode === "finish") {
        finish = snapOrRefuse(grid, params.finish, "finish").point;
        const traced = tracePoints(grid, features, [s0.point].concat(viaPts, [finish]));
        if (!traced.ok) throw new PlanError(traced.error);
        res = buildCourse(grid, traced.path, meta);
      } else if (params.mode === "length") {
        const traced = traceThroughVias(grid, features, s0.point, viaPts, params.lengthM, params.direction);
        if (!traced.ok) throw new PlanError(traced.error);
        res = buildCourse(grid, traced.path, meta);
      } else if (params.mode === "turn") {
        // Out and back round a turn point the rower chose: trace out to it, turn there.
        const turn = snapOrRefuse(grid, params.turn, "turn point").point;
        res = laneThroughVias(grid, viaPts, (used) => {
          const out = tracePoints(grid, features, [s0.point].concat(used, [turn]));
          return out.ok ? buildOutAndBack(grid, features, out.path, null, meta) : out;
        });
        if (!res.ok) throw new PlanError(res.error);
        checkOpts = { skipNear: [{ point: res.turnPoint, radius: STAKE_RADIUS_M * 3 }] };
      } else {
        res = laneThroughVias(grid, viaPts, (used) => traceOutAndBack(grid, features, s0.point, params.lengthM, params.direction, meta, used));
        if (!res.ok) throw new PlanError(res.error);
        checkOpts = { skipNear: [{ point: res.turnPoint, radius: STAKE_RADIUS_M * 3 }] };
      }
      if (grid.S > MIN_CELL_M * 1.05) checkOpts.fineGrids = fineGridsAlong(features, res.course.path);
      const check = checkRoute(grid, features, res.course, checkOpts);
      if ((params.mode === "length" || params.mode === "oab") && Math.abs(check.lengthM - params.lengthM) > Math.max(10, params.lengthM * 0.01)) {
        check.errors.push(`The traced length is ${Math.round(check.lengthM)} m, not the ${params.lengthM} m you asked for.`);
      }
      return {
        ok: true, grid, course: res.course, check, warnings: res.warnings || [], turnPoint: res.turnPoint || null,
        start: s0.point, startSnapM: s0.distM, finish,
      };
    } catch (e) {
      if (!(e instanceof PlanError)) throw e;
      return { ok: false, grid, error: e.message, start: s0 ? s0.point : null, startSnapM: s0 ? s0.distM : null };
    }
  }

  /** "6.12 km": one-decimal-or-better kilometres for messages, rounded down. */
  function lengthLabelKm(m) {
    return m >= 1000 ? `${(Math.floor(m / 10) / 100).toFixed(2)} km` : `${Math.floor(m)} m`;
  }

  /** "6k", "1.5k" for whole and half kilometres, else "750 m" / "1.23 km". */
  function lengthLabel(m) {
    if (m >= 1000 && m % 500 === 0) return `${m / 1000}k`;
    return m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km` : `${Math.round(m)} m`;
  }

  /**
   * Default course name: the place, then the length the rower asked for (or the traced length
   * for start and finish), e.g. "Brněnská přehrada 6k out and back".
   */
  function courseName(where, mode, requestedM, tracedM) {
    const len = mode === "finish" || !requestedM ? lengthLabel(Math.round(tracedM)) : lengthLabel(requestedM);
    return `${where ? where + " " : ""}${len}${mode === "oab" || mode === "turn" ? " out and back" : ""}`;
  }

  // ── Realism checks on a finished line ──────────────────────────────────────────
  function segIntersectsLL(a1, a2, b1, b2) {
    return segmentsIntersect(a1, a2, b1, b2);
  }

  function nearLine(p, coords, m) {
    if (coords.length === 1) return distLL(p, coords[0]) <= m;
    for (let i = 0; i < coords.length - 1; i++) if (pointToSegmentM(p.lat, p.lon, coords[i], coords[i + 1]) <= m) return true;
    return false;
  }

  function crossesLine(path, coords) {
    for (let i = 0; i < path.length - 1; i++) {
      for (let j = 0; j < coords.length - 1; j++) if (segIntersectsLL(path[i], path[i + 1], coords[j], coords[j + 1])) return true;
    }
    return false;
  }

  /** The names of the gates either side of a point on the path, as "Gate 3 and Gate 4". */
  function gatesAround(polys, point) {
    let nearestIdx = 0, bd = Infinity;
    polys.forEach((g, k) => { const d = distLL(polygonCentroid(g.points), point); if (d < bd) { bd = d; nearestIdx = k; } });
    return `${polys[Math.max(0, nearestIdx - 1)].name} and ${polys[Math.min(polys.length - 1, nearestIdx + 1)].name}`;
  }

  /**
   * Walk the line every half cell and find the first point off the water and the first point
   * where the water is too narrow. On a long request the tracing grid is coarse (9 m cells for
   * 10 km), too coarse to see a 3 m stream or a narrow neck, so fine grids around the line are
   * used where given (courses#35). Returns { dense, landAt, narrowAt } (indices into dense, or -1).
   */
  function findWaterProblems(grid, path, fine, skip) {
    const gridAt = (p) => fine.find((g) => g.contains(p)) || grid;
    let landAt = -1, narrowAt = -1;
    const dense = resample(path, Math.max(1.5, (fine.length ? MIN_CELL_M : grid.S) / 2));
    for (let i = 0; i < dense.length; i++) {
      const p = dense[i];
      if (skip.some((s) => distLL(s.point, p) <= s.radius)) continue;
      const g = gridAt(p);
      const cell = g.cellOf(p);
      if (cell < 0 || !g.water[cell]) { landAt = i; break; }
      // Even 3 m cells are coarse for clearance, so a low cell value only flags a candidate:
      // measure the water across the line before calling it narrow.
      if (g.clear[cell] < MIN_CLEARANCE_M && narrowAt < 0 && !g.lockPass[cell]) {
        const w = widthsAt(g, dense, i);
        if (w.left + w.right + g.S / 2 < MIN_WATER_WIDTH_M) narrowAt = i;
      }
    }
    return { dense, landAt, narrowAt };
  }

  /** Dams, weirs, waterfalls and culverts the line crosses or runs along. */
  function barrierErrors(features, path) {
    const errors = [];
    for (const b of features.barriers) {
      const hit = b.coords.length === 1 ? path.some((p) => distLL(p, b.coords[0]) <= 12)
        : crossesLine(path, b.coords) || (b.alongM > 0 && path.some((p) => nearLine(p, b.coords, b.alongM)));
      if (hit) errors.push(`The line crosses a ${b.kind}${b.name ? ` ("${b.name}")` : ""} at ${describePlace(features, b.coords[0])}.`);
    }
    return errors;
  }

  /** One warning for every lock on the line. Chambers and gates are several OSM objects: one name per lock. */
  function lockWarnings(features, path) {
    const lockHits = [];
    for (const l of features.locks) {
      const hit = l.coords.length === 1 ? path.some((p) => distLL(p, l.coords[0]) <= 15) : crossesLine(path, l.coords) || path.some((p) => nearLine(p, l.coords, 8));
      if (!hit) continue;
      const t = l.tags || {};
      const label = t.lock_name || t.lock_ref || (l.coords.length === 1 ? t.name : null) || null;
      const at = l.coords[Math.floor(l.coords.length / 2)];
      const near = lockHits.find((h) => distLL(h.at, at) < 120);
      if (near) { if (!near.label && label) near.label = label; } else lockHits.push({ at, label });
    }
    if (!lockHits.length) return [];
    const names = lockHits.map((h) => h.label || `near ${h.at.lat.toFixed(5)}, ${h.at.lon.toFixed(5)}`);
    return [`The line goes through ${lockHits.length === 1 ? "a lock" : `${lockHits.length} locks`} (${names.join("; ")}): you'll have to lock through.`];
  }

  /** Names of the bridges the line passes under, each once. */
  function bridgesCrossed(features, path) {
    const names = [];
    for (const b of features.bridges) {
      if (!crossesLine(path, b.coords)) continue;
      const nm = b.name || (b.tags.railway ? "railway bridge" : "unnamed bridge");
      if (!names.includes(nm)) names.push(nm);
    }
    return names;
  }

  /** A warning for each restricted area (boat=no, access=no, military, nature reserve) the line enters. */
  function restrictionWarnings(features, path) {
    const warnings = [];
    for (const r of features.restrictions) {
      const inside = r.rings.length
        ? path.some((p) => r.rings.filter((ring) => pointInPolygonLL(p, ring)).length % 2 === 1)
        : r.line && path.some((p) => nearLine(p, r.line, 10));
      if (!inside) continue;
      const t = r.tags;
      const tag = t.boat === "no" ? "boat=no" : t.access === "no" ? "access=no" : t.landuse === "military" ? "landuse=military" : "leisure=nature_reserve";
      warnings.push(`Part of the line is in restricted water${r.name ? ` (${r.name})` : ""}: OSM tags it ${tag}. Check local rules before rowing it.`);
    }
    return warnings;
  }

  /**
   * The courses #34 table: { errors, warnings, bridges, lengthM }. errors refuse saving.
   * opts.fineGrids: fine water grids along the line (fineGridsAlong); opts.skipNear:
   * [{ point, radius }] circles the land check leaves out (the stake arc on narrow water).
   */
  function checkRoute(grid, features, course, opts) {
    const o = opts || {};
    const path = course.path || [];
    const polys = course.polygons || [];
    const errors = [], warnings = [];
    const len = pathLengthM(path);
    if (len < MIN_COURSE_LENGTH_M) errors.push(`The course is ${Math.round(len)} m long; the minimum is ${MIN_COURSE_LENGTH_M} m.`);
    if (len > MAX_COURSE_LENGTH_M) errors.push(`The course is ${Math.round(len)} m long; the maximum is ${MAX_COURSE_LENGTH_M / 1000} km.`);

    // Every point on water, wide enough, clear of the banks.
    const { dense, landAt, narrowAt } = findWaterProblems(grid, path, o.fineGrids || [], o.skipNear || []);
    if (landAt >= 0) {
      const p = dense[landAt];
      let k = 0, bd = Infinity;
      path.forEach((q, j) => { const d = distLL(p, q); if (d < bd) { bd = d; k = j; } });
      errors.push(`The line leaves the water between ${gatesAround(polys, path[k])}, at ${describePlace(features, p)}.`);
    }
    if (narrowAt >= 0) errors.push(`The water is narrower than ${MIN_WATER_WIDTH_M} m at ${describePlace(features, dense[narrowAt])}.`);

    errors.push(...barrierErrors(features, path));
    warnings.push(...lockWarnings(features, path), ...restrictionWarnings(features, path));
    const bridges = bridgesCrossed(features, path);
    if (polys.length > MAX_GATES) {
      errors.push(`The course needs ${polys.length} gates to follow its bends; a course can have at most ${MAX_GATES}. Make it shorter or pick straighter water.`);
    }
    const v = validateCourse(course);
    if (!v.ok) errors.push(`Course file check: ${v.error}`);
    else v.warnings.forEach((w) => errors.push(`Course file check: ${w}`));
    return { errors, warnings, bridges, lengthM: len };
  }


  // ── Downloads ──────────────────────────────────────────────────────────────────
  function xmlEscape(s) {
    return String(s).replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);
  }

  function sortCcw(points) {
    const c = polygonCentroid(points);
    return points.slice().sort((a, b) => Math.atan2(a.lat - c.lat, a.lon - c.lon) - Math.atan2(b.lat - c.lat, b.lon - c.lon));
  }

  /** KML in the scripts/generate_kml.py layout: one Folder, a Placemark per gate, then Path. */
  function courseToKml(course) {
    const polys = course.polygons.slice().sort((a, b) => a.order - b.order);
    const notes = (course.notes || "").trim();
    const desc = notes ? `rownative.icu\n${notes}` : `rownative.icu ${course.name}`;
    const marks = polys.map((p) => {
      const pts = sortCcw(stripDuplicateClosingVertex(p.points));
      const coords = pts.concat([pts[0]]).map((q) => `${q.lon},${q.lat},0`).join(" ");
      return `      <Placemark>
        <name>${xmlEscape(p.name)}</name>
        <description>${xmlEscape(p.name)}</description>
        <styleUrl>#default0</styleUrl>
        <Polygon>
          <tessellate>1</tessellate>
          <outerBoundaryIs>
            <LinearRing>
              <coordinates>${coords}</coordinates>
            </LinearRing>
          </outerBoundaryIs>
        </Polygon>
      </Placemark>`;
    });
    if (course.path && course.path.length >= 2) {
      marks.push(`      <Placemark>
        <name>Path</name>
        <description>Traced course centreline (advisory; gates are authoritative)</description>
        <styleUrl>#path</styleUrl>
        <LineString>
          <tessellate>1</tessellate>
          <coordinates>${course.path.map((q) => `${q.lon},${q.lat},0`).join(" ")}</coordinates>
        </LineString>
      </Placemark>`);
    }
    return `<?xml version="1.0" ?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>courses</name>
    <open>1</open>
    <Style id="default">
      <IconStyle><scale>1.2</scale></IconStyle>
      <LineStyle><color>ff00ffff</color></LineStyle>
      <PolyStyle><color>ff7fffff</color></PolyStyle>
    </Style>
    <StyleMap id="default0">
      <Pair><key>normal</key><styleUrl>#default</styleUrl></Pair>
      <Pair><key>highlight</key><styleUrl>#hl</styleUrl></Pair>
    </StyleMap>
    <Style id="hl">
      <IconStyle><scale>1.2</scale></IconStyle>
      <LineStyle><color>ff00ffff</color></LineStyle>
      <PolyStyle><color>ff7fffff</color></PolyStyle>
    </Style>
    <Style id="path">
      <LineStyle><color>ff00ffff</color><width>3</width></LineStyle>
    </Style>
    <Folder id="${xmlEscape(course.id)}">
      <name>${xmlEscape(course.name)}</name>
      <open>1</open>
      <description>${xmlEscape(desc)}</description>
${marks.join("\n")}
    </Folder>
  </Document>
</kml>
`;
  }

  /** GPX 1.1: the path as a track (for watches that follow a course), gates as waypoints. */
  function courseToGpx(course) {
    const polys = course.polygons.slice().sort((a, b) => a.order - b.order);
    const wpts = polys.map((p) => {
      const c = polygonCentroid(stripDuplicateClosingVertex(p.points));
      return `  <wpt lat="${round6(c.lat)}" lon="${round6(c.lon)}"><name>${xmlEscape(p.name)}</name></wpt>`;
    });
    const line = course.path && course.path.length >= 2 ? course.path : polys.map((p) => polygonCentroid(stripDuplicateClosingVertex(p.points)));
    const trkpts = line.map((q) => `      <trkpt lat="${round6(q.lat)}" lon="${round6(q.lon)}"></trkpt>`);
    return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="rownative.icu route builder" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${xmlEscape(course.name)}</name><desc>${xmlEscape(course.notes || "")}</desc></metadata>
${wpts.join("\n")}
  <trk>
    <name>${xmlEscape(course.name)}</name>
    <type>rowing</type>
    <trkseg>
${trkpts.join("\n")}
    </trkseg>
  </trk>
</gpx>
`;
  }

  /** Bounding box around points, grown by marginM on every side. */
  function bboxAround(points, marginM) {
    let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
    for (const p of points) { s = Math.min(s, p.lat); n = Math.max(n, p.lat); w = Math.min(w, p.lon); e = Math.max(e, p.lon); }
    const dLat = marginM / 111320;
    const dLon = marginM / (111320 * Math.cos(rad((s + n) / 2)));
    return { south: s - dLat, west: w - dLon, north: n + dLat, east: e + dLon };
  }

  function bboxContains(outer, inner) {
    return inner.south >= outer.south && inner.north <= outer.north && inner.west >= outer.west && inner.east <= outer.east;
  }

  return {
    // limits
    MIN_COURSE_LENGTH_M, MAX_COURSE_LENGTH_M, MIN_WATER_WIDTH_M, MAX_SNAP_M, STAKE_RADIUS_M, MAX_GATES, COMPASS,
    // validator port
    validateCourse, courseWarnings, polygonChainLengthM, haversineM, distLL, pathLengthM, pathMinDistanceM, polygonsOverlap,
    // OSM + raster
    buildOverpassQuery, parseOverpass, assembleRings, createWaterGrid, snapToWater, flowDirectionAt, describePlace,
    // tracing
    tracePoints, traceLength, resample, cutAt,
    // course
    buildCourse, buildOutAndBack, traceOutAndBack, checkRoute, courseName, lengthLabel,
    // the whole builder step
    planCourse, planPoints, waterMarginM,
    // downloads
    courseToKml, courseToGpx,
    bboxAround, bboxContains,
  };
});
