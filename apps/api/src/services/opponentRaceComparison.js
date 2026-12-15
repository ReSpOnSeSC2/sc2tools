"use strict";

/** @typedef {Pick<ReturnType<import("./opponentRaceFingerprint").fingerprint>,
 * "games"|"measured"|"layout"|"vector"|"counts"|"rates"|"rhythm"|"first"|"setup"|"order"|"saves"|"swaps">} Profile */
/** @typedef {ReturnType<import("./opponentRaceFingerprint").population>} Population */
/** @typedef {Map<string,number>} Histogram */
/** @typedef {Record<string,number>} Measurements */
const { BLOCKS } = require("./opponentFingerprintScreen");
const { compareRhythm } = require("./opponentRhythm");

/** @param {Histogram} a @param {Histogram} b */
function affinity(a, b) {
  if (!a.size || !b.size) return null;
  let total = 0;
  for (const [key, value] of a) total += Math.sqrt(value * (b.get(key) || 0));
  return total;
}

/** Measure assignment agreement only for types seen on both sides. Weight
 * consistently placed units more than accidental one-game assignments.
 * Smooth population frequencies to limit the effect of small samples.
 * @param {Profile} a @param {Profile} b @param {Population} freq @param {Measurements} out */
function compareLayout(a, b, freq, out) {
  let matches = 0, mass = 0, timed = 0, timing = 0, surprise = 0;
  for (const [name, left] of a.layout) {
    const right = b.layout.get(name);
    if (!right) continue;
    const cohort = freq.get(name);
    let n = 0, m = 0;
    for (const value of left.values()) n += value.games;
    for (const value of right.values()) m += value.games;
    const support = Math.sqrt(Math.min(1, n / a.measured) * Math.min(1, m / b.measured));
    let overlap = 0;
    for (const [slot, x] of left) {
      const y = right.get(slot);
      if (!y) continue;
      const weight = Math.sqrt(x.games * y.games / (n * m));
      overlap += weight;
      const fraction = ((cohort?.slots[slot] || 0) + 2) / ((cohort?.players || 0) + 4);
      surprise += support * weight * Math.min(3, -Math.log(fraction));
      if (!x.times.length || !y.times.length) continue;
      const [t] = x.times, [u] = y.times;
      const seen = support * weight;
      timed += seen;
      timing += seen * Math.exp(-Math.abs(t - u) / (3 + 0.25 * Math.min(t, u)));
    }
    matches += support * overlap;
    mass += support;
  }
  if (mass) {
    out.layout = matches / mass;
    out.distinctive = 1 - Math.exp(-surprise / 3);
  }
  if (timed) out.timing = timing / timed;
}

/** @param {Profile} a @param {Profile} b @returns {Measurements} */
function habits(a, b) {
  /** @type {Measurements} */
  const out = {};
  const keys = ["recall", "assign", "slotIntervals", "phase", "bookmarks", "returns",
    "camera", "actions", "flow", "rapid", "targetIntervals", "screenIntervals"];
  let offset = 0;
  for (let i = 0; i < BLOCKS.length; i++) {
    const width = BLOCKS[i][0];
    if (a.counts[i] && b.counts[i]) {
      let distance = 0;
      for (let j = offset; j < offset + width; j++) {
        const x = a.vector[j], y = b.vector[j];
        distance += Math.abs(x - y);
      }
      out[keys[i]] = 1 - distance / 2;
    }
    offset += width;
  }
  let cameraTimes = 0, times = 0;
  for (const [key, [x]] of a.rates) {
    const y = b.rates.get(key)?.[0];
    if (y == null) continue;
    if (key.startsWith("save")) {
      times++;
      cameraTimes += Math.exp(-Math.abs(x - y) / (4 + 0.2 * Math.min(x, y)));
    } else {
      const scale = key === "queued" ? 0.045 : key === "repeat" ? 0.14 : 3 + (x + y) * 0.12;
      out[key.startsWith("apm-") ? "apm" : key] = Math.exp(-Math.abs(x - y) / scale);
    }
  }
  if (times) out.cameraTimes = cameraTimes / times;
  return out;
}

/** @param {Profile} a @param {Profile} b @param {Population} freq */
function measurements(a, b, freq) {
  const out = habits(a, b);
  const rhythm = compareRhythm(a.rhythm, b.rhythm);
  if (rhythm !== null) out.rhythm = rhythm;
  compareLayout(a, b, freq, out);
  for (const key of /** @type {const} */ (["first", "setup", "order", "saves", "swaps"])) {
    const score = affinity(a[key], b[key]);
    if (score !== null) out[key] = score;
  }
  return out;
}

/** @param {Measurements} m */
function combine(m) {
  let total = 0, score = 0;
  for (const [key, weight] of CHANNELS) {
    if (m[key] == null) continue;
    score += weight * m[key];
    total += weight;
  }
  if (!total) return null;
  const habits = score / (total + 0.16 * (MAX - total));
  // The learned kernel has a different scale from common-slot overlap.
  // A legacy profile without rhythm channels gets no match bonus.
  return 0.60 * habits + 0.40 * (m.rhythm ?? 0);
}
const WEIGHTS = {
  layout: 12, distinctive: 7, timing: 5, first: 5, setup: 6, order: 4, swaps: 5,
  bookmarks: 6, returns: 3, cameraTimes: 3, saves: 4,
  recall: 7, assign: 5, slotIntervals: 14, phase: 6,
  camera: 4, actions: 8, flow: 7, rapid: 7, targetIntervals: 4, screenIntervals: 3,
  queued: 3, repeat: 3, apm: 2, selections: 2, screens: 2, target: 1,
};
const CHANNELS = Object.entries(WEIGHTS);
const MAX = Object.values(WEIGHTS).reduce((a,b) => a+b, 0);

/** Compare the complete barcode with each complete reference and check
 * its recent games individually. This avoids rewarding a candidate whose
 * average looks like the query but whose actual games rarely do.
 * @param {Profile} query @param {Profile} reference @param {Profile[]} recent @param {Population} frequencies */
function crossMatch(query, reference, recent, frequencies) {
  const full = combine(measurements(query, reference, frequencies));
  if (full === null || reference.games < 2) return full;
  let total = 0, count = 0;
  for (const game of recent) {
    const value = combine(measurements(query, game, frequencies));
    if (value !== null) { total += value; count++; }
  }
  return count ? (full + total / count) / 2 : full;
}

const RECENT_GAMES = 3;
module.exports = { measurements, combine, crossMatch, RECENT_GAMES };
