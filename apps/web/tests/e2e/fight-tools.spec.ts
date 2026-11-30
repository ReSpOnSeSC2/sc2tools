import { expect, test } from "@playwright/test";
import { checkAccessibility } from "./accessibility-check";

test("navigates between the fight tools and back to the Tools page", async ({ page }) => {
  await page.goto("/fight-calculator");
  const nav = page.getByRole("navigation", { name: "Fight tools" });
  await nav.getByRole("link", { name: "Unit Tier Lists" }).click();
  await expect(page).toHaveURL(/\/unit-tier-lists$/);
  await expect(page.getByRole("heading", { level: 1, name: "Unit Tier Lists" })).toBeVisible();
  await nav.getByRole("link", { name: "Fight Calculator" }).click();
  await expect(page).toHaveURL(/\/fight-calculator$/);
  await nav.getByRole("link", { name: "All tools" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Explore SC2 Tools" })).toBeVisible();
});

test("restores armies and reacts to changes in composition", async ({ page }, info) => {
  await page.goto("/fight-calculator?a=P%2C100%2CStalker%3A8&b=T%2C010%2CMarine%3A16");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Fight Calculator" })).toBeVisible();
  await expect(main.getByLabel("Stalker count for Army A")).toHaveValue("8");
  await expect(main.getByText(/Army A \d+%/)).toBeVisible();
  const original = await main.getByText(/Army A \d+%/).innerText();
  await main.getByLabel("Stalker count for Army A").fill("2");
  await expect(main.getByText(/Army A \d+%/)).not.toHaveText(original);
  await expect(main.getByText(/\d[\d,]* recorded fights/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await checkAccessibility(page, info, "/fight-calculator", theme);
  }
});

test("withholds high-confidence estimates, explains coverage, and restores shared context", async ({ page }, info) => {
  let contextualRequests = 0;
  await page.route("**/data/fight-model-context.json", async (route) => {
    contextualRequests += 1;
    await route.fulfill({ json: {
      version: 2, source: "Fixture dataset", fightCount: 5_000, requiredContext: true,
      units: { Marine: { value: 50, fights: 1000 }, Zergling: { value: 25, fights: 1000 } },
      intercept: 0, trees: [[[10, 0, 1, 2], [-1.21], [1.21]]],
      confidenceThresholds: { close: 0.785, other: 0.765 },
      confidenceEvaluation: {
        fights: 2_671, close: { accuracy: 0.9329, coverage: 0.5497, overall: 0.8045 },
        other: { accuracy: 0.9658, coverage: 0.884, overall: 0.9332 },
      },
    } });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: () => Promise.reject(new Error("Clipboard blocked for this test")),
    } });
  });
  await page.goto("/fight-calculator");
  const main = page.getByRole("main");
  const options = main.getByRole("switch", { name: "High-confidence estimates" });
  const prediction = main.getByText(/Army A \d+%/);
  await expect(prediction).toBeVisible();
  expect(contextualRequests).toBe(0);
  await options.click();
  await expect(main.getByText(/Enter the match time and both ratings/)).toBeVisible();
  await main.getByLabel("Minutes", { exact: true }).fill("5");
  await main.getByLabel("Seconds", { exact: true }).fill("30");
  await main.getByLabel("Army A MMR").fill("5510");
  await main.getByLabel("Army B MMR").fill("5470");
  const marineCount = main.getByLabel("Marine count for Army A");
  await marineCount.fill("13");
  await expect(main.getByText(/Estimate withheld/)).toBeVisible();
  await expect(prediction).toHaveCount(0);
  await marineCount.fill("24");
  await expect(prediction).toHaveText("Army A 77%");
  await main.getByText("How confidence was measured").click();
  await expect(main.getByText(/Duplicate replays were removed before the test split/)).toBeVisible();
  for (const value of ["93.29%", "54.97%", "80.45%", "96.58%", "88.4%", "93.32%"]) {
    await expect(main.getByText(value, { exact: true })).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await checkAccessibility(page, info, "/fight-calculator high-confidence mode", "dark");
  await main.getByRole("button", { name: "Copy share link" }).click();
  const encoded = new URL(await main.getByLabel("Share link").inputValue());
  expect(encoded.searchParams.get("mode")).toBe("high-confidence");
  expect(encoded.searchParams.get("t")).toBe("330");
  expect(encoded.searchParams.get("ammr")).toBe("5510");
  expect(encoded.searchParams.get("bmmr")).toBe("5470");
  await page.goto(encoded.href);
  await expect(options).toBeChecked();
  await expect(main.getByLabel("Minutes", { exact: true })).toHaveValue("5");
  await expect(main.getByLabel("Seconds", { exact: true })).toHaveValue("30");
  await expect(main.getByLabel("Army A MMR")).toHaveValue("5510");
  await expect(main.getByLabel("Army B MMR")).toHaveValue("5470");
  await expect(prediction).toHaveText("Army A 77%");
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
