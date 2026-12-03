"use strict";

const { INGEST_PROVENANCE } = require("../config/constants");
const { PLAYER_SLUG_RE } = require("../util/publicPlayerConfig");

const MAX_CHANNELS = 300;
const READ_OPTIONS = { timeoutMS: 700 };
const CLIP_PREFS = "preferences.twitchGameClips";
// This publicly identified creator was requested for the directory. Honor
// the exact channels/profile pairing and the same replay requirement.
const CREATOR_CHANNEL = "https://www.twitch.tv/responsesc2";
const CREATOR_PROFILE = "response-b80b2b9cf3";

/**
 * Find broadcasts whose owner makes the Twitch channel public and has
 * synced a replay from an authenticated desktop agent. Return broadcast
 * IDs only, so private account, connection and game data stay server-side.
 *
 * @param {Pick<import('../db/connect').DbContext, 'platformConnections'|'users'|'playerChannels'|'games'>} db
 * @param {import('./liveStreamProviders').LiveStream[]} streams
 * @param {boolean} clipWallEnabled
 * @returns {Promise<Set<string>>}
 */
async function sc2ToolsPlayerStreams(db, streams, clipWallEnabled) {
  const twitch = streams.filter(stream => stream.platform === "twitch").slice(0, MAX_CHANNELS);
  const creatorStream = twitch.find(stream => stream.url === CREATOR_CHANNEL);
  const byBroadcaster = new Map();
  for (const stream of twitch) {
    if (stream.broadcasterId) byBroadcaster.set(stream.broadcasterId, stream);
  }
  if (!byBroadcaster.size && !creatorStream) return new Set();

  const connections = byBroadcaster.size ? await db.platformConnections.find({
    platform: "twitch", connected: true, platformUserId: { $in: [...byBroadcaster.keys()] },
  }, { ...READ_OPTIONS, projection: { _id: 0, userId: 1, platformUserId: 1 } }).limit(MAX_CHANNELS).toArray() : [];
  const byOwner = new Map(connections.map(({ userId, platformUserId }) => [userId, byBroadcaster.get(platformUserId)]));
  const creatorConnection = connections.find(connection => connection.platformUserId === creatorStream?.broadcasterId);
  if (!byOwner.size && !creatorStream) return new Set();

  const publicProfile = { "publicProfile.enabled": true, "replaySharing.slug": PLAYER_SLUG_RE };
  const publicChannels = { ...publicProfile, "publicProfile.showChannels": true };
  const publicClipWall = { [`${CLIP_PREFS}.public`]: true };
  const users = await db.users.aggregate([
    { $match: { _gdprMutation: { $exists: false }, $or: [
      { userId: { $in: [...byOwner.keys()] }, $or: [publicChannels, ...(clipWallEnabled ? [publicClipWall] : [])] },
      ...(creatorStream ? [{ "publicProfile.enabled": true, "replaySharing.slug": CREATOR_PROFILE }] : []),
    ] } },
    { $lookup: { from: db.playerChannels.collectionName, localField: "userId", foreignField: "ownerUserId", as: "approved",
      pipeline: [{ $match: { removed: { $ne: true }, approvedAt: { $type: "date" }, "channels.twitch": { $in: twitch.map(stream => stream.url) } } },
        { $project: { _id: 0, "channels.twitch": 1 } }] } },
    { $project: { _id: 0, userId: 1, handle: "$replaySharing.slug", profileEnabled: "$publicProfile.enabled", showChannels: "$publicProfile.showChannels",
      publicClip: `$${CLIP_PREFS}.public`, publicClipBroadcaster: `$${CLIP_PREFS}.publicAccountId`, approvedUrls: "$approved.channels.twitch" } },
  ], READ_OPTIONS).toArray();

  const candidates = [];
  for (const user of users) {
    if (creatorStream && user.handle === CREATOR_PROFILE && user.profileEnabled === true
      && (!creatorConnection || creatorConnection.userId === user.userId)) {
      candidates.push({ userId: user.userId, streamId: creatorStream.id });
    }
    const stream = byOwner.get(user.userId);
    if (!stream) continue;
    const listed = user.profileEnabled === true && user.showChannels === true
      && typeof user.handle === "string" && PLAYER_SLUG_RE.test(user.handle) && user.approvedUrls?.includes(stream.url);
    const publicClips = clipWallEnabled && user.publicClip === true && user.publicClipBroadcaster === stream.broadcasterId;
    if (listed || publicClips) candidates.push({ userId: user.userId, streamId: stream.id });
  }
  if (!candidates.length) return new Set();

  const withReplays = await db.users.aggregate([
    { $match: { userId: { $in: [...new Set(candidates.map(row => row.userId))] }, _gdprMutation: { $exists: false } } },
    { $lookup: { from: db.games.collectionName, localField: "userId", foreignField: "userId", as: "replay",
      pipeline: [{ $match: { ingestSource: INGEST_PROVENANCE.SOURCE_AGENT } }, { $limit: 1 }, { $project: { _id: 1 } }] } },
    { $match: { "replay.0": { $exists: true } } },
    { $project: { _id: 0, userId: 1 } },
  ], READ_OPTIONS).toArray();
  const replayOwners = new Set(withReplays.map(row => row.userId));
  return new Set(candidates.filter(row => replayOwners.has(row.userId)).map(row => row.streamId));
}

module.exports = { sc2ToolsPlayerStreams };
