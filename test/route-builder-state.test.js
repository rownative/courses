// Route builder page state (site/route-builder-state.js): what Clear resets, the save button,
// when downloads are allowed. Review points from courses#35.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const S = require("../site/route-builder-state.js");

const pageSource = fs.readFileSync(path.join(__dirname, "..", "site", "route-builder.js"), "utf8");

function savedState() {
  return {
    signedIn: true, editingId: "r-12345-1", mode: "finish",
    start: { lat: 1, lon: 2 }, finish: { lat: 3, lon: 4 }, vias: [{ lat: 5, lon: 6 }],
    snapNote: "on the water", course: { name: "Old" }, check: { errors: [] }, outWarnings: ["w"],
    viaMode: true, turnPoint: { lat: 1, lon: 1 }, features: { areas: [] }, grid: {}, waterBbox: {},
  };
}

test("Clear starts a new course: the saved course's id is forgotten, so the next save is a new one", () => {
  const state = savedState();
  const form = { name: { value: "Old" }, notes: { value: "Bridges: A." }, country: { value: "Czechia" } };
  S.clearBuilder(state, form);
  assert.equal(state.editingId, null);
  assert.equal(S.saveRequest(state.editingId, "/api").method, "POST");
  assert.equal(state.start, null);
  assert.equal(state.finish, null);
  assert.deepEqual(state.vias, []);
  assert.equal(state.course, null);
  assert.equal(state.check, null);
  assert.equal(state.viaMode, false);
  assert.equal(state.turnAt, null, "the chosen turn point goes too");
  // Notes and country don't carry over to the next course either.
  assert.deepEqual([form.name.value, form.notes.value, form.country.value], ["", "", ""]);
  // The loaded water and the sign-in stay.
  assert.equal(state.signedIn, true);
  assert.deepEqual(state.features, { areas: [] });
});

test("Clear drops id from the address but keeps the api and debug parameters", () => {
  assert.equal(S.addressWithoutId("?id=r-1-2&api=http%3A%2F%2Flocalhost%3A8787&debug=1"), "?api=http%3A%2F%2Flocalhost%3A8787&debug=1");
  assert.equal(S.addressWithoutId("?id=r-1-2"), "");
  assert.equal(S.addressWithoutId(""), "");
});

test("while a saved course is open the button says Update course and the save is a PUT to it", () => {
  assert.equal(S.saveLabel("r-12345-1"), "Update course");
  assert.equal(S.saveLabel(null), "Save course");
  assert.deepEqual(S.saveRequest("r-12345-1", "/api"), { method: "PUT", url: "/api/me/routes/r-12345-1" });
  assert.deepEqual(S.saveRequest(null, "/api"), { method: "POST", url: "/api/me/routes" });
});

test("a course with errors can't be downloaded", () => {
  assert.equal(S.downloadsAllowed(null, null), false);
  assert.equal(S.downloadsAllowed({}, { errors: ["The line crosses a weir"] }), false);
  assert.equal(S.downloadsAllowed({}, { errors: [] }), true);
});

test("the page wires Clear, the save label and downloads through the state helpers", () => {
  assert.match(pageSource, /els\.clear\.addEventListener\("click", \(\) => \{\s*S\.clearBuilder\(state, els\);/);
  assert.match(pageSource, /els\.save\.textContent = S\.saveLabel\(state\.editingId\)/);
  assert.match(pageSource, /function download\(kind\) \{\s*if \(!S\.downloadsAllowed\(state\.course, state\.check\)\) return;/);
});
