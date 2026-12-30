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

test("Create challenge is offered on library courses only, since challenges refuse built ones (#45)", () => {
  assert.equal(B.canCreateChallenge({ id: "142", status: "established" }, true), true);
  assert.equal(B.canCreateChallenge(B.toMapEntry(route({})), true), false, "a built course");
  assert.equal(B.canCreateChallenge({ id: "142", status: "established" }, false), false, "not an organiser");
  assert.match(read("app.js"), /canCreateChallenge\(meta, isOrganizer\)/, "the map's course panel asks it");
});
