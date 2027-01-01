import { expect, test, type Locator, type Page } from "@playwright/test";
import { openOpponentsFixture } from "./opponents-fixture.mjs";

// A scaled phone can pass scrollWidth <= innerWidth while the right side of
// the app is off screen. Measure against the part the user can actually see.
async function fits(element: Locator, vertical = false) {
  await expect(element).toBeVisible();
  await expect.poll(() => element.evaluate((node, checkHeight) => {
    const rect = node.getBoundingClientRect();
    const view = window.visualViewport!;
    return rect.width > 0 && rect.left >= view.offsetLeft - 1
      && rect.right <= view.offsetLeft + view.width + 1
      && (!checkHeight || (rect.top >= view.offsetTop - 1 && rect.bottom <= view.offsetTop + view.height + 1));
  }, vertical)).toBe(true);
}

// Locator.tap auto-scrolls the layout viewport even for fixed controls.
// Tap at the displayed coordinates so a panned visual viewport stays put.
async function tapVisible(control: Locator) {
  // Chromium delivers the scroll and visual viewport offsets on separate frames.
  await control.page().evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await fits(control, true);
  const box = (await control.boundingBox())!;
  await control.page().touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

// A real finger drag pans a scaled visual viewport before scrolling the
// document. Calling scrollTo alone misses that phase of the gesture.
async function checkTabBarDuringSwipes(page: Page) {
  const session = await page.context().newCDPSession(page);
  const tabs = page.getByRole("navigation", { name: "Quick sections" });
  const measure = () => tabs.evaluate(bar => {
    const view = window.visualViewport!;
    const rect = bar.getBoundingClientRect();
    return {
      top: rect.top,
      gap: view.height + view.offsetTop - rect.bottom,
      content: document.querySelector("main")!.getBoundingClientRect().top - view.offsetTop,
    };
  });
  const initial = await measure();
  for (const direction of [-1, 1]) {
    const start = direction === -1 ? 610 : 210;
    const touch = (y: number) => [{ x: 175, y }];
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touch(start) });
    const before = await measure();
    for (let step = 1; step <= 10; step++) {
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touch(start + direction * 40 * step) });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      const current = await measure();
      expect(Math.abs(current.gap)).toBeLessThan(1);
      // Even between frames the bar must not need a scroll-driven correction.
      expect(Math.abs(current.top - initial.top)).toBeLessThan(1);
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    expect(((await measure()).content - before.content) * direction).toBeGreaterThan(100);
  }
  await session.detach();
}

async function checkPhone(page: Page) {
  const tabs = page.getByRole("navigation", { name: "Quick sections" });
  const more = tabs.getByRole("button", { name: "More", exact: true });
  const history = page.getByRole("list", { name: "Opponent history" });
  await expect(history.getByRole("listitem")).toHaveCount(4);
  await fits(page.getByRole("main"));
  await fits(page.getByRole("note", { name: "Current filters" }));
  await fits(page.getByRole("textbox", { name: "Search opponents" }));
  await fits(page.getByRole("button", { name: "Lost to most" }));
  await fits(page.getByRole("radiogroup", { name: "Minimum games preset" }));
  await fits(page.getByRole("combobox", { name: "Filter opponents by MMR impact" }));
  await fits(page.getByRole("heading", { name: "Hot rematch" }));
  await fits(history);
  await fits(tabs.getByRole("link", { name: "Today" }), true);
  await fits(more, true);
  await expect.poll(() => more.evaluate(node => node.getBoundingClientRect().height * window.visualViewport!.scale)).toBeGreaterThanOrEqual(44);
  const filters = page.getByRole("button", { name: /^Filters/ });
  await fits(filters);
  await tapVisible(filters);
  const sheet = page.getByRole("dialog", { name: "Filters", exact: true });
  await fits(sheet, true);
  await tapVisible(sheet.getByRole("button", { name: "Done", exact: true }));
  await expect(sheet).toBeHidden();
  const trigger = page.locator("summary").filter({ hasText: /^Columns$/ });
  await trigger.evaluate(node => node.scrollIntoView({ block: "center" }));
  await tapVisible(trigger);
  const columns = page.getByRole("group", { name: "Opponent columns" });
  await fits(columns, true);
  await expect.poll(async () => {
    const panel = (await columns.boundingBox())!;
    return panel.y + panel.height <= (await tabs.boundingBox())!.y + 1;
  }).toBe(true);
  await tapVisible(trigger);
  await expect(columns).toBeHidden();
  const sort = page.getByRole("combobox", { name: "Sort opponents" });
  await sort.selectOption("name");
  await expect(sort).toHaveValue("name");
  await history.getByRole("listitem").last().scrollIntoViewIfNeeded();
  const scroller = page.locator("[data-app-scroll], body:not(:has([data-app-scroll]))");
  const position = () => history.evaluate(list => list.getBoundingClientRect().top);
  const before = await position();
  await tapVisible(more);
  const menu = page.getByRole("dialog", { name: "More sections" });
  await fits(menu, true);
  await expect(scroller).toHaveCSS("overflow-y", "hidden");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(scroller).not.toHaveCSS("overflow-y", "hidden");
  await expect.poll(position).toBeCloseTo(before, 0);
}

for (const [name, width, viewport, size] of [
  ["narrow phone", 320, undefined, "100"],
  ["phone with larger text", 360, undefined, "125"],
  ["wide page scaled to fit", 412, "width=980", "100"],
  ["partially visible wide page", 412, "width=980,initial-scale=0.67", "100"],
] as const) {
  test(`Opponents fits a ${name}`, async ({ browser, browserName }, info) => {
    test.skip(info.project.name !== "mobile-360" || browserName !== "chromium", "Run mobile emulation once");
    const context = await browser.newContext({ viewport: { width, height: 804 }, isMobile: true, hasTouch: true });
    try {
      const page = await context.newPage();
      const evidence = await openOpponentsFixture(page, "light", viewport);
      if (size !== "100") await page.locator("html").evaluate((root, value) => root.setAttribute("data-text-size", value), size);
      await checkPhone(page);
      expect(evidence.errors).toEqual([]);
      expect(evidence.unexpectedRequests).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

for (const viewport of ["width=device-width,initial-scale=1", "width=980,initial-scale=0.67"]) {
  test(`Bottom tabs stay anchored during swipes with ${viewport}`, async ({ browser, browserName }, info) => {
    test.skip(info.project.name !== "mobile-360" || browserName !== "chromium", "Requires Chromium touch emulation");
    const context = await browser.newContext({ viewport: { width: 412, height: 804 }, isMobile: true, hasTouch: true });
    try {
      const page = await context.newPage();
      const evidence = await openOpponentsFixture(page, "light", viewport);
      await checkTabBarDuringSwipes(page);
      expect(evidence.errors).toEqual([]);
      expect(evidence.unexpectedRequests).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test("Opponents retains the full table on a tablet and desktop", async ({ page }, info) => {
  test.skip(info.project.name === "mobile-360", "Checked with touch emulation");
  const evidence = await openOpponentsFixture(page, "dark");
  await expect(page.getByRole("table", { name: "Opponent history" })).toBeVisible();
  await expect(page.getByText("Date range", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(evidence.errors).toEqual([]);
  expect(evidence.unexpectedRequests).toEqual([]);
});
