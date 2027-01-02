// @ts-nocheck
"use strict";

const { MongoMemoryServer } = require("mongodb-memory-server");
const { connect } = require("../src/db/connect");
const { OpponentIdentityMatcherService } = require("../src/services/opponentIdentityMatcher");
const { MATCHABLE_GAME } = require("../src/services/communityFingerprints");
const { facedCharacters } = require("../src/services/opponentFacedCharacters");
const { OWNER, BARCODE, signature, game, contributions, owned, moveControlGroup, clear } =
  require("./helpers/identityGameplayFixtures");

// Made-up characters. RIVAL and OTHER are named and play exactly like the
// barcode. RIVAL once sat opposite it. MINE and ALT belong to the caller.
const TARGET = "1-S2-1-7501001";
const RIVAL = "1-S2-1-7501002";
const OTHER = "2-S2-1-7501003";
const MINE = "1-S2-1-7501004";
const ALT = "3-S2-1-7501005";
const PASSERBY = "1-S2-1-7501099";
const RACES = ["P", "p", "Protoss", "PROTOSS", "protoss"];
let server;
let db;
let matcher;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  db = await connect({ uri: server.getUri(), dbName: "fingerprint_faced_test", awaitBackgroundIndexes: true });
});

afterAll(async () => {
  if (db) await db.close();
  if (server) await server.stop();
});

beforeEach(async () => {
  await clear(db);
  matcher = new OpponentIdentityMatcherService(db, { now: () => new Date(0) });
});

afterEach(() => { jest.restoreAllMocks(); });

const listed = result => result.candidates.map(row => row.pulseId).sort();

/** The uploader's own seat. Their own gameplay is recorded only when asked. */
function seat(row, handle, name, race, measured = false) {
  return Object.assign(row, { myToonHandle: handle, myDisplayName: name, myRace: race },
    measured ? { myPlaySignature: signature() } : {});
}

/** The single game between RIVAL and the barcode. Only the first is part of
 * the barcode's own gameplay sample, so two reads find RIVAL there. */
const MEETINGS = {
  "the game is in the barcode's own sample": () =>
    seat(game(TARGET, 39, BARCODE, "private-rival-user"), RIVAL, "Verrick", "Protoss"),
  "the barcode played another race, uploaded by its opponent": () => {
    const row = seat(game(TARGET, 40, BARCODE, "private-rival-user"), RIVAL, "Verrick", "Protoss");
    row.opponent.race = "Terran";
    return row;
  },
  "the barcode played another race, uploaded by the barcode": () => {
    const row = seat(game(RIVAL, 41, "Verrick", "private-barcode-user"), TARGET, BARCODE, "Terran", true);
    delete row.opponent.playSignature;
    return row;
  },
  "the game has no gameplay data": () => {
    const row = seat(game(TARGET, 42, BARCODE, "private-rival-user"), RIVAL, "Verrick", "Protoss");
    delete row.opponent.playSignature;
    return row;
  },
  "the barcode sat idle": () => {
    const row = seat(game(TARGET, 43, BARCODE, "private-rival-user"), RIVAL, "Verrick", "Protoss");
    Object.assign(row.opponent.playSignature.actions, { commands: 2, selectionChanges: 1 });
    row.opponent.playSignature.controlGroups.events = 0;
    return row;
  },
};

test.each(Object.keys(MEETINGS))("a direct opponent is never suggested when %s", async kind => {
  await owned(db, TARGET);
  await db.games.insertMany([...contributions(RIVAL, "Verrick"), ...contributions(OTHER, "Oswin")]);
  await matcher.community.entries(RACES);
  expect(listed(await matcher.findCandidates(OWNER, TARGET))).toEqual([RIVAL, OTHER].sort());

  const meeting = MEETINGS[kind]();
  await db.games.insertOne(meeting);
  const result = await matcher.findCandidates(OWNER, TARGET);
  expect(listed(result)).toEqual([OTHER]);
  expect(result.scope.community).toMatchObject({ profiles: 1, compared: 1 });
  expect(JSON.stringify(result)).not.toMatch(/faced|7501002|Verrick|private-/);

  // A game its uploader has hidden is not evidence for anyone else.
  await db.games.updateOne({ gameId: meeting.gameId }, { $set: { excluded: true } });
  expect(listed(await matcher.findCandidates(OWNER, TARGET))).toEqual([RIVAL, OTHER].sort());
});

test("a game that only the barcode uploaded counts once its uploads name the uploader", async () => {
  const meeting = seat(game(RIVAL, 44, "Verrick", "private-barcode-user"), TARGET, BARCODE, "Protoss");
  delete meeting.myDisplayName;
  await db.games.insertOne(meeting);
  const faced = async () => {
    const found = new Set();
    await facedCharacters(db.games, MATCHABLE_GAME, TARGET, found);
    return [...found];
  };
  // Older desktop apps did not send the name, and no index leads to such a game.
  expect(await faced()).toEqual([]);
  await db.games.updateOne({ gameId: meeting.gameId }, { $set: { myDisplayName: BARCODE } });
  expect(await faced()).toEqual([RIVAL]);
});

/** A replay the caller's own desktop app sent, against somebody unrelated. */
function ownUpload(handle, i, change = {}) {
  const row = seat(game(PASSERBY, i, "Passerby", OWNER), handle, "Hollin", "Protoss", true);
  row.opponent.race = "Terran";
  delete row.opponent.playSignature;
  return Object.assign(row, { ingestSource: "agent" }, change);
}

function liveMatch() {
  return { gameKey: "current-game", phase: "match_in_progress", user: { race: "P" },
    players: [{ type: "user" }, { type: "user" }],
    opponent: { name: BARCODE, race: "Protoss", toonHandle: TARGET } };
}

test("a first live meeting never suggests the caller's own character, and still does for someone else", async () => {
  await db.games.insertMany([...contributions(TARGET, BARCODE), ...contributions(OTHER, "Oswin"),
    ...[50, 51, 52, 53, 54].map(i => ownUpload(MINE, i))]);
  await matcher.community.entries(RACES);
  const mine = await matcher.findCandidates(OWNER, TARGET, { live: liveMatch() });
  expect(mine).toMatchObject({ status: "ready", target: { games: 0 } });
  expect(listed(mine)).toEqual([OTHER]);
  expect(JSON.stringify(mine)).not.toMatch(/faced|7501004|Hollin|private-/);
  // The same character is an ordinary candidate for any other caller.
  const theirs = await matcher.findCandidates("private-other-caller", TARGET, { live: liveMatch() });
  expect(listed(theirs)).toEqual([MINE, OTHER].sort());
  expect(await db.opponents.countDocuments({})).toBe(0);
});

test("the character the caller plays now is never suggested in a dossier comparison either", async () => {
  await owned(db, TARGET);
  // The caller met the barcode on MINE. They play ALT now, and ALT never met it.
  await db.games.updateMany({ userId: OWNER }, { $set: { myToonHandle: MINE } });
  await db.games.insertMany([...contributions(OTHER, "Oswin"), ...[60, 61, 62, 63, 64].map(i => ownUpload(ALT, i))]);
  await matcher.community.entries(RACES);
  expect(listed(await matcher.findCandidates(OWNER, TARGET))).toEqual([OTHER]);
  expect((await matcher.community.search(RACES, TARGET, [])).candidates.map(row => row.pulseId).sort())
    .toEqual([ALT, OTHER].sort());
});

test("leaving a direct opponent out changes nobody else's first-pass score, rarity or order", async () => {
  await owned(db, TARGET);
  // Only RIVAL shares OTHER's control group, so without RIVAL it would look rarer.
  await db.games.insertMany([...contributions(RIVAL, "Verrick").map(row => moveControlGroup(row, 7)),
    ...contributions(OTHER, "Oswin").map(row => moveControlGroup(row, 7)), ...contributions(ALT, "Hollin")]);
  const entries = await matcher.community.entries(RACES);
  const search = () => matcher.community.search(RACES, TARGET, [], OWNER);
  const before = await search();
  expect([...before.ranks.keys()].sort()).toEqual([RIVAL, OTHER, ALT].sort());
  const removedFirst = await matcher.community.compare(entries, before.query, TARGET, new Set([RIVAL]));
  expect(removedFirst.frequencies).not.toEqual(before.frequencies);

  await db.games.insertOne(MEETINGS["the game has no gameplay data"]());
  const after = await search();
  const others = scores => [...scores].filter(([id]) => id !== RIVAL);
  expect([...after.ranks]).toEqual(others(before.ranks));
  expect([...after.bonuses]).toEqual(others(before.bonuses));
  expect(after.frequencies).toEqual(before.frequencies);
  expect(after).toMatchObject({ profiles: before.profiles - 1, games: before.games - 5 });
  expect(listed(after)).toEqual([OTHER, ALT].sort());
  expect(after.faced.has(RIVAL)).toBe(true);
});

test("callers share one saved first pass, and what is left out for one is there for the other", async () => {
  await db.games.insertMany([...contributions(TARGET, BARCODE), ...contributions(OTHER, "Oswin"),
    ...contributions(MINE, "Hollin"), ...[50, 51, 52].map(i => ownUpload(MINE, i))]);
  await matcher.community.entries(RACES);
  const search = caller => matcher.community.search(RACES, TARGET, [], caller);
  const mine = await search(OWNER);
  const theirs = await search("private-other-caller");
  expect([mine.timings.reused, theirs.timings.reused]).toEqual([0, 1]);
  expect([listed(mine), listed(theirs)]).toEqual([[OTHER], [MINE, OTHER].sort()]);
  expect([...mine.ranks]).toEqual([...theirs.ranks].filter(([id]) => id !== MINE));
  expect(listed(await search(OWNER))).toEqual([OTHER]);
});

test("only visible 1v1 games with an uploader count, and only real handles are added", async () => {
  const upload = (i, handle, change = {}) =>
    Object.assign(seat(game(TARGET, i, BARCODE, "private-user-" + i), handle, "Someone", "Zerg"), change);
  await db.games.insertMany([
    upload(1, RIVAL), seat(game(OTHER, 7, "Oswin", "private-barcode-user"), TARGET, BARCODE, "Terran"),
    upload(2, "1-S2-1-7501011", { excluded: true }), upload(3, "1-S2-1-7501012", { _deleted: true }),
    upload(4, "1-S2-1-7501013", { matchFormat: "2v2", playerCount: 4 }), upload(5, "1-S2-1-7501014", { userId: "" }),
    upload(6, "not-a-handle"), upload(8, TARGET), upload(9, 7501015), upload(10, null),
  ]);
  const faced = new Set([PASSERBY]);
  await expect(facedCharacters(db.games, MATCHABLE_GAME, TARGET, faced, OWNER)).resolves.toBeUndefined();
  expect([...faced].sort()).toEqual([OTHER, PASSERBY, RIVAL].sort());
});

test("the caller's characters come only from 1v1 replays their own desktop app sent", async () => {
  const ids = Array.from({ length: 8 }, (_, i) => "1-S2-1-75020" + (10 + i));
  await db.games.insertMany([
    ownUpload(MINE, 1), ownUpload(ALT, 2), ownUpload("my-smurf", 3),
    // A replay pack imported in the browser can hold other people's games.
    ownUpload(ids[0], 4, { ingestSource: "browser" }), ownUpload(ids[1], 5, { ingestSource: undefined }),
    ownUpload(ids[2], 6, { matchFormat: "2v2", playerCount: 4 }), ownUpload(ids[3], 7, { excluded: true }),
    ownUpload(ids[4], 8, { _deleted: true }), ownUpload(ids[5], 9, { _deletionPending: true }),
    ownUpload(ids[6], 10, { isResumedFromReplay: true }), ownUpload(ids[7], 11, { userId: "private-other-caller" }),
  ]);
  const faced = new Set();
  await facedCharacters(db.games, MATCHABLE_GAME, TARGET, faced, OWNER);
  expect([...faced].sort()).toEqual([ALT, MINE].sort());
  const anonymous = new Set();
  await facedCharacters(db.games, MATCHABLE_GAME, TARGET, anonymous);
  expect([...anonymous]).toEqual([]);
});

/** Every value stored under one key anywhere in an explain document. */
function valuesOf(node, key, found = []) {
  if (!node || typeof node !== "object") return found;
  for (const [name, value] of Object.entries(node)) {
    if (name === key) found.push(value);
    valuesOf(value, key, found);
  }
  return found;
}

test("each read follows an index and stays inside its bound", async () => {
  const crowd = Array.from({ length: 150 }, (_, i) =>
    seat(game("1-S2-1-76" + (10000 + i), i, "Crowd", "private-crowd-" + i), "2-S2-1-77" + (10000 + i), "Crowd", "Zerg"));
  // The caller's six oldest uploads were on ALT. Only the newest 64 are read.
  const uploads = Array.from({ length: 70 }, (_, i) => ownUpload(i < 6 ? ALT : MINE, 200 + i));
  await db.games.insertMany([...crowd, ...uploads, MEETINGS["the game has no gameplay data"](),
    MEETINGS["the barcode played another race, uploaded by the barcode"]()]);
  const aggregate = jest.spyOn(db.games, "aggregate");
  const find = jest.spyOn(db.games, "find");
  const faced = new Set();
  await facedCharacters(db.games, MATCHABLE_GAME, TARGET, faced, OWNER);
  expect([...faced].sort()).toEqual([MINE, RIVAL].sort());
  expect(find).not.toHaveBeenCalled();
  const reads = aggregate.mock.calls.map(([pipeline, options]) => [pipeline, options]);
  jest.restoreAllMocks();
  // No read is open-ended: two seats of 2,048 games and the caller's 64 uploads.
  expect(reads.map(([pipeline]) => pipeline.filter(stage => stage.$limit).map(stage => stage.$limit)))
    .toEqual([[2048], [2048], [64]]);
  const plans = [];
  for (const [pipeline, options] of reads) {
    expect(options).toEqual({ hint: expect.anything(), maxTimeMS: 1500 });
    const plan = await db.games.aggregate(pipeline, options).explain("executionStats");
    expect(valuesOf(plan, "stage")).not.toContain("COLLSCAN");
    plans.push([valuesOf(plan, "indexName")[0], Math.max(...valuesOf(plan, "totalDocsExamined"))]);
  }
  expect(plans).toEqual([["opponent.pulseId_1_userId_1_date_-1", 1], ["games_name_history_player", 1], ["userId_1_date_-1", 64]]);
});

test("a failed read adds nothing, removes nothing and cannot fail the comparison", async () => {
  const faced = new Set([PASSERBY]);
  const thrown = { aggregate: () => { throw new Error("unavailable"); } };
  const rejected = { aggregate: () => ({ toArray: async () => { throw new Error("timeout"); } }) };
  for (const games of [thrown, rejected, {}]) {
    await expect(facedCharacters(games, MATCHABLE_GAME, TARGET, faced, OWNER)).resolves.toBeUndefined();
  }
  expect([...faced]).toEqual([PASSERBY]);
  // One read can fail while the others still answer.
  const partial = { aggregate: jest.fn()
    .mockImplementationOnce(() => ({ toArray: async () => { throw new Error("timeout"); } }))
    .mockImplementationOnce(() => ({ toArray: async () => [{ _id: RIVAL }] }))
    .mockImplementationOnce(() => ({ toArray: async () => [{ _id: MINE }, { _id: TARGET }, { _id: "x" }, { _id: null }] })) };
  await facedCharacters(partial, MATCHABLE_GAME, TARGET, faced, OWNER);
  expect([...faced].sort()).toEqual([MINE, PASSERBY, RIVAL].sort());
});

test("a comparison still answers when every extra read fails", async () => {
  await owned(db, TARGET);
  await db.games.insertMany([...contributions(RIVAL, "Verrick"), MEETINGS["the game has no gameplay data"]()]);
  await matcher.community.entries(RACES);
  const aggregate = db.games.aggregate.bind(db.games);
  jest.spyOn(db.games, "aggregate").mockImplementation((pipeline, options) => {
    // Only the extra reads end by grouping on a single field.
    if (Object.keys(pipeline.at(-1)?.$group || {}).length === 1) throw new Error("unavailable");
    return aggregate(pipeline, options);
  });
  // Without the wider read this is the answer the comparison gave before.
  expect(listed(await matcher.findCandidates(OWNER, TARGET))).toEqual([RIVAL]);
  jest.restoreAllMocks();
  expect(listed(await matcher.findCandidates(OWNER, TARGET))).toEqual([]);
});
