"use strict";

const { MATCHABLE_GAME } = require("./communityFingerprints");
const { normalizedName, readable } = require("./opponentPreviousName");
const { incompatiblePace } = require("./opponentRaceFingerprint");
const { measurements } = require("./opponentRaceComparison");
const { regionFromToonHandle } = require("../util/regionFromToonHandle");

/** @typedef {Record<string,any>} Row */
/** @typedef {ReturnType<typeof import("./opponentRaceFingerprint").fingerprint>} Profile */
/** @typedef {ReturnType<typeof import("./opponentRaceFingerprint").population>} Population */
/** @param {unknown} name */
const label = name => normalizedName(readable(name) || "");

/** Describe a recurring unit-type layout, never infer that the same individual
 * unit occupied several slots at once. Require another shared type as well.
 * @param {Profile} a @param {Profile} b @param {Population} frequencies */
function sharedAssignment(a, b, frequencies) {
  if (!a.measured || !b.measured || a.measured + b.measured < 3 || incompatiblePace(a, b)) return null;
  // These gates only control an explanatory note. Compare the profiles
  // directly so similar scores against the barcode cannot establish a pair.
  const m = measurements(a, b, frequencies);
  if (!(m.layout >= 0.8 && m.actions >= 0.8 && m.slotIntervals >= 0.7
    && (m.order >= 0.5 || m.setup >= 0.5))) return null;
  const common = [];
  for (const [unitType, left] of a.layout) {
    const right = b.layout.get(unitType);
    if (!right) continue;
    const slots = [];
    for (const [slot, row] of left) {
      const other = right.get(slot);
      if (other && row.games * 2 >= a.measured && other.games * 2 >= b.measured) slots.push(slot);
    }
    if (slots.length) common.push({ unitType, slots: slots.sort((x, y) => x - y) });
  }
  if (common.length < 2) return null;
  common.sort((x, y) => y.slots.length - x.slots.length || x.unitType.localeCompare(y.unitType));
  return common[0].slots.length >= 3 ? common[0] : null;
}

/** Only describe the two exact displayed characters. Preserve both ranks,
 * including the original gap, and never promote an unverified pair to a lead.
 * @param {import("mongodb").Collection} games @param {Row[]} top
 * @param {{histories: Map<string, Profile>, frequencies: Population, candidates: Row[]}} search
 * @param {Map<string,string[]>} handles @param {Map<string,string>} playerKeys */
async function regionalPair(games, top, search, handles, playerKeys) {
  const [first, second, next] = top;
  const name = label(first?.name);
  if (!name || !second || label(second.name) !== name || !first.region || !second.region
    || first.region === second.region || first.pulseId === second.pulseId) return null;
  for (const row of [first, second]) {
    if (handles.get(row.pulseId)?.length !== 1 || row.region !== regionFromToonHandle(row.pulseId)
      || playerKeys.get(row.pulseId)?.startsWith("pulse:")) return null;
    const profile = search.candidates.find(item => item.pulseId === row.pulseId);
    if (label(profile?.name) !== name) return null;
  }
  const left = playerKeys.get(first.pulseId), right = playerKeys.get(second.pulseId);
  if (left && right && left !== right && !left.startsWith("acct:") && !right.startsWith("acct:")) return null;
  const a = search.histories.get(first.pulseId), b = search.histories.get(second.pulseId);
  const shared = a && b && sharedAssignment(a, b, search.frequencies);
  if (!shared) return null;
  // Check both seats across all available races, beyond the recent report.
  // Only perform this indexed query for a corroborated pair.
  try {
    const faced = await games.findOne({ ...MATCHABLE_GAME, $or: [
      { "opponent.pulseId": first.pulseId, myToonHandle: second.pulseId },
      { "opponent.pulseId": second.pulseId, myToonHandle: first.pulseId },
    ] }, { projection: { _id: 1 }, hint: { "opponent.pulseId": 1, userId: 1, date: -1 }, maxTimeMS: 1000 });
    if (faced) return null;
  } catch {
    return null;
  }
  if (!next || !label(next.name) || label(next.name) === name || !(first.rankScore >= next.rankScore)) return shared;
  return { ...shared, nextRank: 3, nextGap: Number((first.rankScore - next.rankScore).toFixed(6)) };
}

module.exports = { regionalPair };
