import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import type { LiveGameEnvelope } from "@/components/overlay/types";
import { DockScout } from "@/components/dock/DockScout";
import { useApi } from "@/lib/clientApi";
import { clearFailedRequests, recentFailedRequests } from "@/lib/feedback/failedRequests";
import { projectDockScouting } from "@/lib/liveScouting";
import { ScoutingBriefCard } from "./ScoutingBriefCard";

/**
 * The private "Possible rematch" hint on the owner's live card. Every name,
 * handle and game key here is made up.
 */

const auth = vi.hoisted(() => ({
  userId: "owner", isLoaded: true, isSignedIn: true, getToken: vi.fn(async () => "owner-token"),
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth }));
// The real hook, with what it was asked for on record.
vi.mock("@/lib/clientApi", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/clientApi")>();
  return { ...actual, useApi: vi.fn(actual.useApi) };
});

const BARCODE = "IIIIIIIIIIII";
const GAME_KEY = `${BARCODE}|Owner|1798653600000`;
const NEXT_KEY = `${BARCODE}|Owner|1798654500000`;
const PULSE_ID = "2-S2-1-5550001";
const PATH = `/v1/opponents/live-rematch#${encodeURIComponent(GAME_KEY)}`;
const TITLE = "Possible rematch";
const PENDING = { status: "pending", gameKey: GAME_KEY };
const NONE = { status: "none", gameKey: GAME_KEY };
const OWNER = { name: "Owner", type: "user", race: "Terran", result: "Undecided" };
const OPPONENT = { name: BARCODE, type: "user", race: "Zerg", result: "Undecided" };
const fetchMock = vi.fn();

const possible = (over: Record<string, unknown> = {}) =>
  ({ status: "possible", gameKey: GAME_KEY, minutesAgo: 2, pulseId: PULSE_ID, ...over });
const words = (gap: string) => `${TITLE} Same name and race as your last opponent, ${gap} later.`;
const CHECKING = "Checking for a rematch…";
const NO_SIGN = "No sign of a rematch.";
const NOT_CHECKED = "Could not check for a rematch.";

function live(over: Record<string, unknown> = {}) {
  return {
    type: "liveGameState", phase: "match_loading", capturedAt: 1_798_653_600, gameKey: GAME_KEY,
    players: [OWNER, OPPONENT], opponent: { name: BARCODE, race: "Zerg" }, user: { name: "Owner", race: "Terran" },
    ...over,
  } as LiveGameEnvelope;
}

/** Answer the rematch route with each value in turn, then keep giving the last. Any other route is a 404. */
function answer(...bodies: unknown[]) {
  let turn = 0;
  fetchMock.mockImplementation(async (url: unknown) => {
    if (!String(url).includes("/v1/opponents/live-rematch")) return Response.json({}, { status: 404 });
    const body = bodies[Math.min(turn, bodies.length - 1)];
    turn += 1;
    return body instanceof Response ? body.clone() : Response.json(body);
  });
}

/** The requests made to the rematch route. */
const asks = () => fetchMock.mock.calls.filter(([url]) => String(url).includes("/live-rematch"));
const hint = () => screen.queryByText(TITLE);
/** The frame of the hint's line, whatever it says, or undefined when the card has none. */
const frame = () => screen.queryAllByRole("status").find(node => /rematch/i.test(node.textContent ?? ""))?.firstElementChild;
const line = () => frame()?.textContent;
/** The line's words without what it adds for a screen reader. */
const said = () => hint()?.parentElement?.textContent;
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** The owner's card inside an app shell that, like the real one, keeps previous data by default. */
function card(value: LiveGameEnvelope, large = false) {
  return <SWRConfig value={{ provider: () => new Map(), keepPreviousData: true }}>
    <ScoutingBriefCard live={value} large={large} />
  </SWRConfig>;
}

async function show(value: LiveGameEnvelope, large = false) {
  const view = render(card(value, large));
  await tick();
  return view;
}

beforeEach(() => {
  auth.userId = "owner";
  auth.isSignedIn = true;
  auth.isLoaded = true;
  fetchMock.mockReset();
  vi.mocked(useApi).mockClear();
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test("shows a possible rematch in plain words, with a link to that opponent's dossier", async () => {
  answer(possible());
  await show(live());
  expect(said()).toBe(words("2 min"));
  const link = screen.getByRole("link", { name: `${words("2 min")} Open that opponent’s dossier` });
  expect(link.getAttribute("href")).toBe(`/app/opponents/${PULSE_ID}`);
  expect(document.body.textContent).not.toMatch(/confirmed rematch|same player|same account|is your/i);
});

test.each([[0, "seconds"], [1, "1 min"], [5, "5 min"]])(
  "%i minutes reads as “%s later”", async (minutesAgo, gap) => {
    answer(possible({ minutesAgo }));
    await show(live());
    expect(said()).toBe(words(gap));
  },
);

test("asks the owner-only route once a game, with the session and nothing about the game on the wire", async () => {
  answer(possible());
  const view = await show(live());
  const [url, init] = asks()[0];
  expect(String(url)).toMatch(/\/v1\/opponents\/live-rematch#IIIIIIIIIIII%7COwner%7C1798653600000$/);
  expect(String(url).split("#")[0]).toMatch(/\/v1\/opponents\/live-rematch$/);
  expect(init.headers.authorization).toBe("Bearer owner-token");
  expect(init.method ?? "GET").toBe("GET");
  view.rerender(card(live({ phase: "match_started", displayTime: 3 })));
  view.rerender(card(live({ phase: "match_in_progress", displayTime: 40 })));
  await tick(120_000);
  expect(asks()).toHaveLength(1);
  expect(hint()).toBeTruthy();
});

test("the request is keyed by game and is told never to keep a previous answer", async () => {
  answer(possible());
  await show(live());
  const calls = vi.mocked(useApi).mock.calls.filter(([path]) => String(path).includes("/live-rematch"));
  expect(calls.length).toBeGreaterThan(0);
  for (const [path, config] of calls) {
    expect(path).toBe(PATH);
    expect(config).toMatchObject({ keepPreviousData: false, revalidateOnFocus: false, refreshInterval: 0 });
  }
});

test("a hint from one game never shows on the next", async () => {
  answer(possible());
  const view = await show(live());
  expect(hint()).toBeTruthy();
  let release: (value: Response) => void = () => {};
  fetchMock.mockImplementation(() => new Promise<Response>(resolve => { release = resolve; }));
  view.rerender(card(live({ gameKey: NEXT_KEY })));
  expect(line()).toBe(CHECKING);
  await tick();
  expect(line()).toBe(CHECKING);
  expect(asks()).toHaveLength(2);
  expect(String(asks()[1][0])).toMatch(/%7C1798654500000$/);
  // An answer about the first game is not an answer about this one.
  await act(async () => { release(Response.json(possible())); });
  await tick();
  expect(line()).toBe(NOT_CHECKED);
});

test("another account in the same browser asks for itself and never sees the first account's hint", async () => {
  answer(possible());
  const view = await show(live());
  expect(hint()).toBeTruthy();
  answer(NONE);
  auth.userId = "someone-else";
  view.rerender(card(live()));
  expect(hint()).toBeNull();
  await tick();
  expect(asks()).toHaveLength(2);
  expect(hint()).toBeNull();
});

test("with no rematch it says so, and is not asked again", async () => {
  answer(NONE, possible());
  await show(live());
  expect(asks()).toHaveLength(1);
  expect(line()).toBe(NO_SIGN);
  await tick(300_000);
  expect(asks()).toHaveLength(1);
  expect(line()).toBe(NO_SIGN);
  expect(screen.queryByRole("link", { name: /dossier/ })).toBeNull();
});

test("while the game before is still uploading it says it is checking and asks again, then shows the hint", async () => {
  answer(PENDING, PENDING, possible());
  await show(live());
  expect(line()).toBe(CHECKING);
  await tick(5_999);
  expect(asks()).toHaveLength(1);
  await tick(1);
  expect(asks()).toHaveLength(2);
  expect(line()).toBe(CHECKING);
  await tick(6_000);
  expect(asks()).toHaveLength(3);
  expect(said()).toBe(words("2 min"));
  await tick(300_000);
  expect(asks()).toHaveLength(3);
});

test("it keeps asking for the five minutes the API waits for a replay, and then stops", async () => {
  answer(PENDING);
  await show(live());
  await tick(5 * 60_000 - 1);
  expect(asks()).toHaveLength(50);
  expect(line()).toBe(CHECKING);
  await tick(1);
  expect(asks()).toHaveLength(51);
  await tick(600_000);
  expect(asks()).toHaveLength(51);
  // It no longer asks, so it no longer says that it does.
  expect(line()).toBe(NOT_CHECKED);
});

test("it stops asking when the game is over", async () => {
  answer(PENDING);
  const view = await show(live());
  view.rerender(card(live({ phase: "match_ended" })));
  await tick(120_000);
  expect(asks()).toHaveLength(1);
  expect(line()).toBeUndefined();
});

test("a failed re-ask does not end the wait: it goes on checking and then shows the hint", async () => {
  answer(PENDING, Response.json({ error: { code: "internal_error" } }, { status: 503 }), possible());
  await show(live());
  await tick(6_000);
  expect(asks()).toHaveLength(2);
  expect(line()).toBe(CHECKING);
  await tick(6_000);
  expect(asks()).toHaveLength(3);
  expect(said()).toBe(words("2 min"));
});

test("a re-ask that is refused ends the wait at once: that game is not played any more, or not by this player", async () => {
  for (const status of [403, 404]) {
    fetchMock.mockClear();
    answer(PENDING, Response.json({ error: { code: "not_found" } }, { status }), possible());
    await show(live());
    await tick(6_000);
    expect(asks()).toHaveLength(2);
    expect(line()).toBe(NOT_CHECKED);
    await tick(300_000);
    expect(asks()).toHaveLength(2);
    cleanup();
  }
});

test("a failed re-ask counts: with nothing but failures it stops after fifty and says so", async () => {
  answer(PENDING, Response.json({ error: { code: "internal_error" } }, { status: 503 }));
  await show(live());
  await tick(900_000);
  expect(asks()).toHaveLength(51);
  expect(line()).toBe(NOT_CHECKED);
});

test.each([404, 403, 429, 500, 503])("after a %i it says that it could not check, whatever the body says", async status => {
  answer(Response.json({ ...possible(), error: { code: "refused" } }, { status }));
  await show(live());
  await tick(120_000);
  expect(asks()).toHaveLength(1);
  expect(line()).toBe(NOT_CHECKED);
});

test.each<[string, unknown]>([
  ["nothing", null],
  ["a list", [possible()]],
  ["a word", "possible"],
  ["an empty object", {}],
  ["an answer with no game key", { status: "possible", minutesAgo: 2 }],
  ["an answer about another game", possible({ gameKey: NEXT_KEY })],
  ["a status it does not know", possible({ status: "confirmed" })],
  ["minutes as text", possible({ minutesAgo: "2" })],
  ["part of a minute", possible({ minutesAgo: 2.5 })],
  ["minutes below zero", possible({ minutesAgo: -1 })],
  ["more than five minutes", possible({ minutesAgo: 6 })],
  ["no minutes", { status: "possible", gameKey: GAME_KEY }],
  ["another route's payload", { status: "ready", target: { pulseId: PULSE_ID }, candidates: [{ rank: 1, name: "Made Up" }] }],
  ["no rematch in another game", { status: "none", gameKey: NEXT_KEY }],
])("cannot read %s as an answer", async (_what, body) => {
  answer(body);
  await show(live());
  await tick(60_000);
  expect(asks()).toHaveLength(1);
  expect(line()).toBe(NOT_CHECKED);
  expect(document.body.textContent).not.toMatch(/Possible|Made Up/i);
});

test.each([undefined, null, "", "name-only", `${PULSE_ID}/../settings`, "javascript:alert(1)", 5550001])(
  "the hint has no link when the id is %j", async pulseId => {
    answer(possible({ pulseId }));
    await show(live());
    expect(line()).toBe(words("2 min"));
    expect(screen.queryByRole("link", { name: /dossier/ })).toBeNull();
  },
);

test.each<[string, Record<string, unknown>]>([
  ["a readable name", { opponent: { name: "Readable", race: "Zerg" } }],
  ["an opponent whose handle is known", { opponent: { name: BARCODE, race: "Zerg", toonHandle: PULSE_ID } }],
  ["an opponent with an SC2Pulse lookup", { opponent: { name: BARCODE, race: "Zerg", profile: { confidence: 1, pulse_character_id: 123 } } }],
  ["an opponent whose name was revealed", { opponent: { name: BARCODE, race: "Zerg", revealedName: "Readable" } }],
  ["a Random opponent", { opponent: { name: BARCODE, race: "Random" } }],
  ["an opponent of unknown race", { opponent: { name: BARCODE, race: null } }],
  ["no opponent", { opponent: undefined }],
  ["a game key with no start time", { gameKey: "match" }],
  ["no game key", { gameKey: undefined }],
  ["the menu", { phase: "menu" }],
  ["an ended game", { phase: "match_ended" }],
  ["a replay", { isReplay: true }],
  ["an observed game", { isObserver: true }],
  ["a prelude the server made up", { synthetic: true }],
  ["a team game", { players: [OWNER, OPPONENT, { ...OWNER, name: "Ally" }, { ...OPPONENT, name: "lIlIlIlIlIlI" }] }],
  ["a computer opponent", { players: [OWNER, { ...OPPONENT, type: "computer" }] }],
  ["an owner who carries the same barcode", { user: { name: BARCODE, race: "Terran" } }],
  ["two players with one name", { players: [{ ...OWNER, name: BARCODE }, OPPONENT] }],
])("does not ask about %s", async (_what, over) => {
  answer(possible());
  await show(live(over));
  await tick(30_000);
  expect(asks()).toHaveLength(0);
  expect(line()).toBeUndefined();
});

test.each([
  ["signed out", { isSignedIn: false }],
  ["still loading the session", { isLoaded: false }],
  ["without a user id", { userId: "" }],
])("does not ask while %s", async (_what, session) => {
  Object.assign(auth, session);
  answer(possible());
  await show(live());
  await tick(30_000);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(line()).toBeUndefined();
});

test.each([
  ["on the second screen", "match_loading", true],
  ["in the collapsed brief of a game in progress", "match_in_progress", false],
])("shows %s", async (_where, phase, large) => {
  answer(possible());
  await show(live({ phase, displayTime: 75 }), large);
  expect(said()).toBe(words("2 min"));
  expect(hint()?.closest("[hidden]")).toBeNull();
});

/** The frame's classes without its colours: what decides the room it takes. */
const room = () => frame()?.className.split(" ").filter(name => !/^(?:border-|bg-|focus-|text-text)/.test(name));

test.each([["the normal brief", false, "text-caption"], ["the second-screen brief", true, "text-body-lg"]])(
  "in %s the line takes the same room whatever it says", async (_where, large, size) => {
    answer(PENDING, possible());
    const view = await show(live(), large);
    expect(line()).toBe(CHECKING);
    const held = room();
    expect(held).toContain(size);
    expect(held?.some(name => name.startsWith("min-h-"))).toBe(true);
    await tick(6_000);
    expect(said()).toBe(words("2 min"));
    expect(room()).toEqual(held);
    for (const body of [possible({ pulseId: null }), NONE]) {
      view.unmount();
      cleanup();
      answer(body);
      await show(live(), large);
      expect(line()).toBe(body === NONE ? NO_SIGN : words("2 min"));
      expect(room()).toEqual(held);
    }
  },
);

test("a failed request is kept for bug reports by its route alone, without the game key or a name", async () => {
  clearFailedRequests();
  answer(Response.json({ error: { code: "internal_error" } }, { status: 500 }));
  await show(live());
  expect(hint()).toBeNull();
  const kept = recentFailedRequests();
  expect(kept.map(entry => entry.path)).toEqual(["/v1/opponents/live-rematch"]);
  expect(JSON.stringify(kept)).not.toMatch(/Owner|IIII|1798653600000|%7C|#/);
  clearFailedRequests();
});

test("the Dock never asks for it or shows it", async () => {
  answer(possible());
  render(<DockScout live={live()} lastUpdatedAt={Date.now()} />);
  await tick(10_000);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(screen.getByText(BARCODE)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/rematch/i);
  expect(projectDockScouting(live())).toMatchObject({ name: BARCODE, rematch: false });
  expect(JSON.stringify(projectDockScouting(live()))).not.toMatch(/5550001|minutesAgo/);
});
