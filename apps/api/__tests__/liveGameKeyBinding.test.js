// @ts-nocheck
"use strict";

/**
 * A late replay must not take the key of the game that is live now.
 *
 * The ingest route stamps every post-game payload with a game key. It used
 * to take the live key whenever the live opponent's name equalled the
 * replay's opponent name, lower-cased. In a rematch against the same barcode
 * string (or against another account that uses that string) the PREVIOUS
 * game's replay can arrive after the next loading screen. It was then sent
 * to overlays and to prediction settlement as the CURRENT game's result.
 *
 * Every name here is made up.
 */

const express = require("express");
const request = require("supertest");
const { buildGamesRouter } = require("../src/routes/games");
const { LiveGameBroker } = require("../src/services/liveGameBroker");
const {
  pickGameKey,
  replayEndedAfterLiveStart,
  isLaterLiveGame, isEarlierLiveGame,
  LIVE_START_TOLERANCE_MS,
} = require("../src/services/liveGameKeyBinding");

const USER = "u1";
const ME = "Tester";
const BARCODE = "IIIIIIIIIIII";
// The rematch's loading screen, on the player's own clock.
const LIVE_START = Date.UTC(2026, 0, 10, 20, 0, 0);
const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** The agent's key: sorted player names, then the start in milliseconds. */
function liveKey(opponent, startedAtMs) {
  const names = [ME, opponent].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  return `${names.join("|")}|${startedAtMs}`;
}

function liveEnvelope(opponent, startedAtMs, phase = "match_in_progress") {
  return {
    type: "liveGameState",
    phase,
    gameKey: liveKey(opponent, startedAtMs),
    isReplay: false,
    user: { name: ME, race: "Protoss" },
    opponent: { name: opponent, race: "Zerg" },
  };
}

function replay(gameId, opponent, endedAtMs, durationSec = 600) {
  return {
    gameId,
    date: new Date(endedAtMs).toISOString(),
    startedAt: new Date(endedAtMs - durationSec * SECOND).toISOString(),
    result: "Victory",
    myRace: "Protoss",
    map: "Site Delta",
    durationSec,
    matchFormat: "1v1",
    playerCount: 2,
    opponent: { displayName: opponent, race: "Zerg" },
  };
}

const brokerWith = (envelope) => ({ latest: () => envelope });

/** The key the route would stamp, read the way both call sites read it. */
function keyFor(envelope, game) {
  return pickGameKey(brokerWith(envelope), USER, game, { oppName: game.opponent.displayName });
}

/** Ingest fan-out is fire-and-forget: wait until it has produced its calls. */
async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("waitFor timed out");
}

/** The real router and broker around stubbed storage and sockets. */
function buildIngestApp() {
  const broker = new LiveGameBroker();
  const emitted = [];
  const engagement = { settlePrediction: jest.fn(async () => {}), recordMoment: jest.fn(async () => {}) };
  const twitchAutomation = { deps: { enabled: true }, settleVerifiedReplay: jest.fn(async () => null) };
  const app = express();
  app.use(express.json());
  app.use(buildGamesRouter({
    games: { upsert: jest.fn(async () => true) },
    opponents: { refreshMetadata: jest.fn(async () => ({})) },
    // The real service copies the opponent's display name the same way.
    overlayLive: { buildFromGame: async (_userId, game) => ({ oppName: game.opponent.displayName, result: "win" }) },
    overlayTokens: { list: async () => [{ token: "tok-1", revokedAt: null }] },
    liveGameBroker: broker,
    engagement,
    twitchAutomation,
    io: { to: (room) => ({ emit: (event, payload) => emitted.push({ room, event, payload }) }) },
    auth: (req, _res, next) => { req.auth = { userId: USER }; next(); },
    testOnlyAllowMissingReplayIngestAdmission: true,
  }));
  const overlayPayloads = () => emitted.filter((row) => row.event === "overlay:live").map((row) => row.payload);
  return { app, broker, engagement, twitchAutomation, overlayPayloads };
}

async function ingest(harness, game) {
  const res = await request(harness.app).post("/games").send({ games: [game] });
  expect(res.status).toBe(202);
  expect(res.body.accepted).toEqual([{ gameId: game.gameId, created: true }]);
  const settled = [harness.engagement.settlePrediction, harness.twitchAutomation.settleVerifiedReplay];
  await waitFor(() => settled.every((stub) => stub.mock.calls.length > 0));
}

test("the previous game's late replay keeps its own id in a rematch against the same barcode", () => {
  const rematch = liveEnvelope(BARCODE, LIVE_START);
  // The first game ended 64 seconds before the rematch started loading.
  const previous = replay("game-1", BARCODE, LIVE_START - 64 * SECOND);
  expect(keyFor(rematch, previous)).toBe("game-1");
  for (const phase of ["match_loading", "match_started", "match_ended"]) {
    expect(keyFor(liveEnvelope(BARCODE, LIVE_START, phase), previous)).toBe("game-1");
  }
});

test("the current game's own replay takes the live key", () => {
  const live = liveEnvelope(BARCODE, LIVE_START, "match_ended");
  const own = replay("game-2", BARCODE, LIVE_START + 11 * MINUTE);
  expect(keyFor(live, own)).toBe(live.gameKey);
  // A stored row carries its end as a Date.
  expect(keyFor(live, { ...own, date: new Date(own.date) })).toBe(live.gameKey);
});

test("names that differ only in case do not bind", () => {
  const ended = LIVE_START + 11 * MINUTE;
  for (const [liveName, replayName] of [
    [BARCODE, BARCODE.toLowerCase()],
    ["llllllllllll", "LLLLLLLLLLLL"],
    ["Vexa", "vexa"],
  ]) {
    expect(keyFor(liveEnvelope(liveName, LIVE_START), replay("other", replayName, ended))).toBe("other");
  }
});

test("spaces around a name do not stop its own replay from binding", () => {
  const live = liveEnvelope(BARCODE, LIVE_START, "match_ended");
  const own = replay("game-2", `${BARCODE} `, LIVE_START + 11 * MINUTE);
  expect(keyFor(live, own)).toBe(live.gameKey);
  expect(keyFor({ ...live, opponent: { name: ` ${BARCODE}` } }, replay("game-2", BARCODE, LIVE_START + 11 * MINUTE))).toBe(live.gameKey);
  // A space inside the name is part of the name.
  expect(keyFor(live, replay("other", "IIIIII IIIIII", LIVE_START + 11 * MINUTE))).toBe("other");
});

test("a replay that ended before the live game started does not bind", () => {
  const live = liveEnvelope(BARCODE, LIVE_START);
  const endedAt = (ms) => replay("earlier", BARCODE, ms);
  expect(keyFor(live, endedAt(LIVE_START - 15 * MINUTE))).toBe("earlier");
  expect(keyFor(live, endedAt(LIVE_START - LIVE_START_TOLERANCE_MS - 1))).toBe("earlier");
  expect(keyFor(live, endedAt(LIVE_START - LIVE_START_TOLERANCE_MS))).toBe("earlier");
  // Inside the slack for a replay end that is cut to whole seconds.
  expect(keyFor(live, endedAt(LIVE_START - LIVE_START_TOLERANCE_MS + 1))).toBe(live.gameKey);
  expect(keyFor(live, endedAt(LIVE_START))).toBe(live.gameKey);
});

test("the slack is far shorter than the time between two games", () => {
  expect(LIVE_START_TOLERANCE_MS).toBeGreaterThanOrEqual(1000);
  expect(LIVE_START_TOLERANCE_MS).toBeLessThanOrEqual(5000);
  const key = liveKey(BARCODE, LIVE_START);
  expect(replayEndedAfterLiveStart({ date: new Date(LIVE_START + MINUTE).toISOString() }, key)).toBe(true);
  expect(replayEndedAfterLiveStart({ date: new Date(LIVE_START - MINUTE).toISOString() }, key)).toBe(false);
});

test("with no live game every replay keeps its own id", () => {
  const game = replay("solo", BARCODE, LIVE_START + 11 * MINUTE);
  const payload = { oppName: BARCODE };
  expect(pickGameKey(null, USER, game, payload)).toBe("solo");
  expect(pickGameKey({}, USER, game, payload)).toBe("solo");
  expect(pickGameKey(brokerWith(null), USER, game, payload)).toBe("solo");
  // Between games the agent reports a menu with no key and no opponent.
  expect(pickGameKey(brokerWith({ phase: "menu" }), USER, game, payload)).toBe("solo");
  const failing = { latest: () => { throw new Error("broker unavailable"); } };
  expect(pickGameKey(failing, USER, game, payload)).toBe("solo");
  expect(pickGameKey(null, USER, { ...game, gameId: 42 }, payload)).toBe("42");
});

test("a readable-named opponent binds and falls back as before", () => {
  const live = liveEnvelope("Vexa", LIVE_START, "match_ended");
  expect(keyFor(live, replay("named", "Vexa", LIVE_START + 11 * MINUTE))).toBe(live.gameKey);
  // The agent missed this game: the live envelope is for someone else.
  expect(keyFor(live, replay("named", "Quill", LIVE_START + 11 * MINUTE))).toBe("named");
  expect(keyFor(live, replay("named", "[Clan]Vexa", LIVE_START + 11 * MINUTE))).toBe("named");
});

test("a live key or a replay without a usable time does not bind", () => {
  const ended = LIVE_START + 11 * MINUTE;
  const game = replay("timeless", BARCODE, ended);
  for (const gameKey of ["fixture-game", `${BARCODE}|${ME}|soon`, `${BARCODE}|${ME}|`, String(LIVE_START)]) {
    expect(keyFor({ ...liveEnvelope(BARCODE, LIVE_START), gameKey }, game)).toBe("timeless");
  }
  const live = liveEnvelope(BARCODE, LIVE_START);
  // A bare number is not a date the ingest schema accepts: seconds or ms?
  for (const date of [undefined, null, "", "not-a-date", ended]) {
    expect(keyFor(live, { ...game, date })).toBe("timeless");
  }
});

test.each([
  ["long before", -MINUTE, true, false],
  ["the whole slack before", -LIVE_START_TOLERANCE_MS, true, false],
  ["less than the slack before", 1 - LIVE_START_TOLERANCE_MS, false, true],
  ["after", MINUTE, false, true],
])("a replay that ended %s the live start: a later game, or possibly this one", (_when, offset, later, same) => {
  const key = liveKey(BARCODE, LIVE_START);
  for (const date of [new Date(LIVE_START + offset), new Date(LIVE_START + offset).toISOString()]) {
    expect(isLaterLiveGame({ date }, key)).toBe(later);
    expect(replayEndedAfterLiveStart({ date }, key)).toBe(same);
  }
});

test("with an unknown time a live game is neither known to be later nor known to be this one", () => {
  const ended = { date: new Date(LIVE_START - MINUTE) };
  for (const [game, key] of [[{}, liveKey(BARCODE, LIVE_START)], [null, liveKey(BARCODE, LIVE_START)],
    [{ date: "soon" }, liveKey(BARCODE, LIVE_START)], [ended, "replay-key"], [ended, undefined], [ended, 7]]) {
    expect(isLaterLiveGame(game, key)).toBe(false);
    expect(replayEndedAfterLiveStart(game, key)).toBe(false);
  }
});

test("an earlier game is one that began more than ten minutes before the replay's own", () => {
  const startedAt = Date.UTC(2026, 0, 1);
  const key = `Ann|Bob|${startedAt}`;
  const MINUTE = 60_000;
  const ended = (minutes, over) => ({ date: new Date(startedAt + minutes * MINUTE), ...over });
  expect(isEarlierLiveGame(ended(20, { durationSec: 600 }), key)).toBe(false);
  expect(isEarlierLiveGame(ended(20 + 1 / 60, { durationSec: 600 }), key)).toBe(true);
  // Without a length a game counts as three hours long.
  for (const durationSec of [undefined, 0, "x"]) {
    expect(isEarlierLiveGame(ended(190, { durationSec }), key)).toBe(false);
    expect(isEarlierLiveGame(ended(191, { durationSec }), key)).toBe(true);
  }
  expect(isEarlierLiveGame({ durationSec: 600 }, key)).toBe(false);
  expect(isEarlierLiveGame(ended(500, { durationSec: 600 }), "no-start")).toBe(false);
  expect(isEarlierLiveGame(undefined, key)).toBe(false);
});

test("blank and missing names never bind", () => {
  const game = replay("nameless", BARCODE, LIVE_START + 11 * MINUTE);
  const live = liveEnvelope(BARCODE, LIVE_START);
  const pick = (envelope, payload) => pickGameKey(brokerWith(envelope), USER, game, payload);
  expect(pick(live, {})).toBe("nameless");
  expect(pick(live, null)).toBe("nameless");
  expect(pick(live, { oppName: 7 })).toBe("nameless");
  expect(pick({ ...live, opponent: null }, { oppName: BARCODE })).toBe("nameless");
  expect(pick({ ...live, opponent: { name: "" } }, { oppName: "" })).toBe("nameless");
  expect(pick({ ...live, opponent: { name: "  " } }, { oppName: "  " })).toBe("nameless");
  expect(pick({ ...live, gameKey: undefined }, { oppName: BARCODE })).toBe("nameless");
});

test("the route sends a late previous replay under its own id, not the live key", async () => {
  const harness = buildIngestApp();
  const now = Date.now();
  const rematch = liveEnvelope(BARCODE, now - 30 * SECOND);
  expect(harness.broker.publish(USER, rematch, true)).toBe(true);
  const previous = replay("game-1", BARCODE, now - 94 * SECOND);
  await ingest(harness, previous);
  expect(harness.overlayPayloads()).toEqual([expect.objectContaining({ postGame: true, gameKey: "game-1" })]);
  expect(harness.broker.latestOverlayLive(USER)).toMatchObject({ gameKey: "game-1" });
  // The end of the replay goes along, so that no later game's open prediction is settled by it.
  expect(harness.engagement.settlePrediction.mock.calls)
    .toEqual([[["tok-1"], { gameKey: "game-1", result: "win", date: previous.date, durationSec: 600 }]]);
  const settle = harness.twitchAutomation.settleVerifiedReplay;
  expect(settle).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledWith(USER, "game-1", expect.objectContaining({ gameId: "game-1" }));
  expect(JSON.stringify([harness.overlayPayloads(), settle.mock.calls[0][1]])).not.toContain(rematch.gameKey);
});

test("the route sends the current game's replay under the live key", async () => {
  const harness = buildIngestApp();
  const now = Date.now();
  const live = liveEnvelope(BARCODE, now - 10 * MINUTE, "match_ended");
  expect(harness.broker.publish(USER, live, true)).toBe(true);
  const own = replay("game-2", BARCODE, now - 5 * SECOND);
  await ingest(harness, own);
  expect(harness.overlayPayloads()).toEqual([expect.objectContaining({ postGame: true, gameKey: live.gameKey })]);
  expect(harness.broker.latestOverlayLive(USER)).toMatchObject({ gameKey: live.gameKey });
  expect(harness.engagement.settlePrediction.mock.calls)
    .toEqual([[["tok-1"], { gameKey: live.gameKey, result: "win", date: own.date, durationSec: 600 }]]);
  expect(harness.twitchAutomation.settleVerifiedReplay)
    .toHaveBeenCalledWith(USER, live.gameKey, expect.objectContaining({ gameId: "game-2" }));
});
