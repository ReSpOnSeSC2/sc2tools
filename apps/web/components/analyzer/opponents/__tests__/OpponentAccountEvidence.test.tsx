import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULT_APPEARANCE, resetAppearanceForTests, setStoredAppearance } from "@/lib/appearance";
import type { AccountLabelSource, AccountNameKind, ReadyAccountRecord } from "@/lib/opponentAccountRecord";
import {
  BARCODE,
  HANDLE,
  OTHER_HANDLE,
  bareReadyRecord,
  character,
  facedCharacter,
  readyRecord,
  seenName,
  unresolvedRecord,
} from "@/lib/__tests__/opponentAccountRecord.fixture";
import { OpponentAccountEvidence } from "../OpponentAccountEvidence";

const useApiMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/clientApi", () => ({ useApi: useApiMock }));
// The dates below are written for one language and one clock, whatever this computer uses.
const zone = vi.hoisted(() => { const previous = process.env.TZ; process.env.TZ = "America/Los_Angeles"; return previous; });
afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

const TITLE = "Account record from SC2Pulse";
const FOOTNOTE = "These are account records, not proof of who played. Accounts can be shared and names change. Nothing here changes the gameplay comparison.";
const CHARACTERS = "Other characters on this Battle.net account";
const SEEN = "Also seen on this character";
const NOTES = {
  barcode: "This account's name is also a barcode.",
  unnamed: "SC2Pulse has no readable name for this account.",
  hidden: "SC2Pulse does not show this account.",
  unlisted: "SC2Pulse could not list this account's characters.",
  alone: "No other characters on this account.",
};

beforeEach(() => {
  vi.clearAllMocks();
  setStoredAppearance({ ...DEFAULT_APPEARANCE, locale: "en-US" });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetAppearanceForTests();
});

/** Render the card for a barcode opponent whose record request answered `data`. */
function showRecord(data: unknown) {
  useApiMock.mockReturnValue({ data, error: undefined, isLoading: false, mutate: vi.fn().mockResolvedValue(data) });
  return render(<OpponentAccountEvidence pulseId={HANDLE} name={BARCODE} />);
}

function card() {
  return screen.getByRole("region", { name: TITLE });
}

/** The closed card's line: what is known, then where it comes from or why there is nothing. */
function closedLine() {
  const row = card().querySelector("summary") ?? card().lastElementChild;
  return Array.from(row?.querySelector("span")?.children ?? [], (part) => part.textContent);
}

/** What opens from the closed line. */
function opened() {
  return within(card().querySelector("details > div") as HTMLElement);
}

/** One labelled fact as the reader sees it: "label: value", then its helper line. */
function fact(label: string) {
  const term = screen.getByText(`${label}:`);
  const [value, help] = Array.from(term.parentElement?.querySelectorAll("dd") ?? [], (node) => node.textContent);
  return { line: `${term.textContent}${value}`, help: help ?? null };
}

function listUnder(heading: string) {
  return screen.getByRole("heading", { level: 3, name: heading }).parentElement?.querySelector("ul");
}

/** The character rows, each as the text of its lines. */
function characterRows() {
  return Array.from(listUnder(CHARACTERS)?.children ?? [], (row) => (
    row.children.length ? Array.from(row.children, (line) => line.textContent) : [row.textContent]
  ));
}

/** The names seen on this character, each row as one line of text. */
function seenRows() {
  return Array.from(listUnder(SEEN)?.children ?? [], (row) => row.textContent);
}

function accountOf(kind: AccountNameKind, overrides: Partial<ReadyAccountRecord> = {}) {
  return readyRecord({ account: { kind, name: null }, ...overrides });
}

const SOURCES: readonly (readonly [AccountLabelSource, string, string])[] = [
  ["pro", "Pro profile: DemoNimbus", "From SC2Pulse's community player list."],
  ["current_name", "Now named DemoNimbus", "This character's current name on SC2Pulse."],
  ["character", "Same account: DemoNimbus", "Another character on the same Battle.net account."],
  ["seen_name", "Also seen as DemoNimbus", "This character's name in an uploaded replay."],
  ["account", "Account: DemoNimbus", "Battle.net account name, not proof of identity."],
];

test.each(SOURCES)("closed, the card shows the best name and that it is a %s name", (source, line, why) => {
  showRecord(readyRecord({ label: { name: "DemoNimbus", source } }));
  expect(closedLine()).toEqual([line, why]);
  const more = card().querySelector("details");
  expect(more?.open).toBe(false);
  // Safari draws its own triangle unless it is told not to.
  for (const part of ["min-h-[4.5rem]", "list-none", "[&::-webkit-details-marker]:hidden"]) {
    expect(more?.querySelector("summary")?.className).toContain(part);
  }
});

test("a ready card has its title, how it was looked up, and the closing sentence", () => {
  showRecord(readyRecord());
  expect(within(card()).getByRole("heading", { level: 2, name: TITLE })).toBeTruthy();
  const caption = screen.getByText(/^Looked up by/);
  // East of UTC+12 that hour is on the next day.
  expect(caption.textContent).toMatch(/^Looked up by this character's exact Battle\.net handle\. Checked Dec 3[01], 2026\.$/);
  expect(caption.querySelector("time")?.getAttribute("datetime")).toBe("2026-12-30T12:00:00.000Z");
  expect(card().lastElementChild?.lastElementChild?.lastElementChild?.textContent).toBe(FOOTNOTE);
  expect(card().getAttribute("aria-busy")).toBeNull();
  expect(screen.queryByText("Checking SC2Pulse…")).toBeNull();
});

test("each fact has its own label, and two of them a line that says what it is", () => {
  showRecord(readyRecord());
  expect(fact("SC2Pulse pro profile")).toEqual({
    line: "SC2Pulse pro profile: DemoNimbus",
    help: "From SC2Pulse's community player list.",
  });
  expect(fact("Current name on SC2Pulse")).toEqual({ line: "Current name on SC2Pulse: SampleQuill", help: null });
  expect(fact("Battle.net account name")).toEqual({
    line: "Battle.net account name: DemoAccount",
    help: "The account's name without its number. It may not be a name this player uses in games.",
  });
});

test("a fact that is not on record has no row", () => {
  showRecord(readyRecord({ label: { name: "DemoAccount", source: "account" }, pro: null, currentName: null }));
  expect(screen.queryByText("SC2Pulse pro profile:")).toBeNull();
  expect(screen.queryByText("Current name on SC2Pulse:")).toBeNull();
  expect(screen.queryByText(/community player list/)).toBeNull();
  expect(fact("Battle.net account name").line).toBe("Battle.net account name: DemoAccount");
});

test("each other character has one row with what is known about it", () => {
  showRecord(readyRecord({
    characters: [
      character(),
      character({ name: "DemoWren", region: null, race: "Protoss", games: 1, rating: null, ratingMax: 4300 }),
      character({ name: "DemoFinch", region: "KR", race: null, games: null, rating: null, ratingMax: null }),
    ],
  }));
  expect(characterRows()).toEqual([
    ["DemoTalon · EU · peak 5210 MMR", "5104 MMR this season · Zerg · 1,204 games"],
    ["DemoWren · peak 4300 MMR", "not ranked this season · Protoss · 1 game"],
    ["DemoFinch · KR", "not ranked this season"],
  ]);
});

test("only a character the player has faced links to its dossier", () => {
  showRecord(readyRecord({ characters: [character(), facedCharacter()] }));
  const links = within(card()).getAllByRole("link");
  expect(links).toHaveLength(1);
  expect(links[0].textContent).toBe("You have played this character 3 times");
  expect(links[0].getAttribute("href")).toBe(`/app/opponents/${OTHER_HANDLE}`);
  const described = document.getElementById(links[0].getAttribute("aria-describedby") ?? "");
  expect(described?.textContent).toBe("DemoWren");
  expect(characterRows()[1]).toEqual(["DemoWren · NA", "not ranked this season", "You have played this character 3 times"]);
});

test.each([
  [1, "You have played this character 1 time"],
  [0, "You have played this character 0 times"],
  [1500, "You have played this character 1,500 times"],
] as const)(
  "a character faced %i times reads naturally",
  (yourGames, text) => {
    showRecord(readyRecord({ characters: [facedCharacter({ yourGames })] }));
    expect(within(card()).getByRole("link").textContent).toBe(text);
  },
);

test("characters with no readable name are counted, not named", () => {
  const { unmount } = showRecord(readyRecord({ characters: [character()], unnamedCharacters: 2 }));
  expect(characterRows().at(-1)).toEqual(["and 2 more with no readable name"]);
  expect(characterRows()).toHaveLength(2);
  unmount();
  showRecord(readyRecord({ characters: [], unnamedCharacters: 1 }));
  expect(characterRows()).toEqual([["and 1 more with no readable name"]]);
  expect(screen.queryByText(NOTES.alone)).toBeNull();
});

test("names seen on this character are listed with games and the last day seen, by the UTC calendar", () => {
  showRecord(readyRecord({
    seenNames: [
      seenName(),
      seenName({ name: "TestLantern", games: 1, lastSeen: "2026-01-05T23:59:59.000Z" }),
      seenName({ name: "TestMeadow", games: 1500, lastSeen: "2026-03-09T00:00:01.000Z" }),
    ],
  }));
  expect(seenRows()).toEqual([
    "TestHarbor · 3 games · last seen Nov 2, 2026",
    "TestLantern · 1 game · last seen Jan 5, 2026",
    "TestMeadow · 1,500 games · last seen Mar 9, 2026",
  ]);
  expect(listUnder(SEEN)?.querySelector("time")?.getAttribute("datetime")).toBe("2026-11-02T18:30:00.000Z");
  expect(screen.queryByText("Older names may be missing.")).toBeNull();
});

test("a name history that may be cut short says so", () => {
  const { unmount } = showRecord(readyRecord({ seenNamesIncomplete: true }));
  expect(screen.getByText("Older names may be missing.")).toBeTruthy();
  unmount();
  // With no name to list there is no heading over an empty list, only the sentence.
  showRecord(readyRecord({ seenNames: [], seenNamesIncomplete: true }));
  expect(screen.queryByRole("heading", { level: 3, name: SEEN })).toBeNull();
  expect(screen.getByText("Names from older replays may be missing.")).toBeTruthy();
});

test("a section with nothing in it has no heading", () => {
  showRecord(bareReadyRecord({ charactersListed: true }));
  expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
  expect(screen.getByText(NOTES.alone)).toBeTruthy();
  expect(screen.getByText(FOOTNOTE)).toBeTruthy();
});

test.each([
  ["barcode", NOTES.barcode], ["placeholder", NOTES.unnamed], ["none", NOTES.unnamed], ["hidden", NOTES.hidden],
] as const)("with no name on record the closed card says why: %s", (kind, why) => {
  showRecord(accountOf(kind, { label: null, characters: [], unnamedCharacters: 2 }));
  expect(closedLine()).toEqual(["No readable name", why]);
  expect(opened().getByText(why)).toBeTruthy();
});

test("a character too little played to name a list row is still named by the card that lists it", () => {
  const characters = [character({ name: "DemoFinch", games: 12, rating: null }), character()];
  const { unmount } = showRecord(accountOf("barcode", { label: null, characters }));
  expect(closedLine()).toEqual(["Same account: DemoFinch", "Another character on the same Battle.net account."]);
  expect(characterRows()).toHaveLength(2);
  unmount();
  // Not when the answer says the list cannot be relied on, and not for an account SC2Pulse hides.
  showRecord(accountOf("none", { label: null, characters, charactersListed: false }));
  expect(closedLine()).toEqual(["No readable name", NOTES.unlisted]);
  cleanup();
  showRecord(accountOf("hidden", { label: null, characters }));
  expect(closedLine()).toEqual(["No readable name", NOTES.hidden]);
});

test("an account whose name is a barcode says so", () => {
  showRecord(accountOf("barcode"));
  expect(screen.getByText(NOTES.barcode)).toBeTruthy();
  expect(screen.queryByText("Battle.net account name:")).toBeNull();
  expect(screen.queryByText(NOTES.unnamed)).toBeNull();
});

test.each(["placeholder", "none"] as const)("a listed account of kind %s has no readable name", (kind) => {
  showRecord(accountOf(kind));
  expect(screen.getByText(NOTES.unnamed)).toBeTruthy();
  expect(screen.queryByText("Battle.net account name:")).toBeNull();
  expect(screen.queryByText(NOTES.unlisted)).toBeNull();
});

test.each([
  ["with no character list", false],
  ["even when the answer lists its characters", true],
])("an account SC2Pulse hides shows nothing from SC2Pulse, %s", (_what, charactersListed) => {
  showRecord(accountOf("hidden", { charactersListed, characters: [character()], unnamedCharacters: 2 }));
  // Not even the answer's own label, when that name comes from SC2Pulse.
  expect(closedLine()).toEqual(["No readable name", NOTES.hidden]);
  expect(screen.queryByText("DemoNimbus")).toBeNull();
  expect(opened().getByText(NOTES.hidden)).toBeTruthy();
  expect(screen.queryByText("DemoTalon")).toBeNull();
  expect(screen.queryByText(/more with no readable name/)).toBeNull();
  expect(screen.queryByText("SC2Pulse pro profile:")).toBeNull();
  expect(screen.queryByText("Current name on SC2Pulse:")).toBeNull();
  expect(screen.queryByRole("heading", { level: 3, name: CHARACTERS })).toBeNull();
  expect(screen.queryByText(NOTES.unlisted)).toBeNull();
  expect(screen.queryByText(NOTES.alone)).toBeNull();
  expect(seenRows()).toHaveLength(1);
  expect(screen.getByText(FOOTNOTE)).toBeTruthy();
});

test("an account SC2Pulse hides can still show a name from an uploaded replay", () => {
  showRecord(accountOf("hidden", { charactersListed: false, characters: [], label: { name: "TestHarbor", source: "seen_name" } }));
  expect(closedLine()).toEqual(["Also seen as TestHarbor", "This character's name in an uploaded replay."]);
});

test("characters that could not be listed are not the same as no characters", () => {
  const { unmount } = showRecord(bareReadyRecord({ seenNames: [seenName()] }));
  expect(closedLine()).toEqual(["No readable name", NOTES.unlisted]);
  expect(opened().getByText(NOTES.unlisted)).toBeTruthy();
  expect(screen.queryByText(NOTES.alone)).toBeNull();
  expect(screen.queryByText(NOTES.unnamed)).toBeNull();
  // Names from replays do not come from SC2Pulse.
  expect(seenRows()).toEqual(["TestHarbor · 3 games · last seen Nov 2, 2026"]);
  unmount();
  showRecord(readyRecord({ characters: [], unnamedCharacters: 0 }));
  expect(screen.getByText(NOTES.alone)).toBeTruthy();
  expect(screen.queryByText(NOTES.unlisted)).toBeNull();
});

test("an account with other characters says nothing about having none", () => {
  showRecord(readyRecord());
  for (const note of Object.values(NOTES)) expect(screen.queryByText(note)).toBeNull();
});

const UNRESOLVED = [
  ["unknown_character", "No account record", "SC2Pulse has no record of this character."],
  ["unavailable", "No answer from SC2Pulse", "SC2Pulse may be down or busy. Try again later."],
] as const;

/** Wait until an answer that is asked for again is not asked for any more. */
async function settle() {
  for (let step = 0; step < 6; step += 1) await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
}

test.each(UNRESOLVED)("a %s answer with nothing else to show has nothing to open", async (status, lead, sentence) => {
  vi.useFakeTimers();
  const { unmount } = showRecord(unresolvedRecord(status));
  await settle();
  expect(closedLine()).toEqual([lead, sentence]);
  expect(card().querySelector("details")).toBeNull();
  unmount();
  showRecord(unresolvedRecord(status, { seenNamesIncomplete: true }));
  await settle();
  expect(closedLine()).toEqual([lead, sentence]);
  expect(opened().getByText("Names from older replays may be missing.")).toBeTruthy();
});

test.each(UNRESOLVED)("a %s answer says so and still lists names from replays", async (status, _lead, sentence) => {
  vi.useFakeTimers();
  showRecord(unresolvedRecord(status, {
    label: { name: "TestHarbor", source: "seen_name" }, seenNames: [seenName()], seenNamesIncomplete: true,
  }));
  await settle();
  expect(closedLine()).toEqual(["Also seen as TestHarbor", "This character's name in an uploaded replay."]);
  expect(opened().getByText(sentence)).toBeTruthy();
  expect(seenRows()).toEqual(["TestHarbor · 3 games · last seen Nov 2, 2026"]);
  expect(screen.getByText("Older names may be missing.")).toBeTruthy();
  expect(screen.getByText(FOOTNOTE)).toBeTruthy();
  expect(screen.queryByText(/^Looked up by/)).toBeNull();
  expect(screen.queryByText("Checking SC2Pulse…")).toBeNull();
});

test("a region SC2Pulse does not track says so", () => {
  showRecord({ status: "unsupported" });
  expect(closedLine()).toEqual(["No account record", "SC2Pulse does not track this region."]);
  expect(card().querySelector("details")).toBeNull();
});

test("no rendered text carries a BattleTag number sign", () => {
  const { container } = showRecord(readyRecord({ unnamedCharacters: 4, seenNamesIncomplete: true }));
  expect(container.textContent).toContain("DemoAccount");
  expect(container.textContent).not.toMatch(/#/);
  for (const node of container.querySelectorAll("[title], [aria-label]")) {
    expect(`${node.getAttribute("title") ?? ""}${node.getAttribute("aria-label") ?? ""}`).not.toMatch(/#/);
  }
});

test.each([
  ["the account name", { account: { kind: "readable", name: "DemoAccount#1234" } }],
  ["the pro profile", { pro: "DemoNimbus#55" }],
  ["a character", { characters: [{ ...character(), name: "DemoTalon#9" }] }],
] as const)("a record with a number sign in %s is not shown at all", (_where, overrides) => {
  const { container } = showRecord({ ...readyRecord(), ...overrides });
  expect(closedLine()).toEqual(["Account details are not available."]);
  expect(container.textContent).not.toMatch(/Demo|Sample|#/);
});
