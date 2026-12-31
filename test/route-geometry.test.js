// Route builder geometry (site/route-geometry.js): tracing on real OSM water crops and on
// synthetic water, the realism refusals from courses #34, and parity with validate_course.py.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const G = require("../site/route-geometry.js");

const ROOT = path.join(__dirname, "..");
const FIXTURES = path.join(__dirname, "fixtures", "osm");
const PYTHON = process.env.PYTHON || "python3";

function loadFixture(name) {
  return G.parseOverpass(JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8")));
}

/** Run scripts/validate_course.py on courses; returns its stdout+stderr and exit code. */
function pythonValidate(courses) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "route-builder-"));
  const files = courses.map((c, i) => {
    const f = path.join(dir, `${i}.json`);
    fs.writeFileSync(f, JSON.stringify(c));
    return f;
  });
  const r = spawnSync(PYTHON, [path.join(ROOT, "scripts", "validate_course.py"), ...files], { encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

function assertLibraryClean(course) {
  const js = G.validateCourse(course);
  assert.equal(js.ok, true, js.error);
  assert.deepEqual(js.warnings, []);
  const py = pythonValidate([course]);
  assert.equal(py.code, 0, py.out);
  assert.doesNotMatch(py.out, /warning/, py.out);
}

/** AC5: distance_m within 1% of the traced path, path within 250 m of every gate. */
function assertHonestDistance(course) {
  const len = G.pathLengthM(course.path);
  assert.ok(Math.abs(course.distance_m - len) <= len * 0.01, `distance_m ${course.distance_m} vs path ${len.toFixed(0)}`);
  for (const p of course.polygons) {
    const c = { lat: p.points.reduce((s, q) => s + q.lat, 0) / p.points.length, lon: p.points.reduce((s, q) => s + q.lon, 0) / p.points.length };
    assert.ok(G.pathMinDistanceM(course.path, c.lat, c.lon) <= 250, `${p.name} is off the path`);
  }
}

function build(features, points, marginM) {
  const grid = G.createWaterGrid(features, G.bboxAround(points, marginM || 1500));
  const snapped = points.map((p) => G.snapToWater(grid, p));
  return { grid, snapped };
}

// ── Synthetic water ────────────────────────────────────────────────────────────
// A straight east-flowing river at 52°N, `widthM` wide, from lon 0 to lon 0.06 (~4.1 km).
const LAT0 = 52;
const M_LAT = 1 / 111320;
const M_LON = 1 / (111320 * Math.cos((LAT0 * Math.PI) / 180));
const ll = (xM, yM) => ({ lat: LAT0 + yM * M_LAT, lon: xM * M_LON });

function river(widthM, extra) {
  const h = widthM / 2;
  const ring = [ll(0, -h), ll(4100, -h), ll(4100, h), ll(0, h), ll(0, -h)];
  const els = [
    { type: "way", id: 1, tags: { natural: "water", water: "river", name: "Test River" }, geometry: ring },
    { type: "way", id: 2, tags: { waterway: "river", name: "Test River" }, geometry: [ll(0, 0), ll(4100, 0)] },
  ];
  return G.parseOverpass({ elements: els.concat(extra || []) });
}

test("traces a straight river start to finish into a library-clean course", () => {
  const f = river(60);
  const a = ll(300, 0), b = ll(2300, 0);
  const { grid, snapped } = build(f, [a, b]);
  const t = G.tracePoints(grid, f, snapped.map((s) => s.point));
  assert.equal(t.ok, true, t.error);
  const { course } = G.buildCourse(grid, t.path, { id: "r-test1", name: "Straight", country: "GB" });
  assert.ok(Math.abs(G.pathLengthM(course.path) - 2000) < 20);
  assert.equal(course.polygons[0].name, "Start");
  assert.equal(course.polygons[course.polygons.length - 1].name, "Finish");
  for (const p of course.polygons) assert.equal(p.points.length, 4, "4 points, unclosed");
  assertLibraryClean(course);
  assertHonestDistance(course);
  const chk = G.checkRoute(grid, f, course);
  assert.deepEqual(chk.errors, []);
});

test("places a gate at least every 500 m", () => {
  const f = river(60);
  const { grid, snapped } = build(f, [ll(100, 0), ll(4000, 0)]);
  const t = G.tracePoints(grid, f, snapped.map((s) => s.point));
  const { course } = G.buildCourse(grid, t.path, { id: "r-gates", name: "Long", country: "GB" });
  const cs = course.polygons.map((p) => ({ lat: p.points.reduce((s, q) => s + q.lat, 0) / 4, lon: p.points.reduce((s, q) => s + q.lon, 0) / 4 }));
  for (let i = 1; i < cs.length; i++) assert.ok(G.haversineM(cs[i - 1].lat, cs[i - 1].lon, cs[i].lat, cs[i].lon) <= 505);
});

test("refuses a line that crosses a weir and names it", () => {
  const weir = { type: "way", id: 3, tags: { waterway: "weir", name: "Mill Weir" }, geometry: [ll(1500, -40), ll(1500, 40)] };
  const f = river(60, [weir]);
  const { grid, snapped } = build(f, [ll(500, 0), ll(2500, 0)]);
  const t = G.tracePoints(grid, f, snapped.map((s) => s.point));
  assert.equal(t.ok, false);
  assert.match(t.error, /weir "Mill Weir"/);
  assert.match(t.error, /Test River/);
});

test("refuses water narrower than 8 m and says where", () => {
  const f = river(60);
  // Squeeze a 6 m gap at x = 2000 with two land islands... by mapping the river as two areas
  // joined by a narrow channel.
  const left = [ll(0, -30), ll(1990, -30), ll(1990, 30), ll(0, 30), ll(0, -30)];
  const neck = [ll(1990, -3), ll(2010, -3), ll(2010, 3), ll(1990, 3), ll(1990, -3)];
  const right = [ll(2010, -30), ll(4100, -30), ll(4100, 30), ll(2010, 30), ll(2010, -30)];
  const narrow = G.parseOverpass({
    elements: [left, neck, right].map((g, i) => ({ type: "way", id: 10 + i, tags: { natural: "water", name: "Narrow Water" }, geometry: g })),
  });
  void f;
  const { grid, snapped } = build(narrow, [ll(1000, 0), ll(3000, 0)]);
  const t = G.tracePoints(grid, narrow, snapped.map((s) => s.point));
  assert.equal(t.ok, false);
  assert.match(t.error, /only about \d+ m wide at Narrow Water/);
});

test("measures the water across the line before calling it narrow (coarse grid)", () => {
  // Live Forth & Clyde check: a ~15 m canal at 12° to the grid has only a cell or two with
  // clearance >= 4 m on 3 m cells, so a line 3 m off the centre read as "narrower than 8 m".
  const narrowErrors = (widthM, offsetM) => {
    const a = (12 * Math.PI) / 180, h = widthM / 2, L = 1500;
    const pt = (s, t) => ll(s * Math.cos(a) - t * Math.sin(a), s * Math.sin(a) + t * Math.cos(a));
    const f = G.parseOverpass({ elements: [{ type: "way", id: 1, tags: { natural: "water", water: "canal", name: "Test Canal" }, geometry: [pt(0, -h), pt(L, -h), pt(L, h), pt(0, h), pt(0, -h)] }] });
    const path = [];
    for (let s = 100; s <= 1400; s += 50) path.push(pt(s, offsetM));
    const grid = G.createWaterGrid(f, G.bboxAround(path, 1500));
    const chk = G.checkRoute(grid, f, { path, polygons: [{ name: "Start", order: 0, points: [path[0], path[0], path[0]] }, { name: "Finish", order: 1, points: [path[26], path[26], path[26]] }] });
    assert.ok(!chk.errors.some((e) => /leaves the water/.test(e)), chk.errors.join("; "));
    return chk.errors.filter((e) => /narrower/.test(e));
  };
  assert.deepEqual(narrowErrors(15, 3), []);
  assert.equal(narrowErrors(6, 1).length, 1);
});

test("refuses start and finish on water that isn't connected", () => {
  const ponds = G.parseOverpass({
    elements: [
      { type: "way", id: 1, tags: { natural: "water", name: "West Pond" }, geometry: [ll(0, -200), ll(800, -200), ll(800, 200), ll(0, 200), ll(0, -200)] },
      { type: "way", id: 2, tags: { natural: "water", name: "East Pond" }, geometry: [ll(1200, -200), ll(2000, -200), ll(2000, 200), ll(1200, 200), ll(1200, -200)] },
    ],
  });
  const { grid, snapped } = build(ponds, [ll(400, 0), ll(1600, 0)]);
  const t = G.tracePoints(grid, ponds, snapped.map((s) => s.point));
  assert.equal(t.ok, false);
  assert.match(t.error, /cross land/);
});

test("refuses a start that isn't near rowable water", () => {
  const f = river(60);
  const { snapped } = build(f, [ll(1000, 400)]);
  assert.equal(snapped[0], null);
});

test("length mode lands within ±1% (or 10 m) and follows the flow", () => {
  const f = river(80);
  const start = ll(1000, 0);
  const grid = G.createWaterGrid(f, G.bboxAround([start], 3500));
  for (const L of [500, 1000, 2500]) {
    const down = G.traceLength(grid, f, start, L, "downstream");
    assert.equal(down.ok, true, down.error);
    const got = G.pathLengthM(down.path);
    assert.ok(Math.abs(got - L) <= Math.max(10, L * 0.01), `${L}: ${got}`);
    assert.ok(down.path[down.path.length - 1].lon > start.lon, "downstream is east here");
  }
  const up = G.traceLength(grid, f, start, 800, "upstream");
  assert.equal(up.ok, true, up.error);
  assert.ok(up.path[up.path.length - 1].lon < start.lon, "upstream is west here");
});

test("length mode says when the water ends first and offers the longest length", () => {
  const f = river(80);
  const start = ll(1000, 0);
  const grid = G.createWaterGrid(f, G.bboxAround([start], 3500));
  const r = G.traceLength(grid, f, start, 3000, "upstream");
  assert.equal(r.ok, false);
  // About 1000 m of river lies upstream; the farthest water is a corner of its end.
  assert.ok(r.maxLengthM > 800 && r.maxLengthM < 1020, String(r.maxLengthM));
  assert.match(r.error, /water ends after about \d+ m/);
});

test("out-and-back keeps the length, rounds a stake and validates", () => {
  const lake = G.parseOverpass({
    elements: [{ type: "way", id: 1, tags: { natural: "water", water: "lake", name: "Test Lake" }, geometry: [ll(0, -300), ll(3000, -300), ll(3000, 300), ll(0, 300), ll(0, -300)] }],
  });
  const start = ll(300, 0);
  const grid = G.createWaterGrid(lake, G.bboxAround([start], 3000));
  const out = G.traceLength(grid, lake, start, 1060, "E");
  assert.equal(out.ok, true, out.error);
  const res = G.buildOutAndBack(grid, lake, out.path, 2000, { id: "r-oab", name: "OAB", country: "GB" });
  assert.equal(res.ok, true, res.error);
  const len = G.pathLengthM(res.course.path);
  assert.ok(Math.abs(len - 2000) <= 20, String(len));
  assert.ok(res.course.polygons.some((p) => p.name === "Turn"));
  // The path ends beside where it started (the lanes sit at most 50 m either side of the
  // centre line), and goes round the turn point at >= 10 m.
  const first = res.course.path[0], last = res.course.path[res.course.path.length - 1];
  assert.ok(G.haversineM(first.lat, first.lon, last.lat, last.lon) <= 101);
  const far = Math.max(...res.course.path.map((p) => G.haversineM(p.lat, p.lon, start.lat, start.lon)));
  const turnDist = G.haversineM(res.turnPoint.lat, res.turnPoint.lon, start.lat, start.lon);
  assert.ok(far >= turnDist + G.STAKE_RADIUS_M - 1);
  assertLibraryClean(res.course);
  assertHonestDistance(res.course);
  assert.deepEqual(G.checkRoute(grid, lake, res.course, { skipNear: [{ point: res.turnPoint, radius: 30 }] }).errors, []);
});

test("warns on locks and restricted water, lists bridges", () => {
  const extra = [
    { type: "node", id: 20, lat: ll(1500, 0).lat, lon: ll(1500, 0).lon, tags: { waterway: "lock_gate", lock_name: "Test Lock" } },
    { type: "way", id: 21, tags: { highway: "primary", bridge: "yes", name: "High Street Bridge" }, geometry: [ll(1000, -50), ll(1000, 50)] },
    { type: "way", id: 22, tags: { leisure: "nature_reserve", name: "Reed Beds" }, geometry: [ll(1800, -100), ll(2100, -100), ll(2100, 100), ll(1800, 100), ll(1800, -100)] },
  ];
  const f = river(60, extra);
  const { grid, snapped } = build(f, [ll(500, 0), ll(2500, 0)]);
  const t = G.tracePoints(grid, f, snapped.map((s) => s.point));
  assert.equal(t.ok, true, t.error);
  const { course } = G.buildCourse(grid, t.path, { id: "r-warn", name: "Warn", country: "GB" });
  const chk = G.checkRoute(grid, f, course);
  assert.deepEqual(chk.errors, []);
  assert.ok(chk.warnings.some((w) => /lock \(Test Lock\).*lock through/.test(w)), chk.warnings.join("|"));
  assert.ok(chk.warnings.some((w) => /Reed Beds.*leisure=nature_reserve/.test(w)), chk.warnings.join("|"));
  assert.deepEqual(chk.bridges, ["High Street Bridge"]);
});

test("refuses courses shorter than 100 m", () => {
  const f = river(60);
  const { grid, snapped } = build(f, [ll(1000, 0), ll(1060, 0)]);
  const t = G.tracePoints(grid, f, snapped.map((s) => s.point));
  const { course } = G.buildCourse(grid, t.path, { id: "r-short", name: "Short", country: "GB" });
  const chk = G.checkRoute(grid, f, course);
  assert.ok(chk.errors.some((e) => /minimum is 100 m/.test(e)));
});

// ── Real OpenStreetMap water (recorded crops, ODbL) ────────────────────────────
test("river: Charles River start + finish and 2 km upstream", () => {
  const f = loadFixture("charles-river.json");
  const start = { lat: 42.3528, lon: -71.1078 };
  const { grid, snapped } = build(f, [start, { lat: 42.3675, lon: -71.124 }], 2500);
  const t = G.tracePoints(grid, f, snapped.map((s) => s.point));
  assert.equal(t.ok, true, t.error);
  const a = G.buildCourse(grid, t.path, { id: "r-charles", name: "Charles", country: "United States" }).course;
  assertLibraryClean(a);
  assertHonestDistance(a);
  assert.deepEqual(G.checkRoute(grid, f, a).errors, []);

  const len = G.traceLength(grid, f, snapped[0].point, 2000, "upstream");
  assert.equal(len.ok, true, len.error);
  assert.ok(Math.abs(G.pathLengthM(len.path) - 2000) <= 20);
  const b = G.buildCourse(grid, len.path, { id: "r-charles2", name: "Charles 2k", country: "United States" }).course;
  assertLibraryClean(b);
  assertHonestDistance(b);
});

test("canal: Heerenveen canal start + finish, and a weir is refused", () => {
  const f = loadFixture("heerenveen-canal.json");
  const { grid, snapped } = build(f, [{ lat: 52.98, lon: 5.8874 }, { lat: 53.016, lon: 5.8584 }]);
  const t = G.tracePoints(grid, f, snapped.map((s) => s.point));
  assert.equal(t.ok, true, t.error);
  const c = G.buildCourse(grid, t.path, { id: "r-canal", name: "Canal", country: "Netherlands" }).course;
  assert.ok(G.pathLengthM(c.path) > 4000);
  assertLibraryClean(c);
  assertHonestDistance(c);

  const w = build(f, [{ lat: 53.0405, lon: 5.87395 }, { lat: 53.0435, lon: 5.87348 }]);
  const blocked = G.tracePoints(w.grid, f, w.snapped.map((s) => s.point));
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /cross a weir at Binnenkanaal/);
});

test("lake: Lake Quinsigamond 2 km north and a 2 km out-and-back", () => {
  const f = loadFixture("lake-quinsigamond.json");
  const start = { lat: 42.262, lon: -71.752 };
  const grid = G.createWaterGrid(f, G.bboxAround([start], 2500));
  const s = G.snapToWater(grid, start).point;
  const one = G.traceLength(grid, f, s, 2000, "N");
  assert.equal(one.ok, true, one.error);
  const c1 = G.buildCourse(grid, one.path, { id: "r-lake", name: "Lake", country: "United States" }).course;
  assertLibraryClean(c1);
  assertHonestDistance(c1);

  const out = G.traceLength(grid, f, s, 1060, "N");
  const oab = G.buildOutAndBack(grid, f, out.path, 2000, { id: "r-lake-oab", name: "Lake OAB", country: "United States" });
  assert.equal(oab.ok, true, oab.error);
  assertLibraryClean(oab.course);
  assertHonestDistance(oab.course);
  assert.equal(G.describePlace(f, s).startsWith("Lake Quinsigamond"), true);
});

test("locks on the Forth and Clyde Canal are one warning, not one per gate", () => {
  const f = loadFixture("forth-clyde-locks.json");
  const { grid, snapped } = build(f, [{ lat: 55.90382, lon: -4.35191 }, { lat: 55.90441, lon: -4.33885 }]);
  const t = G.tracePoints(grid, f, snapped.map((s) => s.point));
  assert.equal(t.ok, true, t.error);
  const c = G.buildCourse(grid, t.path, { id: "r-locks", name: "Locks", country: "United Kingdom" }).course;
  const chk = G.checkRoute(grid, f, c);
  const lockWarnings = chk.warnings.filter((w) => /lock through/.test(w));
  assert.equal(lockWarnings.length, 1);
  assert.match(lockWarnings[0], /3 locks/);
});

// ── Validator parity and downloads ─────────────────────────────────────────────
test("validateCourse agrees with validate_course.py on every library course", () => {
  const dir = path.join(ROOT, "courses");
  const files = fs.readdirSync(dir).filter((n) => /^[^.]+\.json$/.test(n) && n !== "index.json");
  const r = spawnSync(PYTHON, [path.join(ROOT, "scripts", "validate_course.py"), ...files.map((n) => path.join(dir, n))], { encoding: "utf8" });
  const out = (r.stdout || "") + (r.stderr || "");
  for (const n of files) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8"));
    const js = G.validateCourse(data);
    const pyOk = out.split(/\r?\n/).includes(`${path.join(dir, n)}: OK`);
    assert.equal(js.ok, pyOk, `${n}: js=${js.ok} (${js.error}) py=${pyOk}`);
    const pyWarnings = out.split(/\r?\n/).filter((l) => l.startsWith(`${path.join(dir, n)}: warning:`)).length;
    assert.equal(js.warnings.length, pyWarnings, `${n} warnings`);
  }
});

test("KML has a Placemark per gate plus the Path; GPX has the path as a track", () => {
  const f = river(60);
  const { grid, snapped } = build(f, [ll(300, 0), ll(1800, 0)]);
  const t = G.tracePoints(grid, f, snapped.map((s) => s.point));
  const { course } = G.buildCourse(grid, t.path, { id: "r-dl", name: "Downloads & <things>", country: "GB", notes: "Note" });
  const kml = G.courseToKml(course);
  assert.equal((kml.match(/<Placemark>/g) || []).length, course.polygons.length + 1);
  assert.match(kml, /<name>Path<\/name>/);
  assert.match(kml, /Downloads &amp; &lt;things&gt;/);
  const gpx = G.courseToGpx(course);
  assert.equal((gpx.match(/<trkpt /g) || []).length, course.path.length);
  assert.equal((gpx.match(/<wpt /g) || []).length, course.polygons.length);
});

test("assembles multipolygon rings from member ways", () => {
  const a = [ll(0, 0), ll(100, 0), ll(100, 100)];
  const b = [ll(0, 0), ll(0, 100), ll(100, 100)];
  const rings = G.assembleRings([a, b]);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 5);
});

test("the Overpass query asks for water, barriers, locks, bridges and restrictions", () => {
  const q = G.buildOverpassQuery({ south: 1, west: 2, north: 3, east: 4 });
  for (const k of ['"natural"="water"', "dam|weir|waterfall|lock_gate", '"lock"="yes"', '"bridge"', "nature_reserve", '"boat"="no"', "out geom"]) {
    assert.ok(q.includes(k), k);
  }
});

// ── Review fixes: out and back (worker#11) ───────────────────────────────────────
const BRNO_START = { lat: 49.2496457, lon: 16.4883719 }; // on the Svratka line, ~3.1 km of lake to the east end

test("out-and-back: a 6 km fits on the Brno reservoir when 3.2 km of water runs downstream", () => {
  const f = loadFixture("brno-reservoir.json");
  const grid = G.createWaterGrid(f, G.bboxAround([BRNO_START], 4225));
  const s = G.snapToWater(grid, BRNO_START).point;
  const res = G.traceOutAndBack(grid, f, s, 6000, "downstream", { id: "r-brno", name: "Brno", country: "Czechia" });
  assert.equal(res.ok, true, res.error);
  const len = G.pathLengthM(res.course.path);
  assert.ok(Math.abs(len - 6000) <= 60, String(len));
  assertLibraryClean(res.course);
  assertHonestDistance(res.course);
});

test("length mode returns the line when the water that way is long enough, however it bends", () => {
  const f = loadFixture("brno-reservoir.json");
  const grid = G.createWaterGrid(f, G.bboxAround([BRNO_START], 4225));
  const s = G.snapToWater(grid, BRNO_START).point;
  const r = G.traceLength(grid, f, s, 3060, "downstream");
  assert.equal(r.ok, true, r.error);
  assert.ok(Math.abs(G.pathLengthM(r.path) - 3060) <= 31);
});

test("out-and-back uses all the water there is: 6 km on a river with 3.05 km ahead", () => {
  const f = river(80);
  const start = ll(1050, 0);
  const grid = G.createWaterGrid(f, G.bboxAround([start], 3500));
  const res = G.traceOutAndBack(grid, f, start, 6000, "downstream", { id: "r-oab6", name: "OAB", country: "GB" });
  assert.equal(res.ok, true, res.error);
  assert.ok(Math.abs(G.pathLengthM(res.course.path) - 6000) <= 60);
  const tooLong = G.traceOutAndBack(grid, f, start, 6400, "downstream", {});
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /only room for an out-and-back of about 6\.\d+ km/);
});

test("names a course after the length asked for: '6k out and back', not the leg length", () => {
  assert.equal(G.courseName("Brněnská přehrada", "oab", 6000, 6012), "Brněnská přehrada 6k out and back");
  assert.equal(G.courseName("", "oab", 1500, 1497), "1.5k out and back");
  assert.equal(G.courseName("Charles River", "length", 2000, 2004), "Charles River 2k");
  assert.equal(G.courseName("Charles River", "length", 750, 751), "Charles River 750 m");
  assert.equal(G.courseName("Test River", "finish", null, 1234), "Test River 1.23 km");
});

test("out-and-back gates on a lake span from the centre line to the bank", () => {
  const lake = G.parseOverpass({
    elements: [{ type: "way", id: 1, tags: { natural: "water", water: "lake", name: "Wide Lake" }, geometry: [ll(0, -200), ll(3000, -200), ll(3000, 200), ll(0, 200), ll(0, -200)] }],
  });
  const start = ll(300, 0);
  const grid = G.createWaterGrid(lake, G.bboxAround([start], 3000));
  const res = G.traceOutAndBack(grid, lake, start, 2000, "E", { id: "r-wide", name: "Wide", country: "GB" });
  assert.equal(res.ok, true, res.error);
  // Every lane gate is at least 90 m across (the lake is 400 m wide), and they don't overlap.
  // The turn gate lies along the course beyond the stake (it is crossed going across); the
  // smaller gates on the stake turn are within 60 m of the turn point.
  const turnX = res.turnPoint.lon / M_LON;
  for (const p of res.course.polygons) {
    const ys = p.points.map((q) => (q.lat - LAT0) / M_LAT);
    const xs = p.points.map((q) => q.lon / M_LON);
    const across = Math.max(...ys) - Math.min(...ys), along = Math.max(...xs) - Math.min(...xs);
    if (p.name === "Turn") assert.ok(along >= 30, `Turn is ${along.toFixed(0)} m long`);
    else if (Math.abs(xs.reduce((a, b) => a + b) / 4 - turnX) > 60) assert.ok(across >= 90, `${p.name} is ${across.toFixed(0)} m across`);
  }
  assertLibraryClean(res.course);
  assertHonestDistance(res.course);
});

// ── Review fixes: via-points (courses#35) ────────────────────────────────────────
function wideLake(halfM) {
  const h = halfM || 200;
  return G.parseOverpass({
    elements: [{ type: "way", id: 1, tags: { natural: "water", water: "lake", name: "Wide Lake" }, geometry: [ll(0, -h), ll(3000, -h), ll(3000, h), ll(0, h), ll(0, -h)] }],
  });
}
const missBy = (path, p) => G.pathMinDistanceM(path, p.lat, p.lon);

test("start and finish: the line passes through a via-point on open water", () => {
  const lake = wideLake();
  const via = ll(1000, 150);
  const plan = G.planCourse(lake, { mode: "finish", start: ll(200, 0), finish: ll(2000, 0), vias: [via] }, { id: "r-via", name: "Via", country: "GB" });
  assert.equal(plan.ok, true, plan.error);
  assert.ok(missBy(plan.course.path, via) <= 10, `missed by ${missBy(plan.course.path, via).toFixed(0)} m`);
  assert.deepEqual(plan.check.errors, []);
});

test("start and length: the line goes through the via-points, then on for the rest of the length", () => {
  const lake = wideLake();
  const via = ll(800, 150);
  const plan = G.planCourse(lake, { mode: "length", start: ll(300, 0), vias: [via], lengthM: 2000, direction: "E" }, { id: "r-vl", name: "VL", country: "GB" });
  assert.equal(plan.ok, true, plan.error);
  assert.ok(missBy(plan.course.path, via) <= 10, `missed by ${missBy(plan.course.path, via).toFixed(0)} m`);
  assert.ok(Math.abs(plan.check.lengthM - 2000) <= 20, String(plan.check.lengthM));
  assert.deepEqual(plan.check.errors, []);
});

test("out and back: the course goes through the via-points", () => {
  const lake = wideLake();
  const via = ll(800, 120);
  const plan = G.planCourse(lake, { mode: "oab", start: ll(300, 0), vias: [via], lengthM: 3000, direction: "E" }, { id: "r-vo", name: "VO", country: "GB" });
  assert.equal(plan.ok, true, plan.error);
  assert.ok(missBy(plan.course.path, via) <= 10, `missed by ${missBy(plan.course.path, via).toFixed(0)} m`);
  assert.ok(Math.abs(plan.check.lengthM - 3000) <= 30, String(plan.check.lengthM));
  assert.deepEqual(plan.check.errors, []);
});

test("start and length: via-points further than the length are refused with a reason", () => {
  const lake = wideLake();
  const plan = G.planCourse(lake, { mode: "length", start: ll(300, 0), vias: [ll(2500, 0)], lengthM: 1000, direction: "E" }, {});
  assert.equal(plan.ok, false);
  assert.match(plan.error, /via-points.*further than the 1000 m/i);
});

// ── Review fixes: water checks (courses#35) ──────────────────────────────────────
/** A grid as coarse as a long request gets (about 9 m cells). */
const coarseGrid = (features, points) => G.createWaterGrid(features, G.bboxAround(points, 1500), { cellM: 9 });
const refused = (plan) => !plan.ok || plan.check.errors.length > 0;

test("a canal in a culvert or tunnel is refused, and the message says so", () => {
  for (const tags of [{ tunnel: "culvert" }, { tunnel: "yes" }, { tunnel: "culvert", layer: "-1" }]) {
    const f = G.parseOverpass({
      elements: [
        { type: "way", id: 1, tags: { waterway: "canal", name: "Test Canal" }, geometry: [ll(0, 0), ll(1500, 0)] },
        { type: "way", id: 2, tags: { waterway: "canal", name: "Test Canal", ...tags }, geometry: [ll(1500, 0), ll(1900, 0)] },
        { type: "way", id: 3, tags: { waterway: "canal", name: "Test Canal" }, geometry: [ll(1900, 0), ll(4100, 0)] },
      ],
    });
    const plan = G.planCourse(f, { mode: "finish", start: ll(1000, 0), finish: ll(2500, 0), vias: [] }, {});
    assert.ok(refused(plan), JSON.stringify(tags));
    assert.match(plan.error || plan.check.errors.join(" "), /culvert|tunnel/, JSON.stringify(tags));
  }
});

test("a river under a wide bridge (covered=yes, no tunnel) stays rowable", () => {
  const f = G.parseOverpass({
    elements: [
      { type: "way", id: 1, tags: { waterway: "river", name: "Test River" }, geometry: [ll(0, 0), ll(1500, 0)] },
      { type: "way", id: 2, tags: { waterway: "river", name: "Test River", covered: "yes" }, geometry: [ll(1500, 0), ll(1520, 0)] },
      { type: "way", id: 3, tags: { waterway: "river", name: "Test River" }, geometry: [ll(1520, 0), ll(4100, 0)] },
    ],
  });
  const plan = G.planCourse(f, { mode: "finish", start: ll(1000, 0), finish: ll(2500, 0), vias: [] }, { id: "r-cov", name: "Cov", country: "GB" });
  assert.equal(plan.ok, true, plan.error);
  assert.deepEqual(plan.check.errors, []);
});

test("where water is mapped as an area its banks decide, not the centreline's typical width", () => {
  const left = [ll(0, -30), ll(1990, -30), ll(1990, 30), ll(0, 30), ll(0, -30)];
  const neck = [ll(1990, -2.5), ll(2010, -2.5), ll(2010, 2.5), ll(1990, 2.5), ll(1990, -2.5)];
  const right = [ll(2010, -30), ll(4100, -30), ll(4100, 30), ll(2010, 30), ll(2010, -30)];
  const f = G.parseOverpass({
    elements: [left, neck, right].map((g, i) => ({ type: "way", id: 10 + i, tags: { natural: "water", name: "Narrow Water" }, geometry: g }))
      .concat([{ type: "way", id: 20, tags: { waterway: "river", name: "Narrow Water" }, geometry: [ll(0, 0), ll(4100, 0)] }]),
  });
  const plan = G.planCourse(f, { mode: "finish", start: ll(1000, 0), finish: ll(3000, 0), vias: [] }, {});
  assert.ok(refused(plan), "a 5 m neck with a river line through it must be refused");
  assert.match(plan.error || plan.check.errors.join(" "), /wide|narrower/);
});

test("a long request's coarse grid doesn't let a 3 m stream through: the line is re-checked on a fine grid", () => {
  const f = G.parseOverpass({ elements: [{ type: "way", id: 1, tags: { waterway: "stream", name: "Test Brook" }, geometry: [ll(0, 0), ll(4100, 0)] }] });
  const pts = [ll(500, 0), ll(2500, 0)];
  const plan = G.planCourse(f, { mode: "finish", start: pts[0], finish: pts[1], vias: [] }, {}, { grid: coarseGrid(f, pts) });
  assert.ok(refused(plan), "a 3 m stream is not rowable");
});

test("a coarse grid can't carry the line across a 5 m dam, wherever it sits", () => {
  // The river is 12 m wide, narrower than the 20 m a river centreline is assumed to be, and
  // the dam spans the mapped water only.
  for (let k = 0; k < 10; k++) {
    const x = 1500 + k * 0.9;
    const dam = { type: "way", id: 3, tags: { waterway: "dam", name: "Test Dam" }, geometry: [ll(x, -6.5), ll(x + 5, -6.5), ll(x + 5, 6.5), ll(x, 6.5), ll(x, -6.5)] };
    const f = river(12, [dam]);
    const pts = [ll(500, 0), ll(2500, 0)];
    const plan = G.planCourse(f, { mode: "finish", start: pts[0], finish: pts[1], vias: [] }, {}, { grid: coarseGrid(f, pts) });
    assert.ok(refused(plan), `dam at ${x.toFixed(1)} m was crossed`);
  }
});

// ── Review fixes: line shape on wide water (courses#35) ──────────────────────────
/**
 * A lake 400 m wide: a 700 m straight arm, a bend through 120° (centre-line radius 500 m),
 * another 700 m arm. Returns the parsed features and the centre line's two ends.
 */
function curvedLake() {
  const half = 200, R = 500, arm = 700, turn = (120 * Math.PI) / 180;
  const centre = [];
  for (let s = 0; s <= arm; s += 50) centre.push({ x: s - arm, y: 0, nx: 0, ny: 1 });
  for (let k = 0; k <= 24; k++) {
    const a = (turn * k) / 24;
    centre.push({ x: R * Math.sin(a), y: R - R * Math.cos(a), nx: -Math.sin(a), ny: Math.cos(a) });
  }
  const end = centre[centre.length - 1];
  const dx = Math.cos(turn), dy = Math.sin(turn);
  for (let s = 50; s <= arm; s += 50) centre.push({ x: end.x + dx * s, y: end.y + dy * s, nx: end.nx, ny: end.ny });
  const left = centre.map((c) => ll(c.x + c.nx * half, c.y + c.ny * half));
  const right = centre.map((c) => ll(c.x - c.nx * half, c.y - c.ny * half)).reverse();
  const ring = left.concat(right, [left[0]]);
  const f = G.parseOverpass({ elements: [{ type: "way", id: 1, tags: { natural: "water", water: "lake", name: "Curved Lake" }, geometry: ring }] });
  const a = centre[1], b = centre[centre.length - 2];
  return { f, start: ll(a.x, a.y), finish: ll(b.x, b.y) };
}

/** Straight legs of a path: runs between turns, where a turn is > 4° of heading change over 30 m. */
function legsOf(path) {
  const pts = G.resample(path, 5);
  const heading = (p, q) => Math.atan2((q.lon - p.lon) / M_LON, (q.lat - p.lat) / M_LAT);
  const legs = [];
  let legStart = 0, i = 0;
  while (i + 12 < pts.length) {
    let d = heading(pts[i + 6], pts[i + 12]) - heading(pts[i], pts[i + 6]);
    d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
    if (d > (4 * Math.PI) / 180) {
      legs.push(G.pathLengthM(pts.slice(legStart, i + 7)));
      while (i + 12 < pts.length) {
        let e = heading(pts[i + 6], pts[i + 12]) - heading(pts[i], pts[i + 6]);
        e = Math.abs(Math.atan2(Math.sin(e), Math.cos(e)));
        if (e <= (4 * Math.PI) / 180) break;
        i++;
      }
      legStart = i + 6;
    }
    i++;
  }
  legs.push(G.pathLengthM(pts.slice(legStart)));
  return legs.filter((m) => m > 0);
}

test("wide water: a few long straights with distinct turns, well off the banks", () => {
  const { f, start, finish } = curvedLake();
  const plan = G.planCourse(f, { mode: "finish", start, finish, vias: [] }, { id: "r-curve", name: "Curve", country: "GB" });
  assert.equal(plan.ok, true, plan.error);
  assert.deepEqual(plan.check.errors, []);
  const legs = legsOf(plan.course.path);
  // Three straights and two turns (the line before this review had four legs, two of 125 m).
  assert.ok(legs.length <= 3, `legs: ${legs.map((m) => m.toFixed(0)).join(", ")}`);
  assert.ok(legs.every((m) => m >= 120), `legs: ${legs.map((m) => m.toFixed(0)).join(", ")}`);
  // At least 40 m from either bank all the way (the lake is 400 m wide).
  const fine = G.createWaterGrid(f, G.bboxAround(plan.course.path, 300), { cellM: 3 });
  const nearest = Math.min(...G.resample(plan.course.path, 5).map((p) => fine.clearanceAt(p)));
  assert.ok(nearest >= 40, `passes ${nearest.toFixed(0)} m from a bank`);
});

test("wide water in start and length mode: the length is measured along the straightened line", () => {
  const { f, start } = curvedLake();
  const plan = G.planCourse(f, { mode: "length", start, vias: [], lengthM: 1800, direction: "E" }, { id: "r-curve-l", name: "Curve", country: "GB" });
  assert.equal(plan.ok, true, plan.error);
  assert.ok(Math.abs(G.pathLengthM(plan.course.path) - 1800) <= 18);
  const legs = legsOf(plan.course.path);
  assert.ok(legs.length <= 3, `legs: ${legs.map((m) => m.toFixed(0)).join(", ")}`);
});

test("wide water in out-and-back mode: the length is measured along the straightened line", () => {
  const { f, start } = curvedLake();
  const plan = G.planCourse(f, { mode: "oab", start, vias: [], lengthM: 3000, direction: "E" }, { id: "r-curve-o", name: "Curve", country: "GB" });
  assert.equal(plan.ok, true, plan.error);
  assert.deepEqual(plan.check.errors, []);
  assert.ok(Math.abs(G.pathLengthM(plan.course.path) - 3000) <= 30, `length ${G.pathLengthM(plan.course.path)}`);
  // The outbound lane (first half, short of the stake) is a few straights, not a long bend.
  const p = plan.course.path;
  const legs = legsOf(p.slice(0, Math.floor(p.length / 2) - 5));
  assert.ok(legs.length <= 3, `legs: ${legs.map((m) => m.toFixed(0)).join(", ")}`);
});

test("narrow water: the line still follows the river's bends", () => {
  const f = loadFixture("charles-river.json");
  const start = { lat: 42.3528, lon: -71.1078 };
  const plan = G.planCourse(f, { mode: "finish", start, finish: { lat: 42.3675, lon: -71.124 }, vias: [] }, { id: "r-ch", name: "Ch", country: "United States" });
  assert.equal(plan.ok, true, plan.error);
  assert.deepEqual(plan.check.errors, []);
});

// ── Review: a mini gate squeezed between two others (courses#35, via-points on a lake) ──
const gateWidthM = (q) => Math.max(...q.slice(0, 3).map((a, i) => { const b = q[i + 1]; return Math.hypot((a.lat - b.lat) / M_LAT, (a.lon - b.lon) / M_LON); }));

test("via-points on a lake: a gate that doesn't fit is dropped, not shrunk to a mini gate", () => {
  const lake = wideLake(300);
  const vias = [ll(700, 200), ll(900, -200), ll(1100, 200), ll(1300, -200)];
  const plan = G.planCourse(lake, { mode: "finish", start: ll(200, 0), finish: ll(2500, 0), vias }, { id: "r-zig", name: "Zig", country: "GB" });
  assert.equal(plan.ok, true, plan.error);
  assert.deepEqual(plan.check.errors, []);
  const widths = plan.course.polygons.map((p) => gateWidthM(p.points));
  const median = widths.slice().sort((a, b) => a - b)[widths.length >> 1];
  assert.ok(Math.min(...widths) >= 0.8 * median, `gate widths: ${widths.map((w) => w.toFixed(0)).join(", ")}`);
  // Dropping a gate must not cost the course its honest distance.
  const traced = G.pathLengthM(plan.course.path);
  assert.ok(Math.abs(plan.course.distance_m - traced) / traced < 0.01, `${plan.course.distance_m} vs ${traced}`);
});

// ── Review fixes: gate count (courses#35, worker refuses more than 300) ──────────
/** A 30 m river meandering with amplitude ampM and wavelength waveM, xM long. */
function meander(ampM, waveM, xM) {
  const half = 15, yAt = (x) => ampM * Math.sin((2 * Math.PI * x) / waveM);
  const c = [];
  for (let x = 0; x <= xM; x += 10) {
    const dy = ((ampM * 2 * Math.PI) / waveM) * Math.cos((2 * Math.PI * x) / waveM), n = Math.hypot(1, dy);
    c.push({ x, y: yAt(x), nx: -dy / n, ny: 1 / n });
  }
  const left = c.map((p) => ll(p.x + p.nx * half, p.y + p.ny * half)), right = c.map((p) => ll(p.x - p.nx * half, p.y - p.ny * half)).reverse();
  const f = G.parseOverpass({ elements: [{ type: "way", id: 1, tags: { natural: "water", name: "Meander" }, geometry: left.concat(right, [left[0]]) }] });
  return { f, start: ll(100, yAt(100)), finish: ll(xM - 100, yAt(xM - 100)) };
}

test("a 15 km winding river stays under the worker's 300 gates, with an honest distance", () => {
  // Laid out at the usual chord slack this course needs about 320 gates.
  const { f, start, finish } = meander(100, 300, 9000);
  const grid = G.createWaterGrid(f, G.bboxAround([start, finish], 400));
  const plan = G.planCourse(f, { mode: "finish", start, finish, vias: [] }, { id: "r-meander", name: "Meander", country: "GB" }, { grid });
  assert.equal(plan.ok, true, plan.error);
  assert.ok(plan.check.lengthM > 15000, String(plan.check.lengthM));
  assert.ok(plan.course.polygons.length <= G.MAX_GATES, `${plan.course.polygons.length} gates`);
  assert.deepEqual(plan.check.errors, []);
  assertHonestDistance(plan.course);
});

test("a river too winding for 300 honest gates is refused, and says why", () => {
  const { f, start, finish } = meander(60, 160, 9000);
  const grid = G.createWaterGrid(f, G.bboxAround([start, finish], 400));
  const plan = G.planCourse(f, { mode: "finish", start, finish, vias: [] }, {}, { grid });
  assert.ok(plan.check.errors.some((e) => /needs \d+ gates.*at most 300/.test(e)), plan.check.errors.join("; "));
});

test("a course that would need more than 300 gates is refused with a reason", () => {
  const { f, start } = meander(60, 160, 9000);
  const many = { path: [], polygons: [] };
  for (let i = 0; i <= G.MAX_GATES; i++) {
    const p = ll(100 + i * 25, 0);
    many.polygons.push({ name: i === 0 ? "Start" : `Gate ${i}`, order: i, points: [ll(100 + i * 25, -5), ll(102 + i * 25, -5), ll(102 + i * 25, 5), ll(100 + i * 25, 5)] });
    many.path.push(p);
  }
  void start;
  const chk = G.checkRoute(G.createWaterGrid(f, G.bboxAround(many.path, 200)), f, many);
  assert.ok(chk.errors.some((e) => /301 gates.*at most 300/.test(e)), chk.errors.join("; "));
});

// ── Review: out and back round a turn point you choose, such as a real buoy (courses#35) ──
test("out and back by turn point: the course rounds the buoy you clicked and comes back", () => {
  const lake = wideLake();
  const buoy = ll(1500, 40);
  const plan = G.planCourse(lake, { mode: "turn", start: ll(300, 0), turn: buoy, vias: [] }, { id: "r-buoy", name: "Buoy", country: "GB" });
  assert.equal(plan.ok, true, plan.error);
  assert.deepEqual(plan.check.errors, []);
  assert.ok(G.distLL(plan.turnPoint, buoy) < 5, "turns at the buoy");
  const path = plan.course.path;
  // Out to the buoy and back: about twice the leg, plus the turn.
  const leg = G.distLL(ll(300, 0), buoy);
  const len = G.pathLengthM(path);
  assert.ok(len > 2 * leg - 20 && len < 2 * leg + 120, `length ${len} for a ${leg} m leg`);
  // The line goes round the buoy, not through it, and ends near the start.
  assert.ok(G.pathMinDistanceM(path, buoy.lat, buoy.lon) >= 5);
  assert.ok(G.distLL(path[path.length - 1], path[0]) < 120);
  assert.ok(plan.course.polygons.some((p) => p.name === "Turn"));
  assert.equal(G.courseName("Wide Lake", "turn", null, len), `Wide Lake ${G.lengthLabel(Math.round(len))} out and back`);
});

test("out and back by turn point: the course goes through the via-points", () => {
  const lake = wideLake();
  const via = ll(900, 150);
  const plan = G.planCourse(lake, { mode: "turn", start: ll(300, 0), turn: ll(1500, 0), vias: [via] }, {});
  assert.equal(plan.ok, true, plan.error);
  assert.ok(G.pathMinDistanceM(plan.course.path, via.lat, via.lon) <= 10);
});

test("out and back by turn point: a turn point away from the water is refused and named", () => {
  const plan = G.planCourse(wideLake(), { mode: "turn", start: ll(300, 0), turn: ll(1500, 900), vias: [] }, {});
  assert.equal(plan.ok, false);
  assert.match(plan.error, /turn point/);
});

test("the page offers out and back round a turn point", () => {
  const html = fs.readFileSync(path.join(ROOT, "site", "create.html"), "utf8");
  assert.match(html, /<input type="radio" name="mode" value="turn" \/> Out and back round a turn point/);
  const js = fs.readFileSync(path.join(ROOT, "site", "route-builder.js"), "utf8");
  assert.match(js, /Click the turn point/);
});

/** The sharpest change of heading along a path, in degrees, measured over about 15 m either side. */
function sharpestTurnDeg(p) {
  const c = [0];
  for (let i = 1; i < p.length; i++) c.push(c[i - 1] + G.distLL(p[i - 1], p[i]));
  const k = Math.cos((p[0].lat * Math.PI) / 180);
  const xy = (q) => [q.lon * 111320 * k, q.lat * 111320];
  let worst = 0, a = 0, b = 0;
  for (let i = 0; i < p.length; i++) {
    while (c[i] - c[a] > 15) a++;
    while (b < p.length - 1 && c[b] - c[i] < 15) b++;
    if (c[i] - c[a] < 10 || c[b] - c[i] < 10) continue;
    const A = xy(p[a]), B = xy(p[i]), C = xy(p[b]);
    const u = [B[0] - A[0], B[1] - A[1]], v = [C[0] - B[0], C[1] - B[1]];
    const cos = (u[0] * v[0] + u[1] * v[1]) / Math.hypot(...u) / Math.hypot(...v);
    worst = Math.max(worst, (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI);
  }
  return worst;
}

test("a via-point off the line doesn't make the line hook back to reach it (#48)", () => {
  // Brno positions with one via-point 50-80 m off the line: each used to turn back by 70-90 degrees.
  const f = loadFixture("brno-reservoir.json");
  const cases = [
    { finish: { lat: 49.238721, lon: 16.508859 }, via: { lat: 49.245789, lon: 16.500238 } },
    { finish: { lat: 49.238721, lon: 16.508859 }, via: { lat: 49.244768, lon: 16.498689 } },
    { finish: { lat: 49.241481, lon: 16.505335 }, via: { lat: 49.247023, lon: 16.49833 } },
  ];
  for (const c of cases) {
    const r = G.planCourse(f, { mode: "finish", start: BRNO_START, finish: c.finish, vias: [c.via] }, { id: "r-48", name: "Brno", country: "Czechia" });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.check.errors, []);
    assert.ok(sharpestTurnDeg(r.course.path) < 60, `turns ${sharpestTurnDeg(r.course.path).toFixed(0)} degrees`);
    assert.ok(G.pathMinDistanceM(r.course.path, c.via.lat, c.via.lon) < 15, "still passes the via-point");
  }
});

test("a via-point near a bank, or a finish, is reached on a straight, not by a spur out and back (#48)", () => {
  // Brno positions where the line kept to the middle of the water and met the via-point (or the
  // finish) only at the last moment: a spur out to it and back, turning by 105-140 degrees.
  const f = loadFixture("brno-reservoir.json");
  const cases = [
    { finish: { lat: 49.246512, lon: 16.497555 }, via: { lat: 49.249588, lon: 16.494363 } },
    { finish: { lat: 49.246512, lon: 16.497555 }, via: { lat: 49.248756, lon: 16.493109 } },
    { finish: { lat: 49.243949, lon: 16.501519 }, via: { lat: 49.248583, lon: 16.492879 } },
    { finish: { lat: 49.243949, lon: 16.501519 }, via: { lat: 49.248834, lon: 16.493029 } },
    { finish: { lat: 49.241481, lon: 16.505335 }, via: { lat: 49.244008, lon: 16.499863 } },
  ];
  for (const c of cases) {
    const r = G.planCourse(f, { mode: "finish", start: BRNO_START, finish: c.finish, vias: [c.via] }, { id: "r-48b", name: "Brno", country: "Czechia" });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.check.errors, []);
    const turn = sharpestTurnDeg(r.course.path);
    assert.ok(turn < 60, `turns ${turn.toFixed(0)} degrees`);
    // Measured from where the via-point lands on the water: one of these was clicked on the bank.
    const via = G.snapToWater(r.grid, c.via).point;
    assert.ok(G.pathMinDistanceM(r.course.path, via.lat, via.lon) <= 10, "passes within 10 m of the via-point");
    assertLibraryClean(r.course);
    assertHonestDistance(r.course);
  }
});

test("out and back: the course passes through the via-point the rower clicked, not 50 m to one side (#39)", () => {
  // The failing examples the issue asked for. A via-point shaped the centre line, and the lanes
  // sit up to 50 m either side of it, so the course missed the point by 40-58 m on Wide Lake and
  // by 11-50 m (22 m on average) over 60 Brno positions. Now the lane on the point's side goes
  // through it: going out, or coming back for a point on the return side.
  const lake = wideLake();
  const wide = [
    ["oab", { lengthM: 3000, direction: "E" }, ll(800, 120)],
    ["oab", { lengthM: 3000, direction: "E" }, ll(800, -120)],
    ["oab", { lengthM: 3000, direction: "E" }, ll(1000, 0)],
    ["turn", { turn: ll(1500, 0) }, ll(900, 150)],
    ["turn", { turn: ll(1500, 0) }, ll(900, -150)],
    ["turn", { turn: ll(1500, 0) }, ll(900, 0)],
  ];
  for (const [mode, extra, via] of wide) {
    const plan = G.planCourse(lake, { mode, start: ll(300, 0), vias: [via], ...extra }, { id: "r-39", name: "OAB via", country: "GB" });
    assert.equal(plan.ok, true, plan.error);
    assert.deepEqual(plan.check.errors, []);
    assert.ok(missBy(plan.course.path, via) <= 10, `${mode}: missed by ${missBy(plan.course.path, via).toFixed(0)} m`);
    assertLibraryClean(plan.course);
  }
  const f = loadFixture("brno-reservoir.json");
  const brno = [
    { mode: "oab", lengthM: 3000, direction: "downstream", via: { lat: 49.248221, lon: 16.494061 } },
    { mode: "oab", lengthM: 2000, direction: "downstream", via: { lat: 49.249076, lon: 16.493591 } },
    { mode: "turn", turn: { lat: 49.248411, lon: 16.494619 }, via: { lat: 49.249301, lon: 16.493087 } },
  ];
  for (const c of brno) {
    const { via, ...rest } = c;
    const plan = G.planCourse(f, { start: BRNO_START, vias: [via], ...rest }, { id: "r-39b", name: "Brno", country: "Czechia" });
    assert.equal(plan.ok, true, plan.error);
    assert.deepEqual(plan.check.errors, []);
    const v = G.snapToWater(plan.grid, via).point;
    assert.ok(missBy(plan.course.path, v) <= 10, `${c.mode}: missed by ${missBy(plan.course.path, v).toFixed(0)} m`);
    assertLibraryClean(plan.course);
  }
});
