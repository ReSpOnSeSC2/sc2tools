import { expect, test } from "@playwright/test";
import { checkAccessibility } from "./accessibility-check";

test("redirects retired calculator URLs and keeps Unit Tier Lists reachable", async ({ page }) => {
  const retired = await page.request.get("/fight-calculator", { maxRedirects: 0 });
  expect(retired.status()).toBe(308);
  expect(retired.headers().location).toBe("/tools");
  await page.goto("/fight-calculator");
  await expect(page.getByRole("heading", { level: 1, name: "Explore SC2 Tools" })).toBeVisible();

  await page.goto("/help/fight-calculator");
  await expect(page).toHaveURL(/\/help\/unit-tier-lists$/);
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Unit Tier Lists", exact: true }).click();
  await expect(page).toHaveURL(/\/unit-tier-lists$/);
  await expect(main.getByRole("heading", { level: 1, name: "Unit Tier Lists" })).toBeVisible();
  await main.getByRole("link", { name: "All tools" }).click();
  await expect(main.getByRole("heading", { level: 1, name: "Explore SC2 Tools" })).toBeVisible();
});

test("restores a tier list and preserves focus after a keyboard move", async ({ page }, info) => {
  await page.goto("/unit-tier-lists?matchup=TvZ&list=Marine%3AS");
  const main = page.getByRole("main");
  const marine = main.getByLabel("Tier for Marine");
  await expect(marine).toHaveValue("S");
  await marine.focus();
  await page.keyboard.press("ArrowDown");
  await expect(marine).toHaveValue("A");
  await expect(marine).toBeFocused();
  await expect(main.getByRole("region", { name: "Data tiers" }).getByText("Marine", { exact: true })).toBeVisible();
  await expect(main.getByRole("button", { name: "Export image" })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await checkAccessibility(page, info, "/unit-tier-lists", theme);
  }
});
