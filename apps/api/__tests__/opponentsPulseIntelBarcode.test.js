// @ts-nocheck
"use strict";

/**
 * GET /v1/opponents/:pulseId/pulse-intel for a barcode opponent, through
 * the full app.
 *
 * Invariants:
 *   - the ladder numbers are always given
 *   - the account's other characters are never listed here: this answer
 *     cannot check them, and the account record does
 *   - the pro profile is given only when the account record shows one. So
 *     it is gone after a removal on the account, for an account SC2Pulse
 *     withholds, and when the check fails
 *   - an opponent with a readable name, or with an approved identity, gets
 *     the whole answer, and no account is looked up
 *
 * SC2Pulse is a stand-in, and every name in it is made up.
 */

const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");
const pino = require("pino");

const { connect } = require("../src/db/connect");
const { buildApp } = require("../src/app");
const { PulseMmrService } = require("../src/services/pulseMmr");
const { PulseIdentityCache } = require("../src/services/pulseIdentityCache");

const { account, fail, pulse } = require("./helpers/pulseCharacterRows");

jest.mock("@clerk/backend", () => ({
  verifyToken: jest.fn(async (token) => {
    if (token === "owner-token") return { sub: "clerk_barcode_intel_owner" };
    throw new Error("invalid");
  }),
}));

const BARCODE = "2-S2-1-5550001";
const OTHER = "1-S2-1-7301001";
const LADDER = { characterId: "777", peakRating: 5600, ratingHistory: [] };
const WHOLE = {
  ...LADDER,
  pro: { nickname: "Talonveil", name: "Made Up", team: null, links: { twitch: "https://www.twitch.tv/made-up" } },
  linkedCharacters: [{ characterId: "778", name: "Smurf1", region: "US" }],
};
const ONLY_LADDER = { ...LADDER, pro: null, linkedCharacters: [] };
const config = {
  port: 0, nodeEnv: "test", logLevel: "silent", mongoUri: "", mongoDb: "sc2tools_test_barcode_intel",
  clerkSecretKey: "sk_test", clerkJwtIssuer: undefined, clerkJwtAudience: undefined,
  serverPepper: Buffer.alloc(32, 7), corsAllowedOrigins: [], rateLimitPerMinute: 5000,
  agentReleaseAdminToken: "admin", pythonExe: null, pythonAnalyzerDir: "/tmp/__nonexistent__", adminUserIds: [],
};

let mongo;
let db;
let app;
let userId;
let intel;
let sc2pulse;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: config.mongoDb, awaitBackgroundIndexes: true });
  const offline = async () => { throw new Error("network_disabled_in_tests"); };
  ({ app } = buildApp({
    db, logger: pino({ level: "silent" }), config,
    pulseMmr: new PulseMmrService({ fetchImpl: offline }),
    pulseLinks: { getLinks: async () => ({ links: new Map(), partial: false }) },
    pulseIntel: { getIntel: async () => intel },
    pulseIdentityCache: { lookup: (...args) => new PulseIdentityCache(db.pulseCharacterLinks, { fetchImpl: sc2pulse, paceMs: 0 }).lookup(...args) },
  }));
  userId = (await request(app).get("/v1/me").set("authorization", "Bearer owner-token")).body.userId;
});

afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  intel = WHOLE;
  sc2pulse = pulse(account(7001, [BARCODE, OTHER], { pro: { id: 42, nickname: "Talonveil" } }));
  await Promise.all([
    db.opponents.deleteMany({}), db.pulseCharacterLinks.deleteMany({}), db.communityReports.deleteMany({}), db.playerIdentities.deleteMany({}),
  ]);
  await seen("IIIIIIIIIIII");
});

afterEach(() => { jest.restoreAllMocks(); });

const seen = (displayNameSample) => db.opponents.replaceOne({ userId, pulseId: BARCODE },
  { userId, pulseId: BARCODE, toonHandle: BARCODE, pulseCharacterId: "777", displayNameSample, gameCount: 3, lastSeen: new Date() }, { upsert: true });

async function answer() {
  const res = await request(app).get(`/v1/opponents/${BARCODE}/pulse-intel`).set("authorization", "Bearer owner-token");
  expect(res.status).toBe(200);
  return res.body.intel;
}

test("the pro profile stays when the account record shows it, the other characters are left to that record", async () => {
  expect(await answer()).toEqual({ ...WHOLE, linkedCharacters: [] });
});

test("nothing about the account is given when a character on it was removed after a report", async () => {
  await db.communityReports.insertOne({ targetType: "opponent", targetId: OTHER, resolution: "remove", resolvedAt: new Date() });
  expect(await answer()).toEqual(ONLY_LADDER);
});

test.each([
  ["withholds the account", () => pulse(account(7001, [BARCODE, OTHER], { pro: { id: 42, nickname: "Talonveil" }, hidden: true }))],
  ["has no pro profile on the account", () => pulse(account(7001, [BARCODE, OTHER]))],
  ["has another player's on the account", () => pulse(account(7001, [BARCODE, OTHER], { pro: { id: 43, nickname: "Brightwater" } }))],
  ["cannot be reached", () => jest.fn(async () => fail(503))],
])("nor when SC2Pulse %s", async (_what, stand) => {
  sc2pulse = stand();
  expect(await answer()).toEqual(ONLY_LADDER);
});

test("nor when the check fails, and the ladder numbers are still there", async () => {
  jest.spyOn(db.communityReports, "aggregate").mockImplementation(() => { throw new Error("offline"); });
  expect(await answer()).toEqual(ONLY_LADDER);
});

test("without a pro profile in the answer no account is looked up", async () => {
  intel = { ...WHOLE, pro: null };
  expect(await answer()).toEqual(ONLY_LADDER);
  expect(sc2pulse).not.toHaveBeenCalled();
});

test("without an answer from SC2Pulse there is none", async () => {
  intel = null;
  expect(await answer()).toBeNull();
});

test("a readable name gets the whole answer, without a lookup", async () => {
  await seen("Nimbus");
  expect(await answer()).toEqual(WHOLE);
  expect(sc2pulse).not.toHaveBeenCalled();
});

test("so does a barcode with an approved identity: the answer is about the confirmed profile", async () => {
  await db.playerIdentities.insertOne({
    kind: "link", active: true, sourceKeys: [`toon:${BARCODE}`], targetKeys: ["pulse:779"], groupKey: "identity:pulse:779",
    revision: 1, target: { key: "pulse:779", pulseCharacterId: "779", displayName: "Fernmark" },
  });
  expect(await answer()).toEqual(WHOLE);
  expect(sc2pulse).not.toHaveBeenCalled();
});
