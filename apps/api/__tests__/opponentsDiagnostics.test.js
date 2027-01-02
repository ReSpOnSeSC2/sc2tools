// @ts-nocheck
"use strict";

/**
 * OpponentsService — admin identity / MMR diagnostics + single-opponent
 * retry.
 *
 * ``diagnoseIdentity`` turns the stored identity/MMR state of one
 * opponent into a human-readable explanation of why the Pulse ID shows
 * "TOON" or the MMR shows "—". It's read-only and makes no SC2Pulse
 * calls — everything is inferred from fields already persisted at
 * ingest / backfill time, which is why the admin debug panel needs no
 * agent update.
 *
 * ``retryPulseResolution`` forces a fresh resolve + MMR refetch for one
 * opponent (bypassing the cron throttle windows), back-stamping games
 * that lack an in-replay MMR.
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { OpponentsService } = require("../src/services/opponents");

describe("OpponentsService.diagnoseIdentity", () => {
  let mongo;
  let db;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    db = await connect({ uri: mongo.getUri(), dbName: "opp_diag_test" });
  });

  afterAll(async () => {
    if (db) await db.close();
    if (mongo) await mongo.stop();
  });

  beforeEach(async () => {
    await db.opponents.deleteMany({});
    await db.games.deleteMany({});
  });

  test("returns null for an unknown opponent", async () => {
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1));
    expect(await opponents.diagnoseIdentity("u1", "nope")).toBeNull();
  });

  test("resolved id + MMR present → ok findings", async () => {
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1));
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-1",
      toonHandle: "1-S2-1-1",
      pulseCharacterId: "452727",
      displayNameSample: "ReSpOnSe",
      region: "NA",
      mmr: 4500,
      mmrFetchedAt: new Date("2026-05-20T00:00:00Z"),
      gameCount: 3,
    });
    const d = await opponents.diagnoseIdentity("u1", "1-S2-1-1");
    expect(d.pulseIdStatus).toBe("resolved");
    expect(d.mmrStatus).toBe("present");
    expect(d.pulseCharacterId).toBe("452727");
    expect(d.findings.some((f) => f.code === "pulse_id_resolved")).toBe(true);
    expect(d.findings.some((f) => f.code === "mmr_present")).toBe(true);
  });

  test("toon-only barcode, attempted, no MMR → explains both gaps", async () => {
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1));
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-2",
      toonHandle: "1-S2-1-2",
      displayNameSample: "IIIIIIIII",
      region: "NA",
      pulseResolveAttemptedAt: new Date("2026-05-20T00:00:00Z"),
      gameCount: 5,
    });
    const d = await opponents.diagnoseIdentity("u1", "1-S2-1-2");
    expect(d.pulseIdStatus).toBe("unresolved");
    expect(d.mmrStatus).toBe("missing");
    const codes = d.findings.map((f) => f.code);
    expect(codes).toContain("pulse_id_unresolved");
    expect(codes).toContain("pulse_resolve_attempted");
    expect(codes).toContain("pulse_resolve_barcode");
    // What was done and what it can mean, without claiming more than is known.
    const said = (code) => d.findings.find((finding) => finding.code === code);
    expect(said("pulse_resolve_attempted")).toMatchObject({ severity: "info",
      message: expect.stringMatching(/gave no character.*may have no ranked record.*may have been unreachable/) });
    expect(said("pulse_resolve_barcode")).toMatchObject({ severity: "info",
      message: expect.stringMatching(/only ever looked up by the exact handle, never by name/) });
    // No id was ever resolved and no fetch stamped → "not fetched yet".
    expect(codes).toContain("mmr_pulse_not_fetched");
  });

  test.each([["tried", { pulseResolveAttemptedAt: new Date() }], ["never tried", {}]])("a handle without a ladder (%s) has nothing to look up or to retry", async (_label, row) => {
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1));
    await db.opponents.insertOne({ userId: "u1", pulseId: "98-S2-1-2", toonHandle: "98-S2-1-2", displayNameSample: "IIIIIIIII", ...row });
    const { findings } = await opponents.diagnoseIdentity("u1", "98-S2-1-2");
    const resolving = findings.filter(({ code }) => code.startsWith("pulse_resolve_")).map(({ code }) => code);
    expect(resolving).toEqual(["pulse_resolve_no_ladder", "pulse_resolve_barcode"]);
  });

  test.each([
    ["a barcode can be looked up by it", "IIIIIIIIIIII", "2-S2-1-4", "unresolved"],
    ["a readable name too", "Nimbus", "2-S2-1-4", "unresolved"],
    ["a key that is no handle says nothing", "IIIIIIIIIIII", "994428", "none"],
  ])("an old row without a handle beside its key: %s", async (_label, displayNameSample, pulseId, pulseIdStatus) => {
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1));
    await db.opponents.insertOne({ userId: "u1", pulseId, displayNameSample });
    const d = await opponents.diagnoseIdentity("u1", pulseId);
    expect(d).toMatchObject({ pulseIdStatus, toonHandle: pulseIdStatus === "none" ? null : pulseId });
    const codes = d.findings.map((f) => f.code);
    for (const code of ["pulse_id_none", "mmr_no_id"]) expect(codes.includes(code)).toBe(pulseIdStatus === "none");
  });

  test.each([
    ["its key", {}, /backfill cron passes over a row this old.*"Retry" looks it up now, and so does the next game/, /passes over a row this old; use "Retry"/],
    ["its own field", { toonHandle: "2-S2-1-4" }, /backfill cron hasn't reached this opponent/, /tried on the next backfill, or use "Retry"/],
  ])("a row that has its handle in %s is told what will look it up", async (_where, row, resolving, rating) => {
    await db.opponents.insertOne({ userId: "u1", pulseId: "2-S2-1-4", displayNameSample: "IIIIIIIIIIII", ...row });
    const { findings } = await new OpponentsService(db, Buffer.alloc(32, 1)).diagnoseIdentity("u1", "2-S2-1-4");
    const message = (code) => findings.find((finding) => finding.code === code)?.message;
    expect(message("pulse_resolve_not_attempted")).toMatch(resolving);
    expect(message("mmr_pulse_not_fetched")).toMatch(rating);
  });

  test("counts in-replay MMR games and reports pulse-empty when fetched but blank", async () => {
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1));
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-3",
      toonHandle: "1-S2-1-3",
      pulseCharacterId: "999",
      displayNameSample: "Truth",
      // A fetch happened (timestamp set) but no mmr landed.
      mmrFetchedAt: new Date("2026-05-20T00:00:00Z"),
      gameCount: 2,
    });
    await db.games.insertMany([
      {
        userId: "u1",
        gameId: "g1",
        date: new Date(),
        opponent: { pulseId: "1-S2-1-3", mmr: 4100 },
      },
      {
        userId: "u1",
        gameId: "g2",
        date: new Date(),
        opponent: { pulseId: "1-S2-1-3" },
      },
    ]);
    const d = await opponents.diagnoseIdentity("u1", "1-S2-1-3");
    expect(d.inReplayMmrCount).toBe(1);
    expect(d.findings.map((f) => f.code)).toContain("mmr_pulse_empty");
  });
});

describe("OpponentsService.retryPulseResolution", () => {
  let mongo;
  let db;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    db = await connect({ uri: mongo.getUri(), dbName: "opp_retry_test" });
  });

  afterAll(async () => {
    if (db) await db.close();
    if (mongo) await mongo.stop();
  });

  beforeEach(async () => {
    await db.opponents.deleteMany({});
    await db.games.deleteMany({});
  });

  test("returns null for an unknown opponent", async () => {
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1));
    expect(await opponents.retryPulseResolution("u1", "nope")).toBeNull();
  });

  test("resolves an id and fetches row MMR without back-stamping game MMR", async () => {
    const pulseResolver = {
      resolve: jest.fn(async () => "452727"),
    };
    const pulseMmr = {
      getCurrentMmr: jest.fn(async () => ({ mmr: 4800, region: "NA" })),
      getCurrentMmrForAny: jest.fn(async () => ({ mmr: 4800, region: "NA" })),
      getCurrentMmrByToon: jest.fn(async () => null),
    };
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1), {
      pulseResolver,
      pulseMmr,
    });
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-4",
      toonHandle: "1-S2-1-4",
      displayNameSample: "Koht",
      gameCount: 2,
    });
    await db.games.insertMany([
      { userId: "u1", gameId: "g1", opponent: { pulseId: "1-S2-1-4" } },
      {
        userId: "u1",
        gameId: "g2",
        opponent: { pulseId: "1-S2-1-4", mmr: 4000 },
      },
    ]);

    const res = await opponents.retryPulseResolution("u1", "1-S2-1-4");
    expect(res.resolvedPulseCharacterId).toBe(true);
    expect(res.pulseCharacterId).toBe("452727");
    expect(res.mmr).toBe(4800);
    // Stable identity metadata is repaired on both games; neither replay MMR
    // is filled or overwritten by this current-rating lookup.
    expect(res.gamesRestamped).toBe(2);

    const row = await db.opponents.findOne({ userId: "u1", pulseId: "1-S2-1-4" });
    expect(row.pulseCharacterId).toBe("452727");
    expect(row.mmr).toBe(4800);
    expect(row.pulseResolveAttemptedAt).toBeInstanceOf(Date);

    const g1 = await db.games.findOne({ userId: "u1", gameId: "g1" });
    const g2 = await db.games.findOne({ userId: "u1", gameId: "g2" });
    expect(g1.opponent.mmr).toBeUndefined(); // enrichment job owns this write
    expect(g1.opponent.pulseCharacterId).toBe("452727");
    expect(g1.opponent.region).toBe("NA");
    expect(g2.opponent.mmr).toBe(4000); // in-replay value preserved
    expect(g2.opponent.pulseCharacterId).toBe("452727");
    expect(g2.opponent.region).toBe("NA");
  });

  test("already-resolved id only refetches MMR (no resolver call)", async () => {
    const pulseResolver = { resolve: jest.fn(async () => "should-not-run") };
    const pulseMmr = {
      getCurrentMmr: jest.fn(async () => ({ mmr: 5100, region: "EU" })),
      getCurrentMmrForAny: jest.fn(async () => ({ mmr: 5100, region: "EU" })),
      getCurrentMmrByToon: jest.fn(async () => null),
    };
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1), {
      pulseResolver,
      pulseMmr,
    });
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "2-S2-1-5",
      toonHandle: "2-S2-1-5",
      pulseCharacterId: "777",
      displayNameSample: "EON",
      gameCount: 1,
    });

    const res = await opponents.retryPulseResolution("u1", "2-S2-1-5");
    expect(pulseResolver.resolve).not.toHaveBeenCalled();
    expect(res.resolvedPulseCharacterId).toBe(false);
    expect(res.pulseCharacterId).toBe("777");
    expect(res.mmr).toBe(5100);
    expect(res.region).toBe("EU");
  });

  test("falls back to toon-handle MMR when no id can be resolved", async () => {
    const pulseResolver = { resolve: jest.fn(async () => null) };
    const pulseMmr = {
      getCurrentMmr: jest.fn(async () => null),
      getCurrentMmrForAny: jest.fn(async () => null),
      getCurrentMmrByToon: jest.fn(async () => ({ mmr: 4300, region: "NA" })),
    };
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1), {
      pulseResolver,
      pulseMmr,
    });
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-6",
      toonHandle: "1-S2-1-6",
      displayNameSample: "nickname",
      gameCount: 1,
    });

    const res = await opponents.retryPulseResolution("u1", "1-S2-1-6");
    expect(res.resolvedPulseCharacterId).toBe(false);
    expect(res.pulseCharacterId).toBeNull();
    expect(pulseMmr.getCurrentMmrByToon).toHaveBeenCalledWith("1-S2-1-6", expect.objectContaining({ throwOnError: true }));
    expect(res.mmr).toBe(4300);
  });

  test.each([["a barcode", "IIIIIIIIIIII"], ["a readable name", "Nimbus"]])("an old row without a handle beside its key is looked up by the key (%s)", async (_who, displayNameSample) => {
    const key = "2-S2-1-4", confirm = async () => new Map([[key, { id: "777", revealedName: "" }]]);
    // Without the region every region's season is asked, and one that fails costs the answer.
    const pulseMmr = { getCurrentMmr: jest.fn(async () => { throw new Error("another region failed"); }), getCurrentMmrForAny: jest.fn(async () => ({ mmr: 4300, region: "EU" })) };
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1), { pulseResolver: { confirm, resolve: async ({ toonHandle }) => (toonHandle === key ? "777" : null) }, pulseMmr });
    for (const row of [{}, { pulseCharacterId: "777" }]) {
      await db.opponents.deleteMany({});
      await db.opponents.insertOne({ userId: "u1", pulseId: key, displayNameSample, ...row });
      expect(await opponents.retryPulseResolution("u1", key)).toMatchObject({ pulseCharacterId: "777", mmr: 4300, region: "EU", isUnavailable: false });
      expect(pulseMmr.getCurrentMmrForAny).toHaveBeenLastCalledWith(["777"], { preferredRegion: "EU", throwOnError: true });
    }
  });

  const OLD = { mmr: 5600, mmrFetchedAt: new Date("2026-12-01") }, NEW = { mmr: 5650, mmrFetchedAt: new Date("2026-12-02") };
  const NONE = { mmr: null, mmrFetchedAt: null }, KEY = "2-S2-1-4";
  afterEach(() => jest.restoreAllMocks());

  /** Retry on a barcode while SC2Pulse has no rating. ``meanwhile`` is stored while SC2Pulse is asked, ``next`` right after Retry wrote.
   * Without an ``answer`` the id comes from another user's lookup. */
  async function retried({ row, answer, meanwhile = {}, next = {} }) {
    const write = db.opponents.updateOne.bind(db.opponents);
    const store = (fields) => write({ userId: "u1" }, { $set: { toonHandle: KEY, ...fields } });
    const confirm = async () => { await store(meanwhile); return new Map(answer && [[KEY, answer]]); };
    await db.opponents.insertOne({ userId: "u1", pulseId: KEY, toonHandle: KEY, displayNameSample: "IIIIIIIIIIII", ...row });
    jest.spyOn(db.opponents, "updateOne").mockImplementationOnce(async (...args) => {
      const result = await write(...args);
      await store(next);
      return result;
    });
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1), { pulseResolver: { confirm, resolve: async () => "777" }, pulseMmr: { getCurrentMmrForAny: async () => null } });
    await opponents.retryPulseResolution("u1", KEY);
    return db.opponents.findOne({ userId: "u1" });
  }

  test.each([
    ["the one that came with another id goes", "888", {}, NONE],
    ["one that another request fetched for the right id meanwhile stays", "888", { pulseCharacterId: "777", ...NEW }, NEW],
    ["one that was fetched for a third id meanwhile goes", "888", { pulseCharacterId: "999", ...NEW }, NONE],
    ["one that an upload fetched meanwhile for another id goes", "777", { pulseCharacterId: "888", ...NEW }, NONE],
    ["one that an upload fetched meanwhile for this id stays", "777", NEW, NEW],
    ["one that was fetched meanwhile for the handle alone stays", "777", { pulseCharacterId: "", ...NEW }, NEW],
    ["the one that was fetched for the handle alone stays when the row never had an id", null, {}, OLD],
    ["the one that was there stays", "777", {}, OLD],
    ["a replay's that an upload brought with another id stays", "777", { pulseCharacterId: "888", mmr: 4100, mmrFetchedAt: null }, { mmr: 4100, mmrFetchedAt: null }],
    ["one that is stored as soon as the row has this id again stays", "777", { pulseCharacterId: "888", ...OLD }, NEW, NEW],
  ])("when SC2Pulse has no rating: %s", async (_what, id, meanwhile, expected, next = {}) => {
    const row = await retried({ row: { pulseCharacterId: id, ...OLD }, answer: { id: "777", revealedName: "" }, meanwhile, next });
    expect(row).toMatchObject({ pulseCharacterId: "777", ...expected });
  });

  test("one that was fetched for another id meanwhile goes also when Retry has its id from another user's lookup", async () => {
    const row = await retried({ row: {}, answer: null, meanwhile: { pulseCharacterId: "888", ...NEW } });
    expect(row).toMatchObject({ pulseCharacterId: "777", ...NONE });
  });

  test("nothing goes while SC2Pulse does not say whose the handle is", async () => {
    const row = await retried({ row: { pulseCharacterId: "888", ...OLD }, answer: null });
    expect(row).toMatchObject({ pulseCharacterId: "888", ...OLD });
  });

  test.each([
    ["the row had", { pulseCharacterId: "888", ...OLD }, {}],
    ["an upload stored meanwhile", {}, { pulseCharacterId: "888", ...NEW }],
  ])("when SC2Pulse has nobody with the handle, the id that %s goes with its rating", async (_what, row, meanwhile) => {
    expect(await retried({ row, answer: { id: null, revealedName: "" }, meanwhile })).toMatchObject({ pulseCharacterId: "", ...NONE });
  });

  test("a row that never had a rating gets no field for one, and a name with a dollar sign stays a name", async () => {
    const row = await retried({ row: { pulseCharacterId: "888" }, answer: { id: "777", revealedName: "$tormvale" } });
    expect(row).toMatchObject({ pulseCharacterId: "777", confirmedPulseIds: ["777"], revealedName: "$tormvale", region: "EU" });
    expect(Object.keys(row).filter((field) => field.startsWith("mmr"))).toEqual([]);
  });
});

describe("OpponentsService.getPulseRaceBreakdown", () => {
  let mongo;
  let db;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    db = await connect({ uri: mongo.getUri(), dbName: "opp_races_test" });
  });

  afterAll(async () => {
    if (db) await db.close();
    if (mongo) await mongo.stop();
  });

  beforeEach(async () => {
    await db.opponents.deleteMany({});
    await db.games.deleteMany({});
  });

  test("returns null for an unknown opponent", async () => {
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1), {
      pulseMmr: { getRaceBreakdown: jest.fn() },
    });
    expect(await opponents.getPulseRaceBreakdown("u1", "nope")).toBeNull();
  });

  test("returns per-race rows + top-race headline", async () => {
    const pulseMmr = {
      getRaceBreakdown: jest.fn(async () => [
        { race: "Protoss", mmr: 5584, games: 7387, league: "Master", region: "NA" },
        { race: "Zerg", mmr: 5081, games: 1163, league: "Master", region: "NA" },
        { race: "Terran", mmr: 4667, games: 509, league: "Diamond", region: "NA" },
      ]),
    };
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1), { pulseMmr });
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-77",
      pulseCharacterId: "107665",
      toonHandle: "1-S2-1-77",
      gameCount: 12,
    });

    const out = await opponents.getPulseRaceBreakdown("u1", "1-S2-1-77");
    expect(out.resolved).toBe(true);
    expect(out.races).toHaveLength(3);
    expect(out.topRace).toBe("Protoss");
    expect(out.topMmr).toBe(5584);
    // The id list prefers the resolved character id, and the region
    // hint is derived from the toon handle ("1-..." → NA) so the
    // breakdown queries only that region's current season.
    expect(pulseMmr.getRaceBreakdown).toHaveBeenCalledWith(
      expect.arrayContaining(["107665"]),
      { preferredRegion: "NA" },
    );
  });

  test("degrades to resolved:false when SC2Pulse returns nothing", async () => {
    const pulseMmr = { getRaceBreakdown: jest.fn(async () => []) };
    const opponents = new OpponentsService(db, Buffer.alloc(32, 1), { pulseMmr });
    await db.opponents.insertOne({
      userId: "u1",
      pulseId: "1-S2-1-88",
      toonHandle: "1-S2-1-88",
    });
    const out = await opponents.getPulseRaceBreakdown("u1", "1-S2-1-88");
    expect(out.resolved).toBe(false);
    expect(out.races).toEqual([]);
    expect(out.topRace).toBeNull();
  });
});
