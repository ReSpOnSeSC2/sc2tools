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

test.each([
  ["the daily check", new Date("2026-12-01"), { pulseCharacterId: "9001", pulseIdConfirmedAt: FETCHED, mmr: 5600, mmrFetchedAt: FETCHED, leagueId: 6 }],
  ["an upload", null, { mmr: 4700, leagueId: 5 }],
])("a rating that %s stores while the games are counted stays", async (_who, mmrFetchedAt, stored) => {
  const write = db.opponents.updateOne.bind(db.opponents);
  jest.spyOn(db.opponents, "updateOne").mockImplementationOnce(async (...args) => {
    await write({ userId: "u1" }, { $set: stored });
    return write(...args);
  });
  expect(await recounted({ pulseCharacterId: "9002", mmr: 5600, mmrFetchedAt }, [{}])).toMatchObject({ ...stored, gameCount: 1 });
});

test("the row is read and written in the transaction of a replay correction", async () => {
  const session = db.client.startSession(), calls = ["findOne", "updateOne"].map((method) => jest.spyOn(db.opponents, method));
  await recounted({ mmr: 4500 }, [replay(4100, 4)], session);
  await session.endSession();
  const [[read], writes] = calls.map((spy) => spy.mock.calls);
  for (const call of [read, ...writes]) expect(call.at(-1).session).toBe(session);
  expect(writes).toHaveLength(3);
});
