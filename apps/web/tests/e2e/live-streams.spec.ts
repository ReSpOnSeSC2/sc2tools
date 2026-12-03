import { expect, test, type Page } from "@playwright/test";
import { checkAccessibility } from "./accessibility-check";

const API = "**/v1/live-streams";
const headers = { "access-control-allow-origin": "*" };

const stream = (n: number, platform: "twitch" | "kick", language: string, viewers: number) => ({
  id: `${platform}:${n}`, platform, channel: `Channel${n}`, title: `Ladder grind with channel ${n}`, language, viewers,
  startedAt: new Date(Date.now() - 95 * 60_000).toISOString(),
  url: platform === "twitch" ? `https://www.twitch.tv/channel${n}` : `https://kick.com/channel${n}`,
});
const snapshot = (streams: ReturnType<typeof stream>[]) => ({
  streams, platforms: { twitch: "ok", kick: "ok" }, fetchedAt: new Date().toISOString(),
});
const LIST = [stream(1, "twitch", "en", 480), stream(2, "kick", "pt", 12), stream(3, "twitch", "ko", 150), stream(4, "twitch", "en", 3)];
const TWITCH_THUMBNAIL = "https://static-cdn.jtvnw.net/previews-ttv/live_user_channel1-480x270.jpg";
const KICK_THUMBNAIL = "https://images.kick.com/video_thumbnails/channel2.jpg";
const PREVIEW_LIST = [
  { ...LIST[0], title: "Serral vs Maru | Ladder replay", thumbnailUrl: TWITCH_THUMBNAIL, players: { source: "title", names: ["Serral", "Maru"] } },
  { ...LIST[1], thumbnailUrl: KICK_THUMBNAIL },
];

const cardTitles = (page: Page) => page.getByRole("main").getByRole("heading", { level: 3 }).evaluateAll(nodes => nodes.map(node => node.textContent?.replace(/ \(opens.*$/, "")));
const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("lists live streams, filters them and links out without a provider call", async ({ page }, info) => {
  const providerCalls: string[] = [];
  page.on("request", request => {
    if (/twitch\.tv|kick\.com/.test(new URL(request.url()).host)) providerCalls.push(request.url());
  });
  await page.route(API, route => route.fulfill({ json: snapshot(LIST), headers }));
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/live");
  await expect(page.getByRole("heading", { level: 1, name: /Live StarCraft\s+II streams/ })).toBeVisible();
  await expect(page.getByText("4 of 4 live streams")).toBeVisible();
  expect(await cardTitles(page)).toEqual([...LIST].sort((a, b) => b.viewers - a.viewers).map(row => row.title));

  const first = page.getByRole("link", { name: /Ladder grind with channel 1/ });
  await expect(first).toHaveAttribute("href", "https://www.twitch.tv/channel1");
  await expect(first).toHaveAttribute("target", "_blank");
  await expect(page.getByText("live for 1 h 3", { exact: false }).first()).toBeVisible();

  await page.getByLabel("Order").selectOption("small");
  expect((await cardTitles(page))[0]).toBe("Ladder grind with channel 4");
  await page.getByLabel("Platform").selectOption("kick");
  expect(await cardTitles(page)).toEqual(["Ladder grind with channel 2"]);
  await page.getByLabel("Platform").selectOption("all");
  await page.getByLabel("Language").selectOption("en");
  await expect(page.getByText("2 of 4 live streams")).toBeVisible();

  await page.getByLabel("Platform").selectOption("kick");
  await expect(page.getByText("No live streams match these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Show all streams" }).click();
  await expect(page.getByText("4 of 4 live streams")).toBeVisible();

  const tall = await page.getByRole("link", { name: /Ladder grind with channel 1/ }).evaluate(node => node.parentElement!.parentElement!.getBoundingClientRect().height);
  expect(tall).toBeGreaterThanOrEqual(44);
  expect(await noSidewaysScroll(page)).toBe(true);
  expect(providerCalls).toEqual([]);
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await checkAccessibility(page, info, "/live", theme);
  }
});

test("reaches a card with the keyboard", async ({ page }) => {
  await page.route(API, route => route.fulfill({ json: snapshot(LIST), headers }));
  await page.goto("/live");
  const first = page.getByRole("link", { name: /Ladder grind with channel 1/ });
  await first.focus();
  await expect(first).toBeFocused();
  await page.getByLabel("Order").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByLabel("Order")).toHaveValue("small");
});

test("puts SC2 Tools players first only while a live channel matches", async ({ page }, info) => {
  let rows = [LIST[0], { ...LIST[1], sc2ToolsPlayer: true }, LIST[2]];
  await page.route(API, route => route.fulfill({ json: snapshot(rows), headers }));
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/live");

  const heading = page.getByRole("heading", { name: "SC2 Tools players", exact: true });
  await expect(heading).toBeVisible();
  expect(await cardTitles(page)).toEqual([LIST[1].title, LIST[0].title, LIST[2].title]);
  await checkAccessibility(page, info, "/live-sc2-tools-players", "light");

  await page.getByLabel("Platform").selectOption("twitch");
  await expect(heading).toHaveCount(0);
  expect(await cardTitles(page)).toEqual([LIST[0].title, LIST[2].title]);

  rows = [LIST[0], LIST[2]];
  await page.reload();
  await expect(page.getByText("2 of 2 live streams")).toBeVisible();
  await expect(heading).toHaveCount(0);
});

async function openPreviewList(page: Page) {
  await page.route(API, route => route.fulfill({ json: snapshot(PREVIEW_LIST), headers }));
  await page.route(`${TWITCH_THUMBNAIL}*`, route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270"><rect width="480" height="270" fill="#173a49"/></svg>',
  }));
  await page.route(KICK_THUMBNAIL, route => route.fulfill({ status: 404, body: "" }));
  await page.goto("/live");
}

test("loads a stream preview and reveals its matchup by hover or keyboard", async ({ page }, info) => {
  await openPreviewList(page);
  const card = page.getByRole("listitem").filter({ hasText: PREVIEW_LIST[0].title });
  const previewPosition = { x: 50, y: 50 };
  const preview = card.locator("img");
  const players = card.getByRole("button", { name: "Players on Channel1" });
  const matchup = card.getByText("Matchup in stream title");
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute("src", /[?&]v=\d+/);
  await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(480);
  await expect(players).toHaveAttribute("aria-expanded", "false");

  await card.hover({ position: previewPosition });
  await expect(players).toHaveAttribute("aria-expanded", "true");
  await expect(matchup).toBeVisible();
  await expect(card.getByText("Serral vs Maru", { exact: true })).toBeVisible();
  await matchup.hover();
  await expect(matchup).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(matchup).toBeHidden();

  await page.getByLabel("Order").hover();
  await players.focus();
  await page.keyboard.press("Enter");
  await expect(matchup).toBeVisible();
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await checkAccessibility(page, info, "/live-players", theme);
  }
  await page.keyboard.press("Escape");
  await expect(matchup).toBeHidden();
  await expect(players).toBeFocused();

  const otherCard = page.getByRole("listitem").filter({ hasText: "Ladder grind with channel 2" });
  await otherCard.scrollIntoViewIfNeeded();
  await expect(otherCard.getByText("Preview unavailable")).toBeVisible();
  await expect(otherCard.getByRole("button", { name: "Players on Channel2" })).toHaveCount(0);
  expect(await noSidewaysScroll(page)).toBe(true);

  const channelUrl = PREVIEW_LIST[0].url;
  await page.context().route(channelUrl, route => route.fulfill({ body: "Watch stream" }));
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    card.click({ position: previewPosition }),
  ]);
  await expect(popup).toHaveURL(channelUrl);
});

test.describe("touch controls", () => {
  test.use({ hasTouch: true });

  test("taps the Players button without following the stream link", async ({ page }) => {
    await openPreviewList(page);
    const players = page.getByRole("button", { name: "Players on Channel1" });
    await players.tap();
    await expect(players).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("Matchup in stream title")).toBeVisible();
    expect(page.context().pages()).toHaveLength(1);

    await players.tap();
    await expect(players).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("Matchup in stream title")).toBeHidden();
    await expect(page.getByRole("link", { name: /Serral vs Maru/ })).toHaveAttribute("href", PREVIEW_LIST[0].url);
  });
});

test("shows an empty state and an error that can be retried", async ({ page }, info) => {
  let failing = true;
  await page.route(API, route => (failing
    ? route.fulfill({ status: 503, json: { error: { code: "live_streams_unavailable" } }, headers })
    : route.fulfill({ json: snapshot([]), headers })));
  await page.goto("/live");
  await expect(page.getByText(/unavailable right now/)).toBeVisible();
  await checkAccessibility(page, info, "/live-error", "light");
  failing = false;
  await page.getByRole("button", { name: "Retry live streams" }).click();
  await expect(page.getByText(/No StarCraft II streams are live/)).toBeVisible();
  expect(await noSidewaysScroll(page)).toBe(true);
});
