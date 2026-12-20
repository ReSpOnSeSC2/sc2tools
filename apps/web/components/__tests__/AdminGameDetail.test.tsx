import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AdminGameDetail, type AdminGameDetailGame } from "@/app/admin/components/AdminGameDetail";
import { buildSeries } from "@/components/analyzer/macro/activeArmyLayout";

const useApiMock = vi.fn();
vi.mock("@/lib/clientApi", () => ({
  useApi: (...args: unknown[]) => useApiMock(...args),
}));
vi.mock("@/components/analyzer/charts/ResourcesOverTimeChart", () => ({
  ResourcesOverTimeChart: () => <div>Resource chart</div>,
}));
vi.mock("@/components/analyzer/charts/ChronoAllocationChart", () => ({
  ChronoAllocationChart: () => <div>Chrono chart</div>,
}));
vi.mock("@/components/analyzer/macro/activeArmyLayout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/analyzer/macro/activeArmyLayout")>();
  return { ...actual, buildSeries: vi.fn(actual.buildSeries) };
});
const buildSeriesMock = vi.mocked(buildSeries);

const game: AdminGameDetailGame = {
  gameId: "2025-11-25|opponent|Tourmaline LE|548",
  date: "2025-11-25T12:33:25Z",
  result: "Loss",
  myRace: "Terran",
  map: "Tourmaline LE",
  durationSec: 548,
  myMmr: 5030,
  macroScore: 74,
  opponent: { displayName: "Opponent", race: "Terran", mmr: null },
};

function resource(overrides: Record<string, unknown> = {}) {
  return {
    data: undefined,
    error: undefined,
    isLoading: false,
    isValidating: false,
    mutate: vi.fn().mockResolvedValue(undefined),
    request: vi.fn(),
    ...overrides,
  };
}

let build = resource();
let macro = resource();
let apm = resource();
const samples = [{ time: 0, army_value: 0, food_workers: 12 }, { time: 60, army_value: 50, food_workers: 18 }];
beforeEach(() => {
  localStorage.clear();
  build = resource({ data: { ok: true, events: [], opp_events: [] } });
  macro = resource({ error: { status: 404, code: "macro_not_computed" } });
  apm = resource();
  useApiMock.mockImplementation((path: string | null) => {
    if (!path) return resource();
    if (path.endsWith("/apm-curve")) return apm;
    return path.endsWith("/build-order") ? build : macro;
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function show() {
  return render(<AdminGameDetail userId="owner/test" game={game} onBack={vi.fn()} />);
}

const tvz = {
  ok: true, my_name: "Nova", my_race: "Terran", my_build: "Terran - Standard",
  opponent: "Swarm", opp_race: "Zerg", opp_strategy: "Zerg - Hatch first",
  events: [{ time: 10, name: "Barracks", is_building: true }, { time: 40, name: "Marine" }],
  opp_events: [{ time: 20, name: "Hatchery", is_building: true }, { time: 50, name: "Queen" }],
};

function loadComparison(overrides = {}) {
  build = resource({ data: { ...tvz, ...overrides } });
  macro = resource({ data: {
    ok: true, game_length_sec: 60, stats_events: samples, opp_stats_events: samples,
    unit_timeline: [{ time: 0, my: {}, opp: {} }, { time: 60, my: { Marine: 3 }, opp: { Queen: 1 } }],
  } });
  apm = resource({ data: {
    ok: true, v: 3, has_data: true, players: [
      { is_me: true, samples: [{ t: 0, apm: 150 }] },
      { is_me: false, samples: [{ t: 0, apm: 200 }] },
    ],
  } });
}

describe("AdminGameDetail player attribution", () => {
  it("uses the admin's selected owner for the chart, both builds and the APM curve", () => {
    loadComparison();
    show();
    const mine = within(screen.getByLabelText("Nova build order"));
    const theirs = within(screen.getByLabelText("Swarm build order"));
    expect(mine.getByText("Terran - Standard")).toBeTruthy();
    expect(theirs.getByText("Zerg - Hatch first")).toBeTruthy();
    expect(theirs.getByText("Zerg")).toBeTruthy();
    expect(theirs.queryByText("Barracks")).toBeNull();
    const army = within(screen.getByLabelText("Nova composition at 1:00"));
    const other = within(screen.getByLabelText("Swarm composition at 1:00"));
    expect(army.getByTitle("Marine — 3 on the field")).toBeTruthy();
    expect(other.getByTitle("Queen — 1 on the field")).toBeTruthy();
    expect(other.getByTitle("Hatchery — 1 on the field")).toBeTruthy();
    expect(other.queryByTitle(/Barracks/)).toBeNull();
    expect(screen.getByText("APM")).toBeTruthy();

    fireEvent.click(theirs.getByRole("button", { name: /Hatchery/ }));
    expect(screen.getByLabelText("Nova composition at 0:00")).toBeTruthy();
    expect(mine.getByRole("listitem", { current: "step" }).textContent).toContain("Barracks");
    const overlay = screen.getByRole("img", { name: /Army value/ }).querySelector('rect[fill="transparent"]')!;
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 60, 100));
    fireEvent.click(overlay, { clientX: 60 });
    expect(theirs.getByRole("listitem", { current: "step" }).textContent).toContain("Queen");
    expect(mine.getByRole("listitem", { current: "step" }).textContent).toContain("Marine");
    const base = `/v1/admin/users/owner%2Ftest/games/${encodeURIComponent(game.gameId)}`;
    expect(new Set(useApiMock.mock.calls.map(([path]) => path).filter(Boolean))).toEqual(
      new Set([`${base}/build-order`, `${base}/macro-breakdown`, `${base}/apm-curve`]),
    );
  });

  it("keeps the race, build name and count with the active player on a phone", () => {
    vi.stubGlobal("ResizeObserver", class {
      constructor(private fn: ResizeObserverCallback) {}
      observe(target: Element) {
        this.fn([{ target, contentRect: new DOMRect(0, 0, 360, 200) } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      disconnect() {}
    });
    loadComparison({ opp_events: tvz.opp_events.slice(0, 1) });
    show();
    expect(screen.getByText("Army comparison")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Swarm" }));
    expect(screen.queryByLabelText("Nova build order")).toBeNull();
    const steps = within(screen.getByLabelText("Swarm build order"));
    expect(steps.getByText("Zerg - Hatch first")).toBeTruthy();
    expect(steps.getByText("1 step")).toBeTruthy();
    expect(steps.getByText("Hatchery")).toBeTruthy();
  });

  it("switches both chart streams and builds by player ID, even for identical names and races", () => {
    loadComparison({ match_format: "team", player_count: 4, players: [
      { pid: 4, teamId: 2, side: "other", name: "Twin", race: "Terran",
        events: [{ time: 30, name: "Factory", is_building: true }], stats_events: samples,
        unit_timeline: [{ time: 50, my: { Hellion: 4 } }] },
      { pid: 1, teamId: 1, side: "me", name: "Nova", race: "Terran" },
      { pid: 3, teamId: 2, side: "opp", name: "Swarm", race: "Zerg" },
      { pid: 2, teamId: 1, side: "other", name: "Twin", race: "Terran",
        events: [{ time: 35, name: "Starport", is_building: true }], stats_events: samples,
        unit_timeline: [{ time: 60, my: { VikingFighter: 2 } }] },
    ] });
    const view = show();
    expect(screen.getByText("Team game · 4 players")).toBeTruthy();
    expect(screen.getByText("Team 1")).toBeTruthy();
    expect(screen.getByText("Team 2")).toBeTruthy();
    expect(screen.queryByText("Killed & lost")).toBeNull();
    // Legacy curves without PIDs cannot identify which other player was tracked.
    expect(screen.queryByText("APM")).toBeNull();
    apm = resource({ data: { ok: true, v: 3, has_data: true, players: [
      { pid: 1, is_me: true, samples: [{ t: 0, apm: 150 }] },
      { pid: 3, is_me: false, samples: [{ t: 0, apm: 200 }] },
    ] } });
    view.rerender(<AdminGameDetail userId="owner/test" game={game} onBack={vi.fn()} />);
    expect(screen.getByText("APM")).toBeTruthy();
    const first = screen.getByLabelText("First player") as HTMLSelectElement;
    const second = screen.getByLabelText("Second player") as HTMLSelectElement;
    expect(first.value).toBe("1");
    expect(second.value).toBe("3");
    fireEvent.change(first, { target: { value: "2" } });
    expect(second.querySelector('option[value="2"]:disabled')).toBeTruthy();
    fireEvent.change(second, { target: { value: "4" } });
    expect(within(screen.getByLabelText("Twin (P2) build order")).getByText("Starport")).toBeTruthy();
    expect(within(screen.getByLabelText("Twin (P4) build order")).getByText("Factory")).toBeTruthy();
    expect(within(screen.getByLabelText("Twin (P4) composition at 1:00")).getByTitle("Hellion — 4 on the field")).toBeTruthy();
    expect(within(screen.getByLabelText("Twin (P2) composition at 1:00")).getByTitle(/Viking.*2 on the field/)).toBeTruthy();
    expect(screen.queryByTitle(/Queen/)).toBeNull();
    expect(screen.queryByText("APM")).toBeNull();
    view.rerender(<AdminGameDetail userId="other-owner" game={game} onBack={vi.fn()} />);
    expect(screen.getByLabelText("Nova build order")).toBeTruthy();
  });

  it("preserves a recorded build without inventing army counts for missing samples", () => {
    loadComparison();
    macro = resource({ data: { ok: true, game_length_sec: 60, stats_events: samples } });
    show();
    const other = within(screen.getByLabelText("Swarm composition at 1:00"));
    expect(other.getByText("Unit counts unavailable")).toBeTruthy();
    expect(other.queryByTitle(/Drone — 0/)).toBeNull();
    expect(other.getByTitle("Hatchery — 1 on the field")).toBeTruthy();
  });

  it("does not load the signed-in user's build while the administrator's request is pending", () => {
    loadComparison();
    build = resource({ isLoading: true });
    show();
    expect(screen.getByRole("figure", { name: "Match timeline chart" })).toBeTruthy();
    expect(useApiMock.mock.calls.some(([path]) => path?.startsWith("/v1/games/"))).toBe(false);
  });

  it.each([
    [{ match_format: "team" }, /combined the other players/],
    [{ player_count: 4 }, /combined the other players/],
    [{ match_format: "ffa" }, /combined the other players/],
    [{}, /don’t match Swarm’s recorded race/],
  ] as const)("withholds a mixed or mismatched log from both views for %j", (metadata, message) => {
    loadComparison({ ...metadata, opp_events: [{ time: 11, name: "Factory", race: "Neutral", is_building: true }] });
    show();
    expect(within(screen.getByLabelText("Swarm build order")).getByText(message)).toBeTruthy();
    expect(screen.queryByText("Factory")).toBeNull();
    expect(screen.queryByTitle(/Factory/)).toBeNull();
    expect(screen.getByText("Buildings unavailable for this game")).toBeTruthy();
    expect(screen.getByTitle("Barracks — 1 on the field")).toBeTruthy();
  });
});

describe("AdminGameDetail replay availability", () => {
  it("does not invent a loss when an off-page selection has no result metadata", () => {
    render(<AdminGameDetail userId="owner/test" game={{ ...game, result: null }} onBack={vi.fn()} />);
    expect(screen.getByTitle("Result not recorded").textContent).toBe("—");
    expect(screen.queryByText("Loss")).toBeNull();
  });
  it("explains a saved score with absent details without inventing an upload failure", () => {
    show();
    expect(screen.getByText("Macro 74")).toBeTruthy();
    expect(screen.getByText("Build steps unavailable")).toBeTruthy();
    expect(screen.getByText(/A saved macro score does not include the chart data/)).toBeTruthy();
    expect(screen.queryByText(/synced before the field existed/)).toBeNull();
    expect(screen.queryByText(/Once a game uploads/)).toBeNull();
  });

  it("shows storage failures as retryable errors and only retries reads for the selected owner", async () => {
    const error = { status: 503, code: "game_details_unavailable", message: "Try again in a moment." };
    build = resource({ error });
    macro = resource({ error });
    show();
    expect(screen.getAllByRole("alert")).toHaveLength(2);
    expect(screen.queryByText(/no build steps are stored/)).toBeNull();
    expect(screen.queryByText(/A saved macro score/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry build order" }));
    await waitFor(() => expect(build.mutate).toHaveBeenCalledOnce());
    expect(macro.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry macro breakdown" }));
    await waitFor(() => expect(macro.mutate).toHaveBeenCalledOnce());
    expect(build.request).not.toHaveBeenCalled();
    expect(macro.request).not.toHaveBeenCalled();
    expect(useApiMock.mock.calls.map(([path]) => path).filter(Boolean)).toEqual([
      `/v1/admin/users/owner%2Ftest/games/${encodeURIComponent(game.gameId)}/build-order`,
      `/v1/admin/users/owner%2Ftest/games/${encodeURIComponent(game.gameId)}/macro-breakdown`,
    ]);
  });

  it("keeps a missing game distinct from missing analysis", () => {
    const error = { status: 404, code: "game_not_found", message: "Not found." };
    build = resource({ error });
    macro = resource({ error });
    show();
    expect(screen.getAllByText(/This game could not be found/)).toHaveLength(2);
    expect(screen.queryByText(/A saved macro score/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  });

  it("renders available details and replaces the error after a successful reload", () => {
    macro = resource({ error: { status: 503, message: "Try again." } });
    const view = show();
    expect(screen.getByRole("button", { name: "Retry macro breakdown" })).toBeTruthy();
    build = resource({ data: { ok: true, events: [{ time: 12, name: "SupplyDepot", supply: 14 }] } });
    macro = resource({ data: { ok: true, game_length_sec: 548, stats_events: samples } });
    view.rerender(<AdminGameDetail userId="owner/test" game={game} onBack={vi.fn()} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Resource chart")).toBeTruthy();
    expect(screen.getByRole("figure", { name: "Match timeline chart" })).toBeTruthy();
    expect(screen.queryByText("Build steps unavailable")).toBeNull();
  });

  it("prices the army chart by the row's client version, falling back to its date", () => {
    macro = resource({ data: { ok: true, game_length_sec: 548, stats_events: samples } });
    // 2026-10-01 is inside the date rule's 8-worker window.
    const dated = { ...game, date: "2026-10-01T20:00:00Z" };
    const view = render(<AdminGameDetail userId="owner/test" game={dated} onBack={vi.fn()} />);
    expect(buildSeriesMock.mock.calls.map((call) => call[4])).toEqual(["before", "before"]);
    buildSeriesMock.mockClear();
    view.rerender(
      <AdminGameDetail
        userId="owner/test"
        game={{ ...dated, gameVersion: "5.0.17.98100", gameBuild: 98_100 }}
        onBack={vi.fn()}
      />,
    );
    expect(buildSeriesMock.mock.calls.map((call) => call[4])).toEqual(["after", "after"]);
  });

  it("prevents duplicate retry clicks while the request is pending", () => {
    macro = resource({ error: { status: 503, message: "Try again." }, isValidating: true });
    show();
    expect((screen.getByRole("button", { name: "Retry macro breakdown" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
