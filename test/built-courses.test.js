// The signed-in rower's built courses on the map and in search (site/built-courses.js).
// Only their own courses, whatever the sharing setting: "Anyone with the link" stays unlisted.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const B = require("../site/built-courses.js");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "site", f), "utf8");

function route(over) {
  return {
    id: "r-abc123",
    visibility: "private",
    prUrl: null,
    libraryId: null,
    inCrewnerd: true,
    course: {
      id: "r-abc123",
      name: "Brněnská přehrada 6k out and back",
      country: "Czechia",
      notes: "Bridges: Rokle.",
      distance_m: 6000,
      center_lat: 49.25,
      center_lon: 16.45,
      status: "provisional",
      polygons: [],
    },
    ...over,
  };
}

test("a built course becomes a map entry with the library's fields, marked as built", () => {
  const e = B.toMapEntry(route());
  assert.deepEqual(e, {
    id: "r-abc123",
    name: "Brněnská přehrada 6k out and back",
    country: "Czechia",
    notes: "Bridges: Rokle.",
    distance_m: 6000,
    center_lat: 49.25,
    center_lon: 16.45,
    status: B.BUILT_STATUS,
    built: true,
    own: true,
    visibility: "private",
  });
  assert.equal(B.isBuilt(e), true);
  assert.equal(B.isBuilt({ id: 42, status: "established" }), false);
});

test("built courses are added to the library list, replacing any earlier copy of them", () => {
  const library = [{ id: 1, name: "Charles", status: "established" }];
  const first = B.withBuiltCourses(library, [route()]);
  assert.deepEqual(first.map((c) => c.id), [1, "r-abc123"]);
  // Loading again (say after a save) doesn't add the course twice.
  const again = B.withBuiltCourses(first, [route({ course: { ...route().course, name: "Renamed" } })]);
  assert.deepEqual(again.map((c) => c.name), ["Charles", "Renamed"]);
  // Signing out clears them.
  assert.deepEqual(B.withBuiltCourses(again, []).map((c) => c.id), [1]);
});

test("a submitted course already in the library is shown once, as the library course", () => {
  const library = [{ id: "123", name: "Brno (library)", status: "provisional" }];
  const merged = B.withBuiltCourses(library, [route({ visibility: "submitted", libraryId: "123" })]);
  assert.deepEqual(merged.map((c) => c.id), ["123"]);
  // Until the library has it (PR still open), the built copy shows.
  assert.deepEqual(B.withBuiltCourses([], [route({ visibility: "submitted", libraryId: "123" })]).map((c) => c.id), ["r-abc123"]);
});

test("a route without a usable course or centre is left off the map", () => {
  assert.deepEqual(B.withBuiltCourses([], [{ id: "r-x", course: null }, route({ course: { ...route().course, center_lat: null } })]), []);
});

test("built courses load from the Worker, with the rower's cookie", () => {
  assert.deepEqual(B.builtCourseUrls("https://rownative.icu/api", "r-abc123"), {
    json: "https://rownative.icu/api/routes/r-abc123",
    kml: "https://rownative.icu/api/routes/r-abc123.kml",
    edit: "create.html?id=r-abc123",
  });
  assert.equal(B.builtCourseUrls("/api", "r-a b").json, "/api/routes/r-a%20b");
});

test("the map page loads built courses when signed in and gives them their own filter and legend", () => {
  const html = read("index.html");
  assert.match(html, /<script src="built-courses\.js"><\/script>\s*<script src="app\.js">/);
  assert.match(html, /id="filter-built"/);
  assert.match(html, /legend-dot built/);
  const app = read("app.js");
  assert.match(app, /\/me\/routes/, "fetches the rower's built courses");
  assert.match(app, /withBuiltCourses\(/);
  assert.match(app, /filterBuilt/);
  assert.match(app, /builtCourseUrls\(/, "detail and KML come from the Worker for built courses");
  assert.match(app, /credentials: "include"[^\n]*\)|fetch\(urls\.json, \{ credentials: "include" \}\)/);
});

test("My courses links each course to its place on the map", () => {
  assert.match(read("my-routes.js"), /index\.html#course-\$\{encodeURIComponent\(route\.id\)\}/);
});

// ── Courses other rowers listed for everyone (visibility "public", GET /api/routes) ──
const listed = (over) => ({ id: "r-pub1", name: "Listed lake", country: "GB", notes: "", distance_m: 2000, center_lat: 51.5, center_lon: -0.1, status: "built", built: true, visibility: "public", ...over });

test("courses listed for everyone join the map, after the rower's own", () => {
  const merged = B.withBuiltCourses([{ id: 1, name: "Library" }], [route()], [listed()]);
  assert.deepEqual(merged.map((c) => c.id), [1, "r-abc123", "r-pub1"]);
  assert.equal(merged[2].own, false);
  assert.equal(B.isBuilt(merged[2]), true);
});

test("the rower's own listed course shows once, as theirs", () => {
  const merged = B.withBuiltCourses([], [route({ visibility: "public" })], [listed({ id: "r-abc123" })]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].own, true);
});

test("signed out, listed courses still show; a bad row is left off", () => {
  const merged = B.withBuiltCourses([], [], [listed(), { id: "r-bad", center_lat: null }, null]);
  assert.deepEqual(merged.map((c) => c.id), ["r-pub1"]);
});

test("the map loads the public list for everyone, and labels others' courses", () => {
  const app = read("app.js");
  assert.match(app, /\$\{API_BASE\}\/routes`/, "fetches GET /api/routes");
  assert.match(app, /Built by a rower/);
  assert.match(read("index.html"), /legend-dot built-others/);
});

test("Everyone (listed on the map) is a choice when saving and in My courses", () => {
  assert.match(read("create.html"), /<option value="public">Everyone \(listed on the map\)<\/option>/);
  assert.match(read("my-routes.js"), /\["public", "Everyone \(listed on the map\)"\]/);
});

test("the privacy page says listed courses are public on the map", () => {
  assert.match(read("privacy.html"), /Everyone \(listed on the map\)/);
});
