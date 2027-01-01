import { expect, test } from "@playwright/test";
import { openMoreAppearanceFixture } from "./appearance-more-fixture.mjs";

test.use({ hasTouch: true });

test("Admin controls remain finger-sized when a phone scales a wide page to fit", async ({ browser, browserName }, info) => {
  test.skip(info.project.name !== "mobile-360" || browserName !== "chromium", "Only Chromium emulates a mobile viewport");
  const context = await browser.newContext({ viewport: { width: 412, height: 804 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    const evidence = await openMoreAppearanceFixture(page, "dark", "/admin/users");
    const more = page.getByRole("button", { name: "More", exact: true });
    const tapHeight = () => more.evaluate(node => node.getBoundingClientRect().height * window.visualViewport!.scale);
    const nativeHeight = await tapHeight();
    expect(nativeHeight).toBeGreaterThanOrEqual(44);

    // Reproduce a desktop layout viewport on a phone, including the browser's scale.
    await page.locator('meta[name="viewport"]').evaluate(node => node.setAttribute("content", "width=980"));
    await expect.poll(() => page.evaluate(() => window.visualViewport!.scale)).toBeLessThan(0.5);
    await expect.poll(tapHeight).toBeGreaterThanOrEqual(nativeHeight * 0.9);
    await expect(page.getByRole("list", { name: "User accounts, cards" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await more.tap();
    await expect(page.getByRole("dialog", { name: "More sections" })).toBeVisible();
    expect(evidence.errors).toEqual([]);
    expect(evidence.unexpectedRequests).toEqual([]);
  } finally {
    await context.close();
  }
});

test("Admin Users keeps navigation and sorting usable on a phone reporting 980px", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile-360", "This test resizes the same page across layouts");
  await page.setViewportSize({ width: 980, height: 1910 });
  const evidence = await openMoreAppearanceFixture(page, "light", "/admin/users");
  const rail = page.getByRole("navigation", { name: "App navigation" });
  const tabs = page.getByRole("navigation", { name: "Quick sections" });
  const sidebar = page.getByRole("complementary", { name: "Admin navigation" });
  const sections = page.getByRole("navigation", { name: "Admin sections" });
  const cards = page.getByRole("list", { name: "User accounts, cards" });
  const table = page.getByRole("table", { name: "User accounts" });
  const sort = page.getByRole("combobox", { name: "Sort by" });
  await expect(page.locator("html")).toHaveAttribute("data-rail", "pinned");

  for (const [width, height] of [[980, 1910], [360, 800], [844, 390], [1023, 900]]) {
    await page.setViewportSize({ width, height });
    await expect(tabs).toBeVisible();
    await expect(rail).toBeHidden();
    await expect(sidebar).toBeHidden();
    const active = sections.getByRole("link", { name: "Users" });
    await expect(active).toHaveAttribute("aria-current", "page");
    await expect(active).toBeInViewport({ ratio: 0.99 });
    await expect(cards.getByRole("link")).toHaveAttribute("href", "/admin/users/synthetic-user");
    await expect(cards.getByText("Protoss")).toBeVisible();
    await expect(cards.getByText("4310")).toBeVisible();
    await expect(table).toBeHidden();
    await expect(sort).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }

  await sort.selectOption("games");
  await expect(page).toHaveURL(/sort=games/);
  await tabs.getByRole("button", { name: "More" }).tap();
  const more = page.getByRole("dialog", { name: "More sections" });
  await expect(more.getByRole("link", { name: "Admin" })).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(more).toBeHidden();
  await expect(tabs).toBeHidden();
  await expect(rail).toBeVisible();
  await expect(sections).toBeVisible();
  await expect(sort).toHaveValue("games");

  // The user table fits before there is room for a second sidebar.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(sections).toBeVisible();
  await expect(sidebar).toBeHidden();
  await expect(table.getByRole("columnheader", { name: "Games" })).toHaveAttribute("aria-sort", "descending");
  await expect(cards).toBeHidden();
  await expect(sort).toBeHidden();
  await rail.getByRole("button", { name: "Unpin sidebar" }).tap();
  await expect(sidebar).toBeVisible();
  await expect(sections).toBeHidden();
  await expect(table).toBeVisible();
  expect(await table.evaluate(node => node.scrollWidth <= node.parentElement!.clientWidth)).toBe(true);
  expect(evidence.errors).toEqual([]);
  expect(evidence.unexpectedRequests).toEqual([]);
});
