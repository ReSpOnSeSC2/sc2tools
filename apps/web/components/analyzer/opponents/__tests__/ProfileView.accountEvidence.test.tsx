import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BARCODE, HANDLE, readyRecord } from "@/lib/__tests__/opponentAccountRecord.fixture";
import { FiltersContext, defaultAnalyzerFilters } from "@/lib/filterContext";
import { ProfileView } from "../../ProfileView";

const useApiMock = vi.hoisted(() => vi.fn());
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "owner-a", isLoaded: true, isSignedIn: true, getToken: async () => "token" }) }));
vi.mock("@/lib/clientApi", () => ({ useApi: useApiMock }));
vi.mock("../../usePlayerChannels", () => ({ usePlayerChannels: () => () => undefined }));
vi.mock("@/lib/useMyDisplayName", () => ({ useMyDisplayName: () => "Me" }));
vi.mock("@/lib/useLocalStorageState", () => ({ useLocalStorageState: () => [true, vi.fn()] }));
vi.mock("../../OpponentNotesCard", () => ({ OpponentNotesCard: () => <section aria-label="Opponent notes" /> }));
vi.mock("../../OpponentReplayHistory", () => ({ OpponentReplayHistory: () => <section aria-label="Replay history" /> }));
vi.mock("../../OpponentIdentityCandidates", () => ({ OpponentIdentityCandidates: () => <section aria-label="Gameplay comparison" /> }));
vi.mock("../../OpponentIdentitySubmission", () => ({ OpponentIdentitySubmission: () => null }));
vi.mock("../../OpponentDiagnosticsPanel", () => ({ OpponentDiagnosticsPanel: () => null }));
vi.mock("@/components/ui/Icon", () => ({ Icon: () => <span /> }));
vi.mock("../../LadderContextCard", () => ({ LadderContextCard: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../StrategyTendencyChart", () => ({ StrategyTendencyChart: () => null }));
vi.mock("../../PredictedStrategiesList", () => ({ PredictedStrategiesList: () => null }));
vi.mock("../../h2h/H2HTrendsSection", () => ({ H2HTrendsSection: () => null }));

const TITLE = "Account record from SC2Pulse";
const RECORD_PATH = `/v1/opponents/${HANDLE}/account-record`;

type Profile = { name?: string; displayNameSample?: string; revealedName?: string | null };

/** Serve one dossier: the profile, and `record` as the answer of the account record route. */
function serve(profile: Profile | undefined, record: unknown = readyRecord()) {
  const dossier = profile && { pulseId: HANDLE, pulseCharacterId: "7700001", toonHandle: HANDLE, games: [], ...profile };
  const recordAnswer = { data: record, isLoading: false, mutate: vi.fn().mockResolvedValue(record) };
  const profileAnswer = { data: dossier, isLoading: !dossier };
  const empty = { data: undefined, isLoading: false };
  useApiMock.mockImplementation((path: string | null) => {
    if (!path || path.includes("pulse-races")) return empty;
    return path.endsWith("/account-record") ? recordAnswer : profileAnswer;
  });
}

function recordRequests() {
  return useApiMock.mock.calls.filter(([path]) => typeof path === "string" && path.endsWith("/account-record"));
}

beforeEach(() => {
  useApiMock.mockReset();
});

afterEach(cleanup);

test("a barcode dossier shows the account record directly under its header", () => {
  serve({ name: BARCODE, displayNameSample: BARCODE });
  render(<ProfileView pulseId={HANDLE} onBack={vi.fn()} />);
  const header = screen.getByLabelText("Opponent profile");
  const card = screen.getByRole("region", { name: TITLE });
  expect(header.nextElementSibling).toBe(card);
  expect(recordRequests().at(-1)?.[0]).toBe(RECORD_PATH);
  expect(within(card).getByText("Battle.net account name:")).toBeTruthy();
});

test("the account record stays outside the identity section and leaves the comparison alone", () => {
  serve({ name: BARCODE, displayNameSample: BARCODE });
  render(<ProfileView pulseId={HANDLE} onBack={vi.fn()} />);
  const card = screen.getByRole("region", { name: TITLE });
  const header = screen.getByLabelText("Opponent profile");
  expect(card.closest("details")).toBeNull();
  expect(card.closest("#dossier-identity")).toBeNull();
  expect(within(card).queryByLabelText("Gameplay comparison")).toBeNull();
  expect(within(header).getByRole("heading", { level: 1 }).textContent).toBe(BARCODE);
  expect(within(header).getByRole("link", { name: "Compare barcode fingerprint" })).toBeTruthy();
  expect(header.textContent).not.toMatch(/DemoNimbus|DemoAccount|SampleQuill/);
  expect(document.body.textContent).not.toMatch(/Revealed as|Confirmed as/);
});

test("a dossier for a readable name asks for no account record", () => {
  serve({ name: "SampleQuill", displayNameSample: "SampleQuill" });
  render(<ProfileView pulseId={HANDLE} onBack={vi.fn()} />);
  expect(screen.getByLabelText("Opponent profile")).toBeTruthy();
  expect(recordRequests()).toHaveLength(0);
  expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
});

test("a grouped dossier goes by the selected character's own name, not the heading", () => {
  serve({ name: "SampleQuill", displayNameSample: BARCODE });
  const view = render(<ProfileView pulseId={HANDLE} onBack={vi.fn()} />);
  expect(screen.getByRole("region", { name: TITLE })).toBeTruthy();
  view.unmount();
  useApiMock.mockReset();
  serve({ name: BARCODE, displayNameSample: "SampleQuill" });
  render(<ProfileView pulseId={HANDLE} onBack={vi.fn()} />);
  expect(recordRequests()).toHaveLength(0);
  expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
});

test.each([
  ["1-S2-1-123", "Last seen under another nameClear the Accounts filter to see its newest name."],
  [undefined, "Last seen under another name"],
])("with the Accounts filter %s, a card for a name that is not the newest names the filter only when it is set", (accounts, line) => {
  serve({ name: BARCODE, displayNameSample: BARCODE }, { status: "not_barcode" });
  const value = { filters: { ...defaultAnalyzerFilters(), accounts }, dbRev: 0, seasons: [], setFilters: vi.fn(), bumpRev: vi.fn() };
  render(<FiltersContext.Provider value={value}><ProfileView pulseId={HANDLE} onBack={vi.fn()} /></FiltersContext.Provider>);
  expect(screen.getByRole("region", { name: TITLE }).lastElementChild?.textContent).toBe(line);
});

test("nothing is asked for while the dossier itself is loading", () => {
  serve(undefined);
  render(<ProfileView pulseId={HANDLE} onBack={vi.fn()} />);
  expect(screen.queryByLabelText("Opponent profile")).toBeNull();
  expect(recordRequests()).toHaveLength(0);
});

test.each([
  ["a withheld record", { status: "withheld" }],
  ["another route's answer", { links: {}, partial: false }],
  ["the dossier's own payload", { pulseId: HANDLE, name: BARCODE, games: [] }],
] as const)("%s keeps the card's place and says only that there is nothing to show", (_what, record) => {
  serve({ name: BARCODE, displayNameSample: BARCODE }, record);
  render(<ProfileView pulseId={HANDLE} onBack={vi.fn()} />);
  const card = screen.getByRole("region", { name: TITLE });
  expect(recordRequests().at(-1)?.[0]).toBe(RECORD_PATH);
  // The title, the line for a screen reader, and the line on screen.
  const nothing = "Account details are not available.";
  expect(Array.from(card.children, (part) => part.textContent)).toEqual([TITLE, nothing, nothing]);
  expect(card.nextElementSibling?.textContent).toMatch(/^Showing /);
});
