import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpponentIdentityCandidates, type OpponentIdentityCandidatesResponse } from "../OpponentIdentityCandidates";
import { candidate, detailedCandidate } from "./opponentIdentityFixtures";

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
const unlikely: OpponentIdentityCandidatesResponse = {
  ...ranking, methodologyVersion: "behavior_match_v8",
  assessment: {
    status: "insufficient", matchQuality: "unlikely",
    reason: "This player likely has no other recognizable account in our replay database. The players below are the nearest matches, but none is a strong fit.",
  },
  candidates: Array.from({ length: 5 }, (_, i) => candidate(i + 1, {
    patternMatch: 0.45, rankScore: 0.42, confidence: "high",
  })),
};
const timing = {
  unitType: "Probe", profiles: 1, compared: 1234,
  target: { slots: [1, 2, 3], gapsMs: [178, 134], cameraOrder: [7, 0, 1, 2, 5, 6], games: 1 },
  candidate: { slots: [6, 9, 5], gapsMs: [178, 134], cameraOrder: [4, 0, 1, 2, 5, 6], games: 3 },
};

function answer(data: unknown, state: Record<string, unknown> = {}) {
  harness.useApi.mockReturnValue({ data, mutate: harness.mutate, ...state });
}
const panel = (id = current) => <OpponentIdentityCandidates pulseId={id} enabled />;
beforeEach(() => { vi.clearAllMocks(); answer(direct); });
afterEach(cleanup);

describe("character records and full-history matching", () => {
  it("keeps the five nearest results visible without implying a likely match when all scores are weak", () => {
    answer({ ...unlikely, scope: { ...unlikely.scope, searchedOpponents: 3, searchedGames: 16, truncated: true } });
    render(panel());
    expect(screen.getByRole("heading", { name: "No close match in the replay database" })).toBeTruthy();
    expect(screen.getByText(/likely has no other recognizable account/)).toBeTruthy();
    const list = within(screen.getByRole("list", { name: "Low similarity · unlikely matches" }));
    expect(list.getAllByTestId("identity-candidate-row")).toHaveLength(5);
    expect(list.getAllByText("Unlikely match")).toHaveLength(5);
    expect(list.queryByText(/High evidence|Medium evidence/)).toBeNull();
    expect(screen.queryByText(/Model estimates/)).toBeNull();
    const totals = screen.getByLabelText("Site-wide replay totals");
    expect(totals.textContent).toMatch(/Barcode games63.*Profiles screened1,234.*Profiles compared1,205/);
    expect(screen.queryByText(/search reached its limit/)).toBeNull();
    const personal = screen.getByText("Your contributions to detailed comparisons");
    expect(personal.parentElement?.textContent).toContain("3 profiles · 16 games");
    expect(personal.closest("details")?.open).toBe(false);
  });

  it("keeps a mixed comparison unverified and respects a close but ambiguous verdict", () => {
    const comparison = { ...ranking, assessment: {
      status: "insufficient", matchQuality: "inconclusive", reason: "More games are needed.",
    } };
    answer(comparison);
    const view = render(panel());
    expect(screen.getByText("The evidence is limited or mixed")).toBeTruthy();
    expect(screen.getByText("More games are needed.")).toBeTruthy();
    expect(screen.getByText("Inconclusive")).toBeTruthy();
    expect(screen.queryByText(/no other recognizable account/)).toBeNull();
    answer({ ...comparison, assessment: { status: "ambiguous", matchQuality: "close", reason: "Close scores." } });
    view.rerender(panel());
    expect(screen.getByText("Several players remain plausible")).toBeTruthy();
    expect(screen.getByText("Close scores.")).toBeTruthy();
  });

  it("withdraws a weak-match verdict on refresh or failure and hides stale local results when site-wide search failed", () => {
    answer(unlikely);
    const view = render(panel());
    expect(screen.getByText(/likely has no other recognizable account/)).toBeTruthy();
    for (const state of [{ isValidating: true }, { error: new TypeError("Failed to fetch") }]) {
      answer(unlikely, state);
      view.rerender(panel());
      expect(screen.queryByText(/likely has no other recognizable account|No close match in the replay database/)).toBeNull();
      expect(screen.getAllByText("Inconclusive")).toHaveLength(5);
    }
    for (const community of [undefined, { ...pool, status: "unavailable" }]) {
      answer({ ...unlikely, scope: { ...ranking.scope, community } });
      view.rerender(panel());
      expect(screen.queryByText(/likely has no other recognizable account|No close match in the replay database/)).toBeNull();
      expect(screen.queryAllByTestId("identity-candidate-row")).toHaveLength(0);
      expect(screen.getByRole("button", { name: "Retry database search" })).toBeTruthy();
    }
  });

  it.each([{ targetGames: 1 }, { targetGames: undefined }, { openingSeconds: 53 }, { compared: 0 }])(
    "never infers another account is missing with limited measurement %o", (coverage) => {
      answer({ ...unlikely, target: { ...unlikely.target, games: 9 },
        scope: { ...unlikely.scope, community: { ...pool, ...coverage } } });
      render(panel());
      expect(screen.getByText("The evidence is limited or mixed")).toBeTruthy();
      expect(screen.queryByText(/likely has no other recognizable account|No close match in the replay database/)).toBeNull();
    },
  );

  it("explains how close matches are refined and shows matchup samples for timed builds", () => {
    const openingStyle = {
      build: 0.8, style: 0.42, commandMix: 0.7, preset: 0, targetGames: 1, candidateGames: 2, facingRaces: ["Z", "P", "Z"],
    };
    answer({
      ...ranking, methodologyVersion: "behavior_match_v9", rankingSignals: true,
      candidates: [candidate(1, { evidence: { coverage: 1, openingStyle } })],
    });
    render(panel());
    const row = within(screen.getByTestId("identity-candidate-row"));
    expect(row.queryByText("Shortlist similarities")).toBeNull();
    expect(row.queryByText(/Timed builds/)).toBeNull();
    fireEvent.click(row.getByRole("button", { name: "Compare evidence" }));
    const summary = row.getByRole("region", { name: "Shortlist similarities" });
    expect(summary.textContent).toContain("Opening build 80%");
    expect(summary.textContent).toContain("Play style 42%");
    expect(summary.textContent).toContain("actions in minutes 2–5 and 5–10 where measured. It doesn’t rate aggression or strategy.");
    expect(summary.textContent).toContain("Command mix 70%");
    expect(summary.textContent).toContain("Hotkey preset 0%");
    expect(summary.textContent).toContain("Timed builds vs Zerg, Protoss · 1 barcode game · 2 candidate games");
    fireEvent.click(screen.getByText("How identity matching works"));
    const rule = screen.getByText(/The first pass uses gameplay mechanics/);
    expect(rule.textContent).toContain("including APM");
    expect(rule.textContent).toContain("second pass refines only close matches");
    expect(rule.textContent).toContain("same opposing race");
    expect(rule.textContent).toContain("30 seconds and 30 actions in a phase");
    expect(rule.textContent).toContain("measure similarity");
    expect(screen.getByText(/Only when gameplay scores are close/).textContent)
      .toContain("up to one point to the full-history score out of 100. Missing dates or MMR leave the score unchanged.");
  });

  it("toggles all details together, with independent controls and no residual rows on collapse", () => {
    const candidates = [1, 2].map(rank => {
      const player = detailedCandidate(rank, 280);
      return {
        ...player, contextBonus: 0.0071,
        evidence: { ...player.evidence, openingStyle: { build: 0.8, targetGames: 3, candidateGames: 6 } },
      };
    });
    answer({ ...ranking, methodologyVersion: "behavior_match_v9", rankingSignals: true, candidates });
    render(panel());
    const [first, second] = screen.getAllByTestId("identity-candidate-row").map(row => within(row));
    const compare = first.getByRole("button", { name: "Compare evidence", description: "Clem" });
    const other = second.getByRole("button", { name: "Compare evidence", description: "Player 2" });
    const panelId = compare.getAttribute("aria-controls")!;
    const details = document.getElementById(panelId)!;
    expect(panelId).not.toEqual(other.getAttribute("aria-controls"));
    const expectCollapsed = () => {
      expect(compare.getAttribute("aria-expanded")).toBe("false");
      expect(details.hidden).toBe(true);
      expect(details.childElementCount).toBe(0);
      expect(first.queryByText(/Shortlist similarities|Timed builds|Similar replay dates|Most similar habit|Least similar habit|Shared builds/)).toBeNull();
      expect(first.queryByRole("radiogroup", { name: "Evidence to show" })).toBeNull();
      expect(first.getByRole("progressbar", { name: "Control-group habits 96%" })).toBeTruthy();
      expect(first.getByRole("link", { name: "Open Clem opponent dossier" })).toBeTruthy();
    };
    expectCollapsed();
    fireEvent.click(compare);
    expect(first.getByRole("button", { name: "Hide evidence" })).toBe(compare);
    expect(compare.getAttribute("aria-expanded")).toBe("true");
    expect(details.hidden).toBe(false);
    const open = within(details);
    expect(open.getByText("Shortlist similarities")).toBeTruthy();
    expect(open.getByText(/Timed builds/)).toBeTruthy();
    expect(open.queryByText(/aggression or strategy/)).toBeNull();
    expect(open.getByText("Similar replay dates and MMR · +0.7 ranking points")).toBeTruthy();
    expect(open.getByText("Most similar habit")).toBeTruthy();
    expect(open.getByText("Least similar habit")).toBeTruthy();
    expect(open.getByText("Shared builds")).toBeTruthy();
    expect(open.getByRole("radiogroup", { name: "Evidence to show" })).toBeTruthy();
    expect(other.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(other);
    fireEvent.click(compare);
    expectCollapsed();
    expect(other.getAttribute("aria-expanded")).toBe("true");
    expect(second.getByText(/Timed builds/)).toBeTruthy();
    fireEvent.click(compare);
    expect(open.getByText("Shortlist similarities")).toBeTruthy();
  });

  it("identifies the ladder that supplied a bonus when the linked dossier shows another region", () => {
    answer({
      ...ranking, methodologyVersion: "behavior_match_v9", rankingSignals: true,
      candidates: [
        candidate(1, { pulseId: "1-S2-1-98", region: "NA", contextBonus: 0.009 }),
        candidate(2, { pulseId: "2-S2-1-99", region: "EU", contextBonus: 0.004 }),
        candidate(3, { pulseId: "2-S2-1-101", region: "EU" }),
      ],
    });
    render(panel());
    expect(screen.queryByText(/This candidate groups linked characters/)).toBeNull();
    for (const toggle of screen.getAllByRole("button", { name: "Compare evidence" })) fireEvent.click(toggle);
    const note = screen.getByText(/This candidate groups linked characters/);
    expect(note.textContent).toContain("The bonus uses NA replays. The profile shown is on EU.");
    const linked = within(screen.getAllByTestId("identity-candidate-row")[1]);
    expect(linked.getByText(/Similar replay dates and MMR · \+0.4/)).toBeTruthy();
    fireEvent.click(linked.getByRole("button", { name: "Hide evidence" }));
    expect(screen.queryByText(/This candidate groups linked characters/)).toBeNull();
  });

  it("only shows a valid context adjustment in the expanded card without exposing database MMR", () => {
    const show = (contextBonus?: number) => answer({
      ...ranking, methodologyVersion: "behavior_match_v9", rankingSignals: true,
      candidates: [candidate(1, { source: "community", mmr: 6291, rankScore: 0.72, contextBonus })],
    });
    show(0.01);
    const view = render(panel());
    const row = within(screen.getByTestId("identity-candidate-row"));
    expect(row.queryByText(/Similar replay dates and MMR/)).toBeNull();
    fireEvent.click(row.getByRole("button", { name: "Compare evidence" }));
    expect(row.getByText("Similar replay dates and MMR · +1.0 ranking point")).toBeTruthy();
    expect(row.getByText("Gameplay before bonus · 71.0 / 100")).toBeTruthy();
    expect(row.queryByText(/6,?291/)).toBeNull();
    expect(row.getByText("Full-history score 72.0 / 100")).toBeTruthy();
    show(0.0009);
    view.rerender(panel());
    expect(row.getByText("Similar replay dates and MMR · <0.1 ranking points")).toBeTruthy();
    for (const invalid of [undefined, -0.005, 0, 0.011, NaN, Infinity]) {
      show(invalid);
      view.rerender(panel());
      expect(row.queryByText(/Similar replay dates and MMR/)).toBeNull();
    }
  });

  it("omits unmeasured shortlist signals in short games and older responses", () => {
    const base = { ...ranking, methodologyVersion: "behavior_match_v8" };
    const openingStyle = { style: 0.6, build: 0, targetGames: 0, candidateGames: 4, preset: 2 };
    answer({
      ...base, rankingSignals: true,
      candidates: [candidate(1, { evidence: { coverage: 1, openingStyle } })],
    });
    const view = render(panel());
    fireEvent.click(screen.getByRole("button", { name: "Compare evidence" }));
    const summary = screen.getByRole("region", { name: "Shortlist similarities" });
    expect(summary.textContent).toContain("Play style 60%");
    expect(summary.textContent).not.toMatch(/Opening build|Timed builds|Hotkey preset/);
    answer(base);
    view.rerender(panel());
    expect(screen.queryByRole("region", { name: "Shortlist similarities" })).toBeNull();
    fireEvent.click(screen.getByText("How identity matching works"));
    expect(screen.queryByText(/The first pass uses gameplay mechanics/)).toBeNull();
  });

  it("reports APM exclusions inside the screened total and explains the same-source rule for v8", () => {
    const show = (paceExcluded?: number, methodologyVersion = "behavior_match_v8", apmGapLimit = 200) => answer({
      ...ranking, methodologyVersion, apmGapLimit,
      scope: { ...ranking.scope, community: { ...pool, paceExcluded } },
    });
    show(29);
    const view = render(panel());
    const scope = screen.getByRole("region", { name: "Identity comparison scope" });
    expect(scope.textContent).toMatch(/1,234 same-race profiles.*29 profiles excluded before comparison.*1,205 profiles compared/);
    expect(scope.textContent).toContain("median APM gap of at least 200");
    fireEvent.click(screen.getByText("How identity matching works"));
    const rule = screen.getByText(/The APM filter compares/);
    expect(rule.textContent).toContain("SC2-reported values separately from estimates");
    expect(rule.textContent).toContain("positive APM and at least 120 seconds");
    expect(rule.textContent).toContain("200 or more in either direction for every qualifying source");
    expect(rule.textContent).toContain("Missing or shorter observations never trigger");
    show(1, "behavior_match_v8", 100);
    view.rerender(panel());
    expect(scope.textContent).toContain("1 profile excluded before comparison");
    expect(scope.textContent).toContain("median APM gap of at least 100");
    expect(rule.textContent).toContain("100 or more in either direction");
    answer({
      ...ranking, methodologyVersion: "behavior_match_v8",
      scope: { ...ranking.scope, community: { ...pool, paceExcluded: 1 } },
    });
    view.rerender(panel());
    expect(scope.textContent).toContain("median APM gap of at least 200");
    expect(rule.textContent).toContain("200 or more in either direction");
    for (const count of [0, undefined]) {
      show(count);
      view.rerender(panel());
      expect(scope.textContent).not.toContain("excluded before comparison");
    }
    show(29, "behavior_match_v7");
    view.rerender(panel());
    expect(scope.textContent).not.toContain("excluded before comparison");
    expect(screen.queryByText(/The APM filter compares/)).toBeNull();
  });

  it("compares observed assignment timing and camera order without treating the promotion as an identity", () => {
    const match = candidate(1, {
      race: "Protoss", rankScore: 0.62, patternMatch: 0.73, assignmentTimingPriority: true,
      evidence: { coverage: 1, assignmentTiming: timing },
    });
    answer({
      ...ranking, methodologyVersion: "behavior_match_v8", target: { ...ranking.target, race: "Protoss", raceCode: "P" },
      candidates: [match, detailedCandidate(2, 185)], assessment: { status: "lead", reason: "Stale lead" },
    });
    render(panel());
    const comparison = within(screen.getByRole("region", { name: "Opening assignment timing" }));
    expect(comparison.getByText("Ranked first by assignment timing")).toBeTruthy();
    expect(comparison.getByText("Probe")).toBeTruthy();
    expect(comparison.getByText("1 of 1,234")).toBeTruthy();
    expect(comparison.getByText(/Assignment gaps match/).textContent)
      .toContain("Group order differs. Only camera save 1 differs (slot 7 vs 4).");
    expect(comparison.getByText(/pattern score stays the same/).textContent).toContain("Live withholds a lead");
    const left = within(comparison.getByRole("group", { name: "Barcode" }));
    const right = within(comparison.getByRole("group", { name: "Candidate" }));
    expect(left.getByText("1 matching game")).toBeTruthy();
    expect(right.getByText("3 matching games")).toBeTruthy();
    expect(left.getByRole("list").textContent).toMatch(/Group 1.*178 ms.*Group 2.*134 ms.*Group 3/);
    expect(right.getByRole("list").textContent).toMatch(/Group 6.*178 ms.*Group 9.*134 ms.*Group 5/);
    expect(left.getByText("7 → 0 → 1 → 2 → 5 → 6")).toBeTruthy();
    expect(right.getByText("4 → 0 → 1 → 2 → 5 → 6")).toBeTruthy();
    expect(screen.getByText(/73% recent pattern match/)).toBeTruthy();
    expect(screen.getByText("Full-history score 62.0 / 100")).toBeTruthy();
    expect(screen.queryByText(/Stale lead|Closest behavioral lead/)).toBeNull();
    fireEvent.click(screen.getByText("How identity matching works"));
    expect(screen.getByText(/Before narrowing the search/).textContent).toContain("milliseconds");
    expect(screen.getByText(/total bonus to 6 points/)).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Compare barcode with" }), { target: { value: "candidate-2" } });
    expect(screen.queryByRole("region", { name: "Opening assignment timing" })).toBeNull();
  });

  it("keeps timing evidence visible without claiming a promotion or identical gaps", () => {
    const assignmentTiming = {
      ...timing, unitType: "Drone",
      candidate: { ...timing.candidate, cameraOrder: timing.target.cameraOrder, gapsMs: [179, 134] },
    };
    answer({ ...ranking, methodologyVersion: "behavior_match_v8", candidates: [
      candidate(1, { race: "Zerg", evidence: { coverage: 1, assignmentTiming } }),
    ] });
    render(panel());
    const comparison = within(screen.getByRole("region", { name: "Opening assignment timing" }));
    expect(comparison.getByText("Opening assignment timing")).toBeTruthy();
    expect(comparison.queryByText(/Ranked first/)).toBeNull();
    expect(comparison.getByText(/Assignment gaps differ/).textContent).toContain("Camera order matches.");
    expect(comparison.getByText(/identity remains uncertain/)).toBeTruthy();
  });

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
