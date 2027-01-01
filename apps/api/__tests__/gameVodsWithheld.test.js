// @ts-nocheck
"use strict";

/**
 * Recordings of an opponent with a readable name that only SC2Pulse's pro
 * profile leads to.
 *
 * Invariants:
 *   - after a removal on the account, or when SC2Pulse withholds it, no
 *     channel that SC2Pulse lists for the player is followed
 *   - that holds whether the channel directory knows nobody, fails, or has
 *     an entry for the pro profile
 *   - a channel listed for exactly this character is still followed, and the
 *     viewer's own recordings always are
 *   - a check that cannot be read counts as withheld
 *
 * Every player here is made up, and no request leaves the process.
 */

const { MongoMemoryServer } = require("mongodb-memory-server");

const { connect } = require("../src/db/connect");
const { withheldAccounts } = require("../src/services/accountStanding");
const { GameVodsService } = require("../src/services/gameVods");
const { PlayerChannelsService } = require("../src/services/playerChannels");

const { link } = require("./helpers/identityGameplayFixtures");

const NIMBUS = "2-S2-1-5550001";
const OTHER = "1-S2-1-7301001";
const GAME = {
  gameId: "g1", startedAt: "2026-08-10T19:00:00Z",
  opponent: { pulseId: NIMBUS, toonHandle: NIMBUS, pulseCharacterId: "640001", displayName: "Nimbus" },
};
/** The newest recording of each channel, by its login. */
const VODS = { mycaster: "555", publicpro: "777" };

let mongo;
let db;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  db = await connect({ uri: mongo.getUri(), dbName: "sc2tools_test_game_vods_withheld" });
});

afterAll(async () => {
  if (db) await db.close();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([db.communityReports, db.pulseCharacterLinks, db.pulseAccounts, db.playerChannels].map((each) => each.deleteMany({})));
  // Two characters of one account, and its pro profile.
  await db.pulseCharacterLinks.insertMany([row(NIMBUS, "640001"), row(OTHER, "640002")]);
});

afterEach(() => { jest.restoreAllMocks(); });

const row = (toonHandle, pulseCharacterId) => ({ ...link(toonHandle, "9101"), pulseCharacterId, proId: "42", withheldAt: null });
const remove = (targetId) => db.communityReports.insertOne({ targetType: "opponent", targetId, resolution: "remove", resolvedAt: new Date() });
const withhold = (pulseCharacterId) => db.pulseCharacterLinks.updateOne({ pulseCharacterId }, { $set: { withheldAt: new Date() } });
const entryFor = (identity) => db.playerChannels.insertOne({
  id: "entry", displayName: "PublicPro", source: "curated", pulseCharacterIds: [], toonHandles: [], ...identity, channels: { twitch: "https://www.twitch.tv/publicpro" },
});

/** The recordings found, as "whose:which". */
async function recordings({ isDirectoryDown = false, check = (players) => withheldAccounts(db, players) } = {}) {
  const playerChannels = new PlayerChannelsService(db, { seeds: [] });
  if (isDirectoryDown) jest.spyOn(playerChannels, "resolve").mockRejectedValue(new Error("directory down"));
  const service = new GameVodsService({
    users: { getPreferences: async () => ({ twitch: { channel: "MyCaster" } }) },
    pulseIntel: { getIntel: async () => ({ pro: { nickname: "PublicPro", links: { TWITCH: "https://www.twitch.tv/PublicPro" } } }) },
    playerChannels, withheldAccounts: check,
    fetchImpl: async (_url, { body }) => ({ ok: true, status: 200, json: async () => ({ data: { user: { videos: { edges: [
      { node: { id: VODS[JSON.parse(body).variables.login], publishedAt: "2026-08-10T18:00:00Z", lengthSeconds: 7200 } },
    ] } } } }) }),
  });
  const { linksByGameId } = await service.resolveForGames("viewer", [GAME], { includeOpponent: true });
  return linksByGameId.g1.map(({ perspective, videoId }) => `${perspective}:${videoId}`);
}

const WAYS = [
  ["the directory knows nobody", async () => ({})],
  ["the directory fails", async () => ({ isDirectoryDown: true })],
  ["the directory has an entry for the pro profile", async () => { await entryFor({ proId: "42", identityKeys: ["pro:42"] }); return {}; }],
];

describe.each(WAYS)("when %s", (_way, prepare) => {
  test("a player about whom nothing was decided has both sides' recordings", async () => {
    expect(await recordings(await prepare())).toEqual(["me:555", "opponent:777"]);
  });

  test.each([
    ["the character was removed", () => remove(NIMBUS)],
    ["another character of the account was removed", () => remove(OTHER)],
    ["SC2Pulse withholds the account", () => withhold("640001")],
    ["SC2Pulse withholds another character of the account", () => withhold("640002")],
  ])("only the viewer's own recording is left after %s", async (_what, decide) => {
    await decide();
    expect(await recordings(await prepare())).toEqual(["me:555"]);
  });
});

test("a channel listed for exactly this character is still followed", async () => {
  await remove(OTHER);
  await entryFor({ toonHandles: [NIMBUS], identityKeys: [`toon:${NIMBUS}`] });
  expect(await recordings()).toEqual(["me:555", "opponent:777"]);
});

test("nobody is vouched for when the check cannot be read, or is not there", async () => {
  jest.spyOn(db.communityReports, "aggregate").mockImplementation(() => { throw new Error("offline"); });
  expect(await recordings()).toEqual(["me:555"]);
  expect(await recordings({ check: undefined })).toEqual(["me:555"]);
});
