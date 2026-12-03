// @ts-nocheck
"use strict";

const { MongoClient } = require("mongodb");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { sc2ToolsPlayerStreams } = require("../src/services/liveStreamMembership");

function twitch(id, channel = `channel${id}`) {
  return { id: `twitch:${id}`, platform: "twitch", broadcasterId: String(id), url: `https://www.twitch.tv/${channel}` };
}

const publicProfile = { enabled: true, showChannels: true };
const publicHandle = { slug: "player-feedface01" };
const approvedAt = new Date("2026-11-30");

describe("SC2 Tools player streams", () => {
  let mongo;
  let client;
  let db;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    client = await new MongoClient(mongo.getUri()).connect();
    const database = client.db("live_stream_membership");
    db = Object.fromEntries(["platformConnections", "users", "playerChannels", "games"].map(name => [name, database.collection(name)]));
  });

  afterAll(async () => {
    await client?.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await Promise.all(Object.values(db).map(collection => collection.deleteMany({})));
  });

  async function seed(id, options = {}) {
    const userId = `private-${id}`;
    const stream = twitch(id);
    await Promise.all([
      db.users.insertOne({ userId, publicProfile, replaySharing: publicHandle, ...options.user }),
      db.platformConnections.insertOne({ userId, platform: "twitch", platformUserId: String(id), connected: true, ...options.connection }),
      db.games.insertOne({ userId, ingestSource: "agent", ...options.replay }),
      db.playerChannels.insertOne({ ownerUserId: userId, approvedAt, channels: { twitch: stream.url }, ...options.channel }),
    ]);
    return stream;
  }

  it("uses exact approved, OAuth-connected Twitch channels with an agent replay", async () => {
    const streams = await Promise.all([
      seed(1),
      seed(2, { user: { publicProfile: { ...publicProfile, enabled: false } } }),
      seed(3, { user: { publicProfile: { ...publicProfile, showChannels: false } } }),
      seed(4, { connection: { connected: false } }),
      seed(5, { channel: { approvedAt: null } }),
      seed(6, { channel: { removed: true } }),
      seed(7, { replay: { ingestSource: "browser" } }),
      seed(8, { channel: { ownerUserId: "another-user" } }),
      seed(9, { channel: { channels: { twitch: twitch(1).url } } }),
      seed(10, { user: { _gdprMutation: "pending" } }),
      seed(11, { connection: { platform: "kick" } }),
    ]);

    expect(await sc2ToolsPlayerStreams(db, [...streams, { id: "kick:1", platform: "kick", broadcasterId: "1", url: "https://kick.com/channel1" }], true))
      .toEqual(new Set(["twitch:1"]));
  });

  it("honors public clip wall permission only for the exact current account", async () => {
    const clipped = id => ({ publicProfile: { enabled: false }, preferences: { twitchGameClips: { public: true, publicAccountId: String(id) } } });
    const streams = await Promise.all([
      seed(1, { user: clipped(1) }),
      seed(2, { user: clipped(1) }),
      seed(3, { user: clipped(3), replay: { ingestSource: "browser" } }),
    ]);

    expect(await sc2ToolsPlayerStreams(db, streams, true)).toEqual(new Set(["twitch:1"]));
    expect(await sc2ToolsPlayerStreams(db, streams, false)).toEqual(new Set());
    await db.users.updateOne({ userId: "private-1" }, { $set: { "preferences.twitchGameClips.public": false } });
    expect(await sc2ToolsPlayerStreams(db, streams, true)).toEqual(new Set());
  });

  it("adds the requested public creator only with the exact public pairing and an agent replay", async () => {
    const stream = twitch(1, "responsesc2");
    const owner = { userId: "private-creator", publicProfile: { enabled: true }, replaySharing: { slug: "response-b80b2b9cf3" } };
    await db.users.insertOne(owner);
    await db.games.insertOne({ userId: owner.userId, ingestSource: "browser" });
    expect(await sc2ToolsPlayerStreams(db, [stream], true)).toEqual(new Set());
    await db.games.insertOne({ userId: owner.userId, ingestSource: "agent" });
    expect(await sc2ToolsPlayerStreams(db, [twitch(1, "responsesc2_copy"), { ...stream, platform: "kick" }], true)).toEqual(new Set());
    expect(await sc2ToolsPlayerStreams(db, [stream], true)).toEqual(new Set(["twitch:1"]));
    const connection = { platform: "twitch", platformUserId: stream.broadcasterId, connected: true };
    await db.platformConnections.insertOne({ ...connection, userId: "another-user" });
    expect(await sc2ToolsPlayerStreams(db, [stream], true)).toEqual(new Set());
    await db.platformConnections.updateOne(connection, { $set: { userId: owner.userId } });
    expect(await sc2ToolsPlayerStreams(db, [stream], true)).toEqual(new Set(["twitch:1"]));
    await db.users.updateOne({ userId: owner.userId }, { $set: { "publicProfile.enabled": false } });
    expect(await sc2ToolsPlayerStreams(db, [stream], true)).toEqual(new Set());
  });
});
