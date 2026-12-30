// Timing built courses on the site (site/course-timing.js): rownative/courses#35 review.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const T = require("../site/course-timing.js");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "site", f), "utf8");

test("reads a built course's id from its id or its shared link", () => {
  assert.equal(T.routeIdFromInput("r-abc123"), "r-abc123");
  assert.equal(T.routeIdFromInput(" https://rownative.icu/api/routes/r-abc123 "), "r-abc123");
  assert.equal(T.routeIdFromInput("https://rownative.icu/api/routes/r-abc123.kml"), "r-abc123");
  assert.equal(T.routeIdFromInput("https://example.com/whatever"), null);
  assert.equal(T.routeIdFromInput("66"), null);
});

test("formats times as m:ss.s and builds the timing URLs for any course id", () => {
  assert.equal(T.formatTime(125.04), "2:05.0");
  assert.equal(T.formatTime(61.25), "1:01.3");
  assert.deepEqual(T.timingUrls("/api", "r-abc"), { calculate: "/api/courses/r-abc/calculate-time", save: "/api/courses/r-abc/course-times" });
});

test("My times names built courses, and says when a time predates a change or the course is gone", () => {
  assert.deepEqual(T.timeCourseLabel({ course_id: "r-1", courseName: "Brno 6k out and back", courseChanged: false }, {}), { text: "Brno 6k out and back", note: "" });
  assert.match(T.timeCourseLabel({ course_id: "r-1", courseName: "Brno", courseChanged: true }, {}).note, /earlier version/);
  assert.match(T.timeCourseLabel({ course_id: "r-1", courseDeleted: true }, {}).text, /deleted/);
  assert.equal(T.timeCourseLabel({ course_id: "66" }, { 66: "Charles" }).text, "Charles (66)");
  assert.equal(T.timeCourseLabel({ course_id: "67" }, {}).text, "Course 67");
});

test("My courses offers Calculate my time and the CrewNerd choice; My times uses the labels", () => {
  const routes = read("my-routes.js");
  assert.match(routes, /text: "Calculate my time"/);
  assert.match(routes, /inCrewnerd/);
  assert.match(routes, /T\.timingUrls\(/);
  assert.match(read("my-times.html"), /CourseTiming\.timeCourseLabel\(/);
});
