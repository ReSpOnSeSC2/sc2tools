"use strict";

// Gameplay only. This module never sees account IDs, names, replay dates,
// opponents, MMR, win/loss or links between accounts.
const { observedTimes, layoutRows } = require("./opponentGroupLayout");
const { BLOCKS, screenVector } = require("./opponentFingerprintScreen");
const { newRhythm, recordRhythm, finishRhythm } = require("./opponentRhythm");
const { newOpening, recordOpening } = require("./opponentShortOpening");
const { newAssignmentTiming, recordAssignmentTiming } = require("./opponentAssignmentTiming");
const { newStyle, recordStyle } = require("./opponentOpeningStyle");
const { newRoutines, recordRoutines, finishRoutines, routineReport } = require("./opponentRoutines");

/** @typedef {Record<string,any>} Row */
/** @typedef {Map<string, Map<number,{games:number,times:number[],timed?:number}>>} Layout */
/** @typedef {Map<string,{players:number,slots:number[]}>} Population */
/** @typedef {Map<string,number>} Histogram */
/** @typedef {ReturnType<typeof newFingerprint>} Fingerprint */
const SIZE = BLOCKS.reduce((n, [size]) => n + size, 0);
const ASSIGN = new Set(["set", "add", "stealSet", "stealAdd"]);
const typed = () => /** @type {Histogram} */ (new Map());
const PACE_SOURCES = /** @type {const} */ (["sc2", "events"]);
const APM_GAP_LIMIT = 200;

function newPace() {
  return { sc2: /** @type {number[]} */ ([]), events: /** @type {number[]} */ ([]) };
}

/** Keep comparable measurements separate from ordinary similarity. Do
 * not use a short opener, an uploader's rating or a missing APM as zero.
 * @param {ReturnType<typeof newPace>} samples @param {Row|undefined} signature */
function recordPace(samples, signature) {
  const actions = signature?.actions;
  if (signature?.version !== 3 || !(actions?.activeSeconds >= 120)) return;
  const { source, apm } = actions.pace || {};
  if (!Number.isFinite(apm) || apm <= 0 || apm > 5000) return;
  if (source === "sc2") samples.sc2.push(apm);
  if (source === "events") samples.events.push(apm);
}

/** @param {ReturnType<typeof newPace>} samples */
function finishPace(samples) {
  for (const key of PACE_SOURCES) if (samples[key].length > 1) samples[key] = [median(samples[key])];
}

/** Local histories have already been filtered and deduplicated.
 * @param {Row[]} games */
function paceForGames(games) {
  const paceSamples = newPace();
  for (const game of games) recordPace(paceSamples, game.opponent?.playSignature);
  finishPace(paceSamples);
  return { paceSamples };
}

/** Exclude only when every source shared by both profiles disagrees.
 * @param {ReturnType<typeof paceForGames>} a @param {ReturnType<typeof paceForGames>} b */
function incompatiblePace(a, b) {
  let compared = false;
  for (const source of PACE_SOURCES) {
    const left = a.paceSamples[source][0], right = b.paceSamples[source][0];
    if (left == null || right == null) continue;
    if (Math.abs(left - right) < APM_GAP_LIMIT) return false;
    compared = true;
  }
  return compared;
}

function newFingerprint() {
  return {
    ...newOpening(), routines: newRoutines(), assignmentTiming: newAssignmentTiming(),
    presets: { custom: 0, default: 0, gridLeft: 0, usDefault: 0 },
    paceSamples: newPace(), style: newStyle(),
    games: 0, measured: 0, timelines: 0, truncated: 0, rhythm: newRhythm(),
    layout: /** @type {Layout} */ (new Map()),
    setup: typed(), order: typed(), swaps: typed(), saves: typed(), first: typed(),
    vector: new Float32Array(SIZE), counts: new Uint32Array(BLOCKS.length),
    rates: /** @type {Map<string,number[]>} */ (new Map()),
  };
}

/** Normalize per replay. Repeated adds to the same slot must never supply
 * hundreds of independent votes for the same habit.
 * @param {Histogram} bins @param {string[]} keys @param {boolean} [early] */
function record(bins, keys, early = false) {
  if (!keys.length) return;
  const weight = (/** @type {number} */ i) => early ? 1 / Math.sqrt(i + 1) : 1;
  const sum = keys.reduce((n, _, i) => n + weight(i), 0);
  keys.forEach((key, i) => bins.set(key, (bins.get(key) || 0) + weight(i) / sum));
}

/** @param {Row} signature @param {Fingerprint} profile @param {Row|null} timeline */
function assignments(signature, profile, timeline) {
  const groups = signature.controlGroups;
  const coverage = groups?.membershipCoverage;
  const known = signature.version === 3 && coverage?.assignments > 0
    && coverage.decodedAssignments / coverage.assignments >= 0.8;
  /** @type {Map<number,Map<string,number|undefined>>} */
  const slots = new Map();
  if (known) {
    for (const entry of groups.unitAssignments || []) {
      const times = observedTimes(groups, entry);
      /** @type {Map<string,number|undefined>} */
      const items = new Map(times);
      for (const unit of entry.unitTypes) if (!times.has(unit.name)) items.set(unit.name, undefined);
      slots.set(entry.slot, items);
    }
    const opening = (groups.openingSequence || []).filter((/** @type {Row} */ s) => ASSIGN.has(s.action));
    const keys = opening.map((/** @type {Row} */ s) =>
      s.slot + ":" + s.units.map((/** @type {Row} */ u) => u.name).sort().join(","));
    record(profile.setup, keys.map((/** @type {string} */ key, /** @type {number} */ i) => i + "/" + key), true);
    record(profile.order, keys.slice(1).map((/** @type {string} */ key, /** @type {number} */ i) => keys[i] + ">" + key), true);
    const first = (groups.unitAssignments || []).filter((/** @type {Row} */ s) => s.firstAssignment)
      .sort((/** @type {Row} */ a, /** @type {Row} */ b) => a.firstAssignment.atSec - b.firstAssignment.atSec);
    record(profile.first, first.map((/** @type {Row} */ s, /** @type {number} */ i) =>
      [i, s.slot, s.firstAssignment.action].join("/")), true);
  }
  if (timeline) {
    profile.timelines++;
    if (timeline.truncated) profile.truncated++;
    appendChanges(slots, timeline, profile);
  }
  if (!slots.size) return;
  profile.measured++;
  for (const [slot, types] of slots) {
    for (const [name, at] of types) {
      const layout = profile.layout.get(name) || new Map();
      const entry = layout.get(slot) || { games: 0, times: [] };
      entry.games++;
      if (at !== undefined) entry.times.push(at);
      layout.set(slot, entry);
      profile.layout.set(name, layout);
    }
  }
}

/** @param {Map<number,Map<string,number|undefined>>} slots @param {Row} timeline @param {Fingerprint} profile */
function appendChanges(slots, timeline, profile) {
  const previous = new Map();
  const transitions = new Set();
  for (const { slot, atSec, types, action } of timeline.changes) {
    if (action === "unknown") { previous.delete(slot); continue; }
    const after = [...types].sort().join(",");
    const before = previous.get(slot);
    if (before && before !== after) transitions.add([slot, before, action, after].join("/"));
    previous.set(slot, after);
    if (!ASSIGN.has(action) || !types.length) continue;
    const seen = slots.get(slot) || new Map();
    for (const name of types) seen.set(name, Math.min(atSec, seen.get(name) ?? Infinity));
    slots.set(slot, seen);
  }
  record(profile.swaps, [...transitions]);
}

/** @param {Fingerprint} p @param {Row} signature @param {number[]} vector
 * @param {Row|null} [timeline] @param {string} [facingRace] */
function recordFingerprint(p, signature, vector, timeline = null, facingRace) {
  p.games++;
  recordOpening(p, p.games, timeline);
  recordRoutines(p.routines, signature, timeline);
  recordAssignmentTiming(p.assignmentTiming, signature, timeline);
  recordPace(p.paceSamples, signature);
  recordStyle(p.style, signature, facingRace);
  /** @type {unknown} */
  const preset = timeline?.hotkeyPreset;
  if (preset === "custom" || preset === "default" || preset === "gridLeft" || preset === "usDefault") {
    p.presets[preset]++;
  }
  recordRhythm(p.rhythm, signature);
  let offset = 0;
  for (let i = 0; i < BLOCKS.length; i++) {
    const width = BLOCKS[i][0];
    if (vector[offset] >= 0) {
      p.counts[i]++;
      for (let j = offset; j < offset + width; j++) p.vector[j] += vector[j];
    }
    offset += width;
  }
  assignments(signature, p, timeline);
  const { camera, actions } = signature;
  /** @param {string} key @param {number} value */
  function measure(key, value) {
    if (!Number.isFinite(value) || value < 0) return;
    const list = p.rates.get(key) || [];
    list.push(value);
    p.rates.set(key, list);
  }
  if (camera?.events > 0) {
    record(p.saves, (camera.saveOrder || []).map((/** @type {number} */ s, /** @type {number} */ i) => i + ":" + s));
    for (const slot of camera.slots || []) measure("save" + slot.slot, slot.firstSaveSec);
    measure("screens", camera.screenJumps * 60 / camera.activeSeconds);
  }
  if (actions?.events > 0) {
    measure("queued", actions.queuedCommands / actions.commands);
    measure("repeat", actions.repeatCommands / actions.commands);
    measure("apm-" + actions.pace?.source, actions.pace?.apm);
    measure("selections", actions.pace?.spm);
    measure("target", (actions.targeting?.point + actions.targeting?.unit) * 60 / actions.activeSeconds);
  }
}

/** @param {number[]} values */
function median(values) {
  values.sort((a, b) => a - b);
  return (values[values.length >> 1] + values[(values.length - 1) >> 1]) / 2;
}

/** Finalize once after streaming all games for a character. Keep just the
 * median and the count for assignment times, even for a long history.
 * @param {Fingerprint} p */
function finishFingerprint(p) {
  finishPace(p.paceSamples);
  finishRoutines(p.routines);
  finishRhythm(p.rhythm);
  let offset = 0;
  for (let i = 0; i < BLOCKS.length; i++) {
    for (let j = 0; j < BLOCKS[i][0]; j++, offset++) {
      p.vector[offset] = p.counts[i] ? p.vector[offset] / p.counts[i] : -1;
    }
  }
  for (const channel of [p.setup, p.order, p.first, p.saves, p.swaps]) {
    const total = [...channel.values()].reduce((s, n) => s + n, 0);
    for (const [key, count] of channel) channel.set(key, count / total);
  }
  for (const [key, values] of p.rates) p.rates.set(key, [median(values)]);
  for (const slots of p.layout.values()) {
    for (const item of slots.values()) {
      item.timed = item.times.length;
      if (item.timed) item.times = [median(item.times)];
    }
  }
  return p;
}

/** @param {Row[]} observations */
function fingerprint(observations) {
  const p = newFingerprint();
  for (const { signature, timeline, facingRace } of observations) {
    const vector = screenVector(signature?.version === 1
      ? { version: 2, controlGroups: { slots: signature.controlGroups?.slots } } : signature);
    if (vector) recordFingerprint(p, signature, vector, timeline, facingRace);
  }
  return finishFingerprint(p);
}

/** One vote per character that assigned this type. A missing Banshee
 * observation is not evidence for or against assigning one to group 7.
 * @param {{layout:Layout}[]} profiles @returns {Population} */
function population(profiles) {
  /** @type {Population} */
  const frequencies = new Map();
  for (const p of profiles) {
    for (const [name, slots] of p.layout) {
      const row = frequencies.get(name) || { players: 0, slots: Array(10).fill(0) };
      row.players++;
      for (const slot of slots.keys()) row.slots[slot]++;
      frequencies.set(name, row);
    }
  }
  return frequencies;
}

/** @param {Fingerprint} a @param {Fingerprint} b @param {Population} freq
 * @param {ReturnType<typeof import("./opponentRoutines").identifyRoutines>} [routines] */
function layoutReport(a, b, freq, routines) {
  const table = layoutRows(a.layout, b.layout, a.measured, b.measured);
  for (const row of table.rows) {
    const occurrence = freq.get(row.unitType);
    for (const slot of row.slots) {
      slot.targetTimedGames = a.layout.get(row.unitType)?.get(slot.slot)?.timed || 0;
      slot.candidateTimedGames = b.layout.get(row.unitType)?.get(slot.slot)?.timed || 0;
      if (occurrence && occurrence.players >= 10) Object.assign(slot,
        { frequency: occurrence.slots[slot.slot] / occurrence.players });
    }
  }
  return { ...table, wholeHistory: true, targetTimelineGames: a.timelines, candidateTimelineGames: b.timelines,
    ...(routines?.length ? { routines: routineReport(a, b, routines) } : {}),
    truncatedTimelines: a.truncated + b.truncated };
}

module.exports = { newFingerprint, recordFingerprint, finishFingerprint, fingerprint, population, layoutReport,
  paceForGames, incompatiblePace, APM_GAP_LIMIT };
