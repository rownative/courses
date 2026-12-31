// The map's course panel is redrawn when sign-in changes after it was drawn (courses#61).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const P = require("../site/course-panel.js");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", "site", f), "utf8");

test("a panel drawn signed out needs redrawing once the rower is known to be signed in (#61)", () => {
  const drawnSignedOut = P.panelAuthKey(false, false);
  assert.equal(P.panelNeedsRedraw(drawnSignedOut, true, false), true, "signed in");
  assert.equal(P.panelNeedsRedraw(drawnSignedOut, true, true), true, "signed in as an organiser");
  assert.equal(P.panelNeedsRedraw(P.panelAuthKey(true, false), true, true), true, "organiser status arrives");
  assert.equal(P.panelNeedsRedraw(P.panelAuthKey(true, true), true, true), false, "already drawn that way");
  assert.equal(P.panelNeedsRedraw(drawnSignedOut, false, false), false, "still signed out");
  assert.equal(P.panelNeedsRedraw(undefined, true, true), false, "not drawn yet: it draws with the current state");
});

test("the map records how each panel was drawn and redraws it after sign-in (#61)", () => {
  const app = read("app.js");
  assert.match(app, /const Panel = window\.RownativeCoursePanel/);
  assert.match(app, /detailContent\.dataset\.auth = Panel\.panelAuthKey\(isSignedIn, isOrganizer\)/, "renderDetail records it");
  const refresh = app.slice(app.indexOf("function refreshOpenCourseDetail"), app.indexOf("function refreshOpenCourseDetail") + 600);
  assert.match(refresh, /Panel\.panelNeedsRedraw\(detailContent\.dataset\.auth, isSignedIn, isOrganizer\)[\s\S]*showDetail\(selectedId\)/);
  assert.match(read("index.html"), /<script src="course-panel\.js"><\/script>[\s\S]*<script src="app\.js"><\/script>/);
});
