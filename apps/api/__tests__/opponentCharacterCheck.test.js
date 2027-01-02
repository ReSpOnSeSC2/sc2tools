// @ts-nocheck
"use strict";

/**
 * A barcode's stored SC2Pulse id is its own, and so are its rating and name.
 *
 * Two players share one barcode spelling (helpers/barcodeAndMate.js). A row
 * from the time of the name search holds the other one's character id,
 * rating and name. Everything runs for real except SC2Pulse, which is a
 * stand-in for its HTTP answers.
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { OpponentsService } = require("../src/services/opponents");
const { PulseDirectoryService } = require("../src/services/pulseDirectory");
const { PulseMmrService } = require("../src/services/pulseMmr");
const { buildPulseResolver } = require("../src/services/pulseResolver");
const { checkCharacterIds, NOBODY_FOR_MS } = require("../src/services/opponentCharacterCheck");
const { GdprService } = require("../src/services/gdpr");
const { OpponentRecount } = require("../src/services/opponentRecount");
const {
  BARCODE, HANDLE, MATES_HANDLE, OWN, MATE, HOUR_MS, DAY_MS, sc2pulse, withNobody, interrupted, exactRequests, isDown,
} = require("./helpers/barcodeAndMate");

/** The first player's row once SC2Pulse was asked and the games have the id too. */
const RIGHT = { pulseCharacterId: "9001", mmr: 3400, revealedName: "", pulseIdConfirmedAt: expect.any(Date) };

let mongo;
let db;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "opponent_character_check_test" });
});
afterAll(async () => { await db?.close(); await mongo?.stop(); });
const empty = async () => { for (const name of ["opponents", "games", "pulseAccounts"]) await db[name].deleteMany({}); };
beforeEach(empty);
afterEach(() => jest.restoreAllMocks());

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
beforeEach(() => jest.clearAllMocks());

function serviceWith(fetchImpl) {
  const pulseDirectory = new PulseDirectoryService(db);
  return new OpponentsService(db, Buffer.alloc(32, 1), {
    pulseDirectory, logger, pulseMmr: new PulseMmrService({ fetchImpl }),
    pulseResolver: buildPulseResolver({ fetchImpl, directory: pulseDirectory }),
  });
}

/** The row and a game as the name search left them: with the team mate's id. */
async function seed(row = {}, game = {}) {
  await db.opponents.insertOne({
    userId: "u1", pulseId: HANDLE, toonHandle: HANDLE, displayNameSample: BARCODE, race: "T", region: "EU",
    pulseCharacterId: String(MATE.id), mmr: MATE.rating, mmrFetchedAt: new Date("2026-12-30"), revealedName: "Talonveil",
    gameCount: 1, wins: 1, losses: 0, firstSeen: new Date("2026-12-01"), lastSeen: new Date("2026-12-01"), ...row,
  });
  await db.games.insertOne({
    userId: "u1", gameId: "old-game", date: new Date("2026-12-01"),
    opponent: { pulseId: HANDLE, displayName: BARCODE, pulseCharacterId: String(MATE.id), ...game },
  });
}
/** Another opponent of the same user, by default the team mate under the first player's id. */
const addRow = (row) => db.opponents.insertOne({
  userId: "u1", pulseId: MATES_HANDLE, toonHandle: MATES_HANDLE, displayNameSample: BARCODE, race: "T", region: "EU",
  pulseCharacterId: "9001", gameCount: 1, ...row,
});
const storedRow = (pulseId = HANDLE) => db.opponents.findOne({ userId: "u1", pulseId });
const dueInHours = async (pulseId) => ((await storedRow(pulseId)).revealedNameCheckedAt.getTime() + DAY_MS - Date.now()) / HOUR_MS;
/** The dates of the check on the first player's row get older. */
const hoursPass = (hours) => db.opponents.updateOne({ userId: "u1", pulseId: HANDLE }, [{ $set: Object.fromEntries(
  ["pulseIdConfirmedAt", "pulseResolveAttemptedAt", "revealedNameCheckedAt"].map((field) => [field, { $subtract: [`$${field}`, hours * HOUR_MS] }]),
) }]);
const storedGame = async () => (await db.games.findOne({ userId: "u1" })).opponent;
const idsOfGames = async () => (await db.games.find({ userId: "u1" }).sort({ _id: 1 }).toArray()).map((game) => game.opponent.pulseCharacterId);

describe("the daily pass puts another player's id right", () => {
  test("the barcode gets its own id, rating and games, and loses the other player's name", async () => {
    await seed();
    const result = await serviceWith(sc2pulse()).backfillRevealedNames("u1");
    expect(result).toEqual({ scanned: 1, revealed: 0, updated: 1 });
    const row = await storedRow();
    expect(row).toMatchObject({ pulseCharacterId: "9001", mmr: 3400, revealedName: "" });
    expect(row.pulseIdConfirmedAt).toBeInstanceOf(Date);
    expect(await idsOfGames()).toEqual(["9001"]);
    // The next user who meets it gets the right character and rating as well.
    const shared = new PulseDirectoryService(db);
    expect(await shared.getFreshResolution(HANDLE)).toBe("9001");
    expect((await shared.getFreshMmr({ toonHandle: HANDLE })).mmr).toBe(3400);
  });

  test("SC2Pulse has nobody with the handle: the id, its rating and its name go", async () => {
    await new PulseDirectoryService(db).recordResolution({ toonHandle: HANDLE, pulseCharacterId: "9002" });
    await seed();
    const fetchImpl = withNobody();
    await serviceWith(fetchImpl).backfillRevealedNames("u1");
    // Nobody has the handle, so there is no rating to look for either.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const row = await storedRow();
    expect(row).toMatchObject({ pulseCharacterId: "", mmr: null, mmrFetchedAt: null, revealedName: "" });
    expect(row.pulseIdConfirmedAt).toBeInstanceOf(Date);
    expect(await new PulseDirectoryService(db).getFreshResolution(HANDLE)).toBeNull();
    // The games wait until SC2Pulse says it again. The sweep asks in six hours.
    expect(row.pulseResolveAttemptedAt).toEqual(row.pulseIdConfirmedAt);
    expect(await idsOfGames()).toEqual(["9002"]);
  });

  test("a right rating that cannot be had is asked for again in an hour", async () => {
    await seed();
    await serviceWith(sc2pulse({ teams: isDown })).backfillRevealedNames("u1");
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9001", mmr: null, revealedName: "" });
    expect(await dueInHours()).toBeCloseTo(1, 1);
    await hoursPass(1.1);
    await serviceWith(sc2pulse()).backfillRevealedNames("u1");
    expect(await storedRow()).toMatchObject(RIGHT);
    expect(await dueInHours()).toBeCloseTo(24, 1);
  });

  test("a rating that came from the replay stays", async () => {
    await seed({ mmr: 4100, mmrFetchedAt: undefined });
    await serviceWith(withNobody()).backfillRevealedNames("u1");
    expect((await storedRow()).mmr).toBe(4100);
  });

  test("a name left over from a wrong id goes although the id is right by now", async () => {
    await seed({ pulseCharacterId: "9001", pulseIdConfirmedAt: new Date() });
    await serviceWith(sc2pulse({ own: { ...OWN, ranked: false } })).backfillRevealedNames("u1");
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9001", revealedName: "" });
  });

  test("a known player gets the name without a team this season", async () => {
    await seed({ pulseCharacterId: "9001", revealedName: undefined });
    const own = { ...OWN, proNickname: " Emberfall ", ranked: false };
    expect(await serviceWith(sc2pulse({ own })).backfillRevealedNames("u1")).toMatchObject({ revealed: 1 });
    expect((await storedRow()).revealedName).toBe("Emberfall");
  });
});

describe("how the daily pass asks", () => {
  test("one request for all the barcodes it takes up, each time it does", async () => {
    await seed();
    await addRow();
    const fetchImpl = sc2pulse();
    const service = serviceWith(fetchImpl);
    for (const requests of [1, 2]) {
      await service.backfillRevealedNames("u1", { force: true });
      expect(exactRequests(fetchImpl)).toBe(requests);
      expect(await storedRow()).toMatchObject({ pulseCharacterId: "9001", mmr: 3400, revealedName: "" });
      expect(await storedRow(MATES_HANDLE)).toMatchObject({ pulseCharacterId: "9002", mmr: 5600, revealedName: "Talonveil" });
    }
  });

  test("nothing is concluded from an answer that cannot be read", async () => {
    await seed();
    const fetchImpl = sc2pulse({ exact: () => new Response("<html></html>") });
    await serviceWith(fetchImpl).backfillRevealedNames("u1");
    const row = await storedRow();
    expect(row).toMatchObject({ pulseCharacterId: "9002", revealedName: "Talonveil" });
    expect(row).not.toHaveProperty("pulseIdConfirmedAt");
    // No rating is asked for either, under an id that may be another player's. The row is due again in an hour.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await dueInHours(HANDLE)).toBeCloseTo(1, 1);
    expect(await idsOfGames()).toEqual(["9002"]);
  });

  test("while SC2Pulse is down the barcodes are due again in an hour, and readable names have their turn", async () => {
    await seed();
    await addRow();
    await addRow({ pulseId: "2-S2-1-5550003", toonHandle: "2-S2-1-5550003", displayNameSample: "Nimbus" });
    const fetchImpl = sc2pulse({ exact: isDown });
    await serviceWith(fetchImpl).backfillRevealedNames("u1");
    expect(exactRequests(fetchImpl)).toBe(1);
    for (const pulseId of [HANDLE, MATES_HANDLE]) expect(await dueInHours(pulseId)).toBeCloseTo(1, 1);
    expect(await dueInHours("2-S2-1-5550003")).toBeCloseTo(24, 1);
    // Nothing was learned about them.
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9002", revealedName: "Talonveil" });
    expect(await storedRow()).not.toHaveProperty("pulseIdConfirmedAt");
    expect(await idsOfGames()).toEqual(["9002"]);
  });

  test("more barcodes than one pass takes do not keep the readable names waiting while that lookup is refused", async () => {
    const rowsOf = (first, displayNameSample) => Array.from({ length: 30 }, (_, i) => {
      const toonHandle = `2-S2-1-${first + i}`;
      return { userId: "u1", pulseId: toonHandle, toonHandle, displayNameSample, region: "EU", pulseCharacterId: String(first + i), gameCount: 1 };
    });
    await db.opponents.insertMany([...rowsOf(1000, BARCODE), ...rowsOf(2000, "Nimbus")]);
    const service = serviceWith(sc2pulse({ exact: isDown }));
    for (let pass = 1; pass <= 3; pass += 1) await service.backfillRevealedNames("u1", { limit: 25 });
    const checked = { revealedNameCheckedAt: { $gt: new Date(Date.now() - HOUR_MS) } };
    expect((await db.opponents.distinct("displayNameSample", checked))).toEqual(["Nimbus"]);
    expect(await db.opponents.countDocuments(checked)).toBe(30);
  });
});

/** The rows a pass takes when it may take one: the ones it leaves another date on. */
async function taken(method, stamp) {
  const dates = async () => (await db.opponents.find({}).toArray()).map((row) => `${row.pulseId} ${row[stamp]?.getTime()}`);
  const before = await dates();
  await serviceWith(sc2pulse())[method]("u1", { limit: 1 });
  return (await dates()).filter((row) => !before.includes(row)).map((row) => row.split(" ")[0]);
}

describe("which rows the daily pass asks about", () => {
  test("an old one that has its handle in its key alone too, and says it from then on", async () => {
    await seed({ toonHandle: undefined });
    await serviceWith(withNobody()).backfillRevealedNames("u1");
    expect(await storedRow()).toMatchObject({ toonHandle: HANDLE, pulseCharacterId: "", mmr: null, revealedName: "" });
  });

  test("the rating of such an old one is asked for in the region of its key", async () => {
    await seed({ toonHandle: undefined, region: undefined });
    const service = serviceWith(sc2pulse()), ratings = jest.spyOn(service.pulseMmr, "getCurrentMmrForAny");
    await service.backfillRevealedNames("u1");
    expect(ratings).toHaveBeenCalledWith(["9001"], expect.objectContaining({ preferredRegion: "EU" }));
    expect(await storedRow()).toMatchObject(RIGHT);
  });

  test("the rows that waited longest come first", async () => {
    const waiting = (days) => ({ revealedNameCheckedAt: new Date(Date.now() - days * DAY_MS) });
    await seed(waiting(2));
    await addRow(waiting(3));
    await addRow({ pulseId: "2-S2-1-5550003", toonHandle: "2-S2-1-5550003" });
    const turn = () => taken("backfillRevealedNames", "revealedNameCheckedAt");
    expect([await turn(), await turn(), await turn(), await turn()]).toEqual([["2-S2-1-5550003"], [MATES_HANDLE], [HANDLE], []]);
  });

  test.each([
    ["a readable name", { displayNameSample: "Nimbus" }],
    ["a row without a handle, also in its key", { toonHandle: undefined, pulseId: "9002" }],
  ])("never for %s", async (_label, row) => {
    await seed(row);
    const fetchImpl = sc2pulse();
    await serviceWith(fetchImpl).backfillRevealedNames("u1");
    expect(exactRequests(fetchImpl)).toBe(0);
    expect((await storedRow(row.pulseId)).pulseCharacterId).toBe("9002");
  });

  test("a resolver without the check changes nothing", async () => {
    const row = { pulseCharacterId: "9002", toonHandle: HANDLE, displayNameSample: BARCODE };
    for (const resolver of [null, { resolve: jest.fn() }]) {
      expect(await checkCharacterIds(resolver, [row], new Date())).toEqual([{ id: "9002", isAnswered: false, isOpen: false, wasWrong: false, set: {} }]);
    }
  });
});

describe("the sweep for rows without an id", () => {
  const sweep = (fetchImpl) => serviceWith(fetchImpl).backfillPulseCharacterId("u1");

  test("takes the rows that waited longest first", async () => {
    const waiting = (days) => ({ pulseCharacterId: "", pulseResolveAttemptedAt: new Date(Date.now() - days * DAY_MS) });
    await seed(waiting(2));
    await addRow(waiting(3));
    await addRow({ pulseId: "2-S2-1-5550003", toonHandle: "2-S2-1-5550003", pulseCharacterId: "" });
    const turn = () => taken("backfillPulseCharacterId", "pulseResolveAttemptedAt");
    expect([await turn(), await turn(), await turn(), await turn()]).toEqual([["2-S2-1-5550003"], [MATES_HANDLE], [HANDLE], []]);
  });

  test("asks once for all its barcodes, and settles their id, rating, name and games", async () => {
    await seed({ pulseCharacterId: "" });
    await addRow({ pulseCharacterId: null });
    const fetchImpl = sc2pulse();
    expect(await sweep(fetchImpl)).toEqual({ scanned: 2, resolved: 2, updated: 2, skipped: 0 });
    expect(exactRequests(fetchImpl)).toBe(1);
    expect(await storedRow()).toMatchObject({ ...RIGHT, pulseResolveAttemptedAt: expect.any(Date) });
    expect(await storedRow(MATES_HANDLE)).toMatchObject({ ...RIGHT, pulseCharacterId: "9002", mmr: 5600, revealedName: "Talonveil" });
    expect(await idsOfGames()).toEqual(["9001"]);
    // The rating is kept for the handle, and not a second time for the id alone.
    expect(await db.pulseAccounts.distinct("toonHandle")).toEqual([HANDLE, MATES_HANDLE]);
  });

  test("SC2Pulse has nobody with the handle: another player's name and id go, the handle's own rating stays", async () => {
    await seed({ pulseCharacterId: "", mmr: 4100 });
    expect(await sweep(withNobody())).toEqual({ scanned: 1, resolved: 0, updated: 1, skipped: 0 });
    expect(await storedRow()).toMatchObject({ ...RIGHT, pulseCharacterId: "", mmr: 4100, pulseResolveAttemptedAt: expect.any(Date) });
    expect(await idsOfGames()).toEqual(["9002"]);
  });

  test("while SC2Pulse is down every row keeps its turn, and nothing more is asked", async () => {
    const known = "2-S2-1-5550003";
    await seed({ pulseCharacterId: "" });
    await addRow({ pulseCharacterId: "" });
    // Somebody else's lookup found this one's character. Its rating would still have to be asked for.
    await addRow({ pulseId: known, toonHandle: known, displayNameSample: "Nimbus", pulseCharacterId: "" });
    await new PulseDirectoryService(db).recordResolution({ toonHandle: known, pulseCharacterId: "9003" });
    const fetchImpl = sc2pulse({ exact: isDown });
    expect(await sweep(fetchImpl)).toEqual({ scanned: 3, resolved: 0, updated: 0, skipped: 3 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    for (const pulseId of [HANDLE, MATES_HANDLE, known]) expect(await storedRow(pulseId)).not.toHaveProperty("pulseResolveAttemptedAt");
  });

  test("an answer that cannot be read was a try, and nothing is concluded from it", async () => {
    await seed({ pulseCharacterId: "" });
    expect(await sweep(sc2pulse({ exact: () => new Response("<html></html>") }))).toEqual({ scanned: 1, resolved: 0, updated: 1, skipped: 0 });
    const row = await storedRow();
    expect(row).toMatchObject({ pulseCharacterId: "", revealedName: "Talonveil", pulseResolveAttemptedAt: expect.any(Date) });
    expect(row).not.toHaveProperty("pulseIdConfirmedAt");
    expect(await idsOfGames()).toEqual(["9002"]);
  });
});

const upload = { pulseId: HANDLE, toonHandle: HANDLE, displayName: BARCODE, race: "T", playedAt: new Date("2026-12-31") };
const UPLOADS = [
  ["a new game", "recordGame", { result: "Victory", opening: "Gas first" }],
  ["a game sent again", "refreshMetadata", {}],
];
const CONFIRMED = { pulseCharacterId: "9001", confirmedPulseIds: ["9001"], mmr: 3400, revealedName: "", pulseIdConfirmedAt: new Date() };

describe("the stored games", () => {
  const pass = (service = serviceWith(sc2pulse())) => service.backfillRevealedNames("u1", { force: true });

  test.each([
    ["the daily pass", {}, pass],
    ["the sweep for rows without an id", { pulseCharacterId: "" }, (service) => service.backfillPulseCharacterId("u1")],
    ["the admin's Retry", {}, (service) => service.retryPulseResolution("u1", HANDLE)],
    ...UPLOADS.map(([label, method, extra]) => [`${label} with another id`, CONFIRMED,
      (service) => service[method]("u1", { ...upload, ...extra, gameId: "old-game", pulseCharacterId: "9002" })]),
  ])("%s cannot write them: the next daily pass finds them and does", async (_label, row, run) => {
    await seed(row);
    jest.spyOn(db.games, "updateMany").mockRejectedValueOnce(new Error("timed out"));
    await run(serviceWith(sc2pulse()));
    expect(await storedRow()).toMatchObject(RIGHT);
    expect(await idsOfGames()).toEqual(["9002"]);
    await pass();
    expect(await storedRow()).toMatchObject(RIGHT);
    expect(await idsOfGames()).toEqual(["9001"]);
  });

  test("keep the rating SC2Pulse gave for an earlier id of the same player, however late they get the new one", async () => {
    await seed({ pulseCharacterId: "9005", confirmedPulseIds: ["9005"] }, { pulseCharacterId: "9005", mmr: 3400, mmrSource: "pulse" });
    jest.spyOn(db.games, "updateMany").mockRejectedValueOnce(new Error("timed out"));
    for (const id of ["9005", "9001"]) {
      await pass();
      expect(await storedRow()).toMatchObject({ ...RIGHT, confirmedPulseIds: ["9005", "9001"] });
      expect((await db.games.findOne({ userId: "u1" })).opponent).toMatchObject({ pulseCharacterId: id, mmr: 3400, mmrSource: "pulse" });
    }
  });

  test("lose the rating and the league SC2Pulse gave for the other player, and keep what their replay says", async () => {
    await seed({}, { mmr: 5600, mmrSource: "pulse", mmrLookupAttempted: true, leagueId: 6, leagueLookupAttempted: true });
    await db.games.insertOne({
      userId: "u1", gameId: "other-game", opponent: { pulseId: HANDLE, pulseCharacterId: "9002", mmr: 3350, leagueId: 4 },
    });
    await pass();
    const games = await db.games.find({ userId: "u1" }).sort({ _id: 1 }).toArray();
    expect(games.map(({ opponent }) => opponent)).toEqual([
      { pulseId: HANDLE, displayName: BARCODE, pulseCharacterId: "9001", region: "EU" },
      { pulseId: HANDLE, pulseCharacterId: "9001", region: "EU", mmr: 3350, leagueId: 4 },
    ]);
  });

  test("get the id although the row's own is right already, and are not written again after that", async () => {
    await seed({ pulseCharacterId: "9001" });
    await pass();
    expect(await idsOfGames()).toEqual(["9001"]);
    const write = jest.spyOn(db.games, "updateMany");
    await pass();
    expect(write).not.toHaveBeenCalled();
  });
});

describe("the stored games of a handle that SC2Pulse has nobody with", () => {
  const ASKED = [
    ["the daily pass", {}, (service) => service.backfillRevealedNames("u1")],
    ["the sweep for rows without an id", { pulseCharacterId: "" }, (service) => service.backfillPulseCharacterId("u1")],
    ["Retry", {}, (service) => service.retryPulseResolution("u1", HANDLE)],
  ];
  const sweep = (fetchImpl = withNobody()) => serviceWith(fetchImpl).backfillPulseCharacterId("u1");
  const gameWith = (pulseCharacterId, mmr) => ({ pulseCharacterId, mmr, mmrSource: "pulse", mmrLookupAttempted: true });
  const MATES_GAME = gameWith("9002", 5600), OWN_GAME = gameWith("9001", 3400);

  test.each(ASKED)("lose another player's id and rating when it says so again, six hours after %s", async (_label, row, ask) => {
    await seed(row, MATES_GAME);
    await ask(serviceWith(withNobody()));
    await hoursPass(5.9);
    await sweep();
    expect(await storedGame()).toMatchObject(MATES_GAME);
    await hoursPass(0.2);
    await sweep();
    const game = await storedGame();
    delete game.region;
    expect(game).toEqual({ pulseId: HANDLE, displayName: BARCODE, pulseCharacterId: "" });
  });

  test("are tried again when they could not be written", async () => {
    await seed({ pulseCharacterId: "" });
    await sweep();
    jest.spyOn(db.games, "updateMany").mockRejectedValueOnce(new Error("timed out"));
    for (const id of ["9002", ""]) {
      await hoursPass(7);
      await sweep();
      expect(await idsOfGames()).toEqual([id]);
    }
  });

  test("keep all they have through two quick Retries, which are one answer", async () => {
    await seed({}, MATES_GAME);
    const retry = () => serviceWith(withNobody()).retryPulseResolution("u1", HANDLE);
    for (let click = 1; click <= 2; click += 1) expect(await retry()).toMatchObject({ pulseCharacterId: null, isUnavailable: false });
    expect(await storedGame()).toMatchObject(MATES_GAME);
    await hoursPass(6);
    await retry();
    expect((await storedGame()).pulseCharacterId).toBe("");
    expect(await storedGame()).not.toHaveProperty("mmr");
  });

  test.each(ASKED)("lose nothing to a hiccup: the next answer gives the right id again (%s)", async (_label, row, ask) => {
    await seed({ pulseCharacterId: "9001", mmr: 3400, ...row }, OWN_GAME);
    await ask(serviceWith(withNobody()));
    expect((await storedRow()).pulseCharacterId).toBe("");
    await hoursPass(7);
    await sweep(sc2pulse());
    expect(await storedRow()).toMatchObject({ ...RIGHT, confirmedPulseIds: ["9001"] });
    expect(await storedGame()).toMatchObject(OWN_GAME);
  });

  test("keep the rating when SC2Pulse once gave their id for this very handle, and the id through the first nobody", async () => {
    await seed({ pulseCharacterId: "9001", confirmedPulseIds: ["9001"], pulseIdConfirmedAt: new Date(Date.now() - DAY_MS) }, OWN_GAME);
    await serviceWith(withNobody()).backfillRevealedNames("u1");
    expect(await storedGame()).toMatchObject(OWN_GAME);
    await hoursPass(7);
    await sweep();
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "", confirmedPulseIds: ["9001"] });
    expect(await storedGame()).toMatchObject({ ...OWN_GAME, pulseCharacterId: "" });
  });
});

describe("the games that wait, whatever happens to the row meanwhile", () => {
  const MATES_GAME = { pulseCharacterId: "9002", mmr: 5600, mmrSource: "pulse" };
  const daily = (fetchImpl) => serviceWith(fetchImpl).backfillRevealedNames("u1", { force: true });
  const ASKS = [["the sweep", (service) => service.backfillPulseCharacterId("u1")], ["Retry", (service) => service.retryPulseResolution("u1", HANDLE)]];
  const stored = async () => [(await storedRow()).pulseCharacterId, (await storedGame()).pulseCharacterId, (await storedGame()).mmr];

  test.each(ASKS.flatMap(([who, ask]) => [[who, "the right id", sc2pulse, "9001", ask], [who, "nobody again", withNobody, "", ask]]))(
    "a readable name by then: %s hears of %s, and the other player's rating goes", async (_who, _what, answers, id, ask) => {
      await seed({}, MATES_GAME);
      await daily(withNobody());
      await db.opponents.updateOne({ userId: "u1" }, { $set: { displayNameSample: "Nimbus" } });
      await hoursPass(7);
      await ask(serviceWith(answers()));
      expect(await stored()).toEqual([id, id, undefined]);
    });

  test.each(ASKS)("an id from another user's lookup alone: %s puts it on the row, and the daily pass on the games", async (_who, ask) => {
    await seed({ pulseCharacterId: "" }, MATES_GAME);
    await new PulseDirectoryService(db).recordResolution({ toonHandle: HANDLE, pulseCharacterId: "9001" });
    await ask(serviceWith(sc2pulse({ exact: () => new Response("<html></html>") })));
    expect(await stored()).toEqual(["9001", "9002", 5600]);
    await daily(sc2pulse());
    expect(await stored()).toEqual(["9001", "9001", undefined]);
  });
});

describe("an uploaded id", () => {
  test.each(UPLOADS)("does not replace a confirmed one, and the game itself is put right (%s)", async (_label, method, extra) => {
    await seed(CONFIRMED, { pulseCharacterId: "9001" });
    await db.games.insertOne({ userId: "u1", gameId: "new-game", opponent: { pulseId: HANDLE, pulseCharacterId: "9002" } });
    const fetchImpl = sc2pulse();
    const out = await serviceWith(fetchImpl)[method]("u1", { ...upload, ...extra, gameId: "new-game", pulseCharacterId: "9002" });
    expect(out.upgraded).toBe(false);
    expect((await storedRow()).pulseCharacterId).toBe("9001");
    expect(await idsOfGames()).toEqual(["9001", "9001"]);
    expect(fetchImpl.mock.calls.filter(([url]) => url.includes("characterId=9002"))).toEqual([]);
  });

  test("still replaces one that nobody has confirmed", async () => {
    await seed({ pulseCharacterId: "9001" });
    await serviceWith(sc2pulse()).refreshMetadata("u1", { ...upload, gameId: "new-game", pulseCharacterId: "9002" });
    expect((await storedRow()).pulseCharacterId).toBe("9002");
  });

  test.each(UPLOADS)("is not taken for a day where SC2Pulse had nobody (%s)", async (_label, method, extra) => {
    const service = serviceWith(withNobody());
    const game = { ...upload, ...extra, gameId: "old-game", pulseCharacterId: "9002" };
    await seed();
    await service.backfillRevealedNames("u1");
    await service[method]("u1", game);
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "", mmr: null, revealedName: "" });
    // The sweep sees to the games, once SC2Pulse has said it again.
    expect(await idsOfGames()).toEqual(["9002"]);

    // A day later it is, but the next pass looks at the row before any other.
    await db.opponents.updateOne({ userId: "u1" }, { $set: { pulseIdConfirmedAt: new Date(Date.now() - NOBODY_FOR_MS) } });
    await service[method]("u1", game);
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9002", pulseIdConfirmedAt: null, revealedNameCheckedAt: null });
    await service.backfillRevealedNames("u1");
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "", mmr: null, revealedName: "" });
  });
});

describe("an uploaded id that takes another's place", () => {
  const OTHERS = { pulseCharacterId: null, mmr: null, mmrFetchedAt: null, revealedName: "" };
  const after = async (row, [, method, extra], { own = OWN, ...game } = {}) => {
    await seed(row);
    await serviceWith(sc2pulse({ own }))[method]("u1", { ...upload, ...extra, gameId: "new-game", pulseCharacterId: "9001", ...game });
    return storedRow();
  };
  const unranked = { ...OWN, ranked: false };

  test.each(UPLOADS)("takes that player's rating and name away (%s)", async (...kind) => {
    const expected = { ...OTHERS, pulseCharacterId: "9001", pulseIdConfirmedAt: null, revealedNameCheckedAt: null };
    expect(await after({}, kind, { own: unranked })).toMatchObject(expected);
  });

  test.each(UPLOADS)("also for a readable name, and when SC2Pulse is not to be asked (%s)", async (...kind) => {
    const row = await after({ displayNameSample: "Nimbus" }, kind, { displayName: "Nimbus", pulseLookupAttempted: false });
    expect(row).toMatchObject({ ...OTHERS, pulseCharacterId: "9001" });
  });

  test.each(UPLOADS)("brings its own rating at once, however fresh the old one is (%s)", async (...kind) => {
    expect(await after({ mmrFetchedAt: new Date() }, kind)).toMatchObject({ pulseCharacterId: "9001", mmr: 3400, revealedName: "" });
  });

  test.each(UPLOADS)("leaves a rating that came from a replay, and takes the one of its own game (%s)", async (...kind) => {
    const fromReplay = { mmr: 4100, mmrFetchedAt: undefined };
    expect((await after(fromReplay, kind, { own: unranked })).mmr).toBe(4100);
    await empty();
    expect((await after({}, kind, { own: unranked, mmr: 3900 })).mmr).toBe(3900);
  });
});

describe("counting one opponent's games again", () => {
  test.each([
    ["keeps the id SC2Pulse confirmed", { pulseCharacterId: "9001", pulseIdConfirmedAt: new Date() }, {}],
    ["keeps that SC2Pulse had nobody", { pulseCharacterId: "", pulseIdConfirmedAt: new Date() }, {}],
    ["takes the games' id where nobody confirmed one", { pulseCharacterId: "9001", pulseIdConfirmedAt: null }, { pulseCharacterId: "9002", revealedName: "" }],
  ])("%s", async (_label, row, changed) => {
    await seed({ ...row, gameCount: 7 });
    await new OpponentRecount(db, null).recount("u1", HANDLE);
    expect(await storedRow()).toMatchObject({ revealedName: "Talonveil", ...row, ...changed, gameCount: 1 });
  });

  test("gives a row that is missing its id from the games", async () => {
    await seed();
    await db.opponents.deleteMany({});
    await new OpponentRecount(db, null).recount("u1", HANDLE);
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9002", gameCount: 1 });
  });

  const GIVEN = { mmr: 5600, mmrSource: "pulse", leagueId: 6, leagueLookupAttempted: true };
  const fromReplay = { userId: "u1", gameId: "older", date: new Date("2026-11-01"), opponent: { pulseId: HANDLE, displayName: "Nimbus", mmr: 4100, mmrSource: "replay", leagueId: 4 } };

  const ONE = ["of one", () => new OpponentRecount(db, null).recount("u1", HANDLE)], ALL = ["of all", () => new GdprService(db).rebuildOpponentsForUser("u1")];
  const ORDERS = [["before", -1], ["after", 1]].flatMap(([word, order]) => [ONE, ALL].map(([what, run]) => [what, word, order, run]));

  describe.each(ORDERS)("%s, with the older game stored %s the newer one", (_what, _word, order, run) => {
    test.each([
      ["a barcode, whose games can have another player's", BARCODE, { mmr: 4100, leagueId: 4 }],
      ["a readable name", "Nimbus", { mmr: 5600, leagueId: 6 }],
    ])("takes the newest rating, and only one from a replay for %s", async (_who, displayName, expected) => {
      const games = [() => seed({}, { ...GIVEN, displayName }), () => db.games.insertOne({ ...fromReplay })];
      for (const store of order > 0 ? games : games.reverse()) await store();
      await db.opponents.deleteMany({});
      await run();
      expect(await storedRow()).toMatchObject({ displayNameSample: displayName, gameCount: 2, ...expected });
    });

    test("a row that is there keeps its rating where only an older game's replay says one", async () => {
      const games = [() => seed({ mmr: 5300, leagueId: 6 }, GIVEN), () => db.games.insertOne({ ...fromReplay })];
      for (const store of order > 0 ? games : games.reverse()) await store();
      await new OpponentRecount(db, null).recount("u1", HANDLE);
      expect(await storedRow()).toMatchObject({ gameCount: 2, mmr: 5300, leagueId: 6 });
      await db.games.updateOne({ gameId: "old-game" }, { $set: { "opponent.mmr": 4500, "opponent.mmrSource": "replay" } });
      await new OpponentRecount(db, null).recount("u1", HANDLE);
      expect(await storedRow()).toMatchObject({ mmr: 4500, leagueId: 6 });
      expect(await storedRow()).not.toHaveProperty("older");
    });

    test("a barcode gets the newest of what its replays say", async () => {
      const said = (gameId, day, mmr) => ({ ...fromReplay, gameId, date: new Date(day), opponent: { ...fromReplay.opponent, displayName: BARCODE, mmr } });
      const games = [said("oldest", "2026-10-01", 3900), said("middle", "2026-10-15", 4000), said("newest", "2026-11-01", 4100)];
      await db.games.insertMany(order > 0 ? games.reverse() : games);
      await run();
      expect(await storedRow()).toMatchObject({ mmr: 4100, gameCount: 3 });
    });
  });

  test("does not bring back what the check took off the row, while the games wait for SC2Pulse's second word", async () => {
    await seed({}, GIVEN);
    await serviceWith(withNobody()).backfillRevealedNames("u1");
    await new OpponentRecount(db, null).recount("u1", HANDLE);
    expect(await storedGame()).toMatchObject(GIVEN);
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "", mmr: null });
    expect(await storedRow()).not.toHaveProperty("leagueId");
  });
});

describe("an old desktop's game arrives while the daily pass is at the row", () => {
  const game = { ...upload, result: "Victory", gameId: "new-game", pulseCharacterId: "9002" };
  const nextPass = (opts) => serviceWith(sc2pulse()).backfillRevealedNames("u1", opts);

  test("the pass writes nothing onto another id, and the next one puts it right", async () => {
    await seed({ pulseCharacterId: "9001", mmr: 3400, revealedName: "" });
    await serviceWith(interrupted("toonHandle=", () => serviceWith(sc2pulse()).recordGame("u1", game))).backfillRevealedNames("u1");
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9002", pulseIdConfirmedAt: null, revealedNameCheckedAt: null });
    await nextPass();
    expect(await storedRow()).toMatchObject(RIGHT);
  });

  test("nor beside a rating that came with the row's own wrong id", async () => {
    await seed({ mmr: undefined, mmrFetchedAt: undefined });
    const unranked = { own: { ...OWN, ranked: false } };
    await serviceWith(interrupted("toonHandle=", () => serviceWith(sc2pulse()).recordGame("u1", game), unranked)).backfillRevealedNames("u1");
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9002", mmr: 5600 });
    await serviceWith(sc2pulse(unranked)).backfillRevealedNames("u1");
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9001", mmr: null, mmrFetchedAt: null });
  });

  test.each([["SC2Pulse", {}], ["another user's lookup", { exact: () => new Response("<html></html>") }]])(
    "the sweep for rows without an id writes nothing onto the one it brought either, with its own from %s", async (_source, answers) => {
    await seed({ pulseCharacterId: "" });
    await new PulseDirectoryService(db).recordResolution({ toonHandle: HANDLE, pulseCharacterId: "9001" });
    await serviceWith(interrupted("characterId=9001", () => serviceWith(sc2pulse()).recordGame("u1", game), answers)).backfillPulseCharacterId("u1");
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9002", mmr: 5600, pulseIdConfirmedAt: null, revealedNameCheckedAt: null });
    await nextPass();
    expect(await storedRow()).toMatchObject(RIGHT);
  });

  test("the game does not pass off its id as confirmed", async () => {
    await seed({ pulseCharacterId: "9001", mmr: 3400, mmrFetchedAt: undefined, revealedName: "" });
    await serviceWith(interrupted("characterId=9002", nextPass)).recordGame("u1", game);
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9002", pulseIdConfirmedAt: null, revealedNameCheckedAt: null });
    await nextPass();
    expect(await storedRow()).toMatchObject(RIGHT);
  });

  test.each(UPLOADS)("%s does not put back the wrong id that the pass just corrected, nor its rating and name", async (_label, method, extra) => {
    await seed({ mmrFetchedAt: undefined });
    await serviceWith(interrupted("characterId=9002", nextPass))[method]("u1", { ...game, ...extra });
    expect(await storedRow()).toMatchObject(RIGHT);
  });

  test.each(UPLOADS)("%s brings an id for a row without one while SC2Pulse's own answer is on its way", async (_label, method, extra) => {
    await seed({ pulseCharacterId: "", mmrFetchedAt: undefined });
    const sweep = () => serviceWith(sc2pulse()).backfillPulseCharacterId("u1");
    await serviceWith(interrupted("characterId=9002", sweep))[method]("u1", { ...game, ...extra });
    // Whichever of the two ids is written last, no date vouches for the game's, and the next pass looks at the row.
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9002", pulseIdConfirmedAt: null, revealedNameCheckedAt: null });
    await nextPass();
    expect(await storedRow()).toMatchObject(RIGHT);
  });
});

describe("the admin's Retry", () => {
  test("checks a confirmed id too, and replaces it with all that came with it", async () => {
    await seed({ pulseIdConfirmedAt: new Date() });
    const result = await serviceWith(sc2pulse()).retryPulseResolution("u1", HANDLE);
    expect(result).toMatchObject({ resolvedPulseCharacterId: true, pulseCharacterId: "9001", mmr: 3400, gamesRestamped: 1 });
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9001", mmr: 3400, revealedName: "" });
    expect(await idsOfGames()).toEqual(["9001"]);
  });

  test("looks a missing id up the same way, and the name and the games follow", async () => {
    await seed({ pulseCharacterId: "" });
    const fetchImpl = sc2pulse();
    const result = await serviceWith(fetchImpl).retryPulseResolution("u1", HANDLE);
    expect(result).toMatchObject({ resolvedPulseCharacterId: true, pulseCharacterId: "9001", mmr: 3400, gamesRestamped: 1 });
    expect(exactRequests(fetchImpl)).toBe(1);
    expect(await storedRow()).toMatchObject(RIGHT);
  });

  test("clears an id SC2Pulse does not tie to the handle", async () => {
    await seed();
    const result = await serviceWith(withNobody()).retryPulseResolution("u1", HANDLE);
    expect(result).toMatchObject({ resolvedPulseCharacterId: false, pulseCharacterId: null, mmr: null });
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "", mmr: null, revealedName: "" });
  });
});

describe("the admin's Retry while SC2Pulse cannot answer", () => {
  test("during a pause leaves the row due and says so: SC2Pulse was not asked", async () => {
    await seed({ pulseCharacterId: "" });
    const retry = (fetchImpl) => serviceWith(fetchImpl).retryPulseResolution("u1", HANDLE);
    expect(await retry(sc2pulse({ exact: isDown }))).toMatchObject({ pulseCharacterId: null, isUnavailable: true });
    expect(await storedRow()).not.toHaveProperty("pulseResolveAttemptedAt");
    expect(await retry(withNobody())).toMatchObject({ pulseCharacterId: null, isUnavailable: false });
    expect((await storedRow()).pulseResolveAttemptedAt).toBeInstanceOf(Date);
    expect(await retry(sc2pulse())).toMatchObject({ pulseCharacterId: "9001", isUnavailable: false });
  });

  test("says the same for a readable name without an id", async () => {
    await seed({ pulseCharacterId: "", displayNameSample: "Nimbus" });
    const result = await serviceWith(sc2pulse({ exact: isDown })).retryPulseResolution("u1", HANDLE);
    expect(result).toMatchObject({ pulseCharacterId: null, isUnavailable: true });
    expect(await storedRow()).not.toHaveProperty("pulseResolveAttemptedAt");
  });

  test.each([["during a pause", isDown], ["when its answer cannot be read", () => json([{ members: {} }])]])(
    "%s an id stays as it is, and nobody is told that it was checked", async (_when, exact) => {
      await seed({}, { pulseCharacterId: "" });
      const fetchImpl = sc2pulse({ exact });
      const result = await serviceWith(fetchImpl).retryPulseResolution("u1", HANDLE);
      expect(result).toMatchObject({ resolvedPulseCharacterId: false, pulseCharacterId: "9002", isUnavailable: true });
      const row = await storedRow();
      expect(row).toMatchObject({ pulseCharacterId: "9002", revealedName: "Talonveil" });
      expect(row).not.toHaveProperty("pulseIdConfirmedAt");
      // It can be another player's, so no game gets it and no rating is asked for.
      expect(await idsOfGames()).toEqual([""]);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

  describe.each([["with a handle", {}], ["without a handle", { toonHandle: null }]])("for a row %s", (_row, row) => {
    test.each([
      ["an outage while the rating is asked for is said", isDown, true],
      ["a player without a team this season is no outage", () => new Response("", { status: 404 }), false],
    ])("%s, and the stored rating stays", async (_what, teams, isUnavailable) => {
      await seed({ pulseCharacterId: "9001", mmr: 3400, revealedName: "", ...row });
      const result = await serviceWith(sc2pulse({ teams })).retryPulseResolution("u1", HANDLE);
      expect(result).toMatchObject({ pulseCharacterId: "9001", mmr: null, isUnavailable });
      expect(await storedRow()).toMatchObject({ pulseCharacterId: "9001", mmr: 3400 });
    });
  });

  test.each([["with a handle", {}], ["without one", { toonHandle: null }]])(
    "an outage is said although the rating came a minute ago (a row %s)", async (_label, row) => {
      await seed({ pulseCharacterId: "9001", ...row });
      const answers = sc2pulse();
      let isOut = false;
      const service = serviceWith((url) => (isOut && url.includes("/group/team") ? isDown() : answers(url)));
      const retry = () => service.retryPulseResolution("u1", HANDLE);
      expect(await retry()).toMatchObject({ mmr: 3400, isUnavailable: false });
      isOut = true;
      expect(await retry()).toMatchObject({ mmr: null, isUnavailable: true });
      expect((await storedRow()).mmr).toBe(3400);
    });

  test("an outage right after the id was put right is said too: its rating is still to come", async () => {
    await seed();
    const result = await serviceWith(sc2pulse({ teams: isDown })).retryPulseResolution("u1", HANDLE);
    expect(result).toMatchObject({ resolvedPulseCharacterId: true, pulseCharacterId: "9001", mmr: null, isUnavailable: true });
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9001", mmr: null, revealedName: "" });
  });
});

describe("a name SC2Pulse withholds", () => {
  const PRO = { ...OWN, proNickname: "Emberfall" };
  const nameAfter = async (own, run) => {
    await empty();
    await seed({ pulseCharacterId: "9001", revealedName: "Emberfall", mmrFetchedAt: undefined });
    await run(serviceWith(sc2pulse({ own })));
    return (await storedRow()).revealedName;
  };
  const game = { ...upload, gameId: "g" };
  const CHECKS = [
    ["the daily pass", (service) => service.backfillRevealedNames("u1")],
    ["the admin's Retry", (service) => service.retryPulseResolution("u1", HANDLE)],
  ];
  const GAMES = [
    ["a new game", (service) => service.recordGame("u1", { ...game, result: "Victory" })],
    ["a game sent again", (service) => service.refreshMetadata("u1", game)],
  ];

  test.each([...CHECKS, ...GAMES])("%s clears a stored one, and keeps it while the account is open", async (_label, run) => {
    expect(await nameAfter({ ...PRO, hidden: true }, run)).toBe("");
    expect(await nameAfter({ ...PRO, restrictions: true }, run)).toBe("");
    expect(await nameAfter({ ...PRO, restrictions: false }, run)).toBe("Emberfall");
  });

  test.each(CHECKS)("%s clears it also without a team this season, and when SC2Pulse gives no name any more", async (_label, run) => {
    expect(await nameAfter({ ...PRO, hidden: true, ranked: false }, run)).toBe("");
    expect(await nameAfter({ ...PRO, ranked: false }, run)).toBe("Emberfall");
    expect(await nameAfter(OWN, run)).toBe("");
  });

  test.each(GAMES)("%s leaves it when the rating comes without a name", async (_label, run) => {
    expect(await nameAfter(OWN, run)).toBe("Emberfall");
  });

  test("filling in a missing id does not store it", async () => {
    await seed({ pulseCharacterId: "", revealedName: "Emberfall" });
    await serviceWith(sc2pulse({ own: { ...PRO, hidden: true } })).backfillPulseCharacterId("u1");
    expect(await storedRow()).toMatchObject({ pulseCharacterId: "9001", revealedName: "" });
  });
});

test("no INFO line says which opponent it was", async () => {
  await seed();
  const game = { pulseId: HANDLE, toonHandle: HANDLE, displayName: BARCODE, race: "T", playedAt: new Date("2026-12-31"), gameId: `x|${BARCODE}|Map|600` };
  const service = serviceWith(sc2pulse({ own: { ...OWN, proNickname: "Emberfall" } }));
  await service.backfillRevealedNames("u1");
  await db.opponents.updateOne({ userId: "u1" }, { $unset: { pulseCharacterId: "", pulseIdConfirmedAt: "" } });
  await service.backfillPulseCharacterId("u1");
  await db.opponents.updateOne({ userId: "u1" }, { $unset: { pulseCharacterId: "", pulseIdConfirmedAt: "" } });
  await service.recordGame("u1", { ...game, result: "Victory", pulseCharacterId: "9001" });
  await db.opponents.updateOne({ userId: "u1" }, { $unset: { pulseCharacterId: "", pulseIdConfirmedAt: "" } });
  await service.refreshMetadata("u1", { ...game, pulseCharacterId: "9001" });
  await service.retryPulseResolution("u1", HANDLE);
  const lines = logger.info.mock.calls.map(([, event]) => event);
  expect(lines).toEqual([
    "opponent_revealed_name_resolved", "opponent_pulse_character_id_upgraded", "opponent_pulse_character_id_upgraded",
    "opponent_pulse_character_id_upgraded", "opponent_pulse_retry",
  ]);
  expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(/5550001|IIII|Emberfall|Talonveil/);
});
