import { expect, test, type Locator } from "@playwright/test";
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

test("ranks beside the roster on desktop and keeps measured tiers below", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-1280", "Checks the desktop layout and mouse drag");

  await page.addInitScript(() => localStorage.setItem("sc2tools.analyticsConsent.v1", "denied"));
  await page.goto("/unit-tier-lists?matchup=TvZ");
  await expect(page.getByLabel("Matchup", { exact: true })).toHaveValue("TvZ");
  const board = page.getByRole("region", { name: "Your list" });
  const roster = board.getByRole("region", { name: "Unranked units" });
  const data = page.getByRole("region", { name: "Data tiers" });
  const topTier = board.locator('[data-tier-drop-target="S"]');
  const unranked = board.locator('[data-tier-drop-target="Unranked"]');
  const portrait = board.locator('[data-tier-drag-unit="Baneling"]');
  const baneling = board.getByLabel("Tier for Baneling");
  await expect(roster.locator('[data-tier-drag-unit="Baneling"]')).toBeInViewport();
  const topBox = (await topTier.boundingBox())!;
  const rosterBox = (await roster.boundingBox())!;
  const boardBox = (await board.boundingBox())!;
  const dataBox = (await data.boundingBox())!;
  expect(rosterBox.x).toBeGreaterThanOrEqual(topBox.x + topBox.width);
  expect(dataBox.y).toBeGreaterThanOrEqual(boardBox.y + boardBox.height);

  async function dragTo(target: Locator) {
    const from = (await portrait.boundingBox())!;
    const to = (await target.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + Math.min(45, to.height / 2), { steps: 12 });
    await expect(target).toHaveAttribute("data-drop-active", /.*/);
    await page.mouse.up();
  }

  await dragTo(topTier);
  await expect(baneling).toHaveValue("S");
  await dragTo(unranked);
  await expect(baneling).toHaveValue("Unranked");
});

test.describe("touchscreen tier lists", () => {
  test.use({ hasTouch: true });

  test("pages through the roster, touch-drags to an offscreen tier, and cancels an interrupted drag", async ({ page, browserName }, info) => {
    test.skip(browserName !== "chromium" || info.project.name !== "mobile-360", "Uses Chromium touch input at the phone viewport");

    await page.addInitScript(() => localStorage.setItem("sc2tools.analyticsConsent.v1", "denied"));
    await page.goto("/unit-tier-lists?matchup=TvZ");
    await expect(page.getByLabel("Matchup", { exact: true })).toHaveValue("TvZ");
    const board = page.getByRole("region", { name: "Your list" });
    const roster = board.getByRole("region", { name: "Unranked units" });
    const baneling = board.getByLabel("Tier for Baneling");
    const portrait = board.locator('[data-tier-drag-unit="Baneling"]');
    const topTier = board.locator('[data-tier-drop-target="S"]');
    const nextTier = board.locator('[data-tier-drop-target="A"]');
    await expect(baneling).toHaveValue("Unranked");
    await expect(portrait).toBeInViewport({ ratio: 0.9 });
    await roster.getByRole("button", { name: "Next units" }).tap();
    await expect(portrait).not.toBeInViewport();
    await roster.getByRole("button", { name: "Previous units" }).tap();
    await expect(portrait).toBeInViewport({ ratio: 0.9 });

    const touch = await page.context().newCDPSession(page);
    await topTier.evaluate((row) => window.scrollTo({
      top: window.scrollY + row.getBoundingClientRect().bottom + 18,
      behavior: "instant",
    }));
    await expect(portrait).toBeInViewport({ ratio: 0.9 });
    const start = (await portrait.boundingBox())!;
    expect(start.width).toBeGreaterThanOrEqual(68);
    expect((await topTier.boundingBox())!.y).toBeLessThan(0);
    const x = start.x + start.width / 2;
    const y = start.y + start.height / 2;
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
    await expect(baneling).toHaveValue("S");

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
    await expect(baneling).toHaveValue("S");
  });

  test("stops downward drag scrolling when the last tier clears the dock on a short phone", async ({ page, browserName }, info) => {
    test.skip(browserName !== "chromium" || info.project.name !== "mobile-360", "Uses Chromium touch input at a short phone viewport");

    await page.setViewportSize({ width: 320, height: 568 });
    await page.addInitScript(() => localStorage.setItem("sc2tools.analyticsConsent.v1", "denied"));
    await page.goto("/unit-tier-lists?matchup=TvZ");
    await expect(page.getByLabel("Matchup", { exact: true })).toHaveValue("TvZ");
    const board = page.getByRole("region", { name: "Your list" });
    const roster = board.getByRole("region", { name: "Unranked units" });
    const portrait = roster.locator('[data-tier-drag-unit="Baneling"]');
    const topTier = board.locator('[data-tier-drop-target="S"]');
    const bottomTier = board.locator('[data-tier-drop-target="D"]');
    await topTier.evaluate((row) => window.scrollTo({
      top: window.scrollY + row.getBoundingClientRect().top - 155,
      behavior: "instant",
    }));
    await expect(portrait).toBeInViewport({ ratio: 0.9 });
    const start = (await portrait.boundingBox())!;
    const dock = (await roster.boundingBox())!;
    expect((await bottomTier.boundingBox())!.y).toBeGreaterThan(dock.y);

    const touch = await page.context().newCDPSession(page);
    const x = start.x + start.width / 2;
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart", touchPoints: [{ x, y: start.y + start.height / 2 }],
    });
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: dock.y - 25 }] });

    await expect.poll(async () => {
      const tier = (await bottomTier.boundingBox())!;
      return Math.abs(tier.y + tier.height - (await roster.boundingBox())!.y);
    }, { intervals: [25, 50, 75] }).toBeLessThanOrEqual(2);
    const scrollDelta = await page.evaluate(async () => {
      const initial = window.scrollY;
      for (let frame = 0; frame < 10; frame++) await new Promise(requestAnimationFrame);
      return window.scrollY - initial;
    });
    expect(Math.abs(scrollDelta)).toBeLessThanOrEqual(1);
    await expect(bottomTier).toHaveAttribute("data-drop-active", /.*/);
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(board.getByLabel("Tier for Baneling")).toHaveValue("D");
  });
});
