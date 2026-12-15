"use strict";

// Compare a single short replay with the same opening period on references.
// This is ranking evidence only. A fragment cannot establish a live lead.
/** @typedef {Record<string,any>} Row */
/** @typedef {ReturnType<import("./opponentRaceFingerprint").fingerprint>} Profile */
/** @typedef {{seconds:number, events:Float32Array}} Opening */
/** @typedef {{similarity:number|null, distance:number|null}} Signal */
/** @typedef {{average:number,scale:number,weight:number}} Context */

function newOpening() {
  return { opening: /** @type {Opening|null} */ (null), cameraPairs: new Float32Array(36), cameraMass: 0 };
}

/** @param {ReturnType<typeof newOpening>} p @param {number} games @param {Row|null} timeline */
function recordOpening(p, games, timeline) {
  if (games > 1) p.opening = null; // Only singleton histories and the three recent examples need a sequence.
  if (!timeline) return;
  const sequence = timeline.opening;
  if (games === 1 && sequence?.length) {
    const events = new Float32Array(sequence.length * 3);
    for (let i = 0; i < sequence.length; i++) {
      const [frame, code] = sequence[i];
      // Weight assignments more strongly than routine screen movements.
      const weight = (code >= 10 && code < 50 ? 2 : code === 63 ? 0.45 : 1) / Math.sqrt(1 + i / 8);
      events.set([frame, code, weight], i * 3);
    }
    p.opening = { seconds: timeline.activeSeconds, events };
  }
  const counts = timeline.cameraPairs;
  if (!counts) return;
  let mass = 0;
  for (const count of counts) mass += count;
  if (!mass) return;
  const vote = Math.min(1, Math.sqrt(mass / 300));
  p.cameraMass += vote;
  for (let j = 0; j < 36; j++) p.cameraPairs[j] += counts[j] * vote / mass;
}

/** Timed longest common subsequence. One reference event can match at most
 * one query event. Keep only the current row, and reuse the clipped prefix.
 * @param {Opening} query @param {Opening} ref */
function align(query, ref) {
  const a = query.events, b = ref.events;
  const until = Math.round(query.seconds * 22.4);
  const row = new Float32Array(1 + b.length / 3);
  let sa = 0, sb = 0, clipped = 0, cut = 0;
  for (let j = 0; j < b.length; j += 3) {
    sb += b[j + 2];
    if (b[j] <= until) { clipped = sb; cut++; }
  }
  for (let i = 0; i < a.length; i += 3) {
    sa += a[i + 2];
    let previous = 0;
    for (let j = 0, k = 1; j < b.length; j += 3, k++) {
      const above = row[k];
      let best = Math.max(row[k - 1], above);
      if (a[i + 1] === b[j + 1]) {
        const timing = Math.exp(-Math.abs(a[i] - b[j]) / (15 + 0.4 * Math.min(a[i], b[j])));
        best = Math.max(best, previous + Math.sqrt(a[i + 2] * b[j + 2]) * timing);
      }
      row[k] = best;
      previous = above;
    }
  }
  const full = row[row.length - 1] / Math.sqrt(sa * sb);
  return clipped ? (full + row[cut] / Math.sqrt(sa * clipped)) / 2 : full;
}

/** @param {Profile} a @param {Profile} b */
function cameraDistance(a, b) {
  if (!a.cameraMass || !b.cameraMass) return null;
  let d = 0;
  for (let j = 0; j < 36; j++) {
    d += (Math.sqrt(a.cameraPairs[j] / a.cameraMass) - Math.sqrt(b.cameraPairs[j] / b.cameraMass)) ** 2;
  }
  return d / 2;
}

/** @param {Profile} query */
function shortQuery(query) {
  const q = query.opening;
  return query.games === 1 && q && q.seconds >= 10 && q.seconds < 60 && q.events.length >= 15 ? q : null;
}

/** @param {Profile} query @param {Profile} reference @param {Profile[]} recent @returns {Signal|null} */
function openingSignal(query, reference, recent) {
  const q = shortQuery(query);
  if (!q) return null;
  let total = 0, seen = 0;
  for (const { opening } of reference.games === 1 ? [reference] : recent) {
    if (!opening || opening.events.length < 15) continue;
    total += align(q, opening);
    seen++;
  }
  return { similarity: seen ? total / seen : null, distance: cameraDistance(query, reference) };
}

/** Center the adjustment so an absent backup supplies no evidence. Restrict
 * camera timing to unusually close patterns in a sufficiently large pool.
 * @param {Profile} query @param {Iterable<Signal|null>} signals @returns {Context|null} */
function openingContext(query, signals) {
  const q = shortQuery(query);
  if (!q) return null;
  const distances = [];
  let sum = 0, n = 0;
  for (const signal of signals) {
    if (signal?.similarity != null) { sum += signal.similarity; n++; }
    if (signal?.distance != null) distances.push(signal.distance);
  }
  if (n < 2) return null;
  const scale = distances.length >= 100 ? distances.sort((a, b) => a - b)[30] : 0;
  return { average: sum / n, weight: 0.5 * (1 - q.seconds / 60), scale };
}

/** @param {number} rank @param {Signal|null} signal @param {Context|null} context */
function adjustOpening(rank, signal, context) {
  if (!context || !signal || signal.similarity == null) return rank;
  const { scale, average, weight } = context;
  const camera = scale > 0 && signal.distance != null
    ? Math.min(0.08, Math.max(0, 0.2 * (1 - signal.distance / scale))) : 0;
  // Equivalent ranking to blending the two scores. Preserve the original
  // scale for candidates with no comparable opening.
  return Math.max(0, Math.min(1, rank + camera + (signal.similarity - average) * weight / (1 - weight)));
}

module.exports = { newOpening, recordOpening, openingSignal, shortQuery, openingContext, adjustOpening };
