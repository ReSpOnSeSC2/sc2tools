// @ts-nocheck
"use strict";

/**
 * Regression: opponent counters must not double-count when the same
 * ``gameId`` is uploaded twice.
 *
 * Reproducer for the May-2026 bug where users who clicked "Re-sync
 * from scratch" (which clears the agent's local ``state.uploaded``
 * dedupe and re-walks every replay) saw their per-opponent
 * ``gameCount`` / ``wins`` / ``losses`` / ``openings.<X>`` numbers
 * inflate by one on every re-upload — the slim ``games`` row dedupes
 * on ``(userId, gameId)``, but the ingest route used to call
 * ``opponents.recordGame`` unconditionally, and that does a $inc.
 *
 * Fix in apps/api/src/routes/games.js: gate ``recordGame`` on the
 * ``created`` flag returned by ``games.upsert``. Re-uploads now
 * route through ``opponents.refreshMetadata`` (which $sets the
 * legitimately-drifting fields like ``mmr`` and ``lastSeen`` without
 * touching counters).
 */

const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");
const pino = require("pino");

const { connect } = require("../src/db/connect");
const { buildApp } = require("../src/app");
const { PulseMmrService } = require("../src/services/pulseMmr");
const { insertDeviceToken } = require("./helpers/browserIngestHarness");

jest.mock("@clerk/backend", () => ({
  verifyToken: jest.fn(async (token) => {
    if (token === "test-token") return { sub: "clerk_user_recount" };
    throw new Error("invalid");
  }),
}));

const SAMPLE_GAME = {
  gameId: "2026-05-07T12:00:00|Deroke|Celestial Enclave LE|836",
  date: "2026-05-07T12:00:00.000Z",
  result: "Victory",
  myRace: "Protoss",
  map: "Celestial Enclave LE",
  durationSec: 836,
  myBuild: "PvP - 1 Gate Expand",
  buildLog: ["[0:00] Nexus", "[0:17] Pylon", "[0:49] Gateway"],
  oppBuildLog: ["[0:00] Nexus", "[0:30] Pylon", "[3:30] DarkShrine"],
  opponent: {
    pulseId: "1-S2-1-3748829",
    toonHandle: "1-S2-1-3748829",
    pulseCharacterId: "4597144",
    displayName: "Deroke",
    race: "Protoss",
    mmr: 4500,
    leagueId: 6,
    opening: "Protoss - DT Rush",
  },
};

describe("/v1/games ingest does not double-count opponent counters on re-upload", () => {
  let mongo;
  let db;
  let app;
  let userId;
  const emit = jest.fn();

  const config = {
    port: 0,
    nodeEnv: "test",
    logLevel: "silent",
    mongoUri: "",
    mongoDb: "sc2tools_test_recount",
    clerkSecretKey: "sk_test",
    clerkJwtIssuer: undefined,
    clerkJwtAudience: undefined,
    serverPepper: Buffer.alloc(32, 5),
    corsAllowedOrigins: [],
    rateLimitPerMinute: 5000,
    agentReleaseAdminToken: "admin",
    pythonExe: null,
    pythonAnalyzerDir: "/tmp/__nonexistent__",
    adminUserIds: [],
  };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    db = await connect({ uri: mongo.getUri(), dbName: config.mongoDb });
    const built = buildApp({
      db,
      io: { to: () => ({ emit }) },
      logger: pino({ level: "silent" }),
      config,
      // Network-disabled pulse service: ingest's refreshMetadata does
      // a best-effort live SC2Pulse fetch, and this suite's fixture
      // carries a REAL pulseCharacterId — on any online machine the
      // player's actual current rating overwrote the fixture's mmr and
      // flaked the metadata-refresh test. The service treats a fetch
      // failure as "SC2Pulse unavailable" and keeps the uploaded value.
      pulseMmr: new PulseMmrService({
        fetchImpl: async () => {
          throw new Error("network_disabled_in_tests");
        },
      }),
    });
    app = built.app;
  });

  afterAll(async () => {
    if (db) await db.close();
    if (mongo) await mongo.stop();
  });

  beforeEach(async () => {
    await db.games.deleteMany({});
    await db.gameDetails.deleteMany({});
    await db.opponents.deleteMany({});
    await db.opponentNotes.deleteMany({});
    // Bootstrap user row by hitting /v1/me — same path the SPA uses.
    const me = await request(app)
      .get("/v1/me")
      .set("authorization", "Bearer test-token");
    expect(me.status).toBe(200);
    userId = me.body.userId;
    emit.mockClear();
  });

  function postGame(payload) {
    return request(app)
      .post("/v1/games")
      .set("authorization", "Bearer test-token")
      .send(payload);
  }

  test("first upload bumps counters, second upload of the same gameId does not", async () => {
    // First upload — fresh insert.
    const r1 = await postGame(SAMPLE_GAME);
    expect(r1.status).toBe(202);
    expect(r1.body.accepted).toHaveLength(1);
    expect(r1.body.accepted[0].created).toBe(true);

    const opp1 = await db.opponents.findOne({
      pulseId: SAMPLE_GAME.opponent.pulseId,
    });
    expect(opp1).not.toBeNull();
    expect(opp1.gameCount).toBe(1);
    expect(opp1.wins).toBe(1);
    expect(opp1.losses).toBe(0);
    // Whatever the sanitized opening key is, it should be exactly
    // one entry with value 1 — locking the format to a literal would
    // be fragile across sanitizer revisions.
    expect(Object.keys(opp1.openings || {})).toHaveLength(1);
    expect(Object.values(opp1.openings || {})[0]).toBe(1);

    // Second upload — same gameId, agent re-sync.
    const r2 = await postGame(SAMPLE_GAME);
    expect(r2.status).toBe(202);
    expect(r2.body.accepted).toHaveLength(1);
    expect(r2.body.accepted[0].created).toBe(false);

    const opp2 = await db.opponents.findOne({
      pulseId: SAMPLE_GAME.opponent.pulseId,
    });
    // The whole point of the fix: counters DID NOT move.
    expect(opp2.gameCount).toBe(1);
    expect(opp2.wins).toBe(1);
    expect(opp2.losses).toBe(0);
    // Same opening key, same value — i.e. the $inc was NOT fired.
    expect(Object.keys(opp2.openings || {})).toHaveLength(1);
    expect(Object.values(opp2.openings || {})[0]).toBe(1);
    // games row count: also still 1 (dedupes on gameId).
    expect(await db.games.countDocuments({ gameId: SAMPLE_GAME.gameId })).toBe(1);
  });

  test.each([false, true])("a team reparse moves one game from teammate to rival, keeping notes and history (prior encounters %s)", async (hasHistory) => {
    const oldId = SAMPLE_GAME.opponent.pulseId;
    const rivalId = "2-S2-1-918273";
    const rival = { pulseId: rivalId, toonHandle: rivalId, displayName: "Rival", race: "Zerg" };
    const legacy = {
      ...SAMPLE_GAME, playerCount: 4, matchFormat: "team",
      opponent: { ...SAMPLE_GAME.opponent, strategy: "Teammate strategy", mmrSource: "replay" },
      oppPulseId: oldId, oppMmr: 4500, oppRace: "Protoss", opp_strategy: "Teammate strategy",
      macroBreakdown: {
        player_stats: { me: { pid: 1 }, opponent: { pid: 2 } },
        stats_events: [{ time: 15, food_used: 14 }], opp_stats_events: [{ time: 15, food_used: 22 }],
        unit_timeline: [{ time: 15, my: { Probe: 14 }, opp: { Probe: 22 } }],
        raw: { sq: 70, opp_supply_block_windows: [] }, opp_production_buildings: [{ name: "Nexus" }],
      },
    };
    if (hasHistory) {
      await postGame({ ...SAMPLE_GAME, gameId: "prior-ally", date: "2026-05-01T11:00:00Z", result: "Defeat" });
      await postGame({ ...SAMPLE_GAME, gameId: "prior-rival", date: "2026-05-02T11:00:00Z", opponent: rival, result: "Defeat" });
    }
    const token = await insertDeviceToken(db, userId);
    const desktop = payload => request(app).post("/v1/games").set("authorization", "Bearer " + token).send(payload);
    expect((await desktop(legacy)).body.accepted[0].created).toBe(true);
    const { gameId } = legacy;
    const note = { userId, pulseId: oldId, text: "My teammate note" };
    await db.opponentNotes.insertOne(note);
    await db.games.updateOne({ userId, gameId }, { $set: {
      "opponent.mmrLookupAttempted": true, "opponent.leagueLookupAttempted": true,
      _customOpponentStrategySlug: "old-slug",
      buildIntent: { notes: "Keep my check-in", opponent: {
        status: "confirmed", applied: true, build: { name: "Declared" },
        notes: "My opponent note", detected: { name: "Teammate strategy", slug: "old-slug" },
      } },
    } });
    const corrected = {
      ...SAMPLE_GAME, gameId, playerCount: 4, matchFormat: "team",
      playerBuildOrders: [
        { pid: 1, teamId: 1, name: "Me", race: "Protoss", side: "me" },
        { pid: 2, teamId: 1, name: "Deroke", race: "Protoss", side: "other", buildLog: legacy.oppBuildLog },
        { pid: 3, teamId: 2, name: "Rival", race: "Zerg", side: "opp" },
        { pid: 4, teamId: 2, name: "Partner", race: "Terran", side: "other" },
      ],
      oppBuildLog: ["[0:20] Overlord"],
      opponent: { ...rival, ...(hasHistory ? {} : { mmrSource: "unavailable" }) },
      ...(hasHistory ? {} : { macroBreakdown: {
        player_stats: { me: { pid: 1 }, opponent: { pid: 3 } },
        opp_stats_events: [{ time: 15, food_used: 13 }],
      } }),
    };
    // A normal desktop retry cannot replace an existing parse. The user's
    // Recompute request admits one new analysis of this specific game.
    await desktop(corrected).expect(202);
    expect((await db.games.findOne({ userId, gameId })).opponent.pulseId).toBe(oldId);
    await request(app).post("/v1/games/" + encodeURIComponent(gameId) + "/macro-breakdown")
      .set("authorization", "Bearer test-token").expect(202);
    expect(emit).toHaveBeenCalledWith("macro:recompute_request", { gameIds: [gameId] });
    let revision;
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await desktop(corrected);
      expect(response.body.accepted).toMatchObject([{ gameId, created: false }]);
      const row = await db.games.findOne({ userId, gameId });
      if (attempt === 0) revision = row._customBuildRevision;
      else expect(row._customBuildRevision).toBe(revision);
      expect(row.opponent).toMatchObject(rival);
      for (const key of ["pulseCharacterId", "mmr", "leagueId", "opening", "mmrLookupAttempted", "leagueLookupAttempted"]) {
        expect(row.opponent).not.toHaveProperty(key);
      }
      for (const key of ["oppMmr", "oppPulseId", "oppRace", "opp_strategy"]) expect(row).not.toHaveProperty(key);
      expect(row._customOpponentStrategySlug).not.toBe("old-slug");
      expect(row.buildIntent).toMatchObject({ notes: "Keep my check-in", opponent: { notes: "My opponent note", build: { name: "Declared" } } });
      expect(row.buildIntent.opponent.detected?.name).not.toBe("Teammate strategy");
      const details = await db.gameDetails.findOne({ userId, gameId });
      expect(details.macroBreakdown).toEqual(hasHistory ? {
        player_stats: { me: { pid: 1 } }, stats_events: legacy.macroBreakdown.stats_events,
        raw: { sq: 70 }, unit_timeline: [{ time: 15, my: { Probe: 14 } }],
      } : corrected.macroBreakdown);
      expect(await db.opponentNotes.findOne({ userId, pulseId: oldId })).toEqual(note);
      const old = await db.opponents.findOne({ userId, pulseId: oldId });
      if (hasHistory) {
        expect(old).toMatchObject({ gameCount: 1, wins: 0, losses: 1, lastSeen: new Date("2026-05-01T11:00:00Z") });
        expect(Object.values(old.openings)).toEqual([1]);
      } else expect(old).toBeNull();
      expect(await db.opponents.findOne({ userId, pulseId: rivalId })).toMatchObject({
        gameCount: hasHistory ? 2 : 1, wins: 1, losses: hasHistory ? 1 : 0, openings: {},
      });
    }
    expect(await db.games.countDocuments({ userId, gameId })).toBe(1);
  });

  test("re-upload still refreshes mutable metadata (mmr, lastSeen)", async () => {
    await postGame(SAMPLE_GAME);
    const stored = await db.games.findOne({ gameId: SAMPLE_GAME.gameId });
    const details = await db.gameDetails.findOne({ gameId: SAMPLE_GAME.gameId });
    const before = await db.opponents.findOne({
      pulseId: SAMPLE_GAME.opponent.pulseId,
    });

    // Same game, but the opponent's MMR has shifted between
    // encounters — the agent picks up the new value when it
    // re-uploads. ``refreshMetadata`` must take effect even though
    // ``recordGame`` is skipped.
    const updated = {
      ...SAMPLE_GAME,
      result: "Defeat",
      buildLog: ["[0:17] Gateway"],
      opponent: { ...SAMPLE_GAME.opponent, mmr: 4600, leagueId: 5 },
    };
    await postGame(updated);

    const after = await db.opponents.findOne({
      pulseId: SAMPLE_GAME.opponent.pulseId,
    });
    expect(after.mmr).toBe(4600);
    expect(after.leagueId).toBe(5);
    expect(await db.games.findOne({ gameId: SAMPLE_GAME.gameId })).toEqual(stored);
    expect(await db.gameDetails.findOne({ gameId: SAMPLE_GAME.gameId })).toEqual(details);
    // Counters still untouched.
    expect(after.gameCount).toBe(before.gameCount);
    expect(after.wins).toBe(before.wins);
  });

  test("a second DISTINCT game vs the same opponent does increment counters", async () => {
    await postGame(SAMPLE_GAME);
    // Different gameId (different date/duration), same opponent.
    const second = {
      ...SAMPLE_GAME,
      gameId: "2026-05-07T13:00:00|Deroke|Celestial Enclave LE|901",
      date: "2026-05-07T13:00:00.000Z",
      durationSec: 901,
      result: "Defeat",
    };
    await postGame(second);

    const opp = await db.opponents.findOne({
      pulseId: SAMPLE_GAME.opponent.pulseId,
    });
    expect(opp.gameCount).toBe(2);
    expect(opp.wins).toBe(1);
    expect(opp.losses).toBe(1);
  });
});
