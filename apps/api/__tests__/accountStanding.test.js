// @ts-nocheck
"use strict";

/**
 * accountStanding — what was decided about a whole Battle.net account.
 *
 * Invariants:
 *   - one removed character counts for every handle on its account, by
 *     whichever row, id or list the database knows that they belong together
 *   - it still counts after SC2Pulse took an answer back or withheld it
 *   - one row that SC2Pulse marked as withheld counts for the whole account,
 *     for a month, or until that same account is listed again. It counts for
 *     no other account its character was on, nor for whom it left there
 *   - each account is judged by itself, and a removal that was reversed
 *     later does not count
 *   - a read that fails is an error, never "nothing is known"
 *   - it only reads, and no request leaves the process
 *
 * Every handle here is made up.
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { accountStanding, withheldAccounts, readWithheldAccounts } = require("../src/services/accountStanding");

const { link } = require("./helpers/identityGameplayFixtures");
const { storedRecord } = require("./helpers/pulseCharacterRows");

const DAY = 24 * 60 * 60 * 1000;
const BARCODE = "2-S2-1-5550001";
const MAIN = "1-S2-1-7301001";
const KOREAN = "3-S2-1-13";
const STRANGER = "2-S2-1-5550009";
const NOTHING = { removed: new Set(), hidden: new Set() };
const REMOVED = { removed: new Set([BARCODE]), hidden: new Set() };
const realFetch = globalThis.fetch;

let mongo;
let db;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "sc2tools_test_account_standing" });
  globalThis.fetch = jest.fn(async () => { throw new Error("network_disabled_in_tests"); });
});

afterAll(async () => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  globalThis.fetch = realFetch;
  if (db) await db.close();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([db.communityReports.deleteMany({}), db.pulseCharacterLinks.deleteMany({}), db.pulseAccounts.deleteMany({})]);
});

afterEach(() => { jest.restoreAllMocks(); });

const decide = (targetId, resolution = "remove", at = 100) =>
  db.communityReports.insertOne({ targetType: "opponent", targetId, resolution, resolvedAt: new Date(at) });
/** The link row of a character SC2Pulse does not return any more (pulseCharacterLinks.js). */
const vanished = (toonHandle, pastAccountId) => ({ ...link(toonHandle, null), toonHandle: null, ...left(toonHandle, pastAccountId) });
/** What a link row keeps of the account its character was on. */
const left = (pastToonHandle, pastAccountId) => ({ pastAccountId, pastToonHandle, goneAt: new Date() });
/** An older link row written before handles were stored. */
const unnamed = (pulseCharacterId, accountId) => ({ pulseCharacterId, accountId, fetchedAt: new Date() });
const mapped = (toonHandle, pulseCharacterId) => ({ toonHandle, pulseCharacterId });

test("a handle nothing is known about stands on its own", async () => {
  await decide(STRANGER);
  expect(await accountStanding(db, [BARCODE])).toEqual(NOTHING);
  expect(await accountStanding(db, [BARCODE, STRANGER])).toEqual({ removed: new Set([STRANGER]), hidden: new Set() });
});

describe("a removed character counts for the others on its account when", () => {
  /** With these rows, MAIN's removal reaches the barcode, nobody else, and only while it stands. */
  async function expectTied(rows, accounts = []) {
    await db.pulseCharacterLinks.insertMany([...rows, link(STRANGER, "9102")]);
    if (accounts.length) await db.pulseAccounts.insertMany(accounts);
    expect(await accountStanding(db, [BARCODE, STRANGER])).toEqual(NOTHING);
    await decide(MAIN);
    expect(await accountStanding(db, [BARCODE, STRANGER])).toEqual(REMOVED);
    // A later decision put the profile back.
    await decide(MAIN, "dismiss", 200);
    expect(await accountStanding(db, [BARCODE, STRANGER])).toEqual(NOTHING);
  }

  test.each([
    ["the account record lists it", () => [storedRecord(BARCODE, { others: [KOREAN, MAIN] })]],
    ["the record of a third character on the account lists it",
      () => [storedRecord(BARCODE, { accountId: "9101" }), storedRecord(KOREAN, { accountId: "9101", others: [MAIN] })]],
    ["only the removed character's record lists the barcode", () => [storedRecord(MAIN, { others: [BARCODE] })]],
    ["only the record of a third character lists both", () => [storedRecord(KOREAN, { others: [BARCODE, MAIN] })]],
    ["a third character's record lists the barcode and an older link row knows the account",
      () => [storedRecord(KOREAN, { accountId: "9101", others: [BARCODE] }), link(MAIN, "9101")]],
    ["both have a record of the same account and neither is listed",
      () => [storedRecord(BARCODE, { accountId: "9101" }), storedRecord(MAIN, { accountId: "9101" })]],
    ["the record knows the account and an older link row the character",
      () => [storedRecord(BARCODE, { accountId: "9101" }), link(MAIN, "9101")]],
    ["an older link row knows the account and the other's record it too",
      () => [link(BARCODE, "9101"), storedRecord(MAIN, { accountId: "9101" })]],
    ["older link rows hold both", () => [link(BARCODE, "9101"), link(KOREAN, "9101"), link(MAIN, "9101")]],
    ["a handle has two link rows", () => [link(BARCODE, "9100"), { ...link(BARCODE, "9101"), pulseCharacterId: "77" }, link(MAIN, "9101")]],
    ["SC2Pulse does not know the barcode any more, and says so in the older link row", () => [vanished(BARCODE, "9101"), link(MAIN, "9101")]],
    ["SC2Pulse does not know the removed character any more", () => [link(BARCODE, "9101"), vanished(MAIN, "9101")]],
    ["the barcode is on another account now", () => [{ ...link(BARCODE, "9104"), ...left(BARCODE, "9101") }, link(MAIN, "9101")]],
    ["the removed character is on another account now", () => [link(BARCODE, "9101"), { ...link(MAIN, "9104"), ...left(MAIN, "9101") }]],
  ])("%s", async (_how, rows) => { await expectTied(rows()); });

  test.each([
    ["SC2Pulse took the barcode's answer back", null],
    ["SC2Pulse withholds the account since", "hidden"],
  ])("%s", async (_how, accountTag) => {
    await db.pulseCharacterLinks.insertOne(storedRecord(BARCODE, { accountTag, others: [MAIN] }));
    await decide(MAIN);
    expect((await accountStanding(db, [BARCODE])).removed).toEqual(new Set([BARCODE]));
  });

  test.each([
    ["its own link row has no handle, and one is on record for its id", () => [link(BARCODE, "9101"), unnamed("556", "9101")], [mapped(MAIN, "556")]],
    ["the barcode's link row has no handle, and one is on record for its id", () => [unnamed("555", "9101"), link(MAIN, "9101")], [mapped(BARCODE, "555")]],
    ["its id is also on record for a namesake", () => [link(BARCODE, "9101"), unnamed("556", "9101")], [mapped(KOREAN, "556"), mapped(MAIN, "556")]],
    ["the barcode's id is also on record for a namesake", () => [unnamed("555", "9101"), link(MAIN, "9101")], [mapped(BARCODE, "555"), mapped(KOREAN, "555")]],
  ])("%s", async (_how, rows, accounts) => { await expectTied(rows(), accounts); });
});

test("rows that do not say whose they are tie nobody to anybody", async () => {
  await db.pulseCharacterLinks.insertMany([
    // No account, and no handle on record.
    link(BARCODE, null), link(MAIN, null), unnamed("600", "9101"), link(STRANGER, "9101"),
  ]);
  await db.pulseAccounts.insertOne(mapped(KOREAN, "601"));
  for (const handle of [MAIN, KOREAN]) await decide(handle);
  expect(await accountStanding(db, [BARCODE, STRANGER])).toEqual(NOTHING);
});

test("an account SC2Pulse withholds is withheld for every handle on it", async () => {
  await db.pulseCharacterLinks.insertMany([
    { ...link(MAIN, "9101"), ...storedRecord(MAIN, { accountId: "9101", accountTag: "hidden" }) }, link(BARCODE, "9101"),
    { ...link(STRANGER, "9102"), ...storedRecord(STRANGER) }, storedRecord(KOREAN, { accountTag: "hidden", accountId: "9103" }),
  ]);
  expect(await accountStanding(db, [BARCODE, STRANGER, KOREAN]))
    .toEqual({ removed: new Set(), hidden: new Set([BARCODE, KOREAN]) });
});

test("the record that says so can be another character's, which lists the handle", async () => {
  await db.pulseCharacterLinks.insertMany([storedRecord(MAIN, { accountTag: "hidden", others: [BARCODE] }), storedRecord(STRANGER, { accountId: "7002" })]);
  expect(await accountStanding(db, [BARCODE, STRANGER])).toEqual({ removed: new Set(), hidden: new Set([BARCODE]) });
});

test.each([
  ["newer than", 1, [BARCODE]],
  ["older than", -1, []],
  // The list is asked for after the characters, so at the same moment it is the later word.
  ["as old as", 0, []],
])("another character's mark that is %s the list of the account decides accordingly", async (_age, days, hidden) => {
  const listedAt = Date.now() - 3 * DAY;
  await db.pulseCharacterLinks.insertMany([
    storedRecord(BARCODE, { accountId: "9101", others: [MAIN], at: new Date(listedAt) }),
    storedRecord(MAIN, { accountId: "9101", accountTag: "hidden", at: new Date(listedAt + days * DAY) }),
  ]);
  expect(await accountStanding(db, [BARCODE])).toEqual({ removed: new Set(), hidden: new Set(hidden) });
});

test.each([
  ["a link row's own mark", (withheldAt) => [{ ...link(BARCODE, "9101"), withheldAt }]],
  ["a link row's own mark, when SC2Pulse names no account with it,", (withheldAt) => [{ ...link(BARCODE, null), withheldAt }]],
  ["the mark in the link row of another character", (withheldAt) => [link(BARCODE, "9101"), { ...link(MAIN, "9101"), withheldAt }]],
  // Its row can be renewed for longer than that, when somebody goes on asking for a character that is gone.
  ["the mark in an account record", (at) => [link(BARCODE, "9101"), storedRecord(MAIN, { accountId: "9101", accountTag: "hidden", at })]],
])("%s counts for a month", async (_which, rowsWith) => {
  const ago = (ms) => new Date(Date.now() - ms);
  for (const [withheldAt, hidden] of [[ago(30 * DAY - 60_000), [BARCODE]], [ago(30 * DAY + 60_000), []]]) {
    await db.pulseCharacterLinks.deleteMany({});
    await db.pulseCharacterLinks.insertMany(rowsWith(withheldAt));
    expect(await accountStanding(db, [BARCODE])).toEqual({ removed: new Set(), hidden: new Set(hidden) });
  }
});

describe("a mark and a list of two different accounts", () => {
  const at = new Date();
  const later = new Date(at.getTime() + DAY);

  test("say nothing about each other: the character moved to an account nobody withholds", async () => {
    // The link row is older than the move; the account record has the new account with its list.
    await db.pulseCharacterLinks.insertOne({
      ...link(BARCODE, "9101"), withheldAt: at, ...storedRecord(BARCODE, { accountId: "9102", others: [KOREAN], at: later }),
    });
    expect((await accountStanding(db, [BARCODE])).hidden).toEqual(new Set([BARCODE]));
    // Once the link row is read again it has the new account too.
    await db.pulseCharacterLinks.updateOne({}, { $set: { accountId: "9102" } });
    expect(await accountStanding(db, [BARCODE])).toEqual(NOTHING);
  });

  test("the mark of a character that moved hides it, and the players on the account it is about, not those it left behind", async () => {
    const moved = { ...link(MAIN, "9104"), ...left(MAIN, "9101"), withheldAt: at };
    await db.pulseCharacterLinks.insertMany([moved, link(BARCODE, "9101"), link(KOREAN, "9104")]);
    const hidden = async () => (await accountStanding(db, [BARCODE, MAIN, KOREAN])).hidden;
    expect(await hidden()).toEqual(new Set([MAIN, KOREAN]));
    // A mark about the account it left reaches it there too.
    await db.pulseCharacterLinks.updateOne({ toonHandle: MAIN }, { $set: { withheldAt: null } });
    await db.pulseCharacterLinks.updateOne({ toonHandle: BARCODE }, { $set: { withheldAt: at } });
    expect(await hidden()).toEqual(new Set([BARCODE, MAIN]));
  });

  test.each([
    ["an account record", (when) => storedRecord(BARCODE, { accountId: "9101", others: [MAIN], at: when })],
    ["a link row", (when) => ({ ...link(BARCODE, "9101"), fetchedAt: when })],
  ])("a character that moved to a withheld account hides those its record still lists, until SC2Pulse is asked about them again (%s)", async (_which, own) => {
    const moved = storedRecord(MAIN, { accountId: "9104", accountTag: "hidden", others: [BARCODE], at });
    const hiddenWith = async (...rows) => {
      await db.pulseCharacterLinks.deleteMany({});
      await db.pulseCharacterLinks.insertMany([moved, ...rows]);
      return (await accountStanding(db, [BARCODE, MAIN])).hidden;
    };
    // The barcode can have moved with it: its own row is from before.
    expect(await hiddenWith(own(new Date(at.getTime() - 1)))).toEqual(new Set([MAIN, BARCODE]));
    for (const when of [at, later]) expect(await hiddenWith(own(when))).toEqual(new Set([MAIN]));
    // While no row of its own names the account, that list is all that is known of it.
    expect(await hiddenWith()).toEqual(new Set([MAIN, BARCODE]));
    expect(await hiddenWith({ ...link(BARCODE, null), fetchedAt: later })).toEqual(new Set([MAIN, BARCODE]));
  });

  test.each([
    ["the character's own link row", (row) => [{ ...row, ...link(BARCODE, "9101"), withheldAt: at }]],
    ["the link row of another character of the account", (row) => [row, { ...link(MAIN, "9101"), withheldAt: at }]],
    ["the link row of one that SC2Pulse does not return any more", (row) => [row, { ...vanished(MAIN, "9101"), withheldAt: at }]],
  ])("the mark can stand in %s, and a later list of that account outdates it", async (_where, rowsWith) => {
    const listedAt = (when) => ({ ...storedRecord(BARCODE, { accountId: "9101", others: [MAIN], at: when }) });
    await db.pulseCharacterLinks.insertMany(rowsWith(listedAt(new Date(at.getTime() - DAY))));
    expect(await accountStanding(db, [BARCODE])).toEqual({ removed: new Set(), hidden: new Set([BARCODE]) });
    await db.pulseCharacterLinks.updateOne({ "identity.toonHandle": BARCODE }, { $set: { "identity.rosterAt": later } });
    expect(await accountStanding(db, [BARCODE])).toEqual(NOTHING);
  });
});

describe("another character's record lists the barcode on a withheld account, and", () => {
  const on = (day) => new Date(Date.now() + (day - 9) * DAY);
  /** The record of day 2, when it had the mark. */
  const listing = (extra) => ({ ...storedRecord(MAIN, { accountId: "9104", accountTag: "hidden", others: [BARCODE], at: on(2) }), ...extra });
  const own = (day, extra) => ({ ...link(BARCODE, "9101"), fetchedAt: on(day), ...extra });
  const hiddenWith = async (...rows) => {
    await db.pulseCharacterLinks.insertMany(rows);
    return [...(await accountStanding(db, [BARCODE])).hidden];
  };
  const renewed = (field, day) => { const row = listing(); return { ...row, identity: { ...row.identity, [field]: on(day) } }; };

  test.each([
    ["SC2Pulse was asked about the barcode later", () => [listing(), own(3)], []],
    ["the mark is from after that", () => [renewed("withheldAt", 4), own(3)], [BARCODE]],
    ["the character was asked about again after that", () => [renewed("at", 4), own(3)], [BARCODE]],
    ["its link row was", () => [listing({ accountId: "9104", fetchedAt: on(4) }), own(3)], [BARCODE]],
    ["that account was listed again after that, and marked since", () => [renewed("rosterAt", 4), own(3), { ...link(KOREAN, "9104"), withheldAt: on(5) }], [BARCODE]],
    ["SC2Pulse does not know the barcode any more", () => [listing(), { ...vanished(BARCODE, "9101"), fetchedAt: on(5) }], [BARCODE]],
    ["its answer about the barcode was taken back", () => [listing(), storedRecord(BARCODE, { accountId: "9101", accountTag: null, at: on(5) })], [BARCODE]],
    ["the barcode's account was listed again, which does not say that the barcode is still on it",
      () => { const row = storedRecord(BARCODE, { accountId: "9101", others: [KOREAN], at: on(1) }); return [listing(), { ...row, identity: { ...row.identity, rosterAt: on(5) } }]; }, [BARCODE]],
  ])("%s", async (_when, rows, expected) => { expect(await hiddenWith(...rows())).toEqual(expected); });

  // The lists are asked for after the characters. Both barcodes of one page are renewed together, every week.
  test.each([["a few seconds", 5_000, []], ["an hour", 3_600_000, [BARCODE]]])("both were asked about together, and that account was listed %s later", async (_time, ms, expected) => {
    const listedAt = new Date(on(4).getTime() + ms);
    const withList = (row, dates) => ({ ...row, identity: { ...row.identity, ...dates } });
    expect(await hiddenWith(
      withList(storedRecord(MAIN, { accountId: "9104", accountTag: "hidden", others: [BARCODE], at: on(4) }), { withheldAt: listedAt }),
      withList(storedRecord(BARCODE, { accountId: "9101", others: [KOREAN], at: on(4) }), { rosterAt: listedAt }),
    )).toEqual(expected);
  });

  test("the other character of a player who has two was asked about later, which says nothing about the barcode", async () => {
    await db.pulseCharacterLinks.insertMany([listing(), { ...link(KOREAN, "9101"), fetchedAt: on(5) }]);
    const player = [{ toonHandle: BARCODE }, { toonHandle: KOREAN }];
    expect(await withheldAccounts(db, [player, [player[1]]])).toEqual([true, false]);
    await db.pulseCharacterLinks.insertOne(own(3));
    expect(await withheldAccounts(db, [player])).toEqual([false]);
  });
});

describe("records the caller has just read", () => {
  const fresh = (extra) => new Map([[BARCODE, {
    toonHandle: BARCODE, accountId: "7001", accountTag: "readable", kin: [], rosterAt: null, checkedAt: new Date(), ...extra,
  }]]);

  test("count beside the stored ones, which may not have been written", async () => {
    await db.pulseCharacterLinks.insertOne(storedRecord(BARCODE, { others: [KOREAN], at: new Date(Date.now() - DAY) }));
    await decide(MAIN);
    expect(await accountStanding(db, [BARCODE], fresh({}))).toEqual(NOTHING);
    expect(await accountStanding(db, [BARCODE], fresh({ kin: [MAIN] }))).toEqual(REMOVED);
    expect((await accountStanding(db, [BARCODE], fresh({ accountTag: "hidden", withheldAt: new Date() }))).hidden).toEqual(new Set([BARCODE]));
    // And the stored ones count beside them.
    await decide(KOREAN);
    expect(await accountStanding(db, [BARCODE], fresh({}))).toEqual(REMOVED);
  });

  test("count for every handle they list, not only for the one they are about", async () => {
    await decide(MAIN);
    const record = fresh({ kin: [BARCODE, MAIN, STRANGER] });
    expect(await accountStanding(db, [STRANGER, KOREAN], record)).toEqual({ removed: new Set([STRANGER]), hidden: new Set() });
  });

  test("outdate what the record of a character that moved away says about them", async () => {
    await db.pulseCharacterLinks.insertOne(storedRecord(MAIN, { accountId: "9104", accountTag: "hidden", others: [BARCODE], at: new Date(Date.now() - DAY) }));
    expect((await accountStanding(db, [BARCODE])).hidden).toEqual(new Set([BARCODE]));
    expect(await accountStanding(db, [BARCODE], fresh({}))).toEqual(NOTHING);
  });

  test("outdate an older mark once they list the account", async () => {
    await db.pulseCharacterLinks.insertOne(storedRecord(BARCODE, { accountTag: "hidden", at: new Date(Date.now() - DAY) }));
    expect((await accountStanding(db, [BARCODE], fresh({}))).hidden).toEqual(new Set([BARCODE]));
    expect(await accountStanding(db, [BARCODE], fresh({ rosterAt: new Date() }))).toEqual(NOTHING);
  });
});

test.each([
  ["the handles on record", "pulseAccounts", "find", 1],
  ["the handles' own rows", "pulseCharacterLinks", "find", 1],
  ["the other rows of their accounts", "pulseCharacterLinks", "find", 2],
  ["the removals", "communityReports", "aggregate", 1],
])("a failed read of %s is an error", async (_what, collection, method, failing) => {
  await db.pulseCharacterLinks.insertOne(storedRecord(BARCODE, { others: [MAIN] }));
  const read = db[collection][method].bind(db[collection]);
  let reads = 0;
  jest.spyOn(db[collection], method).mockImplementation((...args) => {
    reads += 1;
    if (reads < failing) return read(...args);
    return { toArray: async () => { throw new Error("timed out"); } };
  });
  await expect(accountStanding(db, [BARCODE])).rejects.toThrow("timed out");
  expect(reads).toBe(failing);
});

describe("whose account may not be followed to a name, a channel or a recording", () => {
  const of = (toonHandle) => [{ toonHandle }];

  test("it is the players on a withheld account or one with a removed character, and nobody else", async () => {
    await db.pulseCharacterLinks.insertMany([
      link(BARCODE, "9101"), link(MAIN, "9101"), link(STRANGER, "9102"), storedRecord(KOREAN, { accountTag: "hidden", accountId: "9103" }),
    ]);
    const players = [of(BARCODE), of(STRANGER), of(KOREAN), [{ pulseCharacterId: "404" }], [{ toonHandle: null, pulseCharacterId: undefined }], []];
    expect(await withheldAccounts(db, players)).toEqual([false, false, true, false, false, false]);
    await decide(MAIN);
    expect(await withheldAccounts(db, players)).toEqual([true, false, true, false, false, false]);
    // One character of theirs is enough, whichever of the ones they are known by.
    expect(await withheldAccounts(db, [[{ toonHandle: STRANGER }, { toonHandle: BARCODE }]])).toEqual([true]);
  });

  test.each([
    ["its link row", [{ pulseCharacterId: "777", toonHandle: BARCODE }], []],
    ["its account record", [{ pulseCharacterId: "777", identity: { toonHandle: BARCODE } }], []],
    ["the shared ratings", [], [mapped("cid:777", "777"), mapped(BARCODE, "777")]],
  ])("a SC2Pulse id stands for the handle on record for it: in %s", async (_where, rows, accounts) => {
    if (rows.length) await db.pulseCharacterLinks.insertMany(rows);
    if (accounts.length) await db.pulseAccounts.insertMany(accounts);
    expect(await withheldAccounts(db, [[{ pulseCharacterId: "777" }], of(STRANGER)])).toEqual([false, false]);
    await decide(BARCODE);
    expect(await withheldAccounts(db, [[{ pulseCharacterId: "777" }], of(STRANGER)])).toEqual([true, false]);
  });

  test("a SC2Pulse id stands for its account too, also when no handle is on record for it", async () => {
    await db.pulseCharacterLinks.insertMany([unnamed("777", "9101"), link(MAIN, "9101"), unnamed("778", "9102"), { ...unnamed("779", "9103"), withheldAt: new Date() }]);
    const players = ["777", "778", "779"].map((pulseCharacterId) => [{ pulseCharacterId }]);
    expect(await withheldAccounts(db, players)).toEqual([false, false, true]);
    await decide(MAIN);
    expect(await withheldAccounts(db, players)).toEqual([true, false, true]);
  });

  test.each([
    ["pulseCharacterLinks", "find"], ["pulseAccounts", "find"], ["communityReports", "aggregate"],
  ])("it is everybody's while %s cannot be read, and a caller that asks again is told so", async (collection, method) => {
    jest.spyOn(db[collection], method).mockImplementation(() => { throw new Error("offline"); });
    const players = [of(BARCODE), [{ pulseCharacterId: "777" }]];
    expect(await withheldAccounts(db, players)).toEqual([true, true]);
    await expect(readWithheldAccounts(db, players)).rejects.toThrow("offline");
  });
});

test("with no handles there is nothing to read", async () => {
  const reads = [jest.spyOn(db.pulseCharacterLinks, "find"), jest.spyOn(db.pulseAccounts, "find"), jest.spyOn(db.communityReports, "aggregate")];
  expect(await accountStanding(db, [])).toEqual(NOTHING);
  expect(await withheldAccounts(db, [])).toEqual([]);
  expect(await withheldAccounts(db, [[], [{ toonHandle: null }]])).toEqual([false, false]);
  for (const read of reads) expect(read).not.toHaveBeenCalled();
});
