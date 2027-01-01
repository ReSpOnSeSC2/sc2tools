import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const harness = vi.hoisted(() => ({ useApi: vi.fn() }));

vi.mock("@/lib/clientApi", () => ({ useApi: harness.useApi }));
vi.mock("@/lib/filterContext", () => ({ useFilters: () => ({ dbRev: 7 }) }));

import { OpponentIdentityCandidates, type OpponentIdentityCandidatesResponse } from "../OpponentIdentityCandidates";
import type { IdentityCandidate } from "../OpponentIdentityCandidates.types";
import { IdentityLinkBadge } from "../OpponentIdentityLinkBadge";
import { candidate } from "./opponentIdentityFixtures";

// Made-up profiles, best gameplay match first.
const NAMES = ["Marrowby", "Quillon", "Tessaly"];
const ACCOUNT = {
  label: "Same account",
  title: "SC2Pulse lists this character on the same Battle.net account as this barcode.",
};
const PLAYER = {
  label: "Same player record",
  title: "Existing account or player records tie this profile, or another character grouped with it, to this barcode.",
};
const ANY_LINK = /^Same (account|player record)$/;

function profiles(links: unknown[] = []): IdentityCandidate[] {
  return NAMES.map((name, index) => candidate(index + 1, {
    name,
    pulseId: `profile-${index + 1}`,
    rankScore: 0.8 - index * 0.1,
    ...(index in links ? { linkedBy: links[index] as IdentityCandidate["linkedBy"] } : {}),
  }));
}

function response(candidates: IdentityCandidate[]): OpponentIdentityCandidatesResponse {
  return {
    status: "ready",
    calibrated: false,
    methodologyVersion: "behavior_match_v9",
    generatedAt: "2026-09-01T14:00:00.000Z",
    eligibility: { eligible: true, isBarcode: true, pulseResolved: false, mmrPresent: false, reasons: [] },
    target: { pulseId: "target", name: "IIlIlI", race: "Terran", raceCode: "T", games: 6, buildGames: 5,
      controlGroupGames: 4, evidenceMode: "build_and_control_groups", matchup: "TvP" },
    candidates,
    unknownLikelihood: 0.32,
    otherLikelihood: 0.06,
    scope: { source: "replay_history_and_community", searchedOpponents: 12, searchedGames: 145, truncated: false,
      community: { status: "searched", profiles: 3500, compared: 22, games: 10125 } },
  };
}

/** Render the comparison and return its ranked rows, top first. */
function show(candidates: IdentityCandidate[], request: Record<string, unknown> = {}) {
  harness.useApi.mockReturnValue({
    data: response(candidates), error: undefined, isLoading: false, isValidating: false, mutate: vi.fn(), ...request,
  });
  render(<OpponentIdentityCandidates pulseId="target" enabled />);
  return screen.getAllByTestId("identity-candidate-row");
}

const heading = (row: HTMLElement) => within(row).getByRole("heading", { level: 4 }).textContent;

beforeEach(() => { harness.useApi.mockReset(); });

afterEach(cleanup);

test.each([
  ["account", ACCOUNT],
  ["player", PLAYER],
] as const)("a profile linked by %s shows its chip and the explanation", (linkedBy, { label, title }) => {
  const rows = show(profiles([undefined, linkedBy]));
  const chip = within(rows[1]).getByText(label);
  expect(chip.getAttribute("title")).toBe(title);
  expect(screen.getAllByText(ANY_LINK)).toEqual([chip]);
  // A label only: nothing to press, and no link to follow.
  expect(chip.closest("a, button")).toBeNull();
  expect(within(rows[0]).queryByText(ANY_LINK)).toBeNull();
  expect(within(rows[2]).queryByText(ANY_LINK)).toBeNull();
});

test("no chip appears without the field or for a value this page does not know", () => {
  const rows = show(profiles([undefined, "character", null]));
  expect(rows).toHaveLength(3);
  expect(screen.queryByText(ANY_LINK)).toBeNull();
  expect(screen.queryByTitle(/Battle\.net account as this barcode|links both characters/)).toBeNull();
  for (const value of [undefined, null, "", "Account", "character", "toString", "__proto__", 1, true, {}]) {
    const { container } = render(<IdentityLinkBadge linkedBy={value as never} />);
    expect(container.innerHTML).toBe("");
  }
});

test("the list keeps its order and every other word with and without the chips", () => {
  const plain = show(profiles());
  expect(plain.map(heading)).toEqual(NAMES);
  const before = plain.map(row => row.textContent);
  const panel = screen.getByTestId("opponent-identity-candidates").textContent;
  cleanup();

  const linked = show(profiles(["player", undefined, "account"]));
  expect(linked.map(heading)).toEqual(NAMES);
  expect(linked.map(row => within(row).queryByText(ANY_LINK)?.textContent)).toEqual([PLAYER.label, undefined, ACCOUNT.label]);
  for (const chip of screen.getAllByText(ANY_LINK)) chip.remove();
  expect(linked.map(row => row.textContent)).toEqual(before);
  expect(screen.getByTestId("opponent-identity-candidates").textContent).toBe(panel);
});

test("the chip sits last among the row's chips, looks like the quiet one beside it and can wrap", () => {
  const rows = show(profiles([undefined, "account"]));
  const chip = within(rows[1]).getByText(ACCOUNT.label);
  const chips = chip.parentElement as HTMLElement;
  expect([...chips.children].map(child => child.textContent)).toEqual(["Quillon", "Medium evidence", "Your history", ACCOUNT.label]);
  expect(chip.className).toBe(within(rows[1]).getByText("Your history").className);
  // The row wraps, so a narrow phone screen moves the chip to a new line.
  expect(chips.className.split(" ")).toEqual(expect.arrayContaining(["flex", "flex-wrap", "min-w-0"]));
});

test("the chip is hidden while the comparison refreshes, like the name notes", () => {
  const rows = show(profiles(["account", "player"]), { isValidating: true });
  expect(rows.map(heading)).toEqual(NAMES);
  expect(screen.queryByText(ANY_LINK)).toBeNull();
});
