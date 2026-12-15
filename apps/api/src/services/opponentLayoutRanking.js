"use strict";

/** @typedef {Record<string, any>} Row */
/** @typedef {Map<string, Map<string, {mass:number, times:number[]}>>} Profile */
/** @typedef {Map<string, number>} Scores */
/** @typedef {{target?:Profile}} LayoutCache */

// Each family gets the same budget regardless of how many slots it exposes.
const FAMILIES = [
  ["assignmentOrder", "assignmentPairs"],
  ["unitOrder", "unitPairs"],
  ["firstOrder", "firstPairs"],
  ["presence", "assigned_unit_groups", "shared_unit_groups"],
  ["firstUnit", "firstAction"],
  ["firstTime", "setupTime"],
  ["bookmarks", "saveOrder", "savePairs"],
  ["saveTime", "returnTime"],
  ["action_intervals", "rapid_intervals", "target_intervals", "screen_intervals", "camera_intervals", "flow"],
  ["slot_recall_intervals", "transitions", "phase_0", "group_commands", "group_updates"],
  ["queued_commands", "repeated_commands", "target_updates", "action_mix", "command_targets"],
  ["apm", "spm", "target_rate", "screen_rate", "event_rate"],
];

/** @param {unknown} value @param {number} limit @returns {any[]} */
const take = (value, limit) => Array.isArray(value) ? value.slice(0, limit) : [];
/** @param {Row} unit */
const name = (unit) => String(unit.name).slice(0, 64);

/** @param {Row} signature @returns {Profile} */
function observations(signature) {
  /** @type {Profile} */
  const result = new Map();
  /** @param {string} key @param {unknown} token @param {number} [time] @param {number} [mass] */
  function add(key, token, time, mass = 1) {
    const bins = result.get(key) ?? new Map();
    const id = JSON.stringify(token);
    const bin = bins.get(id) ?? { mass: 0, times: Number.isFinite(time) ? [time] : [] };
    bin.mass += mass;
    bins.set(id, bin);
    result.set(key, bins);
  }
  /** @param {string} key @param {unknown[]} steps */
  function sequence(key, steps) {
    steps.forEach((step, i) => {
      const weight = 1 / Math.sqrt(i + 1);
      add(key + "Order", [i, step], undefined, weight);
      if (i) add(key + "Pairs", [steps[i - 1], step], undefined, weight);
    });
  }
  const groups = signature.controlGroups, coverage = groups?.membershipCoverage;
  if (coverage?.assignments > 0 && coverage.decodedAssignments / coverage.assignments >= 0.8) {
    const setup = take(groups.openingSequence, 24).filter(s => s.action !== "recall" && s.atSec <= 60);
    sequence("assignment", setup.map(s => s.slot));
    sequence("unit", setup.filter(s => s.units?.length).map(s => [s.slot, take(s.units, 8).map(name).sort()]));
    for (const step of setup) {
      for (const unit of take(step.units, 8)) add("setupTime", [step.slot, name(unit)], step.atSec);
    }
    const first = [];
    for (const { slot, unitTypes, firstAssignment: f } of take(groups.unitAssignments, 10)) {
      for (const unit of take(unitTypes, 8)) add("presence", [slot, name(unit)]);
      if (!Number.isFinite(f?.atSec) || f.atSec < 0) continue;
      first.push({ slot, at: f.atSec });
      const weight = 1 / Math.sqrt(1 + f.atSec / 45);
      for (const unit of take(f.units, 8)) {
        const token = [slot, name(unit)];
        add("firstUnit", token, undefined, weight);
        add("firstTime", token, f.atSec, weight);
        add("firstAction", [...token, f.action], undefined, weight);
      }
    }
    sequence("first", first.sort((a, b) => a.at - b.at).map(s => s.slot));
  }
  const camera = signature.camera;
  if (camera?.events > 0 && camera.slots?.length) {
    sequence("save", take(camera.saveOrder, 8));
    for (const s of take(camera.slots, 8)) {
      add("bookmarks", s.slot);
      if (Number.isFinite(s.firstSaveSec)) add("saveTime", s.slot, s.firstSaveSec);
      if (Number.isFinite(s.firstReturnSec)) add("returnTime", s.slot, s.firstReturnSec);
    }
  }
  return result;
}

// Each observed channel contributes one unit of mass per game. Repeated
// observations of a slot/type pair keep just the first time for that game.
/** @param {Row[]} games @returns {Profile} */
function profile(games) {
  /** @type {Profile} */
  const out = new Map();
  for (const game of games.slice(0, 24)) {
    const signature = game?.opponent?.playSignature;
    if (signature?.version !== 3) continue;
    for (const [key, bins] of observations(signature)) {
      const total = [...bins.values()].reduce((sum, b) => sum + b.mass, 0);
      const channel = out.get(key) ?? new Map();
      for (const [token, bin] of bins) {
        const entry = channel.get(token) ?? { mass: 0, times: [] };
        entry.mass += bin.mass / total;
        entry.times.push(...bin.times);
        channel.set(token, entry);
      }
      out.set(key, channel);
    }
  }
  for (const bins of out.values()) {
    const total = [...bins.values()].reduce((sum, b) => sum + b.mass, 0);
    for (const bin of bins.values()) bin.mass /= total;
  }
  return out;
}

/** @param {number[]} values */
function median(values) {
  values.sort((a, b) => a - b);
  return (values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2;
}

// Bhattacharyya overlap with timing decay for matching slots and units.
// Later assignments tolerate more drift than the first few seconds of play.
/** @param {Scores} scores @param {Profile} left @param {Profile} right */
function addLayoutScores(scores, left, right) {
  for (const [key, bins] of left) {
    const other = right.get(key);
    if (!other) continue;
    let overlap = 0;
    for (const [token, a] of bins) {
      const b = other.get(token);
      if (!b) continue;
      let timing = 1;
      if (a.times.length && b.times.length) {
        const x = median(a.times), y = median(b.times);
        timing = Math.exp(-Math.abs(x - y) / (4 + 0.25 * Math.min(x, y)));
      }
      overlap += Math.sqrt(a.mass * b.mass) * timing;
    }
    scores.set(key, overlap);
  }
}

/** @param {Scores} scores @param {number} match */
function correction(scores, match) {
  let total = 0;
  for (const keys of FAMILIES) {
    let sum = 0, count = 0;
    for (const key of keys) {
      const score = scores.get(key);
      if (score !== undefined) { sum += score; count++; }
    }
    if (!count) continue;
    // Interval histograms cluster close to one even for unrelated players.
    const mean = keys[0] === "action_intervals" ? 1 - 3 * (1 - sum / count) : sum / count;
    total += Math.max(-0.55, Math.min(0.55, mean - match)) * count / keys.length;
  }
  return 0.02 * total;
}

/**
 * Ranking adjustment only. Keep the original similarity and lead checks.
 * @param {number} baseRank @param {number} patternMatch
 * @param {Row|null} controls @param {Row|null} actions
 * @param {Row[]} targetGames @param {Row[]} candidateGames
 * @param {LayoutCache} [cache] Only reused for the same request's target games.
 */
function layoutRank(baseRank, patternMatch, controls, actions, targetGames, candidateGames, cache = {}) {
  const n = Math.min(24, candidateGames.length);
  if (!n || !targetGames.length) return baseRank;
  /** @type {Scores} */
  const scores = new Map();
  for (const component of [controls, actions]) {
    for (const d of take(component?.dimensions, 64)) if (Number.isFinite(d.score)) scores.set(d.key, d.score);
  }
  const standard = correction(scores, patternMatch);
  // A single reference cannot establish repetition. Extra setup evidence
  // matters most at two games and tapers as the original profiles stabilize.
  const weight = 4 * (n - 1) / (n * n);
  if (weight) addLayoutScores(scores, cache.target ??= profile(targetGames), profile(candidateGames));
  const rank = baseRank + standard + weight * (correction(scores, patternMatch) - standard);
  return Math.max(0, Math.min(1, rank));
}

module.exports = { layoutRank };
