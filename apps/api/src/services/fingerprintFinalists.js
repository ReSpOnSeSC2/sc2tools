"use strict";

/**
 * Who goes on from the first pass of a site-wide gameplay comparison.
 *
 * The first pass scores every profile in the pool against the barcode. These
 * steps only choose between finished scores: none of them computes one.
 */

/** Profiles whose live games are read again before anything is shown. */
const REPORTS = 64;

/** @typedef {{ranks:Map<string,number>, bonuses:Map<string,number>, paceExcluded:Set<string>, shortlist:string[],
 *   matched:{id:string}|null, profiles:number, games:number}} Screen */

/** The closest profiles, best first. The one whose assignment timing matched
 * is always among them, even far below the others.
 * Example: finalists(new Map([["1-S2-1-7", 0.4], ["1-S2-1-9", 0.6]])) gives
 * ["1-S2-1-9", "1-S2-1-7"].
 * @param {Map<string,number>} ranks @param {string} [matched] @returns {string[]} */
function finalists(ranks, matched) {
  const shortlist = [...ranks].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, REPORTS).map(([id]) => id);
  if (matched && ranks.has(matched) && !shortlist.includes(matched)) shortlist[REPORTS - 1] = matched;
  return shortlist;
}

/** Take characters that cannot be the barcode out of a finished first pass.
 * They were compared like everyone else, so no other profile's first-pass
 * score or rarity changes. The closer look that follows weighs the remaining
 * finalists against each other, without them. Ranks, bonuses and pace
 * exclusions are this request's own copies. The shortlist belongs to the
 * saved pass, so it is replaced and never edited.
 * Example: leaveOut(screen, entries, new Set(["1-S2-1-9"])).shortlist has the
 * next closest profile in that character's place.
 * @template {Screen} T @param {T} screen
 * @param {Iterable<{pulseId:string, named:boolean, games:number}>} entries the whole pool
 * @param {Set<string>} others characters this pass compared @returns {T} */
function leaveOut(screen, entries, others) {
  let { profiles, games } = screen;
  for (const row of others.size ? entries : []) {
    if (!row.named || !others.has(row.pulseId)) continue;
    profiles--;
    games -= row.games;
    screen.ranks.delete(row.pulseId);
    screen.bonuses.delete(row.pulseId);
    screen.paceExcluded.delete(row.pulseId);
  }
  const matched = screen.matched && others.has(screen.matched.id) ? null : screen.matched;
  const shortlist = screen.shortlist.some(id => others.has(id)) ? finalists(screen.ranks, matched?.id) : screen.shortlist;
  return { ...screen, profiles, games, matched, shortlist };
}

/** Keep the finalists that passed every live check. Forget the first-pass
 * score of each shortlisted profile that did not: one removed by moderation,
 * hidden, left without a readable name or no longer verifiable. It is not a
 * rival, so it must not count as compared or veto a verdict of no match.
 * Example: liveRivals(candidates, histories, shortlist, [ranks, bonuses]).
 * @template {{pulseId:string, name:string|null}} P
 * @param {P[]} candidates @param {Map<string,unknown>} histories
 * @param {string[]} shortlist @param {Map<string,number>[]} scores @returns {P[]} */
function liveRivals(candidates, histories, shortlist, scores) {
  const kept = candidates.filter(p => p.name && histories.has(p.pulseId));
  const rivals = new Set(kept.map(p => p.pulseId));
  for (const id of shortlist) {
    if (!rivals.has(id)) for (const score of scores) score.delete(id);
  }
  return kept;
}

module.exports = { REPORTS, finalists, leaveOut, liveRivals };
