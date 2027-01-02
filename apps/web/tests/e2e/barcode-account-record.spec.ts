import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { captureAccessibility, checkAccessibility } from "./accessibility-check";
import { FACED, LABELS, OPPONENT, openBarcodeAccountRecordFixture } from "./barcode-account-record-fixture.mjs";

const TITLE = "Account record from SC2Pulse";
const FOOTNOTE = "These are account records, not proof of who played. Accounts can be shared and names change. Nothing here changes the gameplay comparison.";
const CHECKING = "Checking SC2Pulse…";
const UNLISTED = "SC2Pulse could not list this account's characters.";
const ALONE = "No other characters on this account.";
const HIDDEN = "SC2Pulse does not show this account.";
const SEEN = "This character's name in an uploaded replay.";

/** What the closed line says for each specimen, and what opens from it. Without `opens` there is nothing to open. */
const specimens: Array<{ state: string; line: string[]; opens?: string[]; never?: string[] }> = [
  { state: "full", line: ["Pro profile: DemoNimbus", "From SC2Pulse's community player list."], never: [UNLISTED, ALONE], opens: [
    "SC2Pulse pro profile: DemoNimbus", "Current name on SC2Pulse: NimbusLadder", "Battle.net account name: NimbusAccount",
    "NimbusMain · EU · peak 5120 MMR", "5033 MMR this season · Zerg · 412 games", "You have played this character 7 times",
    "NimbusKorea · KR · peak 4480 MMR", "not ranked this season · Protoss · 96 games", "NimbusOff · NA",
    "and 2 more with no readable name", "OldNimbus · 4 games · last seen", "Nimbus · 1 game · last seen", "Older names may be missing.",
  ] },
  { state: "long", line: ["Pro profile: Wolfeschlegelsteinhausenbergerdorffvoralternwarengewissenhaftschaferswessen", "From SC2Pulse's community player list."],
    opens: ["You have played this character 1,204 times", "9,876,543 games", "6990 MMR this season"] },
  { state: "partial", line: ["Also seen as OldNimbus", SEEN], opens: [CHECKING, "OldNimbus · 4 games · last seen"], never: [UNLISTED, ALONE] },
  { state: "waiting", line: [CHECKING] },
  { state: "barcodeAccount", line: ["No readable name", "This account's name is also a barcode."], opens: ["and 3 more with no readable name"], never: [ALONE] },
  // Hardly played, so no name for a list row, but the card that lists it says it on its closed line too.
  { state: "rarelyPlayed", line: ["Same account: NimbusOff", "Another character on the same Battle.net account."], opens: ["This account's name is also a barcode.", "NimbusOff · NA"], never: [ALONE, "No readable name"] },
  { state: "unlisted", line: ["No readable name", UNLISTED], opens: [UNLISTED], never: [ALONE, "Current name on SC2Pulse"] },
  { state: "hidden", line: ["Also seen as OldNimbus", SEEN], opens: [HIDDEN, "OldNimbus · 2 games"], never: [UNLISTED, ALONE] },
  { state: "hiddenNameless", line: ["No readable name", HIDDEN], opens: [HIDDEN], never: [UNLISTED, ALONE] },
  { state: "alone", line: ["Account: SoloAccount", "Battle.net account name, not proof of identity."], opens: ["Battle.net account name: SoloAccount", ALONE], never: [UNLISTED] },
  { state: "unknown", line: ["Also seen as OldNimbus", SEEN], opens: ["SC2Pulse has no record of this character.", "OldNimbus · 3 games"] },
  // Asked for again first: what it says in the end is checked below.
  { state: "unavailable", line: [CHECKING] },
  { state: "unsupported", line: ["No account record", "SC2Pulse does not track this region."] },
  { state: "notBarcode", line: ["Last seen under another name", "Open the opponent's page to see its newest name."] },
  // A removed profile must not be told from the two after it, so all three read the same.
  { state: "withheld", line: ["Account details are not available."] },
  { state: "malformed", line: ["Account details are not available."] },
  { state: "refused", line: ["Account details are not available."] },
];
/** The states that look different. The others differ from one of these only in their words, so the accessibility scan skips them. */
const looks = ["full", "long", "waiting", "rarelyPlayed", "unlisted", "alone", "unsupported", "withheld"];
const chipText = ["Pro profile: DemoNimbus", "Now named NimbusLadder", "Same account: NimbusMain", "Also seen as OldNimbus", "Account: NimbusAccount"];

const card = (page: Page) => page.getByRole("region", { name: TITLE, exact: true });
/** The line that is always there: what opens the record, or a plain line when there is nothing to open. */
const ROW = ":scope > details > summary, :scope > div:last-child";
const row = (page: Page) => card(page).locator(ROW);
const widthsOf = (info: TestInfo) => (info.project.name === "mobile-360" ? [320, 390] : [info.project.name === "tablet-768" ? 768 : 1280]);

/** Text that leaves its box, is cut off, or widens the page. Only a name on the closed line may end in an ellipsis. */
async function layoutFaults(page: Page, box: Locator) {
  return box.evaluate((element, rowSelector) => {
    const faults: string[] = [], line = element.querySelector(rowSelector) as HTMLElement;
    const leaves = (inner: DOMRect, outer: DOMRect) => inner.left < outer.left - 0.5 || inner.right > outer.right + 0.5
      || inner.top < outer.top - 0.5 || inner.bottom > outer.bottom + 0.5;
    const named = (node: Element) => (node.textContent ?? "").trim().slice(0, 40);
    for (const part of Array.from(line.querySelectorAll("span,svg"))) {
      if (leaves(part.getBoundingClientRect(), line.getBoundingClientRect())) faults.push(`${named(part)}: leaves the closed line`);
    }
    for (const node of Array.from(element.querySelectorAll<HTMLElement>("h2,h3,p,dt,dd,li,a,time"))) {
      if (!node.checkVisibility() || node.matches(".sr-only")) continue;
      const style = getComputedStyle(node), range = document.createRange();
      if (style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none") faults.push(`${named(node)}: cut off`);
      range.selectNodeContents(node);
      if (Array.from(range.getClientRects()).some(rect => leaves(rect, element.getBoundingClientRect()))) faults.push(`${named(node)}: leaves the card`);
    }
    if (document.documentElement.scrollWidth > innerWidth) faults.push("the page scrolls sideways");
    return faults;
  }, ROW);
}

/** Every chip sits inside its row, whatever the name's length, and says where its name comes from. */
async function chipFaults(page: Page) {
  return page.locator("[data-chip-row]").evaluateAll(rows => rows.flatMap((item, index) => {
    const outer = item.getBoundingClientRect(), chip = item.querySelector<HTMLElement>("[title]");
    if (!chip) return [`row ${index}: no chip`];
    const inner = chip.getBoundingClientRect(), text = chip.firstElementChild as HTMLElement;
    const spills = chip.scrollWidth > chip.clientWidth + 1 || (text.scrollWidth > text.clientWidth && getComputedStyle(text).textOverflow !== "ellipsis");
    return [
      ...(inner.left < outer.left - 0.5 || inner.right > outer.right + 0.5 || inner.height > 28 ? [`row ${index}: chip leaves its row`] : []),
      ...(spills ? [`row ${index}: the name spills out of the chip`] : []),
    ];
  }));
}

async function expectSpecimen(page: Page, { line, opens, never }: (typeof specimens)[number], label: string) {
  const region = card(page);
  await expect(region.getByRole("heading", { level: 2, name: TITLE, exact: true }), label).toBeVisible();
  await expect(row(page), label).toHaveText(line.join(""));
  await expect(region.getByRole("status"), label).toHaveText(line.join(". "));
  expect(await layoutFaults(page, region), `${label} closed`).toEqual([]);
  await expect(region.locator("summary"), label).toHaveCount(opens ? 1 : 0);
  if (opens) {
    await expect(region.getByText(FOOTNOTE), label).toBeHidden();
    await row(page).click();
    await expect(region.getByText(FOOTNOTE), label).toBeVisible();
    for (const text of opens) await expect(region.locator("details > div"), label).toContainText(text);
    expect(await layoutFaults(page, region), `${label} open`).toEqual([]);
  }
  for (const text of never ?? []) await expect(region, label).not.toContainText(text);
  // No BattleTag number, no handle, no stray placeholder.
  await expect(region, label).not.toContainText(/#\d|-S2-|undefined|null|NaN/);
}

for (const theme of ["light", "dark"] as const) {
  test(`Barcode account record ${theme}: every answer reads plainly and stays inside the card`, async ({ page }, info) => {
    test.setTimeout(240_000);
    const fixture = await openBarcodeAccountRecordFixture(page, { theme });
    const [narrowest] = widthsOf(info);
    for (const width of widthsOf(info)) {
      await page.setViewportSize({ width, height: 900 });
      for (const specimen of specimens) {
        const label = `${theme} ${width}px ${specimen.state}`;
        await fixture.showState(specimen.state);
        await expectSpecimen(page, specimen, label);
        expect(await chipFaults(page), label).toEqual([]);
        if (width === narrowest && looks.includes(specimen.state)) await checkAccessibility(page, info, `/barcode-account-record-${width}-${specimen.state}`, theme);
        await captureAccessibility(page, info, `account-record-${theme}-${width}-${specimen.state}`, true);
      }
    }
    expect(fixture.errors).toEqual([]);
    expect(fixture.unexpectedRequests).toEqual([]);
    expect(fixture.recordRequests.every(request => request.authorization === "Bearer fixture-token")).toBe(true);
  });
}

/** Where the card, its closed line and what follows the card sit. */
const places = async (page: Page) => Promise.all(
  [card(page), row(page), page.getByRole("region", { name: "Opponents list chips", exact: true })].map(part => part.boundingBox()),
);

test("Barcode account record: nothing moves when the answer arrives, whatever it is", async ({ page }, info) => {
  test.setTimeout(120_000);
  const fixture = await openBarcodeAccountRecordFixture(page);
  for (const width of widthsOf(info)) {
    await page.setViewportSize({ width, height: 900 });
    for (const { state, line } of specimens) {
      await fixture.showState(state, { hold: true });
      await expect(card(page), `${width}px ${state}`).toHaveAttribute("aria-busy", "true");
      await expect(row(page), `${width}px ${state}`).toHaveText(CHECKING);
      const before = await places(page);
      fixture.answerRecord();
      await expect(card(page), `${width}px ${state}`).not.toHaveAttribute("aria-busy");
      await expect(row(page), `${width}px ${state}`).toHaveText(line.join(""));
      expect(await places(page), `${width}px ${state}`).toEqual(before);
    }
  }
  expect(fixture.errors).toEqual([]);
});

test("Barcode account record: every text size leaves room for the longest line", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile-360", "One explicit matrix covers every width");
  test.setTimeout(120_000);
  const fixture = await openBarcodeAccountRecordFixture(page);
  /** The height of the closed line at each width and text size. */
  const heights = async () => {
    const found: Record<string, number | undefined> = {};
    for (const size of ["100", "112.5", "125"]) for (const width of [320, 344, 360, 390, 640, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(value => document.documentElement.setAttribute("data-text-size", value), size);
      found[`${width}px at ${size}%`] = (await row(page).boundingBox())?.height;
    }
    return found;
  };
  await fixture.showState("waiting");
  const room = await heights();
  // Two small lines of text on a phone, one where the card is wide enough for it.
  expect([room["390px at 100%"], room["768px at 100%"]]).toEqual([72, 60]);
  for (const { state } of specimens) {
    await fixture.showState(state);
    expect(await heights(), state).toEqual(room);
  }
});

test("Barcode account record: without an answer from SC2Pulse it asks three more times, then says so in place", async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.install();
  const fixture = await openBarcodeAccountRecordFixture(page);
  await page.setViewportSize({ width: 320, height: 900 });
  await fixture.showState("unavailable");
  await expect(row(page)).toHaveText(CHECKING);
  const before = await places(page);
  for (const [index, wait] of [2_000, 5_000, 10_000].entries()) {
    await page.clock.runFor(wait);
    // A jump made before the last answer was drawn is too early. The page's clock keeps going, so the request still comes.
    await expect.poll(() => fixture.recordRequests.length, { timeout: wait + 10_000 }).toBe(index + 2);
  }
  await expect(row(page)).toHaveText("No answer from SC2PulseSC2Pulse may be down or busy. Try again later.");
  await expect(card(page).getByRole("status")).toHaveText("No answer from SC2Pulse. SC2Pulse may be down or busy. Try again later.");
  expect(await places(page)).toEqual(before);
  await page.clock.runFor(120_000);
  expect(fixture.recordRequests).toHaveLength(4);
});

test("Barcode account record: it opens and closes from the keyboard, and starts closed", async ({ page }) => {
  const fixture = await openBarcodeAccountRecordFixture(page);
  await fixture.showState("full");
  const details = card(page).locator("details");
  await expect(details).not.toHaveAttribute("open");
  await page.keyboard.press("Tab");
  await expect(row(page)).toBeFocused();
  expect((await row(page).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("open");
  await page.keyboard.press("Space");
  await expect(details).not.toHaveAttribute("open");
});

test("Barcode account record: a played character links to its dossier with a full-size target", async ({ page }) => {
  const fixture = await openBarcodeAccountRecordFixture(page);
  await fixture.showState("full");
  await row(page).click();
  const link = card(page).getByRole("link", { name: "You have played this character 7 times" });
  await expect(link).toHaveAttribute("href", `/app/opponents/${FACED}`);
  expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  // Only a character the player has faced is a link; the opponent's own handle is never one.
  await expect(card(page).getByRole("link")).toHaveCount(1);
  await expect(page.locator(`a[href*="${OPPONENT}"]`)).toHaveCount(0);
});

test("Barcode account record: the list chips name their source and keep their row", async ({ page }) => {
  const fixture = await openBarcodeAccountRecordFixture(page);
  await fixture.showState("alone");
  const rows = page.locator("[data-chip-row]");
  await expect(rows).toHaveCount(LABELS.length);
  for (const [index, text] of chipText.entries()) {
    await expect(rows.nth(index)).toContainText(text);
    await expect(rows.nth(index).locator("[title]")).toHaveAttribute("title", /SC2Pulse|Battle\.net|replay/);
  }
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await chipFaults(page), `${width}px`).toEqual([]);
  }
});
