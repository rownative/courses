// My courses (built courses) and My times.
const { test, expect, signIn, saveBuiltCourse } = require("./fixtures");

test("signed out, My courses and My times ask the rower to sign in", async ({ page }) => {
  await page.goto("/my-times.html");
  await expect(page.locator("#signed-out-msg")).toBeVisible();
  await page.goto("/my-routes.html");
  await expect(page.locator("#routes")).toContainText("to see the courses you built");
});

test("My courses lists a built course with its downloads, sharing and delete", async ({ page }) => {
  await signIn(page);
  const name = `E2E my course ${Date.now()}`;
  const id = await saveBuiltCourse(page, name);
  await page.goto("/my-routes.html");
  const row = page.locator(`tr[data-route-id="${id}"]`);
  await expect(row).toContainText(name);
  // The three downloads hold this course.
  for (const ext of ["json", "kml", "gpx"]) {
    const link = row.locator(`a[download="${id}.${ext}"]`);
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    expect(download.suggestedFilename()).toBe(`${id}.${ext}`);
    const text = require("node:fs").readFileSync(await download.path(), "utf8");
    if (ext === "json") {
      const c = JSON.parse(text);
      expect(c.name).toBe(name);
      expect(c.polygons[0].name).toBe("Start");
      expect(c.polygons[c.polygons.length - 1].name).toBe("Finish");
    } else if (ext === "kml") {
      expect(text).toContain("<kml");
      expect(text).toContain(name);
      expect(text).toMatch(/<name>Start<\/name>[\s\S]*<name>Finish<\/name>/);
    } else {
      expect(text).toContain("<gpx");
      expect(text).toContain(name);
      expect((text.match(/<trkpt /g) || []).length).toBeGreaterThan(10);
    }
  }
  await expect(row.locator("a", { hasText: "Map" })).toHaveAttribute("href", new RegExp(`index\\.html#course-${id}`));

  // Sharing: Only me -> Anyone with the link shows the link.
  await row.locator("select").selectOption("link");
  await expect(page.locator("#routes-status")).toContainText("anyone with the link can open it");
  await expect(row.locator("a.route-link")).toBeVisible();

  // Delete, after the confirmation.
  page.once("dialog", (d) => d.accept());
  await row.getByRole("button", { name: "Delete" }).click();
  await expect(page.locator("#routes-status")).toContainText(`${name} was deleted`);
  await expect(row).toHaveCount(0);
});

test("My times lists a saved time and removes it", async ({ page }) => {
  await signIn(page);
  await page.evaluate(async () => {
    await fetch("/api/courses/142/course-times", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ activityId: "mock-activity-1", timeS: 431.5, distanceM: 1500, workoutDate: "2026-12-30", workoutName: "E2E row" }) });
  });
  await page.goto("/my-times.html");
  const row = page.locator("#course-times-body tr", { hasText: "E2E row" }).first();
  await expect(row).toContainText("7:11.5");
  await expect(row.locator('a[data-id="142"]')).toBeVisible();
  page.once("dialog", (d) => d.accept());
  const before = await page.locator("#course-times-body tr", { hasText: "E2E row" }).count();
  await row.locator(".remove-btn").click();
  await expect(page.locator("#course-times-body tr", { hasText: "E2E row" })).toHaveCount(before - 1);
});
