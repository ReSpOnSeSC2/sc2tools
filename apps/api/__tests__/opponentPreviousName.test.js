// @ts-nocheck
"use strict";

const { MongoMemoryServer } = require("mongodb-memory-server");
const { MongoClient } = require("mongodb");
const { startFingerprintIndexes } = require("../src/db/corpusIndexes");
const { previousName } = require("../src/services/opponentPreviousName");

const TOON = "1-S2-1-12345", OTHER = "1-S2-1-54321";
let server, db, client;
const lookup = () => previousName(db, TOON);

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

test("reports one exact historical label across races and positions without a signature on old opponent rows", async () => {
  await db.games.insertMany([game(1, "[Clan]Pilot"), game(2, "PILOT", true), game(3, "llIIIi1"),
    game(4, "Ｉｌ１｜", true), game(5, "Player 1"), game(6, "Anonymous"), game(7, "Unknown"),
    game(8, "Private\u200b"), game(9, "1-S2-1-123"), game(10, "[Clan]ll|")]);
  expect(await lookup()).toEqual({ name: "PILOT", source: "previous_name", games: 2 });
  await db.games.insertOne(game(11, "ConflictingAlias", true));
  expect(await lookup()).toBeNull();
});

test("deduplicates repeated uploads by game, SHA, and both perspectives of a match", async () => {
  const replayFile = { sha256: "f".repeat(64) };
  await db.games.insertMany([
    { ...game(1, "Pilot"), replayFile }, { ...game(2, "Pilot"), replayFile },
    game(3, "Pilot"), { ...game(4, "Pilot"), gameId: "replay-3" },
    game(5, "Pilot"), { ...game(6, "Pilot", true), date: game(5).date },
  ]);
  expect(await lookup()).toEqual({ name: "Pilot", source: "previous_name", games: 3 });
  await db.games.insertOne({ ...game(7, "Spoof"), replayFile });
  expect(await lookup()).toBeNull();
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
  expect(await lookup()).toBeNull();
  await db.games.insertOne(game(100, "Pilot", true));
  expect(await lookup()).toEqual({ name: "Pilot", source: "previous_name", games: 1 });
});

test("always rechecks current moderator action and fails closed without a usable index", async () => {
  await db.games.insertOne(game(1, "Pilot"));
  const report = { targetType: "opponent", targetId: TOON, resolution: "remove" };
  await db.communityReports.insertOne({ ...report, resolvedAt: new Date(1) });
  expect(await lookup()).toBeNull();
  await db.communityReports.insertOne({ ...report, resolution: "dismiss", resolvedAt: new Date(2) });
  expect(await lookup()).toEqual({ name: "Pilot", source: "previous_name", games: 1 });
  await db.games.dropIndex("games_fingerprint_player");
  try { expect(await lookup()).toBeNull(); }
  finally { await startFingerprintIndexes(db, null); }
});

test("rejects invalid identifiers before querying and abstains from partial evidence", async () => {
  const games = { find: jest.fn() };
  for (const id of ["0-S2-0-0", "pulse-12345", null, { $ne: null }]) expect(await previousName({ ...db, games }, id)).toBeNull();
  expect(games.find).not.toHaveBeenCalled();
  await db.games.insertMany(Array.from({ length: 1025 }, (_, i) => game(i, "Pilot")));
  expect(await lookup()).toBeNull();
});
