// @ts-nocheck
"use strict";

/**
 * GET /v1/opponents/account-labels and /v1/opponents/:pulseId/account-record
 * through the full app.
 *
 * Invariants:
 *   - a signed-in browser session only: no session is 401, a paired
 *     desktop's token is 403
 *   - the caller's own opponents only: anything else is 404
 *   - every answer, errors included, is ``private, no-store``
 *   - the literal ``account-labels`` is never read as an opponent id
 *   - what the routes cache changes nothing that the overlay's identity
 *     merge or the public channel lookup reads
 *   - the routes keep these promises on their own, without the app's
 *     defaults behind them: private answers, a limit per caller, and 503
 *     when the service is not wired
 *   - the app gives the removal check to both services for recordings too
 */

const express = require("express");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");
const pino = require("pino");

const { connect } = require("../src/db/connect");
const { buildApp } = require("../src/app");
const { registerAccountRecordRoutes } = require("../src/routes/opponentAccountRecords");
const { PulseMmrService } = require("../src/services/pulseMmr");
const { PulseIdentityCache } = require("../src/services/pulseIdentityCache");

const { insertDeviceToken } = require("./helpers/browserIngestHarness");
const { account, pulse } = require("./helpers/pulseCharacterRows");

jest.mock("@clerk/backend", () => ({
  verifyToken: jest.fn(async (token) => {
    if (token === "owner-token") return { sub: "clerk_account_record_owner" };
    if (token === "other-token") return { sub: "clerk_account_record_other" };
    throw new Error("invalid");
  }),
}));

const BARCODE = "2-S2-1-5550001";
const MAIN = "1-S2-1-7301001";
const NO_STORE = "private, no-store";
const config = {
  port: 0, nodeEnv: "test", logLevel: "silent", mongoUri: "", mongoDb: "sc2tools_test_account_record_routes",
  clerkSecretKey: "sk_test", clerkJwtIssuer: undefined, clerkJwtAudience: undefined,
  serverPepper: Buffer.alloc(32, 7), corsAllowedOrigins: [], rateLimitPerMinute: 5000,
  agentReleaseAdminToken: "admin", pythonExe: null, pythonAnalyzerDir: "/tmp/__nonexistent__", adminUserIds: [],
};

let mongo;
let db;
let app;
let services;
let userId;
let fetchImpl;

const get = (path, token = "owner-token") => {
  const call = request(app).get(`/v1/opponents/${path}`);
  return token ? call.set("authorization", `Bearer ${token}`) : call;
};

const EMPTY_SERVICE = { labelsFor: async () => ({ labels: {}, partial: false }), recordFor: async () => null };
/**
 * The two routes alone on a bare router. The caller is whoever the
 * ``x-user`` header names, signed in the way ``x-source`` says.
 */
function bare(deps) {
  const router = express.Router();
  router.use((req, _res, next) => {
    req.auth = { userId: req.get("x-user") || "user_a", source: req.get("x-source") || "clerk" };
    next();
  });
  registerAccountRecordRoutes(router, deps);
  const routes = express().use("/v1", router);
  return (path, headers = {}) => request(routes).get(`/v1/opponents/${path}`).set(headers);
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: config.mongoDb, awaitBackgroundIndexes: true });
  fetchImpl = pulse(account(7001, [BARCODE, MAIN], { battleTag: "Zephyr#40417" }));
  const offline = async () => { throw new Error("network_disabled_in_tests"); };
  ({ app, services } = buildApp({
    db, logger: pino({ level: "silent" }), config,
    pulseMmr: new PulseMmrService({ fetchImpl: offline }),
    pulseLinks: { getLinks: async () => ({ links: new Map(), partial: false }) },
    pulseIdentityCache: new PulseIdentityCache(db.pulseCharacterLinks, { fetchImpl, paceMs: 0 }),
  }));
  userId = (await request(app).get("/v1/me").set("authorization", "Bearer owner-token")).body.userId;
});

afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([db.opponents, db.pulseCharacterLinks, db.deviceTokens, db.communityReports].map((each) => each.deleteMany({})));
  await db.opponents.insertMany([
    { userId, pulseId: BARCODE, pulseCharacterId: "70010", displayNameSample: "IIIIIIIIIIII", gameCount: 3, lastSeen: new Date() },
    { userId, pulseId: MAIN, pulseCharacterId: "70011", displayNameSample: "Smurf1", gameCount: 7, lastSeen: new Date() },
    { userId: "someone_else", pulseId: "1-S2-1-404", displayNameSample: "IIIIIIIIIIII", gameCount: 1, lastSeen: new Date() },
  ]);
});

test("serves the record to the signed-in owner, never cached", async () => {
  const res = await get(`${BARCODE}/account-record`);
  expect(res.status).toBe(200);
  expect(res.headers["cache-control"]).toBe(NO_STORE);
  expect(res.body).toMatchObject({
    status: "ready", label: { name: "Smurf1", source: "character" }, account: { kind: "readable", name: "Zephyr" },
    characters: [{ name: "Smurf1", region: "NA", pulseId: MAIN, yourGames: 7 }],
  });
  expect(JSON.stringify(res.body)).not.toContain("40417");
});

test("serves the labels: the literal path is not read as an opponent id", async () => {
  const res = await get("account-labels");
  expect(res.status).toBe(200);
  expect(res.headers["cache-control"]).toBe(NO_STORE);
  expect(res.body).toEqual({ labels: { [BARCODE]: { name: "Smurf1", source: "character" } }, partial: false });
});

test("answers a named opponent without a lookup", async () => {
  fetchImpl.mockClear();
  const res = await get(`${MAIN}/account-record`);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ status: "not_barcode" });
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("404s for an opponent that is not the caller's", async () => {
  for (const [path, token] of [["1-S2-1-404/account-record", "owner-token"], [`${BARCODE}/account-record`, "other-token"]]) {
    const res = await get(path, token);
    expect(res.status).toBe(404);
    expect(res.headers["cache-control"]).toBe(NO_STORE);
    expect(res.body).toEqual({ error: { code: "not_found" } });
  }
  expect((await get("account-labels", "other-token")).body).toEqual({ labels: {}, partial: false });
});

test("401s without a session, and that refusal is not cached either", async () => {
  for (const path of ["account-labels", `${BARCODE}/account-record`]) {
    for (const token of [null, "not-a-real-token"]) {
      const res = await get(path, token);
      expect(res.status).toBe(401);
      expect(res.headers["cache-control"]).toBe(NO_STORE);
    }
  }
});

test("refuses a paired desktop's token", async () => {
  const deviceToken = await insertDeviceToken(db, userId);
  for (const path of ["account-labels", `${BARCODE}/account-record`]) {
    const res = await get(path, deviceToken);
    expect(res.status).toBe(403);
    expect(res.headers["cache-control"]).toBe(NO_STORE);
    expect(res.body).toEqual({ error: { code: "clerk_session_required" } });
  }
  expect(await db.pulseCharacterLinks.countDocuments({})).toBe(0);
});

test("what the routes cache changes nothing the overlay merge or the channel lookup reads", async () => {
  const row = await db.opponents.findOne({ userId, pulseId: BARCODE });
  const player = { toonHandle: BARCODE, pulseCharacterId: "70010" };
  const before = {
    scouting: await services.scoutingIdentities.load(userId, row),
    channels: await services.playerChannels.expandIdentities([player], { cachedOnly: true }),
  };
  expect((await get(`${BARCODE}/account-record`)).body.characters).toHaveLength(1);
  expect((await get("account-labels")).status).toBe(200);
  expect((await db.pulseCharacterLinks.findOne({ pulseCharacterId: "70010" })).identity.roster).toHaveLength(1);
  const after = {
    scouting: await services.scoutingIdentities.load(userId, row),
    channels: await services.playerChannels.expandIdentities([player], { cachedOnly: true }),
  };
  expect(after).toEqual(before);
  expect(after.scouting.pulseIds).toEqual([BARCODE]);
  expect(after.scouting.alsoPlaysAs).toEqual([]);
  expect(JSON.stringify(after.channels)).not.toMatch(/7301001|70011|7001"/);
});

test("limits each caller to thirty requests a minute, and the refusal is not cached either", async () => {
  let last;
  for (let i = 0; i < 31; i += 1) last = await get("account-labels", "other-token");
  expect(last.status).toBe(429);
  expect(last.headers["cache-control"]).toBe(NO_STORE);
  expect(last.body).toEqual({ error: { code: "rate_limited" } });
});

test("the routes mark every answer private themselves", async () => {
  const ask = bare({ accountRecords: EMPTY_SERVICE });
  const answers = [
    await ask("account-labels"),
    await ask(`${BARCODE}/account-record`),
    await ask("account-labels", { "x-source": "device" }),
    await bare({})("account-labels"),
  ];
  expect(answers.map((res) => res.status)).toEqual([200, 404, 403, 503]);
  for (const res of answers) expect(res.headers["cache-control"]).toBe(NO_STORE);
});

test("503s when the account-record service is not wired", async () => {
  const ask = bare({});
  for (const path of ["account-labels", `${BARCODE}/account-record`]) {
    const res = await ask(path);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: { code: "feature_unavailable" } });
  }
});

test("both services for recordings know who was removed", async () => {
  await db.communityReports.insertOne({ targetType: "opponent", targetId: BARCODE, resolution: "remove", resolvedAt: new Date() });
  const players = [[{ toonHandle: BARCODE }], [{ toonHandle: MAIN }]];
  for (const service of [services.gameVods, services.gameVods.archives]) {
    expect(await service.withheldAccounts(players)).toEqual([true, false]);
  }
});

test("the limit is counted per caller: one caller's requests never hold another back", async () => {
  const ask = bare({ accountRecords: EMPTY_SERVICE });
  const statuses = [];
  for (let i = 0; i < 31; i += 1) statuses.push((await ask("account-labels", { "x-user": "user_a" })).status);
  expect(statuses.slice(0, 30)).toEqual(Array(30).fill(200));
  expect(statuses[30]).toBe(429);
  // Both routes draw on the same thirty.
  expect((await ask(`${BARCODE}/account-record`, { "x-user": "user_a" })).status).toBe(429);
  expect((await ask("account-labels", { "x-user": "user_b" })).status).toBe(200);
});
