// Challenges: the list, a challenge's page, and an organiser creating one.
const { test, expect, signIn } = require("./fixtures");

test("the challenges page lists challenges and links to each", async ({ page }) => {
  await page.goto("/challenges.html");
  const list = page.locator("#challenges-list");
  await expect(list).toContainText("Charles River March Speed Order");
  await list.locator("a", { hasText: "Charles River March Speed Order" }).first().click();
  await expect(page).toHaveURL(/challenge\.html\?id=/);
  await expect(page.locator("#challenge-header")).toContainText("Charles River March Speed Order");
  await expect(page.locator("#leaderboard-table")).toBeVisible();
});

test("the organiser page is refused to a rower who isn't an organiser", async ({ page }) => {
  await signIn(page);
  await page.goto("/organiser.html");
  await expect(page.locator("#access-denied")).toBeVisible();
  await expect(page.locator("#organiser-content")).toBeHidden();
});

test("an organiser creates a challenge on a library course", async ({ page }) => {
  await signIn(page, true);
  await page.goto("/organiser.html");
  await expect(page.locator("#organiser-content")).toBeVisible();
  const name = `E2E challenge ${Date.now()}`;
  await page.fill("#challenge-name", name);
  await page.fill("#challenge-course-search", "Rev F");
  await page.locator("#challenge-course-dropdown .dropdown-item", { hasText: "Rev F" }).first().click();
  await expect(page.locator("#challenge-course")).toHaveValue("142");
  await page.locator('#create-challenge-form [type="submit"]').click();
  await expect(page.locator("#create-result")).toContainText("Challenge created");
  await expect(page.locator("#create-result a")).toHaveAttribute("href", /challenge\.html\?id=/);
});
