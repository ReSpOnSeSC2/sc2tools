// @ts-nocheck
"use strict";

const { createHash } = require("node:crypto");
const { Readable, PassThrough } = require("node:stream");
const { BSON, ObjectId } = require("mongodb");
const { GetObjectCommand } = require("@aws-sdk/client-s3");
const { ArchivedGroupLayout } = require("../src/services/archivedGroupLayout");
const { MATCHABLE_GAME } = require("../src/services/communityFingerprints");

const A = "1-S2-1-123";
const B = "2-S2-1-456";
const EMPTY = { target: [], candidate: [] };
const layout = { activeSeconds: 700, truncated: false,
  changes: [{ slot: 0, atSec: 1.25, action: "set", types: ["Nexus"] }] };

function fixture(opts = {}) {
  const rows = new Map(), objects = new Map();
  const games = {
    findOne: jest.fn(async query => rows.get(query._id)),
    find: jest.fn(query => ({ toArray: async () => query.$or.map(row => rows.get(row._id)).filter(Boolean) })),
  };
  const send = jest.fn(async command => {
    const buffer = objects.get(command.input.Key);
    return { ContentLength: buffer.length, ContentRange: `bytes 0-${buffer.length - 1}/${buffer.length}`,
      Body: Readable.from([buffer.subarray(0, 2), buffer.subarray(2)]) };
  });
  const store = { bucket: "private", keyFor: jest.fn((owner, id) => owner + "/" + id), client: { send } };
  const run = jest.fn(async () => [structuredClone(layout)]);
  const service = new ArchivedGroupLayout(games, store, { run, ...opts });
  function game(index, toon = A) {
    const _id = new ObjectId(), date = new Date(1000 * index);
    const bytes = Buffer.from([0x4d, 0x50, 0x51, 0x1b, index]);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const replayFile = { storedAt: date, sizeBytes: bytes.length, sha256 };
    rows.set(_id, { userId: "private-owner", gameId: "private-game-" + index, replayFile });
    objects.set("private-owner/private-game-" + index, bytes);
    // Neither an owner nor a key in the input should ever select the object.
    return { _id, opponent: { pulseId: toon }, date, replayFile: { sha256 }, userId: "ignored", gameId: "ignored" };
  }
  return { service, game, games, rows, send, run };
}

test("bounded shared observations and both timing samples survive BSON truncation of changes", async () => {
  const { service, game, rows, run } = fixture();
  const marker = rows.get(game(4)._id);
  const types = Array.from({ length: 8 }, (_, i) => "甲".repeat(63) + i);
  const changes = Array.from({ length: 512 }, (_, i) => ({ slot: i % 10, action: "set", types, atSec: i }));
  const samples = {
    sharedGroups: Array.from({ length: 32 }, (_, i) => ({
      type: "甲".repeat(62) + i, slots: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], atSec: 620 + i,
    })),
    opening: Array.from({ length: 80 }, (_, i) => [i, 63]),
    cameraPairs: Array(36).fill(1_000_000),
  };
  run.mockResolvedValueOnce([[{ ...layout, changes, ...samples }]]);
  const [stored] = await service.background(marker, [{ toon: A, race: "P" }]);
  expect(stored).toMatchObject({ ...samples, truncated: true });
  expect(stored.changes.length).toBeGreaterThan(0);
  expect(stored.changes).toEqual(changes.slice(0, stored.changes.length));
  expect(BSON.calculateObjectSize(stored)).toBeLessThanOrEqual(128 * 1024);
});

test("reads the latest two distinct backups per side serially, checking eligibility and both perspectives", async () => {
  const { service, game, games, send, run } = fixture();
  const latest = game(4);
  let running = 0, peak = 0;
  run.mockImplementation(async () => {
    peak = Math.max(peak, ++running);
    await new Promise(resolve => setImmediate(resolve));
    running--;
    return [{ ...layout, userId: "private-owner", changes: [{ ...layout.changes[0], unitIds: ["private-id"] }] }];
  });
  const result = await service.compare([game(1), game(3), latest, latest],
    [game(2, B), game(5, B), latest, game(6, B)], "P");
  expect(result).toEqual({ target: [layout, layout], candidate: [layout, layout] });
  expect(peak).toBe(1);
  expect(games.findOne).toHaveBeenCalledTimes(4);
  const races = ["Protoss", "protoss", "PROTOSS", "P", "p"];
  expect(games.findOne.mock.calls[0][0]).toEqual({
    ...MATCHABLE_GAME, _id: latest._id, "replayFile.sha256": latest.replayFile.sha256,
    "replayFile.storedAt": { $type: "date" }, "replayFile.sizeBytes": { $gte: 4, $lte: 2097152 },
    $or: [{ "opponent.pulseId": A, "opponent.race": { $in: races } },
      { myToonHandle: A, myRace: { $in: races } }],
  });
  expect(send.mock.calls.map(([command]) => command.input.Key)).toEqual(
    [4, 6, 3, 5].map(i => "private-owner/private-game-" + i));
  for (const [command, options] of send.mock.calls) {
    expect(command).toBeInstanceOf(GetObjectCommand);
    expect(command.input).toMatchObject({ Bucket: "private", Range: "bytes=0-4" });
    expect(options.abortSignal.aborted).toBe(false);
  }
  expect(run.mock.calls.map(([req]) => req.args)).toEqual([A, B, A, B].map(toon => [toon, "Protoss"]));
  const request = run.mock.calls[0][0];
  expect(request.script).toMatch(/control_group_layout\.py$/);
  expect(request.stdin).toEqual(Buffer.from([0x4d, 0x50, 0x51, 0x1b, 4]));
  expect(request.timeoutMs).toBeLessThanOrEqual(5000);
  expect(request.env).not.toHaveProperty("MONGODB_URI");
});

test("cached content is scoped by character and race, immutable, and unavailable after revocation", async () => {
  const { service, game, games, send, run } = fixture();
  const item = game(5);
  const first = await service.compare([item], [], "Protoss");
  first.target[0].changes.length = 0;
  expect(await service.compare([item], [], "p")).toEqual({ target: [layout], candidate: [] });
  expect(send).toHaveBeenCalledTimes(1);
  await service.compare([{ ...item, opponent: { pulseId: B } }], [], "Protoss");
  await service.compare([item], [], "Z");
  expect(run).toHaveBeenCalledTimes(3);
  games.findOne.mockResolvedValueOnce(null);
  expect(await service.compare([item], [], "P")).toEqual(EMPTY);
  expect(run).toHaveBeenCalledTimes(3);
});

test("fails closed if a game disappears during parsing, or final eligibility cannot be verified", async () => {
  const { service, game, games, rows, run } = fixture();
  const target = game(4), candidate = game(5, B);
  run.mockImplementationOnce(async () => { rows.delete(target._id); return [layout]; });
  expect(await service.compare([target], [candidate], "P")).toEqual({ target: [], candidate: [layout] });
  expect(games.find.mock.calls[0][0].$or[1]).toMatchObject({
    _id: candidate._id, "replayFile.storedAt": candidate.date, "replayFile.sizeBytes": 5,
  });
  games.find.mockImplementationOnce(() => { throw new Error("private database message"); });
  expect(await service.compare([], [candidate], "P")).toEqual(EMPTY);
});

test("missing keys, malformed identities, unsupported race and invalid archive markers never reach object storage", async () => {
  const { service, game, games, send, rows } = fixture();
  const a = game(1), b = game(2);
  await service.compare([{ ...a, _id: { $ne: null } }, { ...a, replayFile: {} }, game(3, "bad-toon")], [], "P");
  await service.compare([a], [], "random");
  expect(games.findOne).not.toHaveBeenCalled();
  rows.get(a._id).replayFile.sizeBytes = 2097153;
  rows.get(b._id).replayFile.storedAt = null;
  expect(await service.compare([a], [b], "P")).toEqual(EMPTY);
  expect(send).not.toHaveBeenCalled();
});

test.each([
  ["short stream", [1, 2, 3]],
  ["stream exceeds marker", [1, 2, 3, 4, 5, 6]],
  ["invalid MPQ", [1, 2, 3, 4, 5]],
  ["wrong digest", [0x4d, 0x50, 0x51, 0x1b, 99]],
  ["wrong content range", [0x4d, 0x50, 0x51, 0x1b, 5], "bytes 0-4/6"],
])("rejects %s before parsing and closes the stream", async (_, data, ContentRange = undefined) => {
  const { service, game, send, run } = fixture();
  const Body = Readable.from([Buffer.from(data)]);
  send.mockResolvedValueOnce({ Body, ContentLength: 5, ContentRange });
  expect(await service.compare([game(5)], [], "T")).toEqual(EMPTY);
  expect(Body.destroyed).toBe(true);
  expect(run).not.toHaveBeenCalled();
});

test("storage and parser failures stay isolated, malformed output cannot enter the cache", async () => {
  const { service, game, send, run } = fixture();
  const input = [game(6)];
  send.mockRejectedValueOnce(new Error("private object key"));
  run.mockRejectedValueOnce(new Error("private parser error")).mockResolvedValueOnce([layout, layout])
    .mockResolvedValueOnce([{ ...layout, changes: [{ slot: 99 }] }]);
  for (let i = 0; i < 4; i++) expect(await service.compare(input, [], "Terran")).toEqual(EMPTY);
  expect(await service.compare(input, [], "Terran")).toEqual({ target: [layout], candidate: [] });
  expect(send).toHaveBeenCalledTimes(5);
});

test("a stalled stream releases the process-wide parser slot after timeout", async () => {
  const { service, game, send, run } = fixture({ readMs: 20 });
  const Body = new PassThrough();
  send.mockResolvedValueOnce({ Body, ContentLength: 5 });
  const pending = service.compare([game(3)], [], "Zerg");
  const second = fixture();
  await expect(second.service.compare([second.game(5)], [], "P")).rejects.toMatchObject({
    code: "group_layout_busy", status: 503,
  });
  expect(await pending).toEqual(EMPTY);
  expect(Body.destroyed).toBe(true);
  expect(run).not.toHaveBeenCalled();
  expect(await second.service.compare([second.game(6)], [], "P")).toEqual({ target: [layout], candidate: [] });
});
