// Map layers shared by the course map and the route builder (courses#35 review: sea marks,
// high contrast and satellite on the Create map too).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", "site", f), "utf8");

test("one module builds the base maps, sea marks and the high contrast switch", () => {
  const js = read("map-layers.js");
  assert.match(js, /tile\.openstreetmap\.org/);
  assert.match(js, /World_Imagery/, "satellite");
  assert.match(js, /tiles\.openseamap\.org\/seamark/, "sea marks");
  assert.match(js, /High contrast/);
  // The same saved choices as before, so a choice on one page carries to the other.
  for (const key of ["rownative-map-base", "rownative-map-seamarks", "rownative-high-contrast"]) assert.match(js, new RegExp(key));
});

test("the Create map and the course map both use it", () => {
  assert.match(read("create.html"), /<script src="map-layers\.js"><\/script>[\s\S]*<script src="route-builder\.js">/);
  assert.match(read("index.html"), /<script src="map-layers\.js"><\/script>[\s\S]*<script src="app\.js">/);
  assert.match(read("route-builder.js"), /RownativeMapLayers\.add\(map/);
  assert.match(read("app.js"), /RownativeMapLayers\.add\(map/);
  // Neither page builds the base maps or sea marks itself any more (the small session-check
  // map in app.js keeps its plain OpenStreetMap layer).
  for (const f of ["route-builder.js", "app.js"]) assert.doesNotMatch(read(f), /openseamap|World_Imagery/, f);
  assert.doesNotMatch(read("route-builder.js"), /L\.tileLayer\(/);
});

test("high contrast restyles the builder's gates and line", () => {
  assert.match(read("route-builder.js"), /highContrast/);
});
