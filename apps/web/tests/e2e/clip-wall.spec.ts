import { expect, test } from "@playwright/test";
import { checkAccessibility } from "./accessibility-check";

const headers = { "access-control-allow-origin": "*" };
const now = new Date().toISOString();
const clips = [
  { id: "GhostClip", title: "Eight kills in TvZ", url: "https://clips.twitch.tv/GhostClip", channel: "Fixture Terran", race: "Terran", unit: "Ghost", kills: 8, createdAt: now, state: "created" },
  { id: "BanelingClip", title: "Big Baneling hit", url: "https://clips.twitch.tv/BanelingClip", channel: "Fixture Zerg", race: "Zerg", unit: "Baneling", kills: 12, createdAt: now, state: "created" },
  { id: "WrongHost", title: "Wrong host", url: "https://clips.twitch.tv.example.com/BadClip", channel: "Fixture Protoss", race: "Protoss", unit: "Disruptor", kills: 20, createdAt: now, state: "created" },
];

test("orders clips, filters them and does not load the player until requested", async ({ page }, info) => {
  let embeds = 0;
  await page.route("**/v1/game-clips", route => route.fulfill({ json: { available: true, clips }, headers }));
  await page.route("https://clips.twitch.tv/embed?*", route => { embeds += 1; return route.fulfill({ body: "Fixture Twitch player" }); });
  await page.goto("/clip-wall");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "StarCraft II clip wall" })).toBeVisible();
  await expect(main.getByRole("button", { name: "Add a clip" })).toBeVisible();
  await expect(main.getByRole("listitem")).toHaveCount(2);
  await expect(main.getByRole("listitem").first()).toContainText("Big Baneling hit");
  await expect(main.getByRole("link", { name: "Watch Big Baneling hit on Twitch" })).toHaveAttribute("href", "https://clips.twitch.tv/BanelingClip");
  expect(embeds).toBe(0);

  await main.getByLabel("Race").selectOption("T");
  await expect(main.getByRole("listitem")).toHaveCount(1);
  await main.getByLabel("Unit").selectOption("Ghost");
  await expect(main.getByRole("heading", { name: "Eight kills in TvZ" })).toBeVisible();
  if ((page.viewportSize()?.width ?? 0) >= 640) {
    await main.getByRole("button", { name: "Play Eight kills in TvZ here" }).click();
    const iframe = main.getByTitle("Twitch clip: Eight kills in TvZ");
    await expect(iframe).toHaveAttribute("src", /clip=GhostClip&parent=[^&]+&autoplay=false/);
    await expect.poll(() => embeds).toBe(1);
    await main.getByRole("button", { name: "Close player" }).click();
    await expect(main.getByRole("button", { name: "Play Eight kills in TvZ here" })).toBeFocused();
  } else {
    await expect(main.getByRole("button", { name: "Play Eight kills in TvZ here" })).toBeHidden();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await checkAccessibility(page, info, "/clip-wall", theme);
  }
});

test("offers instructions and a sharing action without empty filters or private reads", async ({ page }) => {
  const privateReads: string[] = [];
  await page.route("**/v1/me/twitch-clips/**", route => {
    privateReads.push(route.request().url());
    return route.abort();
  });
  await page.route("**/v1/game-clips", route => route.fulfill({ json: { available: true, clips: [] }, headers }));
  await page.goto("/clip-wall");
  const main = page.getByRole("main");
  await expect(main.getByRole("button", { name: "Add a clip" })).toBeInViewport();
  await expect(main.getByRole("link", { name: "How to share clips" })).toHaveAttribute("href", "/help/twitch-game-clips#clip-wall");
  await expect(main.getByText(/paste a Twitch clip link/)).toBeVisible();
  await main.getByText("Why didn’t my game show up?").click();
  await expect(main.getByText(/5\+ kills in 3 seconds/)).toBeVisible();
  await expect(main.getByRole("combobox")).toHaveCount(0);
  expect(privateReads).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("shows a closed wall without exposing a stale list", async ({ page }) => {
  await page.route("**/v1/game-clips", route => route.fulfill({ json: { available: false, clips }, headers }));
  await page.goto("/clip-wall");
  const main = page.getByRole("main");
  await expect(main.getByText("The clip wall is currently closed.")).toBeVisible();
  await expect(main.getByRole("button", { name: "Add a clip" })).toHaveCount(0);
  await expect(main.getByRole("listitem")).toHaveCount(0);
});
