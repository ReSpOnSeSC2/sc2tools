// @ts-nocheck
"use strict";

/**
 * PulseDirectoryService — the global, cross-user SC2Pulse cache.
 *
 * Pins the sharing contract:
 *   * a resolution / MMR pull written by one path is readable by any
 *     other (no userId scoping);
 *   * fresh entries are served, stale ones (past TTL) are not;
 *   * negative resolutions are never served as positive hits;
 *   * write-through is keyed on the toon handle so resolution + MMR
 *     collapse onto a single row.
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { PulseDirectoryService, __internal: { OWN_ID_MS } } = require("../src/services/pulseDirectory");

describe("PulseDirectoryService", () => {
  let mongo;
  let db;
  let now;
  let directory;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    db = await connect({ uri: mongo.getUri(), dbName: "pulse_dir_test" });
  });

  afterAll(async () => {
    if (db) await db.close();
    if (mongo) await mongo.stop();
  });

  beforeEach(async () => {
    await db.pulseAccounts.deleteMany({});
    now = 1_700_000_000_000;
    directory = new PulseDirectoryService(db, { now: () => now });
  });

  const TOON = "1-S2-1-267727";

  test("recordResolution then getFreshResolution returns the id", async () => {
    const wrote = await directory.recordResolution({
      toonHandle: TOON,
      pulseCharacterId: "267727",
      displayName: "ReSpOnSe",
      region: "NA",
    });
    expect(wrote).toBe(true);
    expect(await directory.getFreshResolution(TOON)).toBe("267727");

    const row = await db.pulseAccounts.findOne({ toonHandle: TOON });
    expect(row.pulseCharacterId).toBe("267727");
    expect(row.displayNameSample).toBe("ReSpOnSe");
    expect(row.region).toBe("NA");
    expect(row._schemaVersion).toBe(1);
  });

  test("getFreshResolution misses once the resolution TTL elapses", async () => {
    await directory.recordResolution({
      toonHandle: TOON,
      pulseCharacterId: "267727",
    });
    expect(await directory.getFreshResolution(TOON)).toBe("267727");
    // Advance just past the 24h positive TTL.
    now += 24 * 60 * 60 * 1000 + 1;
    expect(await directory.getFreshResolution(TOON)).toBeNull();
  });

  test("getFreshResolution returns null for an unknown toon", async () => {
    expect(await directory.getFreshResolution("9-S2-9-9")).toBeNull();
  });

  test("recordResolution ignores empty ids (no false positive)", async () => {
    expect(
      await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "" }),
    ).toBe(false);
    expect(await directory.getFreshResolution(TOON)).toBeNull();
  });

  test("recordMmr then getFreshMmr round-trips collapsed MMR + races", async () => {
    const races = [
      { race: "Protoss", mmr: 5200, games: 120, league: "Diamond", region: "NA" },
      { race: "Zerg", mmr: 4800, games: 30, league: "Diamond", region: "NA" },
    ];
    const wrote = await directory.recordMmr({
      toonHandle: TOON,
      pulseCharacterId: "267727",
      mmr: 5200,
      region: "NA",
      races,
    });
    expect(wrote).toBe(true);

    const byToon = await directory.getFreshMmr({ toonHandle: TOON, pulseCharacterId: "267727" });
    expect(byToon.mmr).toBe(5200);
    expect(byToon.region).toBe("NA");
    expect(byToon.races).toHaveLength(2);

    // Lookup by character id resolves the same row via the sparse index.
    const byId = await directory.getFreshMmr({ pulseCharacterId: "267727" });
    expect(byId.mmr).toBe(5200);
  });

  test("resolution + MMR collapse onto one row keyed by toon", async () => {
    await directory.recordResolution({
      toonHandle: TOON,
      pulseCharacterId: "267727",
    });
    await directory.recordMmr({ toonHandle: TOON, mmr: 5000, region: "EU" });
    const count = await db.pulseAccounts.countDocuments({ toonHandle: TOON });
    expect(count).toBe(1);
    const row = await db.pulseAccounts.findOne({ toonHandle: TOON });
    expect(row.pulseCharacterId).toBe("267727");
    expect(row.mmr).toBe(5000);
  });

  test("a handle that resolves to another character loses the ratings kept for the old one", async () => {
    await directory.recordMmr({
      toonHandle: TOON, pulseCharacterId: "111", mmr: 5600, region: "NA", leagueId: 6,
      races: [{ race: "Zerg", mmr: 5600, games: 9, league: "Grandmaster", region: "NA" }],
    });
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "640001" });
    expect(await directory.getFreshMmr({ toonHandle: TOON })).toBeNull();
    expect(await directory.getFreshResolution(TOON)).toBe("640001");
    const row = await db.pulseAccounts.findOne({ toonHandle: TOON });
    for (const field of ["mmr", "mmrFetchedAt", "leagueId", "races", "racesFetchedAt"]) expect(row).not.toHaveProperty(field);

    // The same character again keeps them, and they are given by handle alone.
    await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "640001", mmr: 3400, region: "NA" });
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "640001" });
    expect((await directory.getFreshMmr({ toonHandle: TOON })).mmr).toBe(3400);
  });

  test("a rating asked for under another id than the handle's is not kept", async () => {
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "640001" });
    expect(await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "111", mmr: 5600, region: "NA" })).toBe(false);
    expect(await directory.getFreshMmr({ toonHandle: TOON })).toBeNull();
    expect(await directory.getFreshResolution(TOON)).toBe("640001");

    // A barcode's own id is checked every day. So it counts for a month, and not just while it need not be looked up.
    now += OWN_ID_MS - 1;
    expect(await directory.getFreshResolution(TOON)).toBeNull();
    expect(await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "111", mmr: 5600, region: "NA" })).toBe(false);
    now += 1;
    expect(await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "111", mmr: 5600, region: "NA" })).toBe(true);
  });

  test("a handle's rating is not given for another character than its own", async () => {
    await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "640001", mmr: 3400, region: "NA" });
    expect(await directory.getFreshMmr({ toonHandle: TOON, pulseCharacterId: "111" })).toBeNull();
    expect((await directory.getFreshMmr({ toonHandle: TOON, pulseCharacterId: "640001" })).mmr).toBe(3400);
    // A rating kept before the character was known is the handle's own.
    await db.pulseAccounts.updateOne({ toonHandle: TOON }, { $unset: { pulseCharacterId: "" } });
    expect((await directory.getFreshMmr({ toonHandle: TOON, pulseCharacterId: "111" })).mmr).toBe(3400);
  });

  test("by handle alone, a rating is given only for a character SC2Pulse itself gave the handle", async () => {
    const byHandle = async () => (await directory.getFreshMmr({ toonHandle: TOON }))?.mmr;
    const keep = () => directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "640001", mmr: 3400, region: "NA" });
    // The id came with somebody's upload: it can be another player's.
    await keep();
    expect(await byHandle()).toBeUndefined();
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "640001" });
    expect(await byHandle()).toBe(3400);
    for (const [wait, mmr] of [[OWN_ID_MS - 1, 3400], [1, undefined]]) {
      now += wait;
      await keep();
      expect(await byHandle()).toBe(mmr);
    }
  });

  const RACES = [{ race: "Zerg", mmr: 5600, games: 9, league: "Grandmaster", region: "NA" }];

  test.each([
    ["a rating takes the race table of the old id away", { races: RACES }, { mmr: 3400, region: "NA" }, ["races", "racesFetchedAt"]],
    ["a race table takes the rating of the old id away", { mmr: 5600, region: "NA", leagueId: 6 }, { races: [{ ...RACES[0], mmr: 3400 }] }, ["mmr", "mmrFetchedAt", "leagueId"]],
  ])("under another id, %s", async (_label, old, next, gone) => {
    await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "111", ...old });
    await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "640001", ...next });
    const row = await db.pulseAccounts.findOne({ toonHandle: TOON });
    expect(row.pulseCharacterId).toBe("640001");
    for (const field of gone) expect(row).not.toHaveProperty(field);
  });

  test.each([
    ["an id from the time of the name search", "111", { $unset: { resolvedPulseId: "" } }],
    ["an id that the release before this one wrote over SC2Pulse's", "640001", { $set: { pulseCharacterId: "111" } }],
  ])("%s is nobody's word: it is not served, and keeps no rating out", async (_what, resolvedId, olderWrite) => {
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: resolvedId });
    await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: resolvedId, mmr: 5600, region: "NA" });
    await db.pulseAccounts.updateOne({ toonHandle: TOON }, olderWrite);
    expect(await directory.getFreshResolution(TOON)).toBeNull();
    expect(await directory.getFreshMmr({ toonHandle: TOON })).toBeNull();
    expect(await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "640001", mmr: 3400, region: "NA" })).toBe(true);
    expect((await directory.getFreshMmr({ toonHandle: TOON, pulseCharacterId: "640001" })).mmr).toBe(3400);
    // SC2Pulse's own word makes it count again.
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "640001" });
    expect(await directory.getFreshResolution(TOON)).toBe("640001");
    expect((await directory.getFreshMmr({ toonHandle: TOON })).mmr).toBe(3400);
  });

  test("a rating for another id than the handle's is refused without a write", async () => {
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "9010" });
    const write = jest.spyOn(db.pulseAccounts, "updateOne");
    expect(await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "9006", mmr: 3500 })).toBe(false);
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
  });

  test("it is refused also when the first look at the row fails", async () => {
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "9010" });
    const look = jest.spyOn(db.pulseAccounts, "findOne").mockRejectedValueOnce(new Error("connection lost"));
    expect(await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "9006", mmr: 3500 })).toBe(false);
    look.mockRestore();
    expect(await directory.getFreshResolution(TOON)).toBe("9010");
  });

  test("SC2Pulse can give the handle another id, and the rating of the old one goes", async () => {
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "9006" });
    await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "9006", mmr: 5600 });
    expect(await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "9010" })).toBe(true);
    expect(await directory.getFreshResolution(TOON)).toBe("9010");
    expect(await directory.getFreshMmr({ toonHandle: TOON })).toBeNull();
  });

  test("a rating asked for by handle alone is the handle's own, and stays when SC2Pulse gives the id", async () => {
    await directory.recordMmr({ toonHandle: TOON, mmr: 3900 });
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "9010" });
    expect(await directory.getFreshResolution(TOON)).toBe("9010");
    expect(await directory.getFreshMmr({ toonHandle: TOON, pulseCharacterId: "9010" })).toMatchObject({ mmr: 3900 });
  });

  describe("two requests for one handle at the same moment end as if one had come after the other:", () => {
    const OWN = { toonHandle: TOON, pulseCharacterId: "9010" };
    const OTHER = { toonHandle: TOON, pulseCharacterId: "9006" };
    const races = (mmr) => [{ race: "Zerg", mmr, games: 9, league: null, region: null }];
    const REQUESTS = {
      "SC2Pulse's word on the id": (store) => store.recordResolution(OWN),
      "SC2Pulse's word that nobody has the handle": (store) => store.forgetResolution(TOON),
      "a rating for that id": (store) => store.recordMmr({ ...OWN, mmr: 3900, leagueId: 4 }),
      "a race table for that id": (store) => store.recordMmr({ ...OWN, races: races(3900) }),
      "a rating for the handle alone": (store) => store.recordMmr({ toonHandle: TOON, mmr: 3950 }),
      "a rating for another id": (store) => store.recordMmr({ ...OTHER, mmr: 3500, leagueId: 3, races: races(3500) }),
    };
    const names = Object.keys(REQUESTS);

    /** A store that runs `meanwhile` to its end just before its database call number `n`. */
    function interrupted(n, meanwhile) {
      let calls = 0;
      const col = new Proxy(db.pulseAccounts, {
        get: (target, key) => async (...args) => {
          calls += 1;
          if (calls === n) await meanwhile();
          return target[key](...args);
        },
      });
      return new PulseDirectoryService({ pulseAccounts: col }, { now: () => now });
    }

    /** What the row holds after the steps, from nothing, and what each of them answered. */
    async function outcome(before, steps) {
      await db.pulseAccounts.deleteMany({});
      for (const name of before) await REQUESTS[name](directory);
      const answers = {};
      for (const [who, step] of Object.entries(steps)) answers[who] = await step(answers);
      return { row: await db.pulseAccounts.findOne({ toonHandle: TOON }, { projection: { _id: 0 } }), ...answers };
    }

    test.each(names.flatMap((first) => names.map((second) => [second, first])))("%s, during %s", async (second, first) => {
      const a = () => REQUESTS[first](directory), b = () => REQUESTS[second](directory);
      for (const before of [[], ...names.map((name) => [name]), ["a rating for that id", "SC2Pulse's word on the id"]]) {
        const allowed = [await outcome(before, { a, b }), await outcome(before, { b, a })];
        for (let n = 1, ran = true; ran; n += 1) {
          ran = false;
          const overlapping = (answers) => REQUESTS[first](interrupted(n, async () => { ran = true; answers.b = await b(); }));
          const got = await outcome(before, { a: overlapping });
          if (ran) expect(allowed).toContainEqual(got);
        }
      }
    });
  });

  test("forgetResolution drops the id and its ratings, and nothing else", async () => {
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "640001", displayName: "Nimbus", region: "NA" });
    await directory.recordMmr({ toonHandle: TOON, pulseCharacterId: "640001", mmr: 3400 });
    await directory.forgetResolution(TOON);
    expect(await directory.getFreshResolution(TOON)).toBeNull();
    expect(await directory.getFreshMmr({ toonHandle: TOON })).toBeNull();
    expect(await db.pulseAccounts.findOne({ toonHandle: TOON })).toMatchObject({ displayNameSample: "Nimbus", region: "NA" });
  });

  test("getFreshMmr misses once the MMR TTL elapses", async () => {
    await directory.recordMmr({ toonHandle: TOON, mmr: 5000 });
    expect((await directory.getFreshMmr({ toonHandle: TOON })).mmr).toBe(5000);
    now += 60 * 60 * 1000 + 1; // past the 1h MMR TTL
    expect(await directory.getFreshMmr({ toonHandle: TOON })).toBeNull();
  });

  test("refreshing the race table preserves current MMR instead of promoting its top race", async () => {
    await directory.recordMmr({ toonHandle: TOON, mmr: 4800, region: "NA" });
    now += 1000;
    await directory.recordMmr({
      toonHandle: TOON,
      races: [{ race: "Protoss", mmr: 5800, games: 50, region: "NA" }],
    });

    const row = await directory.getFreshMmr({ toonHandle: TOON });
    expect(row.mmr).toBe(4800);
    expect(row.races[0].mmr).toBe(5800);
    const stored = await db.pulseAccounts.findOne({ toonHandle: TOON });
    expect(stored.mmrFetchedAt.getTime()).toBe(now - 1000);
    expect(stored.racesFetchedAt.getTime()).toBe(now);
  });

  test("a race-table refresh cannot make expired current MMR fresh again", async () => {
    await directory.recordMmr({ toonHandle: TOON, mmr: 5800, leagueId: 5 });
    now += 60 * 60 * 1000 + 1;
    await directory.recordMmr({
      toonHandle: TOON,
      races: [{ race: "Zerg", mmr: 4800, games: 50 }],
    });

    const row = await directory.getFreshMmr({ toonHandle: TOON });
    expect(row.mmr).toBeNull();
    expect(row.leagueId).toBeNull();
    expect(row.races).toHaveLength(1);
  });

  test("a current-MMR refresh cannot make an expired race table fresh again", async () => {
    await directory.recordMmr({
      toonHandle: TOON,
      races: [{ race: "Protoss", mmr: 5800, games: 50 }],
    });
    now += 60 * 60 * 1000 + 1;
    await directory.recordMmr({ toonHandle: TOON, mmr: 4800 });

    const row = await directory.getFreshMmr({ toonHandle: TOON });
    expect(row.mmr).toBe(4800);
    expect(row.races).toEqual([]);
  });

  test("legacy scalar values cannot be reused until a current-team lookup refreshes them", async () => {
    await db.pulseAccounts.insertOne({
      toonHandle: TOON,
      mmr: 5800,
      mmrFetchedAt: new Date(now),
      races: [{ race: "Protoss", mmr: 5800, games: 50 }],
    });
    expect(await directory.getFreshMmr({ toonHandle: TOON })).toBeNull();

    await directory.recordMmr({
      toonHandle: TOON,
      races: [{ race: "Zerg", mmr: 4800, games: 20 }],
    });
    expect((await directory.getFreshMmr({ toonHandle: TOON })).mmr).toBeNull();

    await directory.recordMmr({ toonHandle: TOON, mmr: 4800 });
    expect((await directory.getFreshMmr({ toonHandle: TOON })).mmr).toBe(4800);
  });

  test("recordMmr drops malformed race rows and rejects empty payloads", async () => {
    const wrote = await directory.recordMmr({
      toonHandle: TOON,
      races: [
        { race: "Protoss", mmr: 5200, games: 5 },
        { race: "", mmr: 4000 }, // no race
        { race: "Zerg", mmr: 0 }, // non-positive mmr
        { race: "Terran", mmr: "nan" }, // non-numeric
      ],
    });
    expect(wrote).toBe(true);
    const row = await directory.getFreshMmr({ toonHandle: TOON });
    expect(row.races).toHaveLength(1);
    expect(row.races[0].race).toBe("Protoss");

    // Nothing worth caching → no write.
    expect(await directory.recordMmr({ toonHandle: "2-S2-1-1", races: [] })).toBe(
      false,
    );
  });

  test("stats counts total / resolved / mmrCached", async () => {
    await directory.recordResolution({ toonHandle: TOON, pulseCharacterId: "1" });
    await directory.recordMmr({ toonHandle: TOON, mmr: 5000 });
    await directory.recordMmr({ toonHandle: "2-S2-1-2", mmr: 4000 }); // mmr only
    const stats = await directory.stats();
    expect(stats.total).toBe(2);
    expect(stats.resolved).toBe(1);
    expect(stats.mmrCached).toBe(2);
  });
});
