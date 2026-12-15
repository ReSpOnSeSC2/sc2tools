"use strict";

/** @typedef {Record<string, any>} Row */

// Absolute fit and separation are different questions. Keep a wide
// undecided band between a close comparison and evidence for no match.
// These are similarity thresholds, never probabilities of identification.
const CLOSE_RANK = 0.60;
const WEAK_RANK = 0.50;
const RECENT_FIT = 0.75;

/** Called only after a completed site-wide barcode search, before limiting
 * the visible list. A hidden rival can veto a weak verdict. The recent
 * comparison and the all-game ranking need to agree in either direction.
 * @param {Row[]} rows
 * @param {Row} separation
 * @param {Map<string, number>} ranks
 * @param {number} games
 * @returns {Row}
 */
function assessMatchQuality(rows, separation, ranks, games) {
  const best = rows[0];
  const { controlGroups, actions } = best.evidence;
  const limited = rows.some(row => row.shortOpening || row.routinePriority || row.evidence.assignmentTiming);
  const measured = controlGroups && actions && games >= 2
    && Math.min(controlGroups.targetSamples, actions.targetSamples) >= 2
    && Math.min(controlGroups.candidateSamples, actions.candidateSamples) >= 1
    && !best.caveats.some((/** @type {string} */ key) => [
      "partial_mechanics", "sparse_control_group_events", "sparse_action_events", "legacy_control_group_signature",
    ].includes(key));
  if (!limited && measured && (best.gameplayRank ?? best.rankScore) >= CLOSE_RANK && best.patternMatch >= RECENT_FIT
    && controlGroups.score >= 0.65 && actions.score >= 0.80) {
    return { ...separation, matchQuality: "close" };
  }

  if (!limited && measured && ranks.size > 0
    && rows.every(row => !row.routineMatch && row.rankScore < WEAK_RANK && row.patternMatch < RECENT_FIT)
    && [...ranks.values()].every(rank => rank < WEAK_RANK)) {
    for (const row of rows) row.confidence = "low";
    return { status: "insufficient", gap: null, matchQuality: "unlikely",
      reason: "This player likely has no other recognizable account in our replay database. The players below are the nearest matches, but none is a strong fit." };
  }

  // Keep specific explanations for disagreements, timing and short games.
  if (separation.status !== "lead") return { ...separation, matchQuality: "inconclusive" };
  return { status: "insufficient", gap: separation.gap, matchQuality: "inconclusive",
    reason: "The closest player stands out from the others, but the replay evidence is too limited or mixed to call it a close match." };
}

module.exports = { assessMatchQuality };
