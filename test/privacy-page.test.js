// The privacy page covers what the route builder stores and sends (rownative/courses#35 review).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const text = fs.readFileSync(path.join(__dirname, "..", "site", "privacy.html"), "utf8").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("says built courses are stored in D1 against the athlete id, and how to delete them", () => {
  assert.match(text, /Courses you build\..*Cloudflare D1 against your intervals\.icu athlete ID/);
  assert.match(text, /Delete a course on My courses and it is removed from D1/);
});

test("says link courses are readable without signing in", () => {
  assert.match(text, /Anyone with the link.*without signing in/);
});

test("names the Overpass servers the browser sends the map area to", () => {
  assert.match(text, /map area around the points you chose to an Overpass server \( overpass-api\.de , with overpass\.kumi\.systems as a fallback\)/);
});

test("names the map tile providers, including Esri satellite and OpenSeaMap sea marks", () => {
  assert.match(text, /Map tiles .*OpenStreetMap.*Esri.*server\.arcgisonline\.com.*OpenSeaMap.*tiles\.openseamap\.org/);
});

test("names unpkg, which serves the map library", () => {
  assert.match(text, /Leaflet map library from unpkg\.com/);
});

test("says other sites can show public leaderboard data, without any sign-in crossing over (rownative/worker#9)", () => {
  assert.match(text, /Other websites and apps can show public challenge data.*challenges, leaderboard results.*opted-in course paths.*in their visitors' browsers/);
  assert.match(text, /no cookie or sign-in from rownative\.icu is shared with them/);
});
