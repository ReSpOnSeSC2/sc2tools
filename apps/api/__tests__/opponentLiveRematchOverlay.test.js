// @ts-nocheck
"use strict";

/**
 * The live rematch hint never reaches an overlay, a stream or a paired
 * desktop: the real broker, the real route and the real service together.
 *
 * Invariants, at the loading screen and in a game in progress:
 *   - what the broker emits to an overlay room, what it sends the paired
 *     desktop, and what an overlay is sent when it connects are the same
 *     bytes whether the route answers "possible", "pending" or "none"
 *   - asking the route emits nothing and changes none of those bytes
 *   - those bytes are the published envelope and its enrichment, with no
 *     ``rematch``, ``toonHandle``, ``oppPulseId`` or ``minutesAgo`` and never
 *     the previous opponent's id
 *   - the route only reads the broker: ``latest`` and ``isTrustedDeviceGame``
 */

const express = require("express");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { LiveGameBroker } = require("../src/services/liveGameBroker");
const { OpponentLiveRematch } = require("../src/services/opponentLiveRematch");
const { registerBarcodeRoutes } = require("../src/routes/opponentBarcodeRoutes");
const {
  MINUTE_MS, BARCODE, START_MS, PREVIOUS_ID, GAME_KEY, liveEnvelope, storedOpponent, storedGame, liveRecord,
} = require("./helpers/liveRematchFixtures");

const USER = "user_live_rematch_overlay";
const ROOM = "overlay:tok_stream";
const DESKTOP_ROOM = `device-user:${USER}`;
const RECEIVED_AT = Date.UTC(2031, 0, 1);
const FORBIDDEN = /rematch|oppPulseId|toonHandle|minutesAgo/i;
/** What the stand-in enrichment adds; an overlay never gets ``recentBuilds``. */
const PUBLIC_HISTORY = { oppName: BARCODE, opponentIdentityMatched: false, headToHead: { wins: 0, losses: 0 } };
const HISTORY = { ...PUBLIC_HISTORY, recentBuilds: [{ race: "Zerg", build: "Made Up Opening" }] };
const LOADING = liveEnvelope({ receivedAt: RECEIVED_AT });
const IN_PROGRESS = liveEnvelope({
  phase: "match_in_progress", capturedAt: (START_MS + 90_000) / 1000, displayTime: 126, receivedAt: RECEIVED_AT,
});
const PHASES = [
  ["at the loading screen", LOADING, null],
  ["in a game in progress", IN_PROGRESS, {
    type: "liveGameState", phase: "match_loading", capturedAt: IN_PROGRESS.capturedAt, gameKey: GAME_KEY, synthetic: true,
  }],
];
/** The state the caller's history is in, by the answer it leads to. */
const HISTORIES = {
  possible: () => db.games.insertOne(storedGame(USER)),
  none: () => db.games.insertOne(storedGame(USER, { opponent: storedOpponent({ displayName: "IIIIIIIIIIIl" }) })),
  pending: () => db.buildIntentLive.insertOne(liveRecord(USER, START_MS - 3 * MINUTE_MS)),
};
const ANSWERS = {
  possible: { status: "possible", gameKey: GAME_KEY, minutesAgo: 2, pulseId: PREVIOUS_ID },
  none: { status: "none", gameKey: GAME_KEY },
  pending: { status: "pending", gameKey: GAME_KEY },
};

let mongo;
let db;

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A broker with one overlay token and a stand-in enrichment, and the route that reads it. */
function stage() {
  const calls = [];
  const used = new Set();
  const io = { to: (room) => ({ emit: (event, payload) => { calls.push({ room, event, payload: JSON.stringify(payload) }); } }) };
  const broker = new LiveGameBroker({
    io, logger: { warn: () => {}, debug: () => {}, info: () => {} },
    overlayTokens: { list: async (userId) => (userId === USER ? [{ token: "tok_stream" }] : []) },
    enrich: async (_userId, envelope) => ({ ...envelope, streamerHistory: HISTORY }),
  });
  const watched = new Proxy(broker, {
    get(target, property) {
      used.add(property);
      const value = target[property];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const router = express.Router();
  router.use((req, _res, next) => { req.auth = { userId: USER, source: "clerk" }; next(); });
  registerBarcodeRoutes(router, {
    liveGameBroker: watched, liveRematch: new OpponentLiveRematch(db, { now: () => RECEIVED_AT }),
  });
  const ask = () => request(express().use("/v1", router)).get("/v1/opponents/live-rematch");
  return { broker, calls, used, ask };
}

/** Everything sent so far, and what an overlay would be sent on connecting now. */
function sent({ broker, calls }) {
  const payloads = (room, event) => calls.filter((call) => call.room === room && call.event === event).map((call) => call.payload);
  return {
    overlay: payloads(ROOM, "overlay:liveGame"), desktop: payloads(DESKTOP_ROOM, "scouting:brief"),
    emits: calls.length, onConnect: JSON.stringify(broker.replayLatestForOverlay(USER)),
  };
}

/** Publish ``envelope`` with the caller's history in ``state``, then ask the route. */
async function play(envelope, state) {
  await Promise.all([db.games.deleteMany({}), db.buildIntentLive.deleteMany({})]);
  await HISTORIES[state]();
  const live = stage();
  expect(live.broker.publish(USER, envelope, true)).toBe(true);
  await flush();
  await flush();
  const before = sent(live);
  const res = await live.ask();
  await flush();
  await flush();
  return { before, after: sent(live), answer: res.body, used: [...live.used].sort() };
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "sc2tools_test_live_rematch_overlay" });
  await db.opponents.insertOne({ userId: USER, pulseId: PREVIOUS_ID, displayNameSample: BARCODE, gameCount: 1 });
});

afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});

test.each(PHASES)("%s: an overlay is sent the same bytes whatever the answer is", async (_when, envelope) => {
  const possible = await play(envelope, "possible");
  const none = await play(envelope, "none");
  const pending = await play(envelope, "pending");
  expect([possible.answer, none.answer, pending.answer]).toEqual([ANSWERS.possible, ANSWERS.none, ANSWERS.pending]);
  expect(possible.before).toEqual(none.before);
  expect(pending.before).toEqual(none.before);
  expect(possible.before.overlay).toHaveLength(2);
});

test.each(PHASES)("%s: asking emits nothing and changes nothing an overlay is sent", async (_when, envelope) => {
  for (const state of ["possible", "none", "pending"]) {
    const { before, after, answer } = await play(envelope, state);
    expect(answer).toEqual(ANSWERS[state]);
    expect(after).toEqual(before);
    expect(after.emits).toBe(3);
  }
});

test.each(PHASES)("%s: those bytes are the published envelope and its enrichment, nothing more", async (_when, envelope, prelude) => {
  const { after, answer } = await play(envelope, "possible");
  const enriched = { ...envelope, streamerHistory: PUBLIC_HISTORY };
  expect(answer).toEqual(ANSWERS.possible);
  expect(after.overlay).toEqual([JSON.stringify(envelope), JSON.stringify(enriched)]);
  expect(after.onConnect).toBe(JSON.stringify({ prelude, envelope: enriched }));
  expect(after.desktop).toHaveLength(1);
  expect(JSON.parse(after.desktop[0])).toMatchObject({ gameKey: GAME_KEY, pulseId: null, dossierUrl: "/app/opponents" });
  for (const text of [...after.overlay, ...after.desktop, after.onConnect]) {
    expect(text).not.toContain(PREVIOUS_ID);
    expect(text).not.toMatch(FORBIDDEN);
  }
});

test.each(["possible", "none", "pending"])("a %s answer only reads the broker", async (state) => {
  const { used, answer } = await play(LOADING, state);
  expect(answer).toEqual(ANSWERS[state]);
  expect(used).toEqual(["isTrustedDeviceGame", "latest"]);
});

test("the checks above would see a hint that rode the envelope", async () => {
  const leaking = { ...LOADING, opponent: { ...LOADING.opponent, toonHandle: PREVIOUS_ID }, rematch: { isRematch: true } };
  const live = stage();
  live.broker.publish(USER, leaking, true);
  await flush();
  await flush();
  const { overlay, onConnect } = sent(live);
  expect(overlay).toHaveLength(2);
  for (const text of [...overlay, onConnect]) {
    expect(text).toContain(PREVIOUS_ID);
    expect(text).toMatch(FORBIDDEN);
  }
});
