// @ts-nocheck
"use strict";

/**
 * OpponentAccountRecordService — the account record behind a barcode
 * opponent.
 *
 * Invariants:
 *   - only the caller's own rows, and only rows whose replay name is a
 *     barcode; anything else makes no lookup
 *   - each fact keeps its own name; BattleTag numbers, account ids, stand-in
 *     names and the handles of characters the caller never played stay out
 *   - a removed profile shows nothing, and neither does any character on
 *     the same account, its replay names included; until the account's
 *     characters are listed that cannot be checked, and nothing SC2Pulse
 *     says is shown
 *   - an account SC2Pulse withholds shows nothing from SC2Pulse, whichever
 *     of its characters carries the mark
 *   - no name is shown with its BattleTag number, or with a number sign
 *   - the one name a list shows is the strongest statement on record: a pro
 *     profile, the character's own current name, another character on the
 *     account (played by the caller, ranked now, or with 30 games), a
 *     replay name, and last the account's own name
 *   - list labels converge, newest rows first: everything already known is
 *     served, and ``partial`` means only "ask again for more"
 *   - nothing is written to the caller's rows or to an identity store
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const {
  OpponentAccountRecordService, __internal: { MAX_LABEL_ROWS, MAX_SEEN_NAME_ROWS, MIN_LABEL_GAMES },
} = require("../src/services/opponentAccountRecord");
const { PulseIdentityCache } = require("../src/services/pulseIdentityCache");

const { link } = require("./helpers/identityGameplayFixtures");
const { entry, account, ok, fail, none, valuesOf, asks, pulse, storedRecord } = require("./helpers/pulseCharacterRows");

const USER = "user_owner";
const BARCODE = "2-S2-1-5550001";
const MAIN = "1-S2-1-7301001";
const KOREAN = "3-S2-1-13";
const CHECKED = "2026-12-31T00:00:00.000Z";

let mongo;
let db;
let clock;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "sc2tools_test_account_record", awaitBackgroundIndexes: true });
});

afterEach(() => { jest.restoreAllMocks(); });

afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  clock = Date.parse(CHECKED);
  await Promise.all([
    db.opponents.deleteMany({}), db.games.deleteMany({}), db.communityReports.deleteMany({}),
    db.pulseCharacterLinks.deleteMany({}), db.pulseAccounts.deleteMany({}),
  ]);
});

/** The service over a stand-in SC2Pulse that knows ``characters``. */
function build(characters) {
  const fetchImpl = typeof characters === "function" ? characters : pulse(characters);
  const identityCache = new PulseIdentityCache(db.pulseCharacterLinks, { fetchImpl, now: () => clock, paceMs: 0 });
  return { fetchImpl, records: new OpponentAccountRecordService(db, { identityCache, now: () => clock }) };
}

const opponent = (pulseId, extra = {}) => ({
  userId: USER, pulseId, displayNameSample: "IIIIIIIIIIII", gameCount: 3, lastSeen: new Date(clock), ...extra,
});
/** An uploaded replay in which ``toon`` played under ``name``. */
const replay = (i, toon, name) => ({
  userId: `uploader-${i}`, gameId: `replay-${i}`, date: new Date(Date.UTC(2026, 5, i)), myRace: "T",
  myToonHandle: "1-S2-1-999", myDisplayName: "Uploader", myPlaySignature: { version: 3 }, playerCount: 2,
  matchFormat: "1v1", opponent: { pulseId: toon, toonHandle: toon, displayName: name, race: "Protoss" },
});
const removal = (toon) => ({ targetType: "opponent", targetId: toon, resolution: "remove", resolvedAt: new Date(clock) });
const NOTHING_SEEN = { seenNames: [], seenNamesIncomplete: false };

test("lists every fact on record, each under its own name", async () => {
  await db.opponents.insertMany([
    opponent(BARCODE), opponent(MAIN, { displayNameSample: "Smurf1", gameCount: 7 }),
    // Someone else has played the Korean character; the caller has not.
    opponent(KOREAN, { userId: "user_other", displayNameSample: "Smurf2", gameCount: 9 }),
  ]);
  await db.games.insertMany([replay(1, BARCODE, "OldName"), replay(2, BARCODE, "OldName"), replay(3, BARCODE, "IIIIIIIIIIII")]);
  const rows = account(7001, [BARCODE, MAIN, KOREAN], { battleTag: "Zephyr#40417", pro: { id: 42, nickname: "Zephyr" } });
  rows[2].currentStats.rating = 4410;
  const { records, fetchImpl } = build(rows);
  const record = await records.recordFor(USER, BARCODE);
  expect(record).toEqual({
    status: "ready", checkedAt: CHECKED, partial: false,
    label: { name: "Zephyr", source: "pro" },
    pro: "Zephyr",
    currentName: null,
    account: { kind: "readable", name: "Zephyr" },
    charactersListed: true,
    characters: [
      { name: "Smurf1", region: "NA", race: "Zerg", games: 200, rating: null, ratingMax: 4800, leagueMax: 5, pulseId: MAIN, yourGames: 7 },
      { name: "Smurf2", region: "KR", race: "Zerg", games: 300, rating: 4410, ratingMax: 4800, leagueMax: 5 },
    ],
    unnamedCharacters: 0,
    seenNames: [{ name: "OldName", games: 2, lastSeen: "2026-06-02T00:00:00.000Z" }],
    seenNamesIncomplete: false,
  });
  // No BattleTag number, account id, character id, or handle of a character never played.
  expect(JSON.stringify(record)).not.toMatch(/40417|7001|3-S2-1-13/);
  expect(asks(fetchImpl, "toonHandle")).toHaveLength(1);
  expect(asks(fetchImpl, "accountId")).toHaveLength(1);
});

test("answers null for an opponent that is not the caller's", async () => {
  await db.opponents.insertOne(opponent(BARCODE, { userId: "user_other" }));
  const { records, fetchImpl } = build(account(7001, [BARCODE, MAIN]));
  expect(await records.recordFor(USER, BARCODE)).toBeNull();
  expect(await records.recordFor(USER, "1-S2-1-404")).toBeNull();
  expect(fetchImpl).not.toHaveBeenCalled();
});

test.each([
  ["a readable name", BARCODE, "Zephyr", "not_barcode"],
  ["a blank name", BARCODE, "", "not_barcode"],
  ["a region SC2Pulse has no ladder for", "6-S2-1-77", "IIIIIIIIIIII", "unsupported"],
  ["the test realm", "98-S2-1-77", "lIlIlIlIlI", "unsupported"],
])("makes no lookup for %s", async (_label, pulseId, displayNameSample, status) => {
  await db.opponents.insertOne(opponent(pulseId, { displayNameSample }));
  const { records, fetchImpl } = build(account(7001, [BARCODE, MAIN]));
  expect(await records.recordFor(USER, pulseId)).toEqual({ status });
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(await db.pulseCharacterLinks.countDocuments({})).toBe(0);
});

/** The label for BARCODE given what SC2Pulse lists, whom the caller has played and what replays show. */
async function labelFor(characters, { faced = [], seen = [] } = {}) {
  await db.opponents.insertMany([opponent(BARCODE), ...faced.map((pulseId) => opponent(pulseId, { displayNameSample: "x" }))]);
  if (seen.length) await db.games.insertMany(seen.map((name, i) => replay(i + 1, BARCODE, name)));
  return (await build(characters).records.recordFor(USER, BARCODE)).label;
}
const alone = (extra) => [entry({ id: 9001, handle: BARCODE, accountId: 7001, battleTag: "f#123456", ...extra })];

test("label: a pro profile comes first, before the character's own current name", async () => {
  const rows = account(7001, [BARCODE, MAIN], { battleTag: "Tag#1", pro: { id: 4, nickname: "Quartz" } });
  rows[0].members.character.name = "Visible#5";
  expect(await labelFor(rows, { faced: [MAIN], seen: ["OldName"] })).toEqual({ name: "Quartz", source: "pro" });
});

test("label: then the character's own current name, before any other character", async () => {
  const rows = account(7001, [BARCODE, MAIN, KOREAN], { battleTag: "Tag#1" });
  rows[0].members.character.name = "Visible#5";
  expect(await labelFor(rows, { faced: [MAIN], seen: ["OldName"] })).toEqual({ name: "Visible", source: "current_name" });
});

test("label: then a character on the account the caller has played", async () => {
  const rows = account(7001, [BARCODE, MAIN, KOREAN], { battleTag: "Tag#1" });
  rows[2].currentStats.rating = 5000;
  expect(await labelFor(rows, { faced: [MAIN], seen: ["OldName"] })).toEqual({ name: "Smurf1", source: "character" });
});

test("label: else one ranked this season, before a more played one", async () => {
  const rows = account(7001, [BARCODE, MAIN, KOREAN], { battleTag: "Tag#1" });
  rows[1].currentStats.rating = 3900;
  expect(await labelFor(rows, { seen: ["OldName"] })).toEqual({ name: "Smurf1", source: "character" });
});

test("label: else the most played character on the account", async () => {
  const rows = account(7001, [BARCODE, MAIN, KOREAN], { battleTag: "Tag#1" });
  expect(await labelFor(rows, { seen: ["OldName"] })).toEqual({ name: "Smurf2", source: "character" });
});

test.each([
  [MIN_LABEL_GAMES, { name: "Barely", source: "character" }],
  [MIN_LABEL_GAMES - 1, { name: "OldName", source: "seen_name" }],
])("label: an unranked character nobody played names the row from %i games", async (games, label) => {
  const rows = [
    entry({ id: 9001, handle: BARCODE, accountId: 7001, battleTag: "Tag#1" }),
    entry({ id: 9002, handle: MAIN, accountId: 7001, name: "Barely#1", games, battleTag: "Tag#1" }),
  ];
  expect(await labelFor(rows, { seen: ["OldName"] })).toEqual(label);
});

test("label: a character ranked this season names the row whatever its game count", async () => {
  const rows = [
    entry({ id: 9001, handle: BARCODE, accountId: 7001, battleTag: "Tag#1" }),
    entry({ id: 9002, handle: MAIN, accountId: 7001, name: "Fresh#1", games: 2, ratingNow: 3900, battleTag: "Tag#1" }),
  ];
  expect(await labelFor(rows, { seen: ["OldName"] })).toEqual({ name: "Fresh", source: "character" });
});

test("label: then a name it carried in a replay, before the account's own name", async () => {
  expect(await labelFor(alone({ battleTag: "Tag#1" }), { seen: ["OldName", "NewerName"] }))
    .toEqual({ name: "NewerName", source: "seen_name" });
});

test("label: last the account's own name", async () => {
  expect(await labelFor(alone({ battleTag: "Tag#1" }))).toEqual({ name: "Tag", source: "account" });
});

test("label: none when every name on record is a barcode or a stand-in", async () => {
  const rows = [
    entry({ id: 9001, handle: BARCODE, accountId: 7001, battleTag: "IIIIIIII#9" }),
    entry({ id: 9002, handle: MAIN, accountId: 7001, name: "f#4411", battleTag: "IIIIIIII#9" }),
    entry({ id: 9003, handle: KOREAN, accountId: 7001, name: "lIlIlIlI#3", battleTag: "IIIIIIII#9" }),
  ];
  await db.opponents.insertOne(opponent(BARCODE));
  expect(await build(rows).records.recordFor(USER, BARCODE)).toEqual({
    status: "ready", checkedAt: CHECKED, partial: false, label: null, pro: null, currentName: null,
    account: { kind: "barcode", name: null }, charactersListed: true, characters: [], unnamedCharacters: 2, ...NOTHING_SEEN,
  });
});

test("a stand-in account name is never shown as a name", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  const record = await build(alone({})).records.recordFor(USER, BARCODE);
  expect(record.account).toEqual({ kind: "placeholder", name: null });
  expect(record.label).toBeNull();
});

test("a character on the account whose handle is unknown is counted, never named", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  const rows = account(7001, [BARCODE, MAIN], { battleTag: "Tag#1" });
  // No region: no handle can be built, so it cannot be checked against removed profiles.
  delete rows[1].members.character.region;
  const record = await build(rows).records.recordFor(USER, BARCODE);
  expect(record).toMatchObject({ status: "ready", charactersListed: true, characters: [], unnamedCharacters: 1 });
  expect(record.label).toEqual({ name: "Tag", source: "account" });
  expect(JSON.stringify(record)).not.toMatch(/Smurf/);
});

test("a removed profile shows nothing and is never looked up", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  await db.games.insertOne(replay(1, BARCODE, "OldName"));
  await db.communityReports.insertOne(removal(BARCODE));
  const { records, fetchImpl } = build(account(7001, [BARCODE, MAIN]));
  expect(await records.recordFor(USER, BARCODE)).toEqual({ status: "withheld" });
  expect(await records.labelsFor(USER)).toEqual({ labels: {}, partial: false });
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("a removed character on the same account withholds the whole record", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  await db.games.insertOne(replay(1, BARCODE, "OldName"));
  await db.communityReports.insertOne(removal(MAIN));
  const { records } = build(account(7001, [BARCODE, MAIN, KOREAN], { battleTag: "Zephyr#1", pro: { id: 4, nickname: "Zephyr" } }));
  expect(await records.recordFor(USER, BARCODE)).toEqual({ status: "withheld" });
  expect(await records.labelsFor(USER)).toEqual({ labels: {}, partial: false });
});

test.each([
  ["cannot be reached", async () => fail(503)],
  ["knows none of them", async () => none()],
])("a removal covers the account also when SC2Pulse %s and only older link rows tie it together", async (_what, answer) => {
  await db.opponents.insertOne(opponent(BARCODE));
  await db.games.insertOne(replay(1, BARCODE, "OldName"));
  await db.pulseCharacterLinks.insertMany([link(BARCODE, "9101"), link(MAIN, "9101")]);
  expect((await build(answer).records.recordFor(USER, BARCODE)).label).toEqual({ name: "OldName", source: "seen_name" });
  expect((await build(answer).records.labelsFor(USER)).labels).toEqual({ [BARCODE]: { name: "OldName", source: "seen_name" } });
  await db.communityReports.insertOne(removal(MAIN));
  expect(await build(answer).records.recordFor(USER, BARCODE)).toEqual({ status: "withheld" });
  expect((await build(answer).records.labelsFor(USER)).labels).toEqual({});
});

test("a removal that lands while the record is being read still withholds it", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  await db.games.insertOne(replay(1, BARCODE, "OldName"));
  const { records } = build(account(7001, [BARCODE, MAIN], { battleTag: "Zephyr#1" }));
  const read = db.communityReports.aggregate.bind(db.communityReports);
  // The first check finds no removal; the report is resolved right after it.
  const spy = jest.spyOn(db.communityReports, "aggregate").mockImplementationOnce((...args) => ({
    toArray: async () => {
      const rows = await read(...args).toArray();
      await db.communityReports.insertOne(removal(BARCODE));
      return rows;
    },
  }));
  try {
    expect(await records.recordFor(USER, BARCODE)).toEqual({ status: "withheld" });
  } finally {
    spy.mockRestore();
  }
});

test("a removal that was later reversed does not withhold", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  await db.communityReports.insertMany([
    { ...removal(BARCODE), resolvedAt: new Date(clock - 1000) },
    { ...removal(BARCODE), resolution: "keep" },
  ]);
  expect((await build(account(7001, [BARCODE, MAIN])).records.recordFor(USER, BARCODE)).status).toBe("ready");
});

test.each([
  ["marks hidden", { hidden: true }],
  ["flags with restrictions", { restrictions: true }],
])("an account SC2Pulse %s shows nothing from SC2Pulse", async (_label, extra) => {
  await db.opponents.insertOne(opponent(BARCODE));
  await db.games.insertOne(replay(1, BARCODE, "OldName"));
  const rows = account(7001, [BARCODE, MAIN], { battleTag: "Zephyr#1", name: "Visible#2", pro: { id: 4, nickname: "Zephyr" }, ...extra });
  const { records, fetchImpl } = build(rows);
  const record = await records.recordFor(USER, BARCODE);
  expect(record).toMatchObject({
    status: "ready", partial: false, pro: null, currentName: null, account: { kind: "hidden", name: null },
    charactersListed: false, characters: [], unnamedCharacters: 0, label: { name: "OldName", source: "seen_name" },
  });
  expect(JSON.stringify(record)).not.toMatch(/Zephyr|Visible/);
  expect(asks(fetchImpl, "accountId")).toHaveLength(0);
});

test("an account marked as withheld on another of its characters shows nothing from SC2Pulse either", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  await db.games.insertOne(replay(1, BARCODE, "OldName"));
  await db.pulseCharacterLinks.insertMany([
    link(BARCODE, "9101"), { ...link(MAIN, "9101"), ...storedRecord(MAIN, { accountTag: "hidden" }) },
  ]);
  const { records } = build(account(7001, [BARCODE, KOREAN], { battleTag: "Zephyr#1", name: "Visible#2", pro: { id: 4, nickname: "Zephyr" } }));
  const record = await records.recordFor(USER, BARCODE);
  expect(record).toMatchObject({
    status: "ready", pro: null, currentName: null, account: { kind: "hidden", name: null },
    charactersListed: false, characters: [], unnamedCharacters: 0, label: { name: "OldName", source: "seen_name" },
  });
  expect(JSON.stringify(record)).not.toMatch(/Zephyr|Visible/);
  expect((await records.labelsFor(USER)).labels).toEqual({ [BARCODE]: { name: "OldName", source: "seen_name" } });
});

test("an account with one flagged character shows nothing from SC2Pulse, and a removal of that character still counts", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  await db.games.insertOne(replay(1, BARCODE, "OldName"));
  const rows = account(7001, [BARCODE, MAIN], { battleTag: "Zephyr#1", name: "Visible#2", pro: { id: 4, nickname: "Zephyr" } });
  rows[1].members.restrictions = true;
  const { records } = build(rows);
  const record = await records.recordFor(USER, BARCODE);
  expect(record).toMatchObject({
    status: "ready", partial: false, pro: null, currentName: null, account: { kind: "hidden", name: null },
    charactersListed: false, characters: [], unnamedCharacters: 0, label: { name: "OldName", source: "seen_name" },
  });
  expect(JSON.stringify(record)).not.toMatch(/Zephyr|Visible|Smurf/);
  await db.communityReports.insertOne(removal(MAIN));
  expect(await records.recordFor(USER, BARCODE)).toEqual({ status: "withheld" });
  expect((await records.labelsFor(USER)).labels).toEqual({});
});

describe("a removal on the account keeps counting", () => {
  const rows = () => account(7001, [BARCODE, MAIN], { battleTag: "Zephyr#1" });
  const withheld = async (records) => {
    expect(await records.recordFor(USER, BARCODE)).toEqual({ status: "withheld" });
    expect((await records.labelsFor(USER)).labels).toEqual({});
  };

  beforeEach(async () => {
    await db.opponents.insertOne(opponent(BARCODE));
    await db.games.insertOne(replay(1, BARCODE, "OldName"));
    await db.communityReports.insertOne(removal(MAIN));
  });

  test.each([
    ["hides the account", () => ok(account(7001, [BARCODE, MAIN], { hidden: true }))],
    ["no longer knows the character", () => none()],
    ["no longer lists the other character", () => ok(account(7001, [BARCODE]))],
  ])("after SC2Pulse %s", async (_what, later) => {
    let changed = false;
    const first = pulse(rows());
    const { records } = build(async (url) => (changed ? later() : first(url)));
    await withheld(records);
    changed = true;
    clock += 8 * 24 * 60 * 60 * 1000;
    await withheld(records);
    await withheld(records);
  });

  test("after one failed read of the stored answer, whose place a shorter one then takes", async () => {
    let listing = true;
    const answer = pulse(rows());
    const { records } = build(async (url) => (url.includes("?accountId=") && !listing ? fail(500) : answer(url)));
    await withheld(records);
    listing = false;
    jest.spyOn(db.pulseCharacterLinks, "find").mockImplementationOnce(() => { throw new Error("timed out"); });
    await withheld(records);
    await withheld(records);
    expect((await db.pulseCharacterLinks.findOne({ "identity.toonHandle": BARCODE })).identity.roster).toBeNull();
  });
});

test.each([["pulseCharacterLinks", "find", 2], ["pulseAccounts", "find", 1], ["communityReports", "aggregate", 2]])(
  "nothing is answered when a removal cannot be checked: a failed read of %s", async (collection, method, failing) => {
    await db.opponents.insertOne(opponent(BARCODE));
    await db.games.insertOne(replay(1, BARCODE, "OldName"));
    const { records } = build(account(7001, [BARCODE, MAIN], { battleTag: "Zephyr#1" }));
    await records.recordFor(USER, BARCODE);
    for (const ask of [() => records.recordFor(USER, BARCODE), () => records.labelsFor(USER)]) {
      const read = db[collection][method].bind(db[collection]);
      let reads = 0;
      const spy = jest.spyOn(db[collection], method).mockImplementation((...args) => {
        reads += 1;
        if (reads < failing) return read(...args);
        throw new Error("timed out");
      });
      await expect(ask()).rejects.toThrow("timed out");
      spy.mockRestore();
    }
  },
);

test("a stored account name is checked again on its way out", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  const stored = storedRecord(BARCODE, { others: [MAIN], at: new Date(clock) });
  stored.identity.accountName = "Owner#40417";
  await db.pulseCharacterLinks.insertOne(stored);
  const record = await build([]).records.recordFor(USER, BARCODE);
  expect(record).toMatchObject({ status: "ready", account: { kind: "readable", name: "Owner" } });
  expect(JSON.stringify(record)).not.toContain("40417");
});

test("no name is shown with its number, whoever wrote it that way", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  // Uploaded replays can carry any text, and two spellings of one name are one name.
  await db.games.insertMany(["Ember#1234", "Ember", "Ash\uFF0377", "Two#Parts", "IIII#9"].map((name, i) => replay(i + 1, BARCODE, name)));
  const rows = account(7001, [BARCODE, MAIN, KOREAN], { battleTag: "Tag#40417", pro: { id: 4, nickname: "Zephyr#4455" } });
  rows[0].members.character.name = "Visible#Name#56789";
  rows[2].members.character.name = "Smurf#Two#31313";
  const record = await build(rows).records.recordFor(USER, BARCODE);
  expect(record).toMatchObject({
    pro: "Zephyr", label: { name: "Zephyr", source: "pro" }, currentName: null, account: { kind: "readable", name: "Tag" },
    unnamedCharacters: 1,
  });
  expect(record.characters.map(({ name }) => name)).toEqual(["Smurf1"]);
  expect(record.seenNames.map(({ name, games }) => [name, games])).toEqual([["Ash", 1], ["Ember", 2]]);
  expect(JSON.stringify(record)).not.toMatch(/#|\uFF03|1234|40417|4455|56789|31313/);
});

test("a character SC2Pulse does not track still shows its replay names", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  await db.games.insertOne(replay(4, BARCODE, "OldName"));
  expect(await build([]).records.recordFor(USER, BARCODE)).toEqual({
    status: "unknown_character", label: { name: "OldName", source: "seen_name" },
    seenNames: [{ name: "OldName", games: 1, lastSeen: "2026-06-04T00:00:00.000Z" }], seenNamesIncomplete: false,
  });
});

test("says unavailable when SC2Pulse cannot be reached and nothing is cached", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  expect(await build(async () => fail(503)).records.recordFor(USER, BARCODE))
    .toEqual({ status: "unavailable", label: null, ...NOTHING_SEEN });
});

test.each([
  ["cannot be listed now", () => fail(500), true],
  ["cannot be listed at all", () => none(), false],
])("says nothing SC2Pulse knows while the account's characters %s", async (_label, answer, partial) => {
  await db.opponents.insertOne(opponent(BARCODE));
  // One of them was removed, which only the list can show.
  await db.communityReports.insertOne(removal(MAIN));
  const known = pulse(account(7001, [BARCODE, MAIN], { name: "Visible#5", battleTag: "Zephyr#1", pro: { id: 4, nickname: "Zephyr" } }));
  const { records } = build(jest.fn(async (url) => (url.includes("?accountId=") ? answer() : known(url))));
  expect(await records.recordFor(USER, BARCODE)).toEqual({
    status: "ready", checkedAt: CHECKED, partial, label: null, pro: null, currentName: null,
    account: { kind: "none", name: null }, charactersListed: false, characters: [], unnamedCharacters: 0, ...NOTHING_SEEN,
  });
  expect(await records.labelsFor(USER)).toEqual({ labels: {}, partial });
});

test("an account SC2Pulse cannot list is \"not known\", not \"no other characters\", and not worth asking again", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  const rows = account(7001, [BARCODE, MAIN], { battleTag: "Zephyr#1", pro: { id: 4, nickname: "Zephyr" } });
  const answer = pulse(rows);
  const { records } = build(jest.fn(async (url) => (url.includes("?accountId=") ? none() : answer(url))));
  expect(await records.recordFor(USER, BARCODE)).toMatchObject({
    status: "ready", partial: false, charactersListed: false, pro: null, account: { kind: "none", name: null }, characters: [],
  });
});

test("two reads of one record at a time share one lookup, and the next one starts afresh", async () => {
  await db.opponents.insertMany([opponent(BARCODE), { ...opponent(BARCODE), userId: "user_other" }]);
  const { records, fetchImpl } = build(account(7001, [BARCODE, MAIN]));
  const lookup = jest.spyOn(records.identityCache, "lookup");
  const [one, two, others] = await Promise.all([records.recordFor(USER, BARCODE), records.recordFor(USER, BARCODE), records.recordFor("user_other", BARCODE)]);
  expect(one.characters).toHaveLength(1);
  expect(two).toEqual(one);
  expect(others).toEqual(one);
  // One for each of the two callers.
  expect(lookup).toHaveBeenCalledTimes(2);
  fetchImpl.mockClear();
  lookup.mockRejectedValueOnce(new Error("timed out"));
  await expect(records.recordFor(USER, BARCODE)).rejects.toThrow("timed out");
  expect(await records.recordFor(USER, BARCODE)).toEqual(one);
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("reads without writing to the caller's rows or to an identity store", async () => {
  await db.opponents.insertMany([opponent(BARCODE), opponent(MAIN, { displayNameSample: "Smurf1" })]);
  const before = await db.opponents.find({}).sort({ pulseId: 1 }).toArray();
  const { records } = build(account(7001, [BARCODE, MAIN], { battleTag: "Zephyr#1", pro: { id: 4, nickname: "Zephyr" } }));
  expect((await records.recordFor(USER, BARCODE)).pro).toBe("Zephyr");
  expect((await records.labelsFor(USER)).labels[BARCODE]).toEqual({ name: "Zephyr", source: "pro" });
  expect(await db.opponents.find({}).sort({ pulseId: 1 }).toArray()).toEqual(before);
  for (const store of ["pulseAccounts", "playerIdentities", "playerIdentityDirectory", "playerIdentitySubmissions"]) {
    expect(await db[store].countDocuments({})).toBe(0);
  }
});

test("labels: one name for each of the caller's barcode rows, in two SC2Pulse requests", async () => {
  const second = "1-S2-1-31";
  const third = "1-S2-1-32";
  const fourth = "1-S2-1-39";
  await db.opponents.insertMany([
    opponent(BARCODE), opponent(second), opponent(third), opponent(fourth), opponent("1-S2-1-33"),
    opponent("1-S2-1-34", { displayNameSample: "Readable" }),
    opponent("1-S2-1-35", { revealedName: "Quartz" }),
    opponent("6-S2-1-36"),
    opponent("1-S2-1-37", { userId: "user_other" }),
  ]);
  await db.games.insertMany([replay(1, third, "OldName"), replay(2, fourth, "WasNamed")]);
  const { records, fetchImpl } = build([
    ...account(7001, [BARCODE, MAIN]),
    ...account(7002, [second], { battleTag: "Tag#5" }),
    ...account(7003, [third], { battleTag: "IIIIII#5" }),
    ...account(7004, [fourth], { battleTag: "Acct#5" }),
    ...account(7005, ["1-S2-1-35"], { pro: { id: 9, nickname: "Quartz" } }),
    ...account(7006, ["1-S2-1-37", "2-S2-1-38"]),
  ]);
  expect(await records.labelsFor(USER)).toEqual({
    labels: {
      [BARCODE]: { name: "Smurf1", source: "character" },
      [second]: { name: "Tag", source: "account" },
      [third]: { name: "OldName", source: "seen_name" },
      // A name the character itself carried says more than the account's name.
      [fourth]: { name: "WasNamed", source: "seen_name" },
    },
    partial: false,
  });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(valuesOf(asks(fetchImpl, "toonHandle")[0][0]).sort()).toEqual([BARCODE, second, third, fourth, "1-S2-1-33"].sort());
  // Asked again, everything comes from the cache.
  await records.labelsFor(USER);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

test("labels: the newest rows, converging over repeated calls without asking twice", async () => {
  const rows = Array.from({ length: MAX_LABEL_ROWS + 3 }, (_, i) => (
    opponent(`1-S2-1-${1000 + i}`, { lastSeen: new Date(clock - i * 1000) })));
  await db.opponents.insertMany(rows);
  const row = (id) => entry({ id, handle: `1-S2-1-${id}`, accountId: id, name: "Now#1", battleTag: "IIII#1" });
  const fetchImpl = jest.fn(async (url) => ok(valuesOf(url).map((value) => row(Number(value.split("-").pop())))));
  const { records } = build(fetchImpl);
  const newest = (count) => rows.slice(0, count).map(({ pulseId }) => pulseId).sort();
  const first = await records.labelsFor(USER);
  // The newest rows are labelled in full at once.
  expect(first.partial).toBe(true);
  expect(Object.keys(first.labels).sort()).toEqual(newest(300));
  expect(first.labels["1-S2-1-1000"]).toEqual({ name: "Now", source: "current_name" });
  // The list on screen asks three more times, and that is enough.
  await records.labelsFor(USER);
  await records.labelsFor(USER);
  const fourth = await records.labelsFor(USER);
  expect(fourth.partial).toBe(false);
  expect(Object.keys(fourth.labels).sort()).toEqual(newest(MAX_LABEL_ROWS));
  expect([asks(fetchImpl, "toonHandle").length, asks(fetchImpl, "accountId").length]).toEqual([4, 10]);
  await records.labelsFor(USER);
  expect(fetchImpl).toHaveBeenCalledTimes(14);
}, 60000);

test("labels: a barcode is found in the database however it is written, and no other name is", async () => {
  const names = ["IIII", "[oM] lIlI", "<TaG>IIII", "IIII#1234", "II\u200bII", "I\u0301I\u0301", "\u00cd\u00ce", "\uff29\uff4c", "\u0406\u0456",
    // Blank to the filter, or readable, or only partly a barcode: none is a barcode.
    "", "  ", "[oM]", "\u3164", "Illidan", "[oM] Ember", "IIIIa"];
  const handles = names.map((_name, i) => `1-S2-1-${1000 + i}`);
  await db.opponents.insertMany(handles.map((handle, i) => opponent(handle, { displayNameSample: names[i] })));
  const { records } = build(handles.flatMap((handle, i) => account(5000 + i, [handle], { battleTag: "Zephyr#1" })));
  const { labels } = await records.labelsFor(USER);
  expect(Object.keys(labels).map((handle) => names[handles.indexOf(handle)]).sort()).toEqual(names.slice(0, 9).sort());
});

/** Barcode rows SC2Pulse does not know, each of which was once seen under a name. */
async function rowsSeenInReplays(count) {
  const handles = Array.from({ length: count }, (_, i) => `1-S2-1-${1000 + i}`);
  await db.opponents.insertMany(handles.map((handle, i) => opponent(handle, { lastSeen: new Date(clock - i * 1000) })));
  await db.games.insertMany(handles.map((handle, i) => replay(i + 1, handle, `Was${i}`)));
  return handles;
}

test("labels: names from replays are read a part at a time, and each row once", async () => {
  const handles = await rowsSeenInReplays(MAX_SEEN_NAME_ROWS + 5);
  const { records } = build([]);
  const first = await records.labelsFor(USER);
  expect(first.partial).toBe(true);
  expect(Object.keys(first.labels).sort()).toEqual(handles.slice(0, MAX_SEEN_NAME_ROWS).sort());
  const second = await records.labelsFor(USER);
  expect(second.partial).toBe(false);
  expect(Object.keys(second.labels)).toHaveLength(handles.length);
  expect(second.labels[handles[0]]).toEqual({ name: "Was0", source: "seen_name" });
  const reads = jest.spyOn(db.games, "find");
  try {
    expect(await records.labelsFor(USER)).toEqual(second);
    expect(reads).not.toHaveBeenCalled();
    // An hour later they are read again.
    clock += 60 * 60 * 1000;
    await records.labelsFor(USER);
    expect(reads).toHaveBeenCalled();
  } finally {
    reads.mockRestore();
  }
});

test("labels: a name from a replay is gone as soon as the profile is removed", async () => {
  const [removed, kept] = await rowsSeenInReplays(2);
  const { records } = build([]);
  expect(Object.keys((await records.labelsFor(USER)).labels).sort()).toEqual([removed, kept]);
  await db.communityReports.insertOne(removal(removed));
  expect((await records.labelsFor(USER)).labels).toEqual({ [kept]: { name: "Was1", source: "seen_name" } });
});

test("labels: a replay name that cannot be shown gives way to an older one that can", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  await db.games.insertMany([replay(1, BARCODE, "Ember#1234"), replay(2, BARCODE, "Two#Parts")]);
  expect((await build([]).records.labelsFor(USER)).labels).toEqual({ [BARCODE]: { name: "Ember", source: "seen_name" } });
});

test("labels: replay names that could not be read are still to come", async () => {
  await rowsSeenInReplays(1);
  const { records } = build([]);
  const broken = jest.spyOn(db.games, "find").mockImplementation(() => { throw new Error("timed out"); });
  try {
    expect(await records.labelsFor(USER)).toEqual({ labels: {}, partial: true });
  } finally {
    broken.mockRestore();
  }
  expect(await records.labelsFor(USER)).toEqual({ labels: { "1-S2-1-1000": { name: "Was0", source: "seen_name" } }, partial: false });
});

test("labels: an outage answers with what is known and says partial", async () => {
  await db.opponents.insertOne(opponent(BARCODE));
  expect(await build(async () => fail(503)).records.labelsFor(USER)).toEqual({ labels: {}, partial: true });
});
