// Behaviour that open pull requests add. Each spec is test.fixme on develop until its PR merges;
// then delete its pending() wrapper so it runs like the others. E2E_PENDING=1 runs them all, to
// check a branch with those PRs merged.
const { test, expect, G, BRNO_START, signIn, openBuilder, clickMap, traced, builtCourse, saveBuiltCourse, sharpestTurnDeg, pending } = require("./fixtures");

const errors = (page) => page.locator("#errors");

// Enable when #50 merges (courses#45).
pending()("#45 Create challenge is offered on a library course and hidden on a built one", async ({ page }) => {
  await signIn(page, true);
  const id = await saveBuiltCourse(page, "E2E built for challenges");
  await page.goto("/index.html");
  await expect(page.locator("#legend-built")).toBeVisible();
  await page.evaluate(() => { location.hash = "#course-142"; });
  await expect(page.locator("#detail-content")).toContainText(/Create challenge/i);
  await page.evaluate((cid) => { location.hash = `#course-${cid}`; }, id);
  await expect(page.locator("#detail-content")).toContainText("E2E built for challenges");
  await expect(page.locator("#detail-content")).not.toContainText(/Create challenge/i);
});

// Enable when #51 merges (courses#44).
pending()("#44 My times links a built course's time to its place on the map", async ({ page }) => {
  await signIn(page);
  const id = await saveBuiltCourse(page, "E2E built for times");
  await page.evaluate(async (cid) => {
    await fetch(`/api/courses/${cid}/course-times`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ activityId: "mock-activity-1", timeS: 420, distanceM: 1500, workoutDate: "2026-12-30", workoutName: "E2E built row" }) });
  }, id);
  await page.goto("/my-times.html");
  const link = page.locator(`a[data-id="${id}"]`).first();
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`index\\.html#course-${id}$`));
  await expect(page.locator("#detail-content")).toContainText("E2E built for times");
});

// Enable when #52 merges (courses#47).
pending()("#47 a course whose Finish overlapped the last gate is accepted", async ({ page, network }) => {
  await signIn(page);
  await openBuilder(page, network, "brno-reservoir.json", "finish");
  // One of the Brno positions in the issue, clicked precisely: the Finish used to land on the last gate.
  await clickMap(page, BRNO_START, 18);
  await clickMap(page, { lat: 49.243949, lon: 16.501519 }, 18);
  await traced(page);
  await page.click("#via-btn");
  await clickMap(page, { lat: 49.247427, lon: 16.495162 }, 18);
  await traced(page);
  await expect(errors(page)).toHaveText("");
  const c = await builtCourse(page);
  expect(c.polygons[c.polygons.length - 1].name).toBe("Finish");
  await page.fill("#course-name", "E2E overlap finish");
  await expect(page.locator("#save-btn")).toBeEnabled();
});

// Enable when #53 merges (courses#41).
pending()("#41 a turn point more than 10 m from the water is refused with the message", async ({ page, network }) => {
  await openBuilder(page, network, "brno-reservoir.json", "turn");
  await clickMap(page, BRNO_START);
  await clickMap(page, { lat: 49.248411 + 200 / 111320, lon: 16.494619 });
  await traced(page);
  await expect(errors(page)).toContainText(/turn point is \d+ m from rowable water/);
  await expect(errors(page)).toContainText(/within 10 m/);
  await clickMap(page, { lat: 49.248411 + 150 / 111320, lon: 16.494619 });
  await traced(page);
  await expect(errors(page)).toHaveText("");
});

// Enable when #54 and #56 merge (courses#48).
pending()("#48 no hook at a via-point near a bank or at the finish", async ({ page, network }) => {
  await openBuilder(page, network, "brno-reservoir.json", "finish");
  await clickMap(page, BRNO_START);
  await clickMap(page, { lat: 49.246512, lon: 16.497555 });
  await traced(page);
  await page.click("#via-btn");
  await clickMap(page, { lat: 49.248756, lon: 16.493109 });
  await traced(page);
  await expect(errors(page)).toHaveText("");
  const c = await builtCourse(page);
  const turn = sharpestTurnDeg(c.path);
  expect(turn, `sharpest turn ${turn.toFixed(0)} degrees`).toBeLessThan(60);
  expect(G.pathMinDistanceM(c.path, 49.248756, 16.493109)).toBeLessThanOrEqual(12);
});

// Enable when #57 merges (courses#39).
pending()("#39 an out-and-back passes through the via-point clicked", async ({ page, network }) => {
  await openBuilder(page, network, "brno-reservoir.json", "turn");
  await clickMap(page, BRNO_START);
  await clickMap(page, { lat: 49.248411, lon: 16.494619 });
  await traced(page);
  await page.click("#via-btn");
  const via = { lat: 49.249301, lon: 16.493087 };
  await clickMap(page, via);
  await traced(page);
  await expect(errors(page)).toHaveText("");
  const miss = G.pathMinDistanceM((await builtCourse(page)).path, via.lat, via.lon);
  expect(miss, `missed by ${miss.toFixed(0)} m`).toBeLessThanOrEqual(10);
});

// Enable when #58 merges (courses#37).
pending()("#37 Keep left puts the outbound lane on the other side", async ({ page, network }) => {
  await openBuilder(page, network, "brno-reservoir.json", "oab");
  await expect(page.locator("#keep-controls")).toBeVisible();
  await page.selectOption("#length-preset", "2000");
  await clickMap(page, BRNO_START);
  await traced(page);
  // Side of the Start gate from the centre line's start, looking along its first few metres:
  // + is left of the direction of travel.
  const side = async () => {
    const c = await builtCourse(page);
    const s = await page.evaluate(() => window.rownativeRouteBuilder.state.start);
    const g = c.polygons[0].points, t = c.path[3];
    const cx = g.reduce((a, q) => a + q.lon, 0) / g.length, cy = g.reduce((a, q) => a + q.lat, 0) / g.length;
    return Math.sign((t.lon - s.lon) * (cy - s.lat) - (t.lat - s.lat) * (cx - s.lon));
  };
  await expect(errors(page)).toHaveText("");
  expect(await side()).toBe(-1);
  await page.selectOption("#keep-side", "left");
  await traced(page);
  await expect(errors(page)).toHaveText("");
  expect(await side()).toBe(1);
  await page.check('input[name="mode"][value="finish"]');
  await expect(page.locator("#keep-controls")).toBeHidden();
});

// Enable when #59 merges (courses#43).
pending()("#43 upstream/downstream are offered on a river and greyed out on a canal", async ({ page, network }) => {
  await openBuilder(page, network, "charles-river.json", "length");
  await page.selectOption("#length-preset", "1000");
  await clickMap(page, { lat: 42.3528, lon: -71.1078 });
  await traced(page);
  await expect(page.locator('#direction option[value="upstream"]')).toBeEnabled();
  await openBuilder(page, network, "heerenveen-canal.json", "length");
  await page.selectOption("#length-preset", "1000");
  await page.selectOption("#direction", "upstream");
  await clickMap(page, { lat: 52.98, lon: 5.8874 });
  await traced(page);
  await expect(page.locator('#direction option[value="upstream"]')).toBeDisabled();
  await expect(page.locator('#direction option[value="downstream"]')).toBeDisabled();
  await expect(page.locator("#direction")).not.toHaveValue(/stream/);
  await expect(page.locator("#flow-hint")).toContainText(/canal/i);
});

// Enable when #60 merges (courses#46).
pending()("#46 the review says to check local traffic rules and links to KML upload", async ({ page, network }) => {
  await openBuilder(page, network, "brno-reservoir.json", "finish");
  await clickMap(page, BRNO_START);
  await clickMap(page, { lat: 49.246512, lon: 16.497555 });
  await traced(page);
  const note = page.locator("#traffic-rules");
  await expect(note).toBeVisible();
  await expect(note).toContainText(/local traffic rules/i);
  await expect(note.locator('a[href="submit.html"]')).toBeVisible();
});

// Enable when #62 merges (courses#61).
pending()("#61 a course link opened before the sign-in check answers shows the signed-in panel", async ({ page }) => {
  await signIn(page, true);
  await saveBuiltCourse(page, "E2E built before deep link");
  await page.goto("/index.html#course-142");
  await expect(page.locator("#detail-content .like-btn")).toBeVisible();
  await expect(page.locator("#detail-content")).toContainText("Calculate my time");
  await expect(page.locator("#detail-content")).toContainText(/Create challenge/i);
});
