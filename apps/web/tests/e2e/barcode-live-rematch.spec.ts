import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { captureAccessibility, checkAccessibility } from "./accessibility-check";
import { PREVIOUS, openBarcodeLiveRematchFixture } from "./barcode-live-rematch-fixture.mjs";

const CHECKING = "Checking for a rematch…";
const NO_SIGN = "No sign of a rematch.";
const NOT_CHECKED = "Could not check for a rematch.";
const words = (gap: string) => `Possible rematch Same name and race as your last opponent, ${gap} later.`;
const LINK_NAME = `${words("2 min")} Open that opponent’s dossier`;
/** The three places the owner's live brief shows the line. */
const views = [
  { name: "loading", phase: "match_loading", large: false },
  { name: "in-game-bar", phase: "match_in_progress", large: false },
  { name: "second-screen", phase: "match_in_progress", large: true },
] as const;
/** What the line says for each answer. */
const answers = [
  { state: "possible", says: LINK_NAME },
  { state: "justNow", says: words("seconds") },
  { state: "none", says: NO_SIGN },
  { state: "pending", says: CHECKING },
  { state: "refused", says: NOT_CHECKED },
  { state: "foreign", says: NOT_CHECKED },
  { state: "malformed", says: NOT_CHECKED },
];
/** The answers that look different. The others differ from "none" only in their words. */
const looks = answers.slice(0, 3);

const card = (page: Page) => page.getByRole("region", { name: "Live scouting", exact: true });
const line = (page: Page) => card(page).getByRole("status").filter({ hasText: /rematch/i });
const link = (page: Page) => card(page).getByRole("link", { name: LINK_NAME, exact: true });
const widthsOf = (info: TestInfo) => (info.project.name === "mobile-360" ? [320, 390] : [info.project.name === "tablet-768" ? 768 : 1280]);

/** Text that leaves the line's frame, is cut off, or widens the page. */
async function layoutFaults(page: Page) {
  return line(page).evaluate(status => {
    const frame = status.firstElementChild as HTMLElement, border = frame.getBoundingClientRect(), faults: string[] = [];
    for (const node of Array.from(frame.querySelectorAll<HTMLElement>("span:not(.sr-only),strong"))) {
      const text = (node.textContent ?? "").trim().slice(0, 40), style = getComputedStyle(node), range = document.createRange();
      if (style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none") faults.push(`${text}: cut off`);
      range.selectNodeContents(node);
      const escapes = Array.from(range.getClientRects()).some(rect => rect.left < border.left - 0.5 || rect.right > border.right + 0.5
        || rect.top < border.top - 0.5 || rect.bottom > border.bottom + 0.5);
      if (escapes) faults.push(`${text}: leaves its frame`);
    }
    if (document.documentElement.scrollWidth > innerWidth) faults.push("the page scrolls sideways");
    return faults;
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`Barcode live rematch ${theme}: the line reads plainly and stays inside the brief`, async ({ page }, info) => {
    test.setTimeout(240_000);
    const fixture = await openBarcodeLiveRematchFixture(page, { theme });
    const [narrowest] = widthsOf(info);
    for (const width of widthsOf(info)) {
      await page.setViewportSize({ width, height: 900 });
      for (const view of views) for (const { state, says } of looks) {
        const label = `${theme} ${width}px ${view.name} ${state}`;
        await fixture.showState(state, view);
        await expect(line(page), label).toHaveText(says);
        expect(await layoutFaults(page), label).toEqual([]);
        // The second screen is read from further away, so the line is set larger there.
        const size = await line(page).locator("> *").evaluate(node => Number.parseFloat(getComputedStyle(node).fontSize));
        expect(size, label).toBe(view.large ? 17 : 14);
        // The scan is slow, and the two phone widths differ only in how the line wraps.
        if (width === narrowest) await checkAccessibility(page, info, `/barcode-live-rematch-${width}-${view.name}-${state}`, theme);
        await captureAccessibility(page, info, `live-rematch-${theme}-${width}-${view.name}-${state}`, true);
      }
    }
    expect(fixture.errors).toEqual([]);
    expect(fixture.unexpectedRequests).toEqual([]);
    // The game key and both names stay in the browser: the request has no query string.
    expect(fixture.rematchRequests.length).toBeGreaterThan(0);
    expect(fixture.rematchRequests.every(request => request.authorization === "Bearer fixture-token" && request.query === "")).toBe(true);
  });
}

/** Where every part of the brief and what follows it sit, apart from what the line itself holds. */
const places = (page: Page) => page.locator("main").evaluate(main => Array.from(main.querySelectorAll<HTMLElement>("*"))
  .filter(part => !/rematch/i.test(part.closest("[role=status] > *")?.textContent ?? ""))
  .map(part => { const { left, top, width, height } = part.getBoundingClientRect(); return `${part.tagName} ${[left, top, width, height].map(Math.round).join(" ")}`; }));

test("Barcode live rematch: nothing moves when the answer arrives, whatever it is", async ({ page }, info) => {
  test.setTimeout(120_000);
  const fixture = await openBarcodeLiveRematchFixture(page);
  for (const width of widthsOf(info)) {
    await page.setViewportSize({ width, height: 900 });
    for (const view of views) for (const { state, says } of answers) {
      const label = `${width}px ${view.name} ${state}`;
      await fixture.showState(state, { ...view, hold: true });
      await expect(line(page), label).toHaveText(CHECKING);
      const before = await places(page);
      const answered = page.waitForEvent("requestfinished");
      fixture.answerRematch();
      await answered;
      await expect(line(page), label).toHaveText(says);
      expect(await places(page), label).toEqual(before);
    }
  }
  expect(fixture.errors).toEqual([]);
});

test("Barcode live rematch: every text size leaves room for the longest text", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile-360", "One explicit matrix covers every width");
  test.setTimeout(120_000);
  const fixture = await openBarcodeLiveRematchFixture(page);
  /** The height of the line at each width and text size. */
  const heights = async () => {
    const found: Record<string, number | undefined> = {};
    for (const size of ["100", "112.5", "125"]) for (const width of [320, 344, 360, 390, 640, 740, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(value => document.documentElement.setAttribute("data-text-size", value), size);
      found[`${width}px at ${size}%`] = (await line(page).boundingBox())?.height;
    }
    return found;
  };
  for (const view of views) {
    await fixture.showState("pending", view);
    const room = await heights();
    for (const { state } of looks) {
      await fixture.showState(state, view);
      expect(await heights(), `${view.name} ${state}`).toEqual(room);
    }
  }
});

test("Barcode live rematch: the line opens the last opponent's dossier when there is one", async ({ page }) => {
  const fixture = await openBarcodeLiveRematchFixture(page);
  for (const width of [320, 1280]) for (const view of views) {
    await page.setViewportSize({ width, height: 900 });
    await fixture.showState("possible", view);
    await expect(link(page)).toHaveAttribute("href", `/app/opponents/${PREVIOUS}`);
    expect((await link(page).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await fixture.showState("justNow", view);
    await expect(line(page)).toHaveText(words("seconds"));
    await expect(line(page).getByRole("link")).toHaveCount(0);
  }
  expect(fixture.errors).toEqual([]);
  expect(fixture.unexpectedRequests).toEqual([]);
});
