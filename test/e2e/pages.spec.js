// The other pages: privacy, about, submit, update and the Rowsandall import.
const { test, expect, signIn } = require("./fixtures");

test("the privacy page says what is stored", async ({ page }) => {
  await page.goto("/privacy.html");
  await expect(page.getByRole("heading", { name: "What we store" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Authentication" })).toBeVisible();
});

test("the about page explains the project", async ({ page }) => {
  await page.goto("/about.html");
  await expect(page.getByRole("heading", { name: "Open source" })).toBeVisible();
});

test("signed in, Submit offers the KML upload form", async ({ page }) => {
  await signIn(page);
  await page.goto("/submit.html");
  await expect(page.getByRole("heading", { name: "Submit a course" })).toBeVisible();
  await expect(page.locator("#submit-form #file")).toBeVisible();
  await expect(page.locator("#submit-btn")).toBeVisible();
});

test("signed in, Import offers the Rowsandall upload form", async ({ page }) => {
  await signIn(page);
  await page.goto("/import.html");
  await expect(page.getByRole("heading", { name: "Import from Rowsandall" })).toBeVisible();
  await expect(page.locator("#import-form #file")).toBeVisible();
});

test("signing out returns to the signed-out map", async ({ page }) => {
  await signIn(page);
  await page.goto("/index.html");
  await expect(page.locator("#my-times-link")).toBeVisible();
  await page.goto("/oauth/logout");
  await page.goto("/index.html");
  await expect(page.locator("#my-times-link")).toBeHidden();
});
