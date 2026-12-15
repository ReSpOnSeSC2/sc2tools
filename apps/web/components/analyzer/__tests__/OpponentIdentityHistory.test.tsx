import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpponentIdentityCandidates, type OpponentIdentityCandidatesResponse } from "../OpponentIdentityCandidates";
import { candidate } from "./opponentIdentityFixtures";

const harness = vi.hoisted(() => ({ useApi: vi.fn(), mutate: vi.fn() }));
vi.mock("@/lib/clientApi", () => ({ useApi: harness.useApi }));
vi.mock("@/lib/filterContext", () => ({ useFilters: () => ({ dbRev: 1 }) }));

const current = "1-S2-1-42";
const direct: OpponentIdentityCandidatesResponse = {
  status: "linked_identity",
  calibrated: false,
  methodologyVersion: "behavior_match_v6",
  eligibility: { eligible: true, isBarcode: true, pulseResolved: false, mmrPresent: false, reasons: [] },
  target: { pulseId: current, name: "lIIIl", race: "Zerg", raceCode: "Z", games: 1, signatureVersion: 3 },
  identity: { source: "previous_name", name: "FormerName", games: 3 },
  candidates: [], unknownLikelihood: 1, otherLikelihood: 0,
  scope: { source: "your_replay_history", searchedOpponents: 0, searchedGames: 0, truncated: false },
};
const pool = {
  status: "searched" as const, profiles: 1234, compared: 1205, detailed: 30,
  games: 17004, targetGames: 63, fullTimelineGames: 19,
};
const ranking: OpponentIdentityCandidatesResponse = {
  ...direct, status: "ready", candidates: [candidate(1, { rankScore: 0.841 })], identity: undefined,
  scope: { ...direct.scope, source: "replay_history_and_community", community: pool },
};

function answer(data: unknown, state: Record<string, unknown> = {}) {
  harness.useApi.mockReturnValue({ data, mutate: harness.mutate, ...state });
}
const panel = (id = current) => <OpponentIdentityCandidates pulseId={id} enabled />;
beforeEach(() => { vi.clearAllMocks(); answer(direct); });
afterEach(cleanup);

describe("character records and full-history matching", () => {
  it("explains routine ranking across the same-race population without changing recent similarity", () => {
    answer({ ...ranking, methodologyVersion: "behavior_match_v7" });
    render(panel());
    fireEvent.click(screen.getByText("How identity matching works"));
    const method = screen.getByText(/every eligible same-race profile/);
    expect(method.textContent).toContain("how often each player repeats");
    expect(method.textContent).toContain("timings agree");
    expect(method.textContent).toContain("estimating rarity");
    const bonus = screen.getByText(/One matching routine can add up to 2 points/);
    expect(bonus.textContent).toContain("non-overlapping routines");
    expect(bonus.textContent).toContain("total bonus to 6 points");
    expect(bonus.textContent).toContain("recent pattern match stays separate");
  });

  it("shows only the character record and count, then falls back to gameplay on a fresh response", () => {
    const view = render(panel());
    const name = screen.getByRole("region", { name: "Character name" });
    expect(within(name).getByText("FormerName").tagName).toBe("BDI");
    expect(name.textContent).toContain("Previous name on this character · 3 games");
    expect(name.textContent).not.toMatch(/%|unknown|unverified|pattern match|candidate/i);
    expect(within(name).queryByRole("link")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh search" }));
    expect(harness.mutate).toHaveBeenCalledOnce();
    answer(direct, { isValidating: true });
    view.rerender(panel());
    expect(screen.queryByText("FormerName")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Checking character history");
    answer(ranking);
    view.rerender(panel());
    expect(screen.getByText("Clem")).toBeTruthy();
    expect(screen.queryByText("FormerName")).toBeNull();
  });

  it("shows reviewed records without attributing them to earlier replays", () => {
    answer({ ...direct, identity: { source: "reviewed", name: "ReviewedAlias" } });
    render(panel());
    expect(screen.getByRole("status").textContent).toContain("ReviewedAlias");
    expect(screen.getByText("Reviewed identity for this character")).toBeTruthy();
    expect(screen.queryByText(/Previous name/)).toBeNull();
  });

  it.each([
    { identity: undefined },
    { identity: { ...direct.identity, games: 0 } },
    { identity: { ...direct.identity, name: "lIIIl" } },
    { identity: { ...direct.identity, source: "invalid" } },
    { candidates: [candidate()] },
    { eligibility: { ...direct.eligibility, eligible: false } },
  ])("suppresses invalid or conflicting character records %#", patch => {
    answer({ ...direct, ...patch });
    render(panel());
    expect(screen.queryByText("FormerName")).toBeNull();
    expect(screen.queryByText("Clem")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("character record");
  });

  it("drops an old name on errors and when switching targets, even for retained data", () => {
    const view = render(panel());
    expect(screen.getByText("FormerName")).toBeTruthy();
    answer(direct, { error: { status: 503, message: "Unavailable" } });
    view.rerender(panel());
    expect(screen.queryByText("FormerName")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(harness.mutate).toHaveBeenCalledOnce();
    answer(direct, { isPreviousData: true });
    view.rerender(panel());
    expect(screen.queryByText("FormerName")).toBeNull();
    answer(direct);
    view.rerender(panel("1-S2-1-53"));
    expect(screen.queryByText("FormerName")).toBeNull();
  });

  it("distinguishes profiles compared by gameplay from additional details and personal history", () => {
    answer(ranking);
    const view = render(panel());
    const scope = screen.getByRole("region", { name: "Identity comparison scope" });
    expect(scope.textContent).toContain("17,004 game samples screened across 1,234 same-race profiles");
    expect(scope.textContent).toContain("1,205 profiles compared by gameplay · 30 with additional replay details");
    expect(scope.textContent).toContain("63 distinct barcode games · 19 with full-game group timelines");
    expect(scope.textContent).not.toContain("Only one target replay");
    expect(screen.getByText("Recent pattern match")).toBeTruthy();
    expect(screen.getByText("Full-history score 84.1 / 100")).toBeTruthy();
    fireEvent.click(screen.getByText("How identity matching works"));
    expect(screen.getByText(/full available fingerprint history/)).toBeTruthy();
    expect(screen.getByText(/each additional 5.5 percentage points/i)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/up to 64|up to 24 recent/);
    answer({ ...ranking, scope: { ...ranking.scope, community: { ...pool, targetGames: 1, fullTimelineGames: 0 } } });
    view.rerender(panel());
    expect(scope.textContent).toContain("1 distinct barcode game · 0 with full-game group timelines");
    expect(scope.textContent).toContain("Only one target replay");
    answer({ ...ranking, scope: { ...ranking.scope,
      community: { ...pool, targetGames: 1, fullTimelineGames: 1, openingSeconds: 11 } } });
    view.rerender(panel());
    expect(scope.textContent).toContain("Only 11 seconds of play");
    expect(scope.textContent).toContain("too short for a live lead");
  });
});
