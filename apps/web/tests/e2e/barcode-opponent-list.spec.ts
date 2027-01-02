import { expect, test, type Page } from "@playwright/test";
import { captureAccessibility, checkAccessibility } from "./accessibility-check";
import { ROW, openBarcodeOpponentListFixture } from "./barcode-opponent-list-fixture.mjs";

/** An account chip is told from the "Revealed as" chip by its hover text. */
const CHIP_TITLES = [
  "From SC2Pulse's community player list.",
  "This character's current name on SC2Pulse.",
  "Another character on the same Battle.net account.",
  "This character's name in an uploaded replay.",
  "Battle.net account name, not proof of identity.",
];
const CHIPS = CHIP_TITLES.map(title => `[title="${title}"]`).join(",");
/** Every chip with a name in it, whoever says it. */
const NAMED_CHIPS = `${CHIPS},[title="Revealed on SC2Pulse"],[title="Confirmed by an admin"]`;

/** Every row of the list in order: the name on its link, its account chip, and any other text it must keep. */
const expected: Array<{ name: string; chip: string | null; keeps?: string }> = [
  { name: ROW.pro.name, chip: "Pro profile: DemoNimbus" },
  { name: ROW.long.name, chip: "Account: Wolfeschlegelstein" },
  { name: ROW.twinA.name, chip: "Same account: SampleWalker" },
  { name: ROW.twinA.name, chip: "Same account: SampleWalker" },
  { name: ROW.twinB.name, chip: "Also seen as OldQuill" },
  { name: ROW.revealed.name, chip: null, keeps: "Revealed as DemoNimbus" },
  { name: ROW.confirmed.name, chip: null, keeps: "Confirmed as SampleQuill" },
  { name: ROW.readable.name, chip: null },
  { name: ROW.unlabelled.name, chip: null },
];
/** The other places a name stands. The pair on one account is one opponent there, and the most played. */
const elsewhere = [
  { region: "Rivalries", chips: ["Same account: SampleWalker", "Same account: SampleWalker"], keeps: [] },
  { region: "Opponent MMR impact", chips: ["Account: Wolfeschlegelstein"], keeps: ["Revealed as DemoNimbus"] },
  { region: "Starred rivals", chips: ["Pro profile: DemoNimbus", "Account: Wolfeschlegelstein", "Same account: SampleWalker"], keeps: ["Revealed as DemoNimbus", "Confirmed as SampleQuill"] },
];
const chipCount = expected.filter(row => row.chip).length + elsewhere.flatMap(place => place.chips).length;

const isPhone = (width: number) => width < 768;
const rows = (page: Page, phone: boolean) => (phone
  ? page.getByRole("list", { name: "Opponent history", exact: true }).locator("> li")
  : page.getByRole("table", { name: "Opponent history", exact: true }).locator("tbody > tr"));

/** A chip that leaves its card or name cell, is not under the name, or is cut although its label is short. */
async function listFaults(page: Page, phone: boolean) {
  return rows(page, phone).evaluateAll((list, { chips, phone: cards }) => {
    const faults: string[] = [];
    for (const [index, row] of list.entries()) {
      const box = (cards ? row : row.querySelector("td") as HTMLElement).getBoundingClientRect();
      const name = (row.querySelector("a") as HTMLElement).getBoundingClientRect();
      if (name.width < 48) faults.push(`row ${index}: the name is squeezed out`);
      for (const button of Array.from(row.querySelectorAll("td:first-child button"))) {
        if (button.getBoundingClientRect().right > box.right + 0.5) faults.push(`row ${index}: a button leaves the name cell`);
      }
      for (const chip of Array.from(row.querySelectorAll<HTMLElement>(chips))) {
        const inner = chip.getBoundingClientRect();
        const leaves = inner.left < box.left - 0.5 || inner.right > box.right + 0.5 || inner.top < box.top - 0.5 || inner.bottom > box.bottom + 0.5;
        if (leaves) faults.push(`row ${index}: the chip leaves its ${cards ? "card" : "name cell"}`);
        const text = chip.firstElementChild as HTMLElement;
        if ((text.textContent ?? "").length < 30 && text.scrollWidth > text.clientWidth) faults.push(`row ${index}: a short label is cut`);
        if (!cards && (inner.top < name.bottom - 0.5 || Math.abs(inner.left - name.left) > 0.5)) faults.push(`row ${index}: the chip is not under the name`);
      }
    }
    return faults;
  }, { chips: CHIPS, phone });
}

/** Anywhere on the page: a chip that wraps, spills, is cut although its label is short or without an ellipsis, or leaves the card
 *  it stands in. In a card with less than 13rem for its text, like two side by side on a phone, a chip may take a second line. */
async function chipFaults(page: Page) {
  return page.locator("main").evaluate((main, chips) => {
    const faults: string[] = [], rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    for (const chip of Array.from(main.querySelectorAll<HTMLElement>(chips))) {
      const inner = chip.getBoundingClientRect(), text = chip.firstElementChild as HTMLElement;
      const outer = chip.closest("article,button,li,td,[aria-label=Rivalries] a")?.getBoundingClientRect(), named = text.textContent?.slice(0, 30);
      const card = chip.closest<HTMLElement>("[class*=container-type]");
      const isNarrow = card !== null && card.clientWidth - 2 * parseFloat(getComputedStyle(card).paddingLeft) <= 13 * rem;
      if (inner.height > (isNarrow ? 2.5 : 1.75) * rem) faults.push(`${named}: wraps`);
      if ((text.textContent ?? "").length < 30 && (text.scrollHeight > text.clientHeight + 1 || text.scrollWidth > text.clientWidth)) faults.push(`${named}: cut although it is short`);
      if (chip.scrollWidth > chip.clientWidth + 1) faults.push(`${named}: spills out of the chip`);
      if (text.scrollWidth > text.clientWidth && getComputedStyle(text).textOverflow !== "ellipsis") faults.push(`${named}: cut without an ellipsis`);
      if (!outer || inner.left < outer.left - 0.5 || inner.right > outer.right + 0.5 || inner.bottom > outer.bottom + 0.5) faults.push(`${named}: leaves its card`);
    }
    if (document.documentElement.scrollWidth > innerWidth) faults.push("the page scrolls sideways");
    return faults;
  }, NAMED_CHIPS);
}

async function expectRows(page: Page, phone: boolean, label: string) {
  const list = rows(page, phone);
  await expect(list, label).toHaveCount(expected.length);
  for (const [index, row] of expected.entries()) {
    const entry = list.nth(index), where = `${label} row ${index}`;
    await expect(entry.getByRole("link", { name: row.name, exact: !phone }).first(), where).toBeVisible();
    await expect(entry.locator(CHIPS), where).toHaveCount(row.chip ? 1 : 0);
    if (row.chip) await expect(entry.locator(CHIPS), where).toContainText(row.chip);
    if (row.keeps) await expect(entry, where).toContainText(row.keeps);
  }
  for (const place of elsewhere) {
    const region = page.getByRole("region", { name: place.region, exact: true });
    await expect(region.locator(CHIPS), `${label} ${place.region}`).toContainText(place.chips);
    for (const text of place.keeps) await expect(region.getByText(text, { exact: true }), `${label} ${place.region}`).toBeVisible();
  }
  // A label the API should never send for a readable row, a handle and a BattleTag number stay out.
  await expect(page.locator("main"), label).not.toContainText(/NeverShown|#\d{3,}|undefined|NaN/);
  expect(await listFaults(page, phone), label).toEqual([]);
  expect(await chipFaults(page), label).toEqual([]);
}

for (const theme of ["light", "dark"] as const) {
  test(`Barcode opponent list ${theme}: each barcode shows its account chip under its name`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const fixture = await openBarcodeOpponentListFixture(page, { theme });
    const widths = info.project.name === "mobile-360" ? [320, 360, 390] : [info.project.name === "tablet-768" ? 768 : 1280];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await fixture.showState("labelled");
      await expectRows(page, isPhone(width), `${theme} ${width}px`);
      await checkAccessibility(page, info, `/barcode-opponent-list-${width}`, theme);
      await captureAccessibility(page, info, `opponent-list-${theme}-${width}`, true);
    }
    expect(fixture.errors).toEqual([]);
    expect(fixture.unexpectedRequests).toEqual([]);
    // One request per visit for the whole page, signed in, with nothing about the list in its address.
    expect(fixture.labelRequests).toEqual(widths.map(() => ({ state: "labelled", query: "", authorization: "Bearer fixture-token" })));
  });
}

/** Every label is whole, also when the MMR leaders are two others. */
async function expectWholeNames(page: Page, fixture: { load: (what: string) => Promise<void> }, label: string) {
  const leaders = page.getByRole("region", { name: "Opponent MMR impact", exact: true }).locator(NAMED_CHIPS);
  for (const [which, chips] of [["both leaders", [/^Account: /, /^Revealed as /]], ["other leaders", [/^Same account: /, /^Confirmed as /]]] as const) {
    await fixture.load(which);
    await expect(leaders, `${label}: ${which}`).toHaveText([...chips]);
    expect(await chipFaults(page), `${label}: ${which}`).toEqual([]);
  }
}

test("Barcode opponent list: a name is whole wherever it stands, also with larger text", async ({ page }, info) => {
  const fixture = await openBarcodeOpponentListFixture(page);
  // Two leaders stand side by side from about 584 px on, each in less room than one has on a phone.
  const widths = { "mobile-360": [320, 344, 360, 390], "tablet-768": [584, 640, 665, 768] }[info.project.name] ?? [1024, 1280];
  for (const width of widths) for (const size of ["100", "125"]) {
    await page.setViewportSize({ width, height: 900 });
    await fixture.showState("labelled");
    await page.evaluate(value => document.documentElement.setAttribute("data-text-size", value), size);
    await expectWholeNames(page, fixture, `${width}px at ${size}%`);
  }
  expect(fixture.errors).toEqual([]);
});

test("Barcode opponent list: the labels are whole on a phone that lays the page out 980 px wide", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile-360", "Phones only.");
  // The app's shell tells the list about such a phone. Without a shell here, the list's own question is answered instead.
  await page.addInitScript(() => {
    const ask = window.matchMedia.bind(window);
    window.matchMedia = query => (query === "(max-width: 767px)" ? ask("all") : ask(query));
  });
  const fixture = await openBarcodeOpponentListFixture(page);
  await page.setViewportSize({ width: 980, height: 2120 });
  // The shell's text size there: 4% of the width, and 5% with the largest text (globals.css, data-wide-phone).
  for (const percent of [4, 5]) {
    await fixture.showState("labelled");
    await page.addStyleTag({ content: `html { font-size: ${9.8 * percent}px !important; } main { padding: 1.5rem !important; }` });
    await expect(page.locator(CHIPS)).toHaveCount(chipCount);
    await expect(rows(page, true)).toHaveCount(expected.length);
    await expectWholeNames(page, fixture, `${percent}%`);
  }
  expect(fixture.errors).toEqual([]);
});

/** Where every part of the page sits, apart from the chips themselves. */
const places = (page: Page) => page.locator("main").evaluate((main, chips) => Array.from(main.querySelectorAll<HTMLElement>("*"))
  .filter(part => !part.closest(chips))
  .map(part => { const { left, top, width, height } = part.getBoundingClientRect(); return `${part.tagName} ${[left, top, width, height].map(Math.round).join(" ")}`; }), CHIPS);

test("Barcode opponent list: nothing moves when the labels arrive", async ({ page }, info) => {
  const fixture = await openBarcodeOpponentListFixture(page);
  const widths = { "mobile-360": [320, 360, 390], "tablet-768": [768, 820] }[info.project.name] ?? [1024, 1280];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await fixture.showState("labelled", { hold: true });
    await expect(rows(page, isPhone(width))).toHaveCount(expected.length);
    await expect(page.locator(CHIPS)).toHaveCount(0);
    const before = await places(page);
    fixture.answerLabels();
    await expect(page.locator(CHIPS)).toHaveCount(chipCount);
    const after = await places(page);
    expect(after, `${width}px`).toHaveLength(before.length);
    expect(after.flatMap((place, index) => (place === before[index] ? [] : [`${before[index]} -> ${place}`])), `${width}px`).toEqual([]);
  }
});

/** What the MMR leaders can say once everything is in, by what was found. */
const answers: Array<[string, RegExp]> = [
  ["both leaders", /^-51$/],
  ["one leader", /^No net MMR losses in this range\.$/],
  ["no leaders", /^No verified opponent MMR pairs match the current filters yet\.$/],
  ["capped", /^Grouped MMR leaders need the complete opponent history\./],
  ["no answer", /^The verified MMR impact is temporarily unavailable\.$/],
];

test("Barcode opponent list: the list stays put from the first paint to the last answer, whatever it is", async ({ page }, info) => {
  test.setTimeout(120_000);
  const fixture = await openBarcodeOpponentListFixture(page);
  // From 640 px two leaders stand side by side, in their narrowest cards.
  const widths = { "mobile-360": [320, 360, 390], "tablet-768": [640, 768, 820] }[info.project.name] ?? [1024, 1280];
  for (const width of widths) for (const state of ["labelled", "readable"]) for (const size of ["100", "125"]) {
    const label = `${width}px ${state} at ${size}%`;
    await page.setViewportSize({ width, height: 900 });
    await fixture.showState(state, { loaded: "nothing" });
    await page.evaluate(value => document.documentElement.setAttribute("data-text-size", value), size);
    const strip = page.getByRole("region", { name: "Rivalries", exact: true });
    const leaders = page.getByRole("region", { name: "Opponent MMR impact", exact: true });
    const places = async () => Promise.all([strip, leaders].map(async part => {
      const { y, height } = await part.boundingBox() ?? { y: -1, height: -1 };
      return [Math.round(y), Math.round(height)];
    }));
    await expect(strip.getByText("Waiting for complete history"), label).toHaveCount(4);
    const before = await places();
    await fixture.load("first page");
    await expect(rows(page, isPhone(width)).first().getByRole("link").first(), label).toBeVisible();
    await expect(leaders.getByText("Still loading…"), label).toBeVisible();
    expect(await places(), `${label}: first page`).toEqual(before);
    for (const [answer, shown] of answers) {
      await fixture.load(answer);
      await expect(strip.getByRole("link").first(), `${label}: ${answer}`).toBeVisible();
      await expect(leaders.getByText(shown), `${label}: ${answer}`).toBeVisible();
      await expect(leaders.getByText("Respects global filters"), `${label}: ${answer}`).toBeVisible();
      expect(await places(), `${label}: ${answer}`).toEqual(before);
    }
  }
  expect(fixture.errors).toEqual([]);
});

test("Barcode opponent list: no label means no chip, and a list with no barcode never asks", async ({ page }, info) => {
  const fixture = await openBarcodeOpponentListFixture(page);
  const phone = info.project.name === "mobile-360";
  await fixture.showState("unlabelled");
  await expect(rows(page, phone)).toHaveCount(expected.length);
  await expect(page.locator(CHIPS)).toHaveCount(0);
  await expect(rows(page, phone).getByText("Revealed as DemoNimbus")).toBeVisible();
  expect(fixture.labelRequests).toHaveLength(1);

  await fixture.showState("readable");
  await expect(rows(page, phone)).toHaveCount(1);
  await expect(page.locator(CHIPS)).toHaveCount(0);
  expect(fixture.labelRequests).toHaveLength(1);
  expect(fixture.errors).toEqual([]);
  expect(fixture.unexpectedRequests).toEqual([]);
});
