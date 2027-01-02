// @ts-nocheck
"use strict";

const { MongoMemoryServer } = require("mongodb-memory-server");
const { MongoClient } = require("mongodb");
const { startFingerprintIndexes } = require("../src/db/corpusIndexes");
const { nameHistory, nameHistories, normalizedName, readable } = require("../src/services/opponentPreviousName");

const TOON = "1-S2-1-12345", OTHER = "1-S2-1-54321";
let server, db, client;
const lookup = current => nameHistory(db, TOON, current);
const stamp = i => new Date(100000 * i).toISOString();
const record = (name, games, first, last = first) => ({ name, games, firstSeen: stamp(first), lastSeen: stamp(last) });

function game(i, name, self = false) {
  const pulseId = self ? OTHER : TOON;
  return { userId: "uploader-" + i, gameId: "replay-" + i, date: new Date(100000 * i),
    myRace: "T", myToonHandle: self ? TOON : OTHER, myDisplayName: self ? name : "Wrong",
    myPlaySignature: { version: 3 }, playerCount: 2, matchFormat: "1v1",
    opponent: { pulseId, toonHandle: pulseId, displayName: self ? "Wrong" : name,
      race: "Protoss", revealedName: "Wrong", pulseCharacterId: "12345" } };
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  client = await MongoClient.connect(server.getUri());
  db = { games: client.db().collection("games"), communityReports: client.db().collection("reports") };
  await db.games.createIndex({ "opponent.pulseId": 1, userId: 1, date: -1 });
  await startFingerprintIndexes(db, null);
});
afterAll(async () => { await client?.close(); await server?.stop(); });
beforeEach(async () => {
  await Promise.all([db.games.deleteMany({}), db.communityReports.deleteMany({})]);
});

test("groups each historical name across races and positions with the most recent spelling first", async () => {
  await db.games.insertMany([game(1, "[Clan]Pilot"), game(2, "ＰＩＬＯＴ", true), game(3, "llIIIi1"),
    game(4, "Ｉｌ１｜", true), game(5, "Player 1"), game(6, "Anonymous"), game(7, "Unknown"),
    game(8, "Private\u200b"), game(9, "1-S2-1-123"), game(10, "[Clan]ll|"),
    game(11, "Gamma"), game(12, "Delta", true), game(13, "PILOT")]);
  expect(await lookup("llllllllllll")).toEqual({ names: [
    record("PILOT", 3, 1, 13), record("Delta", 1, 12), record("Gamma", 1, 11),
  ], incomplete: false });
  expect(await lookup("[New]Ｐｉｌｏｔ")).toEqual({ names: [record("Delta", 1, 12), record("Gamma", 1, 11)], incomplete: false });
  expect(normalizedName(readable(" [TAG]Ｐｉｌｏｔ "))).toBe("pilot");
});

test("a name is given without its BattleTag number, and not at all when it still holds a number sign", async () => {
  await db.games.insertMany([game(1, "Ember#1234"), game(2, "Ember", true), game(3, "Em#12ber"), game(4, "Two#Parts"),
    game(5, "Ash\uFF0377"), game(6, "IIII#1234"), game(7, "#1234")]);
  expect(await lookup("llllllllllll")).toEqual({ names: [record("Ash", 1, 5), record("Ember", 2, 1, 2)], incomplete: false });
  // The current name is recognised in either form.
  expect((await lookup("Ember#987")).names).toEqual([record("Ash", 1, 5)]);
});

test("one recorded name followed by four barcode games remains a dated historical observation", async () => {
  await db.games.insertMany([game(1, "OldName"), ...[2, 3, 4, 5].map(i => game(i, "llllllllllll"))]);
  expect(await lookup("llllllllllll")).toEqual({ names: [record("OldName", 1, 1)], incomplete: false });
});

test("a barcode contradicts a readable name on the same game, an unknown label does not", async () => {
  await db.games.insertMany([
    game(1, "Disputed"), { ...game(2, "[Tag] llllII", true), date: game(1).date },
    game(3, "Pilot"), { ...game(4, "Unknown", true), date: game(3).date },
  ]);
  expect(await lookup()).toEqual({ names: [record("Pilot", 1, 3)], incomplete: false });
});

test("includes older player observations without a race or a play signature", async () => {
  const legacy = game(1, "Archive", true);
  delete legacy.myRace;
  delete legacy.myPlaySignature;
  await db.games.insertMany([legacy, game(2, "Newer")]);
  expect(await lookup()).toEqual({ names: [record("Newer", 1, 2), record("Archive", 1, 1)], incomplete: false });
});

test("deduplicates uploads by game, SHA and both seats, suppressing only the disputed match", async () => {
  const replayFile = { sha256: "f".repeat(64) };
  await db.games.insertMany([
    { ...game(1, "Pilot"), replayFile }, { ...game(2, "Pilot"), replayFile },
    game(3, "Pilot"), { ...game(4, "Pilot"), gameId: "replay-3" },
    game(5, "Pilot"), { ...game(6, "Pilot", true), date: game(5).date },
  ]);
  expect(await lookup()).toEqual({ names: [record("Pilot", 3, 2, 5)], incomplete: false });
  await db.games.insertOne({ ...game(7, "Spoof"), replayFile });
  expect(await lookup()).toEqual({ names: [record("Pilot", 2, 4, 5)], incomplete: false });
});

test("transitively conflicting copies cannot be rescued by excluding the current name first", async () => {
  const replayFile = { sha256: "d".repeat(64) };
  await db.games.insertMany([
    game(1, "Current"), { ...game(2, "Old"), replayFile },
    { ...game(3, "Old", true), replayFile, gameId: "replay-1" }, game(4, "Unaffected"),
  ]);
  expect(await lookup("Current")).toEqual({ names: [record("Unaffected", 1, 4)], incomplete: false });
});

test("ignores mismatched raw toon, self-match, unrelated shared character ID and ineligible contributions", async () => {
  const invalid = [{ excluded: true }, { _deleted: true }, { _deletionPending: true },
    { isResumedFromReplay: true }, { playerCount: 4 }, { matchFormat: "2v2" }, { userId: "" },
    { playSignatureSha256: "a".repeat(64), replayFile: { sha256: "b".repeat(64) } }];
  const mismatch = game(80, "Mismatch"), unrelated = game(81, "Other");
  mismatch.opponent.toonHandle = OTHER;
  unrelated.opponent.pulseId = unrelated.opponent.toonHandle = "1-S2-1-100";
  await db.games.insertMany([...invalid.flatMap((extra, i) => [false, true].map(self =>
    ({ ...game(i, "Excluded", self), ...extra }))), mismatch, unrelated, { ...game(82, "Self"), myToonHandle: TOON }]);
  expect(await lookup()).toEqual({ names: [], incomplete: false });
  await db.games.insertOne(game(100, "Pilot", true));
  expect(await lookup()).toEqual({ names: [record("Pilot", 1, 100)], incomplete: false });
});

test("rechecks the latest moderation decision for every character in a single batched read", async () => {
  await db.games.insertMany([{ ...game(1, "Pilot"), myDisplayName: "OtherName" },
    { ...game(2, "Pilot", true), opponent: { ...game(2, "", true).opponent, displayName: "OtherName" } }]);
  const report = { targetType: "opponent", targetId: TOON, resolution: "remove" };
  await db.communityReports.insertOne({ ...report, resolvedAt: new Date(1) });
  const find = jest.spyOn(db.games, "find"), moderation = jest.spyOn(db.communityReports, "aggregate");
  try {
    const { histories, incomplete } = await nameHistories(db, [TOON, OTHER, TOON]);
    expect(incomplete).toBe(false);
    expect(histories.has(TOON)).toBe(false);
    expect(histories.get(OTHER)).toEqual([record("OtherName", 2, 1, 2)]);
    expect(find).toHaveBeenCalledTimes(2);
    expect(moderation).toHaveBeenCalledTimes(1);
  } finally {
    find.mockRestore();
    moderation.mockRestore();
  }
  expect(await lookup()).toEqual({ names: [], incomplete: false, removed: true });
  await db.communityReports.insertOne({ ...report, resolution: "dismiss", resolvedAt: new Date(2) });
  expect(await lookup()).toEqual({ names: [record("Pilot", 2, 1, 2)], incomplete: false });
});

test("uses the legacy player index only while the new index is unavailable and flags incomplete history", async () => {
  const legacy = game(1, "Earlier", true);
  delete legacy.myPlaySignature;
  await db.games.insertMany([legacy, game(2, "Pilot", true), game(3, "Pilot")]);
  await db.games.dropIndex("games_name_history_player");
  try {
    expect(await lookup()).toEqual({ names: [record("Pilot", 2, 2, 3)], incomplete: true });
    await db.games.dropIndex("games_fingerprint_player");
    expect(await lookup()).toEqual({ names: [], incomplete: true });
  }
  finally { await startFingerprintIndexes(db, null); }
  expect(await lookup()).toEqual({ names: [record("Pilot", 2, 2, 3), record("Earlier", 1, 1)], incomplete: false });
});

test("moderation failure discards partial results and reports incomplete", async () => {
  await db.games.insertOne(game(1, "Pilot"));
  const failed = { games: db.games, communityReports: { aggregate: () => { throw Error("unavailable"); } } };
  expect(await nameHistory(failed, TOON)).toEqual({ names: [], incomplete: true });
  expect(await lookup()).toEqual({ names: [record("Pilot", 1, 1)], incomplete: false });
});

test("moderation removal remains visible to the caller when a seat read fails", async () => {
  const games = { find: () => { throw Error("interrupted"); } };
  await db.communityReports.insertOne({
    targetType: "opponent", targetId: TOON, resolution: "remove", resolvedAt: new Date(1),
  });
  expect(await nameHistory({ ...db, games }, TOON)).toEqual({ names: [], incomplete: true, removed: true });
});

test("a failed batch cannot leak partial observations or erase a separate complete batch", async () => {
  const ids = Array.from({ length: 32 }, (_, i) => "1-S2-1-" + (3000 + i));
  const fake = { communityReports: db.communityReports, games: {
    find(filter) {
      const self = !!filter.myToonHandle;
      const first = (filter.myToonHandle ?? filter["opponent.pulseId"]).$in[0];
      return (async function* () {
        if (!self) yield { ...game(1, "Observed"), opponent: { pulseId: first, displayName: "Observed" } };
        if (first === ids[0] && self) throw Error("cursor interrupted");
      })();
    },
  } };
  const result = await nameHistories(fake, ids);
  expect(result.incomplete).toBe(true);
  expect(result.histories.has(ids[0])).toBe(false);
  expect(result.histories.get(ids[16])).toEqual([record("Observed", 1, 1)]);
});

test("rejects invalid handles before querying", async () => {
  const games = { find: jest.fn() };
  const result = await nameHistories({ ...db, games }, ["0-S2-0-0", "pulse-12345", null, { $ne: null }]);
  expect(result.histories.size).toBe(0);
  expect(games.find).not.toHaveBeenCalled();
});

test("streams older aliases beyond 1024 recent names and never limits distinct history to five", async () => {
  const older = Array.from({ length: 7 }, (_, i) => game(i + 1, "Archive" + (i + 1)));
  const recent = Array.from({ length: 1100 }, (_, i) => game(i + 8, "Current"));
  await db.games.insertMany([...recent.reverse(), ...older]);
  const names = older.map((_, i) => record("Archive" + (i + 1), 1, i + 1)).reverse();
  expect(await lookup()).toEqual({ names: [record("Current", 1100, 8, 1107), ...names], incomplete: false });
  expect(await lookup("Current")).toEqual({ names, incomplete: false });
});
