// @ts-nocheck
"use strict";

/**
 * PulseCharacterLinkService — how SC2Pulse says "none of these exist".
 *
 * A batch whose ids are all unknown is answered with HTTP 404 and the
 * problem detail "Flattened character group is empty" (live 2026-12-31).
 *
 * Invariants:
 *   - that answer is remembered: the ids are negative-cached and not
 *     asked for again inside the miss TTL
 *   - any other 404, and an answer that is not a list of characters, is a
 *     failed request: nothing is remembered and the call says ``partial``
 *   - after two failures in a row, or once SC2Pulse says that it was asked
 *     too much, nothing is asked for a minute, and what is stored is given
 *     at once. A batch that is rejected is no such failure, and one that
 *     fails every time does not stop the others
 *   - a character that SC2Pulse knew before and does not return any more is
 *     on no account from then on and has no handle, and is asked about again
 *     after a day. The account it was on and its handle are kept apart for a
 *     month, so that a removal on that account still reaches it. The same goes
 *     for the account of a character that moved to another one
 *   - an entry that names no character makes nobody unknown
 *   - rows that could not be read are not written over
 *   - a row says whether SC2Pulse withholds the account. An older one that
 *     does not is asked for again by a caller that shows who somebody is
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { PulseCharacterLinkService, forgetPastAccounts } = require("../src/services/pulseCharacterLinks");

const { entry, fail, none, ok, valuesOf } = require("./helpers/pulseCharacterRows");

const DAY = 24 * 60 * 60 * 1000;

let mongo;
let db;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "sc2tools_test_pulse_links_unknown" });
});

afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await db.pulseCharacterLinks.deleteMany({});
});

test("an all-unknown batch is remembered instead of being asked for on every call", async () => {
  const fetchImpl = jest.fn(async () => none());
  const warn = jest.fn();
  const links = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl, logger: { warn } });
  const first = await links.getLinks(["444", "555"]);
  expect(first.partial).toBe(false);
  expect(first.links.size).toBe(0);
  expect(warn).not.toHaveBeenCalled();
  const rows = await db.pulseCharacterLinks.find({}, { projection: { _id: 0, pulseCharacterId: 1, accountId: 1 } })
    .sort({ pulseCharacterId: 1 }).toArray();
  expect(rows).toEqual([{ pulseCharacterId: "444", accountId: null }, { pulseCharacterId: "555", accountId: null }]);
  await links.getLinks(["444", "555"]);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test.each([
  ["another problem", JSON.stringify({ status: 404, detail: "No static resource sc2/api/group/character/full." })],
  ["a page", "<html>Not Found</html>"],
  ["nothing", ""],
].map(([name, body]) => [`a 404 with ${name}`, 404, body]).concat([
  ["an empty answer", 200, ""],
  ["a page", 200, "<html>Maintenance</html>"],
  ["an object", 200, JSON.stringify({ error: "maintenance" })],
]))("%s is a failed request, not an answer", async (_name, status, body) => {
  const fetchImpl = jest.fn(async () => ({ ok: status === 200, status, text: async () => body }));
  let now = Date.UTC(2026, 11, 1);
  const links = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl, now: () => now });
  const { partial } = await links.getLinks(["444"]);
  expect(partial).toBe(true);
  expect(await db.pulseCharacterLinks.countDocuments({})).toBe(0);
  now += 60_000;
  await links.getLinks(["444"]);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

test.each([
  ["two requests in an outage", 2, async () => fail(503)],
  ["one that was too many", 1, async () => fail(429)],
  ["two without an answer in time", 2, async () => { throw new Error("aborted"); }],
])("after %s nothing is asked for a minute, and what is stored is given at once", async (_what, failed, answer) => {
  const at = Date.UTC(2026, 11, 1);
  // As the release before wrote it: whether the account is withheld is not said, so the row is asked about again.
  await db.pulseCharacterLinks.insertOne({ pulseCharacterId: "444", accountId: "9101", proId: "42", proNickname: "Emberfall", toonHandle: "2-S2-1-5550001", fetchedAt: new Date(at) });
  let now = at + DAY;
  const fetchImpl = jest.fn(answer);
  const service = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl, now: () => now });
  const read = (id) => service.getLinks([id], { includeIdentity: true });
  for (const [passed, requests] of [[0, failed], [0, failed], [59_999, failed], [1, failed + 1], [0, failed + 1]]) {
    now += passed;
    const { links: known, partial } = await read("444");
    expect(known.get("444")).toEqual({ accountId: "9101", proId: "42", proNickname: "Emberfall" });
    expect([partial, (await read("555")).partial]).toEqual([true, true]);
    expect(fetchImpl).toHaveBeenCalledTimes(requests);
  }
});

test("a batch that SC2Pulse rejects does not keep the next one waiting, also not together with one that failed", async () => {
  const refused = { 444: 400, 666: 500 };
  const fetchImpl = jest.fn(async (url) => (refused[valuesOf(url)[0]] ? fail(refused[valuesOf(url)[0]]) : ok([entry({ id: 555, handle: "2-S2-1-5550002", accountId: 9102 })])));
  const service = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl });
  for (const id of ["444", "444", "444", "666"]) expect((await service.getLinks([id])).partial).toBe(true);
  expect((await service.getLinks(["555"])).links.get("555").accountId).toBe("9102");
});

test("a batch that fails every time stops neither the others of its call nor anybody else's", async () => {
  const everybody = Array.from({ length: 1500 }, (_each, index) => String(index + 1));
  const answer = (ids) => ok(ids.map((id) => entry({ id: Number(id), handle: `2-S2-1-${id}`, accountId: 9102 })));
  const fetchImpl = jest.fn(async (url) => (valuesOf(url).includes("1") ? fail(500) : answer(valuesOf(url))));
  const service = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl });
  // Only the first 500 are asked for again on the second visit.
  for (const [somebodyElses, requests] of [["2000", 4], ["2001", 6]]) {
    const { links: answered, partial } = await service.getLinks(everybody);
    expect([answered.size, partial]).toEqual([1000, true]);
    expect((await service.getLinks([somebodyElses])).links.size).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(requests);
  }
});

const row = (pulseCharacterId) => db.pulseCharacterLinks.findOne({ pulseCharacterId }, { projection: { _id: 0, _schemaVersion: 0, updatedAt: 0 } });
const HANDLE = "2-S2-1-5550001";
/** All that a row holds when it remembers no other account. */
const FIELDS = ["accountId", "fetchedAt", "proId", "proNickname", "pulseCharacterId", "toonHandle", "withheldAt"];

let clock;
let known;
let fetchImpl;
let links;

/** The character 444 was last asked about a month ago, and was on account 9101. */
async function knownAMonthAgo() {
  clock = Date.UTC(2026, 11, 1);
  known = [entry({ id: 444, handle: HANDLE, accountId: 9101, pro: { id: 42, nickname: "Emberfall" } })];
  fetchImpl = jest.fn(async (url) => {
    const rows = known.filter((each) => valuesOf(url).includes(String(each.members.character.id)));
    return rows.length ? ok(rows) : none();
  });
  links = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl, now: () => clock });
  await links.getLinks(["444"]);
  clock += 31 * DAY;
}

describe("a character SC2Pulse does not return any more", () => {
  beforeEach(knownAMonthAgo);

  test("is on no account and has no name from then on, and its account is kept apart", async () => {
    expect(await row("444")).toMatchObject({ accountId: "9101", proId: "42", toonHandle: HANDLE });
    known = [];
    const goneAt = new Date(clock);
    expect((await links.getLinks(["444", "555"])).links.size).toBe(0);
    const nothing = { accountId: null, proId: null, proNickname: null, toonHandle: null, withheldAt: null };
    const kept = { pulseCharacterId: "444", ...nothing, pastAccountId: "9101", pastToonHandle: HANDLE, goneAt };
    expect(await row("444")).toEqual({ ...kept, fetchedAt: goneAt });
    const unknown = await row("555");
    expect(unknown).toEqual({ pulseCharacterId: "555", ...nothing, fetchedAt: goneAt });
    // It is asked about again after a day, and stays gone since the first time.
    clock += DAY + 1;
    await links.getLinks(["444"]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(await row("444")).toEqual({ ...kept, fetchedAt: new Date(clock) });
  });

  test("is on its account again once SC2Pulse returns it", async () => {
    const all = known;
    known = [];
    await links.getLinks(["444"]);
    known = all;
    clock += DAY + 1;
    expect((await links.getLinks(["444"])).links.get("444")).toEqual({ accountId: "9101", proId: "42", proNickname: "Emberfall" });
    expect(Object.keys(await row("444")).sort()).toEqual(FIELDS);
  });

  test("its handle is no longer claimed by its row, so the id SC2Pulse gives the handle next stands alone", async () => {
    known = [entry({ id: 999, handle: HANDLE, accountId: 9101 })];
    await links.getLinks(["444", "999"]);
    const claims = await db.pulseCharacterLinks.find({ toonHandle: HANDLE }, { projection: { _id: 0, pulseCharacterId: 1 } }).toArray();
    expect(claims).toEqual([{ pulseCharacterId: "999" }]);
  });

  test("one that is on another account now keeps the one it was on apart, through every refresh, until it moves again", async () => {
    const at = (accountId) => [entry({ id: 444, handle: HANDLE, accountId })];
    known = at(9555);
    const goneAt = new Date(clock);
    const moved = { accountId: "9555", toonHandle: HANDLE, pastAccountId: "9101", pastToonHandle: HANDLE, goneAt };
    for (let refresh = 0; refresh < 2; refresh += 1) {
      await links.getLinks(["444"]);
      expect(await row("444")).toMatchObject(moved);
      clock += 8 * DAY;
    }
    known = at(9101);
    await links.getLinks(["444"]);
    expect(await row("444")).toMatchObject({ accountId: "9101", pastAccountId: "9555", pastToonHandle: HANDLE, goneAt: new Date(clock) });
  });
});

describe("the account that a character left", () => {
  beforeEach(knownAMonthAgo);

  test("is not lost when the rows could not be read: nothing is written over them", async () => {
    const before = await row("444");
    known = [];
    const warn = jest.fn();
    const find = jest.spyOn(db.pulseCharacterLinks, "find").mockImplementation(() => { throw new Error("offline"); });
    const failing = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl, now: () => clock, logger: { warn } });
    expect((await failing.getLinks(["444"])).links.size).toBe(0);
    find.mockRestore();
    expect(warn.mock.calls.map(([, event]) => event)).toEqual(["pulse_links_cache_read_failed"]);
    expect(await row("444")).toEqual(before);
  });

  test("is forgotten after a month, and nothing else is", async () => {
    await db.pulseCharacterLinks.updateOne({ pulseCharacterId: "444" }, { $set: { withheldAt: new Date(clock) } });
    await db.pulseCharacterLinks.insertOne({ pulseCharacterId: "777", accountId: "9103", withheldAt: new Date(0), fetchedAt: new Date(0) });
    known = [];
    await links.getLinks(["444"]);
    const forget = () => forgetPastAccounts(db.pulseCharacterLinks, { now: () => clock });
    clock += 30 * DAY;
    await forget();
    expect(await row("444")).toMatchObject({ pastAccountId: "9101", withheldAt: expect.any(Date) });
    clock += 1;
    await forget();
    expect(Object.keys(await row("444")).sort()).toEqual(FIELDS);
    expect(await row("444")).toMatchObject({ withheldAt: null });
    expect(await row("777")).toMatchObject({ accountId: "9103", withheldAt: new Date(0) });
  });

  test("goes alone when the mark is about the account the character is on now", async () => {
    known = [entry({ id: 444, handle: HANDLE, accountId: 9555, hidden: true })];
    await links.getLinks(["444"]);
    await forgetPastAccounts(db.pulseCharacterLinks, { now: () => clock + 31 * DAY });
    expect(Object.keys(await row("444")).sort()).toEqual(FIELDS);
    expect(await row("444")).toMatchObject({ accountId: "9555", withheldAt: new Date(clock) });
  });
});

test("a clean-up that fails is logged and passes", async () => {
  const warn = jest.fn();
  await forgetPastAccounts({ updateMany: async () => { throw new Error("timed out"); } }, { logger: { warn } });
  expect(warn.mock.calls.map(([, event]) => event)).toEqual(["pulse_links_forget_failed"]);
});

describe("that SC2Pulse withholds an account", () => {
  const answer = (flags) => jest.fn(async () => ok([entry({ id: 444, handle: HANDLE, accountId: 9101, ...flags })]));
  const read = (fetchImpl, now) => new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl, now: () => now }).getLinks(["444"]);

  test.each([["hidden", { hidden: true }], ["restricted", { restrictions: true }]])(
    "is kept with its time when it is %s, goes with the next clean answer, and is never returned", async (_flag, flags) => {
      const at = Date.UTC(2026, 11, 1);
      const { links } = await read(answer(flags), at);
      expect(links.get("444")).toEqual({ accountId: "9101", proId: null, proNickname: null });
      expect(await row("444")).toMatchObject({ accountId: "9101", withheldAt: new Date(at) });
      await read(answer({}), at + 31 * DAY);
      expect(await row("444")).toMatchObject({ withheldAt: null });
    },
  );

  test("is asked for again once when a fresh row does not say it, by a caller that shows who somebody is", async () => {
    const at = Date.UTC(2026, 11, 1);
    await read(answer({ pro: { id: 42, nickname: "Emberfall" } }), at);
    const fetchImpl = answer({ hidden: true });
    const links = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl, now: () => at + DAY });
    const proId = async () => (await links.getLinks(["444"], { includeIdentity: true })).links.get("444").proId;
    expect(await proId()).toBe("42");
    expect(fetchImpl).not.toHaveBeenCalled();
    // As a row was written before.
    await db.pulseCharacterLinks.updateOne({ pulseCharacterId: "444" }, { $unset: { withheldAt: "" } });
    await links.getLinks(["444"]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await proId()).toBeNull();
    await proId();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("stays when SC2Pulse does not return the character any more", async () => {
    const at = Date.UTC(2026, 11, 1);
    await read(answer({ hidden: true }), at);
    await read(async () => none(), at + 31 * DAY);
    expect(await row("444")).toMatchObject({ accountId: null, pastAccountId: "9101", withheldAt: new Date(at) });
  });
});

test("with an entry that names no character, the ones it does not name keep what is known, and are asked about again", async () => {
  const old = { proId: null, proNickname: null, toonHandle: "1-S2-1-5", fetchedAt: new Date(0) };
  await db.pulseCharacterLinks.insertOne({ pulseCharacterId: "555", accountId: "9102", ...old });
  const fetchImpl = jest.fn(async () => ok([entry({ id: 444, handle: HANDLE, accountId: 9101 }), { members: { character: { name: "no id" } } }]));
  const service = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl });
  const { links, partial } = await service.getLinks(["444", "555", "666"]);
  expect(partial).toBe(true);
  expect([...links].map(([id, { accountId }]) => [id, accountId]).sort()).toEqual([["444", "9101"], ["555", "9102"]]);
  expect(await row("555")).toEqual({ pulseCharacterId: "555", accountId: "9102", ...old });
  expect(await row("666")).toBeNull();
});
