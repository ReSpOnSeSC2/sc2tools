"use strict";

/** @typedef {Record<string, any>} Row */
const OPERATIONS = new Set(["set", "add", "stealSet", "stealAdd", "clear", "removed", "unknown"]);

/** Validate the output of the archive decoder before caching it. Keep
 * this contract separate from the existing desktop upload schema.
 * @param {any} layout @param {number} [limit]
 */
function validGroupLayout(layout, limit = 96) {
  if (!Number.isInteger(layout?.activeSeconds) || layout.activeSeconds < 1 || layout.activeSeconds > 86400
      || typeof layout.truncated !== "boolean" || !Array.isArray(layout.changes)
      || !layout.changes.length || layout.changes.length > (limit === 512 ? 512 : 96)) return false;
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

module.exports = { validGroupLayout, compareChanges };
