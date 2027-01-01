// The route builder (create.html), on recorded OpenStreetMap water.
const fs = require("node:fs");
const { test, expect, G, BRNO_START, signIn, openBuilder, clickMap, traced, builtCourse } = require("./fixtures");

const errors = (page) => page.locator("#errors");

test("signed out, the builder traces a course but asks to sign in before saving", async ({ page, network }) => {
  await openBuilder(page, network, "brno-reservoir.json", "finish");
  await expect(page.locator("#signin-prompt")).toBeVisible();
  await clickMap(page, BRNO_START);
  await clickMap(page, { lat: 49.246512, lon: 16.497555 });
  await traced(page);
  await expect(errors(page)).toHaveText("");
  await expect(page.locator("#sum-length")).toContainText(/traced/);
  await expect(page.locator("#sum-gates")).toContainText(/Start, \d+ gates, Finish/);
  await page.fill("#course-name", "Signed out");
  await expect(page.locator("#save-btn")).toBeDisabled();
});

test("start and finish: a signed-in rower saves the course, and it is listed in My courses", async ({ page, network }) => {
  await signIn(page);
  await openBuilder(page, network, "brno-reservoir.json", "finish");
  await clickMap(page, BRNO_START);
  await clickMap(page, { lat: 49.243949, lon: 16.501519 });
  await traced(page);
  await expect(errors(page)).toHaveText("");
  const c = await builtCourse(page);
  expect(c.polygons[0].name).toBe("Start");
  expect(c.polygons[c.polygons.length - 1].name).toBe("Finish");
  const name = `E2E start and finish ${Date.now()}`;
  await page.fill("#course-name", name);
  await page.click("#save-btn");
  await expect(page.locator("#save-result")).toBeVisible();
  await page.goto("/my-routes.html");
  await expect(page.locator("#routes")).toContainText(name);
});

test("the JSON, KML and GPX downloads hold the course", async ({ page, network }) => {
  await openBuilder(page, network, "brno-reservoir.json", "finish");
  await clickMap(page, BRNO_START);
  await clickMap(page, { lat: 49.246512, lon: 16.497555 });
  await traced(page);
  await page.fill("#course-name", "Download check");
  const built = await builtCourse(page);
  const fetchDownload = async (kind) => {
    const [download] = await Promise.all([page.waitForEvent("download"), page.click(`[data-download="${kind}"]`)]);
    return { name: download.suggestedFilename(), text: fs.readFileSync(await download.path(), "utf8") };
  };

  const json = await fetchDownload("json");
  expect(json.name).toMatch(/\.json$/);
  const course = JSON.parse(json.text);
  expect(course.name).toBe("Download check");
  expect(course.polygons.map((p) => p.name)).toEqual(built.polygons.map((p) => p.name));
  expect(course.path).toHaveLength(built.path.length);

  // KML: one polygon placemark per gate, in order, each a closed ring of its corners, then the path.
  const kml = await fetchDownload("kml");
  expect(kml.name).toMatch(/\.kml$/);
  expect(kml.text).toContain("<kml");
  expect(kml.text).toContain("Download check");
  const placemarks = [...kml.text.matchAll(/<Placemark>[\s\S]*?<name>([^<]*)<\/name>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g)];
  expect(placemarks.map((m) => m[1].trim())).toEqual([...course.polygons.map((p) => p.name), "Path"]);
  const line = placemarks[placemarks.length - 1][2].trim().split(/\s+/);
  expect(line).toHaveLength(course.path.length);
  const ring = placemarks[0][2].trim().split(/\s+/).map((t) => t.split(",").map(Number));
  expect(ring[0]).toEqual(ring[ring.length - 1]);
  // The same corners as the JSON's Start gate (KML may wind the other way round).
  const key = (lat, lon) => `${lat.toFixed(6)},${lon.toFixed(6)}`;
  expect(new Set(ring.slice(0, -1).map(([lon, lat]) => key(lat, lon)))).toEqual(new Set(course.polygons[0].points.map((q) => key(q.lat, q.lon))));

  // GPX: the centre line as track points, start to finish.
  const gpx = await fetchDownload("gpx");
  expect(gpx.name).toMatch(/\.gpx$/);
  expect(gpx.text).toContain("<gpx");
  const pts = [...gpx.text.matchAll(/<(?:trkpt|rtept)[^>]*lat="([-\d.]+)"[^>]*lon="([-\d.]+)"/g)].map((m) => ({ lat: +m[1], lon: +m[2] }));
  expect(pts.length).toBeGreaterThan(10);
  expect(G.distLL(pts[0], course.path[0])).toBeLessThan(1);
  expect(G.distLL(pts[pts.length - 1], course.path[course.path.length - 1])).toBeLessThan(1);
});

test("water narrower than 8 m is refused, and the message says where", async ({ page, network }) => {
  // Two stretches of water joined by a 6 m neck, as Overpass would return them.
  const LAT0 = 52.0, M_LAT = 1 / 111320, M_LON = 1 / (111320 * Math.cos((LAT0 * Math.PI) / 180));
  const ll = (x, y) => ({ lat: LAT0 + y * M_LAT, lon: x * M_LON });
  const box = (x0, x1, h) => [ll(x0, -h), ll(x1, -h), ll(x1, h), ll(x0, h), ll(x0, -h)];
  const reply = {
    elements: [box(0, 1990, 30), box(1990, 2010, 3), box(2010, 4100, 30)].map((geometry, i) => ({
      type: "way", id: 10 + i, tags: { natural: "water", name: "Narrow Water" }, geometry,
    })),
  };
  await openBuilder(page, network, reply, "finish");
  await clickMap(page, ll(1000, 0), 17);
  await clickMap(page, ll(3000, 0), 17);
  await traced(page);
  await expect(errors(page)).toContainText(/only about \d+ m wide at Narrow Water/);
  await expect(page.locator("#save-btn")).toBeDisabled();
});

test("start and length: 1 km upstream on the Charles River lands within 1 %", async ({ page, network }) => {
  await openBuilder(page, network, "charles-river.json", "length");
  await page.selectOption("#length-preset", "1000");
  await page.selectOption("#direction", "upstream");
  await clickMap(page, { lat: 42.3528, lon: -71.1078 });
  await traced(page);
  await expect(errors(page)).toHaveText("");
  await expect(page.locator("#flow-hint")).toContainText("Downstream here follows");
  const len = G.pathLengthM((await builtCourse(page)).path);
  expect(Math.abs(len - 1000)).toBeLessThanOrEqual(10);
});

test("out and back: 2 km on Lake Quinsigamond rounds a turn and comes back", async ({ page, network }) => {
  await openBuilder(page, network, "lake-quinsigamond.json", "oab");
  await page.selectOption("#length-preset", "2000");
  await page.selectOption("#direction", "N");
  await clickMap(page, { lat: 42.262, lon: -71.752 });
  await traced(page);
  await expect(errors(page)).toHaveText("");
  const c = await builtCourse(page);
  expect(c.polygons.some((p) => p.name === "Turn")).toBe(true);
  expect(Math.abs(G.pathLengthM(c.path) - 2000)).toBeLessThanOrEqual(20);
});

test("out and back round a turn point the rower clicks", async ({ page, network }) => {
  await openBuilder(page, network, "brno-reservoir.json", "turn");
  await clickMap(page, BRNO_START);
  await expect(page.locator("#step-hint")).toContainText("turn point");
  await clickMap(page, { lat: 49.248411, lon: 16.494619 });
  await traced(page);
  await expect(errors(page)).toHaveText("");
  expect((await builtCourse(page)).polygons.some((p) => p.name === "Turn")).toBe(true);
});

test("a via-point: the line goes through it", async ({ page, network }) => {
  await openBuilder(page, network, "brno-reservoir.json", "finish");
  await clickMap(page, BRNO_START);
  await clickMap(page, { lat: 49.238721, lon: 16.508859 });
  await traced(page);
  await page.click("#via-btn");
  await expect(page.locator("#via-btn")).toHaveAttribute("aria-pressed", "true");
  const via = { lat: 49.245789, lon: 16.500238 };
  await clickMap(page, via);
  await traced(page);
  await expect(errors(page)).toHaveText("");
  expect(G.pathMinDistanceM((await builtCourse(page)).path, via.lat, via.lon)).toBeLessThan(15);
});

test("a weir in the way is refused and named", async ({ page, network }) => {
  await openBuilder(page, network, "heerenveen-canal.json", "finish");
  await clickMap(page, { lat: 53.0405, lon: 5.87395 });
  await clickMap(page, { lat: 53.0435, lon: 5.87348 });
  await traced(page);
  await expect(errors(page)).toContainText(/cross a weir at Binnenkanaal/);
  await expect(page.locator("#save-btn")).toBeDisabled();
});

test("locks on the line are one warning", async ({ page, network }) => {
  await openBuilder(page, network, "forth-clyde-locks.json", "finish");
  await clickMap(page, { lat: 55.90382, lon: -4.35191 });
  await clickMap(page, { lat: 55.90441, lon: -4.33885 });
  await traced(page);
  await expect(page.locator("#warnings li", { hasText: /lock through/ })).toHaveCount(1);
});

test("Clear starts again", async ({ page, network }) => {
  await openBuilder(page, network, "brno-reservoir.json", "finish");
  await clickMap(page, BRNO_START);
  await clickMap(page, { lat: 49.246512, lon: 16.497555 });
  await traced(page);
  await page.click("#clear-btn");
  await expect(page.locator("#review")).toBeHidden();
  await expect(page.locator("#step-hint")).toContainText("place the start");
});
