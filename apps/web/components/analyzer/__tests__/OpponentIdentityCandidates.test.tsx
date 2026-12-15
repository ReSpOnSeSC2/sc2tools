import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({ useApi: vi.fn(), dbRev: 7 }));

vi.mock("@/lib/clientApi", () => ({ useApi: harness.useApi }));
vi.mock("@/lib/filterContext", () => ({ useFilters: () => ({ dbRev: harness.dbRev }) }));

import {
  OpponentIdentityCandidates,
  type OpponentIdentityCandidatesResponse,
} from "../OpponentIdentityCandidates";
import { candidate, detailedCandidate } from "./opponentIdentityFixtures";

function response(
  overrides: Partial<OpponentIdentityCandidatesResponse> = {},
): OpponentIdentityCandidatesResponse {
  return {
    status: "ready",
    calibrated: false,
    methodologyVersion: "behavior_match_v1",
    generatedAt: "2026-09-01T14:00:00.000Z",
    eligibility: {
      eligible: true,
      isBarcode: true,
      pulseResolved: false,
      mmrPresent: false,
      reasons: ["pulse_unresolved", "mmr_missing"],
    },
    target: {
      pulseId: "target",
      name: "IIlIlI",
      race: "Terran",
      raceCode: "T",
      games: 6,
      buildGames: 5,
      controlGroupGames: 4,
      evidenceMode: "build_and_control_groups",
      matchup: "TvP",
    },
    candidates: [candidate()],
    unknownLikelihood: 0.32,
    otherLikelihood: 0.06,
    scope: {
      source: "your_replay_history",
      searchedOpponents: 24,
      searchedGames: 318,
      truncated: false,
    },
    ...overrides,
  };
}

function apiResult(
  data: OpponentIdentityCandidatesResponse | null = response(),
  overrides: Record<string, unknown> = {},
) {
  return {
    data: data ?? undefined,
    error: undefined,
    isLoading: false,
    isValidating: false,
    mutate: vi.fn(),
    ...overrides,
  };
}

const communityScope = {
  source: "replay_history_and_community",
  searchedOpponents: 12,
  searchedGames: 145,
  truncated: false,
  community: { status: "searched" as const, profiles: 3500, compared: 22, games: 10125 },
};

beforeEach(() => {
  harness.dbRev = 7;
  harness.useApi.mockReset();
  harness.useApi.mockReturnValue(apiResult());
});

afterEach(cleanup);

describe("regional replay profiles", () => {
  const first = { ...detailedCandidate(1, 270), pulseId: "98-S2-1-100", name: "SamplePilot", region: "PTR", rankScore: 0.81 };
  const second = { ...detailedCandidate(2, 269), pulseId: "2-S2-1-101", name: "Ｓamplepilot", region: "EU", rankScore: 0.751 };
  const third = { ...detailedCandidate(3, 230), pulseId: "1-S2-1-102", name: "Alternate", region: "NA",
    rankScore: 0.712, linkedRegions: ["EU", "NA"] };
  const regionalPair = { unitType: "CommandCenter", slots: [3, 4, 5, 6, 7, 8], nextRank: 3, nextGap: 0.098 };
  const assessment = { status: "ambiguous" as const, matchQuality: "close" as const, gap: 0.059,
    reason: "Several different players remain plausible.", regionalPair };
  const data = response({
    methodologyVersion: "behavior_match_v9", assessment, candidates: [first, second, third],
    scope: { ...communityScope, community: { ...communityScope.community, targetGames: 3 } },
  });
  const panel = <OpponentIdentityCandidates pulseId="target" enabled />;
  const verdict = () => screen.getByRole("region", { name: "Identity evidence assessment" }).textContent;

  it("explains a possible shared player and separates the top-two gap from the next alternative", () => {
    harness.useApi.mockReturnValue(apiResult(data));
    render(panel);
    expect(verdict()).toContain("SamplePilot · Possible same player");
    expect(verdict()).toContain("PTR and EU profiles both use groups 3–8 for Command Center assignments");
    expect(verdict()).toContain("5.9-point gap is between those profiles");
    expect(verdict()).toContain("If both profiles belong to SamplePilot, the next alternative is #3 Alternate, 9.8 points behind #1");
    expect(verdict()).toContain("barcode match remains unverified");
    expect(verdict()).not.toMatch(/different players|Several players|lead|points apart/);
    const rows = screen.getAllByTestId("identity-candidate-row");
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain("Full-history score 81.0 / 100");
    expect(rows[1].textContent).toContain("Full-history score 75.1 / 100");
    expect(rows[0].textContent).not.toContain("Linked profiles");
    expect(rows[2].textContent).toContain("Linked profiles · EU, NA. Scores from EU.");
    const select = screen.getByRole("combobox", { name: "Compare barcode with" });
    expect(within(select).getAllByRole("option").map(node => node.textContent)).toEqual([
      "#1 · SamplePilot · PTR", "#2 · Ｓamplepilot · EU", "#3 · Alternate · EU + NA (linked)",
    ]);
    fireEvent.change(select, { target: { value: second.pulseId } });
    expect(screen.getByText("Candidate #2 · Ｓamplepilot")).toBeTruthy();
    fireEvent.change(select, { target: { value: third.pulseId } });
    expect(screen.getByText("Candidate #3 · Alternate · Linked profiles EU + NA")).toBeTruthy();
  });

  it("keeps an insufficient comparison cautious, preserves skipped slots, and omits an unavailable third profile", () => {
    harness.useApi.mockReturnValue(apiResult({ ...data, candidates: [first, second],
      assessment: { ...assessment, status: "insufficient", matchQuality: "inconclusive", gap: null,
        regionalPair: { ...regionalPair, slots: [0, 2, 5] } } }));
    render(panel);
    expect(verdict()).toContain("Possible same player");
    expect(verdict()).toContain("groups 0, 2, 5");
    expect(verdict()).not.toMatch(/alternative|#3|gap|limited or mixed/);
    expect(screen.getAllByText("Inconclusive")).toHaveLength(2);
  });

  it.each([undefined, { ...regionalPair, slots: [1, 3] }, { ...regionalPair, slots: [2, 2, 3] },
    { ...regionalPair, slots: [0, 1, 10] }, { ...regionalPair, unitType: "" }])(
    "uses neutral profile wording for a shared name without valid corroboration %#", pair => {
      harness.useApi.mockReturnValue(apiResult({ ...data, assessment: { ...assessment, regionalPair: pair } }));
      render(panel);
      expect(verdict()).toContain("Several profiles remain plausible");
      expect(verdict()).not.toMatch(/different players|same player|next alternative/);
    });

  it("withdraws the hint during refresh and if the result no longer supports it", () => {
    harness.useApi.mockReturnValue(apiResult(data));
    const view = render(panel);
    expect(verdict()).toContain("Possible same player");
    for (const changed of [
      apiResult(data, { isValidating: true }), apiResult(data, { error: new Error("Offline") }),
      apiResult({ ...data, scope: { ...communityScope, community: { ...communityScope.community, status: "unavailable" } } }),
      apiResult({ ...data, candidates: [first, { ...second, name: "Another" }] }),
      apiResult({ ...data, candidates: [first, { ...second, region: "PTR" }] }),
      apiResult({ ...data, candidates: [first, { ...second, race: "Zerg" }] }),
      apiResult({ ...data, candidates: [first, { ...second, linkedRegions: ["EU", "PTR"] }] }),
      apiResult({ ...data, assessment: { ...assessment, status: "lead" } }),
      apiResult({ ...data, assessment: { ...assessment, status: "insufficient", matchQuality: "unlikely" } }),
    ]) {
      harness.useApi.mockReturnValue(changed);
      view.rerender(<OpponentIdentityCandidates pulseId="target" enabled />);
      expect(screen.queryByText(/Possible same player|next alternative/)).toBeNull();
    }
  });
});

describe("OpponentIdentityCandidates", () => {
  it("does not fetch or render when identity matching is disabled", () => {
    const { container } = render(
      <OpponentIdentityCandidates
        pulseId="barcode/target"
        enabled={false}
        race="Terran"
      />,
    );

    expect(harness.useApi).toHaveBeenCalledWith(null, {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      refreshInterval: 0,
      keepPreviousData: false,
      shouldRetryOnError: false,
    }, { timeoutMs: 30_000 });
    expect(container.firstChild).toBeNull();
  });

  it("uses an encoded, database-revision-scoped endpoint", () => {
    render(<OpponentIdentityCandidates pulseId="barcode/target" enabled race="Terran" />);

    expect(harness.useApi).toHaveBeenCalledWith(
      "/v1/opponents/barcode%2Ftarget/identity-candidates#7",
      { revalidateOnFocus: false, revalidateOnReconnect: false, refreshInterval: 0, keepPreviousData: false, shouldRetryOnError: false },
      { timeoutMs: 30_000 },
    );
  });

  it("labels a legacy history-only comparison without making a site-wide likelihood claim", () => {
    harness.useApi.mockReturnValue(apiResult(response({
      assessment: { status: "lead", reason: "This local player stands out." },
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    expect(screen.getByText("Compared against your own replay history only.")).toBeTruthy();
    expect(screen.getByLabelText("Personal replay totals").textContent).toContain("History profiles24");
    expect(screen.queryByText(/Model estimates|Estimated likelihood|Closest behavioral lead|Site-wide search/)).toBeNull();
  });

  it("renders ranked leads with separate scores, unknown, and outside-top-five mass", () => {
    harness.useApi.mockReturnValue(apiResult(response({ scope: communityScope })));
    render(<OpponentIdentityCandidates pulseId="target" enabled race="Terran" />);

    expect(screen.getByText("Possible identity matches")).toBeTruthy();
    expect(screen.getByText("Experimental")).toBeTruthy();
    expect(screen.getByText("Unverified")).toBeTruthy();
    expect(screen.getByText("Terran only")).toBeTruthy();

    const row = screen.getByTestId("identity-candidate-row");
    expect(within(row).getByText("Clem")).toBeTruthy();
    expect(within(row).queryByText("Estimated likelihood")).toBeNull();
    const estimates = screen.getByText("Model estimates · uncalibrated");
    expect(estimates.closest("details")?.open).toBe(false);
    fireEvent.click(estimates);
    expect(screen.getByRole("columnheader", { name: "Estimated likelihood" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "42%" })).toBeTruthy();
    expect(within(row).getByText("Pattern match")).toBeTruthy();
    expect(within(row).getByText("91%")).toBeTruthy();
    expect(
      within(row).getByRole("progressbar", {
        name: "Build-order pattern 86%",
      }),
    ).toBeTruthy();
    expect(
      within(row).getByRole("progressbar", {
        name: "Control-group habits 96%",
      }),
    ).toBeTruthy();

    const unknown = screen.getByLabelText("Unlisted identity likelihoods");
    expect(within(unknown).getByText("Unknown player")).toBeTruthy();
    expect(within(unknown).getByText("32%")).toBeTruthy();
    expect(within(unknown).getByText("Outside top five")).toBeTruthy();
    expect(
      within(unknown).getByLabelText(
        "6% likelihood across known candidates outside the top five",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Estimated likelihood is uncalibrated/i)).toBeTruthy();
    expect(screen.getByText(/no profile is linked automatically/i)).toBeTruthy();
  });

  it("expands detailed build and logical control-group evidence and links safely", () => {
    harness.useApi.mockReturnValue(
      apiResult(
        response({
          candidates: [
            candidate(1, {
              caveats: ["single_target_replay"],
            }),
          ],
        }),
      ),
    );
    render(
      <OpponentIdentityCandidates pulseId="target" enabled race="Terran" />,
    );

    const compare = screen.getByRole("button", { name: "Compare evidence" });
    expect(compare.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Shared builds")).toBeNull();

    fireEvent.click(compare);
    expect(compare.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Shared builds")).toBeTruthy();
    expect(screen.getByText("2-1-1")).toBeTruthy();
    expect(screen.getByText("Factory")).toBeTruthy();
    expect(screen.getByText("Group 1")).toBeTruthy();
    expect(screen.getByText("Group 4")).toBeTruthy();
    expect(
      screen.getByText(/Only one target replay contributed evidence/i),
    ).toBeTruthy();

    const dossier = screen.getByRole("link", {
      name: "Open Clem opponent dossier",
    });
    expect(dossier.getAttribute("href")).toBe(
      "/app/opponents/candidate%2Fa",
    );
  });

  it("bounds a malformed oversized response to five visible candidates", () => {
    harness.useApi.mockReturnValue(
      apiResult(
        response({
          candidates: Array.from({ length: 6 }, (_, index) =>
            candidate(index + 1),
          ),
        }),
      ),
    );
    render(<OpponentIdentityCandidates pulseId="target" enabled />);

    expect(screen.getAllByTestId("identity-candidate-row")).toHaveLength(5);
    expect(screen.queryByText("Player 6")).toBeNull();
  });

  it("shows the evidence assessment and separates label-only builds from detailed replay measurements", () => {
    const base = candidate();
    harness.useApi.mockReturnValue(apiResult(response({
      methodologyVersion: "behavior_match_v2",
      assessment: {
        status: "insufficient",
        reason: "The target needs repeated behavioral evidence.",
      },
      target: {
        ...response().target,
        games: 1,
        buildGames: 1,
        controlGroupGames: 1,
        advancedControlGroupGames: 1,
        actionGames: 1,
        signatureVersion: 2,
        evidenceMode: "behavioral",
      },
      candidates: [candidate(1, {
        evidence: {
          coverage: 0.8,
          buildOrders: {
            ...base.evidence.buildOrders!,
            score: 0.55,
            detailLevel: "labels_only",
            milestoneSamples: { target: 0, candidate: 0 },
            sharedMilestones: [],
          },
          controlGroups: {
            ...base.evidence.controlGroups!,
            advancedSamples: { target: 1, candidate: 3 },
            dimensions: [{
              key: "event_rate",
              label: "Control-group activity rate",
              score: 0.94,
              targetSamples: 1,
              candidateSamples: 3,
              targetValue: 34.6,
              candidateValue: 32.5,
              unit: "per_minute",
            }],
          },
          actions: {
            score: 0.72,
            targetSamples: 1,
            candidateSamples: 3,
            targetEvents: 1200,
            candidateEvents: 4500,
            consistency: { target: null, candidate: 0.89 },
            highlights: ["Similar action cadence"],
            dimensions: [{
              key: "command_rate",
              label: "Recorded command rate",
              score: 0.76,
              targetSamples: 1,
              candidateSamples: 3,
              targetValue: 115,
              candidateValue: 132,
              unit: "per_minute",
            }],
          },
        },
        caveats: ["labels_only_build_evidence", "sparse_action_events"],
      })],
    })));

    render(<OpponentIdentityCandidates pulseId="target" enabled />);

    expect(screen.getByLabelText("Identity evidence assessment").textContent)
      .toContain("Evidence is too limited to identify a player");
    expect(screen.getByText(/Only one target replay is available/)).toBeTruthy();
    expect(screen.getByText(/1 detailed control-group game ·/)).toBeTruthy();
    expect(screen.getByText("Build labels only · no comparable opening timings")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Replay-action habits 72%" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Compare evidence" }));

    const controls = screen.getByRole("table", { name: "Control-group measurements" });
    expect(within(controls).getByText("34.6/min")).toBeTruthy();
    expect(within(controls).getByText("32.5/min")).toBeTruthy();
    expect(within(controls).getByText("94%")).toBeTruthy();
    const actions = screen.getByRole("table", { name: "Replay-action measurements" });
    expect(within(actions).getByText("115/min")).toBeTruthy();
    expect(screen.getByText(/Recorded events: 1,200 target · 4,500 candidate/)).toBeTruthy();
    expect(screen.getByText(/target needs repeated games · candidate 89%/)).toBeTruthy();
    expect(screen.getByText(/Consistency of action mix across games/)).toBeTruthy();
    expect(screen.getByText(/Physical keystrokes,/)).toBeTruthy();
    expect(screen.getByText(/Only classified build labels can be compared/)).toBeTruthy();
    expect(screen.getByText(/Too few recorded actions/)).toBeTruthy();
  });

  it("keeps unavailable measurements distinct from zero similarity and exposes reprocessing gaps", () => {
    const base = candidate();
    harness.useApi.mockReturnValue(apiResult(response({
      target: { ...response().target, signatureVersion: 2 },
      candidates: [candidate(1, {
        evidence: {
          ...base.evidence,
          controlGroups: {
            ...base.evidence.controlGroups!,
            advancedSamples: { target: 0, candidate: 2 },
            dimensions: [{
              key: "phase_usage",
              label: "Usage by game phase",
              score: null,
              targetSamples: 0,
              candidateSamples: 2,
            }, {
              key: "double_tap",
              label: "Double-tap rhythm",
              score: 0,
              targetSamples: 4,
              candidateSamples: 7,
              targetValue: 0,
              candidateValue: 0.5,
              unit: "ratio",
            }],
          },
          actions: null,
        },
      })],
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);

    expect(screen.getByText("Replay-action habits")).toBeTruthy();
    expect(screen.queryByRole("progressbar", { name: /Replay-action habits/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Compare evidence" }));

    const table = screen.getByRole("table", { name: "Control-group measurements" });
    const missing = within(table).getByRole("rowheader", { name: "Usage by game phase" }).closest("tr")!;
    expect(within(missing).getByText("Unavailable")).toBeTruthy();
    expect(within(missing).getByText("No samples")).toBeTruthy();
    expect(within(missing).queryByText("0%")).toBeNull();
    const zero = within(table).getByRole("rowheader", { name: "Double-tap rhythm" }).closest("tr")!;
    expect(within(zero).getAllByText("0%")).toHaveLength(2);
    expect(within(zero).getByText("50%")).toBeTruthy();
    expect(screen.getByText(/Reprocess older replays to compare detailed timing/)).toBeTruthy();
    expect(screen.getByText("This evidence channel was not available for both profiles.")).toBeTruthy();
  });

  it("renders an ambiguous assessment without promoting a candidate to a verified identity", () => {
    harness.useApi.mockReturnValue(apiResult(response({
      assessment: { status: "ambiguous", reason: "The leading patterns are similarly close." },
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);

    expect(screen.getByText("Several players remain plausible")).toBeTruthy();
    expect(screen.getByText("The leading patterns are similarly close.")).toBeTruthy();
    expect(screen.getByText("Unverified")).toBeTruthy();
  });

  it("shows exact same-unit membership, slot zero, and actual opening order without implying both players match", () => {
    const base = candidate();
    harness.useApi.mockReturnValue(apiResult(response({
      methodologyVersion: "behavior_match_v3",
      target: { ...response().target, signatureVersion: 3, membershipGames: 4, cameraGames: 4 },
      candidates: [candidate(1, {
        evidence: {
          ...base.evidence,
          controlGroups: {
            ...base.evidence.controlGroups!,
            membershipSamples: { target: 4, candidate: 7 },
            membershipHabits: [{
              unitType: "Nexus", slots: [0, 3], targetGames: 4, candidateGames: 0, targetFirstSec: 1.2,
            }, {
              unitType: "Nexus", slots: [3], targetGames: 4, candidateGames: 7, targetFirstSec: 0, candidateFirstSec: 2.8,
            }],
            openingExamples: {
              target: [
                { slot: 3, action: "set", atSec: 0, units: [{ name: "Nexus", count: 1 }] },
                { slot: 0, action: "add", atSec: 1.2, units: [{ name: "Nexus", count: 1 }] },
                { slot: 3, action: "recall", atSec: 1.5, units: [{ name: "Nexus", count: 1 }] },
              ],
              candidate: [{ slot: 3, action: "set", atSec: 2.8, units: [{ name: "Nexus", count: 2 }] }],
            },
          },
        },
      })],
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    fireEvent.click(screen.getByRole("button", { name: "Compare evidence" }));

    const table = screen.getByRole("table", { name: "Units and buildings assigned to groups" });
    const pair = within(table).getByRole("rowheader", { name: "Nexus Same unit · groups 0 + 3" }).closest("tr")!;
    expect(within(pair).getByText("4 / 4 games")).toBeTruthy();
    expect(within(pair).getByText("Not observed in 7 games")).toBeTruthy();
    expect(within(pair).getByText("Typical first at 0:01.2")).toBeTruthy();
    const single = within(table).getByRole("rowheader", { name: "Nexus Group 3" }).closest("tr")!;
    expect(within(single).getByText("7 / 7 games")).toBeTruthy();
    expect(within(single).getByText("Typical first at 0:00.0")).toBeTruthy();
    const opening = screen.getByRole("list", { name: "Target opening" });
    const steps = within(opening).getAllByRole("listitem");
    expect(steps[0].textContent).toContain("0:00.0 · Set group 3");
    expect(steps[1].textContent).toContain("0:01.2 · Add to group 0");
    expect(steps[2].textContent).toContain("0:01.5 · Recall group 3");
    expect(screen.getByRole("region", { name: "Opening group examples" })).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Candidate opening" })).getByText("Nexus ×2")).toBeTruthy();
    expect(screen.getByText(/These are individual game examples/)).toBeTruthy();
    expect(screen.getByText(/Decoded group membership: 4 games/)).toBeTruthy();
  });

  it("distinguishes missing membership extraction from an observed absent habit", () => {
    const base = candidate();
    harness.useApi.mockReturnValue(apiResult(response({
      candidates: [candidate(1, {
        evidence: {
          ...base.evidence,
          controlGroups: {
            ...base.evidence.controlGroups!,
            membershipSamples: { target: 0, candidate: 3 },
            membershipHabits: [{ unitType: "Nexus", slots: [0], targetGames: 0, candidateGames: 3, candidateFirstSec: 0 }],
          },
        },
      })],
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    fireEvent.click(screen.getByRole("button", { name: "Compare evidence" }));

    const table = screen.getByRole("table", { name: "Units and buildings assigned to groups" });
    expect(within(table).getByText("No decoded games")).toBeTruthy();
    expect(within(table).queryByText(/Not observed/)).toBeNull();
    expect(within(table).getByRole("rowheader", { name: "Nexus Group 0" })).toBeTruthy();
    expect(screen.getByText(/Reprocess older replays to compare assigned units/)).toBeTruthy();
  });

  it("labels camera slot saves as decoded and position returns as inferred without claiming physical camera keys", () => {
    const base = candidate();
    harness.useApi.mockReturnValue(apiResult(response({
      candidates: [candidate(1, {
        evidence: {
          ...base.evidence,
          actions: {
            score: 0.8, targetSamples: 4, candidateSamples: 7, highlights: [],
            cameraHabits: {
              targetSamples: 4, candidateSamples: 7, returnAttribution: "position_only",
              slots: [{
                slot: 0, targetGames: 4, candidateGames: 7, targetFirstSaveSec: 0,
                candidateFirstSaveSec: 3.8, targetSavesPerGame: 1, candidateSavesPerGame: 1.2,
                targetReturnsPerGame: 0, candidateReturnsPerGame: 12.4,
              }, { slot: 7, targetGames: 4, candidateGames: 0 }],
            },
          },
        },
      })],
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    fireEvent.click(screen.getByRole("button", { name: "Compare evidence" }));

    const table = screen.getByRole("table", { name: "Camera bookmark slots" });
    expect(within(table).getByRole("rowheader", { name: "Bookmark slot 0" })).toBeTruthy();
    expect(within(table).getByRole("rowheader", { name: "Bookmark slot 7" })).toBeTruthy();
    expect(within(table).getByText("Typical first at 0:00.0")).toBeTruthy();
    expect(within(table).getByText("0 inferred returns/game")).toBeTruthy();
    expect(within(table).getByText("12.4 inferred returns/game")).toBeTruthy();
    expect(within(table).getByText("Not observed in 7 games")).toBeTruthy();
    expect(screen.getByText(/it does not confirm a hotkey press/)).toBeTruthy();
    expect(within(table).queryByText(/F[1-9]/)).toBeNull();
  });

  it.each([0, 3])("distinguishes zero camera saves from missing camera decoding with %i games", (samples) => {
    const base = candidate();
    harness.useApi.mockReturnValue(apiResult(response({
      candidates: [candidate(1, {
        evidence: {
          ...base.evidence,
          actions: {
            score: 0.8, targetSamples: 4, candidateSamples: 7, highlights: [],
            cameraHabits: { targetSamples: samples, candidateSamples: samples, returnAttribution: "position_only", slots: [] },
          },
        },
      })],
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    fireEvent.click(screen.getByRole("button", { name: "Compare evidence" }));

    expect(screen.getByText(samples
      ? "No bookmark saves were observed in the decoded games."
      : "No decoded camera bookmark evidence is available. Reprocess older replays to add it.")).toBeTruthy();
  });

  it("keeps the card stable while candidates load", () => {
    harness.useApi.mockReturnValue(
      apiResult(null, { isLoading: true, isValidating: true }),
    );
    render(
      <OpponentIdentityCandidates pulseId="target" enabled race="Zerg" />,
    );

    expect(screen.getByText("Possible identity matches")).toBeTruthy();
    expect(
      screen.getByLabelText("Loading possible identity matches"),
    ).toBeTruthy();
  });

  it("shows a retryable error without inventing an empty result", () => {
    const mutate = vi.fn();
    harness.useApi.mockReturnValue(
      apiResult(null, {
        error: { status: 503, message: "Matcher temporarily unavailable." },
        mutate,
      }),
    );
    render(<OpponentIdentityCandidates pulseId="target" enabled />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Matcher temporarily unavailable.");
    expect(
      screen.queryByText("No credible same-race candidates yet"),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      status: "insufficient_data" as const,
      heading: "More replay evidence is needed",
      code: "target_signature_missing",
      message: "Re-sync this replay to extract build and control-group evidence.",
    },
    {
      status: "no_candidates" as const,
      heading: "No credible same-race candidates yet",
      code: "comparable_evidence_missing",
      message:
        "Known same-race opponents exist, but none has enough comparable replay evidence yet.",
    },
  ])("renders the $status state distinctly", ({ status, heading, code, message }) => {
    harness.useApi.mockReturnValue(
      apiResult(
        response({
          status,
          candidates: [],
          insufficiency: { code, message },
        }),
      ),
    );
    render(<OpponentIdentityCandidates pulseId="target" enabled />);

    expect(screen.getByText(heading)).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByTestId("identity-candidate-row")).toBeNull();
  });

  it("retains ready candidates and announces background refreshes", () => {
    harness.useApi.mockReturnValue(apiResult(response(), { isValidating: true }));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);

    expect(screen.getByText("Clem")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(
      "Refreshing evidence",
    );
  });

  it("never renders a retained comparison for another opponent", () => {
    const mutate = vi.fn();
    harness.useApi.mockReturnValue(apiResult(response(), { mutate }));
    render(<OpponentIdentityCandidates pulseId="another" enabled />);
    expect(screen.queryByTestId("identity-candidate-row")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("did not match");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mutate).toHaveBeenCalledOnce();
  });

  it("keeps stale comparisons visibly marked only for the same profile", () => {
    const mutate = vi.fn();
    harness.useApi.mockReturnValue(apiResult(response(), { error: { message: "Timeout" }, mutate }));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    expect(screen.getByRole("alert").textContent).toContain("previous comparison");
    expect(screen.getByTestId("identity-candidate-row")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry comparison" }));
    expect(mutate).toHaveBeenCalledOnce();
  });

  it("refreshes on demand and hides retained results after loss of access", () => {
    const mutate = vi.fn();
    harness.useApi.mockReturnValue(apiResult(response(), { mutate }));
    const view = render(<OpponentIdentityCandidates pulseId="target" enabled />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh search" }));
    expect(mutate).toHaveBeenCalledOnce();
    harness.useApi.mockReturnValue(apiResult(response(), { error: { status: 404, message: "Opponent unavailable" }, mutate }));
    view.rerender(<OpponentIdentityCandidates pulseId="target" enabled />);
    expect(screen.queryByTestId("identity-candidate-row")).toBeNull();
  });

  it("compares rates and slot distributions, retaining the selected identity through a rerank", () => {
    const first = detailedCandidate(1, 315.6), second = detailedCandidate(2, 221.1);
    const data = response({
      methodologyVersion: "behavior_match_v5",
      target: { ...response().target, signatureVersion: 3, paceGames: 3, targetingGames: 2, screenGames: 0, flowGames: 3 },
      assessment: { status: "ambiguous", reason: "Near tie.", gap: 0.012 },
      candidates: [first, second],
    });
    harness.useApi.mockReturnValue(apiResult(data));
    const view = render(<OpponentIdentityCandidates pulseId="target" enabled />);
    expect(screen.getByText(/1.2 points apart/)).toBeTruthy();
    expect(screen.getByText(/same player to qualify before and after/)).toBeTruthy();
    const pace = screen.getByRole("table", { name: "Median replay measurements" });
    expect(within(pace).getByText("Actions (APM)")).toBeTruthy();
    const selections = within(pace).getByRole("row", { name: /Selections/ });
    expect(within(selections).getByText("58")).toBeTruthy();
    expect(within(selections).getByText("56")).toBeTruthy();
    expect(within(selections).queryByText(/SPM/)).toBeNull();
    const screens = within(pace).getByRole("row", { name: /Screens per minute/ });
    expect(within(screens).getByText(/≥10 map units/)).toBeTruthy();
    expect(within(screens).getByText("0")).toBeTruthy();
    expect(within(screens).getByText("10.8")).toBeTruthy();
    expect(within(pace).getByText("Whole game")).toBeTruthy();
    expect(within(pace).getByText(/First 10 minutes/)).toBeTruthy();
    expect(within(pace).getByText("3 games").closest("th")?.textContent).toContain("Barcode");
    expect(within(pace).getByText("6 games").closest("th")?.textContent).toContain("Candidate");
    expect(within(pace).getByText("315.6")).toBeTruthy();
    expect(within(pace).getByText("Orders + retargets")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Share of group recalls" })).toBeNull();
    const camera = screen.getByRole("group", { name: "Games with a camera hotkey save" });
    expect(within(camera).getByText(/0 barcode games · 6 candidate games/)).toBeTruthy();
    expect(screen.getByText(/100% means a save in that slot in every measured game/)).toBeTruthy();
    expect(within(camera).getAllByRole("columnheader", { name: /Slot / })).toHaveLength(8);
    expect(within(camera).getAllByText("—")).toHaveLength(8);
    expect(within(camera).getByText("50")).toBeTruthy();
    expect(screen.queryByText(/Most similar habit|Least similar habit/)).toBeNull();
    const select = screen.getByRole("combobox", { name: "Compare barcode with" });
    fireEvent.change(select, { target: { value: second.pulseId } });
    expect(within(pace).getByText("221.1")).toBeTruthy();
    harness.useApi.mockReturnValue(apiResult({ ...data, candidates: [{ ...second, rank: 1 }, { ...first, rank: 2 }] }));
    view.rerender(<OpponentIdentityCandidates pulseId="target" enabled />);
    expect(within(pace).getByText("221.1")).toBeTruthy();
    harness.useApi.mockReturnValue(apiResult({ ...data, candidates: [first] }));
    view.rerender(<OpponentIdentityCandidates pulseId="target" enabled />);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(within(pace).getByText("315.6")).toBeTruthy();
    expect(screen.getByText(/3 games with pace data/)).toBeTruthy();
  });

  it("separates per-player queue medians from their similarity and explains the comparison", () => {
    harness.useApi.mockReturnValue(apiResult(response({
      methodologyVersion: "behavior_match_v4",
      target: { ...response().target, signatureVersion: 3 },
      candidates: [detailedCandidate(1, 312)],
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    const table = screen.getByRole("table", { name: "Median replay measurements" });
    const queue = within(table).getByRole("row", { name: /Queued command share/ });
    expect(within(queue).getByText("15.3%")).toBeTruthy();
    expect(within(queue).getByText("17.2%")).toBeTruthy();
    expect(within(queue).queryByText("71%")).toBeNull();
    const summary = screen.getByText("How these measurements work");
    fireEvent.click(summary);
    const details = summary.closest("details")!;
    expect(details.open).toBe(true);
    expect(details.textContent).toContain("includes recorded repeats and excludes retargets");
    expect(details.textContent).toContain("average each slot’s share across games");
    fireEvent.click(screen.getByRole("button", { name: "Compare evidence" }));
    const actions = screen.getByRole("table", { name: "Replay-action measurements" });
    expect(within(actions).getByText("Camera hotkeys · share of saves by slot")).toBeTruthy();
    expect(within(actions).getByText("Selections per minute (whole game)")).toBeTruthy();
    expect(within(actions).getByText("Screens per minute (camera jumps ≥10 map units)")).toBeTruthy();
    const comparison = within(actions).getByRole("row", { name: /Queued command share/ });
    expect(within(comparison).getByText("15.3%")).toBeTruthy();
    expect(within(comparison).getByText("17.2%")).toBeTruthy();
    expect(within(comparison).getByText("71%")).toBeTruthy();
  });

  it("keeps sparse measurements, recorded zeroes and tiny shares distinct", () => {
    const player = detailedCandidate(1, 311);
    player.evidence.actions!.dimensions = [
      { key: "spm", label: "Selections", score: 0.96, targetSamples: 4, candidateSamples: 6,
        targetValue: 75, candidateValue: 72, unit: "per_minute" },
      { key: "screen_rate", label: "Large camera jumps", score: null, targetSamples: 0, candidateSamples: 6,
        candidateValue: 0, unit: "per_minute" },
      { key: "queued_commands", label: "Queued command share", score: 0.99, targetSamples: 1, candidateSamples: 6,
        targetValue: 0.0001, candidateValue: 0, unit: "ratio" },
    ];
    harness.useApi.mockReturnValue(apiResult(response({ candidates: [player] })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    const table = screen.getByRole("table", { name: "Median replay measurements" });
    const screens = within(table).getByRole("row", { name: /Screens per minute/ });
    expect(within(screens).getByRole("cell", { name: "No measurement" }).textContent).toBe("—");
    expect(within(screens).getByText("0")).toBeTruthy();
    const queued = within(table).getByRole("row", { name: /Queued command share/ });
    expect(within(queued).getByText("<0.1%")).toBeTruthy();
    expect(within(queued).getByText("0%")).toBeTruthy();
    expect(within(queued).getByText("1 game")).toBeTruthy();
    expect(within(table).getByText("4 games").closest("tr")?.textContent).toContain("Selections");
    expect(within(table).getByText("6 games").closest("th")?.textContent).toContain("Candidate");
  });

  it("shows per-slot commands and lets the keyboard switch evidence families", () => {
    harness.useApi.mockReturnValue(apiResult(response({ candidates: [detailedCandidate(1, 312)] })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    fireEvent.click(screen.getByRole("button", { name: "Compare evidence" }));
    const groups = screen.getByRole("table", { name: /follow-up commands/ });
    expect(within(groups).getByText("TrainMarine")).toBeTruthy();
    expect(within(groups).getByText("TrainSCV")).toBeTruthy();
    expect(within(groups).getByText("0% of recalls")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Groups" }));
    expect(screen.queryByRole("table", { name: "Replay-action measurements" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("radio", { name: "Groups" }), { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Actions" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("table", { name: /follow-up commands/ })).toBeNull();
    expect(screen.getByRole("table", { name: "Replay-action measurements" })).toBeTruthy();
    expect(screen.getByText(/Only one candidate replay/)).toBeTruthy();
    expect(screen.getByText(/Some habits differ/)).toBeTruthy();
    expect(screen.getByText(/Some input measurements/)).toBeTruthy();
  });

  it("labels a one-game lead as provisional and keeps older early-game rates separate", () => {
    const player = detailedCandidate(1, 310);
    player.confidence = "low";
    player.evidence.actions!.dimensions = [
      { key: "apm", label: "APM", score: null, targetSamples: 0, candidateSamples: 0 },
      { key: "input_rate", label: "Early actions", score: 0.7, targetSamples: 1, candidateSamples: 4,
        targetValue: 180, candidateValue: 210, unit: "per_minute" },
    ];
    harness.useApi.mockReturnValue(apiResult(response({
      scope: communityScope,
      target: { ...response().target, games: 1, signatureVersion: 3, paceGames: 0 },
      assessment: { status: "lead", gap: 0.12, reason: "Small sample." },
      candidates: [player],
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    expect(screen.getByText("Provisional lead · Clem")).toBeTruthy();
    expect(screen.getByText("Low evidence")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Median replay measurements" });
    expect(within(table).queryByText("Actions (APM)")).toBeNull();
    expect(within(table).getByText("Early actions")).toBeTruthy();
    expect(within(table).getByText("180")).toBeTruthy();
    expect(within(table).queryByText("Whole game")).toBeNull();
    expect(screen.getByText(/Screens per minute unavailable/)).toBeTruthy();
    fireEvent.click(screen.getByText(/Re-sync help/));
    expect(screen.getByRole("link", { name: "Replay import help" }).getAttribute("href")).toBe("/help/desktop-app-import");
    expect(screen.getByRole("link", { name: "re-import them in your browser" }).getAttribute("href")).toBe("/help/browser-import");
  });

  it("shows database measurements but omits individual examples and unconfirmed public links", () => {
    const shared = { ...detailedCandidate(1, 417.5), source: "community" as const, rankScore: 0.81 };
    shared.sample.targetGames = 21;
    shared.sample.databaseTargetGames = 15;
    shared.sample.databaseGames = 12;
    shared.evidence.controlGroups!.openingExamples = {
      target: [{ action: "set", slot: 1, atSec: 6, units: [{ name: "IndividualObservation", count: 1 }] }],
      candidate: [],
    };
    harness.useApi.mockReturnValue(apiResult(response({
      target: { ...response().target, communityGames: 15 },
      candidates: [shared],
      scope: communityScope,
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    expect(screen.getByText(/10,125 game samples screened across 3,500 same-race/)).toBeTruthy();
    expect(screen.getByText(/22 compared in detail/)).toBeTruthy();
    expect(screen.getByText(/15 additional barcode games/)).toBeTruthy();
    expect(screen.getByRole("region", { name: "Replay fingerprint" })).toBeTruthy();
    const row = screen.getByTestId("identity-candidate-row");
    expect(within(row).getByText("Replay database")).toBeTruthy();
    expect(within(row).queryByText(/MMR/)).toBeNull();
    expect(within(row).getByText("Ranking score 81.0 / 100")).toBeTruthy();
    expect(within(row).getByText("Build-order pattern")).toBeTruthy();
    expect(screen.getByText("417.5")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Compare evidence" }));
    expect(screen.getByText("TrainMarine")).toBeTruthy();
    expect(screen.getByText(/15 of 21 barcode games/)).toBeTruthy();
    expect(screen.getByText(/12 of 12 candidate games/)).toBeTruthy();
    expect(screen.queryByText(/IndividualObservation/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Opening group examples" })).toBeNull();
    expect(within(row).getByRole("progressbar", { name: "Control-group habits 96%" })).toBeTruthy();
    expect(within(row).queryByRole("link")).toBeNull();
  });

  it("uses the combined target sample while distinguishing history limits from database screening", () => {
    harness.useApi.mockReturnValue(apiResult(response({
      target: { ...response().target, games: 1, communityGames: 7 },
      scope: { ...communityScope, truncated: true },
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    expect(screen.queryByText(/Only one target replay is available/)).toBeNull();
    expect(screen.queryByText(/limit in your own replay history/)).toBeNull();
    expect(screen.getByLabelText("Site-wide replay totals").textContent).toContain("Profiles screened3,500");
    expect(screen.getByText(/Only the personal history sample was limited/)).toBeTruthy();
    fireEvent.click(screen.getByText("How identity matching works"));
    expect(screen.getByText(/screens all available same-race profiles/).textContent).toContain("A player can appear after a single game");
  });

  it("links eligible public profiles and lets a player inspect pooled history without exposing examples", () => {
    const shared = { ...detailedCandidate(1, 417.5), source: "community" as const, communityProfileAvailable: true };
    const known = detailedCandidate(2, 275.1);
    known.sample.databaseGames = 8;
    known.evidence.controlGroups!.openingExamples = { target: [], candidate: [] };
    harness.useApi.mockReturnValue(apiResult(response({
      scope: communityScope,
      candidates: [shared, known],
      target: { ...response().target, communityGames: 4 },
    })));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    expect(screen.getByText("History + database")).toBeTruthy();
    expect(screen.getByText("417.5")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: known.pulseId } });
    expect(screen.getByText("275.1")).toBeTruthy();
    expect(screen.queryByText("417.5")).toBeNull();
    expect(screen.getByRole("link", { name: "Open Clem community profile" }).getAttribute("href")).toBe("/community/opponents/candidate%2Fa");
    fireEvent.click(screen.getAllByRole("button", { name: "Compare evidence" })[1]);
    expect(screen.getByText(/8 of 12 candidate games/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Opening group examples" })).toBeNull();
    expect(screen.getByRole("link", { name: "Open Player 2 opponent dossier" }).getAttribute("href")).toBe("/app/opponents/candidate-2");
  });

  it("offers retry when database search is unavailable and hides history-only candidates", () => {
    const mutate = vi.fn();
    const data = response({ scope: {
      ...response().scope, community: { ...communityScope.community, status: "unavailable" },
    } });
    harness.useApi.mockReturnValue(apiResult(data, { mutate }));
    render(<OpponentIdentityCandidates pulseId="target" enabled />);
    expect(screen.getByRole("status").textContent).toContain("site-wide replay search is temporarily unavailable");
    expect(screen.queryByTestId("identity-candidate-row")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry database search" }));
    expect(mutate).toHaveBeenCalledOnce();
  });

  it("renders nothing when the backend rejects a readable profile", () => {
    harness.useApi.mockReturnValue(
      apiResult(
        response({
          status: "not_eligible",
          eligibility: {
            eligible: false,
            isBarcode: false,
            pulseResolved: true,
            mmrPresent: true,
            reasons: [],
          },
          candidates: [],
        }),
      ),
    );
    const { container } = render(
      <OpponentIdentityCandidates pulseId="target" enabled />,
    );

    expect(container.firstChild).toBeNull();
  });
});
