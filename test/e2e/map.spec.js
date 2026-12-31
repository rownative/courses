// The course map: pins, search, filters, a course's panel, deep links and the layer switcher.
const { test, expect } = require("./fixtures");

const pins = (page) => page.locator("#map .leaflet-overlay-pane .leaflet-interactive");

test("the map loads the library as pins", async ({ page }) => {
  await page.goto("/index.html");
  await expect.poll(() => pins(page).count()).toBeGreaterThan(100);
  await expect(page.locator("#load-error-banner")).toBeHidden();
});

test("search narrows the pins to matching courses", async ({ page }) => {
  await page.goto("/index.html");
  await expect.poll(() => pins(page).count()).toBeGreaterThan(100);
  const all = await pins(page).count();
  await page.fill("#search", "Charles River");
  await expect.poll(() => pins(page).count()).toBeLessThan(all);
  expect(await pins(page).count()).toBeGreaterThan(0);
  await page.fill("#search", "no course is called this");
  await expect.poll(() => pins(page).count()).toBe(0);
});

test("the status filters hide provisional or established courses", async ({ page }) => {
  await page.goto("/index.html");
  await expect.poll(() => pins(page).count()).toBeGreaterThan(100);
  const all = await pins(page).count();
  await page.uncheck("#filter-established");
  await expect.poll(() => pins(page).count()).toBeLessThan(all);
  await page.check("#filter-established");
  await expect.poll(() => pins(page).count()).toBe(all);
});

test("clicking a pin opens the course's panel with its details and KML", async ({ page }) => {
  await page.goto("/index.html");
  await page.fill("#search", "DeWolfe to Soldiers Field Rev F");
  // One course left: its pin (a marker can draw more than one shape).
  await expect.poll(() => pins(page).count()).toBeLessThanOrEqual(2);
  await pins(page).last().dispatchEvent("click");
  const panel = page.locator("#detail-content");
  await expect(panel.locator("h2")).toContainText("DeWolfe to Soldiers Field");
  await expect(panel).toContainText("Distance:");
  await expect(panel.locator("a", { hasText: "Download KML" })).toBeVisible();
  await page.click("#close-detail");
  await expect(page.locator("#detail-panel")).toBeHidden();
});

test("a link to #course-<id> opens that course", async ({ page }) => {
  await page.goto("/index.html#course-142");
  await expect(page.locator("#detail-content h2")).toHaveText(/DeWolfe to Soldiers Field/);
  await expect(page.locator("#detail-content code").first()).toHaveText("142");
});

test("a signed-out visitor is offered sign-in, not Like or Calculate my time", async ({ page }) => {
  await page.goto("/index.html#course-142");
  await expect(page.locator("#detail-content h2")).toBeVisible();
  await expect(page.locator("#detail-content")).not.toContainText("Calculate my time");
  await expect(page.locator("#detail-content .like-btn")).toHaveCount(0);
});

test("signed in, a course from the map offers Like and Calculate my time", async ({ page }) => {
  const { signIn } = require("./fixtures");
  await signIn(page);
  await page.goto("/index.html");
  await expect(page.locator("#my-times-link")).toBeVisible();
  await page.evaluate(() => { location.hash = "#course-142"; });
  await expect(page.locator("#detail-content .like-btn")).toBeVisible();
  await expect(page.locator("#detail-content")).toContainText("Calculate my time");
});

test("the layer switcher swaps to satellite, adds sea marks and turns on high contrast", async ({ page, network }) => {
  await page.goto("/index.html");
  await expect.poll(() => network.tiles.osm).toBeGreaterThan(0);
  // Sea marks start at zoom 9: zoom in until the switcher offers them.
  const seaMarks = page.getByLabel(/Sea marks/);
  for (let i = 0; i < 12 && (await seaMarks.isDisabled()); i++) {
    await page.click(".leaflet-control-zoom-in");
    await page.waitForTimeout(300);
  }
  await page.locator(".leaflet-control-layers").hover();
  await page.getByLabel("Satellite").check();
  await expect.poll(() => network.tiles.satellite).toBeGreaterThan(0);
  await seaMarks.check();
  await expect.poll(() => network.tiles.seamarks).toBeGreaterThan(0);
  const contrast = page.getByLabel("High contrast mode for course polygons");
  await contrast.check();
  await expect(contrast).toBeChecked();
});
