// The other pages: privacy, about, Submit (a KML upload) and the Rowsandall import (a ZIP upload).
const fs = require("node:fs");
const path = require("node:path");
const { test, expect, signIn } = require("./fixtures");

const ROOT = path.join(__dirname, "..", "..");

test("the privacy page says what is stored", async ({ page }) => {
  await page.goto("/privacy.html");
  await expect(page.getByRole("heading", { name: "What we store" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Authentication" })).toBeVisible();
});

test("the about page explains the project", async ({ page }) => {
  await page.goto("/about.html");
  await expect(page.getByRole("heading", { name: "Open source" })).toBeVisible();
});

test("Submit uploads a KML and links to the pull request it opened", async ({ page }) => {
  await signIn(page);
  await page.goto("/submit.html");
  await expect(page.getByRole("heading", { name: "Submit a course" })).toBeVisible();
  const kml = path.join(ROOT, "kml", "142.kml");
  await page.setInputFiles("#submit-form #file", kml);
  await page.fill("#name", "E2E submitted course");
  // The mock parses the uploaded KML (see the next spec), so a result means the file arrived.
  await page.click("#submit-btn");
  const result = page.locator("#result");
  await expect(result).toContainText("Course submitted.");
  await expect(result.locator("a", { hasText: "View pull request" })).toHaveAttribute("href", /\/pull\/\d+$/);
});

test("Submit shows the error for a file that isn't KML", async ({ page }, info) => {
  await signIn(page);
  await page.goto("/submit.html");
  const bad = info.outputPath("not-kml.kml");
  fs.writeFileSync(bad, "this is not a course");
  await page.setInputFiles("#submit-form #file", bad);
  await page.click("#submit-btn");
  await expect(page.locator("#result.error")).toContainText("Error: The file is not valid KML");
});

test("Import uploads a Rowsandall ZIP and reports what it restored", async ({ page }) => {
  await signIn(page);
  await page.goto("/import.html");
  await expect(page.getByRole("heading", { name: "Import from Rowsandall" })).toBeVisible();
  // export.zip: owned 142 (in the library) and 90001 (not, with its KML); liked 1 and 142.
  await page.setInputFiles("#import-form #file", path.join(ROOT, "test", "fixtures", "rowsandall", "export.zip"));
  // These counts come from the ZIP's manifest, read by the mock as the Worker reads it.
  await page.click("#submit-btn");
  const result = page.locator("#result");
  await expect(result).toContainText("Import complete.");
  await expect(result).toContainText("1 already in library");
  await expect(result).toContainText("1 pull request(s) opened");
  await expect(result).toContainText("2 liked courses restored");
  await expect(result.locator('a[href*="/pull/"]')).toHaveCount(1);
});

test("Import shows the error for a ZIP without a manifest", async ({ page }, info) => {
  await signIn(page);
  await page.goto("/import.html");
  const bad = info.outputPath("not-an-export.zip");
  fs.writeFileSync(bad, "PK this is not a zip");
  await page.setInputFiles("#import-form #file", bad);
  await page.click("#submit-btn");
  await expect(page.locator("#result.error")).toContainText("Error: Invalid ZIP file");
});

test("signing out returns to the signed-out map", async ({ page }) => {
  await signIn(page);
  await page.goto("/index.html");
  await expect(page.locator("#my-times-link")).toBeVisible();
  await page.goto("/oauth/logout");
  await page.goto("/index.html");
  await expect(page.locator("#my-times-link")).toBeHidden();
});
