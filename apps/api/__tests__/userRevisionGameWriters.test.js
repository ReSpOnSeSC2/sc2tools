// @ts-nocheck
"use strict";
const { MongoMemoryServer } = require("mongodb-memory-server");
const { connect } = require("../src/db/connect");
const { UserRevision } = require("../src/util/userRevision");
const { GamesService } = require("../src/services/games");
const { PerGameComputeService } = require("../src/services/perGameCompute");
const { OpponentsService } = require("../src/services/opponents");
const { gameStampAdmission } = require("../src/services/opponentGameStamps");
const { gameStatsWritesFor } = require("../src/services/gameStatsWrites");
let mongo, db, revisions;
const game = (overrides = {}) => ({ gameId: "game", date: new Date(), result: "Victory", myRace: "Protoss", map: "Site Delta LE", durationSec: 600,
  opponent: { race: "Zerg", pulseId: "opponent" }, ...overrides });
beforeAll(async () => { mongo = await MongoMemoryServer.create(); db = await connect({ uri: mongo.getUri(), dbName: "revision_game_writers" }); });
afterAll(async () => { await db.close(); await mongo.stop(); });
beforeEach(async () => {
  jest.restoreAllMocks(); await db.games.deleteMany({}); await db.users.deleteMany({});
  await db.users.insertOne({ userId: "a" }); revisions = new UserRevision(db.users, { enabled: true });
});
test("insert, existing-row reupload and quarantine retire real chart inputs without io", async () => {
  const games = new GamesService(db, { userRevision: revisions });
  for (const operation of [() => games.upsert("a", game()), () => games.upsert("a", game({ macroScore: 88 })),
    () => games.quarantineResumedReplay("a", game())]) {
    const before = await revisions.snapshot("a"); await operation(); expect(revisions.current(before)).toBe(false);
  }
  expect((await db.users.findOne({ userId: "a" })).dataRev).toBe(3);
  expect(await db.games.findOne({ userId: "a", gameId: "game" })).toMatchObject({ macroScore: 88, isResumedFromReplay: true });
});
test("both opponent writes join the team reparse fence and retire one owner revision", async () => {
  const games = new GamesService(db, { userRevision: revisions });
  await db.games.insertOne({ ...game(), userId: "a" });
  await db.opponents.insertOne({ userId: "a", pulseId: "opponent", gameCount: 1 });
  const before = await revisions.snapshot("a");
  const writes = [];
  for (const method of ["deleteOne", "updateOne"]) {
    const original = db.opponents[method].bind(db.opponents);
    jest.spyOn(db.opponents, method).mockImplementation(async (...args) => {
      writes.push([method, args[0].pulseId, revisions.owners.get("a").active, revisions.counters.revision_bump]);
      return original(...args);
    });
  }
  await games.upsert("a", game({
    matchFormat: "team", playerCount: 3, opponent: { pulseId: "rival", race: "Terran" },
    playerBuildOrders: [
      { pid: 1, side: "me", teamId: 1, name: "Owner", race: "Protoss" },
      { pid: 2, side: "other", teamId: 1, name: "Ally", race: "Zerg" },
      { pid: 3, side: "opp", teamId: 2, name: "Rival", race: "Terran" },
    ],
  }));
  expect(writes).toEqual([["deleteOne", "opponent", 2, 0], ["updateOne", "rival", 2, 0]]);
  expect(revisions.current(before)).toBe(false);
  expect((await db.users.findOne({ userId: "a" })).dataRev).toBe(1);
});
test("an upsert's lost acknowledgement preserves its rejection and retires the committed row", async () => {
  const games = new GamesService(db, { userRevision: revisions }); const original = db.games.updateOne.bind(db.games), error = new Error("unknown commit");
  await db.games.insertOne({ ...game(), userId: "a" });
  jest.spyOn(db.games, "updateOne").mockImplementationOnce(async (...args) => { await original(...args); throw error; });
  const before = await revisions.snapshot("a"); await expect(games.upsert("a", game({ macroScore: 83 }))).rejects.toBe(error);
  expect(await db.games.countDocuments({ userId: "a" })).toBe(1); expect(revisions.current(before)).toBe(false);
  expect((await db.games.findOne({ userId: "a" })).macroScore).toBe(83);
  expect((await db.users.findOne({ userId: "a" })).dataRev).toBe(1);
});
test("quarantine's partial bulk transition retires even when the driver rejects", async () => {
  const games = new GamesService(db, { userRevision: revisions }); await db.games.insertOne({ ...game(), userId: "a" });
  const original = db.games.updateMany.bind(db.games), error = new Error("partial quarantine");
  jest.spyOn(db.games, "updateMany").mockImplementationOnce(async (...args) => { await original(...args); throw error; });
  const before = await revisions.snapshot("a"); await expect(games.quarantineResumedReplay("a", game())).rejects.toBe(error);
  expect((await db.games.findOne({ userId: "a" })).isResumedFromReplay).toBe(true); expect(revisions.current(before)).toBe(false);
});
test("macro slim commit survives later detail failure and always retires old means/leak filters", async () => {
  await db.games.insertOne({ ...game(), userId: "a" }); const error = new Error("details unavailable");
  const compute = new PerGameComputeService(db, { userRevision: revisions, gameDetails: { upsert: async () => { throw error; } } });
  const before = await revisions.snapshot("a");
  await expect(compute.writeMacroBreakdown("a", "game", { macroScore: 73, top3Leaks: [{ name: "Supply Blocked" }], breakdown: {} })).rejects.toBe(error);
  expect(await db.games.findOne({ userId: "a" })).toMatchObject({ macroScore: 73, top3Leaks: [{ name: "Supply Blocked" }] });
  expect(revisions.current(before)).toBe(false);
});
test("swallowed region/identity write failures still retire filter membership", async () => {
  await db.games.insertOne({ ...game(), userId: "a" });
  const opponents = new OpponentsService(db, Buffer.alloc(32), { userRevision: revisions });
  const admission = await gameStampAdmission(gameStatsWritesFor(db), "a", undefined, true);
  for (const [method, collectionMethod, args] of [
    ["_stampGameRegion", "updateOne", ["a", "game", {}, { region: "EU" }, admission]],
    ["_backfillGameIdentity", "updateMany", ["a", "opponent", { region: "NA", pulseCharacterId: "123" }, admission]],
  ]) {
    const original = db.games[collectionMethod].bind(db.games); const before = await revisions.snapshot("a");
    const spy = jest.spyOn(db.games, collectionMethod).mockImplementationOnce(async (...input) => { await original(...input); throw new Error("lost stamp ack"); });
    await opponents[method](...args); spy.mockRestore(); expect(revisions.current(before)).toBe(false);
  }
  expect((await db.games.findOne({ userId: "a" })).opponent.region).toBe("NA");
});
test("disabled real writers add no revision command and retain legacy outcomes", async () => {
  const disabled = new UserRevision(db.users, { enabled: false }); const spy = jest.spyOn(db.users, "findOneAndUpdate");
  const games = new GamesService(db, { userRevision: disabled });
  expect(await games.upsert("a", game())).toBe(true); expect(await games.upsert("a", game())).toBe(false);
  expect(spy).not.toHaveBeenCalled(); expect((await db.users.findOne({ userId: "a" })).dataRev).toBeUndefined();
});
