"use strict";

/** @typedef {Record<string, any>} Row */
/** @typedef {{games:number,times:number[]}} Observations */
/** @typedef {Map<string, Map<number, Observations>>} Layout */

// Legacy v3 records a slot's first assignment and up to 24 distinct snapshots
// in the first minute. A recall can show a type already in the group but
// cannot date its assignment. An aggregate count alone has no timestamp.
/** @param {Row} game @param {Row} entry */
function observedTimes(game, entry) {
  /** @type {Map<string, number>} */
  const times = new Map();
  /** @param {Row} step */
  function observe(step) {
    if (!["set", "add", "stealSet", "stealAdd"].includes(step.action)
      || !Number.isFinite(step.atSec) || step.atSec < 0 || step.atSec > game.activeSeconds) return;
    for (const unit of step.units) {
      times.set(unit.name, Math.min(times.get(unit.name) ?? Infinity, step.atSec));
    }
  }
  if (entry.firstAssignment) observe(entry.firstAssignment);
  for (const step of game.openingSequence || []) {
    if (step.slot === entry.slot && step.atSec <= 60
      && step.atSec >= (entry.firstAssignment?.atSec ?? 0)) observe(step);
  }
  return times;
}

/** @param {Row[]} games @returns {Layout} */
function summarize(games) {
  /** @type {Layout} */
  const layout = new Map();
  for (const game of games) {
    // Validated signatures contain one entry per slot and one count per
    // type within it. The count can reflect many reassignments in one game.
    for (const entry of game.unitAssignments) {
      const times = observedTimes(game, entry);
      // unitTypes is capped at the eight most frequent types. A short-lived
      // opening assignment can appear only in a timed composition snapshot.
      const names = new Set(times.keys());
      for (const unit of entry.unitTypes) names.add(unit.name);
      for (const name of names) {
        const slots = layout.get(name) || new Map();
        const record = slots.get(entry.slot) || { games: 0, times: [] };
        record.games++;
        const time = times.get(name);
        if (time !== undefined) record.times.push(time);
        slots.set(entry.slot, record);
        layout.set(name, slots);
      }
    }
  }
  return layout;
}

/** @param {number[]} times */
function medianTime(times) {
  const mid = Math.floor(times.length / 2);
  times.sort((a, b) => a - b);
  return (times[mid] + times[Math.floor((times.length - 1) / 2)]) / 2;
}

/**
 * Both denominators count distinct games with at least 80% of assignments
 * decoded, including those without a particular type. Only timed observations
 * of that exact type and slot contribute to its first-assignment median.
 * @param {Row[]} left @param {Row[]} right
 */
function layoutDetails(left, right) {
  const a = summarize(left), b = summarize(right);
  return layoutRows(a, b, left.length, right.length);
}

/** @param {Layout} a @param {Layout} b @param {number} targetSamples @param {number} candidateSamples */
function layoutRows(a, b, targetSamples, candidateSamples) {
  const rows = [...new Set([...a.keys(), ...b.keys()])].map((unitType) => {
    const slots = [];
    let shared = 0, total = 0;
    for (let slot = 0; slot < 10; slot++) {
      const av = a.get(unitType)?.get(slot), bv = b.get(unitType)?.get(slot);
      if (!av && !bv) continue;
      const targetGames = av?.games ?? 0, candidateGames = bv?.games ?? 0;
      shared += Math.min(targetGames, candidateGames);
      total += targetGames + candidateGames;
      slots.push({
        slot, targetGames, candidateGames,
        targetTimedGames: av?.times.length ?? 0, candidateTimedGames: bv?.times.length ?? 0,
        ...(av?.times.length ? { targetFirstSec: medianTime(av.times) } : {}),
        ...(bv?.times.length ? { candidateFirstSec: medianTime(bv.times) } : {}),
      });
    }
    return { unitType, slots, shared, total };
  });
  // Keep recurring agreements ahead of one-offs. Bound the response even if
  // every replay contributes different type names across the ten slots.
  rows.sort((x, y) => y.shared - x.shared || y.total - x.total || x.unitType.localeCompare(y.unitType));
  return { targetSamples, candidateSamples,
    rows: rows.slice(0, 64).map(({ unitType, slots }) => ({ unitType, slots })) };
}

module.exports = { layoutDetails, observedTimes, layoutRows };
