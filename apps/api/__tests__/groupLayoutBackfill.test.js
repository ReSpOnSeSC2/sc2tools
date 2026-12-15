// @ts-nocheck
"use strict";

const { createHash } = require("node:crypto");
const { Readable } = require("node:stream");
const { MongoClient, ObjectId, BSON } = require("mongodb");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { GroupLayoutBackfill } = require("../src/services/groupLayoutBackfill");
const { ArchivedGroupLayout, currentFullGroupLayout } = require("../src/services/archivedGroupLayout");

const A = "1-S2-1-123", B = "1-S2-1-456";
const layout = { activeSeconds: 1200, truncated: false, ignored: "private",
  changes: [{ slot: 5, atSec: 2, action: "set", types: ["Nexus"], tag: "private" },
    { slot: 5, atSec: 850, action: "stealSet", types: ["Zealot"] }] };
const empty = { activeSeconds: 800, truncated: false, changes: [] };
let server, client, db, time;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  client = await MongoClient.connect(server.getUri());
  const database = client.db("group_backfill");
  db = { db: database, games: database.collection("games"), replaySyncSessions: database.collection("sessions"),
    communityReports: database.collection("reports") };
  await db.games.createIndex({ "replayFile.storedAt": 1 }, {
    name: "replay_file_stored_at", partialFilterExpression: { "replayFile.storedAt": { $exists: true } },
  });
});
afterAll(async () => { await client?.close(); await server?.stop(); });
beforeEach(async () => {
  time = Date.UTC(2026, 11, 1);
  await Promise.all([db.games, db.replaySyncSessions, db.communityReports, db.db.collection("jobLocks")]
    .map(c => c.deleteMany({})));
});

function game(i, original = 1) {
  const bytes = Buffer.from([0x4d, 0x50, 0x51, 0x1b, original]);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { _id: new ObjectId(), userId: "private", gameId: String(i), myRace: "T", myToonHandle: B,
    myPlaySignature: { version: 2 }, replayFile: { sha256, storedAt: new Date(1000 * i), sizeBytes: bytes.length },
    opponent: { pulseId: A, race: "Protoss", toonHandle: A, playSignature: { version: 3 } } };
}

function fixture(env = {}, disabled = false) {
  const logger = { info: jest.fn(), warn: jest.fn() }, sync = { inFlight: 0 };
  const run = jest.fn(async () => [[layout, empty]]);
  const send = jest.fn(async () => {
    const bytes = Buffer.from([0x4d, 0x50, 0x51, 0x1b, 1]);
    return { ContentLength: bytes.length, Body: Readable.from([bytes]) };
  });
  const store = { bucket: "private", keyFor: (owner, gameId) => owner + "/" + gameId, client: { send } };
  const reader = disabled ? null : new ArchivedGroupLayout(db.games, store, { run });
  const worker = new GroupLayoutBackfill({ db, reader, sync, logger, env, now: () => time });
  const tick = async () => { const wait = await worker.tick(); time += wait + 1; return wait; };
  return { logger, sync, run, send, worker, tick };
}

test("one verified read decodes both positions, preserves original fields and skips finished rows on restart", async () => {
  const original = game(1);
  await db.games.insertOne(original);
  const { tick, run, send } = fixture();
  expect(await tick()).toBe(15000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[0][0].args).toEqual(["--archive", A, "Protoss", B, "T"]);
  const { myFullGroupLayout, opponent: { fullGroupLayout, ...opp }, ...rest } = await db.games.findOne({});
  expect({ ...rest, opponent: opp }).toEqual(original);
  const sha = original.replayFile.sha256;
  expect(currentFullGroupLayout(fullGroupLayout, sha, A, "P")).toBe(true);
  for (const args of [[sha, B, "P"], [sha, A, "T"], ["a".repeat(64), A, "P"]]) {
    expect(currentFullGroupLayout(fullGroupLayout, ...args)).toBe(false);
  }
  expect(currentFullGroupLayout(myFullGroupLayout, sha, B, "T")).toBe(false);
  expect(myFullGroupLayout).toMatchObject({ ...empty, version: 1, sha256: sha });
  expect(fullGroupLayout.changes[1]).toEqual(layout.changes[1]);
  expect(JSON.stringify([myFullGroupLayout, fullGroupLayout])).not.toMatch(/private|tag|1-S2-1/);
  const restart = fixture();
  await restart.tick(); // End of pass
  await restart.tick(); // Already complete
  expect(restart.send).not.toHaveBeenCalled();
  await db.games.updateOne({}, { $unset: { myFullGroupLayout: "" } });
  await restart.tick();
  restart.run.mockResolvedValueOnce([[empty]]);
  await restart.tick();
  expect(restart.run.mock.calls[0][0].args).toEqual(["--archive", B, "T"]);
  expect((await db.games.findOne({})).opponent.fullGroupLayout).toEqual(fullGroupLayout);
});

test("upgrades old timelines once without decoding a completed perspective again", async () => {
  await db.games.insertOne(game(1));
  await fixture().tick();
  await db.games.updateOne({}, { $unset: { "opponent.fullGroupLayout.routineVersion": "" } });
  const { tick, run } = fixture();
  run.mockResolvedValueOnce([[{ ...layout, sharedGroups: [{ type: "Nexus", slots: [0, 3, 5], atSec: 3 }] }]]);
  for (let i = 0; i < 4; i++) await tick();
  expect(run).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[0][0].args).toEqual(["--archive", A, "Protoss"]);
  expect((await db.games.findOne({})).opponent.fullGroupLayout).toMatchObject({
    routineVersion: 1, sharedGroups: [{ type: "Nexus", slots: [0, 3, 5], atSec: 3 }],
  });
});

test("avoids invalid rows and active sync leases, then fences a concurrent participant change", async () => {
  const original = game(1);
  await db.games.insertMany([original, { ...game(2), _deleted: true }, { ...game(3), excluded: true },
    { ...game(4), _deletionPending: true }, { ...game(5), playerCount: 4 }, { ...game(6), isResumedFromReplay: true },
    { ...game(7), playSignatureSha256: "a".repeat(64) }, { ...game(8), myToonHandle: A },
    { ...game(9), replayFile: { ...game(9).replayFile, sizeBytes: 2097153 } }]);
  const { tick, run, send, sync } = fixture();
  sync.inFlight++;
  await tick();
  sync.inFlight--;
  await db.replaySyncSessions.insertOne({ _id: original.userId, run: { expiresAt: new Date(time + 60000) } });
  await tick();
  expect(send).not.toHaveBeenCalled();
  run.mockImplementationOnce(async () => {
    await db.games.updateOne({ _id: original._id }, { $set: { myRace: "P" } });
    return [[layout, empty]];
  });
  await tick();
  expect(send).toHaveBeenCalledTimes(1);
  expect(await db.games.countDocuments({ myFullGroupLayout: { $exists: true } })).toBe(0);
});

test("resumes same-millisecond pages, reuses duplicate content and obeys a daily budget across replicas", async () => {
  const batch = Array.from({ length: 34 }, (_, i) => ({ ...game(i), replayFile: game(1).replayFile })).reverse();
  await db.games.insertMany(batch);
  const env = { SC2TOOLS_GROUP_LAYOUT_DAILY_LIMIT: "2", SC2TOOLS_GROUP_LAYOUT_INTERVAL_SECONDS: "1" };
  const first = fixture(env);
  const covered = () => db.games.countDocuments({ myFullGroupLayout: { $exists: true } });
  expect(await first.tick()).toBe(5000);
  await first.tick();
  expect(await covered()).toBe(2);
  expect(first.run).toHaveBeenCalledTimes(1);
  const replica = fixture(env);
  await replica.tick();
  expect(replica.send).not.toHaveBeenCalled();
  time += 86400000;
  const resumed = fixture();
  for (let i = 0; i < 32; i++) await resumed.tick();
  expect(await covered()).toBe(34);
  expect(resumed.send).toHaveBeenCalledTimes(1);
});

test("no configuration or an admin stop leaves storage, Python and Mongo untouched", async () => {
  for (const item of [fixture({}, true), fixture({ SC2TOOLS_GROUP_LAYOUT_BACKFILL_DISABLED: "1" })]) {
    item.worker.start();
    expect(item.worker.timer).toBeNull();
    await item.tick();
    expect(item.send).not.toHaveBeenCalled();
  }
  const enabled = fixture();
  enabled.worker.start();
  expect(enabled.worker.timer).toBeTruthy();
  await enabled.worker.stop();
  expect(await db.db.collection("jobLocks").countDocuments({})).toBe(0);
});

test("one cluster lease and the BSON cap apply even to worst case 512-change layouts", async () => {
  await db.games.insertOne(game(1));
  const a = fixture(), b = fixture();
  const types = Array.from({ length: 8 }, (_, i) => "Z".repeat(63) + i);
  const timing = { opening: Array.from({ length: 80 }, (_, i) => [i, 63]), cameraPairs: Array(36).fill(1_000_000) };
  const large = { ...layout, ...timing, changes: Array.from({ length: 512 }, (_, i) =>
    ({ atSec: i, slot: i % 10, action: "add", types })) };
  a.run.mockImplementation(async () => {
    await b.worker.tick();
    expect(b.send).not.toHaveBeenCalled();
    return [[large, { ...empty, ...timing }]];
  });
  await a.tick();
  const { opponent: { fullGroupLayout: stored }, myFullGroupLayout } = await db.games.findOne({});
  expect(stored).toMatchObject(timing);
  expect(currentFullGroupLayout(stored, stored.sha256, A, "P")).toBe(true);
  expect(myFullGroupLayout).not.toHaveProperty("opening");
  expect(myFullGroupLayout).not.toHaveProperty("cameraPairs");
  expect(stored.truncated).toBe(true);
  expect(stored.changes.length).toBeGreaterThan(96);
  expect(BSON.calculateObjectSize(stored)).toBeLessThanOrEqual(128 * 1024);
});

test("missing, wrong or silently replaced replay data never produces a stored timeline", async () => {
  await db.games.insertMany([game(1, 3), game(2), game(3)]);
  const { send, run, tick } = fixture();
  send.mockRejectedValueOnce(new Error("private R2 information"));
  run.mockResolvedValueOnce([[{ ...layout, changes: Array(513).fill(layout.changes[0]) }, empty]]);
  for (let i = 0; i < 3; i++) await tick();
  expect(send).toHaveBeenCalledTimes(3);
  expect(run).toHaveBeenCalledTimes(1);
  expect(await db.games.countDocuments({ myFullGroupLayout: { $exists: true } })).toBe(0);
});

test("skips moderator removals before decoding and rechecks after decoding", async () => {
  await db.games.insertOne(game(1));
  const remove = targetId => db.communityReports.insertOne({
    targetType: "opponent", targetId, resolution: "remove", resolvedAt: new Date(time),
  });
  await remove(B);
  const { tick, run } = fixture();
  run.mockImplementationOnce(async () => { await remove(A); return [[layout]]; });
  await tick();
  expect(run.mock.calls[0][0].args).toEqual(["--archive", A, "Protoss"]);
  const stored = await db.games.findOne({});
  expect(stored.myFullGroupLayout).toBeUndefined();
  expect(stored.opponent.fullGroupLayout).toBeUndefined();
});
