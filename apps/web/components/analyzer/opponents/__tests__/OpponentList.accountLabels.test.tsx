import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccountLabelSource } from "@/lib/opponentAccountRecord";
import { OpponentsTab } from "../../OpponentsTab";

type ApiAnswer = { data?: unknown; error?: unknown; isLoading?: boolean; mutate?: () => unknown };

const harness = vi.hoisted(() => ({
  useApi: vi.fn(),
  useApiPaginated: vi.fn(),
  downloadCsv: vi.fn(),
  filters: { filters: {}, dbRev: 7 },
  minGames: 1,
  rivals: { owner: "owner-a", keys: [] as string[], toggle: () => undefined, loading: false, saving: false },
  rivalSummary: { data: undefined, error: false, loading: false, retry: () => undefined },
  impacts: { items: [] as object[], summary: undefined as object | undefined, isLoading: false, error: null, pagesFetched: 1, hitMaxPages: false },
  channelsFor: () => undefined,
}));

vi.mock("@/lib/csvExport", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/csvExport")>(), downloadCsv: harness.downloadCsv,
}));
vi.mock("@/lib/useRivals", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/useRivals")>(), useRivals: () => harness.rivals,
}));
vi.mock("@/lib/useRivalSummary", () => ({ useRivalSummary: () => harness.rivalSummary }));
vi.mock("@/lib/useOpponentScoutingPreference", async () => {
  const { useState } = await import("react");
  return { useOpponentScoutingPreference: () => {
    const [groupByPlayer, set] = useState(true);
    return { groupByPlayer, setGroupByPlayer: async (next: boolean) => { set(next); return true; }, loading: false, saving: false, unavailable: false, error: "", retry: () => undefined };
  } };
});
vi.mock("../../usePlayerChannels", () => ({ usePlayerChannels: () => harness.channelsFor }));
vi.mock("@/lib/clientApi", () => ({ useApi: harness.useApi }));
vi.mock("@/lib/useApiPaginated", () => ({ useApiPaginated: harness.useApiPaginated }));
vi.mock("@/lib/netMmrOpponents", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/netMmrOpponents")>(), useAllNetMmrOpponents: () => harness.impacts,
}));
vi.mock("@/lib/filterContext", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/filterContext")>(), useFilters: () => harness.filters,
}));
vi.mock("@/lib/useLocalStorageState", async () => {
  const { useState } = await import("react");
  return {
    useLocalStoragePositiveInt: () => useState(harness.minGames),
    useLocalStorageState: <T,>(_key: string, initial: T) => useState(initial),
  };
});

// Every name and handle below is made up for the tests.
const A = "2-S2-1-7700001";
const B = "2-S2-1-7700002";
const C = "2-S2-1-7700003";
const BARCODE_A = "IIIIIIIIIIII";
const BARCODE_B = "lIlIlIlI";
const LABELS_PATH = "/v1/opponents/account-labels";
const NO_LABELS: ApiAnswer = { data: { labels: {}, partial: false } };
const CHIPS: readonly (readonly [AccountLabelSource, string, string])[] = [
  ["pro", "Pro profile: DemoNimbus", "From SC2Pulse's community player list."],
  ["current_name", "Now named DemoNimbus", "This character's current name on SC2Pulse."],
  ["character", "Same account: DemoNimbus", "Another character on the same Battle.net account."],
  ["seen_name", "Also seen as DemoNimbus", "This character's name in an uploaded replay."],
  ["account", "Account: DemoNimbus", "Battle.net account name, not proof of identity."],
];
const CHIP_TITLES = CHIPS.map(([, , title]) => title);
const mutate = vi.fn();

/** An opponent row as the list API sends it. A later `day` was played more recently and more often. */
function opponent(pulseId: string, characterId: string, name: string, day: number, extra: object = {}) {
  return {
    pulseId, pulseCharacterId: characterId, toonHandle: pulseId, name, wins: day, losses: 1, games: day + 1,
    winRate: day / (day + 1), mmr: 4000 + day, lastPlayed: `2026-07-2${day}T00:00:00.000Z`, ...extra,
  };
}

const ROWS = [opponent(A, "101", BARCODE_A, 0), opponent(B, "202", BARCODE_B, 1), opponent(C, "303", "SampleQuill", 2)];

/** Serve the list, the labels answer, and which character ids SC2Pulse puts on one account. */
function serve(rows: object[], labels: ApiAnswer = NO_LABELS, sameAccount: string[] = []) {
  const links = { data: { links: Object.fromEntries(sameAccount.map((id) => [id, { accountId: "same" }])), partial: false } };
  const answer = { isLoading: false, mutate, ...labels };
  harness.useApi.mockImplementation((path: string | null) => (path === LABELS_PATH ? answer : links));
  harness.useApiPaginated.mockReturnValue({ items: rows, isLoading: false, error: null, pagesFetched: 1, hitMaxPages: false });
}

function labelFor(pulseId: string, source: AccountLabelSource, name = "DemoNimbus"): ApiAnswer {
  return { data: { labels: { [pulseId]: { name, source } }, partial: false } };
}

function table() {
  return screen.getByRole("table", { name: "Opponent history" });
}

/** The table rows whose name link reads `name`, in order. */
function tableRows(name: string) {
  return within(table()).getAllByRole("link", { name }).map((link) => link.closest("tr") as HTMLElement);
}

function chipsIn(scope: HTMLElement) {
  return CHIP_TITLES.flatMap((title) => within(scope).queryAllByTitle(title));
}

function labelRequests() {
  return harness.useApi.mock.calls.filter(([path]) => path === LABELS_PATH);
}

/** Move the clock, then let a fired request settle and React apply it. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mutate.mockResolvedValue(undefined);
  harness.rivals.keys = [];
  harness.filters = { filters: {}, dbRev: 7 };
  harness.minGames = 1;
  harness.impacts.items = [];
  harness.impacts.summary = undefined;
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test.each(CHIPS)("the desktop row shows a %s label under the barcode name", (source, text, title) => {
  serve(ROWS, labelFor(A, source));
  render(<OpponentsTab />);
  const [line] = tableRows(BARCODE_A);
  expect(within(line).getByRole("button", { name: `Star ${BARCODE_A}` })).toBeTruthy();
  expect(within(line).getByTitle(title).textContent).toBe(text);
  expect(within(line).getByRole("link", { name: BARCODE_A }).textContent).toBe(BARCODE_A);
  expect(chipsIn(table())).toHaveLength(1);
});

test.each(CHIPS)("the row of one account inside a group shows its %s label", (source, text, title) => {
  serve(ROWS, labelFor(A, source), ["101", "202"]);
  render(<OpponentsTab />);
  expect(tableRows(BARCODE_B)).toHaveLength(1);
  expect(chipsIn(table())).toHaveLength(0);
  fireEvent.click(within(table()).getByRole("button", { name: /Show the 2 names/ }));
  const [line] = tableRows(BARCODE_A);
  expect(within(line).getByTitle(title).textContent).toBe(text);
  expect(chipsIn(table())).toHaveLength(1);
});

test.each(CHIPS)("the phone card shows a %s label", (source, text, title) => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  serve(ROWS, labelFor(A, source));
  render(<OpponentsTab />);
  expect(screen.queryByRole("table")).toBeNull();
  const cards = screen.getByRole("list", { name: "Opponent history" });
  const card = cards.querySelector(`a[href="/app/opponents/${A}"]`) as HTMLElement;
  expect(within(card).getByTitle(title).textContent).toBe(text);
  expect(chipsIn(cards)).toHaveLength(1);
});

test("on a phone a note opens outside the part that measures itself for the label, so the next row cannot cover it", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  serve([{ ...ROWS[0], notes: "Opens with a proxy." }, ROWS[1], ROWS[2]], labelFor(A, "pro"));
  render(<OpponentsTab />);
  const cards = screen.getByRole("list", { name: "Opponent history" }), measured = '[class*="container-type"]';
  expect(chipsIn(cards)[0].closest(measured)).not.toBeNull();
  expect(within(cards).getByRole("tooltip").textContent).toBe("Opens with a proxy.");
  expect(within(cards).getByRole("tooltip").closest(measured)).toBeNull();
});

test("a grouped row shows the label of the account whose name it carries", () => {
  serve(ROWS, labelFor(B, "character", "DemoTalon"), ["101", "202"]);
  render(<OpponentsTab />);
  const [parent] = tableRows(BARCODE_B);
  expect(chipsIn(parent).map((chip) => chip.textContent)).toEqual(["Same account: DemoTalon"]);
  fireEvent.click(within(table()).getByRole("button", { name: /Show the 2 names/ }));
  const [, identity] = tableRows(BARCODE_B);
  expect(chipsIn(identity).map((chip) => chip.textContent)).toEqual(["Same account: DemoTalon"]);
  expect(chipsIn(tableRows(BARCODE_A)[0])).toHaveLength(0);
});

test("a starred barcode says who it is on its rival card", () => {
  harness.rivals.keys = [A, B, C].map((pulseId) => `solo:${pulseId}`);
  serve([ROWS[0], { ...ROWS[1], revealedName: "SampleHeron" }, ROWS[2]], labelFor(A, "pro"));
  render(<OpponentsTab />);
  fireEvent.click(screen.getByRole("button", { name: "Rivals (3)" }));
  const rivals = within(screen.getByRole("region", { name: "Starred rivals" }));
  const card = (name: string) => rivals.getByRole("link", { name: new RegExp(`^${name}`) }).closest("article") as HTMLElement;
  expect(chipsIn(card(BARCODE_A)).map((chip) => chip.textContent)).toEqual(["Pro profile: DemoNimbus"]);
  expect(chipsIn(card(BARCODE_B))).toHaveLength(0);
  expect(within(card(BARCODE_B)).getByTitle("Revealed on SC2Pulse").textContent).toBe("Revealed as SampleHeron");
  expect(chipsIn(card("SampleQuill"))).toHaveLength(0);
});

test("the rivalries above the table name a barcode the same way", () => {
  serve([ROWS[0]], labelFor(A, "character", "DemoTalon"));
  render(<OpponentsTab />);
  const strip = screen.getByRole("region", { name: "Rivalries" });
  const links = within(strip).getAllByRole("link");
  expect(links).toHaveLength(2);
  for (const link of links) expect(chipsIn(link).map((chip) => chip.textContent)).toEqual(["Same account: DemoTalon"]);
});

test("the two MMR leaders name a barcode the same way, grouped or not", () => {
  const impact = (pulseId: string, name: string, netMmr: number) => ({
    pulseId, toonHandle: pulseId, name, netMmr, mmrWon: Math.max(0, netMmr), mmrLost: Math.max(0, -netMmr), pairs: 3, avgDelta: netMmr / 3,
  });
  const gained = impact(A, BARCODE_A, 60), lost = impact(B, BARCODE_B, -45);
  harness.impacts.items = [gained, lost];
  harness.impacts.summary = { mostMmrGainedFrom: gained, mostMmrLostTo: lost };
  serve([ROWS[0], { ...ROWS[1], revealedName: "SampleHeron" }, ROWS[2]], labelFor(A, "account"));
  render(<OpponentsTab />);
  const leader = (what: string) => screen.getByRole("button", { name: new RegExp(`^Open .*, ${what}$`) });
  for (const grouped of [true, false]) {
    expect(screen.getByRole("switch", { name: "Group same player" }).getAttribute("aria-checked")).toBe(String(grouped));
    expect(chipsIn(leader("most net MMR won")).map((chip) => chip.textContent)).toEqual(["Account: DemoNimbus"]);
    expect(chipsIn(leader("most net MMR lost"))).toHaveLength(0);
    expect(within(leader("most net MMR lost")).getByTitle("Revealed on SC2Pulse").textContent).toBe("Revealed as SampleHeron");
    if (grouped) fireEvent.click(screen.getByRole("switch", { name: "Group same player" }));
  }
});

test("a readable row never gets a label, even when the answer carries one for it", () => {
  serve(ROWS, labelFor(C, "account"));
  render(<OpponentsTab />);
  expect(chipsIn(table())).toHaveLength(0);
});

const PLAYER = { groupKey: "player:sample", displayName: "SamplePlayer", revision: 1, target: { key: "pulse:101", pulseCharacterId: "101", toonHandle: A } };

test.each([
  ["a revealed name", { revealedName: "SampleHeron" }, "Revealed on SC2Pulse", "Revealed as SampleHeron"],
  ["a confirmed identity", { globalIdentity: PLAYER }, "Confirmed by an admin", "Confirmed as SamplePlayer"],
] as const)("a row that already shows %s keeps that one name", (_what, known, title, text) => {
  serve([opponent(A, "101", BARCODE_A, 0, known), ROWS[2]], labelFor(A, "current_name"));
  render(<OpponentsTab />);
  const [line] = tableRows(BARCODE_A);
  expect(within(line).getByTitle(title).textContent).toBe(text);
  expect(chipsIn(table())).toHaveLength(0);
});

test("a group shown under a readable name has no label, and the barcode inside it has", () => {
  serve([opponent(B, "202", BARCODE_B, 2), opponent(C, "303", "DemoTalon", 1)], labelFor(B, "account", "DemoWren"), ["202", "303"]);
  render(<OpponentsTab />);
  const [parent] = tableRows("DemoTalon");
  expect(chipsIn(parent)).toHaveLength(0);
  fireEvent.click(within(parent).getByRole("button", { name: /Show the 2 names/ }));
  expect(chipsIn(tableRows(BARCODE_B)[0]).map((chip) => chip.textContent)).toEqual(["Account: DemoWren"]);
  expect(chipsIn(table())).toHaveLength(1);
});

/** What the list shows, in order, through a sort, an export and two searches. */
function walkList(labels: ApiAnswer) {
  serve(ROWS, labels);
  const view = render(<OpponentsTab />);
  const names = () => (screen.queryByRole("table")
    ? Array.from(table().querySelectorAll("tbody tr"), (line) => line.querySelector("a")?.textContent)
    : []);
  const search = screen.getByRole("textbox", { name: "Search opponents" });
  const byLastPlayed = names();
  const sortByName = () => {
    const header = within(table()).getByRole("columnheader", { name: "Opponent" });
    fireEvent.click(within(header).getByRole("button", { name: "Opponent" }));
    return names();
  };
  const byNameDown = sortByName();
  const byNameUp = sortByName();
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
  const csv = harness.downloadCsv.mock.calls.at(-1)?.[1] as string;
  fireEvent.change(search, { target: { value: "TestZephyr" } });
  const byLabelName = names();
  fireEvent.change(search, { target: { value: "IIIIII" } });
  const byBarcode = names();
  const labelShown = table().innerHTML.split("TestZephyr").length - 1;
  view.unmount();
  return { byLastPlayed, byNameDown, byNameUp, csv, byLabelName, byBarcode, labelShown };
}

test("search, sorting and the CSV export are the same with and without labels", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-01T12:00:00.000Z"));
  const plain = walkList(NO_LABELS);
  const labelled = walkList({
    data: { labels: { [A]: { name: "TestZephyr", source: "pro" }, [B]: { name: "DemoAster", source: "character" } }, partial: false },
  });
  expect(plain.byLastPlayed).toEqual(["SampleQuill", BARCODE_B, BARCODE_A]);
  expect(plain.byNameDown).toEqual(["SampleQuill", BARCODE_B, BARCODE_A]);
  expect(plain.byNameUp).toEqual([BARCODE_A, BARCODE_B, "SampleQuill"]);
  expect(plain.byLabelName).toEqual([]);
  expect(plain.byBarcode).toEqual([BARCODE_A]);
  expect(plain.csv).toContain(BARCODE_A);
  expect(plain.labelShown).toBe(0);
  expect({ ...labelled, labelShown: 0 }).toEqual(plain);
  expect(labelled.csv).not.toMatch(/TestZephyr|DemoAster/);
  // Once in the row, inside the chip: not in the link, the row title or the search box's results.
  expect(labelled.labelShown).toBe(1);
});

test("a list with no barcode row asks for no labels", () => {
  serve([ROWS[2], opponent(B, "202", "DemoTalon", 1)], labelFor(B, "pro"), ["202", "303"]);
  const view = render(<OpponentsTab />);
  expect(labelRequests()).toHaveLength(0);
  expect(chipsIn(table())).toHaveLength(0);
  view.unmount();
  harness.useApiPaginated.mockReturnValue({ items: [], isLoading: true, error: null, pagesFetched: 0, hitMaxPages: false });
  render(<OpponentsTab />);
  expect(labelRequests()).toHaveLength(0);
});

test("a barcode that only leads the MMR cards is named too, when the list does not hold it", () => {
  const leader = { pulseId: A, toonHandle: A, name: BARCODE_A, netMmr: 60, mmrWon: 60, mmrLost: 0, pairs: 3, avgDelta: 20 };
  harness.impacts.summary = { mostMmrGainedFrom: leader, mostMmrLostTo: null };
  serve([ROWS[2]], labelFor(A, "pro"));
  render(<OpponentsTab />);
  // Grouped, the leaders are rows of the list, and there is no barcode among them.
  expect(labelRequests()).toHaveLength(0);
  fireEvent.click(screen.getByRole("switch", { name: "Group same player" }));
  expect(labelRequests().length).toBeGreaterThan(0);
  const card = screen.getByRole("button", { name: `Open ${BARCODE_A}, most net MMR won` });
  expect(chipsIn(card).map((chip) => chip.textContent)).toEqual(["Pro profile: DemoNimbus"]);
});

test("a barcode that a saved Min games filter hides is still named where it leads", () => {
  harness.minGames = 3;
  harness.impacts.items = [{ pulseId: A, toonHandle: A, name: BARCODE_A, netMmr: 60, mmrWon: 60, mmrLost: 0, pairs: 3, avgDelta: 20 }];
  serve([ROWS[0], ROWS[2]], labelFor(A, "pro"));
  render(<OpponentsTab />);
  expect(within(table()).queryByRole("link", { name: BARCODE_A })).toBeNull();
  expect(chipsIn(screen.getByRole("button", { name: `Open ${BARCODE_A}, most net MMR won` }))).toHaveLength(1);
});

test("new games ask for the labels once more, with the ones on screen staying", () => {
  serve(ROWS, labelFor(A, "pro"));
  const view = render(<OpponentsTab />);
  expect(mutate).not.toHaveBeenCalled();
  harness.filters = { filters: {}, dbRev: 8 };
  view.rerender(<OpponentsTab />);
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(chipsIn(table())).toHaveLength(1);
});

test("a list with a barcode row asks once for the whole list, with no automatic retry", () => {
  serve(ROWS, NO_LABELS);
  render(<OpponentsTab />);
  expect(labelRequests().length).toBeGreaterThan(0);
  for (const call of labelRequests()) {
    expect(call).toEqual([
      LABELS_PATH, { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false }, { timeoutMs: 30_000 },
    ]);
  }
  expect(harness.useApi.mock.calls.some(([path]) => typeof path === "string" && path.includes("account-record"))).toBe(false);
});

const UNUSABLE: readonly (readonly [string, ApiAnswer])[] = [
  ["another route's answer", { data: { links: {}, partial: true } }],
  ["no answer", { data: undefined, isLoading: true }],
  ["a failed request", { data: undefined, error: { status: 500, code: "http_500", message: "The request failed." } }],
  ["one label carrying a number sign", { data: { labels: { [A]: { name: "DemoNimbus", source: "pro" }, [B]: { name: "Demo#1234", source: "account" } }, partial: true } }],
  ["one label with an unknown source", { data: { labels: { [A]: { name: "DemoNimbus", source: "revealed" } }, partial: true } }],
];

test.each(UNUSABLE)("%s shows no chip and is not asked for again", async (_what, answer) => {
  vi.useFakeTimers();
  serve(ROWS, answer);
  render(<OpponentsTab />);
  expect(chipsIn(table())).toHaveLength(0);
  for (let step = 0; step < 6; step += 1) await advance(60_000);
  expect(mutate).not.toHaveBeenCalled();
  expect(chipsIn(table())).toHaveLength(0);
});

test("a partial labels answer is asked again after 2 s, 5 s and 10 s, then never again", async () => {
  vi.useFakeTimers();
  serve(ROWS, { data: { labels: { [A]: { name: "DemoNimbus", source: "pro" } }, partial: true } });
  render(<OpponentsTab />);
  expect(chipsIn(table()).map((chip) => chip.textContent)).toEqual(["Pro profile: DemoNimbus"]);
  await advance(1_999);
  expect(mutate).toHaveBeenCalledTimes(0);
  await advance(1);
  expect(mutate).toHaveBeenCalledTimes(1);
  await advance(4_999);
  expect(mutate).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(mutate).toHaveBeenCalledTimes(2);
  await advance(9_999);
  expect(mutate).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(mutate).toHaveBeenCalledTimes(3);
  for (let step = 0; step < 6; step += 1) await advance(60_000);
  expect(mutate).toHaveBeenCalledTimes(3);
});

test("a search with no match and the Rivals view keep the labels, and do not start the extra requests over", async () => {
  vi.useFakeTimers();
  serve(ROWS, { data: { labels: { [A]: { name: "DemoNimbus", source: "pro" } }, partial: true } });
  render(<OpponentsTab />);
  const search = screen.getByRole("textbox", { name: "Search opponents" });
  for (let step = 0; step < 6; step += 1) await advance(60_000);
  expect(mutate).toHaveBeenCalledTimes(3);
  fireEvent.change(search, { target: { value: "no such name" } });
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.change(search, { target: { value: "" } });
  expect(chipsIn(table())).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Rivals (0)" }));
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "All opponents" }));
  expect(chipsIn(table())).toHaveLength(1);
  for (let step = 0; step < 6; step += 1) await advance(60_000);
  expect(mutate).toHaveBeenCalledTimes(3);
});

test("a complete labels answer is never asked for again, whatever the list does", async () => {
  vi.useFakeTimers();
  serve(ROWS, labelFor(A, "pro"));
  render(<OpponentsTab />);
  const search = screen.getByRole("textbox", { name: "Search opponents" });
  fireEvent.change(search, { target: { value: "SampleQuill" } });
  expect(chipsIn(table())).toHaveLength(0);
  fireEvent.change(search, { target: { value: "" } });
  expect(chipsIn(table())).toHaveLength(1);
  for (let step = 0; step < 6; step += 1) await advance(60_000);
  expect(mutate).not.toHaveBeenCalled();
});
