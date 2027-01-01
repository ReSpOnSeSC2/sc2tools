import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const harness = vi.hoisted(() => ({ ownerId: "owner-a" as string | null, filters: {} as import("@/lib/filterContext").AnalyzerFilters, rev: 7, error: null as unknown, api: vi.fn(), retry: vi.fn(), refresh: vi.fn(async (_predicate?: unknown) => []), toast: vi.fn(), retried: {} as Record<string, unknown> }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: harness.ownerId, isLoaded: true, isSignedIn: !!harness.ownerId, getToken: async () => "token" }) }));
vi.mock("swr", () => ({ useSWRConfig: () => ({ mutate: harness.refresh }) }));
vi.mock("@/lib/filterContext", async (load) => ({ ...await load<typeof import("@/lib/filterContext")>(), useFilters: () => ({ filters: harness.filters, seasons: [], dbRev: harness.rev }) }));
vi.mock("@/lib/useMyDisplayName", () => ({ useMyDisplayName: () => "Me" }));
vi.mock("@/lib/useOpponentScoutingPreference", () => ({ useOpponentScoutingPreference: () => ({ groupByPlayer: true, setGroupByPlayer: vi.fn(), loading: false, saving: false, unavailable: false, error: "", retry: vi.fn() }) }));
vi.mock("@/components/ui/Toast", () => ({ useToastOptional: () => ({ toast: { success: harness.toast, info: harness.toast } }) }));
vi.mock("../usePlayerChannels", () => ({ usePlayerChannels: () => () => undefined }));
vi.mock("../OpponentNotesCard", () => ({ OpponentNotesCard: () => <section aria-label="Notes" /> }));
vi.mock("../OpponentReplayHistory", () => ({ OpponentReplayHistory: ({ path }: { path: string }) => <section aria-label="Replay history" data-path={path} /> }));
vi.mock("../OpponentIdentityCandidates", () => ({
  OpponentIdentityCandidates: ({ aliases }: { aliases?: boolean }) => aliases ? <p>Named comparison mounted</p> : null,
}));
vi.mock("../OpponentIdentitySubmission", () => ({ OpponentIdentitySubmission: () => <p>Submit identity</p> }));
vi.mock("../LadderContextCard", () => ({ LadderContextCard: () => null }));
vi.mock("../OpponentDiagnosticsPanel", () => ({ OpponentDiagnosticsPanel: ({ onRetried }: { onRetried: (response: unknown) => void }) => <button onClick={() => onRetried(harness.retried)}>Finish Pulse retry</button> }));
vi.mock("../StrategyTendencyChart", () => ({ StrategyTendencyChart: () => null }));
vi.mock("../DossierAnalysisSection", () => ({ DossierAnalysisSection: ({ onSelect, path }: { onSelect: (value: unknown) => void; path: string }) => <button data-path={path} onClick={() => onSelect({ token: "SpawningPool", label: "Spawning Pool", source: "opp_build_log", gameIds: ["one"] })}>Select timing sample</button> }));
vi.mock("../PredictedStrategiesList", () => ({ PredictedStrategiesList: () => null }));
vi.mock("../h2h/H2HTrendsSection", () => ({ H2HTrendsSection: ({ onSelectBuildMatchup }: { onSelectBuildMatchup: (selection: unknown) => void }) => <button onClick={() => onSelectBuildMatchup({ myBuild: "Blink", oppStrategy: "Macro" })}>Select build pairing</button> }));
vi.mock("@/lib/clientApi", () => ({ useApi: (...args: unknown[]) => harness.api(...args) }));
import { ProfileView } from "../ProfileView";
import { rememberBarcodeVisit } from "../opponentBarcodeVisit";
const profile = { name: "Rival", pulseCharacterId: "123", totals: { total: 2, wins: 1, losses: 1, winRate: .5 },
  byMap: { Alcyone: { wins: 1, losses: 0 }, River: { wins: 0, losses: 1 } }, byStrategy: { Macro: { wins: 1, losses: 0 }, Cheese: { wins: 0, losses: 1 } },
  games: [{ id: "one", date: "2026-10-22T12:00:00Z", map: "Alcyone", my_build: "Blink", opp_strategy: "Macro", result: "Victory" }, { id: "two", date: "2026-10-20T12:00:00Z", map: "River", my_build: "Expand", opp_strategy: "Cheese", result: "Defeat" }],
  series: { games: [], lastSeen: "2026-10-24T12:00:00Z", sourceLimit: 1000, truncated: false },
  predictedStrategies: [{ strategy: "Cheese", probability: 0.8 }],
  phases: { finalPhaseDistribution: { mid: 2 } } };
beforeEach(() => { harness.ownerId = "owner-a"; window.history.replaceState(null, "", "/app/opponents/target"); harness.filters = {}; harness.rev = 7; harness.error = null; harness.refresh.mockClear(); harness.toast.mockClear(); harness.retry.mockClear(); harness.api.mockReset();
  harness.api.mockImplementation((path: string | null) => path?.startsWith("/v1/opponents/target?")
    ? { data: profile, error: harness.error, isLoading: false, mutate: harness.retry } : { data: undefined }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("debounces database revisions, retains data after refresh errors, and retries", () => {
  vi.useFakeTimers(); const view = render(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(harness.api).toHaveBeenCalledWith("/v1/opponents/target?mergeLinked=1#7", { keepPreviousData: true, shouldRetryOnError: false });
  harness.rev = 8; view.rerender(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(harness.api.mock.calls.some(([path]) => String(path).endsWith("#8"))).toBe(false);
  act(() => vi.advanceTimersByTime(2000));
  expect(harness.api).toHaveBeenCalledWith("/v1/opponents/target?mergeLinked=1#8", { keepPreviousData: true, shouldRetryOnError: false });
  harness.error = { status: 503 }; view.rerender(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(screen.getByRole("heading", { name: "Rival" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" })); expect(harness.retry).toHaveBeenCalledOnce();
});
it("shows clearable map/strategy/build filters and keeps notes after replay history in reading order", () => {
  render(<ProfileView pulseId="target" onBack={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: /Alcyone/ }));
  expect(screen.getByText("Games (filtered)")).toBeTruthy();
  expect(screen.getByLabelText("Replay history").getAttribute("data-path")).toContain("map=Alcyone");
  fireEvent.click(screen.getByRole("button", { name: "Remove map filter Alcyone" }));
  fireEvent.click(screen.getByRole("button", { name: /Cheese/ }));
  expect(screen.getByRole("button", { name: "Remove strategy filter Cheese" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Select build pairing" }));
  const bar = screen.getByRole("region", { name: "Active dossier filters" });
  expect(within(bar).queryByRole("button", { name: /Remove strategy/ })).toBeNull();
  expect(within(bar).getByRole("button", { name: /Remove build/ })).toBeTruthy();
  fireEvent.click(within(bar).getByRole("button", { name: "Clear all" }));
  expect(screen.queryByRole("region", { name: "Active dossier filters" })).toBeNull();
  expect(screen.getByLabelText("Replay history").compareDocumentPosition(screen.getByLabelText("Notes")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
it("keeps the brief's evidence inside the selected local cohort", async () => {
  render(<ProfileView pulseId="target" onBack={() => undefined} />);
  const brief = (await screen.findByRole("heading", { name: "10-second brief" })).closest("section")!;
  expect(brief.textContent).toContain("Last met (all time) Oct 24, 2026");
  expect(brief.textContent).toContain("This view: 1W–1L");
  expect(brief.textContent).toContain("Likely opener from recent history: Cheese");
  expect(brief.textContent).toContain("Usual recorded end phase");

  fireEvent.click(screen.getByRole("button", { name: /River/ }));
  expect(brief.textContent).toContain("Last met Oct 20, 2026");
  expect(brief.textContent).toContain("This view: 0W–1L");
  expect(brief.textContent).toContain("Map in this view: River");
  expect(brief.textContent).not.toMatch(/Alcyone|Likely opener|recorded end phase/);

  fireEvent.click(screen.getByRole("button", { name: "Select build pairing" }));
  expect(brief.textContent).toContain("Last met — · This view: 0W–0L.");
  expect(brief.textContent).not.toMatch(/River|Likely opener|recorded end phase/);

  const bar = screen.getByRole("region", { name: "Active dossier filters" });
  fireEvent.click(within(bar).getByRole("button", { name: "Clear all" }));
  expect(brief.textContent).toContain("This view: 1W–1L");
  expect(brief.textContent).toContain("Likely opener");
  fireEvent.click(screen.getByRole("button", { name: "Select build pairing" }));
  expect(brief.textContent).toContain("This view: 1W–0L");
  expect(brief.textContent).not.toContain("River");
});
it("refreshes all of this opponent's resources and channels after Pulse retry", async () => {
  harness.retried = { resolvedPulseCharacterId: false, pulseCharacterId: "123" };
  render(<ProfileView pulseId="target" onBack={() => undefined} />);
  fireEvent.click(screen.getByRole("link", { name: "Data looks wrong?" }));
  await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Finish Pulse retry" })));
  const predicate = harness.refresh.mock.calls[0][0] as (key: unknown) => boolean;
  expect(predicate(["authenticated-api", "user", "/v1/opponents/target/pulse-races"])).toBe(true);
  expect(predicate(["authenticated-api", "user", "/v1/opponents/target/analysis?race=P#7"])).toBe(true);
  expect(predicate(["authenticated-api", "user", "/v1/opponents/other"])).toBe(false);
  expect(predicate(["player-channels", "identities"])).toBe(true);
  expect(harness.toast).toHaveBeenCalledWith("Pulse data refreshed");
});
it.each([
  ["Still couldn't find their SC2Pulse profile", { pulseCharacterId: null }],
  ["SC2Pulse can't be reached right now", { pulseCharacterId: "123", isUnavailable: true }],
])("says %s after a Pulse retry", async (message, retried) => {
  harness.retried = { resolvedPulseCharacterId: false, ...retried };
  render(<ProfileView pulseId="target" onBack={() => undefined} />);
  fireEvent.click(screen.getByRole("link", { name: "Data looks wrong?" }));
  await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Finish Pulse retry" })));
  expect(harness.toast.mock.calls).toEqual([[message]]);
});

it("keeps Show all time local and resets it for another opponent", () => {
  harness.filters = { preset: "custom", since: "2026-10-01T00:00:00.000Z", race: "P" };
  const view = render(<ProfileView pulseId="target" onBack={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: /^Show all time$/ }));
  const paths = harness.api.mock.calls.map(([path]) => String(path)).filter(path => path.startsWith("/v1/opponents/target?"));
  expect(paths.at(-1)).toContain("race=P"); expect(paths.at(-1)).not.toContain("since=");
  expect(harness.filters.since).toBe("2026-10-01T00:00:00.000Z");
  view.rerender(<ProfileView pulseId="other" onBack={() => undefined} />);
  expect(harness.api.mock.calls.some(([path]) => String(path).startsWith("/v1/opponents/other?") && String(path).includes("since="))).toBe(true);
});
it("provides one page heading and a sticky section navigation without a duplicate back action", () => {
  render(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  expect(within(screen.getByRole("navigation", { name: "Dossier sections" })).getByRole("link", { name: "Brief" }).getAttribute("aria-current")).toBe("true");
  expect(screen.queryByRole("link", { name: "All opponents" })).toBeNull();
  expect(screen.queryByText(/Build tendencies/)).toBeNull();
  expect(screen.queryByRole("link", { name: "Compare barcode fingerprint" })).toBeNull();
});

it("requires a deliberate alias search even for an automatically opened dossier and never submits it", async () => {
  window.history.replaceState(null, "", "/app/opponents/target#dossier-identity");
  const view = render(<ProfileView pulseId="target" onBack={() => undefined} />);
  const action = screen.getByRole("link", { name: "Possible aliases" });
  expect(action.getAttribute("href")).toBe("#dossier-identity");
  expect(screen.getByRole("button", { name: "Check possible aliases" })).toBeTruthy();
  expect(screen.queryByText("Named comparison mounted")).toBeNull();
  const searches = () => harness.api.mock.calls.map(([path]) => path).filter(path => path?.includes("/identity-candidates"));
  expect(searches()).toEqual([]);
  fireEvent.click(action);
  expect(searches()).toContain("/v1/opponents/target/identity-candidates?aliases=1#7");
  expect(await screen.findByText("Named comparison mounted")).toBeTruthy();
  expect(screen.queryByText("Submit identity")).toBeNull();
  harness.rev++;
  view.rerender(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(screen.queryByText("Named comparison mounted")).toBeNull();
  expect(screen.getByRole("button", { name: "Check possible aliases" })).toBeTruthy();
  expect(searches()).not.toContain("/v1/opponents/target/identity-candidates?aliases=1#8");
});

it("starts only the barcode lookup on a direct Identity visit while the dossier is still loading", () => {
  harness.api.mockImplementation(() => ({ data: undefined, isLoading: true }));
  const ordinary = render(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(harness.api.mock.calls.some(([path]) => path?.includes("identity-candidates"))).toBe(false);
  ordinary.unmount();
  window.history.replaceState(null, "", "/app/opponents/target#dossier-identity");
  render(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(screen.getByRole("status").textContent).toContain("Loading opponent dossier");
  expect(harness.api).toHaveBeenCalledWith("/v1/opponents/target/identity-candidates#7",
    expect.objectContaining({ keepPreviousData: false, shouldRetryOnError: false }), { timeoutMs: 30_000 });
  expect(harness.api.mock.calls.some(([path]) => path?.includes("aliases=1"))).toBe(false);
});

it("starts a selected barcode comparison alongside the unfiltered dossier but cannot reuse that intent after an account switch", () => {
  harness.api.mockImplementation(() => ({ data: undefined, isLoading: true }));
  rememberBarcodeVisit("owner-a", 7, { pulseId: "target", name: "GroupLabel", displayNameSample: "IlIlIl" });
  const view = render(<ProfileView pulseId="target" onBack={() => undefined} />);
  const searches = () => harness.api.mock.calls.map(([path]) => path).filter(path => path?.includes("/identity-candidates"));
  expect(searches()).toContain("/v1/opponents/target/identity-candidates#7");
  harness.api.mockClear();
  harness.ownerId = "owner-b";
  view.rerender(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(searches()).toEqual([]);
  rememberBarcodeVisit(null, 7);
});

it("opens Identity immediately from the sticky navigation without starting a named search", () => {
  const view = render(<ProfileView pulseId="target" onBack={() => undefined} />);
  const section = view.container.querySelector<HTMLElement>("#dossier-identity")!;
  section.scrollIntoView = vi.fn();
  const nav = within(screen.getByRole("navigation", { name: "Dossier sections" }));
  fireEvent.click(nav.getByRole("link", { name: "Identity" }));
  expect(window.location.hash).toBe("#dossier-identity");
  expect(section.querySelector("details")?.open).toBe(true);
  expect(screen.getByRole("button", { name: "Check possible aliases" })).toBeTruthy();
  expect(harness.api.mock.calls.some(([path]) => path?.includes("identity-candidates"))).toBe(false);
});

it("exposes a fingerprint jump for unresolved barcodes even with a Pulse ID", () => {
  harness.api.mockImplementation((path: string | null) => path?.startsWith("/v1/opponents/target?")
    ? { data: { ...profile, name: "IIIIIlllll", mmr: 4100 }, isLoading: false, mutate: harness.retry } : { data: undefined });
  render(<ProfileView pulseId="target" onBack={() => undefined} />);
  const jump = screen.getByRole("link", { name: "Compare barcode fingerprint" });
  expect(harness.api.mock.calls.some(([path]) => path === "/v1/opponents/target/identity-candidates#7")).toBe(true);
  expect(screen.queryByRole("link", { name: "Possible aliases" })).toBeNull();
  expect(jump.getAttribute("href")).toBe("#dossier-identity");
  expect(screen.getByText("Identity & data quality").closest("details")?.open).toBe(true);
});

it("opens the identity section on a direct scouting link after profile load", async () => {
  window.history.replaceState(null, "", "/app/opponents/target#dossier-identity");
  const view = render(<ProfileView pulseId="target" onBack={() => undefined} />);
  await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  expect(screen.getByText("Identity & data quality").closest("details")?.open).toBe(true);
  expect(document.activeElement).toBe(view.container.querySelector("#dossier-identity"));
});
it("shows busy analysis retries and distinguishes a missing history record", () => {
  harness.retry.mockResolvedValue(undefined);
  harness.api.mockImplementation((path: string | null) => path?.startsWith("/v1/opponents/target?") ? { error: { status: 503, code: "opponent_profile_busy" }, isLoading: false, mutate: harness.retry } : { data: undefined });
  const view = render(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(screen.getByText("Analyzing… retrying")).toBeTruthy();
  expect(screen.queryByText("Not in your history")).toBeNull();
  harness.api.mockImplementation((path: string | null) => path?.startsWith("/v1/opponents/target?") ? { error: { status: 404 }, isLoading: false, mutate: harness.retry } : { data: undefined });
  view.rerender(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(screen.getByText("Not in your history")).toBeTruthy();
});

it("forgets local cohort and open panels when a warm cached opponent switches account", () => {
  harness.filters = { preset: "custom", since: "2026-10-01T00:00:00.000Z", race: "P" };
  const view = render(<ProfileView pulseId="target" onBack={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: /^Show all time$/ }));
  fireEvent.click(screen.getByRole("button", { name: /Alcyone/ }));
  fireEvent.click(screen.getByRole("link", { name: "Data looks wrong?" }));
  expect(screen.getByRole("region", { name: "Active dossier filters" })).toBeTruthy();
  expect(screen.getByText("Identity & data quality").closest("details")?.open).toBe(true);
  harness.ownerId = "owner-b"; view.rerender(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(screen.queryByRole("region", { name: "Active dossier filters" })).toBeNull();
  expect(screen.getByRole("button", { name: /^Show all time$/ })).toBeTruthy();
  expect(screen.getByText("Identity & data quality").closest("details")?.open).toBe(false);
  const callCount = harness.api.mock.calls.length;
  harness.ownerId = null; view.rerender(<ProfileView pulseId="target" onBack={() => undefined} />);
  expect(screen.getByText("Sign in to view opponent history.")).toBeTruthy();
  expect(harness.api).toHaveBeenCalledTimes(callCount);
});

it("filters history through the shared bar using only the selected analyzed IDs", async () => {
  render(<ProfileView pulseId="target" onBack={() => undefined} />);
  const select = await screen.findByRole("button", { name: "Select timing sample" });
  expect(select.getAttribute("data-path")).toBe("/v1/opponents/target/analysis?mergeLinked=1#7");
  fireEvent.click(select);
  const path = screen.getByLabelText("Replay history").getAttribute("data-path")!;
  expect(new URL(path, "https://example.test").searchParams.get("analysisGameIds")).toBe('["one"]');
  expect(screen.getByRole("region", { name: "Active dossier filters" }).textContent).toContain("Analyzed timing sample");
  expect(screen.getByText("Games (filtered)").parentElement?.textContent).toContain("1");
  fireEvent.click(screen.getByRole("button", { name: /Remove timing filter/ }));
  expect(screen.queryByRole("region", { name: "Active dossier filters" })).toBeNull();
  expect(screen.getByLabelText("Replay history").getAttribute("data-path")).not.toContain("analysisGameIds");
});
