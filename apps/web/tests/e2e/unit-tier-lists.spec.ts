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

test.describe("touchscreen tier lists", () => {
  test.use({ hasTouch: true });

  test("drags from the unranked tray to an offscreen tier and cancels an interrupted drag", async ({ page, browserName }, info) => {
    test.skip(browserName !== "chromium" || info.project.name !== "mobile-360", "Uses Chromium touch input at the phone viewport");

    await page.addInitScript(() => localStorage.setItem("sc2tools.analyticsConsent.v1", "denied"));
    await page.goto("/unit-tier-lists?matchup=TvZ");
    await expect(page.getByLabel("Matchup", { exact: true })).toHaveValue("TvZ");
    const board = page.getByRole("region", { name: "Your list" });
    const marine = board.getByLabel("Tier for Marine");
    const portrait = board.locator('[data-tier-drag-unit="Marine"]');
    const topTier = board.locator('[data-tier-drop-target="S"]');
    const nextTier = board.locator('[data-tier-drop-target="A"]');
    await expect(marine).toHaveValue("Unranked");

    const touch = await page.context().newCDPSession(page);
    await portrait.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    const start = await portrait.boundingBox();
    expect(start).not.toBeNull();
    expect((await topTier.boundingBox())!.y).toBeLessThan(0);
    const x = start!.x + start!.width / 2;
    const y = start!.y + start!.height / 2;
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - 40 }] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: 40 }] });

    // Holding near the top brings the tier into view without lifting the finger.
    await expect.poll(async () => (await topTier.boundingBox())?.y ?? 0).toBeGreaterThan(160);
    const drop = (await topTier.boundingBox())!;
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove", touchPoints: [{ x, y: drop.y + drop.height / 2 }],
    });
    await expect(topTier).toHaveAttribute("data-drop-active", /.*/);
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(marine).toHaveValue("S");

    const moved = (await portrait.boundingBox())!;
    const movedX = moved.x + moved.width / 2;
    const cancelledDrop = (await nextTier.boundingBox())!;
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart", touchPoints: [{ x: movedX, y: moved.y + moved.height / 2 }],
    });
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove", touchPoints: [{ x: movedX, y: cancelledDrop.y + cancelledDrop.height / 2 }],
    });
    await expect(nextTier).toHaveAttribute("data-drop-active", /.*/);
    await touch.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await expect(nextTier).not.toHaveAttribute("data-drop-active", /.*/);
    await expect(marine).toHaveValue("S");
  });
});
