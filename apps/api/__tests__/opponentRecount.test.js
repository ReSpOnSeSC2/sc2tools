// @ts-nocheck
"use strict";

/**
 * Counting a barcode's games again, after one was hidden, shown, deleted or
 * corrected: whose rating, league, id and name its row has then.
 *
 * Invariants:
 *   - the newest replay decides. Where it says none, the row keeps what it
 *     has, if SC2Pulse gave that for the id the row keeps, or if one of the
 *     games that are left has it. Otherwise an older replay decides
 *   - an id that goes takes along what SC2Pulse gave for it
 *   - a readable name's row takes the newest game's, as it always did
 *
 * Every name and number is made up.
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { OpponentRecount } = require("../src/services/opponentRecount");
const { BARCODE, HANDLE } = require("./helpers/barcodeAndMate");

const FETCHED = new Date("2026-12-30");

let mongo;
let db;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "opponent_recount_test" });
});
afterAll(async () => { await db?.close(); await mongo?.stop(); });
beforeEach(async () => { await db.opponents.deleteMany({}); await db.games.deleteMany({}); });
afterEach(() => jest.restoreAllMocks());

const replay = (mmr, leagueId) => ({ mmr, mmrSource: "replay", leagueId });
const lookedUp = (mmr, leagueId) => ({ mmr, mmrSource: "pulse", leagueId, leagueLookupAttempted: true });
const hidden = (opponent) => ({ ...opponent, isHidden: true });

/** The row after its games, here from the oldest to the newest, were counted again. */
async function recounted(row, games, session) {
  await db.opponents.insertOne({ userId: "u1", pulseId: HANDLE, toonHandle: HANDLE, displayNameSample: BARCODE, pulseCharacterId: "9001", gameCount: 9, ...row });
  await db.games.insertMany(games.map(({ isHidden, ...opponent }, i) => ({
    userId: "u1", gameId: `g${i}`, date: new Date(Date.UTC(2026, 10, i + 1)), excluded: Boolean(isHidden),
    opponent: { pulseId: HANDLE, displayName: row.displayNameSample || BARCODE, pulseCharacterId: "9001", ...opponent },
  })));
  await new OpponentRecount(db, null).recount("u1", HANDLE, session);
  return db.opponents.findOne({ userId: "u1" });
}

test.each([
  ["an older replay's, when the game it came from is hidden", { mmr: 4500, leagueId: 5 }, [replay(4100, 4), hidden(replay(4500, 5))], { mmr: 4100, leagueId: 4 }],
  ["none, when no other replay says one", { mmr: 4500, leagueId: 5 }, [{}, hidden(replay(4500, 5))], { mmr: null, leagueId: null }],
  ["the one it has, when SC2Pulse gave it for a game that is left", { mmr: 5600, leagueId: 6 }, [replay(4100, 4), lookedUp(5600, 6), {}], { mmr: 5600, leagueId: 6 }],
  ["the rating SC2Pulse gave the row itself, and a league only from a game", { mmr: 5300, mmrFetchedAt: FETCHED, leagueId: 5 }, [replay(4100, 4), {}], { mmr: 5300, leagueId: 4 }],
  ["the newest replay's, whatever it had", { mmr: 5600, mmrFetchedAt: FETCHED, leagueId: 6 }, [lookedUp(5600, 6), replay(4500, 5)], { mmr: 4500, leagueId: 5 }],
  ["a replay's, when it had none", {}, [replay(4100, 4), lookedUp(5600, 6)], { mmr: 4100, leagueId: 4 }],
])("a barcode gets the rating and league of %s", async (_whose, row, games, expected) => {
  const gameCount = games.filter((game) => !game.isHidden).length;
  expect(await recounted(row, games)).toMatchObject({ ...expected, pulseCharacterId: "9001", gameCount });
});

describe("when the games name another id", () => {
  const WRONG = { pulseCharacterId: "9002", mmr: 5600, mmrFetchedAt: FETCHED, revealedName: "Talonveil", revealedNameCheckedAt: FETCHED };
  const GONE = { pulseCharacterId: "9001", mmrFetchedAt: null, revealedName: "", revealedNameCheckedAt: null };

  test.each([
    ["the old one goes with what SC2Pulse gave for it", {}, [replay(4100, 4), {}], { ...GONE, mmr: 4100 }],
    ["that rating goes also where no replay says one", {}, [{}], { ...GONE, mmr: null }],
    ["a rating that came from a game stays", { mmr: 4000, mmrFetchedAt: null }, [replay(4000, 4), replay(4100, 4), {}], { ...GONE, mmr: 4000 }],
    ["one that SC2Pulse confirmed stays, and all that came with it", { pulseIdConfirmedAt: FETCHED }, [{}], WRONG],
    ["a row that had none loses nothing", { pulseCharacterId: "" }, [{}], { ...WRONG, pulseCharacterId: "9001" }],
  ])("%s", async (_what, row, games, expected) => {
    expect(await recounted({ ...WRONG, ...row }, games)).toMatchObject(expected);
  });

  test("nothing changes while the newest of them names none", async () => {
    expect(await recounted(WRONG, [{ pulseCharacterId: null }])).toMatchObject({ ...WRONG, gameCount: 1 });
  });

  test("the row of a readable name has the newest game's rating and keeps the rest", async () => {
    const expected = { ...WRONG, pulseCharacterId: "9001", mmr: 5900, leagueId: 6 };
    expect(await recounted({ ...WRONG, displayNameSample: "Nimbus" }, [replay(4100, 4), lookedUp(5900, 6)])).toMatchObject(expected);
  });
});

describe("while the games are counted", () => {
  const ROW = { pulseCharacterId: "9002", mmr: 5600, mmrFetchedAt: new Date("2026-12-01") };
  const CONFIRMED = { pulseIdConfirmedAt: new Date("2026-12-29") }, OWN = { pulseCharacterId: "9001", ...CONFIRMED };
  const NEW = { mmr: 5650, mmrFetchedAt: FETCHED }, NONE = { mmr: null, mmrFetchedAt: null };
  const OF_HIDDEN = { mmr: 4500, mmrFetchedAt: null }, WITH_HIDDEN = [replay(4100, 4), {}, hidden(replay(4500, 5))];

  /** The row at the end, when something is stored on it, and a game with it, between its reading and the first write. */
  async function interrupted(row, games, meanwhile, game) {
    const write = db.opponents.updateOne.bind(db.opponents);
    jest.spyOn(db.opponents, "updateOne").mockImplementationOnce(async (...args) => {
      if (game) await db.games.insertOne({ userId: "u1", gameId: "new", date: new Date("2026-12-30"), opponent: { pulseId: HANDLE, displayName: BARCODE, ...game } });
      await write({ userId: "u1" }, { $set: meanwhile });
      return write(...args);
    });
    return recounted(row, games);
  }

  test.each([
    ["the right id with its rating: both stay", ROW, [{}], { ...OWN, ...NEW }, { ...OWN, ...NEW }],
    ["the right id alone: the rating comes from a replay", ROW, [replay(4100, 4)], { ...OWN, ...NONE }, { ...OWN, mmr: 4100 }],
    ["that the row's own id is right: its rating stays", ROW, [{}], CONFIRMED, { ...ROW, ...CONFIRMED }],
    ["that, and the rating came from a hidden game: it goes", { ...ROW, ...OF_HIDDEN }, WITH_HIDDEN, CONFIRMED, { ...ROW, ...CONFIRMED, mmr: 4100, mmrFetchedAt: null }],
    ["a new rating for a confirmed id: it stays", { ...OWN, ...OF_HIDDEN }, WITH_HIDDEN, NEW, { ...OWN, ...NEW }],
    ["one with the very number that the row had: it stays", { ...OWN, ...OF_HIDDEN }, WITH_HIDDEN, { mmr: 4500, mmrFetchedAt: FETCHED }, { ...OWN, mmr: 4500, mmrFetchedAt: FETCHED }],
    ["a new rating for the id that goes: both go", ROW, [{}], NEW, { pulseCharacterId: "9001", ...NONE }],
  ])("SC2Pulse's word is stored, %s", async (_what, row, games, meanwhile, expected) => {
    expect(await interrupted(row, games, meanwhile)).toMatchObject(expected);
  });

  test.each([
    ["an id and a rating", { pulseCharacterId: "" }, { pulseCharacterId: "9003", ...NEW }, { pulseCharacterId: "9003", mmr: 5650, mmrSource: "pulse" }],
    ["an id alone", { pulseCharacterId: "" }, { pulseCharacterId: "9003" }, { pulseCharacterId: "9003" }],
    ["a league alone", { leagueId: 4 }, { leagueId: 5 }, { pulseCharacterId: "9001", leagueId: 5 }],
  ])("a game comes in with %s, and is counted too", async (_what, row, brought, game) => {
    expect(await interrupted(row, [{}], brought, game)).toMatchObject({ ...brought, gameCount: 2 });
  });

  test("a row that never stays as it was read is given up after three tries", async () => {
    const write = db.opponents.updateOne.bind(db.opponents);
    let mmr = 5000;
    const writes = jest.spyOn(db.opponents, "updateOne").mockImplementation(async (...args) => {
      await write({ userId: "u1" }, { $set: { mmr: (mmr += 1), mmrFetchedAt: FETCHED } });
      return write(...args);
    });
    expect(await recounted(ROW, [{}])).toMatchObject({ pulseCharacterId: "9002", mmr, mmrFetchedAt: FETCHED, gameCount: 1 });
    expect(writes).toHaveBeenCalledTimes(6);
  });
});

test("the row is read and written in the transaction of a replay correction", async () => {
  const session = db.client.startSession(), calls = ["findOne", "updateOne"].map((method) => jest.spyOn(db.opponents, method));
  await recounted({ mmr: 4500 }, [replay(4100, 4)], session);
  await session.endSession();
  const [[read], writes] = calls.map((spy) => spy.mock.calls);
  for (const call of [read, ...writes]) expect(call.at(-1).session).toBe(session);
  expect(writes).toHaveLength(2);
});
