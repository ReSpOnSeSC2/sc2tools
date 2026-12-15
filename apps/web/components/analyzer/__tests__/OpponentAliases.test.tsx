import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpponentIdentityCandidates, type OpponentIdentityCandidatesResponse } from "../OpponentIdentityCandidates";
import { detailedCandidate } from "./opponentIdentityFixtures";

const api = vi.hoisted(() => ({ useApi: vi.fn(), mutate: vi.fn() }));
vi.mock("@/lib/clientApi", () => ({ useApi: api.useApi }));
vi.mock("@/lib/filterContext", () => ({ useFilters: () => ({ dbRev: 7 }) }));

const targetId = "rival/a";
const match = detailedCandidate(1, 310);
match.evidence.controlGroups!.layoutHabits = {
  wholeHistory: true, targetSamples: 6, candidateSamples: 12,
  rows: [{ unitType: "CommandCenter", slots: [
    { slot: 3, targetGames: 1, candidateGames: 5, targetTimedGames: 1, candidateTimedGames: 5 },
    { slot: 4, targetGames: 4, candidateGames: 6, targetTimedGames: 4, candidateTimedGames: 6 },
  ] }],
};
const response: OpponentIdentityCandidatesResponse = {
  mode: "aliases", status: "ready", calibrated: false, methodologyVersion: "behavior_match_v8",
  rankingSignals: true, archiveLayoutsAvailable: true,
  eligibility: { eligible: true, isBarcode: false, pulseResolved: true, mmrPresent: true, reasons: [] },
  target: {
    pulseId: targetId, name: "Rival", race: "Terran", raceCode: "T", games: 6, signatureVersion: 3,
    otherNames: [{ name: "Earlier", games: 2 }, { name: "Older", games: 1 }],
  },
  candidates: [{ ...match, rankScore: 0.88 }, detailedCandidate(2, 299)],
  assessment: { status: "lead", reason: "Group and camera patterns agree." },
  unknownLikelihood: 0.16, otherLikelihood: 0,
  scope: {
    source: "replay_history_and_community", searchedOpponents: 20, searchedGames: 190, truncated: false,
    community: { status: "searched", profiles: 100, compared: 90, targetGames: 6, games: 500 },
  },
};
const panel = <OpponentIdentityCandidates pulseId={targetId} enabled aliases />;
function answer(data: unknown, state = {}) {
  api.useApi.mockReturnValue({ data, mutate: api.mutate, ...state });
}
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

describe("possible aliases for named opponents", () => {
  it("shows the shared opening with camera order, game counts and assignment times before expansion", () => {
    const opening = {
      kind: "opening", steps: [{ type: "Nexus", slot: 1 }, { type: "Probe", slot: 2 }],
      cameras: [0, 1, 2, 3], profiles: 12, compared: 800,
      target: { games: 3, samples: 6, atSec: 3.4 }, candidate: { games: 5, samples: 7, atSec: 4.4 },
    };
    const controlGroups = { ...match.evidence.controlGroups, layoutHabits: { rows: [], routines: [opening] } };
    answer({ ...response, candidates: [{ ...match, evidence: { ...match.evidence, controlGroups } }] });
    render(panel);
    const list = screen.getByRole("list", { name: "Ranked possible aliases" });
    expect(list.textContent).toContain("Nexus on 1 → Probe on 2 · Camera saves 0 → 1 → 2 → 3");
    expect(list.textContent).toContain("Opponent 3/6 games");
    expect(list.textContent).toContain("Candidate 5/7 games");
    expect(list.textContent).toContain("0:03.4 vs 0:04.4");
  });

  it("separates character records from a compact gameplay shortlist and shows neutral comparison labels", () => {
    answer(response);
    const view = render(panel);
    expect(api.useApi).toHaveBeenCalledWith("/v1/opponents/rival%2Fa/identity-candidates?aliases=1#7",
      expect.objectContaining({ revalidateOnReconnect: false, revalidateOnFocus: false, refreshInterval: 0 }),
      { timeoutMs: 30_000 });
    expect(screen.getByRole("heading", { name: "Possible aliases" })).toBeTruthy();
    const history = screen.getByRole("region", { name: "Also seen on this character" });
    expect(history.textContent).toContain("Earlier (2 games)");
    expect(history.textContent).toContain("Older (1 game)");
    const aliases = screen.getByRole("list", { name: "Ranked possible aliases" });
    expect(aliases.textContent).not.toContain("Earlier");
    expect(aliases.textContent).toContain("Clem");
    expect(aliases.textContent).toContain("88.0 / 100");
    expect(aliases.textContent).toContain("Command Center on group 4 · 4 opponent games · 6 candidate games");
    expect(screen.getByText("Close gameplay match")).toBeTruthy();
    const summary = screen.getByText("Compare replay evidence");
    expect(summary.closest("details")?.open).toBe(false);
    fireEvent.click(summary);
    expect(screen.getByRole("combobox", { name: "Compare opponent with" })).toBeTruthy();
    const comparison = within(screen.getByRole("region", { name: "Replay fingerprint" }));
    expect(comparison.getAllByRole("columnheader", { name: /Opponent/ }).length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Compare evidence" })[0]);
    expect(screen.getByText(/Target is the opponent/)).toBeTruthy();
    fireEvent.click(screen.getByText("How alias comparison works"));
    expect(screen.getByText(/at least two opponent games and four candidate games/)).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/barcode|live withholds|estimated likelihood|smurf/i);
  });

  it.each([
    ["ambiguous", "Several similar profiles · alias uncertain"],
    ["insufficient", "Evidence is inconclusive"],
  ])("calls out %s results", (status, title) => {
    answer({ ...response, assessment: { status, reason: "The closest scores are tied." } });
    render(panel);
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.queryByText("Close gameplay match")).toBeNull();
  });

  it("keeps exact names when the gameplay search yields no close aliases", () => {
    answer({ ...response, status: "no_candidates", candidates: [],
      insufficiency: { code: "no_close_alias", message: "No repeated assignments matched." } });
    render(panel);
    expect(screen.getByText("No close alias matches")).toBeTruthy();
    expect(screen.getByText("No repeated assignments matched.")).toBeTruthy();
    expect(screen.getByText("Earlier")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Ranked possible aliases" })).toBeNull();
    expect(screen.queryByText(/Re-sync replay library/)).toBeNull();
  });

  it("withholds stale names and comparisons across modes, targets, refreshes and errors", () => {
    answer(response);
    const view = render(panel);
    for (const patch of [{ mode: undefined }, { target: { ...response.target, pulseId: "other" } },
      { eligibility: { ...response.eligibility, isBarcode: true } }, { status: "linked_identity" }]) {
      answer({ ...response, ...patch });
      view.rerender(<OpponentIdentityCandidates pulseId={targetId} enabled aliases />);
      expect(view.container.textContent).not.toMatch(/Clem|Earlier/);
    }
    for (const state of [{ isPreviousData: true }, { isValidating: true }, { error: { status: 503 } }]) {
      answer(response, state);
      view.rerender(<OpponentIdentityCandidates pulseId={targetId} enabled aliases />);
      expect(view.container.textContent).not.toMatch(/Clem|Earlier/);
    }
    answer(response);
    view.rerender(<OpponentIdentityCandidates pulseId={targetId} enabled />);
    expect(view.container.textContent).not.toMatch(/Clem|Earlier/);
  });

  it("never retries the database automatically for a named opponent", async () => {
    vi.useFakeTimers();
    answer({ ...response, scope: { ...response.scope, community: { status: "unavailable" } } });
    const view = render(panel);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api.mutate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Retry database search" })).toBeTruthy();
    expect(screen.queryByText("Close gameplay match")).toBeNull();
    expect(screen.queryByRole("list", { name: "Ranked possible aliases" })).toBeNull();
    answer(response, { error: new TypeError("Failed to fetch") });
    view.rerender(<OpponentIdentityCandidates pulseId={targetId} enabled aliases />);
    expect(screen.getByRole("alert").textContent).toContain("connection to SC2 Tools was interrupted");
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api.mutate).not.toHaveBeenCalled();
  });

  it("shows preparation for named opponents without promising or scheduling an automatic comparison", async () => {
    vi.useFakeTimers();
    answer({ ...response, scope: { ...response.scope, community: {
      status: "unavailable", reason: "index_building", retryAfterMs: 8_000,
      preparation: { stage: "building", profiles: 99 },
    } } });
    render(panel);
    expect(screen.getByText("99 Terran profiles prepared so far.")).toBeTruthy();
    expect(screen.queryByText(/automatically|Clem/)).toBeNull();
    const again = screen.getByRole("button", { name: "Check again" });
    expect(again.hasAttribute("disabled")).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
    expect(api.mutate).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(again); });
    expect(api.mutate).toHaveBeenCalledOnce();
  });

  it("scopes optional backup checks to this alias search and rejects a barcode layout", () => {
    let mode: string | undefined;
    api.useApi.mockImplementation((path: string | null) => ({
      data: path?.includes("identity-layout") ? {
        status: "layout", mode, targetId, candidateId: match.pulseId, changes: [], targetSamples: 2, candidateSamples: 1,
      } : response,
    }));
    const view = render(panel);
    fireEvent.click(screen.getByText("Compare replay evidence"));
    expect(api.useApi.mock.calls.some(([path]) => path?.includes("identity-layout"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Check group changes" }));
    expect(api.useApi).toHaveBeenCalledWith("/v1/opponents/rival%2Fa/identity-layout?aliases=1&candidate=candidate%2Fa#7",
      expect.anything(), expect.anything());
    expect(screen.getByRole("alert").textContent).toContain("no longer available");
    mode = "aliases";
    view.rerender(<OpponentIdentityCandidates pulseId={targetId} enabled aliases />);
    expect(screen.getByText(/2 opponent games · 1 candidate game/)).toBeTruthy();
  });
});
