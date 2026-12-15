"use strict";

const { FingerprintChanges, markFingerprintChanges, FINGERPRINT_SEATS } = require("../src/services/fingerprintChanges");
const { GamesService } = require("../src/services/games");
const { GameStatsWrites } = require("../src/services/gameStatsWrites");
const { GameControlsService, HIDE_REASONS } = require("../src/services/gameControls");
const { GroupLayoutBackfill } = require("../src/services/groupLayoutBackfill");
const { CommunityService } = require("../src/services/community");
const { ReplayFilesService } = require("../src/services/replayFiles");

const owner = { userId: "owner", id: null, compatibility: true };
const self = "1-S2-1-123", opponent = "2-S2-1-456";
const original = { gameId: "g", date: new Date(), myToonHandle: self, myRace: "Terran",
  opponent: { race: "z", pulseId: opponent, displayName: "private" } };
const both = ["T:" + self, "Z:" + opponent];

function fixture() {
  const bulkWrite = jest.fn();
  /** @type {any} */
  const db = {
    fingerprintChanges: { bulkWrite },
    games: { findOne: jest.fn().mockResolvedValue(original),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      replaceOne: jest.fn(), bulkWrite: jest.fn(), deleteMany: jest.fn(), updateMany: jest.fn(),
      find: jest.fn().mockReturnValue({ toArray: async () => [original] }) },
  };
  const ops = (i = 0) => bulkWrite.mock.calls[i][0];
  const keys = (i = 0) => ops(i).map((/** @type {any} */ op) => op.updateOne.filter._id).sort();
  return { db, bulkWrite, ops, keys };
}

test("one upsert per character and race, no raw replay data, fresh tokens even at the same time", async () => {
  const { db, bulkWrite, ops, keys } = fixture();
  const clock = jest.useFakeTimers({ now: 1000 });
  try {
    await markFingerprintChanges(db, original, original, { myRace: "TERRAN", myToonHandle: self },
      { myRace: "Random", myToonHandle: self, opponent: { race: "P", pulseId: "private" } },
      { myRace: "P", myToonHandle: "*" });
    expect(keys()).toEqual(both);
    expect(ops()[0]).toEqual({ updateOne: { filter: { _id: both[0] }, upsert: true, update: { $set: {
      race: "T", pulseId: self, token: expect.any(String), changedAt: new Date(1000), _schemaVersion: 1,
    } } } });
    expect(JSON.stringify(ops())).not.toContain("private");
    await markFingerprintChanges(db, original);
    expect(ops(0)[0].updateOne.update.$set.token).not.toBe(ops(1)[0].updateOne.update.$set.token);
    expect(bulkWrite).toHaveBeenCalledTimes(2);
  } finally { clock.useRealTimers(); }
});

test("a batch tracks both sides of partial reanalysis, with no work for a rolled-back upload or duplicate flush", async () => {
  const { db, bulkWrite, keys } = fixture();
  const games = new GamesService(db);
  const fingerprintBatch = new FingerprintChanges(db);
  const patch = { date: original.date, gameId: "g", myRace: "Protoss", opponent: { pulseId: "1-S2-1-8" } };
  await games.upsertWithRevision("owner", patch, owner, { fingerprintBatch });
  await games.upsertWithRevision("owner", original, owner, { fingerprintBatch });
  db.games.updateOne.mockRejectedValueOnce(new Error("aborted"));
  await expect(games.upsertWithRevision("owner", { ...patch, myRace: "Zerg" }, owner, { fingerprintBatch })).rejects.toThrow("aborted");
  expect(bulkWrite).not.toHaveBeenCalled();
  await fingerprintBatch.flush();
  await fingerprintBatch.flush();
  expect(keys()).toEqual(["P:" + self, both[0], "Z:1-S2-1-8", both[1]]);
  expect(bulkWrite).toHaveBeenCalledTimes(1);
  expect(db.games.find).not.toHaveBeenCalled();
});

test("queue failure cannot fail a committed replay or log player data", async () => {
  const { db, bulkWrite } = fixture();
  const failure = new Error("private");
  bulkWrite.mockRejectedValue(failure);
  db.games.findOne.mockResolvedValue(null);
  db.games.updateOne.mockResolvedValueOnce({ matchedCount: 0 }).mockResolvedValueOnce({ upsertedCount: 1 });
  await expect(new GamesService(db).upsert("owner", original, owner)).resolves.toBe(true);
  expect(bulkWrite).toHaveBeenCalledTimes(1);
  const batch = new FingerprintChanges(db), warn = jest.fn();
  batch.game(original);
  await batch.flush({ warn });
  expect(warn.mock.calls).toEqual([["fingerprint_changes_deferred"]]);
});

test("browser refresh uses the pinned toon handles, skipping unchanged rows and rereading partial matches", async () => {
  const { db, bulkWrite, keys } = fixture();
  const games = new GamesService(db);
  const row = { ...original, myDisplayName: "private", opponent: { race: "Zerg", toonHandle: opponent } };
  db.games.bulkWrite.mockResolvedValueOnce({ modifiedCount: 0 }).mockResolvedValue({ modifiedCount: 1 });
  await games.refreshFingerprints("owner", [row]);
  expect(bulkWrite).not.toHaveBeenCalled();
  await games.refreshFingerprints("owner", [row]);
  expect(keys()).toEqual(both);
  expect(db.games.find).not.toHaveBeenCalled();
  await games.refreshFingerprints("owner", [row, { ...row, gameId: "other", myToonHandle: "1-S2-1-42" }]);
  expect(db.games.find).toHaveBeenCalledWith({ userId: "owner", gameId: { $in: ["g", "other"] } },
    expect.objectContaining({ projection: { _id: 0, ...FINGERPRINT_SEATS } }));
  expect(keys(1)).toEqual(both);
});

test("quarantine checks the stored seats for every affected alias only on transition", async () => {
  const { db, bulkWrite, keys } = fixture();
  db.games.findOne.mockResolvedValue(null);
  db.games.updateMany.mockResolvedValueOnce({ matchedCount: 1 }).mockResolvedValue({ matchedCount: 0 });
  const games = new GamesService(db);
  const row = { gameId: "new", date: original.date, resumedReplayGameIds: ["g", "g"] };
  await games.quarantineResumedReplay("owner", row, owner);
  await games.quarantineResumedReplay("owner", row, owner);
  expect(keys()).toEqual(both);
  expect(bulkWrite).toHaveBeenCalledTimes(1);
  expect(db.games.find).toHaveBeenCalledWith({ userId: "owner", gameId: { $in: ["new", "g"] } }, expect.anything());
});

test("hiding, restoring and deleting refresh both seats including failed post-delete cleanup", async () => {
  const { db, keys } = fixture();
  const gdpr = { _acquireMutationFence: async () => ({ owner, id: "fence", assert: jest.fn() }),
    _releaseMutationFence: jest.fn(), recountOpponent: jest.fn(), _drainOpponentBuildOrderWriters: jest.fn(),
    _scrubUserGuideExamples: jest.fn(), _assertReplayCleanupAvailable: jest.fn(),
    gameDetails: { delete: jest.fn().mockRejectedValue(new Error("cleanup failed")) } };
  const controls = new GameControlsService(db, { gdpr: /** @type {any} */ (gdpr) });
  await controls.setExcluded("owner", "g", { excluded: true, reason: HIDE_REASONS[0] });
  await controls.setExcluded("owner", "g", { excluded: false });
  await expect(controls.deleteGame("owner", "g")).rejects.toThrow("cleanup failed");
  for (let i = 0; i < 3; i++) expect(keys(i)).toEqual(both);
});

test("bounded erasure uses captured seats, a standalone bulk wipe without preimages schedules a sweep", async () => {
  const { db, keys } = fixture();
  const writer = new GameStatsWrites(db);
  const page = jest.fn().mockResolvedValueOnce([{ _id: "id", ...original }]).mockResolvedValue([]);
  db.games.find.mockReturnValue({ limit: () => ({ toArray: page }) });
  db.games.deleteMany.mockResolvedValue({ deletedCount: 1 });
  const write = jest.spyOn(writer, "write").mockImplementation(/** @type {any} */ (
    (/** @type {unknown} */ _owner, /** @type {any} */ work) => work()));
  await writer.deleteMany({ ...owner, compatibility: false }, { userId: "owner" });
  expect(keys()).toEqual(both);
  expect(db.games.find).toHaveBeenCalledWith({ userId: "owner" }, { projection: { _id: 1, ...FINGERPRINT_SEATS } });
  write.mockRestore();
  await writer.deleteMany(owner, { userId: "owner" });
  expect(keys(1)).toEqual(["P:*", "T:*", "Z:*"]);
});

test("archive layout changes and stale backup removal invalidate only after their guarded writes succeed", async () => {
  const { db, bulkWrite, keys } = fixture();
  db.games.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });
  db.db = { collection: () => ({ updateOne: jest.fn() }) };
  db.replaySyncSessions = { findOne: async () => null };
  db.communityReports = { aggregate: () => ({ toArray: async () => [] }) };
  const row = { ...original, userId: "owner", replayFile: { sha256: "a".repeat(64), sizeBytes: 800 } };
  const worker = new GroupLayoutBackfill(/** @type {any} */ ({ db, sync: { inFlight: 0 },
    reader: { background: async () => [{}, {}] }, logger: { warn: jest.fn() } }));
  await worker.process(row, 1, 0);
  expect(bulkWrite).not.toHaveBeenCalled();
  await worker.process(row, 1, 0);
  expect(keys()).toEqual(both);
  const files = new ReplayFilesService(/** @type {any} */ ({ ...db, bucket: "bucket", client: {} }));
  await files._clearMarker("owner", "g", original.date);
  expect(keys(1)).toEqual(both);
});

test("backup uploads skip a duplicate digest but recheck restored layouts and changed hashes", async () => {
  const { db, bulkWrite, keys } = fixture();
  const sha256 = "a".repeat(64);
  const game = { ...original, playSignatureSha256: sha256, replayUpload: {
    uploadId: "id", sha256, sizeBytes: 800, state: "pending", expiresAt: new Date(Date.now() + 60_000),
  } };
  const client = { send: jest.fn().mockResolvedValue({
    ContentLength: 800, Metadata: { sha256 }, Body: Buffer.from([0x4d, 0x50, 0x51, 0x1b]),
  }) };
  const files = new ReplayFilesService(/** @type {any} */ ({ ...db, bucket: "bucket", client }));
  db.games.findOne.mockResolvedValueOnce(game)
    .mockResolvedValueOnce({ ...game, myFullGroupLayout: { version: 1 } })
    .mockResolvedValueOnce({ ...game, replayFile: { sha256: "b".repeat(64) } });
  await files.completeUpload("owner", "g", "id");
  expect(bulkWrite).not.toHaveBeenCalled();
  await files.completeUpload("owner", "g", "id");
  await files.completeUpload("owner", "g", "id");
  expect(keys(0)).toEqual(both);
  expect(keys(1)).toEqual(both);
  expect(db.games.find).not.toHaveBeenCalled();
});

test("moderation refreshes a character across races without scheduling a site-wide sweep", async () => {
  const { db, keys } = fixture();
  db.communityReports = { findOne: async () => ({ targetType: "opponent", targetId: opponent }),
    updateMany: async () => ({ modifiedCount: 1 }) };
  const service = new CommunityService(db);
  await service.resolveReport("admin", "report", { action: "remove" });
  await service.resolveReport("admin", "report", { action: "dismiss" });
  for (let i = 0; i < 2; i++) expect(keys(i)).toEqual(["P:", "T:", "Z:"].map(r => r + opponent));
});
