import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GameDetailPage } from "../GameDetailPage";
import type { GameOpponentSummary, GameSummary } from "../types";

/** The account record of a barcode opponent on the owner's game page. Every name and number here is made up. */

const HANDLE = "2-S2-1-7700001";
const RECORD_PATH = `/v1/opponents/${HANDLE}/account-record`;
const TITLE = "Account record from SC2Pulse";

const state = vi.hoisted(() => ({ useApi: vi.fn() }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "fixture-owner", isLoaded: true, isSignedIn: true, getToken: async () => "fixture-token" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), usePathname: () => "/app/game/game-1" }));
vi.mock("@/lib/clientApi", async original => ({ ...await original<typeof import("@/lib/clientApi")>(), useApi: state.useApi }));
// The page's other parts ask for data of their own. Only the frame and the account record matter here.
vi.mock("@/components/onboarding/GuidedTours", () => ({ GuidedTours: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("../GameDetailShell", () => ({ GameDetailShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock("../GameWorkspaceNav", () => ({ GameWorkspaceNav: () => <nav aria-label="Game sections" /> }));
vi.mock("@/components/build-checkin/BuildCheckInCard", () => ({ BuildCheckInCard: () => <section aria-label="Build check-in" /> }));
vi.mock("../MapReplaySection", () => ({ MapReplaySection: () => null }));
vi.mock("../GhostGradeCard", () => ({ GhostGradeCard: () => null, ArmGhostFromLogButton: () => null }));

const ANSWER = {
  status: "ready", checkedAt: "2026-12-30T09:15:00.000Z", partial: false, label: { name: "DemoNimbus", source: "pro" }, pro: "DemoNimbus",
  currentName: null, account: { kind: "none", name: null }, charactersListed: true, characters: [], unnamedCharacters: 0, seenNames: [], seenNamesIncomplete: false,
};
const game = (opponent: GameOpponentSummary | null): GameSummary => ({
  gameId: "game-1", date: "2026-12-26T12:00:00.000Z", myRace: "Protoss", result: "Victory", map: "Synthetic map", durationSec: 420, opponent,
});

/** The page for a game against this opponent. */
function show(opponent: GameOpponentSummary | null) {
  const empty = { data: undefined, error: undefined, isLoading: true, isPreviousData: false, mutate: vi.fn() };
  state.useApi.mockImplementation((path: string | null) => {
    if (path === "/v1/games/game-1") return { ...empty, data: game(opponent), isLoading: false };
    return path === RECORD_PATH ? { ...empty, data: ANSWER, isLoading: false } : empty;
  });
  return render(<SWRConfig value={{ provider: () => new Map() }}><GameDetailPage gameId="game-1" /></SWRConfig>);
}
const recordRequests = () => state.useApi.mock.calls.filter(([path]) => String(path).includes("account-record"));

beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { headers: { "content-type": "application/json" } }))); });
afterEach(() => { cleanup(); state.useApi.mockReset(); vi.unstubAllGlobals(); });

test("a barcode opponent's account record stands right under the game's header", () => {
  show({ displayName: "IIIIIIIIIIII", race: "Zerg", pulseId: HANDLE });
  const card = screen.getByRole("region", { name: TITLE });
  expect(within(card).getAllByText(/DemoNimbus/).length).toBeGreaterThan(0);
  expect(card.previousElementSibling?.getAttribute("aria-label")).toBe("Game sections");
  expect(card.nextElementSibling?.getAttribute("aria-label")).toBe("Build check-in");
  expect(recordRequests().at(-1)?.[0]).toBe(RECORD_PATH);
});

test.each([
  ["a readable name", { displayName: "SampleHeron", race: "Zerg", pulseId: HANDLE }],
  ["a barcode with no handle on record", { displayName: "IIIIIIIIIIII", race: "Zerg" }],
  ["no name at all", { race: "Zerg", pulseId: HANDLE }],
  ["no opponent", null],
] as const)("%s shows no account record and asks for none", (_what, opponent) => {
  show(opponent);
  expect(screen.getByLabelText("Build check-in")).toBeTruthy();
  expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
  expect(recordRequests()).toHaveLength(0);
});
