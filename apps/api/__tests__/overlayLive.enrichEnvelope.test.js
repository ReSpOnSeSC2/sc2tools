// @ts-nocheck
"use strict";

/**
 * Coverage for ``OverlayLiveService.enrichEnvelope`` and its companion
 * cache helpers (``clearEnrichmentCache`` /
 * ``invalidateEnrichmentForOpponent``). Split out of the main
 * ``overlayLive.test.js`` to keep that file under the project's
 * 800-line ceiling.
 *
 * What this covers:
 *   - Merging ``streamerHistory`` onto the agent's pre-game envelope
 *     before the broker fans it out.
 *   - The (userId, oppName, oppRace, myRace) cache so the 1 Hz envelope
 *     cadence doesn't re-hit Mongo.
 *   - Per-user isolation, throw-tolerance, and the targeted invalidate
 *     hook the games-ingest path uses to flush stale entries after a
 *     fresh upload.
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { OverlayLiveService } = require("../src/services/overlayLive");

describe("services/overlayLive.enrichEnvelope (cached merge)", () => {
  let mongo;
  let db;
  let svc;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    db = await connect({
      uri: mongo.getUri(),
      dbName: "sc2tools_test_overlay_enrich",
    });
    svc = new OverlayLiveService(db);
  });

  afterEach(async () => {
    await db.games.deleteMany({});
    await db.opponents.deleteMany({});
    await db.opponentNotes.deleteMany({});
    svc.clearEnrichmentCache();
  });

  afterAll(async () => {
    if (db) await db.close();
    if (mongo) await mongo.stop();
  });

  function envelope(extra = {}) {
    return {
      type: "liveGameState",
      phase: "match_loading",
      capturedAt: 1,
      gameKey: "k",
      players: [
        { name: "ReSpOnSe", type: "user", race: "Protoss", result: "Undecided" },
        { name: "Future", type: "user", race: "Terran", result: "Undecided" },
      ],
      user: { name: "ReSpOnSe" },
      opponent: { name: "Future", race: "Terran" },
      ...extra,
    };
  }

  test("a barcode without a toon cannot inherit a Pulse guess or a same-name account's history", async () => {
    const name = "IIIIIIIIII";
    const pulseId = "1-S2-1-10";
    await db.opponents.insertOne({
      userId: "u1", displayNameSample: name, pulseId, pulseCharacterId: "777",
      race: "Protoss", mmr: 6560, wins: 5, losses: 1, gameCount: 6, revealedName: "Other",
    });
    await db.opponentNotes.insertOne({ userId: "u1", pulseId, notes: "Other account" });
    await db.games.insertOne({
      userId: "u1", gameId: "prior", result: "Victory", myRace: "Protoss", date: new Date(),
      opponent: { displayName: name, race: "Protoss", pulseId, pulseCharacterId: "777" },
    });
    const guessed = { mmr: 6560, pulse_character_id: 777, confidence: 1 };
    const opponent = { name, race: "Protoss", mmr: 5200, profile: guessed };
    const out = await svc.enrichEnvelope("u1", envelope({ opponent }));
    expect(out.opponent).toEqual({ name, race: "Protoss", mmr: 5200 });
    expect(out.streamerHistory.opponentIdentityMatched).toBe(false);
    expect(out.streamerHistory.recentBuilds.theirs).toBeNull();
    for (const key of ["oppMmr", "opponentNotes", "privateNotes", "oppPulseId", "oppRevealedName", "headToHead", "recentGames"]) {
      expect(out.streamerHistory).not.toHaveProperty(key);
    }
    const later = await svc.enrichEnvelope("u1", envelope({ opponent: { name, race: "Protoss", profile: guessed } }));
    expect(later.opponent.mmr).toBeUndefined();
    expect(later.streamerHistory.oppMmr).toBeUndefined();
  });

  test("same-server barcode toons stay separate in concurrent lookups and cached ticks", async () => {
    const name = "IlIlIlIl";
    const toons = ["1-S2-1-100", "1-S2-1-200"];
    const ratings = [6560, 5200];
    await db.opponents.insertMany(toons.map((pulseId, i) => ({
      userId: "u1", displayNameSample: name, pulseId, pulseCharacterId: String(777 + i),
      race: "Protoss", mmr: ratings[i], wins: i, gameCount: 1,
    })));
    const resolve = (toonHandle) => svc.enrichEnvelope("u1", envelope({
      opponent: { name, race: "Protoss", toonHandle, profile: { pulse_character_id: 777, mmr: 6560 } },
    }));
    const first = await Promise.all(toons.map(resolve));
    const cached = await Promise.all(toons.map(resolve));
    for (const rows of [first, cached]) {
      rows.forEach((row, i) => {
        expect(row.streamerHistory).toMatchObject({
          opponentIdentityMatched: true, opponentPulseId: toons[i], oppPulseId: toons[i], oppMmr: ratings[i],
          headToHead: { wins: i, losses: 0 },
        });
      });
    }
    const different = await resolve("1-S2-1-300");
    expect(different.streamerHistory.oppMmr).toBeUndefined();
    expect(different.streamerHistory.headToHead).toEqual({ wins: 0, losses: 0 });
    svc.invalidateEnrichmentForOpponent("u1", name);
    expect(svc._enrichmentCache.size).toBe(0);
  });

  test("a stored fallback MMR requires a matching identity and compatible race", async () => {
    const pulseId = "1-S2-1-123";
    await db.opponents.insertOne({
      userId: "u1", displayNameSample: "Future", pulseId, pulseCharacterId: "777", race: "Zerg", mmr: 6560,
    });
    const byName = await svc.buildFromOpponentName("u1", "Future", "Zerg");
    const offRace = await svc.buildFromOpponentName("u1", "Future", "Protoss", 777);
    const otherToon = await svc.buildFromOpponentName("u1", "Future", "Zerg", 777, "Protoss", "1-S2-1-999");
    for (const row of [byName, offRace, otherToon]) expect(row.oppMmr).toBeUndefined();
    const matched = await svc.buildFromOpponentName("u1", "Future", "Z", 777);
    expect(matched.oppMmr).toBe(6560);
    // A cron refresh can replace the row's MMR with a different race's
    // latest Pulse team without changing the row's last replay race.
    await db.opponents.updateOne({ pulseId }, { $set: { displayNameSample: "IIIIIIII", mmrFetchedAt: new Date() } });
    const unverified = await svc.buildFromOpponentName("u1", "IIIIIIII", "Zerg", null, "Protoss", pulseId);
    expect(unverified.oppMmr).toBeUndefined();
  });

  test("merges streamerHistory into the envelope when the cloud has history", async () => {
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-future-toon",
      displayNameSample: "Future",
      displayNameHash: "hash",
      race: "Terran",
      gameCount: 4,
      wins: 1,
      losses: 3,
      lastSeen: new Date(),
      openings: { "Banshee Rush": 4 },
    });
    const env = envelope();
    const out = await svc.enrichEnvelope("u1", env);
    expect(out).not.toBe(env);
    expect(out.streamerHistory).toBeTruthy();
    expect(out.streamerHistory.headToHead).toEqual({ wins: 1, losses: 3 });
    expect(out.streamerHistory.matchup).toBe("PvT");
    // Original envelope fields are preserved.
    expect(out.opponent).toEqual(env.opponent);
    expect(out.user).toEqual(env.user);
    expect(out.gameKey).toBe("k");
  });

  test("returns the original envelope unchanged when there's no opponent name", async () => {
    const env = envelope({ opponent: undefined });
    const out = await svc.enrichEnvelope("u1", env);
    expect(out).toBe(env);
  });

  test("a guessed Pulse id cannot pin a namesake's 0-1 record over four rematches", async () => {
    const local = { userId: "u1", pulseId: "2-S2-1-123", pulseCharacterId: "123",
      displayNameSample: "Future", race: "Terran", wins: 0, losses: 1, gameCount: 1 };
    await db.opponents.insertMany([
      { ...local, pulseId: "1-S2-1-456", pulseCharacterId: "456" },
      local,
    ]);
    const opponent = { displayName: "Future", race: "Terran", pulseId: local.pulseId };
    await db.games.insertMany(["Victory", "Defeat", "Loss", "Win"].map((result, i) => ({
      userId: "u1", gameId: "game-" + i, date: new Date(Date.now() - i * 1000), result,
      myRace: "Protoss", opponent: { ...opponent, ...(i === 0 ? { race: "Protoss" } : {}) },
    })));
    const lookup = confidence => svc.enrichEnvelope("u1", envelope({ opponent: {
      name: "Future", race: "Terran", profile: { pulse_character_id: 456, confidence, region: "EU" },
    } }));
    const exact = await lookup(1);
    expect(exact.streamerHistory.headToHead).toEqual({ wins: 0, losses: 1 });
    const { streamerHistory: history } = await lookup(0.4);
    expect(history.opponentIdentityMatched).toBe(false);
    expect(history.opponentPulseId).toBeUndefined();
    expect(history.opponentNotesWritable).toBe(false);
    expect(history.headToHead).toEqual({ wins: 2, losses: 2 });
    expect(history.rival.headToHead).toEqual(history.headToHead);
    expect(history.recentGames).toHaveLength(3);
  });

  test("a rematch refreshes the resolved profile even if its loading tick only had a name", async () => {
    const opponent = { displayName: "Future", race: "Terran", pulseId: "2-S2-1-123", pulseCharacterId: "123" };
    const profile = { pulse_character_id: 123, confidence: 1, region: "EU" };
    const match = gameKey => envelope({ gameKey, opponent: { name: "Future", race: "Terran", profile } });
    await db.opponents.insertOne({ userId: "u1", ...opponent, displayNameSample: "Future", wins: 0, losses: 1, gameCount: 1 });
    const game = { userId: "u1", gameId: "first", date: new Date(), result: "Defeat", myRace: "Protoss", opponent };
    await db.games.insertOne({ ...game });
    const before = await svc.enrichEnvelope("u1", match("second"));
    expect(before.streamerHistory.headToHead).toEqual({ wins: 0, losses: 1 });
    const rematch = { ...game, gameId: "second", result: "Victory" };
    await db.games.insertOne(rematch);
    await svc.enrichEnvelope("u1", envelope({ gameKey: "third" }));
    const after = await svc.enrichEnvelope("u1", match("third"));
    expect(after.streamerHistory.headToHead).toEqual({ wins: 1, losses: 1 });
    expect((await svc.buildFromGame("u1", rematch)).headToHead).toEqual(after.streamerHistory.headToHead);
  });

  test("prefers authoritative user.race over a conflicting raw player row", async () => {
    const out = await svc.enrichEnvelope("u1", envelope({
      user: { name: "ReSpOnSe", race: "Zerg" },
    }));
    expect(out.streamerHistory.matchup).toBe("ZvT");
  });

  test("uses direct user.race on a playerless late/synthetic envelope", async () => {
    const spy = jest.spyOn(svc, "buildFromOpponentName");
    const out = await svc.enrichEnvelope("u1", envelope({
      players: undefined,
      user: { name: "ReSpOnSe", race: "pRoT" },
    }));
    expect(out.streamerHistory.matchup).toBe("PvT");
    expect(spy).toHaveBeenCalledWith(
      "u1",
      "Future",
      "Terran",
      null,
      "Protoss",
      null,
      { map: "" },
    );
    spy.mockRestore();
  });

  test("rejects an invalid direct race and falls back to players", async () => {
    const out = await svc.enrichEnvelope("u1", envelope({
      user: { name: "ReSpOnSe", race: "Robot" },
    }));
    expect(out.streamerHistory.matchup).toBe("PvT");
  });

  test("attaches a 0-0 headToHead under streamerHistory when the opponent is unknown", async () => {
    // No opponents row inserted — ``buildFromOpponentName`` now stamps
    // ``headToHead: { wins: 0, losses: 0 }`` as the "confirmed first
    // meeting" signal so the renderer + voice readout can distinguish
    // this from "enrichment hasn't run yet" (in which case
    // ``streamerHistory`` would be absent entirely). The matchup
    // label is also surfaced because it's useful pre-game.
    const env = envelope();
    const out = await svc.enrichEnvelope("u1", env);
    expect(out.streamerHistory).toBeTruthy();
    expect(out.streamerHistory.matchup).toBe("PvT");
    expect(out.streamerHistory.headToHead).toEqual({ wins: 0, losses: 0 });
  });

  test("caches per (userId, oppName, oppRace, myRace) so a 1 Hz envelope cadence is cheap", async () => {
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-future-toon",
      displayNameSample: "Future",
      displayNameHash: "hash",
      race: "Terran",
      gameCount: 4,
      wins: 1,
      losses: 3,
      lastSeen: new Date(),
      openings: { Macro: 4 },
    });
    const spy = jest.spyOn(svc, "buildFromOpponentName");
    const a = await svc.enrichEnvelope("u1", envelope());
    expect(spy).toHaveBeenCalledTimes(1);
    const b = await svc.enrichEnvelope("u1", envelope({ capturedAt: 2 }));
    // Same gameKey (cache key matches lastEnrichedGameKey for this
    // userId), same (userId, oppName, oppRace, myRace) — cache hit, no
    // new aggregation call.
    expect(spy).toHaveBeenCalledTimes(1);
    // Both envelopes carry the same streamerHistory block.
    expect(b.streamerHistory.headToHead).toEqual(a.streamerHistory.headToHead);
    spy.mockRestore();
  });

  test("coalesces 1 Hz ticks while the first history lookup is still running", async () => {
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    const spy = jest
      .spyOn(svc, "buildFromOpponentName")
      .mockImplementation(() => pending);

    const first = svc.enrichEnvelope("u1", envelope({ gameKey: "slow-game" }));
    await Promise.resolve();
    const second = svc.enrichEnvelope("u1", envelope({
      gameKey: "slow-game",
      capturedAt: 2,
    }));
    const third = svc.enrichEnvelope("u1", envelope({
      gameKey: "slow-game",
      capturedAt: 3,
    }));

    await Promise.resolve();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(svc._enrichmentCoordinator.capacitySnapshot()).toEqual(
      expect.objectContaining({ active: 1, flights: 1, queued: 0 }),
    );
    finish({ headToHead: { wins: 3, losses: 2 }, matchup: "PvT" });
    const rows = await Promise.all([first, second, third]);
    expect(rows.map((row) => row.streamerHistory.headToHead)).toEqual([
      { wins: 3, losses: 2 },
      { wins: 3, losses: 2 },
      { wins: 3, losses: 2 },
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  test("bypasses the cache for the FIRST envelope of every new gameKey (anti-stale guard)", async () => {
    // The 2026-05-11 incident: a new match's loading-screen envelope
    // arrived BEFORE the previous match's post-game ingest had a
    // chance to call ``invalidateEnrichmentForOpponent``. The cache
    // returned stale H2H (2 wins / 0 losses from before the prior
    // games were counted), the voice spoke it, and only later
    // envelopes saw fresh data — which the visual card then rendered.
    //
    // Fix: every first envelope of a new ``gameKey`` skips the cache
    // and queries Mongo directly, even when a stale entry exists.
    // Subsequent ticks of the same gameKey still use the cache.
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-future-toon",
      displayNameSample: "Future",
      displayNameHash: "hash",
      race: "Terran",
      gameCount: 4,
      wins: 1,
      losses: 3,
      lastSeen: new Date(),
      openings: { Macro: 4 },
    });
    const spy = jest.spyOn(svc, "buildFromOpponentName");
    // Game 1 — fresh cache, one DB hit.
    await svc.enrichEnvelope("u1", envelope({ gameKey: "game-1" }));
    expect(spy).toHaveBeenCalledTimes(1);
    // Same gameKey, second envelope tick — cache hit, NO new DB call.
    await svc.enrichEnvelope("u1", envelope({ gameKey: "game-1", capturedAt: 2 }));
    expect(spy).toHaveBeenCalledTimes(1);
    // New gameKey (next match) — MUST hit the DB even though the cache
    // still has a valid entry for the (userId, opp) pair. This is the
    // anti-stale guarantee.
    await svc.enrichEnvelope("u1", envelope({ gameKey: "game-2" }));
    expect(spy).toHaveBeenCalledTimes(2);
    // Same new gameKey, second tick — cache hit again.
    await svc.enrichEnvelope("u1", envelope({ gameKey: "game-2", capturedAt: 3 }));
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  test("returns the fresh row after a mid-cache opponents-row update on gameKey change", async () => {
    // End-to-end of the bug: stale entry sits in the cache, the
    // opponents row gets updated (mimicking a game ingest that lost
    // the race to invalidate), and the next match's loading-screen
    // envelope arrives with a new gameKey. The new envelope MUST see
    // the fresh row data, not the stale cached value.
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-future-toon",
      displayNameSample: "Future",
      displayNameHash: "hash",
      race: "Terran",
      gameCount: 2,
      wins: 2,
      losses: 0,
      lastSeen: new Date(),
      openings: { Macro: 2 },
    });
    // Game 1 — caches 2W-0L.
    const a = await svc.enrichEnvelope("u1", envelope({ gameKey: "game-1" }));
    expect(a.streamerHistory.headToHead).toEqual({ wins: 2, losses: 0 });
    // Opponents row updates (real game ingest would have invalidated;
    // here we simulate the race where invalidate hasn't fired yet by
    // skipping it entirely).
    await db.opponents.updateOne(
      { userId: "u1", pulseId: "1-S2-1-future-toon" },
      { $set: { wins: 1, losses: 6, gameCount: 7 } },
    );
    // New match, new gameKey — cache STILL has the stale 2-0 entry,
    // but the bypass forces a fresh Mongo read.
    const b = await svc.enrichEnvelope("u1", envelope({ gameKey: "game-2" }));
    expect(b.streamerHistory.headToHead).toEqual({ wins: 1, losses: 6 });
  });

  test("does not cross userIds — alice's enrichment doesn't leak to bob", async () => {
    await db.opponents.insertOne({
      userId: "alice",
      pulseId: "1-S2-1-future-a",
      displayNameSample: "Future",
      displayNameHash: "ha",
      race: "Terran",
      gameCount: 5,
      wins: 5,
      losses: 0,
      lastSeen: new Date(),
      openings: { Macro: 5 },
    });
    await db.opponents.insertOne({
      userId: "bob",
      pulseId: "1-S2-1-future-b",
      displayNameSample: "Future",
      displayNameHash: "hb",
      race: "Terran",
      gameCount: 5,
      wins: 0,
      losses: 5,
      lastSeen: new Date(),
      openings: { Macro: 5 },
    });
    const aliceOut = await svc.enrichEnvelope("alice", envelope());
    const bobOut = await svc.enrichEnvelope("bob", envelope());
    expect(aliceOut.streamerHistory.headToHead).toEqual({ wins: 5, losses: 0 });
    expect(bobOut.streamerHistory.headToHead).toEqual({ wins: 0, losses: 5 });
  });

  test("returns the envelope unchanged when buildFromOpponentName throws", async () => {
    const orig = svc.buildFromOpponentName.bind(svc);
    svc.buildFromOpponentName = async () => {
      throw new Error("mongo blip");
    };
    try {
      const env = envelope();
      const out = await svc.enrichEnvelope("u1", env);
      // Cached as null on failure; envelope passes through unchanged.
      expect(out).toBe(env);
    } finally {
      svc.buildFromOpponentName = orig;
    }
  });

  test("invalidateEnrichmentForOpponent flushes every variant for that (user, opp) pair", async () => {
    // Seed the cache with a few entries — same opponent across two
    // matchups, plus an unrelated opponent that must NOT be flushed.
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-future-toon",
      displayNameSample: "Future",
      displayNameHash: "hf",
      race: "Terran",
      gameCount: 3,
      wins: 1,
      losses: 2,
      lastSeen: new Date(),
      openings: { Macro: 3 },
    });
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-other-toon",
      displayNameSample: "OtherPlayer",
      displayNameHash: "ho",
      race: "Zerg",
      gameCount: 5,
      wins: 5,
      losses: 0,
      lastSeen: new Date(),
      openings: { Macro: 5 },
    });
    // Prime cache: Future / Terran / Protoss
    await svc.enrichEnvelope("u1", envelope());
    // Prime cache: same opp, different myRace (different cache key)
    await svc.enrichEnvelope("u1", envelope({
      players: [
        { name: "ReSpOnSe", type: "user", race: "Zerg", result: "Undecided" },
        { name: "Future", type: "user", race: "Terran", result: "Undecided" },
      ],
    }));
    // Prime cache: unrelated opponent
    await svc.enrichEnvelope("u1", envelope({
      opponent: { name: "OtherPlayer", race: "Zerg" },
    }));
    expect(svc._enrichmentCache.size).toBe(3);

    svc.invalidateEnrichmentForOpponent("u1", "Future");

    // Both Future entries flushed; OtherPlayer remains.
    expect(svc._enrichmentCache.size).toBe(1);
    const remainingKeys = Array.from(svc._enrichmentCache.keys());
    expect(remainingKeys[0]).toContain("otherplayer");
  });

  test("invalidate is case-insensitive on the opponent name", async () => {
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-future-toon",
      displayNameSample: "Future",
      displayNameHash: "hash",
      race: "Terran",
      gameCount: 3,
      wins: 1,
      losses: 2,
      lastSeen: new Date(),
      openings: {},
    });
    await svc.enrichEnvelope("u1", envelope());
    expect(svc._enrichmentCache.size).toBe(1);
    // Uppercase invalidate matches the cache (which is keyed by the
    // lowercased name) — handles agents that report a different
    // capitalisation than the displayName stored in the opponents row.
    svc.invalidateEnrichmentForOpponent("u1", "FUTURE");
    expect(svc._enrichmentCache.size).toBe(0);
  });
});
