"use strict";

const { layoutDetails } = require("./opponentGroupLayout");

/**
 * Replay-observable behavior comparisons. Each replay contributes one normalized
 * observation, so a spam-heavy game cannot overwhelm a player's other games.
 * Missing channels never become zero-valued matches. No keyboard bindings,
 * physical key presses, chat, or absolute map coordinates are used.
 */
/** @typedef {Record<string, any>} Row */
/** @typedef {{key:string,label:string,score:number|null,targetSamples:number,candidateSamples:number,targetValue?:number,candidateValue?:number,unit?:string,weight:number}} Dimension */

/** @typedef {Row[] & {features?:Map<string,unknown>}} Samples */

// Only the derived target rows receive a cache, scoped to one search. Each
// subset owns its features because eligible clocks and legacy rules can vary
// across opponents. Caller-owned replay rows are never modified or retained.
/** @template T @param {Samples} rows @param {string} key @param {()=>T} compute @returns {T} */
function measure(rows, key, compute) {
  const cache = rows.features;
  if (!cache) return compute();
  if (!cache.has(key)) cache.set(key, compute());
  return /** @type {T} */ (cache.get(key));
}

/** @param {Samples} rows @param {string} key @param {(r:Row)=>boolean} select @returns {Samples} */
function subset(rows, key, select) {
  return measure(rows, "rows:" + key, () => {
    const selected = /** @type {Samples} */ (rows.filter(select));
    if (rows.features) selected.features = new Map();
    return selected;
  });
}

/** @param {unknown} value @returns {number} */
function count(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(99999, value) : 0;
}
/** @param {unknown} value @returns {boolean} */
function slotId(value) { return Number.isInteger(value) && Number(value) >= 0 && Number(value) < 10; }
/** @param {number[]} rows @returns {number} */
function mean(rows) { return rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : 0; }
/** @param {number[]} rows @returns {number} */
function median(rows) {
  const sorted = rows.slice().sort((a, b) => a - b);
  return sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : 0;
}
/** @param {number} value @returns {number} */
function round(value) { return Math.round(value * 10000) / 10000; }
/** @param {number[]} values @returns {number[]|null} */
function normalize(values) {
  const total = values.reduce((a, b) => a + count(b), 0);
  return total > 0 ? values.map((v) => count(v) / total) : null;
}
/** @param {number[]} a @param {number[]} b @returns {number} */
function overlap(a, b) { return a.reduce((sum, value, i) => sum + Math.min(value, b[i] || 0), 0); }
/** @param {number[][]} rows @returns {number[]} */
function averageVector(rows) {
  let width = 0;
  for (const row of rows) width = Math.max(width, row.length);
  const sums = Array(width).fill(0);
  for (const row of rows) {
    for (let i = 0; i < row.length; i++) sums[i] += row[i] || 0;
  }
  for (let i = 0; i < width; i++) sums[i] /= rows.length;
  return sums;
}
/** @param {Row} signature @returns {boolean} */
function supported(signature) { return [1, 2, 3].includes(signature?.version); }
/** @param {unknown} value @returns {boolean} */
function validCamera(value) {
  const row = /** @type {Row|null} */ (value && typeof value === "object" ? value : null);
  return Boolean(row && count(row.activeSeconds) > 0 && count(row.events) > 0 && typeof row.saves === "number" && Array.isArray(row.slots));
}
/** @param {unknown} value @returns {boolean} */
function validControlGroups(value) {
  const row = /** @type {Row|null} */ (value && typeof value === "object" ? value : null);
  return Boolean(row && count(row.events) > 0 && count(row.activeSeconds) > 0
    && Array.isArray(row.slots) && row.slots.slice(0, 10).some((/** @type {Row} */ s) =>
      slotId(s?.slot) && count(s.set) + count(s.add) + count(s.recall) + count(s.stealSet) + count(s.stealAdd) > 0));
}
/** @param {unknown} value @returns {boolean} */
function validActions(value) {
  const row = /** @type {Row|null} */ (value && typeof value === "object" ? value : null);
  return Boolean(row && count(row.activeSeconds) > 0 && count(row.events) > 0
    && count(row.commands) + count(row.selectionChanges) + count(row.cameraMoves) > 0);
}

/** @param {Row[]} games @param {'controlGroups'|'actions'} family @returns {Row[]} */
function observations(games, family) {
  return games.flatMap((game) => {
    const signature = game?.opponent?.playSignature;
    if (!supported(signature) || (family === "actions" && signature.version < 2)) return [];
    const row = signature[family];
    const camera = signature.version === 3 && validCamera(signature.camera) ? signature.camera : null;
    if (family === "actions" && camera) {
      return [validActions(row) ? { ...row, camera, version: signature.version }
        : { activeSeconds: camera.activeSeconds, events: camera.events, camera, version: signature.version }];
    }
    if (!(family === "actions" ? validActions(row) : validControlGroups(row))) return [];
    return [{ ...row, version: signature.version }];
  });
}

/** @param {Row} game @returns {boolean} */
function legacyStealEvents(game) {
  const signature = game?.opponent?.playSignature;
  const slots = signature?.controlGroups?.slots;
  return signature?.version === 2 && Array.isArray(slots)
    && slots.slice(0, 10).some((/** @type {Row} */ slot) => count(slot?.stealSet) + count(slot?.stealAdd) > 0);
}
/** @param {Row[]} targetGames @param {Row[]} candidateGames @returns {boolean} */
function hasIncompatibleLegacySteals(targetGames, candidateGames) {
  const hasV3 = targetGames.some((game) => game?.opponent?.playSignature?.version === 3)
    || candidateGames.some((game) => game?.opponent?.playSignature?.version === 3);
  return hasV3 && (targetGames.some(legacyStealEvents) || candidateGames.some(legacyStealEvents));
}
/** @param {Row[]} targetGames @param {Row[]} candidateGames @returns {Row[][]} */
function compatibleBehaviorGames(targetGames, candidateGames) {
  if (!hasIncompatibleLegacySteals(targetGames, candidateGames)) return [targetGames, candidateGames];
  // v2 counted automatic post-steal buffer transactions as player input. v3
  // removes them from both control-group and action aggregates. Stored v2
  // summaries cannot distinguish those records after the fact. Treat affected
  // observations as unavailable until re-sync rather than a behavioral change.
  // v2-only comparisons, v2 without steals, and established v1 behavior remain.
  return [targetGames.filter((game) => !legacyStealEvents(game)),
    candidateGames.filter((game) => !legacyStealEvents(game))];
}

/** A v2 target can use its legacy steal games against v2 opponents but
 * must drop those games against v3. Keep both variants within the request.
 * @param {Row[]} games */
function prepareBehavior(games) {
  /** @type {Map<string,Samples>} */
  const cache = new Map();
  /** @param {Row[]} eligible @param {"controlGroups"|"actions"} family */
  return (eligible, family) => {
    const key = family + (eligible === games ? "" : ":compatible");
    let rows = cache.get(key);
    if (!rows) {
      rows = observations(eligible, family);
      rows.features = new Map();
      cache.set(key, rows);
    }
    return rows;
  };
}

/** @param {Row} row @param {string[]} fields @returns {number[]|null} */
function slotVector(row, fields) {
  const out = Array(10 * fields.length).fill(0);
  for (const slot of (Array.isArray(row.slots) ? row.slots : []).slice(0, 10)) {
    if (!slotId(slot?.slot)) continue;
    fields.forEach((field, i) => {
      // The protocol stores steal operations as subsets of set/add. When
      // comparing their separate frequencies, count each input exactly once.
      const subset = field === "set" ? "stealSet" : field === "add" ? "stealAdd" : null;
      const steals = subset && fields.includes(subset) ? count(slot[subset]) : 0;
      out[slot.slot * fields.length + i] += Math.max(0, count(slot[field]) - steals);
    });
  }
  return normalize(out);
}
/** @param {Row} row @returns {number[]|null} */
function transitionVector(row) {
  const out = Array(100).fill(0);
  for (const t of (Array.isArray(row.transitions) ? row.transitions : []).slice(0, 12)) {
    if (slotId(t?.from) && slotId(t?.to)) out[t.from * 10 + t.to] += count(t.count);
  }
  return normalize(out);
}
/** @param {unknown} value @returns {number[]|null} */
function histogram(value) {
  return Array.isArray(value) && value.length === 6 ? normalize(value.map(count)) : null;
}
/** @param {Row[]} rows @param {(row:Row)=>number[]|null} feature @param {string} key */
function averageFeature(rows, feature, key) {
  return measure(rows, key, () => {
    const values = rows.map(feature).filter(v => v !== null);
    return { samples: values.length, vector: averageVector(values) };
  });
}
/** @param {Row[]} left @param {Row[]} right @param {(row:Row)=>number[]|null} feature
 * @param {string} key @param {string} label @param {number} weight @returns {Dimension} */
function vectorDimension(left, right, feature, key, label, weight) {
  const a = averageFeature(left, feature, key);
  const b = averageFeature(right, feature, key);
  return { key, label, weight, targetSamples: a.samples, candidateSamples: b.samples,
    score: a.samples && b.samples ? round(overlap(a.vector, b.vector)) : null };
}
/** @param {Row[]} left @param {Row[]} right @param {(row:Row)=>number|null} feature
 * @param {string} key @param {string} label @param {number} weight @param {string} unit
 * @param {number} [scale] @returns {Dimension} */
function scalarDimension(left, right, feature, key, label, weight, unit, scale) {
  const sample = (/** @type {Row[]} */ rows) => {
    const values = rows.map(feature).filter(v => v !== null).filter(Number.isFinite);
    return { samples: values.length, value: median(values) };
  };
  const { samples: targetSamples, value: av } = measure(left, key, () => sample(left));
  const { samples: candidateSamples, value: bv } = sample(right);
  return { key, label, weight, unit, targetSamples, candidateSamples,
    ...(targetSamples ? { targetValue: round(av) } : {}), ...(candidateSamples ? { candidateValue: round(bv) } : {}),
    score: targetSamples && candidateSamples ? round(scale
      ? Math.exp(-Math.abs(av - bv) / scale)
      : Math.exp(-Math.abs(Math.log((av + 0.05) / (bv + 0.05))))) : null };
}
/** @param {Row} row @param {string} numerator @param {string} denominator @returns {number|null} */
function fraction(row, numerator, denominator) {
  return count(row[denominator]) > 0 ? Math.min(1, count(row[numerator]) / count(row[denominator])) : null;
}
/** @param {Row} row @returns {number|null} */
function doubleTapRate(row) {
  const totals = row.slots.slice(0, 10).reduce((/** @type {number[]} */ a, /** @type {Row} */ s) =>
    [a[0] + count(s.doubleTap), a[1] + count(s.recall)], [0, 0]);
  return totals[1] > 0 ? Math.min(1, totals[0] / totals[1]) : null;
}
/** @param {Row} row @param {number} start @returns {Row|null} */
function fullPhase(row, start) {
  const end = start === 0 ? 120 : start === 120 ? 300 : 600;
  if (count(row.activeSeconds) < end) return null;
  // A short game has no evidence about phases it never reached. Require the
  // complete interval on both sides before comparing its slot distribution.
  return (Array.isArray(row.phases) ? row.phases : []).slice(0, 3)
    .find((/** @type {Row} */ p) => p?.startSec === start && p?.endSec === end) || null;
}

/** @param {number[]|null} values @param {number} size @returns {number[]} */
function observedPhase(values, size) {
  // A completely observed phase with no such activity is evidence of absence.
  // This sentinel is used only after fullPhase confirms observation coverage.
  return values ? [...values, 0] : [...Array(size).fill(0), 1];
}

/** @param {Row[]} left @param {Row[]} right @returns {Dimension[]} */
function advancedControlDimensions(left, right) {
  const a = subset(left, "rich", r => r.version >= 2);
  const b = right.filter((r) => r.version >= 2);
  const dims = [vectorDimension(a, b, (r) => r.slots.every((/** @type {Row} */ s) => typeof s.stealSet === "number" && typeof s.stealAdd === "number" && typeof s.clear === "number")
    ? slotVector(r, ["set", "add", "stealSet", "stealAdd", "clear"]) : null,
    "group_updates", "Set, add, steal and clear by slot", 0.13),
  vectorDimension(a, b, (r) => histogram(r.recallIntervals), "recall_intervals", "Time between group recalls", 0.12),
  scalarDimension(a, b, stealShare, "steal_share", "Assignments using steal", 0.06, "ratio", 0.15)];
  for (const start of [0, 120, 300]) {
    dims.push(vectorDimension(a, b, (r) => { const p = fullPhase(r, start); return p ? observedPhase(slotVector(p, ["set", "add", "recall", "stealSet", "stealAdd"]), 50) : null; },
      `phase_${start}`, `Group usage at ${start / 60}–${start === 0 ? 2 : start === 120 ? 5 : 10} minutes`, start === 0 ? 0.11 : 0.05));
  }
  // First use is compared only for slots observed on both sides, not absent
  // slots treated as time zero. The slot-distribution dimension covers those.
  const firstUse = [];
  for (let slot = 0; slot < 10; slot += 1) {
    const dimension = scalarDimension(a, b, (r) => {
      const s = r.slots.find((/** @type {Row} */ v) => v.slot === slot);
      return typeof s?.firstUseSec === "number" && s.firstUseSec >= 0 && s.firstUseSec <= 600 ? s.firstUseSec : null;
    }, `first_use_${slot}`, `First use of group ${slot}`, 0.01, "seconds", 30);
    if (dimension.score !== null) firstUse.push(dimension);
  }
  dims.push(...firstUse);
  dims.push(vectorDimension(a, b, (r) => {
    const values = Array(60).fill(0);
    for (const slot of r.slots.slice(0, 10)) {
      if (!slotId(slot.slot) || !Array.isArray(slot.recallIntervals) || slot.recallIntervals.length !== 6) continue;
      slot.recallIntervals.forEach((/** @type {unknown} */ value, /** @type {number} */ i) => { values[slot.slot * 6 + i] += count(value); });
    }
    return normalize(values);
  }, "slot_recall_intervals", "Recall rhythm for each group", 0.32));
  dims.push(vectorDimension(a, b, followupVector, "group_commands", "Commands and queue use after each group recall", 0.10));
  dims.push(abilityDimension(a, b, true));
  return dims;
}
/** @param {Row} row @returns {number|null} */
function stealShare(row) {
  let steals = 0;
  let assignments = 0;
  for (const slot of row.slots) {
    if (typeof slot.stealSet !== "number" || typeof slot.stealAdd !== "number") return null;
    steals += count(slot.stealSet) + count(slot.stealAdd);
    assignments += count(slot.set) + count(slot.add);
  }
  return assignments >= 3 ? Math.min(1, steals / assignments) : null;
}
/** @param {Row} row @returns {number[]|null} */
function followupVector(row) {
  const out = Array(30).fill(0);
  for (const s of (Array.isArray(row.commandFollowup) ? row.commandFollowup : []).slice(0, 10)) {
    if (!slotId(s?.slot)) continue;
    out[s.slot * 3] += count(s.commands);
    out[s.slot * 3 + 1] += count(s.queued);
    out[s.slot * 3 + 2] += count(s.rapidRepeat);
  }
  return normalize(out);
}
/** @param {Row} row @param {boolean} bySlot @returns {Map<string,number>} */
function abilities(row, bySlot) {
  const out = new Map();
  /** @param {unknown} list @param {string} prefix @param {number} limit */
  const add = (list, prefix, limit) => {
    for (const item of (Array.isArray(list) ? list : []).slice(0, limit)) {
      if (typeof item?.name !== "string" || !item.name.trim() || item.name.length > 64 || !count(item.count)) continue;
      const key = prefix + item.name;
      out.set(key, (out.get(key) || 0) + count(item.count));
    }
  };
  if (bySlot) {
    for (const s of (Array.isArray(row.commandFollowup) ? row.commandFollowup : []).slice(0, 10)) {
      if (slotId(s?.slot)) add(s.abilities, `${s.slot}:`, 6);
    }
  } else add(row.abilityUsage, "", 12);
  return out;
}
/** Build one sparse, equally weighted distribution per side. Replay
 * counters are bounded integers. Add each token in replay order, then
 * compare in target first-seen order as in the dense union of both sets.
 * Candidate-only tokens contribute zero overlap.
 * @param {Row[]} left @param {Row[]} right
 * @param {(r:Row)=>Map<string,number>|null} feature
 * @param {string} key @param {string} label @param {number} weight @returns {Dimension} */
function tokenDimension(left, right, feature, key, label, weight) {
  /** @param {Row[]} rows */
  function summarize(rows) {
    /** @type {Map<string,number>} */
    const mass = new Map();
    let samples = 0;
    for (const row of rows) {
      const values = feature(row);
      if (!values) continue;
      let total = 0;
      for (const value of values.values()) total += count(value);
      if (!total) continue;
      samples++;
      for (const [token, value] of values) mass.set(token, (mass.get(token) || 0) + count(value) / total);
    }
    return { samples, mass };
  }
  const a = measure(left, key, () => summarize(left));
  const b = summarize(right);
  let score = 0;
  if (a.samples && b.samples) {
    for (const [token, mass] of a.mass) score += Math.min(mass / a.samples, (b.mass.get(token) || 0) / b.samples);
  }
  return { key, label, weight, targetSamples: a.samples, candidateSamples: b.samples,
    score: a.samples && b.samples ? round(score) : null };
}
/** @param {Row[]} left @param {Row[]} right @param {boolean} bySlot @returns {Dimension} */
function abilityDimension(left, right, bySlot) {
  return tokenDimension(left, right, r => abilities(r, bySlot),
    bySlot ? "group_abilities" : "abilities", bySlot ? "Ability use after each group recall" : "Command ability mix", bySlot ? 0.10 : 0.08);
}

/** @param {Row[]} rows @param {number} slot @returns {string[]} */
function primaryGroupAbilities(rows, slot) {
  const totals = new Map();
  for (const row of rows) {
    if (row.version < 2 || !Array.isArray(row.commandFollowup)) continue;
    const matching = row.commandFollowup.find((/** @type {Row} */ s) => s.slot === slot)?.abilities;
    if (!Array.isArray(matching)) continue;
    const total = matching.reduce((n, item) => n + count(item.count), 0);
    for (const item of matching) {
      if (!count(item.count) || typeof item.name !== "string") continue;
      totals.set(item.name, (totals.get(item.name) || 0) + item.count / total);
    }
  }
  return [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 2).map(([name]) => name);
}
/** @param {Row[]} rows @param {(row:Row)=>number[]|null} feature @returns {number|null} */
function consistency(rows, feature) {
  const vectors = rows.map(feature).filter((r) => r !== null).slice(0, 8);
  if (vectors.length < 2) return null;
  const scores = [];
  for (let i = 0; i < vectors.length; i += 1) {
    for (let j = i + 1; j < vectors.length; j += 1) scores.push(overlap(vectors[i], vectors[j]));
  }
  return round(mean(scores));
}
/** @param {Dimension[]} dimensions @param {number} targetCount @param {number} candidateCount @returns {number|null} */
function weightedScore(dimensions, targetCount, candidateCount) {
  const usable = dimensions.filter((d) => d.score !== null);
  const weight = (/** @type {Dimension} */ d) => d.weight
    * Math.sqrt(Math.min(d.targetSamples / targetCount, d.candidateSamples / candidateCount));
  const total = usable.reduce((sum, d) => sum + weight(d), 0);
  return total > 0 ? round(usable.reduce((sum, d) => sum + (d.score || 0) * weight(d), 0) / total) : null;
}
/** @param {Row[]} target @param {Row[]} candidate @param {Dimension[]} dimensions
 * @param {(row:Row)=>number[]|null} stabilityFeature @param {number} eventThreshold @returns {Row|null} */
function finishComponent(target, candidate, dimensions, stabilityFeature, eventThreshold) {
  const score = weightedScore(dimensions, target.length, candidate.length);
  if (score === null) return null;
  const targetConsistency = measure(target, "consistency", () => consistency(target, stabilityFeature));
  const candidateConsistency = consistency(candidate, stabilityFeature);
  const stability = Math.min(targetConsistency ?? 1, candidateConsistency ?? 1);
  const eventQuality = Math.min(
    mean(target.map((r) => Math.min(1, count(r.events) / eventThreshold) * Math.min(1, count(r.activeSeconds) / 120))),
    mean(candidate.map((r) => Math.min(1, count(r.events) / eventThreshold) * Math.min(1, count(r.activeSeconds) / 120))));
  const measuredWeight = dimensions.filter((d) => d.score !== null).reduce((sum, d) => sum
    + d.weight * Math.sqrt(Math.min(d.targetSamples / target.length, d.candidateSamples / candidate.length)), 0);
  const quality = eventQuality * (0.5 + 0.5 * Math.min(1, measuredWeight)) * (0.5 + 0.5 * stability);
  return { score, targetSamples: target.length, candidateSamples: candidate.length,
    reliability: round(quality), targetEvents: target.reduce((n, r) => n + count(r.events), 0),
    candidateEvents: candidate.reduce((n, r) => n + count(r.events), 0),
    consistency: { target: targetConsistency, candidate: candidateConsistency },
    dimensions: dimensions.map(({ weight: _weight, ...d }) => d),
    highlights: dimensions.filter((d) => d.score !== null && d.score >= 0.85).slice(0, 4).map((d) => `Similar ${d.label.toLowerCase()}`) };
}

/** @param {Row[]} targetGames @param {Row[]} candidateGames
 * @param {ReturnType<typeof prepareBehavior>} [prepared] @returns {Row|null} */
function controlGroupComponent(targetGames, candidateGames, prepared = observations) {
  [targetGames, candidateGames] = compatibleBehaviorGames(targetGames, candidateGames);
  const a = prepared(targetGames, "controlGroups"); const b = observations(candidateGames, "controlGroups");
  if (!a.length || !b.length) return null;
  // v1 used unbounded transitions and looser double-tap semantics. Prefer
  // compatible v2/v3 observations after excluding legacy steal transactions.
  const richRhythm = a.some((r) => r.version >= 2) && b.some((r) => r.version >= 2);
  const rhythmA = subset(a, richRhythm ? "rich" : "legacy", r => richRhythm ? r.version >= 2 : r.version === 1);
  const rhythmB = b.filter((r) => richRhythm ? r.version >= 2 : r.version === 1);
  const dimensions = [
    vectorDimension(a, b, (r) => slotVector(r, ["recall"]), "recall_slots", "Preferred recall slots", 0.14),
    vectorDimension(a, b, (r) => slotVector(r, ["set", "add", "recall"]), "slot_actions", "Set, add and recall by slot", 0.10),
    vectorDimension(rhythmA, rhythmB, transitionVector, "transitions", "Switching between groups", 0.12),
    scalarDimension(rhythmA, rhythmB, doubleTapRate, "double_tap", "Consecutive same-group recall rate", 0.04, "ratio", 0.045),
    scalarDimension(a, b, (r) => Math.max(0, count(r.events) - (r.version >= 2 ? r.slots.reduce((/** @type {number} */ sum, /** @type {Row} */ s) => sum + count(s.clear), 0) : 0))
      * 60 / Math.max(1, count(r.activeSeconds)), "event_rate", "Control-group actions per minute", 0.04, "per_minute"),
    ...advancedControlDimensions(a, b),
    ...membershipDimensions(a, b),
  ];
  const result = finishComponent(a, b, dimensions, (r) => slotVector(r, ["set", "add", "recall", "stealSet", "stealAdd"]), 80);
  if (!result) return null;
  const recall = (/** @type {Row[]} */ rows) => averageFeature(rows, r => slotVector(r, ["recall"]), "recall_slots").vector;
  const av = recall(a); const bv = recall(b);
  const top = (/** @type {number[]} */ values) => values.map((v, i) => ({ v, i })).filter((r) => r.v > 0).sort((x, y) => y.v - x.v).slice(0, 3).map((r) => r.i);
  const slotHabits = Array.from({ length: 10 }, (_, slot) => {
    const used = (/** @type {Row} */ r) => r.slots.some((/** @type {Row} */ s) =>
      s.slot === slot && count(s.set) + count(s.add) + count(s.recall) > 0);
    return {
      slot, targetGames: measure(a, "usage:" + slot, () => a.filter(used).length), candidateGames: b.filter(used).length,
      targetRecallShare: av.length ? round(av[slot]) : null,
      candidateRecallShare: bv.length ? round(bv[slot]) : null,
      targetAbilities: measure(a, "abilities:" + slot, () => primaryGroupAbilities(a, slot)).slice(),
      candidateAbilities: primaryGroupAbilities(b, slot),
    };
  });
  const commandHighlights = [...new Set([...top(av), ...top(bv)])].slice(0, 3).flatMap((slot) => {
    const { targetAbilities, candidateAbilities } = slotHabits[slot];
    if (!targetAbilities.length || !candidateAbilities.length) return [];
    return [`Group ${slot} commands after recall: target ${targetAbilities.join(", ")}; candidate ${candidateAbilities.join(", ")}`];
  });
  return { ...result, highlights: [...commandHighlights, ...result.highlights].slice(0, 6),
    ...membershipDetails(a, b),
    layoutHabits: layoutDetails(a.filter(usableMembership), b.filter(usableMembership)),
    slotHabits: slotHabits.filter((s) => s.targetGames || s.candidateGames),
    matchedSlots: top(av).filter((slot) => top(bv).includes(slot)),
    advancedSamples: { target: a.filter(hasAdvancedControls).length, candidate: b.filter(hasAdvancedControls).length } };
}

/** @param {Row} row @returns {boolean} */
function hasAdvancedControls(row) {
  return row.version >= 2 && Array.isArray(row.phases) && row.phases.length > 0
    && Array.isArray(row.recallIntervals);
}

/** @param {Row} row @returns {number[]|null} */
function actionMix(row) { return normalize([count(row.commands), count(row.selectionChanges), count(row.cameraMoves)]); }

/** @param {Row} row @returns {boolean} */
function hasMembership(row) {
  return row.version === 3 && count(row.membershipCoverage?.decodedAssignments) > 0 && Array.isArray(row.unitAssignments);
}
/** @param {Row} row @returns {boolean} */
function usableMembership(row) {
  return hasMembership(row) && row.membershipCoverage.assignments > 0
    && row.membershipCoverage.decodedAssignments / row.membershipCoverage.assignments >= 0.8;
}
/** @param {Row} row @param {boolean} shared @returns {Map<string,number>|null} */
function membershipVector(row, shared) {
  if (!usableMembership(row)) return null;
  const out = new Map();
  const source = shared ? (row.sharedAssignments || []) : row.unitAssignments;
  if (!Array.isArray(source)) return null;
  for (const entry of source.slice(0, shared ? 45 : 10)) {
    const slots = shared ? entry.slots?.join(",") : String(entry.slot);
    if (!slots) continue;
    for (const unit of (entry.unitTypes || []).slice(0, shared ? 6 : 8)) {
      if (typeof unit.name !== "string" || !count(unit.count)) continue;
      out.set(`${slots}|${unit.name}`, count(unit.count));
    }
  }
  if (shared && !out.size) {
    // Zero overlap is meaningful only after sufficiently complete decoding.
    const coverage = row.membershipCoverage;
    if (coverage.assignments < 2 || coverage.selectionErrors || coverage.decodedAssignments !== coverage.assignments) return null;
    out.set("no_shared_units", 1);
  }
  return out.size ? out : null;
}
/** @param {Row[]} left @param {Row[]} right @param {boolean} shared @returns {Dimension} */
function membershipDistribution(left, right, shared) {
  return tokenDimension(left, right, r => membershipVector(r, shared),
    shared ? "shared_unit_groups" : "assigned_unit_groups", shared ? "Same units assigned to multiple groups" : "Unit and building types assigned to each group", shared ? 0.065 : 0.16);
}
/** @param {Row} step @returns {string} */
function setupToken(step) {
  return `${step.slot}:${step.action}:${(step.units || []).map((/** @type {Row} */ unit) => unit.name).sort().join(",")}`;
}
/** @param {Row[]} rows */
function openingSteps(rows) {
  return rows.filter(r => usableMembership(r) && r.openingSequence?.length > 0).slice(0, 4)
    .map(r => /** @type {Row[]} */ (r.openingSequence).slice(0, 24).map(step => ({
      key: setupToken(step), at: step.atSec, weight: 1 / (1 + step.atSec / 40),
    })));
}
/** @param {ReturnType<typeof openingSteps>[number]} a @param {ReturnType<typeof openingSteps>[number]} b */
function openingSimilarity(a, b) {
  // Weighted sequence alignment using one reusable row. Preserve addition
  // order for the denominator so even borderline timings round identically.
  const scores = Array(b.length + 1).fill(0);
  let total = 0;
  for (const step of a) {
    total += step.weight;
    let diagonal = 0;
    for (let j = 0; j < b.length; j++) {
      const prior = scores[j + 1];
      const match = step.key === b[j].key
        ? Math.min(step.weight, b[j].weight) * Math.exp(-Math.abs(step.at - b[j].at) / 5) : 0;
      scores[j + 1] = Math.max(prior, scores[j], diagonal + match);
      diagonal = prior;
    }
  }
  for (const step of b) total += step.weight;
  return total ? 2 * scores[b.length] / total : 0;
}
/** @param {Row[]} left @param {Row[]} right @returns {Dimension[]} */
function membershipDimensions(left, right) {
  const openingA = measure(left, "opening", () => openingSteps(left));
  const openingB = openingSteps(right);
  return [membershipDistribution(left, right, false), membershipDistribution(left, right, true), {
    key: "opening_group_sequence", label: "Opening group setup order and timing", weight: 0.25,
    targetSamples: openingA.length, candidateSamples: openingB.length,
    score: openingA.length && openingB.length ? round(mean(openingA.flatMap((x) => openingB.map((y) => openingSimilarity(x, y))))) : null,
  }];
}
/** @param {Row[]} rows @returns {Map<string,{unitType:string,slots:number[],games:number,times:number[]}>} */
function summarizeMembership(rows) {
  const out = new Map();
  for (const row of rows.filter(hasMembership)) {
    for (const shared of [false, true]) {
      const source = shared ? row.sharedAssignments : row.unitAssignments;
      for (const entry of (source || []).slice(0, shared ? 45 : 10)) {
        const slots = shared ? entry.slots : [entry.slot];
        for (const unit of entry.unitTypes || []) {
          const key = `${slots.join(",")}|${unit.name}`;
          const existing = out.get(key) || { unitType: unit.name, slots, games: 0, times: [] };
          existing.games += 1;
          // Shared firstAtSec describes the pair's first overlap. Do not
          // attribute that time to a type that may have appeared later.
          const time = shared ? (entry.unitTypes.length === 1 ? entry.firstAtSec : null)
            : entry.firstAssignment?.units?.some((/** @type {Row} */ u) => u.name === unit.name) ? entry.firstAssignment.atSec : null;
          if (typeof time === "number") existing.times.push(time);
          out.set(key, existing);
        }
      }
    }
  }
  return out;
}
/** @param {Row[]} left @param {Row[]} right @returns {Row} */
function membershipDetails(left, right) {
  const a = measure(left, "membership", () => summarizeMembership(left)); const b = summarizeMembership(right);
  const keys = [...new Set([...a.keys(), ...b.keys()])];
  const habits = keys.map((key) => {
    const av = a.get(key); const bv = b.get(key); const row = av || bv;
    return { unitType: row?.unitType, slots: row?.slots, targetGames: av?.games || 0, candidateGames: bv?.games || 0,
      ...(av?.times.length ? { targetFirstSec: round(median(av.times)) } : {}),
      ...(bv?.times.length ? { candidateFirstSec: round(median(bv.times)) } : {}) };
  }).sort((a, b) => (b.slots?.length || 0) - (a.slots?.length || 0)
    || Math.min(b.targetGames, b.candidateGames) - Math.min(a.targetGames, a.candidateGames)
    || b.targetGames + b.candidateGames - a.targetGames - a.candidateGames
    || String(a.unitType).localeCompare(String(b.unitType)));
  return { membershipSamples: { target: left.filter(hasMembership).length, candidate: right.filter(hasMembership).length },
    membershipHabits: habits.slice(0, 24), openingExamples: {
      target: left.find((r) => hasMembership(r) && r.openingSequence?.length)?.openingSequence.slice(0, 12) || [],
      candidate: right.find((r) => hasMembership(r) && r.openingSequence?.length)?.openingSequence.slice(0, 12) || [],
    } };
}
/** @param {Row[]} left @param {Row[]} right @returns {Dimension[]} */
function cameraDimensions(left, right) {
  const a = subset(left, "camera", r => !!r.camera); const b = right.filter((r) => r.camera);
  const dimensions = [vectorDimension(a, b, (r) => {
    const values = Array(9).fill(0);
    for (const slot of r.camera.slots) values[slot.slot] += count(slot.saves);
    if (!count(r.camera.saves)) values[8] = 1;
    return normalize(values);
  }, "camera_saved_slots", "Saved camera bookmark slots", 0.15),
  vectorDimension(a, b, (r) => {
    if (!r.camera.saveOrder?.length) return null;
    const values = Array(64).fill(0);
    r.camera.saveOrder.forEach((/** @type {number} */ slot, /** @type {number} */ index) => { values[index * 8 + slot] = 1; });
    return normalize(values);
  }, "camera_save_order", "Camera bookmark setup order", 0.075),
  scalarDimension(a, b, (r) => r.camera.saves ? rate(r.camera.returns, r.camera.activeSeconds) : null,
    "bookmark_rate", "Returns to saved positions per minute", 0.055, "per_minute"),
  vectorDimension(a, b, (r) => histogram(r.camera.returnIntervals), "camera_return_intervals", "Rhythm of observed returns to saved positions", 0.045),
  vectorDimension(a, b, (r) => {
    const values = Array(48).fill(0);
    for (const slot of r.camera.slots) {
      if (!Array.isArray(slot.returnIntervals)) continue;
      slot.returnIntervals.forEach((/** @type {unknown} */ value, /** @type {number} */ i) => { values[slot.slot * 6 + i] += count(value); });
    }
    return normalize(values);
  }, "camera_slot_return_intervals", "Observed return rhythm for each camera bookmark", 0.08),
  vectorDimension(a, b, (r) => {
    const values = Array(64).fill(0);
    for (const t of r.camera.transitions || []) values[t.from * 8 + t.to] += count(t.count);
    return normalize(values);
  }, "camera_return_transitions", "Observed switching between saved positions", 0.02)];
  for (let slot = 0; slot < 8; slot += 1) {
    dimensions.push(scalarDimension(a, b, (r) => r.camera.slots.find((/** @type {Row} */ s) => s.slot === slot)?.firstSaveSec ?? null,
      `camera_first_save_${slot}`, `First save of camera bookmark ${slot}`, 0.005, "seconds", 15));
  }
  return dimensions;
}

/** @param {unknown} total @param {unknown} seconds @returns {number|null} */
function rate(total, seconds) {
  if (typeof total !== "number" || !Number.isFinite(total) || total < 0 || !count(seconds)) return null;
  return total * 60 / count(seconds);
}

/** @param {Row[]} a @param {Row[]} b @returns {Dimension[]} */
function paceDimensions(a, b) {
  // A reported whole-game APM, an event estimate, and the bounded logical
  // action window have different clocks and counting rules. Never substitute
  // one for another or use game.apm (which belongs to the uploader).
  const sources = ["sc2", "events"];
  const has = (/** @type {Row[]} */ rows, /** @type {string} */ source) =>
    rows.some((r) => r.version === 3 && r.pace?.source === source);
  const common = sources.find((source) => has(a, source) && has(b, source));
  const source = common || sources.find((s) => has(a, s)) || sources.find((s) => has(b, s));
  const compatible = (/** @type {Row} */ r) => r.version === 3 && !!source && r.pace?.source === source;
  const left = subset(a, "pace:" + source, compatible); const right = b.filter(compatible);
  const measured = (/** @type {unknown} */ v) => typeof v === "number" && v >= 0 && v <= 5000 ? v : null;
  const sourceLabel = source === "events" ? "event estimate" : "SC2 replay";
  return [
    scalarDimension(left, right, (r) => measured(r.pace.apm), "apm", `Whole-game APM (${sourceLabel})`, 0.10, "per_minute"),
    scalarDimension(left, right, (r) => measured(r.pace.spm), "spm", "Whole-game selections per minute", 0.085, "per_minute"),
    scalarDimension(a, b, (r) => rate(r.events - r.cameraMoves, r.activeSeconds),
      "input_rate", "Observed actions per minute excluding camera", 0.07, "per_minute"),
    scalarDimension(a, b, (r) => rate(r.selectionChanges, r.activeSeconds),
      "selection_rate", "Active selection changes per minute", 0.06, "per_minute"),
    scalarDimension(a, b, (r) => rate(r.targetCommands?.point + r.targetCommands?.unit, r.activeSeconds),
      "target_command_rate", "Point and unit orders per minute without updates", 0.04, "per_minute"),
  ];
}

/** @param {Row[]} a @param {Row[]} b @returns {Dimension[]} */
function sequenceDimensions(a, b) {
  // The five input classes are recall, assignment, selection, target and
  // other order. Keep the joint distribution so two players with the same
  // APM and the same action mix can have very different transition patterns.
  const distribution = (/** @type {Row} */ row, /** @type {string} */ key, /** @type {number} */ bins) => {
    const values = row[key];
    if (row.version !== 3 || !Array.isArray(values) || values.length !== bins) return null;
    return values.reduce((n, v) => n + count(v), 0) >= 40 ? normalize(values) : null;
  };
  return [
    vectorDimension(a, b, (r) => distribution(r, "flow", 25), "flow",
      "Sequence of groups, selections and orders", 0.24),
    vectorDimension(a, b, (r) => distribution(r, "rapidIntervals", 12), "rapid_intervals",
      "Timing of rapid actions", 0.21),
  ];
}

/** @param {Row[]} a @param {Row[]} b @returns {Dimension[]} */
function targetingDimensions(a, b) {
  const rich = (/** @type {Row} */ r) => r.version === 3 && r.targeting;
  const left = subset(a, "targeting", rich); const right = b.filter(rich);
  const targets = (/** @type {Row} */ r) => r.targeting.point + r.targeting.unit;
  // A handful of rapid pairs or camera changes cannot characterize cadence.
  const rhythm = (/** @type {unknown} */ values) =>
    Array.isArray(values) && values.reduce((n, v) => n + count(v), 0) >= 10 ? histogram(values) : null;
  return [
    scalarDimension(left, right, (r) => rate(targets(r), r.activeSeconds), "target_rate",
      "Point and unit orders including updates per minute", 0.07, "per_minute"),
    scalarDimension(left, right, (r) => targets(r) >= 10 ? r.targeting.updates / targets(r) : null,
      "target_updates", "Target update share", 0.05, "ratio", 0.16),
    vectorDimension(left, right, (r) => rhythm(r.targeting.intervals),
      "target_intervals", "Time between targeted orders and updates", 0.10),
    vectorDimension(left, right, (r) => rhythm(r.targeting.burstDistances),
      "burst_distances", "Distance between rapid targets", 0.12),
    scalarDimension(a, b, (r) => rate(r.camera?.screenJumps, r.camera?.activeSeconds),
      "screen_rate", "Large camera jumps per minute", 0.09, "per_minute"),
    vectorDimension(a, b, (r) => rhythm(r.camera?.screenIntervals),
      "screen_intervals", "Time between large camera jumps", 0.08),
  ];
}

/** @param {Row} row @param {number} start @returns {number|null} */
function phaseInputRate(row, start) {
  const phase = fullPhase(row, start);
  if (!phase) return null;
  return rate(phase.commands + phase.selectionChanges + phase.controlGroups, phase.endSec - phase.startSec);
}
/** @param {Row[]} left @param {Row[]} right @returns {Row} */
function cameraDetails(left, right) {
  const a = left.filter((r) => r.camera); const b = right.filter((r) => r.camera);
  const slots = [];
  for (let slot = 0; slot < 8; slot += 1) {
    const av = a.flatMap((r) => r.camera.slots.filter((/** @type {Row} */ s) => s.slot === slot));
    const bv = b.flatMap((r) => r.camera.slots.filter((/** @type {Row} */ s) => s.slot === slot));
    if (!av.length && !bv.length) continue;
    slots.push({ slot, targetGames: av.length, candidateGames: bv.length,
      ...(a.length ? { targetSavesPerGame: round(av.reduce((n, s) => n + s.saves, 0) / a.length), targetReturnsPerGame: round(av.reduce((n, s) => n + s.returns, 0) / a.length) } : {}),
      ...(b.length ? { candidateSavesPerGame: round(bv.reduce((n, s) => n + s.saves, 0) / b.length), candidateReturnsPerGame: round(bv.reduce((n, s) => n + s.returns, 0) / b.length) } : {}),
      ...(av.length ? { targetFirstSaveSec: round(median(av.map((s) => s.firstSaveSec))) } : {}),
      ...(bv.length ? { candidateFirstSaveSec: round(median(bv.map((s) => s.firstSaveSec))) } : {}),
    });
  }
  return { targetSamples: a.length, candidateSamples: b.length, slots, returnAttribution: "position_only" };
}
/** @param {Row[]} targetGames @param {Row[]} candidateGames
 * @param {ReturnType<typeof prepareBehavior>} [prepared] @returns {Row|null} */
function actionComponent(targetGames, candidateGames, prepared = observations) {
  [targetGames, candidateGames] = compatibleBehaviorGames(targetGames, candidateGames);
  const a = prepared(targetGames, "actions"); const b = observations(candidateGames, "actions");
  if (!a.length || !b.length) return null;
  const dimensions = [
    vectorDimension(a, b, actionMix, "action_mix", "Commands, selection changes and camera events", 0.075),
    vectorDimension(a, b, (r) => histogram(r.actionIntervals), "action_intervals", "Time between commands and group actions", 0.22),
    vectorDimension(a, b, (r) => histogram(r.cameraIntervals), "camera_intervals", "Time between camera events", 0.10),
    vectorDimension(a, b, (r) => normalize(["none", "point", "unit", "data"].map((key) => count(r.targetCommands?.[key]))), "command_targets", "Command target types", 0.04),
    scalarDimension(a, b, (r) => fraction(r, "queuedCommands", "commands"), "queued_commands", "Queued command share", 0.07, "ratio", 0.055),
    scalarDimension(a, b, (r) => fraction(r, "repeatCommands", "commands"), "repeated_commands", "Repeated command share", 0.07, "ratio", 0.2),
    scalarDimension(a, b, (r) => typeof r.commands === "number" ? count(r.commands) * 60 / Math.max(1, count(r.activeSeconds)) : null, "command_rate", "Command events per minute", 0.08, "per_minute"),
    abilityDimension(a, b, false),
    ...cameraDimensions(a, b),
    ...paceDimensions(a, b),
    ...targetingDimensions(a, b),
    ...sequenceDimensions(a, b),
  ];
  for (const start of [0, 120, 300]) {
    dimensions.push(scalarDimension(a, b, (r) => phaseInputRate(r, start),
      `input_phase_${start}`, `Observed actions per minute at ${start / 60}–${start === 0 ? 2 : start === 120 ? 5 : 10} minutes`,
      start === 0 ? 0.09 : 0.035, "per_minute"));
    dimensions.push(vectorDimension(a, b, (r) => { const p = fullPhase(r, start); return p ? observedPhase(actionMix(p), 3) : null; },
      `action_phase_${start}`, `Action mix at ${start / 60}–${start === 0 ? 2 : start === 120 ? 5 : 10} minutes`, 0.04));
  }
  const result = finishComponent(a, b, dimensions, actionMix, 200);
  return result ? { ...result, cameraHabits: cameraDetails(a, b) } : null;
}

module.exports = { prepareBehavior, controlGroupComponent, actionComponent, validControlGroups, validActions, validCamera,
  hasIncompatibleLegacySteals };
