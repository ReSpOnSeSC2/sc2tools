// @ts-nocheck
"use strict";

/**
 * OpponentLiveRematch.check: the four answers and their exact conditions.
 *
 * Invariants:
 *   - "possible" needs everything at once: a live human 1v1 against a
 *     barcode whose account is unknown, the caller's newest stored game of
 *     any kind being a 1v1, that game's opponent having exactly the same
 *     name string (a clan tag aside) and the same race, and at most five
 *     minutes between its end and this game's start on the player's own clock
 *   - "pending" only while a game after the newest stored one is on record
 *     as played and this game is still young; an earlier key of this same
 *     match is not such a game. After that the answer is "unknown": nothing
 *     was compared, so it is not "none"
 *   - a previous opponent who was removed, or is on an account with a
 *     removed character, or cannot be checked, is "none"
 *   - an answer holds a status, the caller's own game key, a count of
 *     minutes and at most the caller's own dossier id: never a name
 *   - the service only reads, and no request leaves the process
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { OpponentLiveRematch } = require("../src/services/opponentLiveRematch");
const {
  MINUTE_MS, BARCODE, START_MS, PREVIOUS_ID, GAME_KEY,
  keyFor, liveEnvelope, liveAgainst, storedOpponent, storedGame, liveRecord,
} = require("./helpers/liveRematchFixtures");
const { link } = require("./helpers/identityGameplayFixtures");
const { storedRecord } = require("./helpers/pulseCharacterRows");

const USER = "user_live_rematch";
/** The server clock, deliberately far from the player's. */
const NOW = Date.UTC(2031, 0, 1);
const NONE = { status: "none", gameKey: GAME_KEY };
const PENDING = { status: "pending", gameKey: GAME_KEY };
const UNLINKED = { status: "possible", gameKey: GAME_KEY, minutesAgo: 2 };
const possible = (minutesAgo = 2) => ({ ...UNLINKED, minutesAgo, pulseId: PREVIOUS_ID });
const READS = new Set(["find", "findOne", "aggregate"]);
const OTHER_ID = "2-S2-1-5550002";
const BASE = liveEnvelope();
const realFetch = globalThis.fetch;

let mongo;
let db;
let service;

/** A collection that can only be read: any other use fails the test. */
function readOnly(collection) {
  return new Proxy(collection, {
    get(target, property) {
      if (!READS.has(property)) throw new Error(`not_a_read:${String(property)}`);
      return target[property].bind(target);
    },
  });
}

/** The service over read-only collections, on a fixed server clock. */
function build(over = {}) {
  return new OpponentLiveRematch({
    games: readOnly(db.games), opponents: readOnly(db.opponents),
    communityReports: readOnly(db.communityReports), pulseCharacterLinks: readOnly(db.pulseCharacterLinks),
    pulseAccounts: readOnly(db.pulseAccounts), buildIntentLive: readOnly(db.buildIntentLive), ...over,
  }, { now: () => NOW });
}

const check = (envelope = liveEnvelope({ receivedAt: NOW })) => service.check(USER, envelope);
/** Store a game for the owner; ``undefined`` leaves a field out of the row. */
const game = (over = {}) => db.games.insertOne(
  Object.fromEntries(Object.entries(storedGame(USER, over)).filter(([, value]) => value !== undefined)),
);
/** A stored game that ended ``gapMs`` before the live game started. */
const endedBefore = (gapMs, over = {}) => game({ gameId: `ended-${gapMs}`, date: new Date(START_MS - gapMs), ...over });
/** The record of a live game that started ``minutes`` before this one. */
const livePlayedBefore = (minutes) => db.buildIntentLive.insertOne(liveRecord(USER, START_MS - minutes * MINUTE_MS));
const report = (over = {}) => ({
  targetType: "opponent", targetId: PREVIOUS_ID, resolvedAt: new Date(200), resolution: "remove", ...over,
});
const collections = () => [
  db.games, db.opponents, db.communityReports, db.pulseCharacterLinks, db.pulseAccounts, db.buildIntentLive,
];
const everything = async () => JSON.stringify(
  await Promise.all(collections().map((collection) => collection.find({}).sort({ _id: 1 }).toArray())),
);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "sc2tools_test_live_rematch" });
  globalThis.fetch = jest.fn(async () => { throw new Error("network_disabled_in_tests"); });
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  if (db) await db.close();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all(collections().map((collection) => collection.deleteMany({})));
  await db.opponents.insertOne({ userId: USER, pulseId: PREVIOUS_ID, displayNameSample: BARCODE, gameCount: 1 });
  service = build();
});

afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

test("possible: the same barcode name and race as the opponent of the 1v1 that ended two minutes earlier", async () => {
  await game();
  const answer = await check();
  expect(answer).toEqual(possible(2));
  expect(Object.keys(answer).sort()).toEqual(["gameKey", "minutesAgo", "pulseId", "status"]);
});

test.each([[0, 0], [59_999, 0], [MINUTE_MS, 1], [5 * MINUTE_MS - 1, 4], [5 * MINUTE_MS, 5]])(
  "a gap of %i ms is possible and counts as %i min", async (gapMs, minutesAgo) => {
    await endedBefore(gapMs);
    expect(await check()).toEqual(possible(minutesAgo));
  },
);

test.each([5 * MINUTE_MS + 1, 30 * MINUTE_MS, -1, -10 * MINUTE_MS])(
  "a gap of %i ms is none: over five minutes, or a game that ended after this one began", async (gapMs) => {
    await endedBefore(gapMs);
    expect(await check()).toEqual(NONE);
  },
);

test.each(["match_started", "match_in_progress"])("the hint holds in the %s phase", async (phase) => {
  await game();
  const envelope = liveEnvelope({ phase, capturedAt: (START_MS + 90_000) / 1000, displayTime: 126, receivedAt: NOW });
  expect(await check(envelope)).toEqual(possible());
});

test.each([
  ["case", "iiiiiiiiiiii"],
  ["one look-alike glyph", "IIIIIIIIIIIl"],
  ["a fullwidth form of the same letter", "IIIIIIIIIII\uFF29"],
  ["one bar", BARCODE.slice(1)],
])("a stored name that differs only by %s is not a match", async (_what, displayName) => {
  await game({ opponent: storedOpponent({ displayName }) });
  expect(await check()).toEqual(NONE);
});

// The client writes a clan tag before the name. Stored replay names have none.
test.each([`[TAG] ${BARCODE}`, `[TAG]${BARCODE}`, `${BARCODE}#123`, ` ${BARCODE} `])(
  "the live name %j is the stored name once its tag, number and outer spaces are off", async (name) => {
    await game();
    const envelope = liveAgainst(name);
    expect(await check(envelope)).toEqual({ ...possible(), gameKey: envelope.gameKey });
  },
);

test.each(["iiiiiiiiiiii", "IIIIIIIIIIIl", "IIIIIIIIIII\uFF29", "[TAG] IIIIIIIIIIIl"])(
  "the live name %j is a barcode but not the stored string, so it is not a match", async (name) => {
    await game();
    const envelope = liveAgainst(name);
    expect(await check(envelope)).toEqual({ status: "none", gameKey: envelope.gameKey });
    // The envelope itself is eligible: the same spelling on both sides is a match.
    await db.games.updateOne({ userId: USER }, { $set: { "opponent.displayName": name } });
    expect((await check(envelope)).status).toBe("possible");
  },
);

test("no hint for a readable name, even against the same name and race two minutes earlier", async () => {
  await game({ opponent: storedOpponent({ displayName: "Readable" }) });
  const envelope = liveAgainst("Readable");
  expect(await check(envelope)).toEqual({ status: "none", gameKey: envelope.gameKey });
});

test.each(["Protoss", "Terran", "Random", "", null])(
  "a previous opponent of race %j is not a match for a Zerg", async (race) => {
    await game({ opponent: storedOpponent({ race }) });
    expect(await check()).toEqual(NONE);
  },
);

test.each(["Zerg", "zerg", "Z"])("the stored race spelling %j is the same race", async (race) => {
  await game({ opponent: storedOpponent({ race }) });
  expect(await check()).toEqual(possible());
});

test.each(["Random", "Pending", "", null])("a live opponent whose race is %j gives no hint", async (race) => {
  await game({ opponent: storedOpponent({ race: race || "Zerg" }) });
  expect(await check(liveAgainst(BARCODE, race))).toEqual(NONE);
});

test("a team game in between is not: the game before must itself be the 1v1", async () => {
  await endedBefore(4 * MINUTE_MS);
  await endedBefore(MINUTE_MS, { matchFormat: "team", playerCount: 4 });
  expect(await check()).toEqual(NONE);
});

test("another opponent in between is not", async () => {
  await endedBefore(4 * MINUTE_MS);
  await endedBefore(MINUTE_MS, {
    opponent: storedOpponent({ displayName: "SomeoneElse", pulseId: OTHER_ID, toonHandle: OTHER_ID }),
  });
  expect(await check()).toEqual(NONE);
});

test("the game before is the newest by its end time, not the last one uploaded", async () => {
  await endedBefore(2 * MINUTE_MS);
  await endedBefore(30 * MINUTE_MS, { opponent: storedOpponent({ displayName: "SomeoneElse" }) });
  await db.games.insertOne({ userId: USER, gameId: "deleted-marker", _deleted: true, deletedAt: new Date() });
  expect(await check()).toEqual(possible());
});

test.each([
  ["a free-for-all", { matchFormat: "ffa", playerCount: 4 }],
  ["a custom format", { matchFormat: "other" }],
  ["a 1v1 label on three players", { playerCount: 3 }],
  ["an older row with no format and four players", { matchFormat: undefined, playerCount: 4 }],
  ["an older row with neither format nor player count", { matchFormat: undefined, playerCount: undefined }],
  ["a game resumed from a replay", { isResumedFromReplay: true }],
  ["a game the owner is deleting", { _deletionPending: true, excluded: true }],
  ["a deleted game", { _deleted: true }],
  ["a game with no opponent", { opponent: undefined }],
])("%s as the game before gives no hint", async (_what, over) => {
  await game(over);
  expect(await check()).toEqual(NONE);
});

test.each([
  ["an older two-player row without a format", { matchFormat: undefined }],
  ["a game the owner hid", { excluded: true, exclusionReason: "practice" }],
])("%s still counts as the game before", async (_what, over) => {
  await game(over);
  expect(await check()).toEqual(possible());
});

test("pending while the game before is on record as played and its replay has not arrived", async () => {
  await endedBefore(20 * MINUTE_MS);
  await livePlayedBefore(12);
  expect(await check()).toEqual(PENDING);
  await endedBefore(2 * MINUTE_MS);
  expect(await check()).toEqual(possible());
});

test("pending with no stored game at all, then none when the replay shows another opponent", async () => {
  await livePlayedBefore(12);
  expect(await check()).toEqual(PENDING);
  await endedBefore(2 * MINUTE_MS, { opponent: storedOpponent({ displayName: "SomeoneElse" }) });
  expect(await check()).toEqual(NONE);
});

test("two games ago is never used while the game before is missing, even inside five minutes", async () => {
  await endedBefore(4 * MINUTE_MS);
  await livePlayedBefore(3);
  expect(await check()).toEqual(PENDING);
});

test("a stored game that ended the moment the last live game began is not that game's replay", async () => {
  await endedBefore(3 * MINUTE_MS);
  await livePlayedBefore(3);
  expect(await check()).toEqual(PENDING);
});

test("not pending when the newest stored game ended after the last live game began: it is that game", async () => {
  await livePlayedBefore(12);
  await endedBefore(2 * MINUTE_MS);
  expect(await check()).toEqual(possible());
  await db.games.updateOne({ userId: USER }, { $set: { date: new Date(START_MS - 6 * MINUTE_MS) } });
  expect(await check()).toEqual(NONE);
});

test("this game's own record, a later one, another owner's and one with no start are not the game before", async () => {
  await endedBefore(4 * MINUTE_MS);
  await db.buildIntentLive.insertMany([
    liveRecord(USER, START_MS), liveRecord(USER, START_MS + MINUTE_MS),
    liveRecord("someone_else", START_MS - 3 * MINUTE_MS),
    liveRecord(USER, START_MS - 3 * MINUTE_MS, { gameKey: "no-start", keyStartedAtMs: null }),
  ]);
  expect(await check()).toEqual(possible(4));
});

/** Store what the app registers for this match when it keys it twice, ``gapMs`` apart. */
const keyedTwice = (gapMs, over = {}) => db.buildIntentLive.insertMany([
  liveRecord(USER, START_MS - gapMs, { loadingSeen: true }), liveRecord(USER, START_MS, over),
]);

test.each([
  ["on a second look at the loading screen", { loadingSeen: true }],
  ["with the match already under way", { loadingSeen: false }],
])("a match that was keyed again %s is not its own game before", async (_when, over) => {
  await endedBefore(4 * MINUTE_MS);
  await keyedTwice(2 * MINUTE_MS, over);
  expect(await check()).toEqual(possible(4));
  // One moment more, and it was a game of its own whose replay is still missing.
  await db.buildIntentLive.deleteMany({});
  await keyedTwice(2 * MINUTE_MS + 1, over);
  expect(await check()).toEqual(PENDING);
});

/** The live records of this match's keys, oldest first: ``[ms before the live key, fields]``. */
const keyed = (...keys) => db.buildIntentLive.insertMany(
  keys.map(([before, over]) => liveRecord(USER, START_MS - before, { loadingSeen: true, ...over })),
);

test.each([
  ["the app saw how it ended", { endedAt: new Date(0) }],
  ["its replay came in", { gameId: "short-game" }],
])("a game that is known to be over is never taken for this match, however short it was: %s", async (_how, over) => {
  await endedBefore(4 * MINUTE_MS);
  await keyed([20_000, over], [0]);
  expect(await check()).toEqual(PENDING);
  await db.buildIntentLive.updateMany({}, { $set: { endedAt: null, gameId: null } });
  expect(await check()).toEqual(possible(4));
});

test("each key of this match is measured against the next one", async () => {
  await endedBefore(4 * MINUTE_MS);
  await keyed([210_000], [90_000], [0]);
  expect(await check()).toEqual(possible(4));
  await db.buildIntentLive.deleteMany({});
  await keyed([210_001], [90_000], [0]);
  expect(await check()).toEqual(PENDING);
});

test("an earlier key is recognised before this key's own record is written", async () => {
  await endedBefore(4 * MINUTE_MS);
  await keyed([2 * MINUTE_MS]);
  expect(await check()).toEqual(possible(4));
  await db.buildIntentLive.deleteMany({});
  await keyed([2 * MINUTE_MS + 1]);
  expect(await check()).toEqual(PENDING);
});

describe("a key made before both names were known", () => {
  const first = (names, over) => [20_000, { gameKey: `${names}|${START_MS - 20_000}`, ...over }];

  test.each([
    ["has no name", "unknown", {}],
    ["has only the owner's name", "Owner", {}],
    ["got the opponent's name later", "unknown", { oppName: BARCODE }],
    ["got the opponent's name later, with a clan tag", "Owner", { oppName: `[TAG] ${BARCODE}` }],
  ])("is this match's own when it %s", async (_what, names, over) => {
    await endedBefore(4 * MINUTE_MS);
    await keyed(first(names, over), [0]);
    expect(await check()).toEqual(possible(4));
  });

  test.each([
    ["got another opponent's name later", "unknown", { oppName: "SomeoneElse" }],
    ["was a game that is over", "unknown", { endedAt: new Date(0) }],
  ])("is another game's when it %s", async (_what, names, over) => {
    await endedBefore(4 * MINUTE_MS);
    await keyed(first(names, over), [0]);
    expect(await check()).toEqual(PENDING);
  });

  test("can be the live one too", async () => {
    await endedBefore(4 * MINUTE_MS);
    await keyed([20_000, { oppName: BARCODE }]);
    const gameKey = `unknown|${START_MS}`;
    expect(await check(liveEnvelope({ receivedAt: NOW, gameKey }))).toEqual({ ...possible(4), gameKey });
  });
});

test("a game against someone else just before this one is the game before, however short it was", async () => {
  await endedBefore(4 * MINUTE_MS);
  const startedAt = START_MS - 20_000;
  await db.buildIntentLive.insertOne(liveRecord(USER, startedAt, { gameKey: keyFor(startedAt, "SomeoneElse") }));
  expect(await check()).toEqual(PENDING);
});

test("behind this match's first key, the game before it is still found", async () => {
  await endedBefore(4 * MINUTE_MS);
  await keyedTwice(10_000);
  await livePlayedBefore(3);
  expect(await check()).toEqual(PENDING);
});

test.each([
  ["five minutes into this game on the player's clock", { capturedAt: (START_MS + 5 * MINUTE_MS) / 1000 }, "pending"],
  ["a second after that", { capturedAt: (START_MS + 5 * MINUTE_MS + 1000) / 1000 }, "unknown"],
  ["five minutes after the last envelope arrived", { receivedAt: NOW - 5 * MINUTE_MS }, "pending"],
  ["a millisecond after that", { receivedAt: NOW - 5 * MINUTE_MS - 1 }, "unknown"],
  ["three minutes on each clock", { capturedAt: (START_MS + 3 * MINUTE_MS) / 1000, receivedAt: NOW - 3 * MINUTE_MS }, "unknown"],
])("a missing replay is awaited until this game is five minutes old, and not taken for an answer then: %s", async (_when, over, status) => {
  await livePlayedBefore(12);
  expect(await check(liveEnvelope({ receivedAt: NOW, ...over }))).toEqual({ status, gameKey: GAME_KEY });
});

test("without the live-game records there is no pending: the five-minute window decides alone", async () => {
  await livePlayedBefore(12);
  service = build({ buildIntentLive: undefined });
  expect(await check()).toEqual(NONE);
  await endedBefore(2 * MINUTE_MS);
  expect(await check()).toEqual(possible());
});

test.each([
  ["the menu", { phase: "menu" }],
  ["an idle client", { phase: "idle" }],
  ["an ended game", { phase: "match_ended" }],
  ["a replay", { isReplay: true }],
  ["an observed game", { isObserver: true }],
  ["a prelude the server made up", { synthetic: true }],
  ["three players", { players: [...BASE.players, BASE.players[0]] }],
  ["a computer opponent", { players: [BASE.players[0], { ...BASE.players[1], type: "computer" }] }],
  ["no player list", { players: undefined }],
  ["an opponent whose handle is known", { opponent: { ...BASE.opponent, toonHandle: PREVIOUS_ID } }],
  ["an opponent whose name was revealed", { opponent: { ...BASE.opponent, revealedName: "Readable" } }],
  ["an owner who carries the same barcode", { user: { name: BARCODE, race: "Terran" } }],
  ["an owner who carries it behind a clan tag", { user: { name: `[TAG] ${BARCODE}`, race: "Terran" } }],
  ["two players with one name", { players: [{ ...BASE.players[0], name: BARCODE }, BASE.players[1]] }],
  ["two players a clan tag apart", { players: [{ ...BASE.players[0], name: `[TAG] ${BARCODE}` }, BASE.players[1]] }],
  ["no opponent", { opponent: undefined }],
])("no hint for %s, whatever the game before was", async (_what, over) => {
  await game();
  expect(await check(liveEnvelope(over))).toEqual(NONE);
});

test.each([
  ["a key with no start time", "match"],
  ["a start that is not a time", `${BARCODE}|Owner|soon`],
  ["no key", undefined],
])("no hint for %s", async (_what, gameKey) => {
  await game();
  expect(await check(liveEnvelope({ gameKey }))).toEqual({ status: "none", gameKey: gameKey || "" });
});

test.each([null, undefined, "live", 7, []])("no hint for %j in place of an envelope", async (envelope) => {
  await game();
  expect(await service.check(USER, envelope)).toEqual({ status: "none", gameKey: "" });
});

test("a previous opponent whose profile was removed after a report gives no hint", async () => {
  await game();
  await db.communityReports.insertOne(report());
  expect(await check()).toEqual(NONE);
});

test.each([
  ["their account record lists", () => [storedRecord(PREVIOUS_ID, { others: [OTHER_ID] })]],
  ["an older link row puts on their account", () => [link(PREVIOUS_ID, "9101"), link(OTHER_ID, "9101")]],
])("no hint when a character %s was removed", async (_how, rows) => {
  await game();
  await db.pulseCharacterLinks.insertMany(rows());
  expect(await check()).toEqual(possible());
  await db.communityReports.insertOne(report({ targetId: OTHER_ID }));
  expect(await check()).toEqual(NONE);
});

test("a removal recorded against the opponent's handle counts when the dossier id is another", async () => {
  await game({ opponent: storedOpponent({ pulseId: "name-only" }) });
  expect(await check()).toEqual(UNLINKED);
  await db.communityReports.insertOne(report());
  expect(await check()).toEqual(NONE);
});

test.each([
  ["a later decision put the profile back", [report({ resolvedAt: new Date(100) }), report({ resolvedAt: new Date(300), resolution: "dismiss" })]],
  ["the report is still open", [report({ resolvedAt: null, resolution: null })]],
  ["the report is about another profile", [report({ targetId: OTHER_ID })]],
  ["the report is about something else with that id", [report({ targetType: "build" })]],
])("the hint stays when %s", async (_why, reports) => {
  await game();
  await db.communityReports.insertMany(reports);
  expect(await check()).toEqual(possible());
});

test.each([
  ["the removal check", { communityReports: { aggregate: () => { throw new Error("offline"); } } }],
  ["the removal read", { communityReports: { aggregate: () => ({ toArray: async () => { throw new Error("timed_out"); } }) } }],
  ["the read of their account", { pulseCharacterLinks: { find: () => { throw new Error("offline"); } } }],
  ["the read of the ids on record", { pulseAccounts: { find: () => { throw new Error("offline"); } } }],
  ["the dossier check", { opponents: { findOne: async () => { throw new Error("offline"); } } }],
])("no hint when %s fails: it fails closed", async (_what, over) => {
  await game();
  service = build(over);
  expect(await check()).toEqual(NONE);
});

test("no dossier id when the caller has no dossier for that opponent", async () => {
  await game();
  await db.opponents.deleteMany({});
  await db.opponents.insertOne({ userId: "someone_else", pulseId: PREVIOUS_ID });
  expect(await check()).toEqual(UNLINKED);
});

test.each([undefined, "", "name-only", `${PREVIOUS_ID}/../x`, 5550001])(
  "no dossier id for the stored id %j", async (pulseId) => {
    await game({ opponent: storedOpponent({ pulseId, toonHandle: undefined }) });
    expect(await check()).toEqual(UNLINKED);
  },
);

test("only the caller's own games and live records count", async () => {
  await db.games.insertOne(storedGame("someone_else", { date: new Date(START_MS - 4 * MINUTE_MS) }));
  await db.buildIntentLive.insertOne(liveRecord("someone_else", START_MS - 3 * MINUTE_MS));
  expect(await check()).toEqual(NONE);
  expect(await service.check("someone_else", liveEnvelope())).toEqual(PENDING);
});

test("it only reads: every collection is unchanged after each kind of answer", async () => {
  await endedBefore(20 * MINUTE_MS);
  await livePlayedBefore(12);
  let before = await everything();
  expect((await check()).status).toBe("pending");
  expect(await everything()).toBe(before);
  await endedBefore(2 * MINUTE_MS);
  before = await everything();
  expect((await check()).status).toBe("possible");
  expect((await check(liveEnvelope({ phase: "menu" }))).status).toBe("none");
  expect(await everything()).toBe(before);
});
