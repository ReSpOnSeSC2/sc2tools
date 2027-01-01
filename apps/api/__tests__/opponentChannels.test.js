// @ts-nocheck
"use strict";
const { MongoMemoryServer } = require("mongodb-memory-server");
const { connect } = require("../src/db/connect");
const { PlayerChannelsService } = require("../src/services/playerChannels");
const { OpponentChannelsCache } = require("../src/services/opponentChannels");
let mongo, db, directory, cache;
const envelope = { gameKey: "game-one", phase: "match_in_progress", opponent: { name: "A name is not a key", toonHandle: "1-S2-1-123", profile: { pulse_character_id: 12 } } };
beforeAll(async () => { mongo = await MongoMemoryServer.create(); db = await connect({ uri: mongo.getUri(), dbName: "opponent_channels" }); });
afterAll(async () => { await db?.close(); await mongo?.stop(); });
beforeEach(async () => {
  await Promise.all([db.playerChannels, db.pulseCharacterLinks, db.communityReports].map(collection => collection.deleteMany({})));
  directory = new PlayerChannelsService(db, { seeds: [], fetchImpl: jest.fn(() => { throw new Error("No network"); }) }); cache = new OpponentChannelsCache(directory);
  jest.spyOn(directory, "ensureSeeds").mockImplementation(() => { throw new Error("No seed writes"); });
  jest.spyOn(directory, "expandIdentities").mockImplementation(() => { throw new Error("No expansion"); });
});
test.each(["admin", "curated", "sc2pulse"])("exact %s match is cached once per game and does not fetch or seed", async source => {
  await db.playerChannels.insertOne({ id: "approved", source, identityKeys: ["pulse:12"], channels: { twitch: "https://twitch.tv/approved" } });
  const read = jest.spyOn(directory, "resolveApprovedExact");
  const results = await Promise.all(Array.from({ length: 30 }, () => cache.forMatch("owner", envelope)));
  expect(results.every(r => r.twitch === "https://www.twitch.tv/approved")).toBe(true); expect(read).toHaveBeenCalledTimes(1);
  await cache.forMatch("owner", { ...envelope, gameKey: "next" }); expect(read).toHaveBeenCalledTimes(2);
  expect(directory.fetchImpl).not.toHaveBeenCalled();
});
test("name, broader alias, pending self identity, removed rows and conflicts fail closed", async () => {
  await db.playerChannels.insertOne({ source: "self", pending: true, identityKeys: ["pulse:12"], approvedIdentityKeys: ["pulse:99"], channels: { twitch: "https://twitch.tv/wrong" }, pendingChannels: { twitch: "https://twitch.tv/pending" } });
  expect(await directory.resolveApprovedExact({ pulseCharacterId: 12 })).toEqual({});
  expect(await directory.resolveApprovedExact({ name: "A name is not a key" })).toEqual({});
  await db.playerChannels.deleteMany({});
  await db.playerChannels.insertOne({ source: "admin", removed: true, identityKeys: ["pulse:12"], channels: { twitch: "https://twitch.tv/removed" } });
  expect(await directory.resolveApprovedExact({ pulseCharacterId: 12 })).toEqual({});
  await db.playerChannels.deleteMany({});
  await db.playerChannels.insertOne({ id: "a", source: "admin", identityKeys: ["pulse:12"], channels: { twitch: "https://twitch.tv/a" } });
  await db.playerChannels.insertOne({ id: "b", source: "admin", identityKeys: ["toon:1-S2-1-123"], channels: { twitch: "https://twitch.tv/b" } });
  expect(await directory.resolveApprovedExact({ pulseCharacterId: 12, toonHandle: "1-S2-1-123" })).toEqual({});
});
test("a self entry uses only its previously approved channels, never its pending edits", async () => {
  await db.playerChannels.insertOne({ source: "self", pending: true, approvedAt: new Date(), identityKeys: ["pulse:12"], approvedIdentityKeys: ["pulse:12"], channels: { twitch: "https://twitch.tv/approved" }, pendingChannels: { twitch: "https://twitch.tv/pending" } });
  expect(await directory.resolveApprovedExact({ pulseCharacterId: 12 })).toEqual({ twitch: "https://www.twitch.tv/approved" });
});
test("a held directory read cannot repopulate the cache after a removal", async () => {
  await db.playerChannels.insertOne({ id: "approved", source: "admin", identityKeys: ["pulse:12"], channels: { twitch: "https://twitch.tv/approved" } });
  let release; const read = jest.spyOn(directory, "resolveApprovedExact").mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const held = cache.forMatch("owner", envelope);
  await directory.removeAdmin("approved", "admin");
  release({ twitch: "https://www.twitch.tv/approved" }); expect(await held).toEqual({});
  expect(await cache.forMatch("owner", envelope)).toEqual({}); expect(read).toHaveBeenCalledTimes(2);
});
test.each([
  ["a live match", opponent => cache.forMatch("owner", { ...envelope, opponent: { ...envelope.opponent, ...opponent } })],
  ["a replay", opponent => cache.forGame("owner", { gameId: "g", opponent: { displayName: opponent.name, pulseId: "1-S2-1-123", pulseCharacterId: "12" } })],
])("a barcode gets only the channel listed for that very character (%s)", async (_where, lookUp) => {
  // An entry saved for another character of the account also holds the keys of this one.
  const entry = { id: "approved", source: "admin", identityKeys: ["pulse:99", "pulse:12"], pulseCharacterIds: ["99"], toonHandles: [], channels: { twitch: "https://twitch.tv/approved" } };
  await db.playerChannels.insertOne({ ...entry });
  expect(await lookUp({ name: "IIIIIIIIIIII" })).toEqual({});
  expect(await lookUp({ name: "Nimbus" })).toEqual({ twitch: "https://www.twitch.tv/approved" });
  for (const listed of [{ pulseCharacterIds: ["99", "12"] }, { pulseCharacterIds: ["99"], toonHandles: ["1-S2-1-123"] }]) {
    await directory._writeChannels("updateOne", { id: "approved" }, { $set: listed });
    expect(await lookUp({ name: "IIIIIIIIIIII" })).toEqual({ twitch: "https://www.twitch.tv/approved" });
  }
});
describe("an entry saved for another character of the account", () => {
  const approved = { twitch: "https://www.twitch.tv/approved" };
  const other = "2-S2-1-5550002";
  const entry = { id: "approved", source: "admin", identityKeys: ["pulse:99", "pulse:12"], pulseCharacterIds: ["99"], toonHandles: [], channels: { twitch: "https://twitch.tv/approved" } };
  const link = { pulseCharacterId: "12", toonHandle: "1-S2-1-123", accountId: "7" };
  const remove = (targetId) => db.communityReports.insertOne({ targetType: "opponent", targetId, resolution: "remove", resolvedAt: new Date() });
  beforeEach(async () => {
    await db.playerChannels.insertOne({ ...entry });
    await db.pulseCharacterLinks.insertMany([link, { pulseCharacterId: "99", toonHandle: other, accountId: "7" }]);
  });

  test.each([
    ["the opponent was removed", () => remove("1-S2-1-123")],
    ["another character of the account was", () => remove(other)],
    ["SC2Pulse withholds the account", () => db.pulseCharacterLinks.updateOne({ pulseCharacterId: "12" }, { $set: { withheldAt: new Date() } })],
  ])("does not count for a readable name either once %s", async (_why, withhold) => {
    expect(await cache.forMatch("owner", envelope)).toEqual(approved);
    await withhold();
    expect(await cache.forMatch("owner", { ...envelope, gameKey: "next" })).toEqual({});
    // One that names the character itself was approved for it.
    await directory._writeChannels("updateOne", { id: "approved" }, { $set: { pulseCharacterIds: ["99", "12"] } });
    expect(await cache.forMatch("owner", { ...envelope, gameKey: "next" })).toEqual(approved);
  });

  test("is asked about again in the same match after the check could not be read", async () => {
    const read = jest.spyOn(db.communityReports, "aggregate").mockImplementation(() => { throw new Error("offline"); });
    expect(await cache.forMatch("owner", envelope)).toEqual({});
    read.mockRestore();
    expect(await cache.forMatch("owner", envelope)).toEqual(approved);
  });
});
test("inactive, replay, keyless and malformed identity paths never query the directory", async () => {
  const read = jest.spyOn(directory, "resolveApprovedExact");
  for (const patch of [{ phase: "match_ended" }, { isReplay: true }, { gameKey: "" }, { gameKey: "x".repeat(121) }]) expect(await cache.forMatch("owner", { ...envelope, ...patch })).toEqual({});
  expect(read).not.toHaveBeenCalled(); expect(await directory.resolveApprovedExact({ pulseCharacterId: "bad" })).toEqual({});
});
test("an explicitly ambiguous Pulse profile cannot advertise a name-resolved channel", async () => {
  await db.playerChannels.insertOne({ id: "uncertain", source: "admin", identityKeys: ["pulse:12"], channels: { twitch: "https://twitch.tv/wrong" } });
  expect(await cache.forMatch("owner", { ...envelope, opponent: { profile: { pulse_character_id: 12, confidence: 0.5 } } })).toEqual({});
  expect(await cache.forMatch("owner", { ...envelope, opponent: { toonHandle: "1-S2-1-123", profile: { pulse_character_id: 12, confidence: 0.5 } } })).toEqual({});
});
