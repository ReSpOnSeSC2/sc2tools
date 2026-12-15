import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OpponentIdentityCandidates,
  type IdentityMatchTarget,
  type OpponentIdentityCandidatesResponse,
} from "../OpponentIdentityCandidates";
import { candidate } from "./opponentIdentityFixtures";

const harness = vi.hoisted(() => ({ useApi: vi.fn(), mutate: vi.fn() }));
vi.mock("@/lib/clientApi", () => ({ useApi: harness.useApi }));
vi.mock("@/lib/filterContext", () => ({ useFilters: () => ({ dbRev: 1 }) }));

const target = {
  pulseId: "example-barcode", name: "lIlIl", race: "Protoss", raceCode: "P", games: 3,
  signatureVersion: 3,
  otherNames: [
    { name: "Earlier", games: 4, firstSeen: "2025-02-12T02:14:00Z", lastSeen: "2025-08-26T22:15:04Z" },
    { name: "Later", games: 1, firstSeen: "2026-11-07T23:38:00-03:00", lastSeen: "2026-11-08T02:38:00Z" },
  ],
  associatedNames: [
    { name: "OnAccount", games: 3, source: "account", lastSeen: "2024-10-01T00:00:00Z" },
    { name: "OnPlayer", games: 8, source: "player", firstSeen: "2024-02-01T00:00:00Z" },
  ],
} satisfies IdentityMatchTarget;
const response: OpponentIdentityCandidatesResponse = {
  status: "ready", methodologyVersion: "behavior_match_v9", calibrated: false,
  eligibility: { eligible: true, isBarcode: true, pulseResolved: true, mmrPresent: false, reasons: [] },
  target,
  candidates: [
    candidate(1, { name: "Leader", rankScore: .82,
      associatedNames: ["Leader", "OnAccount", "Earlier", "Alternate", "ALTERNATE"],
      nameMatches: [{ name: "OnAccount", source: "account" }, { name: "EARLIER", source: "character" }] }),
    candidate(2, { name: "Earlier", rankScore: .79, nameMatches: [{ name: "Earlier", source: "character" }] }),
  ],
  unknownLikelihood: .15, otherLikelihood: .1,
  scope: {
    source: "replay_history_and_community", searchedOpponents: 2, searchedGames: 7, truncated: false,
    community: { status: "searched", profiles: 2000, compared: 1500, targetGames: 7, detailed: 30, games: 5000 },
  },
};

function answer(data: unknown, state = {}) {
  harness.useApi.mockReturnValue({ data, mutate: harness.mutate, ...state });
}
const panel = (pulseId = "example-barcode") => <OpponentIdentityCandidates enabled pulseId={pulseId} />;
afterEach(cleanup);
beforeEach(() => { vi.clearAllMocks(); answer(response); });

describe("replay name history and gameplay ranks", () => {
  it("lists the most recent observation first in UTC, separates linked names and keeps both gameplay cards", () => {
    render(panel());
    const history = screen.getByRole("region", { name: "Replay name history" });
    const exact = within(history).getByRole("region", { name: "Also seen on this character" });
    const records = within(exact).getAllByRole("listitem");
    expect(records[0].textContent).toContain("Later (1 game)");
    expect(records[0].textContent).toContain("Seen Nov 8, 2026");
    expect(records[0].querySelectorAll("time")).toHaveLength(1);
    expect(records[1].textContent).toContain("Earlier (4 games)");
    expect(records[1].textContent).toContain("First seen Feb 12, 2025");
    expect(records[1].textContent).toContain("Last seen Aug 26, 2025");
    expect(records[1].textContent).toContain("Name matches #1, #2");
    expect(within(exact).getByText("Earlier").tagName).toBe("BDI");
    expect(within(exact).queryByText("OnAccount")).toBeNull();
    const linked = within(history).getByRole("region", { name: "Names on linked characters" });
    expect(within(linked).getByText("Same Battle.net account")).toBeTruthy();
    expect(within(linked).getByText("Linked player profile")).toBeTruthy();
    expect(linked.textContent).toContain("Last seen Oct 1, 2024");
    expect(within(linked).getByText("Name matches #1")).toBeTruthy();
    expect(history.textContent).toContain("Names add no points to the gameplay ranking");
    const [first, second] = screen.getAllByTestId("identity-candidate-row");
    expect(history.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(first).getByText("Leader")).toBeTruthy();
    expect(within(first).getByText("Full-history score 82.0 / 100")).toBeTruthy();
    expect(within(first).getByText("Alternate")).toBeTruthy();
    expect(within(first).queryByText("ALTERNATE")).toBeNull();
    expect(within(first).getAllByText("OnAccount")).toHaveLength(1);
    expect(within(first).getByText("EARLIER").parentElement?.textContent).toContain("This character");
    expect(within(second).getByText("Full-history score 79.0 / 100")).toBeTruthy();
    expect(within(second).getByText(/Name match/)).toBeTruthy();
  });

  it("keeps the full history accessible including older matches and additional candidate names", () => {
    const otherNames = Array.from({ length: 10 }, (_, i) => ({
      name: `Example${i}`, games: 3, lastSeen: `2026-01-${10 + i}T12:00:00Z`,
    }));
    answer({
      ...response, target: { ...target, otherNames },
      candidates: [candidate(1, { name: "Example0", nameMatches: [{ name: "Example0", source: "character" }],
        associatedNames: Array.from({ length: 11 }, (_, i) => `Alternate${i}`) })],
    });
    render(panel());
    const disclosure = screen.getByText("6 more character names · matches #1");
    expect(disclosure.closest("details")?.open).toBe(false);
    fireEvent.click(disclosure);
    expect(disclosure.closest("details")?.open).toBe(true);
    const exact = screen.getByRole("region", { name: "Also seen on this character" });
    expect(within(exact).getAllByRole("listitem")).toHaveLength(10);
    expect(within(exact).getByText("Example0").closest("li")?.textContent).toContain("Name matches #1");
    fireEvent.click(screen.getByText("7 more profile names"));
    expect(screen.getByText("Alternate10").closest("details")?.open).toBe(true);
  });

  it("shows shared names and the remaining profile names in the named opponent's compact and detailed lists", () => {
    const otherNames = Array.from({ length: 5 }, (_, i) => ({ name: `Shared${i}`, games: 1 }));
    answer({
      ...response, mode: "aliases", eligibility: { ...response.eligibility, isBarcode: false },
      target: { ...target, name: "FixtureRival", otherNames },
      candidates: [candidate(1, {
        nameMatches: otherNames.map(({ name }) => ({ name, source: "character" })),
        associatedNames: Array.from({ length: 5 }, (_, i) => `Alternate${i}`),
      })],
    });
    render(<OpponentIdentityCandidates enabled aliases pulseId={target.pulseId} />);
    const list = within(screen.getByRole("list", { name: "Ranked possible aliases" }));
    expect(list.getByText("Shared0")).toBeTruthy();
    fireEvent.click(list.getByText("1 more name match"));
    expect(list.getByText("Shared4").closest("details")?.open).toBe(true);
    fireEvent.click(list.getByText("1 more profile name"));
    expect(list.getByText("Alternate4").closest("details")?.open).toBe(true);
    fireEvent.click(screen.getByText("Compare replay evidence"));
    const details = within(screen.getByTestId("identity-candidate-row"));
    expect(details.getByText("Shared0")).toBeTruthy();
    expect(details.getByText("Alternate0")).toBeTruthy();
  });

  it.each(["no_candidates", "insufficient_data", "unavailable"])(
    "retains the character evidence without leaking candidate names or ranks on %s", state => {
      const unavailable = state === "unavailable";
      answer({
        ...response, status: unavailable ? "ready" : state,
        scope: unavailable ? { ...response.scope, community: { status: "unavailable" } } : response.scope,
      });
      render(panel());
      expect(screen.getByText("Earlier")).toBeTruthy();
      expect(screen.getByText("OnPlayer")).toBeTruthy();
      expect(screen.queryByText(/Name matches #|Leader|Alternate/)).toBeNull();
      expect(screen.queryAllByTestId("identity-candidate-row")).toHaveLength(0);
      if (unavailable) expect(screen.getByRole("button", { name: "Retry database search" })).toBeTruthy();
    },
  );

  it("keeps weak gameplay distinct from previous names even with no linked characters", () => {
    answer({ ...response, target: { ...target, associatedNames: [] }, candidates: [candidate(1)],
      assessment: { status: "insufficient", matchQuality: "unlikely", reason: "No other recognizable account." } });
    render(panel());
    expect(screen.getByText(/Name history is a separate clue/)).toBeTruthy();
    expect(screen.queryByText(/No other recognizable account/)).toBeNull();
  });

  it("warns on partial name history without claiming another account is missing or discarding the shortlist", () => {
    answer({ ...response, target: { ...target, nameHistoryIncomplete: true },
      assessment: { status: "insufficient", matchQuality: "unlikely", reason: "No other recognizable account." } });
    const view = render(panel());
    expect(screen.getByText(/history may be incomplete/)).toBeTruthy();
    expect(screen.getByText("OnPlayer")).toBeTruthy();
    expect(screen.getAllByTestId("identity-candidate-row")).toHaveLength(2);
    expect(screen.queryByText(/No other recognizable account/)).toBeNull();
    answer({ ...response, target: { ...target, otherNames: [], associatedNames: [], nameHistoryIncomplete: true } });
    view.rerender(panel());
    expect(screen.getByText(/history may be incomplete/)).toBeTruthy();
    expect(screen.queryByText("OnPlayer")).toBeNull();
  });

  it("ignores invalid observations, preserves legacy undated records, and uses source-specific overlaps", () => {
    answer({ ...response, target: { ...target,
      otherNames: [{ name: "OnAccount", games: 1 }, { name: "NoDates", games: 3, firstSeen: "invalid" },
        { name: "Ignore", games: -2 }, { name: "Unknown", games: 2 }, { name: "1-S2-1-9876543", games: 2 }],
      associatedNames: [{ name: "BadSource", games: 1, source: "invalid" }, { name: "IIIIIlll", games: 1, source: "player" }],
    } });
    render(panel());
    const history = screen.getByRole("region", { name: "Replay name history" });
    expect(within(history).getAllByText("Dates unavailable")).toHaveLength(2);
    expect(history.textContent).not.toMatch(/Name matches|Invalid Date|Ignore|Unknown|BadSource|IIIIIlll|1-S2/);
  });

  it("drops name annotations on a stale refresh, error, wrong mode or target switch", () => {
    const view = render(panel());
    expect(screen.getByText("OnPlayer")).toBeTruthy();
    for (const state of [{ isPreviousData: true }, { isValidating: true }, { isLoading: true }, { error: { status: 503 } }]) {
      answer(response, state);
      view.rerender(panel());
      expect(view.container.textContent).not.toMatch(/OnAccount|OnPlayer|Alternate|Name match/);
    }
    answer(response);
    view.rerender(panel("other-character"));
    expect(view.container.textContent).not.toMatch(/OnAccount|OnPlayer|Alternate|Name match/);
    answer({ ...response, mode: "aliases" });
    view.rerender(panel());
    expect(view.container.textContent).not.toMatch(/OnAccount|OnPlayer|Alternate|Name match/);
  });
});
