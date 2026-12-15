"use strict";

const { ladderRegionFromToonHandle } = require("../util/regionFromToonHandle");

/** @typedef {Record<string, any>} Row */
/** @typedef {{day:number, mmr:number, month:number}} Sample */
/** @typedef {{day:number, mmr:number, games:number}} Period */
const DAY = 86_400_000;
const MAX_BONUS = 0.01;
const NEAR_TIE = 0.02;

/** The caller has already filtered for visible, active, same-race 1v1s.
 * A recent Pulse lookup or the other player's MMR can't date a rating.
 * @param {Row} game @param {boolean} self @returns {Sample|null} */
function replayRating(game, self) {
  if (game.isLadderGame !== true || (game.matchFormat !== "1v1" && game.playerCount !== 2)
    || (game.matchFormat != null && game.matchFormat !== "1v1")
    || (game.playerCount != null && game.playerCount !== 2)) return null;
  if (self && game.myLadderRace != null && (!/^(?:p|protoss|t|terran|z|zerg)$/i.test(game.myLadderRace)
    || String(game.myLadderRace)[0].toUpperCase() !== String(game.myRace)[0]?.toUpperCase())) return null;
  const mmr = self ? game.myMmr : game.opponent?.mmr;
  const source = self ? game.myMmrSource : game.opponent?.mmrSource;
  const date = game.date;
  if (source !== "replay" || !Number.isInteger(mmr) || mmr < 500 || mmr > 9999
    || !(date instanceof Date) || !Number.isFinite(date.getTime()) || date.getUTCFullYear() < 2010) return null;
  return { day: date.getTime() / DAY, mmr, month: date.getUTCFullYear() * 12 + date.getUTCMonth() };
}

/** @param {number[]} values */
function median(values) {
  values.sort((a,b) => a - b);
  return (values[values.length >> 1] + values[(values.length - 1) >> 1]) / 2;
}

/** Collapse an account's deduplicated games before caching. A career
 * median can describe a very different skill level years later.
 * @param {Sample[]} samples @returns {Period[]} */
function ratingPeriods(samples) {
  /** @type {Map<number, Sample[]>} */
  const months = new Map();
  for (const sample of samples) {
    const rows = months.get(sample.month) || [];
    rows.push(sample);
    months.set(sample.month, rows);
  }
  return Array.from(months.values(), rows => ({
    day: median(rows.map(r => r.day)), mmr: median(rows.map(r => r.mmr)), games: rows.length,
  })).sort((a,b) => a.day - b.day);
}

/** @param {number} gap @param {number} full @param {number} end */
const closeness = (gap, full, end) => Math.max(0, Math.min(1, (end - gap) / (end - full)));

/** Match each barcode month to the nearest observed period, choosing by
 * date alone so many games cannot buy a better MMR match. Both arrays
 * are chronological. The reference clock is the barcode's, never today.
 * @param {{pulseId:string, periods?:Period[]}|undefined} target
 * @param {{pulseId:string, periods?:Period[]}} candidate */
function replayContextBonus(target, candidate) {
  if (!target?.periods?.length || !candidate.periods?.length) return 0;
  const region = ladderRegionFromToonHandle(target.pulseId);
  if (!region || region !== ladderRegionFromToonHandle(candidate.pulseId)) return 0;
  const periods = candidate.periods;
  let i = 0, weighted = 0, games = 0;
  for (const row of target.periods) {
    while (i + 1 < periods.length && Math.abs(periods[i + 1].day - row.day) < Math.abs(periods[i].day - row.day)) i++;
    const time = closeness(Math.abs(periods[i].day - row.day), 30, 365);
    const rating = closeness(Math.abs(periods[i].mmr - row.mmr), 100, 500);
    weighted += row.games * time * rating;
    games += row.games;
  }
  // One barcode game gives a snapshot only. Give the entire field half
  // weight until the target has repeated observations, independently of
  // how many more uploads any one candidate has.
  return MAX_BONUS * weighted / Math.max(2, games);
}

/** Apply only to an already sorted gameplay shortlist. Keep the original
 * scores for strength checks. Skip special opening and routine decisions.
 * @param {Row[]} scores @param {Map<Row,number>} bonuses */
function breakReplayTies(scores, bonuses) {
  if (!bonuses.size || scores.some(r => r.shortOpening || r.routinePriority || r.evidence?.assignmentTiming)
    || (scores[0]?.routineMatch && scores.slice(0, 5).filter(r => r.routineMatch).length === 1)) return false;
  const before = scores.map(row => row.rankScore);
  let changed = false;
  for (const [i, row] of scores.entries()) {
    const bonus = bonuses.get(row);
    if (!bonus || before[i] < 0.50 || ![i - 1, i + 1].some(j =>
      before[j] >= 0.50 && Math.abs(before[j] - before[i]) <= NEAR_TIE + 1e-9)) continue;
    const delta = Math.round(Math.min(bonus, MAX_BONUS, 1 - before[i]) * 1e6) / 1e6;
    if (delta <= 0) continue;
    row.contextBonus = delta;
    row.gameplayRank = before[i];
    row.rankScore = Math.round((before[i] + delta) * 1e6) / 1e6;
    changed = true;
  }
  return changed;
}

module.exports = { replayRating, ratingPeriods, replayContextBonus, breakReplayTies };
