// @ts-nocheck
"use strict";

/**
 * PulseIdentityCache — the account record behind a Battle.net handle.
 *
 * Invariants:
 *   - no name is ever searched for; a character is accepted only when its
 *     own region, realm and id rebuild a handle that was asked for
 *   - the answer lives in the row's ``identity`` field alone, so the
 *     account/pro linkage other features read is never created or changed
 *   - answers are refreshed after a week, never served after 30 days and
 *     removed from the database then; a character SC2Pulse stops returning
 *     loses its answer at once
 *   - every handle already in the cache is served, however many are asked
 *     for; only what is missing spends the request budget
 *   - with account lists, the first handles are answered in full before the
 *     next are begun
 *   - an account is withheld as a whole when SC2Pulse marks it hidden or
 *     flags any of its characters: nothing of the answer is kept then
 *   - the handles SC2Pulse lists on an account are kept beside the answer and
 *     outlive it, so that a removed character keeps counting
 *   - an account SC2Pulse could not list is "not known", never "no other
 *     characters"
 *   - a handle SC2Pulse rejects keeps its older answer and holds up no other
 *   - an outage serves the older answer and says ``partial``; nothing
 *     throws into a request handler
 *
 * Pacing, sharing, the pause after a failure and batch halving are pinned
 * in pulseGroupRequests.test.js.
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { PulseIdentityCache, __internal: { MAX_ROSTER, MAX_HANDLES_PER_CALL } } = require("../src/services/pulseIdentityCache");
const { PulseCharacterLinkService } = require("../src/services/pulseCharacterLinks");

const { COOLDOWN_MS } = require("../src/services/pulseGroupRequests");

const { entry, account, ok, fail, none, valuesOf, asks, pulse } = require("./helpers/pulseCharacterRows");

const DAY = 24 * 60 * 60 * 1000;

let mongo;
let db;
let clock;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "sc2tools_test_pulse_identity" });
});

afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await db.pulseCharacterLinks.deleteMany({});
  clock = Date.UTC(2026, 11, 31);
});

function build(fetchImpl, opts = {}) {
  return new PulseIdentityCache(db.pulseCharacterLinks, { fetchImpl, now: () => clock, paceMs: 0, ...opts });
}

const A = "2-S2-1-5550001";
const B = "1-S2-1-7301001";
const C = "3-S2-1-13";
const storedAnswer = async (pulseCharacterId) => (await db.pulseCharacterLinks.findOne({ pulseCharacterId }))?.identity;

test("resolves many handles in one request and caches the answers", async () => {
  const fetchImpl = jest.fn(async () => ok([
    entry({ id: 9001, handle: A, accountId: 7001, battleTag: "Zephyr#40417", pro: { id: 42, nickname: "Zephyr" }, ratingNow: 4410 }),
    entry({ id: 9002, handle: B, accountId: 7002, name: "Visible#12", battleTag: "IIIIIIII#9" }),
  ]));
  const { records, partial } = await build(fetchImpl).lookup([A, B]);
  expect(partial).toBe(false);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(fetchImpl.mock.calls[0][0]).toContain(`/group/character/full?toonHandle=${A},${B}`);
  expect(fetchImpl.mock.calls[0][1].headers["user-agent"]).toMatch(/barcode-account-lookup/);
  expect(records.get(A)).toEqual({
    pulseCharacterId: "9001", toonHandle: A, accountId: "7001", name: "IIIIIIIIIIII", accountTag: "readable",
    accountName: "Zephyr", proNickname: "Zephyr", games: 300, ratingMax: 4800, ratingNow: 4410, leagueMax: 5, race: "Zerg",
    roster: null, rosterAt: null, kin: [], checkedAt: new Date(clock), withheldAt: null,
  });
  // Not ranked this season: no current rating.
  expect(records.get(B)).toMatchObject({ pulseCharacterId: "9002", name: "Visible", accountTag: "barcode", accountName: null, ratingNow: null });

  const again = await build(fetchImpl).lookup([B, A]);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(again.partial).toBe(false);
  expect(again.records.get(A)).toEqual(records.get(A));
  expect(again.records.get(B)).toEqual(records.get(B));
});

test("keeps the answer in the identity field alone, without the BattleTag number", async () => {
  await build(async () => ok([entry({ id: 9001, handle: A, accountId: 7001, battleTag: "Zephyr#40417", pro: { id: 42, nickname: "Zephyr" } })]))
    .lookup([A]);
  const stored = await db.pulseCharacterLinks.findOne({ pulseCharacterId: "9001" }, { projection: { _id: 0 } });
  expect(Object.keys(stored).sort()).toEqual(["_schemaVersion", "identity", "pulseCharacterId"]);
  expect(stored.identity).toMatchObject({ toonHandle: A, accountId: "7001", accountName: "Zephyr", name: "IIIIIIIIIIII" });
  expect(stored.identity).not.toHaveProperty("proId");
  expect(JSON.stringify(stored)).not.toContain("40417");
  // Nothing a linkage reader matches on: not by handle, account or pro id.
  expect(await db.pulseCharacterLinks.countDocuments({ $or: [
    { toonHandle: { $exists: true } }, { accountId: { $exists: true } }, { proId: { $exists: true } },
    { proNickname: { $exists: true } }, { fetchedAt: { $exists: true } },
  ] })).toBe(0);
});

test("leaves existing linkage on the row untouched, and linkage lookups leave the answer", async () => {
  const linkage = { pulseCharacterId: "9001", accountId: "7001", proId: "42", proNickname: "Zephyr", toonHandle: A, fetchedAt: new Date(clock - DAY) };
  await db.pulseCharacterLinks.insertOne({ ...linkage });
  const characters = [entry({ id: 9001, handle: A, accountId: 7001, battleTag: "Other#5" })];
  await build(pulse(characters)).lookup([A]);
  const stored = await db.pulseCharacterLinks.findOne({ pulseCharacterId: "9001" }, { projection: { _id: 0, identity: 0 } });
  expect(stored).toEqual(linkage);

  clock += 8 * DAY;
  const links = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl: async () => ok(characters), now: () => clock });
  expect((await links.getLinks(["9001"])).links.get("9001")).toEqual({ accountId: "7001", proId: null, proNickname: null });
  const after = await db.pulseCharacterLinks.findOne({ pulseCharacterId: "9001" });
  expect(after.identity).toMatchObject({ toonHandle: A, accountName: "Other" });
});

test("a row holding only an answer is not mistaken for cached linkage", async () => {
  const characters = [entry({ id: 9001, handle: A, accountId: 7001 })];
  await build(pulse(characters)).lookup([A]);
  const upstream = jest.fn(async () => ok(characters));
  const links = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl: upstream, now: () => clock });
  expect((await links.getLinks(["9001"])).links.get("9001")).toMatchObject({ accountId: "7001" });
  expect(upstream).toHaveBeenCalledTimes(1);
});

test("ignores a character whose own handle was not asked for", async () => {
  const fetchImpl = jest.fn(async () => ok([entry({ id: 9003, handle: "2-S2-1-5550002", accountId: 7003 })]));
  const { records, partial } = await build(fetchImpl).lookup([A]);
  expect(records.size).toBe(0);
  expect(partial).toBe(false);
  expect(await db.pulseCharacterLinks.countDocuments({})).toBe(0);
});

test.each([
  ["its 404", () => none()],
  ["an empty list", () => ok([])],
])("a handle SC2Pulse does not know (%s) is remembered, then asked again a day later", async (_name, answer) => {
  const fetchImpl = jest.fn(async () => answer());
  const cache = build(fetchImpl);
  expect((await cache.lookup([A])).records.size).toBe(0);
  expect((await cache.lookup([A])).partial).toBe(false);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  clock += DAY - 1;
  await cache.lookup([A]);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  clock += 2;
  await cache.lookup([A]);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

const movedAway = () => ({
  ok: false, status: 404, text: async () => JSON.stringify({ status: 404, detail: "No static resource sc2/api/group/character/full." }),
});
test.each([
  ["a 404 that does not say \"none of these exist\"", movedAway],
  ["an empty body", () => ok("")],
  ["a page", () => ({ ok: true, status: 200, text: async () => "<html>moved</html>" })],
])("%s is an outage, not an answer", async (_name, answer) => {
  let moved = false;
  const fetchImpl = jest.fn(async () => (moved
    ? answer() : ok([entry({ id: 9001, handle: A, accountId: 7001, battleTag: "Zephyr#40417" })])));
  const cache = build(fetchImpl);
  await cache.lookup([A]);
  moved = true;
  clock += 8 * DAY;
  const { records, partial } = await cache.lookup([A, B]);
  expect(partial).toBe(true);
  // The stored answer is kept and served; nothing is remembered as unknown.
  expect(records.get(A)).toMatchObject({ accountName: "Zephyr" });
  expect((await db.pulseCharacterLinks.findOne({ pulseCharacterId: "9001" })).identity.accountName).toBe("Zephyr");
  moved = false;
  expect((await cache.lookup([A])).partial).toBe(false);
});

test("drops handles SC2Pulse cannot be asked about without any request", async () => {
  const fetchImpl = jest.fn(async () => ok([]));
  const { records, partial } = await build(fetchImpl).lookup([
    "6-S2-1-5", "98-S2-1-5", "garbage", "", null, 7, "1-S2-1-5,2-S2-1-6", "1-S2-1-5&accountId=1",
  ]);
  expect(records.size).toBe(0);
  expect(partial).toBe(false);
  expect((await build(fetchImpl).lookup("1-S2-1-5")).records.size).toBe(0);
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("asks for a repeated handle once", async () => {
  const fetchImpl = jest.fn(async () => ok([entry({ id: 9001, handle: A, accountId: 7001 })]));
  await build(fetchImpl).lookup([A, A, A]);
  expect(valuesOf(fetchImpl.mock.calls[0][0])).toEqual([A]);
});

test("an answer is refreshed after a week", async () => {
  let battleTag = "Zephyr#40417";
  const fetchImpl = jest.fn(async () => ok([entry({ id: 9001, handle: A, accountId: 7001, battleTag })]));
  const cache = build(fetchImpl);
  await cache.lookup([A]);
  clock += 7 * DAY - 1;
  await cache.lookup([A]);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  clock += 2;
  battleTag = "f#123456";
  const { records } = await cache.lookup([A]);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  // A name SC2Pulse replaced with its stand-in is cleared, not kept.
  expect(records.get(A)).toMatchObject({ accountTag: "placeholder", accountName: null });
  const stored = await db.pulseCharacterLinks.findOne({ pulseCharacterId: "9001" });
  expect(JSON.stringify(stored)).not.toContain("Zephyr");
});

test("an outage serves the older answer for 30 days and says partial", async () => {
  let up = true;
  const fetchImpl = jest.fn(async () => (up ? ok([entry({ id: 9001, handle: A, accountId: 7001, battleTag: "Zephyr#40417" })]) : fail(503)));
  const cache = build(fetchImpl);
  await cache.lookup([A]);
  up = false;
  clock += 30 * DAY - 1;
  const stale = await cache.lookup([A, B]);
  expect(stale.partial).toBe(true);
  expect(stale.records.get(A)).toMatchObject({ accountName: "Zephyr", checkedAt: new Date(Date.UTC(2026, 11, 31)) });
  expect(stale.records.has(B)).toBe(false);
  clock += 2;
  const requests = fetchImpl.mock.calls.length;
  const expired = await cache.lookup([A]);
  expect(expired.partial).toBe(true);
  expect(expired.records.size).toBe(0);
  // Right after a failure nothing more is sent.
  expect(fetchImpl).toHaveBeenCalledTimes(requests);
  // An outage is not "SC2Pulse does not know this handle".
  up = true;
  clock += COOLDOWN_MS;
  expect((await cache.lookup([A])).records.get(A).accountName).toBe("Zephyr");
});

test("an answer past 30 days is not served even before it is removed", async () => {
  const old = new Date(clock - 30 * DAY - 1);
  await db.pulseCharacterLinks.insertOne({ pulseCharacterId: "9001", identity: { at: old, toonHandle: A, accountTag: "readable", accountName: "Gone" } });
  const cache = build(jest.fn(async () => fail(503)));
  const { records, partial } = await cache.lookup([A]);
  expect(records.size).toBe(0);
  expect(partial).toBe(true);
});

test("a character SC2Pulse stops returning loses its answer at once", async () => {
  let known = true;
  const rows = [
    entry({ id: 9001, handle: A, accountId: 7001, battleTag: "Zephyr#40417" }),
    entry({ id: 9002, handle: B, accountId: 7002, battleTag: "Quartz#1" }),
  ];
  const fetchImpl = jest.fn(async () => (known ? ok(rows) : none()));
  const cache = build(fetchImpl);
  await cache.lookup([A, B]);
  // Another service has written linkage onto the first row.
  const fetchedAt = new Date(clock);
  await db.pulseCharacterLinks.updateOne({ pulseCharacterId: "9001" }, { $set: { accountId: "7001", fetchedAt } });
  known = false;
  clock += 8 * DAY;
  const { records, partial } = await cache.lookup([A, B]);
  expect(records.size).toBe(0);
  expect(partial).toBe(false);
  const left = await db.pulseCharacterLinks.find({}, { projection: { _id: 0, _schemaVersion: 0 } }).sort({ pulseCharacterId: 1 }).toArray();
  // Whose the characters are is all that is left of it.
  expect(left).toEqual([
    { pulseCharacterId: "9001", accountId: "7001", fetchedAt, identity: { toonHandle: A, accountId: "7001", at: new Date(clock) } },
    { pulseCharacterId: "9002", identity: { toonHandle: B, accountId: "7002", at: new Date(clock) } },
  ]);
});

test("a handle answered under a new character id drops what the old id held", async () => {
  let id = 9001;
  const fetchImpl = jest.fn(async () => ok([entry({ id, handle: A, accountId: 7001, battleTag: "Zephyr#40417" })]));
  const cache = build(fetchImpl);
  await cache.lookup([A]);
  id = 9555;
  clock += 8 * DAY;
  expect((await cache.lookup([A])).records.get(A).pulseCharacterId).toBe("9555");
  expect(await storedAnswer("9555")).toMatchObject({ toonHandle: A, accountName: "Zephyr" });
  expect(await storedAnswer("9001")).toEqual({ toonHandle: A, accountId: "7001", at: new Date(clock) });
});

test("halves a batch SC2Pulse rejects and isolates the handle it cannot read", async () => {
  const handles = Array.from({ length: 8 }, (_, i) => `1-S2-1-${1000 + i}`);
  const bad = handles[5];
  const fetchImpl = jest.fn(async (url) => {
    const asked = valuesOf(url);
    if (asked.includes(bad)) return fail(400);
    return ok(asked.map((handle, i) => entry({ id: Number(handle.split("-")[3]), handle, accountId: 1 + i })));
  });
  const cache = build(fetchImpl, { maxBatchesPerCall: 20 });
  const { records, partial } = await cache.lookup(handles);
  expect(partial).toBe(false);
  expect([...records.keys()].sort()).toEqual(handles.filter((handle) => handle !== bad).sort());
  const requests = fetchImpl.mock.calls.length;
  await cache.lookup([bad]);
  expect(fetchImpl).toHaveBeenCalledTimes(requests);
});

test("a handle SC2Pulse rejects keeps its older answer, and is left alone for a day", async () => {
  let rejected = false;
  const fetchImpl = jest.fn(async () => (rejected
    ? fail(400) : ok([entry({ id: 9001, handle: A, accountId: 7001, battleTag: "Zephyr#40417" })])));
  const cache = build(fetchImpl);
  await cache.lookup([A]);
  rejected = true;
  clock += 8 * DAY;
  for (let i = 0; i < 2; i += 1) {
    const { records, partial } = await cache.lookup([A]);
    // Nothing was said against the answer, and asking again now would not help.
    expect(records.get(A)).toMatchObject({ accountName: "Zephyr", checkedAt: new Date(clock - 8 * DAY) });
    expect(partial).toBe(false);
  }
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect((await db.pulseCharacterLinks.findOne({ pulseCharacterId: "9001" })).identity.accountName).toBe("Zephyr");
  clock += DAY;
  await cache.lookup([A]);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  // Like any answer it is never served once it is a month old.
  clock += 22 * DAY;
  expect((await cache.lookup([A])).records.size).toBe(0);
});

test("one handle SC2Pulse cannot read holds up none of the others", async () => {
  const handles = Array.from({ length: 300 }, (_, i) => `1-S2-1-${5000 + i}`);
  const bad = handles[137];
  const fetchImpl = jest.fn(async (url) => (valuesOf(url).includes(bad) ? fail(400)
    : ok(valuesOf(url).map((handle) => entry({ id: Number(handle.split("-")[3]), handle, accountId: 1 })))));
  const cache = build(fetchImpl);
  let answer;
  let calls = 0;
  do {
    answer = await cache.lookup(handles);
    calls += 1;
  } while (answer.partial && calls < 20);
  expect(calls).toBe(5);
  expect(handles.filter((handle) => !answer.records.has(handle))).toEqual([bad]);
});

test("the per-call budget bounds upstream requests and reports partial", async () => {
  const handles = Array.from({ length: 600 }, (_, i) => `1-S2-1-${5000 + i}`);
  const fetchImpl = jest.fn(async (url) => ok(valuesOf(url).map((handle) => (
    entry({ id: Number(handle.split("-")[3]), handle, accountId: Number(handle.split("-")[3]) })))));
  const cache = build(fetchImpl, { maxBatchesPerCall: 1 });
  const first = await cache.lookup(handles);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(first.partial).toBe(true);
  expect(first.records.size).toBe(300);
  const second = await cache.lookup(handles);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(second.partial).toBe(false);
  expect(second.records.size).toBe(600);
});

test("handles past the per-call cap are left for a later call, and the answer says so", async () => {
  const many = Array.from({ length: MAX_HANDLES_PER_CALL + 1 }, (_, i) => `2-S2-1-${6000001 + i}`);
  const fetchImpl = jest.fn(async () => none());
  const cache = build(fetchImpl, { maxBatchesPerCall: 1000 });
  expect((await cache.lookup(many)).partial).toBe(true);
  const requests = fetchImpl.mock.calls.length;
  expect(fetchImpl.mock.calls.flatMap(([url]) => valuesOf(url))).toEqual(many.slice(0, MAX_HANDLES_PER_CALL));
  // The same list without the handle past the cap is complete, and asks nothing again.
  expect((await cache.lookup(many.slice(0, MAX_HANDLES_PER_CALL))).partial).toBe(false);
  expect(fetchImpl).toHaveBeenCalledTimes(requests);
});

test("a long list converges over repeated calls, and a cached call asks nothing", async () => {
  const handles = Array.from({ length: 1500 }, (_, i) => `1-S2-1-${5000 + i}`);
  const fetchImpl = jest.fn(async (url) => ok(valuesOf(url).map((handle) => (
    entry({ id: Number(handle.split("-")[3]), handle, accountId: Number(handle.split("-")[3]) })))));
  const cache = build(fetchImpl);
  const first = await cache.lookup(handles);
  expect(first.partial).toBe(true);
  // Asked for in the order given: the first handles are the first answered.
  expect(first.records.has(handles[0])).toBe(true);
  expect(first.records.has(handles[1499])).toBe(false);
  const second = await cache.lookup(handles);
  expect(second.partial).toBe(false);
  expect(second.records.size).toBe(1500);
  const requests = fetchImpl.mock.calls.length;
  expect(requests).toBe(5);
  // Every cached handle is served even when the request budget is spent elsewhere.
  const third = await cache.lookup([...Array.from({ length: 1300 }, (_, i) => `2-S2-1-${i + 1}`), ...handles]);
  expect(third.partial).toBe(true);
  expect(handles.every((handle) => third.records.has(handle))).toBe(true);
  expect((await cache.lookup(handles)).records.size).toBe(1500);
  expect(fetchImpl).toHaveBeenCalledTimes(requests + 4);
});

test("never throws when the cache cannot be read or written", async () => {
  const boom = () => { throw new Error("mongo down"); };
  const broken = { find: boom, bulkWrite: async () => boom(), updateMany: async () => boom(), deleteMany: async () => boom() };
  const cache = new PulseIdentityCache(broken, { fetchImpl: pulse(account(7001, [A, B])), now: () => clock, paceMs: 0 });
  const { records, partial } = await cache.lookup([A], { roster: true });
  expect(partial).toBe(false);
  expect(records.get(A)).toMatchObject({ pulseCharacterId: "70010", roster: [expect.objectContaining({ name: "Smurf1" })] });
});

test("roster: lists the other characters on the account, most played first, and caches the list", async () => {
  const fetchImpl = pulse([...account(7001, [A, "1-S2-1-12", "3-S2-1-13"]), ...account(7002, [B])]);
  const { records, partial } = await build(fetchImpl).lookup([A, B], { roster: true });
  expect(partial).toBe(false);
  expect(asks(fetchImpl, "toonHandle")).toHaveLength(1);
  expect(asks(fetchImpl, "accountId")).toHaveLength(1);
  expect(valuesOf(asks(fetchImpl, "accountId")[0][0]).sort()).toEqual(["7001", "7002"]);
  expect(records.get(A).roster).toEqual([
    { pulseCharacterId: "70012", toonHandle: "3-S2-1-13", name: "Smurf2", games: 300, ratingMax: 4800, ratingNow: null, leagueMax: 5, race: "Zerg" },
    { pulseCharacterId: "70011", toonHandle: "1-S2-1-12", name: "Smurf1", games: 200, ratingMax: 4800, ratingNow: null, leagueMax: 5, race: "Zerg" },
  ]);
  expect(records.get(A).rosterAt).toEqual(new Date(clock));
  expect(records.get(B).roster).toEqual([]);

  const calls = fetchImpl.mock.calls.length;
  const again = await build(fetchImpl).lookup([A, B], { roster: true });
  expect(fetchImpl).toHaveBeenCalledTimes(calls);
  expect(again.records.get(A).roster).toEqual(records.get(A).roster);
  // The other characters get no rows of their own.
  expect(await db.pulseCharacterLinks.countDocuments({})).toBe(2);
});

test.each([
  ["answers with nothing", () => none()],
  ["rejects the account", () => fail(400)],
])("roster: an account SC2Pulse cannot list (%s) is not known, and is left alone for a day", async (_name, answer) => {
  const fetchImpl = jest.fn(async (url) => (url.includes("?accountId=") ? answer() : ok([entry({ id: 9001, handle: A, accountId: 7001 })])));
  const cache = build(fetchImpl);
  const first = await cache.lookup([A], { roster: true });
  // Not known is not "no other characters", and asking again would not help.
  expect(first.records.get(A).roster).toBeNull();
  expect(first.partial).toBe(false);
  await cache.lookup([A], { roster: true });
  expect(asks(fetchImpl, "accountId")).toHaveLength(1);
  clock += DAY + 1;
  await cache.lookup([A], { roster: true });
  expect(asks(fetchImpl, "accountId")).toHaveLength(2);
});

test("roster: a character on an account that was not asked for is ignored", async () => {
  const fetchImpl = jest.fn(async (url) => (url.includes("?accountId=")
    ? ok([...account(7001, [A, B]), entry({ id: 5, handle: "3-S2-1-13", accountId: 7999, name: "Stray#1" })])
    : ok([entry({ id: 70010, handle: A, accountId: 7001 })])));
  const { records } = await build(fetchImpl).lookup([A], { roster: true });
  expect(records.get(A).roster.map((c) => c.name)).toEqual(["Smurf1"]);
});

test("roster: a row for an account this request did not ask for never joins that account's list", async () => {
  const many = Array.from({ length: 101 }, (_, i) => `2-S2-1-${6000001 + i}`);
  const rows = many.map((handle, i) => entry({ id: 100 + i, handle, accountId: 8000 + i }));
  const stray = entry({ id: 999, handle: "3-S2-1-13", accountId: 8000, name: "Stray#1" });
  const fetchImpl = jest.fn(async (url) => {
    if (url.includes("?toonHandle=")) return ok(rows);
    const asked = new Set(valuesOf(url));
    // The answer for the last account alone also carries a character of the first.
    return ok([...rows.filter((each) => asked.has(String(each.members.account.id))), ...(asked.size === 1 ? [stray] : [])]);
  });
  const { records, partial } = await build(fetchImpl).lookup(many, { roster: true });
  expect(asks(fetchImpl, "accountId")).toHaveLength(2);
  expect(partial).toBe(false);
  expect(records.get(many[0]).roster).toEqual([]);
  expect(records.get(many[100]).roster).toEqual([]);
});

test("roster: is fetched only when asked for", async () => {
  const fetchImpl = pulse(account(7001, [A, B]));
  expect((await build(fetchImpl).lookup([A])).records.get(A).roster).toBeNull();
  expect(asks(fetchImpl, "accountId")).toHaveLength(0);
});

test("roster: the first handles are answered in full before the next are begun", async () => {
  const handles = Array.from({ length: 700 }, (_, i) => `1-S2-1-${5000 + i}`);
  const fetchImpl = pulse(handles.map((handle, i) => entry({ id: 5000 + i, handle, accountId: 90000 + i })));
  const cache = build(fetchImpl);
  const listed = ({ records }) => handles.filter((handle) => records.get(handle) && records.get(handle).roster);
  const first = await cache.lookup(handles, { roster: true });
  expect(first.partial).toBe(true);
  expect(listed(first)).toEqual(handles.slice(0, 300));
  expect(first.records.size).toBe(300);
  const second = await cache.lookup(handles, { roster: true });
  expect(second.partial).toBe(true);
  expect(listed(second)).toEqual(handles.slice(0, 600));
  const third = await cache.lookup(handles, { roster: true });
  expect(third.partial).toBe(false);
  expect(listed(third)).toEqual(handles);
  // No more requests than asking for every handle first would take.
  expect([asks(fetchImpl, "toonHandle").length, asks(fetchImpl, "accountId").length]).toEqual([3, 7]);
});

test("roster: what an earlier call left unlisted comes before new handles", async () => {
  const fetchImpl = pulse([...account(7001, [A]), ...account(7002, [B])]);
  const cache = build(fetchImpl, { maxBatchesPerCall: 1 });
  await cache.lookup([A], { roster: true });
  const { records, partial } = await cache.lookup([B, A], { roster: true });
  expect(records.get(A).roster).toEqual([]);
  expect(records.has(B)).toBe(false);
  expect(partial).toBe(true);
});

test("roster: two characters of one account cost one account request and list each other", async () => {
  const fetchImpl = pulse(account(7001, [A, B]));
  const { records } = await build(fetchImpl).lookup([A, B], { roster: true });
  expect(asks(fetchImpl, "accountId")).toHaveLength(1);
  expect(records.get(A).roster.map((c) => c.toonHandle)).toEqual([B]);
  expect(records.get(B).roster.map((c) => c.toonHandle)).toEqual([A]);
});

/** The answer kept for character ``A`` while its account is withheld. */
const withheld = (kin) => ({
  pulseCharacterId: "70010", toonHandle: A, accountId: "7001", kin, checkedAt: new Date(clock), accountTag: "hidden",
  name: null, accountName: null, proNickname: null, games: null, ratingMax: null, ratingNow: null, leagueMax: null, race: null,
  roster: null, rosterAt: null, withheldAt: new Date(clock),
});
const owner = { battleTag: "Owner#4444", pro: { id: 42, nickname: "ProName" } };

describe("an account SC2Pulse withholds", () => {
  test.each([["marked hidden", { hidden: true }], ["restricted", { restrictions: true }]])(
    "keeps nothing of the answer when the character is %s, and is not listed", async (_flag, flag) => {
      const fetchImpl = pulse(account(7001, [A, B], { ...owner, ...flag }));
      const { records, partial } = await build(fetchImpl).lookup([A], { roster: true });
      expect(partial).toBe(false);
      expect(records.get(A)).toEqual(withheld([]));
      expect(asks(fetchImpl, "accountId")).toHaveLength(0);
      expect(JSON.stringify(await storedAnswer("70010"))).not.toMatch(/ProName|Owner|IIII|Smurf|300|4800/);
      // Read back from the database, it still says nothing.
      expect((await build(fetchImpl).lookup([A], { roster: true })).records.get(A)).toEqual(withheld([]));
    },
  );

  test.each([["marked hidden", "hidden"], ["restricted", "restrictions"]])(
    "keeps nothing of the answer either when another of its characters is %s", async (_flag, flag) => {
      const rows = account(7001, [A, B, C], owner);
      if (flag === "hidden") rows[1].members.account.hidden = true;
      else rows[1].members.restrictions = true;
      const { records, partial } = await build(pulse(rows)).lookup([A], { roster: true });
      expect(partial).toBe(false);
      // The flagged character's handle stays, without a name, for the removal check.
      expect(records.get(A)).toEqual(withheld([A, B, C]));
      expect(JSON.stringify(await storedAnswer("70010"))).not.toMatch(/ProName|Owner|IIII|Smurf|300|4800/);
      expect((await build(jest.fn()).lookup([A], { roster: true })).records.get(A)).toEqual(withheld([A, B, C]));
    },
  );

});

describe("a withheld account that is asked about again", () => {
  test("after a week, is answered once nothing is withheld any more", async () => {
    const rows = account(7001, [A, B], owner);
    rows[1].members.restrictions = true;
    const cache = build(pulse(rows));
    await cache.lookup([A], { roster: true });
    rows[1].members.restrictions = false;
    clock += 8 * DAY;
    const open = { accountTag: "readable", accountName: "Owner", roster: [{ toonHandle: B }], withheldAt: null };
    expect((await cache.lookup([A], { roster: true })).records.get(A)).toMatchObject(open);
    expect(await storedAnswer("70010")).toMatchObject(open);
  });

  test.each([
    ["cannot be listed", () => fail(500), {}],
    ["is not listed in this call", null, { roster: false }],
  ])("stays withheld when it %s", async (_what, list, opts) => {
    const rows = account(7001, [A, B], owner);
    rows[1].members.restrictions = true;
    const answers = pulse(rows);
    const cache = build(jest.fn(async (url) => (clock > start && list && url.includes("?accountId=") ? list() : answers(url))));
    const start = clock;
    await cache.lookup([A], { roster: true });
    clock += 8 * DAY;
    // Nothing is known of its characters, and nothing of its names is stored.
    expect((await cache.lookup([A], { roster: true, ...opts })).records.get(A)).toMatchObject({ roster: null, withheldAt: new Date(start) });
    expect(await storedAnswer("70010")).toMatchObject({ accountTag: "hidden", at: new Date(clock), kin: [A, B], withheldAt: new Date(start) });
    expect(JSON.stringify(await storedAnswer("70010"))).not.toMatch(/ProName|Owner|IIII|Smurf/);
  });

  test("keeps the mark when SC2Pulse does not return the character any more", async () => {
    const withheldAt = new Date(clock);
    let isGone = false;
    const cache = build(jest.fn(async (url) => (isGone ? none() : pulse(account(7001, [A, B], { ...owner, hidden: true }))(url))));
    await cache.lookup([A], { roster: true });
    isGone = true;
    clock += 8 * DAY;
    expect((await cache.lookup([A], { roster: true })).records.has(A)).toBe(false);
    expect(await storedAnswer("70010")).toEqual({ toonHandle: A, accountId: "7001", at: new Date(clock), withheldAt });
  });

  test("does not pass the mark on to a character that is on another account now", async () => {
    const on = (accountId, flags) => pulse([entry({ id: 70010, handle: A, accountId, ...owner, ...flags })]);
    let moved = false;
    const cache = build(jest.fn(async (url) => (moved ? on(7002) : on(7001, { hidden: true }))(url)));
    await cache.lookup([A]);
    expect(await storedAnswer("70010")).toMatchObject({ accountId: "7001", accountTag: "hidden" });
    moved = true;
    clock += 8 * DAY;
    await cache.lookup([A]);
    expect(await storedAnswer("70010")).toMatchObject({ accountId: "7002", accountTag: "readable" });
  });
});

describe("the handles listed on an account", () => {
  test("are kept beside the answer, the character's own and those past the list's length included", async () => {
    const handles = [A, ...Array.from({ length: MAX_ROSTER + 6 }, (_, i) => `1-S2-1-${100 + i}`)];
    const { records } = await build(pulse(account(7001, handles))).lookup([A], { roster: true });
    expect([...records.get(A).kin].sort()).toEqual([...handles].sort());
    expect((await storedAnswer("70010")).kin.sort()).toEqual([...handles].sort());
  });

  test.each([
    ["withholds the account", (rows) => ok([{ ...rows[0], members: { ...rows[0].members, restrictions: true } }])],
    ["cannot list the account", (rows, url) => (url.includes("?accountId=") ? fail(400) : ok([rows[0]]))],
    ["lists fewer characters", (rows) => ok([rows[0]])],
    ["no longer returns the character", () => none()],
  ])("outlive the answer when SC2Pulse later %s", async (_how, later) => {
    const rows = account(7001, [A, B, C]);
    let changed = false;
    const first = pulse(rows);
    const cache = build(jest.fn(async (url) => (changed ? later(rows, url) : first(url))));
    await cache.lookup([A], { roster: true });
    changed = true;
    clock += 8 * DAY;
    const record = (await cache.lookup([A], { roster: true })).records.get(A);
    expect((await storedAnswer("70010")).kin.sort()).toEqual([A, B, C].sort());
    if (record) expect([...record.kin].sort()).toEqual([A, B, C].sort());
  });
});

test("a row for a handle this request did not ask for never replaces that handle's answer", async () => {
  const many = Array.from({ length: 301 }, (_, i) => `2-S2-1-${6000001 + i}`);
  const [first, last] = [many[0], many[300]];
  const fetchImpl = jest.fn(async (url) => (valuesOf(url).length > 1
    ? ok([entry({ id: 1, handle: first, accountId: 7001, name: "Asked#1" })])
    : ok([entry({ id: 2, handle: first, accountId: 7002, name: "Stray#1" }), entry({ id: 3, handle: last, accountId: 7003 })])));
  const { records } = await build(fetchImpl).lookup(many);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(records.get(first)).toMatchObject({ pulseCharacterId: "1", name: "Asked", accountId: "7001" });
  expect(records.get(last).pulseCharacterId).toBe("3");
  expect(await db.pulseCharacterLinks.countDocuments({ pulseCharacterId: "2" })).toBe(0);
});

test("roster: refreshed after a week, and an outage serves the last list", async () => {
  let up = true;
  let handles = [A, B, "3-S2-1-13"];
  const fetchImpl = jest.fn(async (url) => (up ? pulse(account(7001, handles))(url) : fail(502)));
  const cache = build(fetchImpl);
  expect((await cache.lookup([A], { roster: true })).records.get(A).roster).toHaveLength(2);
  clock += 8 * DAY;
  handles = [A, B];
  const fresh = await cache.lookup([A], { roster: true });
  expect(fresh.records.get(A).roster.map((c) => c.toonHandle)).toEqual([B]);
  clock += 8 * DAY;
  up = false;
  const stale = await cache.lookup([A], { roster: true });
  expect(stale.partial).toBe(true);
  expect(stale.records.get(A).roster.map((c) => c.toonHandle)).toEqual([B]);
});

test("roster: a list is not carried over when the character moves to another account", async () => {
  let accountId = 7001;
  const fetchImpl = jest.fn(async (url) => {
    if (url.includes("?accountId=")) return fail(500);
    return ok([entry({ id: 9001, handle: A, accountId })]);
  });
  await db.pulseCharacterLinks.insertOne({ pulseCharacterId: "9001", identity: {
    at: new Date(clock - 8 * DAY), toonHandle: A, accountId: "7001", accountTag: "readable", accountName: "Owner",
    roster: [{ pulseCharacterId: "9002", toonHandle: B, name: "Old" }], rosterAt: new Date(clock - 8 * DAY),
  } });
  const cache = build(fetchImpl);
  expect((await cache.lookup([A], { roster: true })).records.get(A).roster.map((c) => c.name)).toEqual(["Old"]);
  clock += 8 * DAY;
  accountId = 7999;
  const moved = await cache.lookup([A], { roster: true });
  expect(moved.partial).toBe(true);
  expect(moved.records.get(A)).toMatchObject({ accountId: "7999", roster: null });
});

test("roster: halves an account batch whose answer is too large", async () => {
  const handles = ["1-S2-1-1", "1-S2-1-2", "1-S2-1-3", "1-S2-1-4"];
  const rows = handles.flatMap((handle, i) => account(7001 + i, [handle, `2-S2-1-${i + 1}`]));
  const answer = pulse(rows);
  const fetchImpl = jest.fn(async (url) => (url.includes("?accountId=") && valuesOf(url).length > 1 ? fail(400) : answer(url)));
  const { records, partial } = await build(fetchImpl, { maxBatchesPerCall: 12 }).lookup(handles, { roster: true });
  expect(partial).toBe(false);
  expect(asks(fetchImpl, "accountId")).toHaveLength(7);
  for (const handle of handles) expect(records.get(handle).roster).toHaveLength(1);
});

test("roster: handle and account requests share one budget", async () => {
  const fetchImpl = pulse(account(7001, [A, B]));
  const cache = build(fetchImpl, { maxBatchesPerCall: 1 });
  const first = await cache.lookup([A], { roster: true });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(first.partial).toBe(true);
  expect(first.records.get(A).roster).toBeNull();
  const second = await cache.lookup([A], { roster: true });
  expect(second.partial).toBe(false);
  expect(second.records.get(A).roster).toHaveLength(1);
});

test("roster: keeps at most the most played characters", async () => {
  const handles = [A, ...Array.from({ length: MAX_ROSTER + 6 }, (_, i) => `1-S2-1-${100 + i}`)];
  const { records } = await build(pulse(account(7001, handles))).lookup([A], { roster: true });
  expect(records.get(A).roster).toHaveLength(MAX_ROSTER);
  expect(records.get(A).roster[0].games).toBe(100 * handles.length);
});
