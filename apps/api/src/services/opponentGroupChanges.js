"use strict";

/** @typedef {Record<string, any>} Row */
const OPERATIONS = new Set(["set", "add", "stealSet", "stealAdd", "clear", "removed", "unknown"]);
const HOTKEY_PRESETS = new Set(["custom", "default", "gridLeft", "usDefault"]);

/** The first minute is measured in normalized 22.4 Hz frames. Camera
 * bookmark saves have their own signature and cannot enter this stream.
 * @param {unknown} value */
function validOpening(value) {
  if (!Array.isArray(value) || !value.length || value.length > 80) return false;
  let prior = 0;
  for (const pair of value) {
    if (!Array.isArray(pair) || pair.length !== 2) return false;
    const [frame, code] = pair;
    if (!Number.isInteger(frame) || frame < prior || frame > 1344
      || !Number.isInteger(code) || code < 0 || (code >= 50 && code < 58) || code > 65) return false;
    prior = frame;
  }
  return true;
}

/** @param {unknown} value */
function validCameraPairs(value) {
  if (!Array.isArray(value) || value.length !== 36) return false;
  for (const count of value) if (!Number.isInteger(count) || count < 0 || count > 1_000_000) return false;
  return true;
}

/** First observation of each unit type and exact simultaneous group set.
 * Missing on older archives, empty when no combination was observed.
 * @param {unknown} value @param {number} seconds */
function validSharedGroups(value, seconds) {
  if (!Array.isArray(value) || value.length > 32) return false;
  const seen = new Set();
  let previous = 0;
  for (const group of value) {
    if (typeof group?.type !== "string" || !group.type.trim() || group.type.length > 64
      || !Number.isFinite(group.atSec) || group.atSec < previous || group.atSec > seconds
      || !Array.isArray(group.slots) || group.slots.length < 2 || group.slots.length > 10) return false;
    let last = -1;
    for (const slot of group.slots) {
      if (!Number.isInteger(slot) || slot <= last || slot > 9) return false;
      last = slot;
    }
    const key = JSON.stringify([group.type, group.slots]);
    if (seen.has(key)) return false;
    seen.add(key);
    previous = group.atSec;
  }
  return true;
}

/** Validate the output of the archive decoder before caching it. Keep
 * this contract separate from the existing desktop upload schema.
 * @param {any} layout @param {number} [limit]
 */
function validGroupLayout(layout, limit = 96) {
  if (!Number.isInteger(layout?.activeSeconds) || layout.activeSeconds < 1 || layout.activeSeconds > 86400
      || typeof layout.truncated !== "boolean" || !Array.isArray(layout.changes)
      || !layout.changes.length || layout.changes.length > (limit === 512 ? 512 : 96)
      || (Object.hasOwn(layout, "hotkeyPreset") && !HOTKEY_PRESETS.has(layout.hotkeyPreset))
      || (Object.hasOwn(layout, "sharedGroups") && !validSharedGroups(layout.sharedGroups, layout.activeSeconds))
      || (Object.hasOwn(layout, "opening") && !validOpening(layout.opening))
      || (Object.hasOwn(layout, "cameraPairs") && !validCameraPairs(layout.cameraPairs))) return false;
  let previous = 0;
  for (const step of layout.changes) {
    if (!Number.isInteger(step?.slot) || step.slot < 0 || step.slot > 9
        || !Number.isFinite(step.atSec) || step.atSec < previous || step.atSec > layout.activeSeconds
        || !OPERATIONS.has(step.action) || !Array.isArray(step.types) || step.types.length > 8
        || !step.types.every((/** @type {unknown} */ t) => typeof t === "string" && t.trim() && t.length <= 64)
        || new Set(step.types).size !== step.types.length
        || (["clear", "unknown"].includes(step.action) && step.types.length > 0)) return false;
    previous = step.atSec;
  }
  return true;
}

/** Copy only validated gameplay fields. Only archive and offline audit records
 * retain the preset, shared groups and timing. Empty completion markers never do.
 * @param {Row} layout @param {boolean} [archive] */
function layoutEvidence(layout, archive = false) {
  const full = archive && layout.changes.length > 0;
  return {
    activeSeconds: layout.activeSeconds, truncated: layout.truncated,
    changes: layout.changes.map((/** @type {Row} */ row) =>
      ({ atSec: row.atSec, slot: row.slot, action: row.action, types: [...row.types] })),
    ...(full && Object.hasOwn(layout, "hotkeyPreset") && HOTKEY_PRESETS.has(layout.hotkeyPreset)
      ? { hotkeyPreset: layout.hotkeyPreset } : {}),
    ...(full && Object.hasOwn(layout, "sharedGroups") ? {
      sharedGroups: layout.sharedGroups.map((/** @type {Row} */ group) =>
        ({ type: group.type, slots: [...group.slots], atSec: group.atSec })),
    } : {}),
    ...(full && Object.hasOwn(layout, "opening") ? {
      opening: layout.opening.map((/** @type {number[]} */ pair) => [pair[0], pair[1]]),
    } : {}),
    ...(full && Object.hasOwn(layout, "cameraPairs") ? { cameraPairs: [...layout.cameraPairs] } : {}),
  };
}

/**
 * Each side contributes up to two games, so a typical first time is either
 * the single observation or the midpoint of the two. Never pair the end of
 * one replay with the start of the next or bridge an undecodable assignment.
 * @param {{target:Row[], candidate:Row[]}} layouts
 */
function compareChanges(layouts) {
  /** @type {Map<string, {slot:number,action:string,before:string[]|null,after:string[],target:number[],candidate:number[]}>} */
  const observations = new Map();
  const sides = /** @type {const} */ (["target", "candidate"]);
  let truncatedGames = 0, gaps = 0;
  const games = { target: 0, candidate: 0 };
  for (const side of sides) {
    for (const game of layouts[side].slice(0, 2)) {
      if (!validGroupLayout(game)) continue;
      games[side]++;
      if (game.truncated) truncatedGames++;
      const seen = new Set();
      /** @type {(string[]|null)[]} */
      const state = Array.from({ length: 10 }, () => []);
      for (const { slot, atSec, action, types } of game.changes) {
        const before = state[slot];
        if (action === "unknown") {
          gaps++;
          state[slot] = null;
          continue;
        }
        const after = [...types].sort();
        state[slot] = after;
        if (before && before.length === after.length && before.every((v, i) => after[i] === v)) continue;
        const key = JSON.stringify([slot, action, before, after]);
        if (seen.has(key)) continue;
        seen.add(key);
        const row = observations.get(key) || { slot, before, after, action,
          target: /** @type {number[]} */ ([]), candidate: /** @type {number[]} */ ([]) };
        row[side].push(atSec);
        observations.set(key, row);
      }
    }
  }
  /** @param {number[]} times */
  const median = times => (times[0] + times[times.length - 1]) / 2;
  const changes = [...observations.values()].map(({ target, candidate, ...change }) => ({
    ...change, targetGames: target.length, candidateGames: candidate.length,
    ...(target.length ? { targetFirstSec: median(target) } : {}),
    ...(candidate.length ? { candidateFirstSec: median(candidate) } : {}),
  }));
  changes.sort((a, b) => Math.min(a.targetFirstSec ?? Infinity, a.candidateFirstSec ?? Infinity)
    - Math.min(b.targetFirstSec ?? Infinity, b.candidateFirstSec ?? Infinity) || a.slot - b.slot);
  return { targetSamples: games.target, candidateSamples: games.candidate, truncatedGames, gaps, changes };
}

module.exports = { validGroupLayout, layoutEvidence, compareChanges };
