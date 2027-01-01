// @ts-nocheck
"use strict";

/**
 * GET /v1/opponents/live-rematch through the full app, then the route's own
 * promises on a bare router.
 *
 * Invariants:
 *   - a signed-in browser session only: no session is 401, a paired
 *     desktop's token is 403
 *   - it answers about a game the caller's own paired desktop last reported
 *     as being played: no live game, a finished one, a game that desktop did
 *     not report, or someone else's game is 404
 *   - every answer the route gives, errors included, is ``private, no-store``
 *   - the literal ``live-rematch`` is never read as an opponent id
 *   - asking changes nothing an overlay receives: no emit of any kind, and
 *     the envelope an overlay is sent when it connects is the same bytes
 *   - no request leaves the process
 */

const realFetch = globalThis.fetch;
// Before the app loads, so nothing in it can keep a working fetch.
globalThis.fetch = jest.fn(async () => { throw new Error("network_disabled_in_tests"); });

const express = require("express");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");
const pino = require("pino");

const { connect } = require("../src/db/connect");
const { buildApp } = require("../src/app");
const { registerBarcodeRoutes } = require("../src/routes/opponentBarcodeRoutes");
const { PulseMmrService } = require("../src/services/pulseMmr");
const { PulseIdentityCache } = require("../src/services/pulseIdentityCache");

const { insertDeviceToken } = require("./helpers/browserIngestHarness");
const {
  MINUTE_MS, BARCODE, START_MS, PREVIOUS_ID, GAME_KEY, keyFor, liveEnvelope, storedGame,
} = require("./helpers/liveRematchFixtures");

jest.mock("@clerk/backend", () => ({
  verifyToken: jest.fn(async (token) => {
    const subjects = {
      "owner-token": "clerk_live_rematch_owner", "other-token": "clerk_live_rematch_other",
      "third-token": "clerk_live_rematch_third",
    };
    if (subjects[token]) return { sub: subjects[token] };
    throw new Error("invalid");
  }),
}));

const NO_STORE = "private, no-store";
const NOT_FOUND = { error: { code: "not_found" } };
const POSSIBLE = { status: "possible", gameKey: GAME_KEY, minutesAgo: 2, pulseId: PREVIOUS_ID };
const config = {
  port: 0, nodeEnv: "test", logLevel: "silent", mongoUri: "", mongoDb: "sc2tools_test_live_rematch_routes",
  clerkSecretKey: "sk_test", clerkJwtIssuer: undefined, clerkJwtAudience: undefined,
  serverPepper: Buffer.alloc(32, 7), corsAllowedOrigins: [], rateLimitPerMinute: 5000,
  agentReleaseAdminToken: "admin", pythonExe: null, pythonAnalyzerDir: "/tmp/__nonexistent__", adminUserIds: [],
};
/** Everything the app sends to a socket room, as the bytes it sent. */
const emits = [];
const io = {
  to: (room) => ({ emit: (event, payload) => { emits.push({ room, event, payload: JSON.stringify(payload) }); } }),
  in: () => ({ fetchSockets: async () => [] }),
};
/** The live-game registrations the app started and did not wait for. */
const registrations = [];

let mongo;
let db;
let app;
let services;
let userId;
let deviceToken;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bearer = (call, token) => (token ? call.set("authorization", `Bearer ${token}`) : call);
const ask = (token = "owner-token") => bearer(request(app).get("/v1/opponents/live-rematch"), token);
const enrichments = () => {
  const { enrich_ok: ok, enrich_failed: failed, enrich_stale_dropped: dropped } = services.liveGameBroker.counters;
  return ok + failed + dropped;
};

/** Wait for ``done`` to hold; fail the test when it never does. */
async function until(done, what) {
  for (let turn = 0; turn < 300; turn += 1) {
    if (await done()) return;
    await sleep(10);
  }
  throw new Error(`timed_out_waiting_for:${what}`);
}

/** Wait until the app has sent nothing new for a while. */
async function quiet() {
  for (let seen = -1, steady = 0; steady < 8; seen = emits.length) {
    await sleep(20);
    steady = emits.length === seen ? steady + 1 : 0;
  }
}

/** Post a live envelope and wait for everything the app does about it. */
async function publish(envelope = liveEnvelope(), token = deviceToken) {
  const before = enrichments();
  const res = await bearer(request(app).post("/v1/agent/live"), token).send(envelope);
  expect(res.body).toEqual({ ok: true });
  await until(() => enrichments() > before, "live_enrichment");
  await Promise.all(registrations.splice(0));
}

/** The route alone on a bare router: ``x-user`` names the caller, ``x-source`` how they signed in. */
function bare(deps) {
  const router = express.Router();
  router.use((req, _res, next) => {
    req.auth = { userId: req.get("x-user") || "user_a", source: req.get("x-source") || "clerk" };
    next();
  });
  registerBarcodeRoutes(router, deps);
  const routes = express().use("/v1", router);
  return (headers = {}) => request(routes).get("/v1/opponents/live-rematch").set(headers);
}

/** A broker with one trusted live game for every caller. */
const liveBroker = (over = {}) => ({ latest: () => liveEnvelope(), isTrustedDeviceGame: () => true, ...over });
const answering = (answer) => ({ check: jest.fn(async () => answer) });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: config.mongoDb, awaitBackgroundIndexes: true });
  ({ app, services } = buildApp({
    db, logger: pino({ level: "silent" }), config, io,
    pulseMmr: new PulseMmrService({ fetchImpl: globalThis.fetch }),
    pulseLinks: { getLinks: async () => ({ links: new Map(), partial: false }) },
    pulseIdentityCache: new PulseIdentityCache(db.pulseCharacterLinks, { fetchImpl: globalThis.fetch, paceMs: 0 }),
  }));
  const register = services.buildIntents.registerFromEnvelope.bind(services.buildIntents);
  services.buildIntents.registerFromEnvelope = (...args) => {
    const done = register(...args);
    registrations.push(done.catch(() => {}));
    return done;
  };
  userId = (await bearer(request(app).get("/v1/me"), "owner-token")).body.userId;
  deviceToken = await insertDeviceToken(db, userId);
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  if (db) await db.close();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  services.liveGameBroker.clear();
  await Promise.all([db.games, db.opponents, db.communityReports, db.buildIntentLive]
    .map((collection) => collection.deleteMany({})));
  await db.opponents.insertOne({ userId, pulseId: PREVIOUS_ID, displayNameSample: BARCODE, gameCount: 1 });
  emits.length = 0;
});

afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

test("404 while no game is live", async () => {
  await db.games.insertOne(storedGame(userId));
  const res = await ask();
  expect(res.status).toBe(404);
  expect(res.headers["cache-control"]).toBe(NO_STORE);
  expect(res.body).toEqual(NOT_FOUND);
});

test("404 for a live game the paired desktop did not report", async () => {
  await db.games.insertOne(storedGame(userId));
  await publish(liveEnvelope(), "owner-token");
  expect(services.liveGameBroker.latest(userId).gameKey).toBe(GAME_KEY);
  const res = await ask();
  expect(res.status).toBe(404);
  expect(res.headers["cache-control"]).toBe(NO_STORE);
  expect(res.body).toEqual(NOT_FOUND);
});

test("none for the desktop's live game when the game before was against someone else", async () => {
  await db.games.insertOne(storedGame(userId, { opponent: { displayName: "IIIIIIIIIIIl", race: "Zerg", pulseId: PREVIOUS_ID } }));
  await publish();
  const res = await ask();
  expect(res.status).toBe(200);
  expect(res.headers["cache-control"]).toBe(NO_STORE);
  expect(res.body).toEqual({ status: "none", gameKey: GAME_KEY });
});

test("possible for the desktop's live game, with the caller's own dossier id and nothing else", async () => {
  await db.games.insertOne(storedGame(userId));
  await publish();
  const res = await ask();
  expect(res.status).toBe(200);
  expect(res.headers["cache-control"]).toBe(NO_STORE);
  expect(res.body).toEqual(POSSIBLE);
  expect(Object.keys(res.body).sort()).toEqual(["gameKey", "minutesAgo", "pulseId", "status"]);
});

test("pending until the game before is uploaded, read from the records the desktop's envelopes leave", async () => {
  const earlier = START_MS - 8 * MINUTE_MS;
  await publish(liveEnvelope({ gameKey: keyFor(earlier), capturedAt: earlier / 1000 }));
  expect(await db.buildIntentLive.countDocuments({ userId, gameKey: keyFor(earlier), keyStartedAtMs: earlier })).toBe(1);
  await publish();
  const waiting = await ask();
  expect(waiting.status).toBe(200);
  expect(waiting.headers["cache-control"]).toBe(NO_STORE);
  expect(waiting.body).toEqual({ status: "pending", gameKey: GAME_KEY });
  await db.games.insertOne(storedGame(userId));
  expect((await ask()).body).toEqual(POSSIBLE);
});

test("401 without a session", async () => {
  await db.games.insertOne(storedGame(userId));
  await publish();
  for (const token of [null, "not-a-real-token"]) {
    const res = await ask(token);
    expect(res.status).toBe(401);
    expect(res.headers["cache-control"]).toBe(NO_STORE);
    expect(res.text).not.toContain("possible");
  }
});

test("refuses a paired desktop's token, even the one playing the game", async () => {
  await db.games.insertOne(storedGame(userId));
  await publish();
  const res = await ask(deviceToken);
  expect(res.status).toBe(403);
  expect(res.headers["cache-control"]).toBe(NO_STORE);
  expect(res.body).toEqual({ error: { code: "clerk_session_required" } });
});

test("404 for another signed-in user: the answer is the owner's alone", async () => {
  await db.games.insertOne(storedGame(userId));
  await publish();
  const res = await ask("other-token");
  expect(res.status).toBe(404);
  expect(res.headers["cache-control"]).toBe(NO_STORE);
  expect(res.body).toEqual(NOT_FOUND);
  expect((await ask()).body).toEqual(POSSIBLE);
});

test("the literal path is not read as an opponent id", async () => {
  const dossier = jest.spyOn(services.opponents, "get");
  await db.games.insertOne(storedGame(userId));
  await publish();
  const res = await ask();
  expect(res.body).toEqual(POSSIBLE);
  expect(dossier).not.toHaveBeenCalled();
  // The same check does catch a path that is read as an opponent id.
  const other = await bearer(request(app).get("/v1/opponents/live-rematch-x"), "owner-token");
  expect(other.status).toBe(404);
  expect(dossier).toHaveBeenCalledWith(userId, "live-rematch-x", expect.anything());
  dossier.mockRestore();
});

test("asking changes nothing an overlay is sent, live or when it connects", async () => {
  const minted = await bearer(request(app).post("/v1/overlay-tokens"), "owner-token").send({ label: "Stream" });
  expect(minted.status).toBe(201);
  const room = `overlay:${minted.body.token}`;
  await db.games.insertOne(storedGame(userId));
  await publish();
  await until(() => emits.filter((sent) => sent.room === room && sent.event === "overlay:liveGame").length >= 2, "overlay_emits");
  await quiet();
  const sent = JSON.stringify(emits);
  const onConnect = JSON.stringify(services.liveGameBroker.replayLatestForOverlay(userId));
  expect((await ask()).body).toEqual(POSSIBLE);
  await quiet();
  expect(JSON.stringify(emits)).toBe(sent);
  expect(JSON.stringify(services.liveGameBroker.replayLatestForOverlay(userId))).toBe(onConnect);
  for (const text of [sent, onConnect]) {
    expect(text).toContain(GAME_KEY);
    expect(text).not.toContain(PREVIOUS_ID);
    expect(text).not.toMatch(/rematch|oppPulseId|toonHandle|minutesAgo/i);
  }
});

test("a failed read is a 500 that is not cached either", async () => {
  await publish();
  const find = jest.spyOn(db.games, "find").mockImplementation(() => { throw new Error("offline"); });
  const res = await ask();
  find.mockRestore();
  expect(res.status).toBe(500);
  expect(res.headers["cache-control"]).toBe(NO_STORE);
  expect(res.text).not.toMatch(/possible|pending|offline/);
});

test("limits each caller to thirty requests a minute, and the refusal is not cached either", async () => {
  let last;
  for (let i = 0; i < 31; i += 1) last = await ask("third-token");
  expect(last.status).toBe(429);
  expect(last.headers["cache-control"]).toBe(NO_STORE);
  expect(last.body).toEqual({ error: { code: "rate_limited" } });
  expect((await ask("other-token")).status).toBe(404);
});

test("the route marks every answer private itself", async () => {
  const liveRematch = answering({ status: "none", gameKey: GAME_KEY });
  const answers = [
    await bare({ liveGameBroker: liveBroker(), liveRematch })(),
    await bare({ liveGameBroker: { latest: () => null, isTrustedDeviceGame: () => false }, liveRematch })(),
    await bare({ liveGameBroker: liveBroker(), liveRematch })({ "x-source": "device" }),
    await bare({ liveGameBroker: liveBroker() })(),
    await bare({ liveGameBroker: liveBroker(), liveRematch: { check: async () => { throw new Error("offline"); } } })(),
  ];
  expect(answers.map((res) => res.status)).toEqual([200, 404, 403, 503, 500]);
  for (const res of answers) expect(res.headers["cache-control"]).toBe(NO_STORE);
});

test("the service is asked about the caller's own live envelope, and its answer is sent as it is", async () => {
  const liveRematch = answering(POSSIBLE);
  const envelope = liveEnvelope();
  const latest = jest.fn(() => envelope);
  const isTrustedDeviceGame = jest.fn(() => true);
  // A query string naming someone else changes nothing: only the session says who is asking.
  const res = await bare({ liveGameBroker: { latest, isTrustedDeviceGame }, liveRematch })({ "x-user": "user_b" })
    .query({ user: "user_a", userId: "user_a", gameKey: "SomeoneElse|Other|1" });
  expect(res.body).toEqual(POSSIBLE);
  expect(liveRematch.check.mock.calls).toEqual([["user_b", envelope]]);
  // Once before the answer and once after it.
  expect(latest.mock.calls).toEqual([["user_b"], ["user_b"]]);
  expect(isTrustedDeviceGame.mock.calls).toEqual([["user_b", GAME_KEY], ["user_b", GAME_KEY]]);
});

test.each([
  ["no broker", undefined],
  ["no live envelope", { latest: () => null, isTrustedDeviceGame: () => true }],
  ["a live envelope with no game key", { latest: () => liveEnvelope({ gameKey: undefined }), isTrustedDeviceGame: () => true }],
  ["a live envelope with a blank game key", { latest: () => liveEnvelope({ gameKey: "" }), isTrustedDeviceGame: () => true }],
  ["a game the desktop did not report", liveBroker({ isTrustedDeviceGame: () => false })],
  ["a finished game", liveBroker({ latest: () => liveEnvelope({ phase: "match_ended" }) })],
  ["the menu after a game", liveBroker({ latest: () => liveEnvelope({ phase: "menu" }) })],
])("404 with %s, and the service is not asked", async (_what, liveGameBroker) => {
  const liveRematch = answering(POSSIBLE);
  const res = await bare({ liveGameBroker, liveRematch })();
  expect(res.status).toBe(404);
  expect(res.body).toEqual(NOT_FOUND);
  expect(liveRematch.check).not.toHaveBeenCalled();
});

test.each([
  ["is no longer the desktop's", () => ({ isTrustedDeviceGame: jest.fn().mockReturnValueOnce(true).mockReturnValue(false) })],
  ["ends", () => ({ latest: jest.fn().mockReturnValueOnce(liveEnvelope()).mockReturnValue(liveEnvelope({ phase: "match_ended" })) })],
  ["is over and gone", () => ({ latest: jest.fn().mockReturnValueOnce(liveEnvelope()).mockReturnValue(null) })],
  ["gives way to the next one", () => ({
    latest: jest.fn().mockReturnValueOnce(liveEnvelope()).mockReturnValue(liveEnvelope({ gameKey: keyFor(START_MS + MINUTE_MS) })),
  })],
])("404 when the game %s while the answer is read", async (_what, change) => {
  const liveRematch = answering(POSSIBLE);
  const res = await bare({ liveGameBroker: liveBroker(change()), liveRematch })();
  expect(res.status).toBe(404);
  expect(res.body).toEqual(NOT_FOUND);
  expect(liveRematch.check).toHaveBeenCalledTimes(1);
});

test.each([
  ["the account-record service", (holder) => ({ accountRecords: holder })],
  ["the opponents service", (holder) => ({ opponents: holder })],
  ["the opponents service when the account-record one has none", (holder) => ({ accountRecords: {}, opponents: holder })],
])("without wiring of its own the service runs on the database of %s", async (_what, deps) => {
  await db.games.insertOne(storedGame("user_a"));
  const res = await bare({ liveGameBroker: liveBroker(), ...deps({ db }) })();
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ status: "possible", gameKey: GAME_KEY, minutesAgo: 2 });
});

test.each([
  ["nothing to build on", {}],
  ["holders with no database", { accountRecords: {}, opponents: { get: async () => null } }],
  ["a database without the collections it reads", { accountRecords: { db: { games: {} } } }],
])("503 with %s", async (_what, deps) => {
  const res = await bare({ liveGameBroker: liveBroker(), ...deps })();
  expect(res.status).toBe(503);
  expect(res.headers["cache-control"]).toBe(NO_STORE);
  expect(res.body).toEqual({ error: { code: "feature_unavailable" } });
});

test("the limit is counted per caller, and a refused desktop token does not use it up", async () => {
  const ask30 = bare({ liveGameBroker: liveBroker(), liveRematch: answering({ status: "none", gameKey: GAME_KEY }) });
  for (let i = 0; i < 40; i += 1) expect((await ask30({ "x-source": "device" })).status).toBe(403);
  const statuses = [];
  for (let i = 0; i < 31; i += 1) statuses.push((await ask30({ "x-user": "user_a" })).status);
  expect(statuses.slice(0, 30)).toEqual(Array(30).fill(200));
  expect(statuses[30]).toBe(429);
  expect((await ask30({ "x-user": "user_b" })).status).toBe(200);
});
