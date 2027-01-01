// Shared set-up for the end-to-end specs (courses#55).
//
// No live network: every request that leaves localhost is answered here.
// - Leaflet from unpkg -> node_modules/leaflet (the same 1.9.4 the pages load).
// - Map tiles (OpenStreetMap, satellite, sea marks) -> a blank PNG, counted per layer.
// - Overpass -> a recorded reply from test/fixtures/osm/ (choose it with useOverpass).
// - Course files from raw.githubusercontent.com -> the local courses/ folder.
// Anything else is refused and fails the test that asked for it.
const base = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const LEAFLET = path.join(ROOT, "node_modules", "leaflet", "dist");
const BLANK_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const TILE_HOSTS = { "tile.openstreetmap.org": "osm", "server.arcgisonline.com": "satellite", "tiles.openseamap.org": "seamarks" };

const G = require(path.join(ROOT, "site", "route-geometry.js"));
const fixtureText = (file) => fs.readFileSync(path.join(ROOT, "test", "fixtures", "osm", file), "utf8");
const BRNO_START = { lat: 49.2496457, lon: 16.4883719 };

const test = base.test.extend({
  network: [
    async ({ context }, use) => {
      const state = { overpass: null, tiles: { osm: 0, satellite: 0, seamarks: 0 }, refused: [] };
      await context.route(/^https?:\/\//, async (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return route.continue();
        if (url.hostname === "unpkg.com" && url.pathname.startsWith("/leaflet@1.9.4/dist/")) {
          const file = path.join(LEAFLET, url.pathname.slice("/leaflet@1.9.4/dist/".length));
          if (fs.existsSync(file)) return route.fulfill({ path: file });
        }
        const tileHost = Object.keys(TILE_HOSTS).find((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
        if (tileHost) {
          state.tiles[TILE_HOSTS[tileHost]]++;
          return route.fulfill({ status: 200, contentType: "image/png", body: BLANK_PNG });
        }
        if (/overpass/.test(url.hostname) && state.overpass) {
          const body = typeof state.overpass === "string" ? fixtureText(state.overpass) : JSON.stringify(state.overpass);
          return route.fulfill({ status: 200, contentType: "application/json", body });
        }
        const raw = /^\/rownative\/courses\/[^/]+\/courses\/([\w-]+\.json)$/.exec(url.pathname);
        if (url.hostname === "raw.githubusercontent.com" && raw) {
          const file = path.join(ROOT, "courses", raw[1]);
          if (fs.existsSync(file)) return route.fulfill({ path: file });
        }
        state.refused.push(url.href);
        return route.abort("blockedbyclient");
      });
      await use(state);
      base.expect(state.refused, "requests that would have left localhost").toEqual([]);
    },
    { auto: true },
  ],
});

/** Answer Overpass for the rest of the test: a recorded fixture's file name, or an Overpass reply object. */
function useOverpass(network, file) {
  network.overpass = file;
}

/** Sign in through serve_dev's mock OAuth (an organiser if asked). */
async function signIn(page, organiser) {
  await page.goto(`/oauth/authorize${organiser ? "?mock_organizer=1" : ""}`);
}

/** Open the route builder with a mode chosen and a fixture (file name or reply object) for the water. */
async function openBuilder(page, network, file, mode) {
  useOverpass(network, file);
  await page.goto("/create.html");
  await page.evaluate(() => localStorage.clear());
  await page.waitForFunction(() => window.rownativeRouteBuilder && window.rownativeRouteBuilder.map);
  if (mode) await page.check(`input[name="mode"][value="${mode}"]`);
}

/** Click the builder's map at a lat/lon, as a rower would (zoom 18 puts a click within a metre). */
async function clickMap(page, p, zoom = 15) {
  await page.evaluate(([q, z]) => window.rownativeRouteBuilder.map.setView([q.lat, q.lon], z, { animate: false }), [p, zoom]);
  const xy = await page.evaluate((q) => {
    const m = window.rownativeRouteBuilder.map, pt = m.latLngToContainerPoint([q.lat, q.lon]), r = m.getContainer().getBoundingClientRect();
    return { x: r.left + pt.x, y: r.top + pt.y };
  }, p);
  await page.mouse.click(xy.x, xy.y);
}

/** Wait until the builder has traced (or refused) and shows its review. */
async function traced(page) {
  await page.waitForFunction(() => {
    const st = document.getElementById("status").textContent;
    return !/Tracing|Loading|Fetching/i.test(st) && !document.getElementById("review").classList.contains("hidden");
  }, null, { timeout: 45000 });
}

const builtCourse = (page) => page.evaluate(() => window.rownativeRouteBuilder.state.course);

/** A built course from the Brno fixture, saved for the signed-in mock rower. Returns its id. */
async function saveBuiltCourse(page, name) {
  const f = G.parseOverpass(JSON.parse(fixtureText("brno-reservoir.json")));
  const plan = G.planCourse(f, { mode: "finish", start: BRNO_START, finish: { lat: 49.246512, lon: 16.497555 }, vias: [] }, { id: "r-e2e", name, country: "Czechia" });
  const res = await page.evaluate(async (c) => {
    const r = await fetch("/api/me/routes", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ course: c, visibility: "private" }) });
    return r.json();
  }, plan.course);
  return res.route ? res.route.id : res.id;
}

/** The sharpest change of heading along a path, in degrees, over about 15 m either side. */
function sharpestTurnDeg(p) {
  const c = [0];
  for (let i = 1; i < p.length; i++) c.push(c[i - 1] + G.distLL(p[i - 1], p[i]));
  const k = Math.cos((p[0].lat * Math.PI) / 180), xy = (q) => [q.lon * 111320 * k, q.lat * 111320];
  let w = 0, a = 0, b = 0;
  for (let i = 0; i < p.length; i++) {
    while (c[i] - c[a] > 15) a++;
    while (b < p.length - 1 && c[b] - c[i] < 15) b++;
    if (c[i] - c[a] < 10 || c[b] - c[i] < 10) continue;
    const A = xy(p[a]), B = xy(p[i]), C = xy(p[b]);
    const u = [B[0] - A[0], B[1] - A[1]], v = [C[0] - B[0], C[1] - B[1]];
    w = Math.max(w, (Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / Math.hypot(...u) / Math.hypot(...v)))) * 180) / Math.PI);
  }
  return w;
}

/**
 * Specs for behaviour in open pull requests run only once that PR has merged: pending(pr) gives
 * test.fixme until then. E2E_PENDING=1 runs them anyway, to check a branch with the PRs merged.
 */
const pending = () => (process.env.E2E_PENDING ? test : test.fixme);

module.exports = { test, expect: base.expect, G, BRNO_START, useOverpass, signIn, openBuilder, clickMap, traced, builtCourse, saveBuiltCourse, sharpestTurnDeg, pending };
