"use strict";

const { loadSeeds, loadPulseSeeds, normalizeChannelUrl } = require("./playerChannels");

/** @typedef {{ source: "channel", names: [string] } | { source: "title", names: [string, string] }} StreamPlayers */
/** @typedef {{ id: string, name: string }} ChannelPlayer */

/** @type {Map<string, ChannelPlayer | null>} */
const channelPlayers = new Map();
/** @type {Set<string>} */
const playerNames = new Set();

// These snapshots contain public nicknames and channel links. Reviewed entries
// come first so an identical player ID retains its reviewed display spelling.
for (const entry of [...loadSeeds(), ...loadPulseSeeds()]) {
  const name = entry.displayName.trim();
  if (!name) continue;
  playerNames.add(name.toLowerCase());

  let url;
  try { url = normalizeChannelUrl("twitch", entry.channels?.twitch); } catch { continue; }
  if (!url) continue;
  const id = entry.proId ? `pro:${entry.proId}` : `curated:${name.toLowerCase()}`;
  const previous = channelPlayers.get(url);
  if (previous === undefined) channelPlayers.set(url, { id, name });
  else if (previous && previous.id !== id) channelPlayers.set(url, null);
}

const LEFT_PLAYER = /(?:^|[\s([{|:])([\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*)$/u;
const RIGHT_PLAYER = /^([\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*)(?=$|[\s)\]}|:,.!?])/u;

/**
 * Match one explicit advertised pairing of roster names. Keep the title's
 * spelling because a public nickname alone need not identify a unique person.
 * @param {string} title
 * @returns {[string, string] | undefined}
 */
function matchupInTitle(title) {
  const sides = title.split(/ (?:vs\.?|versus) /i);
  if (sides.length !== 2) return undefined;
  const left = LEFT_PLAYER.exec(sides[0])?.[1];
  const right = RIGHT_PLAYER.exec(sides[1])?.[1];
  if (!left || !right) return undefined;
  const leftKey = left.toLowerCase();
  const rightKey = right.toLowerCase();
  if (leftKey === rightKey || !playerNames.has(leftKey) || !playerNames.has(rightKey)) return undefined;
  return [left, right];
}

/**
 * @param {Pick<import('./liveStreamProviders').LiveStream, 'title' | 'url'>} stream
 * @returns {StreamPlayers | undefined}
 */
function playersForStream(stream) {
  const matchup = matchupInTitle(stream.title);
  if (matchup) return { source: "title", names: matchup };
  const player = channelPlayers.get(stream.url);
  return player ? { source: "channel", names: [player.name] } : undefined;
}

module.exports = { playersForStream };
