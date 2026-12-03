import { expect, test } from "@playwright/test";
import { checkAccessibility } from "./accessibility-check";

test("reaches the released tools from the site navigation and homepage", async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/");
  const homeTools = page.getByRole("navigation", { name: "More SC2 Tools" });
  await expect(homeTools.getByRole("link", { name: "Explore all tools" })).toHaveAttribute("href", "/tools");

  const mobile = page.viewportSize()!.width < 1024;
  if (mobile) await page.getByRole("button", { name: "Open menu" }).click();
  const primary = (mobile ? page.getByRole("dialog", { name: "Site navigation" }) : page.getByRole("banner"))
    .getByRole("navigation", { name: "Primary", exact: true });
  await expect(primary.getByRole("link", { name: "Streams", exact: true })).toHaveAttribute("href", "/live");
  if (!mobile) await primary.getByRole("button", { name: "Tools", exact: true }).click();
  const source = page.getByRole("dialog", { name: mobile ? "Site navigation" : "Tool shortcuts" });
  for (const [name, path] of [
    ["Unit Tier Lists", "/unit-tier-lists"],
    ["Clip Wall", "/clip-wall"],
  ]) {
    const link = source.getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("href", path);
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  if (!mobile) await expect(source.locator('a[href="/live"]')).toHaveCount(0);
  await expect(source.getByRole("link", { name: "Fight Calculator", exact: true })).toHaveCount(0);
  await source.getByRole("link", { name: mobile ? "Tools" : "All tools", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Explore SC2 Tools" })).toBeVisible();
  if (mobile) await expect(page.getByRole("dialog", { name: "Site navigation" })).toHaveCount(0);

  for (const [name, path] of [
    ["SC2 Daily", "/arcade"], ["Match Rooms", "/match"], ["Ladder Balance", "/balance"], ["Unit Tier Lists", "/unit-tier-lists"],
    ["Claim Builder", "/balance/claim"], ["Whine Permit", "/permit"], ["Download the Windows Agent", "/download"],
  ]) {
    const link = page.getByRole("main").getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("href", path);
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await expect(page.getByRole("main").getByRole("link", { name: "Fight Calculator", exact: true })).toHaveCount(0);
  await expect(page.getByRole("main").locator('a[href^="/arcade/scout"]')).toHaveCount(0);
  const court = page.getByRole("link", { name: "Replay verdict", exact: true });
  const career = page.getByRole("link", { name: "Replay Career", exact: true });
  if (process.env.NEXT_PUBLIC_INSTANT_IMPORT === "all") {
    await expect(court).toHaveAttribute("href", "/try#balance-court");
    await expect(career).toHaveAttribute("href", "/career");
  } else {
    await expect(court).toHaveCount(0);
    await expect(career).toHaveCount(0);
  }

  await checkAccessibility(page, info, "/tools", "light");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => document.documentElement.clientWidth));
  await page.getByRole("main").getByRole("link", { name: "Ladder Balance", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Ladder Balance" })).toBeVisible();
  await page.getByRole("link", { name: "Explore all tools", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Explore SC2 Tools" })).toBeVisible();
});

test("opens Unit Tier Lists and streaming tools directly from the homepage and footer", async ({ page }) => {
  await page.goto("/");
  const showcase = page.getByRole("region", { name: /^What.s new$/ });
  const footer = page.getByRole("contentinfo");
  await expect(showcase.getByRole("link", { name: "Open Fight Calculator" })).toHaveCount(0);
  await expect(footer.getByRole("link", { name: "Fight Calculator", exact: true })).toHaveCount(0);
  await expect(showcase.getByRole("link", { name: "Open Unit Tier Lists" })).toHaveAttribute("href", "/unit-tier-lists");
  await expect(showcase.getByRole("link", { name: "Browse live streams" })).toHaveAttribute("href", "/live");
  await expect(footer.getByRole("link", { name: "Streams", exact: true })).toHaveAttribute("href", "/live");
  await footer.getByRole("link", { name: "Clip Wall", exact: true }).click();
  await expect(page).toHaveURL(/\/clip-wall$/);
  await expect(page.getByRole("main").getByRole("heading", { level: 1, name: "Clip Wall" })).toBeVisible();
});
