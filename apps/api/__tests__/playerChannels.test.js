// @ts-nocheck
"use strict";

const express = require("express");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { connect } = require("../src/db/connect");
const { PlayerChannelsService, normalizeChannelUrl } = require("../src/services/playerChannels");
const { PulseCharacterLinkService } = require("../src/services/pulseCharacterLinks");
const { buildPlayerChannelsRouter } = require("../src/routes/playerChannels");

const TOON = "1-S2-1-12345";
const TWITCH = "https://www.twitch.tv/exampleplayer";
const YOUTUBE = "https://www.youtube.com/@ExamplePlayer";
const input = (extra = {}) => ({ displayName: "Example Player", pulseCharacterIds: ["123"], toonHandles: [], channels: { twitch: TWITCH }, ...extra });

describe("player channel URL validation", () => {
  test.each([
    ["twitch", "http://twitch.tv/ExamplePlayer/?ref=abc", TWITCH],
    ["youtube", "https://youtube.com/@ExamplePlayer/videos?view=0", YOUTUBE],
    ["youtube", "https://youtube.com/LegacyChannel", "https://www.youtube.com/LegacyChannel"],
    ["youtube", "https://youtube.com/user/ExamplePlayer/featured", "https://www.youtube.com/user/ExamplePlayer"],
  ])("canonicalizes %s channel %s", (platform, value, expected) => expect(normalizeChannelUrl(platform, value)).toBe(expected));

  test.each([
    ["twitch", "https://twitch.tv.evil.test/example"],
    ["twitch", "https://evil.test@twitch.tv/example"],
    ["twitch", "https://twitch.tv:444/example"],
    ["twitch", "https://twitch.tv/videos/123"],
    ["twitch", "https://twitch.tv/directory"],
    ["youtube", "https://youtube.com/watch?v=123"],
    ["youtube", "https://youtube.com/redirect?q=https://evil.test"],
    ["youtube", "https://youtube.com/shorts/abc"],
    ["youtube", "https://youtube.com/@ExamplePlayer/live/abc"],
    ["youtube", "javascript:alert(1)"],
  ])("rejects non-channel URL %s %s", (platform, value) => expect(() => normalizeChannelUrl(platform, value)).toThrow());
});

describe("shared player channels", () => {
  let mongo;
  let db;
  let service;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    db = await connect({ uri: mongo.getUri(), dbName: "player_channels_test" });
  });
  afterAll(async () => { if (db) await db.close(); if (mongo) await mongo.stop(); });
  beforeEach(async () => {
    await Promise.all([db.playerChannels.deleteMany({}), db.pulseAccounts.deleteMany({}), db.pulseCharacterLinks.deleteMany({}), db.users.deleteMany({}), db.communityReports.deleteMany({})]);
    service = new PlayerChannelsService(db, { seeds: [] });
  });

  test("admin creation is global and public DTOs never expose ownership or moderation metadata", async () => {
    const { entry } = await service.saveAdmin(input({ toonHandles: [TOON] }), "private-admin-user");
    const result = await service.resolve([{ pulseCharacterId: "123" }, { toonHandle: TOON }]);
    expect(result.players).toEqual([
      { pulseCharacterId: "123", channels: { twitch: TWITCH }, id: entry.id, displayName: "Example Player" },
      { toonHandle: TOON, channels: { twitch: TWITCH }, id: entry.id, displayName: "Example Player" },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/private-admin-user|updatedBy|reviewedBy|ownerUserId/);
    expect((await db.playerChannels.findOne({ id: entry.id }))._schemaVersion).toBe(1);
  });

  test("pro and account aliases resolve across characters using only public identity caches", async () => {
    await service.saveAdmin(input({ pulseCharacterIds: [], proId: "9" }), "admin");
    await db.pulseCharacterLinks.insertMany([
      { pulseCharacterId: "123", accountId: "12", proId: "9" },
      { pulseCharacterId: "456", accountId: "12", proId: null },
    ]);
    await db.pulseAccounts.insertOne({ toonHandle: TOON, pulseCharacterId: "456" });
    expect((await service.resolve([{ toonHandle: TOON }])).players[0].channels.twitch).toBe(TWITCH);
    await db.playerChannels.deleteMany({});
    await service.saveAdmin(input(), "admin");
    expect((await service.resolve([{ pulseCharacterId: "456" }])).players[0].channels.twitch).toBe(TWITCH);
  });

  test("a removal on the account leaves only the channel listed for the very character asked about", async () => {
    const handles = { 123: "1-S2-1-12345", 456: "2-S2-1-5550001", 789: "3-S2-1-7301003" };
    await service.saveAdmin(input(), "admin");
    await db.pulseCharacterLinks.insertMany(Object.entries(handles).map(([pulseCharacterId, toonHandle]) => ({ pulseCharacterId, toonHandle, accountId: "12" })));
    const reads = jest.spyOn(db.communityReports, "aggregate");
    const twitchOf = async (...players) => (await service.resolve(players)).players.map(({ channels, displayName }) => [channels.twitch, displayName]);
    const listed = [TWITCH, "Example Player"], nothing = [undefined, undefined];
    expect(await twitchOf({ pulseCharacterId: "123" })).toEqual([listed]);
    // The entry names this character itself, so no account is looked at.
    expect(reads).not.toHaveBeenCalled();
    const all = [{ pulseCharacterId: "123" }, { pulseCharacterId: "456" }, { toonHandle: handles[456] }, { pulseCharacterId: "999" }];
    expect(await twitchOf(...all)).toEqual([listed, listed, listed, nothing]);
    await db.communityReports.insertOne({ targetType: "opponent", targetId: handles[789], resolution: "remove", resolvedAt: new Date() });
    expect(await twitchOf(...all)).toEqual([listed, nothing, nothing, nothing]);
    reads.mockRestore();
  });

  test("a removal keeps the channel listed for the character when the account leads to another one too", async () => {
    const [own, sibling] = ["2-S2-1-5550001", "2-S2-1-5550002"];
    await service.saveAdmin(input({ pulseCharacterIds: [], toonHandles: [own] }), "admin");
    await service.saveAdmin(input({ displayName: "Sibling", pulseCharacterIds: ["456"], channels: { twitch: "https://www.twitch.tv/siblingdemo" } }), "admin");
    await db.pulseCharacterLinks.insertMany([["123", own], ["456", sibling]].map(([pulseCharacterId, toonHandle]) => ({ pulseCharacterId, toonHandle, accountId: "12" })));
    await db.communityReports.insertOne({ targetType: "opponent", targetId: sibling, resolution: "remove", resolvedAt: new Date() });
    const { players } = await service.resolve([{ toonHandle: own, pulseCharacterId: "123" }]);
    expect(players[0].channels).toEqual({ twitch: TWITCH });
  });

  test("a player's own entry names a character only once that is approved", async () => {
    await db.users.insertOne({ userId: "owner", pulseIds: ["123", "456"], displayName: "Owner" });
    const submitted = await service.saveSelf("owner", { identities: [{ pulseCharacterId: "123" }], channels: { twitch: TWITCH } });
    await service.saveAdmin(submitted.entries[0], "admin", submitted.entries[0].id);
    await service.saveSelf("owner", { channels: { twitch: TWITCH } });
    await db.pulseCharacterLinks.insertMany(["123", "456"].map((pulseCharacterId) => ({ pulseCharacterId, toonHandle: `2-S2-1-5550${pulseCharacterId}`, accountId: "12" })));
    const players = ["123", "456"].map((pulseCharacterId) => ({ pulseCharacterId, toonHandle: `2-S2-1-5550${pulseCharacterId}` }));
    const twitch = async () => (await service.resolve(players)).players.map(({ channels }) => channels.twitch);
    expect(await twitch()).toEqual([TWITCH, TWITCH]);
    await db.communityReports.insertOne({ targetType: "opponent", targetId: "2-S2-1-5550456", resolution: "remove", resolvedAt: new Date() });
    expect(await twitch()).toEqual([TWITCH, undefined]);
  });

  test("isWithheld says that nothing may be looked up in a player's place", async () => {
    const [own, sibling] = ["2-S2-1-5550001", "2-S2-1-5550002"];
    const { entry } = await service.saveAdmin(input(), "admin");
    await db.pulseCharacterLinks.insertMany([["123", own], ["456", sibling]].map(([pulseCharacterId, toonHandle]) => ({ pulseCharacterId, toonHandle, accountId: "12" })));
    const players = ["123", "456", "999"].map((pulseCharacterId) => ({ pulseCharacterId }));
    const isWithheld = async () => (await service.resolve(players)).players.map((player) => player.isWithheld === true);
    expect(await isWithheld()).toEqual([false, false, false]);
    await db.communityReports.insertOne({ targetType: "opponent", targetId: sibling, resolution: "remove", resolvedAt: new Date() });
    expect(await isWithheld()).toEqual([false, true, false]);
    // An entry an admin took out, and who it was, stays unsaid.
    await service.removeAdmin(entry.id, "admin");
    expect((await service.resolve(players)).players.slice(0, 2)).toEqual(players.slice(0, 2).map((player) => ({ ...player, channels: {}, isWithheld: true })));
  });

  test("a stored entry whose lists are not lists names nobody, and the others are still found", async () => {
    await service.saveAdmin(input({ toonHandles: [TOON] }), "admin");
    const broken = { source: "sc2pulse", displayName: "Broken", channels: { twitch: "https://www.twitch.tv/brokendemo" } };
    await db.playerChannels.insertOne({ ...broken, id: "broken", identityKeys: ["pulse:456"], pulseCharacterIds: "4567", toonHandles: null });
    await db.playerChannels.insertOne({ ...broken, id: "unread", source: "self", approvedAt: new Date(), identityKeys: ["pulse:789"], approvedIdentityKeys: "pulse:789" });
    await db.playerChannels.insertOne({ ...broken, id: "keyless", identityKeys: "pulse:777" });
    await db.playerChannels.insertOne({ ...broken, id: "own", source: "self", approvedAt: new Date(), identityKeys: "pulse:778", approvedIdentityKeys: ["pulse:778"] });
    const players = [{ pulseCharacterId: "456" }, { toonHandle: TOON }, { pulseCharacterId: "789" }, { pulseCharacterId: "777" }];
    for (const opts of [{}, { onlyListed: true, cachedOnly: true }]) {
      expect((await service.resolve([...players, { pulseCharacterId: "778" }], opts)).players.slice(1, 4).map(({ channels }) => channels)).toEqual([{ twitch: TWITCH }, {}, {}]);
    }
    expect((await service.resolve(players, { onlyListed: true })).players[0].channels).toEqual({});
    expect(await service.resolveApprovedExact({ pulseCharacterId: "789" })).toEqual({});
    await db.users.insertOne({ userId: "owner", pulseIds: ["777", "123"] });
    expect((await service.getSelf("owner")).identities.map(({ entryId }) => typeof entryId)).toEqual(["undefined", "string"]);
  });

  test("SC2Pulse is asked about a character that an entry knows through the account only, because it can withhold that since", async () => {
    const [own, sibling] = ["2-S2-1-5550001", "2-S2-1-5550002"];
    const hidden = { members: { character: { id: 456, region: "EU", realm: 1, battlenetId: 5550002 }, account: { id: 12, hidden: true } } };
    const fetchImpl = jest.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify([hidden]) }));
    service = new PlayerChannelsService(db, { seeds: [], pulseLinks: new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl }) });
    // As the version before this one wrote them: no word about withholding. A character the entry names itself needs none.
    const rows = [["123", own], ["456", sibling]].map(([pulseCharacterId, toonHandle]) => ({ pulseCharacterId, toonHandle, accountId: "12", proId: null, fetchedAt: new Date() }));
    await db.pulseCharacterLinks.insertMany(rows);
    await new PlayerChannelsService(db, { seeds: [] }).saveAdmin(input(), "admin");
    expect((await db.playerChannels.findOne({})).identityKeys).toContain("pulse:456");
    const channels = async (player) => (await service.resolve([player])).players[0].channels;
    expect(await channels({ pulseCharacterId: "123" })).toEqual({ twitch: TWITCH });
    expect(fetchImpl).not.toHaveBeenCalled();
    for (let visit = 0; visit < 2; visit += 1) expect(await channels({ pulseCharacterId: "456" })).toEqual({});
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("contradictory known toon and character identities fail closed", async () => {
    await service.saveAdmin(input(), "admin");
    await db.pulseAccounts.insertOne({ toonHandle: TOON, pulseCharacterId: "456" });
    expect((await service.resolve([{ pulseCharacterId: "123", toonHandle: TOON }])).players[0].channels).toEqual({});
  });

  test("an id that came with an upload never gives a handle another player's channel", async () => {
    const twitchOf = async (player) => (await service.resolve([player])).players[0].channels.twitch;
    await service.saveAdmin(input({ pulseCharacterIds: [], proId: "9" }), "admin");
    await service.saveAdmin(input({ displayName: "Sibling", channels: { twitch: "https://www.twitch.tv/siblingdemo" } }), "admin");
    await db.pulseCharacterLinks.insertOne({ pulseCharacterId: "456", toonHandle: "1-S2-1-7301001", accountId: "12", proId: "9" });
    await db.pulseAccounts.insertOne({ toonHandle: TOON, pulseCharacterId: "456" });
    expect(await twitchOf({ toonHandle: TOON })).toBeUndefined();
    // What SC2Pulse said of the handle comes first, whichever record holds it.
    const own = { pulseCharacterId: "123", toonHandle: TOON };
    await db.pulseCharacterLinks.insertOne({ ...own, accountId: "13" });
    expect(await twitchOf({ toonHandle: TOON })).toBe("https://www.twitch.tv/siblingdemo");
    expect(await twitchOf(own)).toBe("https://www.twitch.tv/siblingdemo");
    await db.pulseCharacterLinks.updateOne({ pulseCharacterId: "123" }, { $set: { pulseCharacterId: "122" } });
    await db.pulseAccounts.updateOne({ toonHandle: TOON }, { $set: { pulseCharacterId: "123", resolvedAt: new Date(), resolvedPulseId: "123" } });
    expect(await twitchOf({ toonHandle: TOON })).toBe("https://www.twitch.tv/siblingdemo");
    // A date alone is from before ids were looked up by handle: then it could be a team mate's.
    await db.pulseAccounts.updateOne({ toonHandle: TOON }, { $unset: { resolvedPulseId: "" } });
    expect(await twitchOf({ toonHandle: TOON })).toBeUndefined();
  });

  test("another player's id next to a handle gives nothing, and one stored for it hides nothing listed for the handle", async () => {
    const { entry } = await service.saveAdmin(input({ pulseCharacterIds: [], toonHandles: [TOON] }), "admin");
    await db.pulseCharacterLinks.insertOne({ pulseCharacterId: "456", toonHandle: "1-S2-1-7301001" });
    expect((await service.resolve([{ pulseCharacterId: "456", toonHandle: TOON }])).players[0].channels).toEqual({});
    await db.pulseAccounts.insertOne({ toonHandle: TOON, pulseCharacterId: "456" });
    await db.users.insertOne({ userId: "owner", pulseIds: [TOON], displayName: "Owner" });
    expect((await service.getSelf("owner")).identities).toEqual([{ toonHandle: TOON, entryId: entry.id }]);
  });

  test("a handle whose rating is kept without an id does not hide the channel of the id asked about", async () => {
    await service.saveAdmin(input({ pulseCharacterIds: [], proId: "9" }), "admin");
    await db.pulseCharacterLinks.insertOne({ pulseCharacterId: "123", toonHandle: TOON, proId: "9" });
    await db.pulseAccounts.insertOne({ toonHandle: TOON, mmr: 3400 });
    for (const player of [{ toonHandle: TOON, pulseCharacterId: "123" }, { toonHandle: TOON }]) {
      expect((await service.resolve([player])).players[0].channels.twitch).toBe(TWITCH);
    }
  });

  test("never associates a same-name player or name-only request", async () => {
    await service.saveAdmin(input(), "admin");
    expect((await service.resolve([{ pulseCharacterId: "999", displayName: "Example Player" }])).players[0].channels).toEqual({});
    await expect(service.resolve([{ displayName: "Example Player" }])).rejects.toMatchObject({ status: 400 });
  });

  test("admin removals suppress refresh and restart seed import, and edits persist", async () => {
    await service.importRows([input()], "sc2pulse");
    const row = (await service.list()).entries[0];
    await service.saveAdmin(input({ channels: { youtube: YOUTUBE } }), "admin", row.id);
    await service.importRows([input()], "sc2pulse");
    expect((await service.resolve([{ pulseCharacterId: "123" }])).players[0].channels).toEqual({ youtube: YOUTUBE });
    await service.removeAdmin(row.id, "admin");
    const restarted = new PlayerChannelsService(db, { seeds: [input()] });
    expect((await restarted.resolve([{ pulseCharacterId: "123" }])).players[0].channels).toEqual({});
    expect((await restarted.list()).total).toBe(0);
    expect((await restarted.list({ includeRemoved: true })).entries[0].removed).toBe(true);
    await expect(service.saveAdmin(input(), "admin")).rejects.toMatchObject({ status: 409 });
  });

  test("curated YouTube survives refresh while upstream Twitch can change", async () => {
    await service.importRows([input({ proId: "9", channels: { youtube: YOUTUBE, twitch: TWITCH } })], "curated");
    await service.importRows([input({ proId: "9", channels: { youtube: "https://www.youtube.com/@OldChannel", twitch: "https://www.twitch.tv/renamedplayer" } })], "sc2pulse");
    expect((await service.resolve([{ pulseCharacterId: "123" }])).players[0].channels).toEqual({ youtube: YOUTUBE, twitch: "https://www.twitch.tv/renamedplayer" });
  });

  test("first self submission waits for admin review; subsequent edits preserve approved links", async () => {
    await db.users.insertOne({ userId: "owner", pulseIds: ["123"], displayName: "Owner" });
    const submitted = await service.saveSelf("owner", { channels: { twitch: TWITCH } });
    const entry = submitted.entries[0];
    expect(entry).toMatchObject({ pending: true, editable: true, channels: { twitch: TWITCH } });
    expect((await service.resolve([{ pulseCharacterId: "123" }])).players[0].channels).toEqual({});
    const approved = await service.saveAdmin(entry, "admin", entry.id);
    expect(approved.entry.pending).toBe(false);
    expect((await service.resolve([{ pulseCharacterId: "123" }])).players[0].channels).toEqual({ twitch: TWITCH });
    const revised = await service.saveSelf("owner", { channels: { youtube: YOUTUBE } });
    expect(revised.entries[0]).toMatchObject({ pending: true, editable: true, channels: { youtube: YOUTUBE }, approvedChannels: { twitch: TWITCH } });
    expect((await service.resolve([{ pulseCharacterId: "123" }])).players[0].channels).toEqual({ twitch: TWITCH });
    expect((await service.list({ search: "ExamplePlayer" })).total).toBe(1);
  });

  test("a stale moderation form cannot publish over a newer submission", async () => {
    await db.users.insertOne({ userId: "owner", pulseIds: ["123"], displayName: "Owner" });
    const submitted = await service.saveSelf("owner", { channels: { twitch: TWITCH } });
    const stale = submitted.entries[0];
    await service.saveSelf("owner", { channels: { youtube: YOUTUBE } });
    await expect(service.saveAdmin(stale, "admin", stale.id)).rejects.toMatchObject({ status: 409, code: "player_channels_changed" });
    expect((await service.resolve([{ pulseCharacterId: "123" }])).players[0].channels).toEqual({});
    const current = (await service.getSelf("owner")).entries[0];
    expect(current.pending).toBe(true);
    expect(current.channels).toEqual({ twitch: null, youtube: YOUTUBE });
  });

  test("adding an unreviewed alias to an approved self entry does not immediately publish it", async () => {
    await db.users.insertOne({ userId: "owner", pulseIds: ["123", "999"], displayName: "Owner" });
    const submitted = await service.saveSelf("owner", { identities: [{ pulseCharacterId: "123" }], channels: { twitch: TWITCH } });
    await service.saveAdmin(submitted.entries[0], "admin", submitted.entries[0].id);
    await service.saveSelf("owner", { channels: { twitch: TWITCH } });
    expect((await service.resolve([{ pulseCharacterId: "999" }])).players[0].channels).toEqual({});
    expect((await service.resolve([{ pulseCharacterId: "123" }])).players[0].channels).toEqual({ twitch: TWITCH });
  });

  test("pending URLs cannot be read by another user via a copied profile identity", async () => {
    await db.users.insertMany([{ userId: "owner", clerkUserId: "clerk_owner", pulseIds: ["123"] }, { userId: "other", clerkUserId: "clerk_other", pulseIds: ["123"] }]);
    await service.saveSelf("owner", { channels: { twitch: TWITCH } });
    const other = await service.getSelf("other");
    expect(other.entries[0]).toMatchObject({ editable: false, channels: {} });
    await expect(service.saveSelf("other", { channels: { youtube: YOUTUBE } })).rejects.toMatchObject({ status: 409 });
    await expect(service.saveSelf("owner", { identities: [{ pulseCharacterId: "999" }], channels: { twitch: TWITCH } })).rejects.toMatchObject({ status: 403 });
  });

  test("protected imported records cannot be overwritten by changing profile IDs", async () => {
    await service.importRows([input()], "sc2pulse");
    await db.users.insertOne({ userId: "owner", pulseIds: ["123"] });
    await expect(service.saveSelf("owner", { channels: { youtube: YOUTUBE } })).rejects.toMatchObject({ code: "player_channels_managed" });
    expect((await service.resolve([{ pulseCharacterId: "123" }])).players[0].channels.twitch).toBe(TWITCH);
  });

  test("an owner can withdraw by id after removing every saved profile identity", async () => {
    await db.users.insertOne({ userId: "owner", pulseIds: ["123"] });
    const submitted = await service.saveSelf("owner", { channels: { twitch: TWITCH } });
    await service.saveAdmin(submitted.entries[0], "admin", submitted.entries[0].id);
    await db.users.updateOne({ userId: "owner" }, { $set: { pulseIds: [] } });
    await expect(service.saveSelf("other", { id: submitted.entries[0].id, channels: {} })).rejects.toMatchObject({ status: 404 });
    const withdrawn = await service.saveSelf("owner", { id: submitted.entries[0].id, channels: {} });
    expect(withdrawn.entries[0]).toMatchObject({ pending: false, removed: true });
    expect((await service.resolve([{ pulseCharacterId: "123" }])).players[0].channels).toEqual({});
  });

  test("simultaneous claims cannot create two directory records for one identity", async () => {
    await db.users.insertMany([{ userId: "one", clerkUserId: "clerk_one", pulseIds: ["123"] }, { userId: "two", clerkUserId: "clerk_two", pulseIds: ["123"] }]);
    const attempts = await Promise.allSettled([service.saveSelf("one", { channels: { twitch: TWITCH } }), service.saveSelf("two", { channels: { youtube: YOUTUBE } })]);
    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    expect(await db.playerChannels.countDocuments({})).toBe(1);
  });

  test("numeric profile claims persist verified toon aliases without depending on pulse_accounts", async () => {
    const fetchImpl = jest.fn(async () => ({ ok: true, text: async () => JSON.stringify([{ members: { character: { id: 123, region: "US", realm: 1, battlenetId: 12345 }, account: { id: 88 }, proId: null } }]) }));
    const pulseLinks = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl });
    service = new PlayerChannelsService(db, { seeds: [], pulseLinks });
    await db.users.insertOne({ userId: "owner", pulseIds: ["123"] });
    const submitted = await service.saveSelf("owner", { channels: { twitch: TWITCH } });
    await service.saveAdmin(submitted.entries[0], "admin", submitted.entries[0].id);
    await db.pulseCharacterLinks.deleteMany({});
    fetchImpl.mockClear();
    expect((await service.resolve([{ toonHandle: TOON }])).players[0].channels.twitch).toBe(TWITCH);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("whoever saves an entry is told of the player's other one, also while SC2Pulse is being left alone", async () => {
    const answer = { members: { character: { id: 123, region: "US", realm: 1, battlenetId: 12345 }, account: { id: 88 }, proId: 42 } };
    let isDown = true;
    const fetchImpl = jest.fn(async () => (isDown ? { ok: false, status: 503, text: async () => "" } : { ok: true, status: 200, text: async () => JSON.stringify([answer]) }));
    service = new PlayerChannelsService(db, { seeds: [], pulseLinks: new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl }) });
    await service.saveAdmin(input({ displayName: "Pro", pulseCharacterIds: [], proId: "42" }), "admin");
    for (const pulseCharacterId of ["901", "902", "123"]) await service.resolve([{ pulseCharacterId }]);
    // The third player is not asked about any more, until somebody saves something.
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    isDown = false;
    await db.users.insertOne({ userId: "owner", pulseIds: ["123"] });
    await expect(service.saveAdmin(input({ pulseCharacterIds: ["123"] }), "admin")).rejects.toMatchObject({ code: "player_identity_conflict" });
    await db.pulseCharacterLinks.deleteMany({});
    await expect(service.saveSelf("owner", { channels: { youtube: YOUTUBE } })).rejects.toMatchObject({ code: "player_channels_managed" });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    // So also while two other lookups are under way, when the rest is answered from what is stored.
    await db.pulseCharacterLinks.deleteMany({});
    service.activeLinkReads = 2;
    await expect(service.saveAdmin(input({ pulseCharacterIds: ["123"] }), "admin")).rejects.toMatchObject({ code: "player_identity_conflict" });
  });

  test("game resolution deduplicates players and safely supports reserved game IDs", async () => {
    await service.saveAdmin(input({ toonHandles: [TOON] }), "admin");
    const spy = jest.spyOn(service, "resolve");
    const games = Array.from({ length: 500 }, (_, index) => ({ gameId: index === 0 ? "__proto__" : String(index), myToonHandle: TOON, opponent: { pulseCharacterId: "123", displayName: "Opponent" } }));
    const result = await service.resolveForGames(games);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toHaveLength(2);
    expect(result.channelsByGameId.__proto__).toHaveLength(2);
    expect(result.channelsByGameId["499"]).toHaveLength(2);
    expect(JSON.stringify(result)).not.toMatch(/pulseCharacterId|toonHandle|ownerUserId/);
  });

  test("upstream refresh fetches the real revealed-player batch shape before writing", async () => {
    const fetchImpl = jest.fn(async (url) => ({ ok: true, json: async () => url.endsWith("/revealed/players") ? [{ id: 9 }] : [{ proPlayer: { id: 9, nickname: "Example Player" }, links: [{ type: "TWITCH", url: TWITCH }] }] }));
    service = new PlayerChannelsService(db, { seeds: [], fetchImpl });
    expect(await service.importPulse()).toMatchObject({ imported: 1, total: 1 });
    expect(fetchImpl.mock.calls[1][0]).toMatch(/revealed\/player\/9\/full$/);
    fetchImpl.mockImplementation(async () => ({ ok: false }));
    await expect(service.importPulse()).rejects.toMatchObject({ status: 502 });
    expect(await db.playerChannels.countDocuments({})).toBe(1);
  });

  /** The routes, with a session check that fails like the real one (middleware/auth.js). */
  function appWith(playerChannels) {
    const app = express();
    app.use(express.json());
    const auth = (req, res, next) => {
      const userId = req.headers.authorization;
      if (userId === "busy") res.setHeader("Retry-After", "5");
      if (!userId || userId === "busy") return next(Object.assign(new Error("auth"), { status: userId ? 503 : 401 }));
      req.auth = { userId };
      return next();
    };
    app.use("/v1", buildPlayerChannelsRouter({ playerChannels, auth, isAdmin: (req) => req.auth?.userId === "admin" }));
    app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: { code: err.code } }));
    return app;
  }

  test("without a session the lookup gives only the channel listed for the very character asked about", async () => {
    const { entry } = await service.saveAdmin(input(), "admin");
    await db.pulseCharacterLinks.insertMany(["123", "456"].map((pulseCharacterId) => ({ pulseCharacterId, accountId: "12", fetchedAt: new Date() })));
    const fetchImpl = jest.fn(async () => { throw new Error("offline"); });
    const pulseLinks = new PulseCharacterLinkService(db.pulseCharacterLinks, { fetchImpl });
    const app = appWith(new PlayerChannelsService(db, { seeds: [], pulseLinks }));
    const players = ["123", "456", "999"].map((pulseCharacterId) => ({ pulseCharacterId }));
    const lookUp = async (session) => {
      const asked = request(app).post("/v1/player-channels/resolve").send({ players });
      return (await (session ? asked.set("Authorization", session) : asked).expect(200)).body.players;
    };
    const named = { channels: { twitch: TWITCH }, id: entry.id, displayName: "Example Player" };
    const [listed, mate, unknown] = players;
    for (const without of ["", "busy"]) {
      expect(await lookUp(without)).toEqual([{ ...listed, ...named }, { ...mate, channels: {} }, { ...unknown, channels: {} }]);
    }
    // Nor does a stranger make the server ask SC2Pulse.
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await lookUp("viewer")).toEqual([{ ...listed, ...named }, { ...mate, ...named }, { ...unknown, channels: {} }]);
    expect(fetchImpl).toHaveBeenCalled();
  });

  test("the lookup tells nobody that an entry was removed or an account is withheld, nor when to sign in again", async () => {
    const { entry } = await service.saveAdmin(input(), "admin");
    await service.removeAdmin(entry.id, "admin");
    for (const session of ["busy", "viewer"]) {
      const response = await request(appWith(service)).post("/v1/player-channels/resolve").set("Authorization", session)
        .send({ players: [{ pulseCharacterId: "123" }, { pulseCharacterId: "999" }] }).expect(200);
      expect(response.body.players).toEqual([{ pulseCharacterId: "123", channels: {} }, { pulseCharacterId: "999", channels: {} }]);
      expect(response.headers["retry-after"]).toBeUndefined();
      expect(response.headers["cache-control"]).toBe("no-store");
    }
  });

  test("a player saves channels ten times a minute at most, which keeps nobody else from it", async () => {
    const saveSelf = jest.fn(async () => ({ identities: [], entries: [] }));
    const app = appWith({ saveSelf });
    const save = (session) => request(app).put("/v1/me/player-channels").set("Authorization", session).send({});
    for (let i = 0; i < 10; i += 1) await save("one").expect(200);
    expect((await save("one").expect(429)).body.error).toMatchObject({ code: "player_channels_save_rate_limited", message: expect.any(String) });
    await save("another").expect(200);
    expect(saveSelf.mock.calls.map(([userId]) => userId)).toEqual([...Array(10).fill("one"), "another"]);
  });

  test("route authorization separates public lookup, owner submissions, and administrator writes", async () => {
    await service.saveAdmin(input(), "admin");
    const app = appWith(service);
    const publicResult = await request(app).post("/v1/player-channels/resolve").send({ players: [{ pulseCharacterId: "123" }] }).expect(200);
    expect(publicResult.body.players[0].channels.twitch).toBe(TWITCH);
    await request(app).get("/v1/me/player-channels").expect(401);
    await request(app).get("/v1/admin/player-channels").set("Authorization", "other").expect(403);
    await request(app).post("/v1/admin/player-channels/import-pulse").set("Authorization", "other").expect(403);
    await request(app).get("/v1/admin/player-channels").set("Authorization", "admin").expect(200);
    await request(app).post("/v1/player-channels/resolve").send({ players: Array(201).fill({ pulseCharacterId: "123" }) }).expect(400);
  });
});
