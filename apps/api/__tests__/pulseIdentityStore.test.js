// @ts-nocheck
"use strict";

/**
 * PulseIdentityStore — how account answers are kept in the shared
 * ``pulse_character_links`` collection and read back.
 *
 * Invariants:
 *   - the collection is shared storage, so every field is read back
 *     defensively: a row marked hidden gives no name, pro profile, ladder
 *     number or list of characters, whatever else it holds
 *   - an account name is served only for a readable BattleTag
 *   - an answer older than 30 days is not served, and neither is a list of
 *     other characters that old on a younger answer; both are deleted
 *   - when two rows hold one handle, the newer answer wins
 *   - an answer SC2Pulse takes back is cleared, but the row still says whose
 *     the character is: a removal on that account must keep counting
 *   - what listing an account added is written only onto the answer it was
 *     listed for
 *   - a read that fails is "no rows", a write that fails is asked for again
 *
 * Every name and number here is made up.
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { PulseIdentityStore, MAX_AGE_MS, WITHHELD, __internal: { recordFromRow } } = require("../src/services/pulseIdentityStore");

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 31);
const A = "2-S2-1-5550001";
const B = "1-S2-1-7301001";
const LIST = [{ pulseCharacterId: "9002", toonHandle: B, name: "Smurf", games: 40 }];

let mongo;
let db;
let store;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "sc2tools_test_pulse_identity_store" });
  store = new PulseIdentityStore(db.pulseCharacterLinks, { now: () => NOW });
});

afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await db.pulseCharacterLinks.deleteMany({});
});

/** A stored row holding every field an answer can have. */
function row(identity = {}, pulseCharacterId = "9001") {
  return { pulseCharacterId, identity: {
    toonHandle: A, at: new Date(NOW - DAY), accountId: "7001", name: "IIIIIIIIIIII",
    accountTag: "readable", accountName: "Owner", proNickname: "ProName",
    roster: LIST, rosterAt: new Date(NOW - DAY), kin: [A, B], ...identity,
  } };
}

const stored = async (pulseCharacterId = "9001") => (await db.pulseCharacterLinks.findOne({ pulseCharacterId }))?.identity;

test("reads back every field of a stored answer", () => {
  expect(recordFromRow(row())).toMatchObject({
    pulseCharacterId: "9001", toonHandle: A, accountId: "7001", name: "IIIIIIIIIIII",
    accountTag: "readable", accountName: "Owner", proNickname: "ProName",
    rosterAt: new Date(NOW - DAY), kin: [A, B], checkedAt: new Date(NOW - DAY),
  });
  expect(recordFromRow(row()).roster.map((other) => other.name)).toEqual(["Smurf"]);
  expect(recordFromRow(row({ kin: [A, null, 7] })).kin).toEqual([A]);
  expect(recordFromRow(row({ kin: undefined })).kin).toEqual([]);
});

test("a row marked hidden says whose the character is, since when, and nothing else, whatever it holds", () => {
  const withheldAt = new Date(NOW - 2 * DAY);
  expect(recordFromRow(row({ accountTag: "hidden", withheldAt, games: 300, ratingMax: 4800, race: "Zerg" }))).toEqual({
    pulseCharacterId: "9001", toonHandle: A, accountId: "7001", kin: [A, B], checkedAt: new Date(NOW - DAY), withheldAt,
    accountTag: "hidden", name: null, accountName: null, proNickname: null,
    games: null, ratingMax: null, ratingNow: null, leagueMax: null, race: null, roster: null, rosterAt: null,
  });
});

test.each([["barcode"], ["placeholder"], ["none"], ["hidden"]])(
  "an account name is not served for a %s BattleTag", (accountTag) => {
    expect(recordFromRow(row({ accountTag })).accountName).toBeNull();
  },
);

test.each([
  ["no handle", { toonHandle: undefined }],
  ["a handle on a region SC2Pulse does not track", { toonHandle: "98-S2-1-5550001" }],
  ["no time", { at: "2026-12-30" }],
  ["an answer that was taken back", { accountTag: undefined }],
  ["a kind of account name this version does not know", { accountTag: "newer" }],
])("a row with %s holds no answer", (_label, identity) => {
  expect(recordFromRow(row(identity))).toBeNull();
});

test("an answer older than 30 days is not served", async () => {
  await db.pulseCharacterLinks.insertOne(row({ at: new Date(NOW - MAX_AGE_MS) }));
  expect((await store.read([A])).size).toBe(0);
  await db.pulseCharacterLinks.updateOne({}, { $set: { "identity.at": new Date(NOW - MAX_AGE_MS + 1) } });
  expect((await store.read([A])).get(A)).toMatchObject({ accountName: "Owner" });
});

test("a list older than 30 days is not served, even on a younger answer", async () => {
  await db.pulseCharacterLinks.insertOne(row({ rosterAt: new Date(NOW - MAX_AGE_MS) }));
  expect((await store.read([A])).get(A)).toMatchObject({ accountName: "Owner", roster: null, rosterAt: null });
  await db.pulseCharacterLinks.updateOne({}, { $set: { "identity.rosterAt": new Date(NOW - MAX_AGE_MS + 1) } });
  expect((await store.read([A])).get(A).roster.map((other) => other.name)).toEqual(["Smurf"]);
});

test.each([["first"], ["last"]])("when two rows hold one handle the newer answer wins, stored %s", async (position) => {
  const older = row({ at: new Date(NOW - 2 * DAY), name: "Older" }, "9001");
  const newer = row({ at: new Date(NOW - DAY), name: "Newer" }, "9009");
  await db.pulseCharacterLinks.insertMany(position === "first" ? [newer, older] : [older, newer]);
  expect((await store.read([A])).get(A)).toMatchObject({ pulseCharacterId: "9009", name: "Newer" });
});

test("a failed read is no rows, and a failed write is logged and passes", async () => {
  await db.pulseCharacterLinks.insertOne(row());
  const warn = jest.fn();
  const logged = new PulseIdentityStore(db.pulseCharacterLinks, { now: () => NOW, logger: { warn } });
  const boom = () => { throw new Error("timed out"); };
  const spies = ["find", "bulkWrite", "deleteMany"].map((method) => jest.spyOn(db.pulseCharacterLinks, method).mockImplementation(boom));
  try {
    expect(await logged.read([A])).toEqual(new Map());
    await logged.save([recordFromRow(row())], []);
    await logged.forgetOld();
    expect(warn.mock.calls.map(([, event]) => event)).toEqual([
      "pulse_identity_cache_read_failed", "pulse_identity_cache_write_failed", "pulse_identity_cache_forget_failed",
    ]);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

describe("what listing an account added", () => {
  const listed = (extra) => ({ ...recordFromRow(row()), roster: LIST, rosterAt: new Date(NOW), kin: [A, B, "3-S2-1-13"], ...extra });

  test("is written only onto the answer it was listed for", async () => {
    // Another request put a newer answer in its place meanwhile.
    await db.pulseCharacterLinks.insertOne(row({ at: new Date(NOW), name: "Newer", roster: null, rosterAt: null }));
    await store.saveListed([listed()]);
    expect(await stored()).toMatchObject({ name: "Newer", roster: null, rosterAt: null, kin: [A, B] });
    await store.saveListed([listed({ name: "Newer", checkedAt: new Date(NOW) })]);
    expect(await stored()).toMatchObject({ name: "Newer", roster: LIST, rosterAt: new Date(NOW), kin: [A, B, "3-S2-1-13"] });
  });

  test("never drops a handle that is already kept for the account", async () => {
    await db.pulseCharacterLinks.insertOne(row({ kin: ["5-S2-1-9"] }));
    await store.saveListed([listed({ kin: [A, B] })]);
    expect((await stored()).kin.sort()).toEqual([B, A, "5-S2-1-9"].sort());
  });

  test("clears the whole answer when one of the characters is withheld", async () => {
    await db.pulseCharacterLinks.insertOne(row({ games: 300 }));
    await store.saveListed([listed(WITHHELD)]);
    expect(recordFromRow({ pulseCharacterId: "9001", identity: await stored() })).toMatchObject(WITHHELD);
    expect(JSON.stringify(await stored())).not.toMatch(/Owner|ProName|Smurf|IIII|300/);
  });
});

describe("when SC2Pulse withheld the account", () => {
  const withheldAt = new Date(NOW - 3 * DAY);
  const record = (extra) => ({ ...recordFromRow(row()), ...extra });

  test("is kept with the answer, and by every later one that says nothing about it", async () => {
    await store.save([record({ ...WITHHELD, withheldAt })], []);
    expect(await stored()).toMatchObject({ accountTag: "hidden", withheldAt });
    await store.save([record({ withheldAt: null, checkedAt: new Date(NOW) })], []);
    expect(await stored()).toMatchObject({ accountTag: "readable", withheldAt, at: new Date(NOW) });
    // SC2Pulse does not know the character any more.
    await store.save([], [A]);
    expect(await stored()).toEqual({ toonHandle: A, accountId: "7001", at: new Date(NOW), withheldAt });
  });

  test("goes once the whole account was listed with nothing withheld, and comes with a list that has a flag", async () => {
    await db.pulseCharacterLinks.insertOne(row({ withheldAt, roster: null, rosterAt: null }));
    await store.saveListed([record({ roster: LIST, rosterAt: new Date(NOW), withheldAt: null })]);
    expect(await stored()).toMatchObject({ roster: LIST, withheldAt: null });
    await store.saveListed([record({ ...WITHHELD, withheldAt: new Date(NOW) })]);
    expect(await stored()).toMatchObject({ accountTag: "hidden", withheldAt: new Date(NOW) });
  });
});

test.each([
  ["no longer returns", []],
  ["returns under another character id", [{ ...recordFromRow(row()), pulseCharacterId: "9555", checkedAt: new Date(NOW) }]],
])("a handle SC2Pulse %s leaves only whose the character is", async (_how, records) => {
  const linkage = { accountId: "7001", fetchedAt: new Date(NOW - DAY) };
  await db.pulseCharacterLinks.insertMany([{ ...row(), ...linkage }, row({ toonHandle: B }, "9002")]);
  await store.save(records, records.length ? [] : [A]);
  const kept = await db.pulseCharacterLinks.findOne({ pulseCharacterId: "9001" }, { projection: { _id: 0 } });
  expect(kept).toEqual({ pulseCharacterId: "9001", ...linkage, identity: { toonHandle: A, accountId: "7001", kin: [A, B], at: new Date(NOW) } });
  expect((await store.read([A])).get(A)?.pulseCharacterId).toBe(records[0]?.pulseCharacterId);
  // Another handle's answer is not touched.
  expect(await stored("9002")).toEqual(row({ toonHandle: B }).identity);
});

test("what is 30 days old is deleted: a whole row, its answer, or only its list", async () => {
  const old = new Date(NOW - MAX_AGE_MS - 1);
  const linkage = { accountId: "7002", fetchedAt: old };
  await db.pulseCharacterLinks.insertMany([
    row({ at: old, rosterAt: old }, "1"), { ...row({ at: old }, "2"), ...linkage }, row({ rosterAt: old }, "3"), row({}, "4"),
  ]);
  await store.forgetOld();
  const rows = await db.pulseCharacterLinks.find({}, { projection: { _id: 0 } }).sort({ pulseCharacterId: 1 }).toArray();
  const unlisted = row().identity;
  delete unlisted.roster;
  delete unlisted.rosterAt;
  expect(rows).toEqual([{ pulseCharacterId: "2", ...linkage }, { pulseCharacterId: "3", identity: unlisted }, row({}, "4")]);
});

test("the fields that are searched have an index, and only account records are in it", async () => {
  const indexes = await db.pulseCharacterLinks.indexes();
  for (const field of ["identity.toonHandle", "identity.kin", "identity.accountId", "identity.at", "identity.rosterAt"]) {
    expect(indexes).toContainEqual(expect.objectContaining({ key: { [field]: 1 }, sparse: true }));
  }
});
