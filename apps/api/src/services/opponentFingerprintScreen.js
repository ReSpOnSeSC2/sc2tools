"use strict";

/**
 * Cheap first pass over same-race profiles. Only the full matcher decides
 * whether a shortlisted player merits a lead. Each block is a distribution
 * over one measured channel or all -1 if unavailable. The order is part of
 * the vector format. Rebuild stored vectors when changing the layout.
 * @typedef {Record<string, any>} Row
 */
const BLOCKS = [
  [10, 10], // Group recalls by slot
  [10, 8],  // Group assignments by slot
  [60, 24], // Six recall interval bins per slot
  [10, 13], // First two minutes of group use
  [9, 4],   // Eight bookmark slots plus observed absence of saves
  [8, 4],   // Observed returns by bookmark
  [6, 4],   // Camera update intervals
  [6, 8],   // Action intervals
  [25, 8],  // Logical input transitions
  [12, 8],  // Rapid input intervals
  [6, 5],   // Targeted order intervals
  [6, 4],   // Large camera jump intervals
];
const SIZE = BLOCKS.reduce((n, [width]) => n + width, 0);

/** @param {unknown} value @returns {number} */
function count(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 99999 ? value : 0;
}

/** @param {Row} controls @returns {number[][]} */
function groupBlocks(controls) {
  const recalls = Array(10).fill(0);
  const assignments = Array(10).fill(0);
  const rhythm = Array(60).fill(0);
  const opening = Array(10).fill(0);
  for (const row of controls.slots) {
    if (!Number.isInteger(row?.slot) || row.slot < 0 || row.slot >= 10) continue;
    recalls[row.slot] = count(row.recall);
    // Steals are included in set/add. Automatic clears are not inputs.
    assignments[row.slot] = count(row.set) + count(row.add);
    if (Array.isArray(row.recallIntervals) && row.recallIntervals.length === 6) {
      for (let i = 0; i < 6; i++) rhythm[row.slot * 6 + i] = count(row.recallIntervals[i]);
    }
  }
  if (controls.activeSeconds >= 120 && Array.isArray(controls.phases) && controls.phases.length <= 3) {
    const phase = controls.phases.find((/** @type {Row} */ p) => p?.startSec === 0 && p.endSec === 120);
    if (Array.isArray(phase?.slots) && phase.slots.length <= 10) {
      for (const row of phase.slots) {
        if (!Number.isInteger(row?.slot) || row.slot < 0 || row.slot >= 10) continue;
        opening[row.slot] = count(row.set) + count(row.add) + count(row.recall);
      }
    }
  }
  return [recalls, assignments, rhythm, opening];
}

/** @param {Row|undefined} camera @returns {number[][]} */
function cameraBlocks(camera) {
  const saves = Array(9).fill(0);
  const returns = Array(8).fill(0);
  if (camera && count(camera.events) && Array.isArray(camera.slots) && camera.slots.length <= 8) {
    if (camera.saves === 0 && !camera.slots.length) saves[8] = 1;
    for (const row of camera.slots) {
      if (!Number.isInteger(row?.slot) || row.slot < 0 || row.slot >= 8) continue;
      saves[row.slot] = count(row.saves);
      returns[row.slot] = count(row.returns);
    }
  }
  return [saves, returns];
}

// Missing measurements are not zeroes. A short opening with actual group
// use or bookmark saves is valuable, but two almost idle players should
// never match on the absence of those actions.
const MIN_INPUTS = 10;

/** @param {Row|null|undefined} signature */
function isLowActivity(signature) {
  const actions = signature?.actions;
  return signature?.version === 3 && Number.isInteger(actions?.commands)
    && actions.commands + count(actions.selectionChanges) < MIN_INPUTS
    && !count(signature.controlGroups?.events) && !count(signature.camera?.saves);
}

/** Mongo equivalent for removing low activity before the sample limit.
 * Only the validated numeric counters in v3 signatures participate.
 * @param {string} field */
function lowActivityFilter(field) {
  return {
    [field + ".version"]: 3,
    [field + ".actions.commands"]: { $gte: 0, $lt: MIN_INPUTS },
    [field + ".controlGroups.events"]: { $not: { $gt: 0 } },
    [field + ".camera.saves"]: { $not: { $gt: 0 } },
    $expr: { $lt: [{ $add: ["commands", "selectionChanges"].map(key => ({
      $convert: { input: "$" + field + ".actions." + key, to: "int", onError: MIN_INPUTS, onNull: 0 },
    })) }, MIN_INPUTS] },
  };
}

/** @param {Row|null|undefined} signature @returns {number[]|null} */
function screenVector(signature) {
  if (!signature || (signature.version !== 2 && signature.version !== 3) || isLowActivity(signature)) return null;
  const rich = signature.version === 3;
  const controls = signature.controlGroups;
  const actions = signature.actions;
  const camera = rich ? signature.camera : undefined;
  const hasGroups = Array.isArray(controls?.slots) && controls.slots.length <= 10;
  // Older summaries cannot separate automatic steal transactions from
  // intentional recalls. Never put their artifacts in the common index.
  if (!rich && hasGroups && controls.slots.some((/** @type {Row} */ s) =>
    count(s?.stealSet) || count(s?.stealAdd))) return null;
  const channels = [
    ...(hasGroups ? groupBlocks(controls) : [null, null, null, null]),
    ...cameraBlocks(camera),
    actions?.cameraIntervals, actions?.actionIntervals,
    rich && actions?.flow, rich && actions?.rapidIntervals,
    rich && actions?.targeting?.intervals, camera?.screenIntervals,
  ];
  const vector = Array(SIZE).fill(-1);
  let offset = 0;
  let observed = false;
  for (let i = 0; i < BLOCKS.length; i++) {
    const width = BLOCKS[i][0];
    const bins = channels[i];
    if (Array.isArray(bins) && bins.length === width) {
      let total = 0;
      for (let j = 0; j < width; j++) total += count(bins[j]);
      if (total > 0) {
        for (let j = 0; j < width; j++) vector[offset + j] = count(bins[j]) / total;
        observed = true;
      }
    }
    offset += width;
  }
  return observed ? vector : null;
}

/**
 * Average each measured channel once per replay, independent of APM or
 * duration. An old replay missing a channel cannot dilute newer evidence.
 * @param {number[][]} vectors
 * @returns {number[]|null}
 */
function centerVectors(vectors) {
  const result = Array(SIZE).fill(0);
  const samples = Array(SIZE).fill(0);
  let observed = false;
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length !== SIZE) continue;
    for (let i = 0; i < SIZE; i++) {
      const value = vector[i];
      if (!Number.isFinite(value) || value < 0 || value > 1) continue;
      result[i] += value;
      samples[i]++;
      if (value) observed = true;
    }
  }
  if (!observed) return null;
  for (let i = 0; i < SIZE; i++) result[i] = samples[i] ? result[i] / samples[i] : -1;
  return result;
}

/**
 * Weighted total variation over common channels. Partial profiles that
 * match on only a small fraction of available evidence are discounted.
 * @param {number[]|Float32Array} targetVector
 * @param {number[]|Float32Array} candidateVector
 * @returns {number} Lower is closer. Infinity means no usable comparison.
 */
function screenDistance(targetVector, candidateVector) {
  if (targetVector?.length !== SIZE || candidateVector?.length !== SIZE) return Infinity;
  let offset = 0;
  let common = 0;
  let available = 0;
  let weighted = 0;
  for (const [width, weight] of BLOCKS) {
    const left = targetVector[offset] !== -1;
    const right = candidateVector[offset] !== -1;
    if (left || right) available += weight;
    if (left && right) {
      let difference = 0;
      let leftMass = 0;
      let rightMass = 0;
      for (let i = offset; i < offset + width; i++) {
        const a = targetVector[i];
        const b = candidateVector[i];
        if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0 || a > 1 || b > 1) return Infinity;
        leftMass += a;
        rightMass += b;
        difference += Math.abs(a - b);
      }
      if (!leftMass || !rightMass) return Infinity;
      weighted += weight * difference / 2;
      common += weight;
    }
    offset += width;
  }
  if (!common) return Infinity;
  const distance = Math.min(1, weighted / common);
  // Saturate at broad overlap so legacy profiles with multiple measured
  // channels remain competitive even before the new agent has re-synced.
  const overlap = Math.min(1, common / Math.min(available, 50));
  return distance + (1 - distance) * (1 - overlap) * 0.5;
}

module.exports = { screenVector, centerVectors, screenDistance, BLOCKS, isLowActivity, lowActivityFilter };
