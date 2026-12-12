"use strict";

const { STATS_GAME_MATCH } = require("../util/gameVisibility");
const { attachScoutingIdsToFilter } = require("../util/opponentIdentity");
const { regionFromToonHandle } = require("../util/regionFromToonHandle");

/** Pick one approximate record. Never combine different accounts by name.
 * @param {import("mongodb").Document[]} candidates
 * @param {string|undefined} race
 * @param {string|undefined} region
 */
function nameMatch(candidates, race, region) {
  const rowRegion = (/** @type {import("mongodb").Document} */ row) =>
    regionFromToonHandle(row.pulseId) || row.region;
  const local = region ? candidates.filter(row => rowRegion(row) === region) : candidates;
  const pool = local.length ? local : candidates.filter(row => !rowRegion(row));
  const initial = race?.charAt(0).toUpperCase();
  const sameRace = initial ? pool.filter(row => String(row.race || "").charAt(0).toUpperCase() === initial) : [];
  return (sameRace.length ? sameRace : pool).sort((a, b) =>
    (Number(b.gameCount) || 0) - (Number(a.gameCount) || 0)
    || (Number(b.lastSeen) || 0) - (Number(a.lastSeen) || 0))[0] || null;
}

/**
 * Count the owner's full history, independent of the matchup and recent-game
 * limits. A single indexed identity match counts a replay only once even if
 * both its toon and its character id match. The opponent counters are advisory
 * and can lag a successful upload or a result correction.
 *
 * @param {import("mongodb").Collection} games
 * @param {string} userId
 * @param {Record<string,any>} identity
 */
async function replayRecord(games, userId, identity) {
  const match = attachScoutingIdsToFilter({ userId }, identity);
  if (!match) return null;
  try {
    const [record] = await games.aggregate([
      { $match: match },
      // Distinguish a legacy counter with no underlying rows from a history
      // whose games are all hidden. The latter must produce zeroes.
      { $facet: {
        seen: [{ $limit: 1 }, { $count: "n" }],
        totals: [
          { $match: { ...STATS_GAME_MATCH, isResumedFromReplay: { $ne: true } } },
          { $group: {
            _id: null, gameCount: { $sum: 1 }, lastSeen: { $max: "$date" },
            wins: { $sum: { $cond: [{ $in: [{ $toLower: "$result" }, ["win", "victory"]] }, 1, 0] } },
            losses: { $sum: { $cond: [{ $in: [{ $toLower: "$result" }, ["loss", "defeat"]] }, 1, 0] } },
          } },
        ],
      } },
    ], { maxTimeMS: 1000 }).toArray();
    if (!record?.seen.length) return null;
    return record.totals[0] || { wins: 0, losses: 0, gameCount: 0, lastSeen: null };
  } catch {
    // A transient read failure must not drop the entire live card.
    return null;
  }
}

module.exports = { nameMatch, replayRecord };
