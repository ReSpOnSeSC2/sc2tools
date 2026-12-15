"use strict";

// A burst is made from one observed replay, never a combination of
// earlier assignments or inferred key bindings. Logical slots stay in
// input order for display but do not have to use the same numbers.
const FPS = 22.4;
const MIN_SAVES = 5;
const MIN_PROFILES = 100;
/** @typedef {Record<string,any>} Row */
/** @typedef {{unitType:string,slots:number[],gapsMs:number[],frames:number[],cameraOrder:number[],games:number}} Burst */
/** @typedef {{measured:number,patterns:Map<string,Burst>}} Timing */
/** @typedef {{assignmentTiming:Timing}} Profile */

/** @returns {Timing} */
function newAssignmentTiming() {
  return { measured: 0, patterns: new Map() };
}

/** Require the same timed assignment in the selection summary, the
 * archive's group composition changes and its consecutive logical inputs.
 * @param {Row[]} steps @param {Row} groups @param {Row} timeline @param {string} type */
function confirmed(steps, groups, timeline, type) {
  if (!steps.every(x => x.action === "set" && x.types.length === 1 && x.types[0] === type)) return false;
  const slots = steps.map(x => x.slot);
  if (new Set(slots).size !== 3) return false;
  const sequence = groups.openingSequence;
  if (!sequence.some((/** @type {Row} */ _, /** @type {number} */ i) => steps.every((x, j) => {
    const event = sequence[i + j];
    return event?.action === "set" && event.slot === x.slot && event.atSec === x.atSec
      && event.units?.length === 1 && event.units[0].name === type && event.units[0].count === 1;
  }))) return false;
  const inputs = timeline.opening;
  if (!inputs.some((/** @type {number[]} */ _, /** @type {number} */ i) => steps.every((x, j) => {
    const event = inputs[i + j];
    return event?.[1] === 10 + x.slot && event[0] === Math.round(x.atSec * FPS);
  }))) return false;
  // The replay decoder checks the actual living unit tags here. Three
  // pair sightings alone cannot establish simultaneous membership.
  return [2, 3].every(n => timeline.sharedGroups.some((/** @type {Row} */ item) =>
    item.type === type && item.atSec === steps[n - 1].atSec && item.slots.length === n
      && slots.slice(0, n).every(slot => item.slots.includes(slot))));
}

/** Store at most one example per game. Count repetitions of the exact
 * recorded pattern, retaining neither player nor replay identifiers.
 * @param {Timing} state @param {Row} signature @param {Row|null} timeline */
function recordAssignmentTiming(state, signature, timeline) {
  const groups = signature.controlGroups, coverage = groups?.membershipCoverage;
  const camera = signature.camera, order = camera?.saveOrder;
  if (!timeline?.opening?.length || !timeline.sharedGroups || !timeline.changes
    || signature.version !== 3 || !groups?.openingSequence?.length || !coverage?.assignments
    || coverage.selectionErrors !== 0 || coverage.decodedAssignments / coverage.assignments < 0.8
    || !(camera?.events > 0) || !Array.isArray(order) || order.length > 8 || new Set(order).size !== order.length
    || !order.every(n => Number.isInteger(n) && n >= 0 && n < 8)) return;
  state.measured++;
  if (order.length < MIN_SAVES || !timeline.sharedGroups.some((/** @type {Row} */ h) => h.slots.length === 3)) return;
  const changes = timeline.changes;
  for (let i = 2; i < changes.length && changes[i].atSec <= 60; i++) {
    const [a, b, c] = [changes[i - 2], changes[i - 1], changes[i]];
    const unitType = a.types[0];
    if (!unitType || c.atSec - a.atSec > 1.2 || a.atSec >= b.atSec || b.atSec >= c.atSec) continue;
    const steps = [a, b, c];
    if (!confirmed(steps, groups, timeline, unitType)) continue;
    const slots = steps.map(x => x.slot);
    const times = steps.map(x => Math.round(x.atSec * FPS));
    const frames = [times[1] - times[0], times[2] - times[1]];
    if (frames.some(n => n <= 0)) continue;
    const gapsMs = [b.atSec - a.atSec, c.atSec - b.atSec].map(s => Math.round(1000 * s));
    const key = JSON.stringify([unitType, slots, frames, order]);
    const prior = state.patterns.get(key);
    if (prior) prior.games++;
    else state.patterns.set(key, { unitType, slots, frames, gapsMs, cameraOrder: [...order], games: 1 });
    return;
  }
}

/** @param {Burst} a @param {Burst} b */
function similar(a, b) {
  if (a.unitType !== b.unitType || a.cameraOrder.length !== b.cameraOrder.length
    || a.frames.some((v, i) => Math.abs(v - b.frames[i]) > 1)) return false;
  const hits = a.cameraOrder.filter((v, i) => v === b.cameraOrder[i]).length;
  return hits >= MIN_SAVES && hits >= a.cameraOrder.length - 1;
}

/** @param {Burst} example */
function report({ slots, gapsMs, cameraOrder, games }) {
  return { slots, gapsMs, cameraOrder, games };
}

/** Search the whole race pool before the usual cutoff. Multiple hits
 * from one profile count once. Any second matching profile cancels
 * priority, even if it has only one matching game.
 * @template {Profile} T
 * @param {Profile} query @param {T[]} profiles */
function findAssignmentTiming(query, profiles) {
  const state = query.assignmentTiming;
  if (!state.patterns.size) return null;
  // Bound the work for very large query histories. A recurring example
  // must be observed in at least half the measured games.
  const targets = [...state.patterns.values()].filter(x => x.games * 2 >= state.measured);
  if (!targets.length) return null;
  let compared = 0;
  /** @type {{profile:T,left:Burst,right:Burst}|undefined} */
  let match;
  for (const profile of profiles) {
    const other = profile.assignmentTiming;
    if (!other.measured) continue;
    compared++;
    for (const right of other.patterns.values()) {
      const left = targets.find(t => similar(t, right));
      if (!left) continue;
      if (match && match.profile !== profile) return null;
      if (!match || match.right.games < right.games) match = { profile, left, right };
    }
  }
  if (!match || compared < Math.max(MIN_PROFILES, profiles.length / 2)
    || match.right.games * 2 < match.profile.assignmentTiming.measured) return null;
  const { profile, left, right } = match;
  return { profile, evidence: { unitType: left.unitType, profiles: 1, compared,
    target: report(left), candidate: report(right) } };
}

/** Preserve the original score. Neither a tie nor a conflict with an
 * independent priority rule may cause a promotion. @param {Row[]} scores */
function preferAssignmentTiming(scores) {
  if (scores[0]?.shortOpening || scores[0]?.routinePriority) return;
  const matches = scores.filter(row => row.evidence?.assignmentTiming);
  if (matches.length !== 1 || matches[0] === scores[0]) return;
  const [winner] = scores.splice(scores.indexOf(matches[0]), 1);
  winner.assignmentTimingPriority = true;
  scores.unshift(winner);
}

module.exports = { newAssignmentTiming, recordAssignmentTiming, findAssignmentTiming, preferAssignmentTiming };
