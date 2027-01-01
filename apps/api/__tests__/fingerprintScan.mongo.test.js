"use strict";

const { MongoMemoryServer } = require("mongodb-memory-server");
const { connect } = require("../src/db/connect");
const { CommunityFingerprints } = require("../src/services/communityFingerprints");
const { raceVariants } = require("../src/services/opponentIdentityMatcher");
const { orderedFingerprintRows } = require("../src/services/fingerprintScan");

const races = raceVariants("P");
const ids = Array.from({ length: 64 }, (_, i) => "1-S2-1-" + (98 + i));
const cap = 512 * 1024;
/** @type {MongoMemoryServer} */ let mongo;
/** @type {import("../src/db/connect").DbContext} */ let db;
/** @type {CommunityFingerprints} */ let community;

/** A few long histories span all five race spellings and multiple batches.
 * The unprojected game is deliberately wider than either observation.
 * @param {string} id @param {number} i @param {boolean} player */
function game(id, i, player) {
  const signature = { version: 3, windowSec: 600, controlGroups: {
    activeSeconds: 600, events: 120, slots: [{ slot: i % 5, set: 4, add: 2, recall: 110 }],
  }, actions: { activeSeconds: 600, events: 1200, pace: { source: "sc2", apm: 130 + i } } };
  const race = races[i % races.length];
  return {
    userId: "owner", gameId: [id, i, player].join("-"), date: new Date(Date.UTC(2026, 5, 1, 0, i, Number(player))),
    playerCount: 2, matchFormat: "1v1", spatial: { pad: "x".repeat(8192) },
    ...(player ? { myRace: race, myToonHandle: id, myDisplayName: "Player",
      myPlaySignature: signature, opponent: { race: "Terran" } }
      : { myRace: "Zerg", opponent: { race, pulseId: id, displayName: "Player", playSignature: signature } }),
  };
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { args: [
    "--setParameter", "internalQueryMaxBlockingSortMemoryUsageBytes=" + cap,
    "--setParameter", "allowDiskUseByDefault=false",
  ] } });
  db = await connect({ uri: mongo.getUri(), dbName: "fingerprint_order", awaitBackgroundIndexes: true });
  community = new CommunityFingerprints(db, () => false);
  await db.games.insertMany(ids.flatMap((id, n) => Array.from({ length: n < 2 ? 50 : 1 }, (_, i) =>
    [game(id, i, true), game(id, i, false)]).flat()));
});

afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  await db?.close();
  await mongo?.stop();
});

test.each([0, 1, 2, 64])("both seat scans preserve the index order without a blocking sort (target count %i)", async count => {
  const targets = count ? ids.slice(0, count).reverse() : undefined;
  const find = jest.spyOn(db.games, "find");
  const rows = await community.streamFingerprints(races, targets, undefined, true);
  const stamps = await community.sourceStamps(races, targets);
  expect(rows.map(row => row.pulseId)).toEqual([...(targets || ids)].sort());
  for (const row of rows) {
    expect(row.games).toBe(ids.indexOf(row.pulseId) < 2 ? 100 : 2);
    expect(row.stamp).toBe(stamps.get(row.pulseId));
  }
  const queries = find.mock.calls.slice();
  find.mockRestore();
  expect(queries).toHaveLength(4);
  for (const [match, options] of queries) {
    expect(options).not.toHaveProperty("allowDiskUse");
    const explain = await db.games.find(match, options).explain("executionStats");
    const plan = JSON.stringify(explain.queryPlanner.winningPlan);
    expect(plan).toContain('"stage":"IXSCAN"');
    expect(plan).not.toContain('"stage":"SORT"');
    expect(explain.executionStats.nReturned).toBe(rows.reduce((sum, row) => sum + row.games / 2, 0));
  }
});

test("the full catalog and an incremental rebuild choose the same evidence for mixed race spellings", async () => {
  const targets = ids.slice(0, 2);
  const census = await community.entries(races);
  const update = await community.streamFingerprints(races, targets, undefined, true);
  for (const row of update) {
    const stored = census.find(entry => entry.pulseId === row.pulseId);
    expect(stored?.stamp).toBe(row.stamp);
    expect(stored?.revision).toBe(row.revision);
    expect(stored?.fingerprint).toEqual(row.fingerprint);
    expect(stored?.recent).toEqual(row.recent);
    const single = await community.streamFingerprints(races, [row.pulseId], undefined, true);
    expect(single).toEqual([row]);
  }
});

test("unchanged evidence and scores against the previous query on a history it can sort", async () => {
  const targets = [ids[0]];
  const updated = await community.streamFingerprints(races, targets, undefined, true);
  const original = db.games.find.bind(db.games);
  // Replay the former two-$in query for one player, where the old plan
  // stayed within the memory limit even with a long history on both sides.
  const find = jest.spyOn(db.games, "find").mockImplementation((match = {}, options = {}) => {
    const { $or: branches, ...common } = match;
    const self = branches?.[0].myRace !== undefined;
    const id = self ? "myToonHandle" : "opponent.pulseId";
    const race = self ? "myRace" : "opponent.race";
    return original({ ...common, [race]: { $in: races }, [id]: { $in: targets } },
      { ...options, sort: { [id]: 1 } });
  });
  const before = await community.streamFingerprints(races, targets, undefined, true);
  expect(find).toHaveBeenCalledTimes(2);
  expect(updated).toEqual(before);
});

test("a rejected first sort can merge small ordered reads with identical scores, stamps and full histories", async () => {
  const targets = ids.slice(0, 3);
  const expected = await community.streamFingerprints(races, targets, undefined, true);
  const stamps = await community.sourceStamps(races);
  const original = db.games.find.bind(db.games);
  const find = jest.spyOn(db.games, "find").mockImplementation((match = {}, options = {}) => {
    if (match.$or) throw new Error("Sort exceeded memory limit of 33554432 bytes");
    return original(match, options);
  });
  const aliases = [...races].reverse().concat(races[0]);
  const merged = await community.streamFingerprints(aliases, targets.reverse(), undefined, true);
  expect(merged).toEqual(expected);
  expect(await community.sourceStamps(aliases)).toEqual(stamps);
  expect(find).toHaveBeenCalledTimes(4 * (1 + races.length));
  for (const [match, options] of find.mock.calls) {
    if (match?.$or) continue;
    const explain = await original(match, options).explain("queryPlanner");
    expect(JSON.stringify(explain.queryPlanner.winningPlan)).not.toContain('"stage":"SORT"');
  }
});

test("a failed database read is never treated as a planner fallback", async () => {
  const failure = new Error("read timeout");
  const find = jest.spyOn(db.games, "find").mockImplementation(() => { throw failure; });
  await expect(community.sourceStamps(races)).rejects.toBe(failure);
  expect(find).toHaveBeenCalledTimes(1);
});

test("an interrupted cursor cannot replay its already consumed observations", async () => {
  const failure = new Error("Sort exceeded memory limit");
  const find = jest.fn(() => (async function* () { yield { toon: ids[0] }; throw failure; })());
  const rows = orderedFingerprintRows(/** @type {any} */ ({ find }),
    { id: "myToonHandle", race: "myRace" }, { myRace: { $in: races }, myToonHandle: { $in: ids } },
    { projection: { toon: "$myToonHandle" }, hint: "games_fingerprint_player", batchSize: 32, maxTimeMS: 1000 });
  expect((await rows.next()).value).toEqual({ toon: ids[0] });
  await expect(rows.next()).rejects.toBe(failure);
  expect(find).toHaveBeenCalledTimes(1);
});
