"use strict";

const { MongoMemoryServer } = require("mongodb-memory-server");
const { connect } = require("../src/db/connect");
const { OpponentIdentityMatcherService, raceVariants } = require("../src/services/opponentIdentityMatcher");
const { FingerprintCatalog } = require("../src/services/fingerprintCatalog");
const { markFingerprintChanges, markAllFingerprintRaces } = require("../src/services/fingerprintChanges");
const { REFRESH_MS, SINGLE_RACE_LIMIT, PackedProfile } = require("../src/services/fingerprintIndex");

const OWNER = "private-owner", TARGET = "1-S2-1-71001";
const A = "1-S2-1-71002", B = "2-S2-1-71003", C = "2-S2-1-71004";
const PROTOSS = raceVariants("P");
/** @type {MongoMemoryServer} */ let mongo;
/** @type {import("../src/db/connect").DbContext} */ let db;

// Two independent API instances can share MongoDB but never the hot index.
function instance() {
  const matcher = new OpponentIdentityMatcherService(db);
  const community = matcher.community;
  if (!community) throw new Error("community unavailable");
  const logger = { warn: jest.fn(), info: jest.fn() };
  const catalog = new FingerprintCatalog(db, community, logger);
  const rows = () => community.entries(PROTOSS);
  const sync = () => catalog.sync("P");
  const head = async () => {
    const published = await catalog.store.head("P");
    if (!published) throw new Error("expected published race");
    return published;
  };
  return { matcher, community, catalog, logger, rows, sync, head };
}

/** @param {string} id @param {number} [i] */
function game(id, i = 1) {
  return {
    date: new Date(Date.UTC(2026, 0, 1, 0, i)), gameId: "private-game-" + id + "-" + i,
    userId: id === TARGET ? OWNER : "private-contributor", matchFormat: "1v1", playerCount: 2,
    myRace: "Zerg", notes: "private-note",
    opponent: { race: "Protoss", pulseId: id, displayName: id === TARGET ? "lIlIllIl" : "NamedOpponent",
      playSignature: { version: 3, windowSec: 600,
        controlGroups: { activeSeconds: 600, events: 210,
          slots: [{ slot: 2, set: 9, add: 1, recall: 200, firstUseSec: 5, recallIntervals: [60, 50, 30, 25, 20, 14] }],
          membershipCoverage: { assignments: 10, decodedAssignments: 10, selectionErrors: 0 },
          unitAssignments: [{ slot: 2, assignments: 10, unitTypes: [{ name: "Nexus", count: 10 }],
            firstAssignment: { atSec: 5, action: "set", units: [{ name: "Nexus", count: 1 }] } }],
        },
        actions: { activeSeconds: 600, events: 1420, cameraMoves: 400, commands: 600, selectionChanges: 210,
          repeatCommands: 110, queuedCommands: 20, actionIntervals: [200, 150, 120, 110, 100, 129],
          cameraIntervals: [80, 75, 70, 30, 50, 94], pace: { apm: 176, source: "sc2", spm: 21 } },
      } },
  };
}

/** @param {string} id @param {number} i */
function uploader(id, i) {
  const row = game(id, i);
  return { ...row, myRace: "P", myDisplayName: "UploadName", myToonHandle: id,
    myPlaySignature: row.opponent.playSignature, opponent: { race: "Terran", pulseId: "3-S2-1-72000" } };
}

/** @param {import("../src/services/fingerprintIndex").Entry[]} rows */
const counts = rows => rows.map(row => [row.pulseId, row.games]);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "fingerprint_catalog_test", awaitBackgroundIndexes: true });
});
afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([db.games, db.opponents, db.communityReports, db.fingerprintProfiles,
    db.fingerprintChanges, db.db.collection("jobLocks")].map(collection => collection.deleteMany({})));
});
afterEach(() => { jest.restoreAllMocks(); });

test("a restart restores both seats with identical evidence, no replay scans and no saved names or verdicts", async () => {
  await db.games.insertMany([game(A), uploader(A, 2), uploader(B, 3), { ...game(C), excluded: true }]);
  const first = instance();
  await first.sync();
  const original = await first.rows();
  expect(counts(original)).toEqual([[A, 2], [B, 1]]);
  const head = await first.head();
  expect(Object.keys(head.profiles).sort()).toEqual([A, B]);
  expect(head.bytes).toBe(first.catalog.index.races.get("P")?.bytes);
  const records = await db.fingerprintProfiles.find({ data: { $exists: true } }, { promoteBuffers: true }).toArray();
  expect(records).toHaveLength(2);
  for (const record of records) {
    expect(Object.keys(record).sort()).toEqual(["_id", "_schemaVersion", "data"]);
    expect(Buffer.isBuffer(record.data)).toBe(true);
    expect(record.data.toString("latin1")).not.toMatch(/private-|NamedOpponent|UploadName/);
  }
  const second = instance();
  const stream = jest.spyOn(second.community, "streamFingerprints");
  const stamps = jest.spyOn(second.community, "sourceStamps");
  await second.sync();
  const restored = await second.rows();
  expect(await second.rows()).toBe(restored);
  expect(restored).not.toBe(original);
  expect(counts(restored)).toEqual(counts(original));
  for (const [i, row] of restored.entries()) {
    expect(row).toBeInstanceOf(PackedProfile);
    expect(row.fingerprint).toEqual(original[i].fingerprint);
    expect(row.recent).toEqual(original[i].recent);
    expect(row.stamp).toBe(original[i].stamp);
  }
  expect((await second.head()).version).toBe(head.version);
  expect(second.catalog.index.races.get("P")?.expires).toBe(head.verifiedAt + REFRESH_MS);
  expect(stream).not.toHaveBeenCalled();
  expect(stamps).not.toHaveBeenCalled();
});

test("queued uploads, exclusions and removals replace only changed profiles and preserve in-flight readers", async () => {
  const first = instance();
  const a = game(A), b = uploader(B, 1), c = game(C), extra = uploader(A, 2);
  await db.games.insertMany([a, b]);
  await first.sync();
  const before = await first.rows();
  const stream = jest.spyOn(first.community, "streamFingerprints");
  const stamps = jest.spyOn(first.community, "sourceStamps");
  await db.games.insertMany([extra, c]);
  await markFingerprintChanges(db, extra, c);
  await first.sync();
  const after = await first.rows();
  expect(counts(after)).toEqual([[A, 2], [B, 1], [C, 1]]);
  expect(after[1]).toBe(before[1]);
  expect(counts(before)).toEqual([[A, 1], [B, 1]]);
  expect(stream).toHaveBeenCalledTimes(1);
  expect(stream).toHaveBeenCalledWith(PROTOSS, [A, C], undefined, true);
  await db.games.updateOne({ gameId: b.gameId }, { $set: { excluded: true } });
  await db.games.deleteOne({ gameId: c.gameId });
  await markFingerprintChanges(db, b, c);
  await first.sync();
  expect(counts(await first.rows())).toEqual([[A, 2]]);
  expect(counts(await instance().rows())).toEqual([[A, 2]]);
  expect(await db.fingerprintChanges.countDocuments({ race: "P" })).toBe(0);
  expect(stamps).not.toHaveBeenCalled();
});

test("a queued change arriving mid-publication survives the previous token's acknowledgment", async () => {
  const api = instance();
  const row = game(A), second = game(A, 2);
  await db.games.insertOne(row);
  await markFingerprintChanges(db, row);
  await api.sync();
  const queue = () => db.fingerprintChanges.findOne({ _id: "P:" + A });
  const initial = await queue();
  expect(initial).toBeTruthy();
  const publish = api.catalog.store.publish.bind(api.catalog.store);
  jest.spyOn(api.catalog.store, "publish").mockImplementationOnce(async (...args) => {
    await db.games.insertOne(second);
    await markFingerprintChanges(db, second);
    return publish(...args);
  });
  await api.sync();
  const next = await queue();
  expect(next).toBeTruthy();
  expect(next.token).not.toBe(initial.token);
  expect(counts(await api.rows())).toEqual([[A, 1]]);
  await api.sync();
  expect(counts(await api.rows())).toEqual([[A, 2]]);
  expect(await queue()).toBeNull();
});

test("unchanged queued profiles are acknowledged without writing records or rotating the generation", async () => {
  const writer = instance(), reader = instance(), row = game(A);
  await db.games.insertOne(row);
  await writer.sync();
  const old = await writer.head(), hot = await reader.rows();
  const bulk = jest.spyOn(db.fingerprintProfiles, "bulkWrite");
  const patch = jest.spyOn(db.fingerprintProfiles, "updateOne");
  const replace = jest.spyOn(db.fingerprintProfiles, "replaceOne");
  await markFingerprintChanges(db, row, game(B));
  await writer.sync();
  await reader.sync();
  expect(await writer.head()).toEqual(old);
  expect(await reader.rows()).toBe(hot);
  expect(await db.fingerprintChanges.countDocuments({ race: "P" })).toBe(0);
  expect(bulk).not.toHaveBeenCalled();
  expect(patch).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(writer.logger.info).toHaveBeenLastCalledWith(expect.objectContaining({ publication: "unchanged" }),
    "fingerprint_catalog_ready");
});

test("an unchanged verification sweep advances freshness with a fenced metadata-only update", async () => {
  const api = instance();
  await db.games.insertOne(game(A));
  await api.sync();
  const old = await api.head(), hot = await api.rows();
  await db.fingerprintProfiles.updateOne({ _id: old._id }, { $set: { verifiedAt: Date.now() - 13 * 60_000 } });
  const patch = jest.spyOn(db.fingerprintProfiles, "updateOne");
  const replace = jest.spyOn(db.fingerprintProfiles, "replaceOne");
  await api.sync();
  const next = await api.head();
  expect(next.version).not.toBe(old.version);
  expect(next.verifiedAt).toBeGreaterThanOrEqual(old.verifiedAt);
  expect(next.profiles).toEqual(old.profiles);
  expect(await api.rows()).toBe(hot);
  expect(api.catalog.index.races.get("P")?.expires).toBe(next.verifiedAt + REFRESH_MS);
  expect(patch).toHaveBeenCalledTimes(1);
  expect(patch.mock.calls[0][0]).toEqual({ _id: old._id, version: old.version });
  expect(JSON.stringify(patch.mock.calls[0][1])).not.toContain(A);
  expect(replace).not.toHaveBeenCalled();
  expect(api.logger.info).toHaveBeenLastCalledWith(expect.objectContaining({ publication: "verified" }),
    "fingerprint_catalog_ready");
});

test("a mixed manifest patch sends only changed keys and keeps fp1 read order across instances", async () => {
  const api = instance();
  const keep = Array.from({ length: 50 }, (_, i) => game("1-S2-1-" + (80000 + i)));
  await db.games.insertMany([game(A), game(B), ...keep]);
  await api.sync();
  const previous = await api.head();
  const patch = jest.spyOn(db.fingerprintProfiles, "updateOne");
  const replace = jest.spyOn(db.fingerprintProfiles, "replaceOne");
  const additions = [game("3-S2-1-123"), game(C), game("1-S2-1-2")];
  const extra = game(A, 2);
  await db.games.insertMany([...additions, extra]);
  await db.games.deleteOne({ "opponent.pulseId": B });
  // Make the new keys arrive in a different order than lexical path sorting.
  await markFingerprintChanges(db, ...additions, game(B), extra);
  await db.fingerprintChanges.updateOne({ _id: "P:3-S2-1-123" }, { $set: { changedAt: new Date(0) } });
  await api.sync();
  expect(replace).not.toHaveBeenCalled();
  expect(patch).toHaveBeenCalledTimes(1);
  const [filter, update] = patch.mock.calls[0];
  expect(filter).toEqual({ _id: previous._id, version: previous.version });
  const sent = JSON.stringify(update);
  for (const id of [A, B, ...additions.map(g => g.opponent.pulseId)]) expect(sent).toContain(id);
  for (const row of keep) expect(sent).not.toContain(row.opponent.pulseId);
  expect(sent.length).toBeLessThan(JSON.stringify(previous).length / 4);
  const reader = instance();
  const rebuild = jest.spyOn(reader.community, "streamFingerprints");
  expect(counts(await reader.rows())).toEqual(counts(await api.rows()));
  expect(rebuild).not.toHaveBeenCalled();
  await expect(api.catalog.store.publish("P", previous, { ...previous.profiles, [C]: previous.profiles[A] },
    previous.verifiedAt)).rejects.toThrow("fingerprint_snapshot_superseded");
});

test("removing the last profile leaves a restorable empty generation and no orphaned record", async () => {
  const api = instance(), row = game(A);
  await db.games.insertOne(row);
  await api.sync();
  await db.games.deleteMany({});
  await markFingerprintChanges(db, row);
  await api.sync();
  expect(await api.head()).toMatchObject({ profiles: {}, bytes: 0 });
  expect(await db.fingerprintProfiles.countDocuments({ data: { $exists: true } })).toBe(0);
  const reader = instance();
  const rebuild = jest.spyOn(reader.community, "streamFingerprints");
  expect(await reader.rows()).toEqual([]);
  expect(rebuild).not.toHaveBeenCalled();
});

test("periodic verification detects missed updates, including a same-version signature replacement", async () => {
  const api = instance();
  await db.games.insertMany([game(A), game(B)]);
  await api.sync();
  const before = await api.head();
  await db.games.updateOne({ "opponent.pulseId": A }, { $set: { "opponent.playSignature.actions.pace.apm": 211 } });
  await db.games.deleteOne({ "opponent.pulseId": B });
  await db.games.insertOne(uploader(C, 5));
  await db.fingerprintProfiles.updateOne({ _id: before._id }, { $set: { verifiedAt: Date.now() - 13 * 60_000 } });
  const sweep = jest.spyOn(api.community, "sourceStamps");
  await api.sync();
  expect(sweep).toHaveBeenCalledTimes(1);
  const after = await api.rows();
  expect(counts(after)).toEqual([[A, 1], [C, 1]]);
  expect(after[0].fingerprint.paceSamples.sc2).toEqual([211]);
  expect((await api.head()).profiles[A][0]).not.toBe(before.profiles[A][0]);
});

test("an interrupted publication leaves the old generation intact and a sweep removes only its race's orphans", async () => {
  const api = instance();
  const terran = game(C);
  terran.opponent.race = "Terran";
  await db.games.insertMany([game(A), terran]);
  await api.catalog.sync("T");
  await api.sync();
  const before = await api.head(), hot = await api.rows();
  const row = game(B);
  await db.games.insertOne(row);
  await markFingerprintChanges(db, row);
  jest.spyOn(api.catalog.store, "publish").mockRejectedValueOnce(new Error("interrupted"));
  await expect(api.sync()).rejects.toThrow("interrupted");
  expect(await api.head()).toEqual(before);
  expect(await api.rows()).toBe(hot);
  expect(counts(await instance().rows())).toEqual([[A, 1]]);
  expect(await db.fingerprintChanges.countDocuments({ race: "P" })).toBe(1);
  expect(await db.fingerprintProfiles.countDocuments({ data: { $exists: true } })).toBe(3);
  await db.games.deleteOne({ gameId: row.gameId });
  await markAllFingerprintRaces(db);
  await api.sync();
  expect(await db.fingerprintProfiles.countDocuments({ data: { $exists: true } })).toBe(2);
  expect(await db.fingerprintChanges.distinct("race")).toEqual(expect.arrayContaining(["Z", "T"]));
  expect(counts(await instance().rows())).toEqual([[A, 1]]);
  const reader = instance();
  expect(counts(await reader.community.entries(raceVariants("T")))).toEqual([[C, 1]]);
  expect(reader.catalog.repair.size).toBe(0);
});

test("queue processing stays bounded, rotates to other races and never drops excess changes", async () => {
  const api = instance();
  await api.catalog.sync("T");
  await api.sync();
  await api.catalog.sync("Z");
  const imports = Array.from({ length: 65 }, (_, i) => game("1-S2-1-" + (80000 + i)));
  const other = game(B);
  other.opponent.race = "Zerg";
  await db.games.insertMany([...imports, other]);
  await markFingerprintChanges(db, ...imports, other);
  const stream = jest.spyOn(api.community, "streamFingerprints");
  await api.catalog.tick(true);
  expect(stream).not.toHaveBeenCalled();
  expect(await db.fingerprintChanges.countDocuments({})).toBe(66);
  await db.fingerprintChanges.updateMany({}, { $set: { changedAt: new Date(Date.now() - 30_000) } });
  await api.catalog.tick(true);
  expect(await db.fingerprintChanges.countDocuments({ race: "P" })).toBe(1);
  expect(await db.fingerprintChanges.countDocuments({ race: "Z" })).toBe(1);
  await api.catalog.tick(true);
  expect(await db.fingerprintChanges.countDocuments({ race: "Z" })).toBe(0);
  await api.catalog.tick(true);
  expect(await db.fingerprintChanges.countDocuments({})).toBe(0);
  expect(stream.mock.calls.map(([races, part]) => [races[0], part?.length])).toEqual([["P", 64], ["Z", 1], ["P", 1]]);
  expect(await instance().rows()).toHaveLength(65);
});

test("a sort failure leaves its queue and expiry intact while other races keep publishing", async () => {
  const api = instance();
  await db.games.insertOne(game(A));
  await api.sync();
  const previous = await api.head(), hot = await api.rows();
  const extra = game(A, 2);
  await db.games.insertOne(extra);
  await markFingerprintChanges(db, extra);
  const stream = jest.spyOn(api.community, "streamFingerprints")
    .mockRejectedValueOnce(Object.assign(new Error("private-game"), { code: 292 }));
  api.catalog.turn = 1;
  await api.catalog.tick();
  expect(await api.head()).toEqual(previous);
  expect(await api.rows()).toBe(hot);
  expect(api.catalog.index.races.get("P")?.expires).toBe(previous.verifiedAt + REFRESH_MS);
  expect(await db.fingerprintChanges.countDocuments({ race: "P" })).toBe(1);
  expect(api.logger.warn).toHaveBeenCalledWith({ race: "P", reason: "sort_memory_limit", retryMs: 60_000 },
    "fingerprint_catalog_deferred");
  await api.catalog.tick();
  await api.catalog.tick();
  await api.catalog.tick();
  expect(await api.catalog.store.head("Z")).toBeTruthy();
  expect(await api.catalog.store.head("T")).toBeTruthy();
  expect(stream.mock.calls.map(([races]) => races[0])).toEqual(["P", "Z", "T"]);
  expect(await api.head()).toEqual(previous);
  api.catalog.retry.clear();
  await api.catalog.tick();
  expect(counts(await api.rows())).toEqual([[A, 2]]);
  expect(await db.fingerprintChanges.countDocuments({ race: "P" })).toBe(0);
});

test("repeated sort memory errors back off per race, reset on success and never log raw failures", async () => {
  const { catalog, logger } = instance();
  jest.spyOn(catalog.queue, "distinct").mockResolvedValue(["P"]);
  const legacy = [
    Object.assign(new Error("private-name"), { code: 16819 }),
    new Error("Sort exceeded memory limit of 33554432 bytes, private-name"),
  ];
  const sync = jest.spyOn(catalog, "sync").mockImplementation(async race => {
    if (race === "P") throw legacy.shift() || Object.assign(new Error("private-name"), { code: 292 });
  });
  jest.useFakeTimers();
  try {
    for (const retryMs of [60_000, 120_000, 240_000, 480_000, REFRESH_MS, REFRESH_MS]) {
      catalog.turn = 1;
      await catalog.tick();
      expect(logger.warn).toHaveBeenLastCalledWith({ race: "P", reason: "sort_memory_limit", retryMs },
        "fingerprint_catalog_deferred");
      jest.advanceTimersByTime(retryMs - 1);
      catalog.turn = 1;
      await catalog.tick();
      expect(sync).toHaveBeenLastCalledWith("Z", undefined);
      jest.advanceTimersByTime(1);
    }
    sync.mockResolvedValueOnce(undefined);
    catalog.turn = 1;
    await catalog.tick();
    expect(sync).toHaveBeenLastCalledWith("P", undefined);
    catalog.turn = 1;
    await catalog.tick();
    expect(logger.warn).toHaveBeenLastCalledWith({ race: "P", reason: "sort_memory_limit", retryMs: 60_000 },
      "fingerprint_catalog_deferred");
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("private-name");
  } finally {
    jest.useRealTimers();
  }
});

test("a new worker preloads a published race with queued updates and does not evict the active race", async () => {
  const writer = instance();
  const terran = game(C);
  terran.opponent.race = "Terran";
  await db.games.insertMany([game(A), terran]);
  await writer.sync();
  await writer.catalog.sync("T");
  const added = game(B);
  await db.games.insertOne(added);
  await markFingerprintChanges(db, added);
  const reader = instance();
  const build = jest.spyOn(reader.community, "streamFingerprints");
  await reader.sync();
  const hot = reader.catalog.index.races.get("P")?.ready;
  expect(hot && counts(hot)).toEqual([[A, 1], [B, 1]]);
  expect(build).toHaveBeenCalledTimes(1);
  expect(build.mock.calls[0][1]).toEqual([B]);
  reader.catalog.index.budget = 1;
  await reader.catalog.sync("T");
  expect(reader.catalog.index.races.get("P")?.ready).toBe(hot);
  expect(reader.catalog.index.races.has("T")).toBe(false);
});

test("preparing a second resident race and changing one player retain other exact readers", async () => {
  const api = instance();
  const players = Array.from({ length: 64 }, (_, i) => "1-S2-1-" + (90000 + i));
  const games = players.flatMap(id => {
    const other = game(id, 2);
    other.opponent.race = "Terran";
    return [game(id), other];
  });
  await db.games.insertMany(games);
  await api.sync();
  const protoss = await api.rows();
  const stable = protoss[1];
  if (!(stable instanceof PackedProfile)) throw new Error("expected packed profile");
  const read = jest.spyOn(stable, "read");
  const cache = api.community.screenCache;
  expect(cache.size).toBe(64);
  await api.catalog.sync("T");
  const terran = api.community.index.races.get("T")?.ready?.[0];
  if (!(terran instanceof PackedProfile)) throw new Error("expected second race");
  expect(cache.size).toBe(128);
  const upload = game(players[0], 3);
  await db.games.insertOne(upload);
  await markFingerprintChanges(db, upload);
  await api.sync();
  const changed = (await api.rows())[0];
  if (!(changed instanceof PackedProfile)) throw new Error("expected replacement");
  expect(changed.games).toBe(2);
  expect(changed).not.toBe(protoss[0]);
  expect(cache.reader(changed)).toBeDefined();
  expect(cache.reader(stable)).toBeDefined();
  expect(cache.reader(terran)).toBeDefined();
  expect(read).not.toHaveBeenCalled();
  expect(cache.size).toBe(128);
});

test("background precomputation starts once, backs off on failure and stops without another tick", async () => {
  const { catalog, logger } = instance();
  jest.useFakeTimers();
  const tick = jest.spyOn(catalog, "tick").mockResolvedValue(undefined)
    .mockRejectedValueOnce(new Error("private-error"));
  try {
    catalog.start();
    catalog.start();
    await jest.advanceTimersByTimeAsync(1000);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(tick).toHaveBeenCalledWith(true);
    expect(logger.warn).toHaveBeenCalledWith("fingerprint_catalog_deferred");
    await jest.advanceTimersByTimeAsync(59_999);
    expect(tick).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(2);
    await catalog.stop();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(tick).toHaveBeenCalledTimes(2);
  } finally {
    await catalog.stop();
    jest.useRealTimers();
  }
});

test("neither stale updates nor late first publications can overwrite a newer generation", async () => {
  const api = instance();
  await db.games.insertOne(game(A));
  await api.sync();
  const before = await api.head();
  const newer = game(B);
  await db.games.insertOne(newer);
  await markFingerprintChanges(db, newer);
  await api.sync();
  const current = await api.head();
  await expect(api.catalog.store.publish("P", before, before.profiles, before.verifiedAt))
    .rejects.toThrow("fingerprint_snapshot_superseded");
  await expect(api.catalog.store.publish("P", null, {}, before.verifiedAt))
    .rejects.toThrow("fingerprint_snapshot_superseded");
  expect(await api.head()).toEqual(current);
});

test("a process that restored before its first sync notices another writer's newer generation", async () => {
  const writer = instance(), reader = instance();
  await db.games.insertOne(game(A));
  await writer.sync();
  const inUse = await reader.rows();
  const rescan = jest.spyOn(reader.community, "streamFingerprints");
  const extra = game(B);
  await db.games.insertOne(extra);
  await markFingerprintChanges(db, extra);
  await writer.sync();
  expect(await db.fingerprintChanges.countDocuments({ race: "P" })).toBe(0);
  await reader.sync();
  expect(counts(await reader.rows())).toEqual([[A, 1], [B, 1]]);
  expect(counts(inUse)).toEqual([[A, 1]]);
  expect(rescan).not.toHaveBeenCalled();
});

test("a publication during restore cannot leave the completed older read installed over it", async () => {
  await db.games.insertOne(game(A));
  await instance().sync();
  const api = instance();
  const read = api.catalog.store.read.bind(api.catalog.store);
  jest.spyOn(api.catalog.store, "read").mockImplementationOnce(async (...args) => {
    const old = await read(...args);
    const extra = game(B);
    await db.games.insertOne(extra);
    await markFingerprintChanges(db, extra);
    await api.sync();
    return old;
  });
  // The first reader may finish on the original snapshot or retry.
  expect([[[A, 1]], [[A, 1], [B, 1]]]).toContainEqual(counts(await api.rows()));
  expect(counts(await api.rows())).toEqual([[A, 1], [B, 1]]);
});

test("a record retired by another instance during restore retries the new head without rebuilding", async () => {
  const writer = instance(), reader = instance();
  await db.games.insertMany([game(A), game(B)]);
  await writer.sync();
  const stream = jest.spyOn(reader.community, "streamFingerprints");
  const read = reader.catalog.store.read.bind(reader.catalog.store);
  const loading = jest.spyOn(reader.catalog.store, "read").mockImplementationOnce(async (...args) => {
    // The reader captured the old manifest. Change a profile, publish
    // and retire that record before its Mongo cursor opens.
    const extra = game(B, 2);
    await db.games.insertOne(extra);
    await markFingerprintChanges(db, extra);
    await writer.sync();
    return read(...args);
  });
  expect(counts(await reader.rows())).toEqual([[A, 1], [B, 2]]);
  expect(loading).toHaveBeenCalledTimes(2);
  expect(stream).not.toHaveBeenCalled();
  expect(reader.catalog.repair.size).toBe(0);
  expect(reader.catalog.index.races.get("P")?.bytes).toBe((await writer.head()).bytes);
});

test("a second publisher cannot start while the writer lease is held, and a lost lease prevents publication", async () => {
  await db.games.insertOne(game(A));
  const one = instance(), two = instance();
  const other = jest.spyOn(two.catalog, "update");
  const write = one.catalog.store.write.bind(one.catalog.store);
  jest.spyOn(one.catalog.store, "write").mockImplementationOnce(async (...args) => {
    await write(...args);
    await two.sync();
    expect(other).not.toHaveBeenCalled();
    await db.db.collection("jobLocks").deleteMany({});
  });
  await expect(one.sync()).rejects.toThrow("fingerprint_writer_stopped");
  expect(await one.catalog.store.head("P")).toBeNull();
  await two.sync();
  expect(counts(await two.rows())).toEqual([[A, 1]]);
});

test.each(["missing", "damaged"])("a %s stored profile requires a full live fallback and repair", async failure => {
  const first = instance();
  await db.games.insertMany([game(A), game(B)]);
  await first.sync();
  const head = await first.head();
  const key = { _id: head._id + ":" + head.profiles[B][1] };
  if (failure === "missing") await db.fingerprintProfiles.deleteOne(key);
  else await db.fingerprintProfiles.updateOne(key, { $set: { data: Buffer.from("damaged") } });
  const repair = instance();
  const stream = jest.spyOn(repair.community, "streamFingerprints");
  expect(counts(await repair.rows())).toEqual([[A, 1], [B, 1]]);
  expect(stream).toHaveBeenCalledTimes(1);
  expect(repair.catalog.repair.has("P")).toBe(true);
  await repair.sync();
  expect(repair.catalog.repair.has("P")).toBe(false);
  const clean = instance();
  const rescan = jest.spyOn(clean.community, "streamFingerprints");
  expect(counts(await clean.rows())).toEqual([[A, 1], [B, 1]]);
  expect(rescan).not.toHaveBeenCalled();
});

test("the manifest rejects oversized generations and a truncated list even with corrected byte totals", async () => {
  const writer = instance();
  await db.games.insertMany([game(A), game(B)]);
  await writer.sync();
  const before = await writer.head();
  const [stamp, digest] = before.profiles[A];
  await expect(writer.catalog.store.publish("P", before, {
    [A]: [stamp, digest, SINGLE_RACE_LIMIT + 1],
  }, before.verifiedAt)).rejects.toThrow("fingerprint_snapshot_invalid");
  expect(await writer.head()).toEqual(before);
  await db.fingerprintProfiles.updateOne({ _id: before._id }, {
    $unset: { ["profiles." + B]: "" }, $set: { bytes: before.profiles[A][2] },
  });
  const reader = instance();
  const restore = jest.spyOn(reader.catalog.store, "read");
  expect(counts(await reader.rows())).toEqual([[A, 1], [B, 1]]);
  expect(restore).not.toHaveBeenCalled();
  await reader.sync();
  expect(Object.keys((await reader.head()).profiles).sort()).toEqual([A, B]);
});

test("storage unavailability or an expired generation cannot substitute old gameplay", async () => {
  const first = instance();
  await db.games.insertOne(game(A));
  await first.sync();
  await db.games.insertOne(game(B));
  const denied = instance();
  jest.spyOn(denied.catalog.store, "read").mockRejectedValueOnce(new Error("private-error"));
  expect(counts(await denied.rows())).toEqual([[A, 1], [B, 1]]);
  expect(JSON.stringify(denied.logger.warn.mock.calls)).not.toContain("private-error");
  const head = await first.head();
  await db.fingerprintProfiles.updateOne({ _id: head._id }, { $set: { verifiedAt: Date.now() - REFRESH_MS } });
  const expired = instance();
  const read = jest.spyOn(expired.catalog.store, "read");
  expect(counts(await expired.rows())).toEqual([[A, 1], [B, 1]]);
  expect(read).not.toHaveBeenCalled();
});

test("restored profiles never bypass owner, current visibility or moderation checks", async () => {
  await db.opponents.insertOne({ userId: OWNER, pulseId: TARGET, displayNameSample: "lIlIllIl", race: "Protoss", gameCount: 4 });
  await db.games.insertMany([1, 2, 3, 4].flatMap(i => [game(TARGET, i), game(A, i)]));
  await instance().sync();
  const { matcher } = instance();
  const search = () => matcher.findCandidates(OWNER, TARGET);
  expect(await matcher.findCandidates("different-owner", TARGET)).toBeNull();
  const result = await search();
  expect(result).toMatchObject({ status: "ready", candidates: [expect.objectContaining({ pulseId: A })] });
  expect(JSON.stringify(result)).not.toMatch(/private-|verifiedAt|fingerprintProfiles/);
  await db.games.updateMany({ "opponent.pulseId": A }, { $set: { excluded: true } });
  expect(await search()).toMatchObject({ candidates: [] });
  await db.games.updateMany({ "opponent.pulseId": A }, { $unset: { excluded: "" } });
  await db.communityReports.insertOne({ targetId: A, targetType: "opponent", resolvedAt: new Date(), resolution: "remove" });
  expect(await search()).toMatchObject({ candidates: [] });
});

test("a warm barcode reuses its verified full history but sees a new game before queue processing", async () => {
  await db.games.insertMany([game(TARGET), game(A), uploader(TARGET, 2)]);
  const { community, sync } = instance();
  await sync();
  const stream = jest.spyOn(community, "streamFingerprints");
  const stamps = jest.spyOn(community, "sourceStamps");
  const compare = () => community.search(PROTOSS, TARGET, []);
  expect((await compare())?.query.games).toBe(2);
  expect(stamps).toHaveBeenCalledWith(PROTOSS, [TARGET]);
  expect(stream).not.toHaveBeenCalled();
  const next = game(TARGET, 4);
  await db.games.insertOne(next);
  await markFingerprintChanges(db, next);
  expect((await compare())?.query.games).toBe(3);
  expect(stream).toHaveBeenCalledTimes(1);
  await sync();
  stream.mockClear();
  expect((await compare())?.query.games).toBe(3);
  expect(stream).not.toHaveBeenCalled();
});

test("repeat screening reuses exact gameplay only, keeping exclusions and mutable ranks independent", async () => {
  await db.games.insertMany([game(A), game(B), game(TARGET)]);
  const { community, sync, rows } = instance();
  await sync();
  const entries = await rows();
  const first = entries.find(row => row.pulseId === A);
  const target = entries.find(row => row.pulseId === TARGET);
  if (!(first instanceof PackedProfile) || !target) throw new Error("expected packed race");
  const spy = jest.spyOn(first, "survey");
  const query = target.fingerprint;
  const repeat = () => community.compare(entries, query, TARGET, new Set(), target.stamp);
  const original = await repeat();
  const score = original.ranks.get(A);
  expect(score).toBeGreaterThan(0);
  original.ranks.clear();
  original.paceExcluded.add(A);
  const second = await repeat();
  expect(second.ranks.get(A)).toBe(score);
  expect(second.paceExcluded.has(A)).toBe(false);
  expect(spy).toHaveBeenCalledTimes(1);
  const excluded = await community.compare(entries, query, TARGET, new Set([B]), target.stamp);
  expect(excluded.ranks.has(B)).toBe(false);
  expect(spy).toHaveBeenCalledTimes(2);
  const next = uploader(B, 5);
  await db.games.insertOne(next);
  await markFingerprintChanges(db, next);
  await sync();
  await community.compare(await rows(), query, TARGET, new Set(), target.stamp);
  expect(spy).toHaveBeenCalledTimes(3);
});
