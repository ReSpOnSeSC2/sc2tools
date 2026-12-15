"use strict";

const { canonicalBuildMilestone } = require("./opponentSignatureUpload");

// Supplemental gameplay evidence for characters already shortlisted on mechanics.
// No player labels, identifiers, ratings, patch dates or results enter this module.
/** @typedef {Record<string,any>} Row */
/** @typedef {Map<string,number>} Histogram */
/** @typedef {ReturnType<typeof newStyle>} Style */
/** @typedef {ReturnType<typeof matchup>} Matchup */
/** @typedef {ReturnType<import("./opponentRaceFingerprint").newFingerprint>} Profile */
/** @typedef {{build?:number,style?:number,commandMix?:number,preset?:number,targetGames?:number,candidateGames?:number,facingRaces?:string[]}} Report */
const bins = () => /** @type {Histogram} */ (new Map());
const PRESETS = /** @type {const} */ (["custom", "default", "gridLeft", "usDefault"]);
const RESOLUTION = 128;
const SIMILARITY = Array.from({ length: RESOLUTION + 1 }, (_, d) =>
  1 / (1 + (d / (RESOLUTION * 0.08)) ** 2));

function phaseMix() {
  return { games: 0, shares: Array.from({ length: 4 }, () => /** @type {Map<number,number>} */ (new Map())) };
}

function matchup() {
  return { buildGames: 0, steps: bins(), times: bins(), pairs: bins() };
}

function newStyle() {
  return { buildGames: 0, matchups: /** @type {Map<string,Matchup>} */ (new Map()),
    commands: bins(), commandGames: 0, phases: /** @type {Map<number,ReturnType<typeof phaseMix>>} */ (new Map()) };
}

/** @param {Histogram} values @param {string} key @param {number} amount */
function add(values, key, amount) {
  values.set(key, (values.get(key) || 0) + amount);
}

/** Repeated structures have their own occurrence number. Sort simultaneous
 * milestones by type so reversing a tie in the recorder changes no evidence.
 * @param {Style} style @param {unknown} facing @param {Row[]} input */
function recordBuild(style, facing, input) {
  if (typeof facing !== "string" || !/^(?:p|protoss|t|terran|z|zerg)$/i.test(facing) || !Array.isArray(input)) return;
  const race = facing[0].toUpperCase();
  const rows = input.slice(0, 18).filter(r => r && typeof r.name === "string" && r.name.trim()
    && r.name.length <= 64 && Number.isFinite(r.atSec) && r.atSec > 0 && r.atSec <= 360)
    .map(r => ({ name: canonicalBuildMilestone(r.name, r.atSec), atSec: r.atSec }))
    .filter(r => r.name)
    .sort((a,b) => a.atSec - b.atSec || a.name.localeCompare(b.name));
  if (rows.length < 4 || rows[0].atSec === rows[rows.length - 1].atSec) return;
  const m = style.matchups.get(race) || matchup();
  const seen = bins();
  let prior = "";
  for (const row of rows) {
    add(seen, row.name, 1);
    const step = row.name + "#" + seen.get(row.name);
    add(m.steps, step, 1 / rows.length);
    add(m.times, step, row.atSec / rows.length);
    if (prior) add(m.pairs, prior + ">" + step, 1 / (rows.length - 1));
    prior = step;
  }
  m.buildGames++;
  style.buildGames++;
  style.matchups.set(race, m);
}

/** The opening is already represented in the mechanics pass. Compare how
 * players divide their actions after 2:00 and 5:00, independently of speed.
 * Keep a bounded distribution of per-game shares (not just their mean).
 * @param {Style} style @param {Row} phase @param {number} activeSeconds */
function recordPhase(style, phase, activeSeconds) {
  if (!phase || ![120, 300].includes(phase.startSec)) return;
  const end = phase.startSec === 120 ? 300 : 600;
  if (!(phase.endSec - phase.startSec >= 30 && phase.endSec <= Math.min(end, activeSeconds))) return;
  const counts = [phase.commands, phase.selectionChanges, phase.cameraMoves, phase.controlGroups];
  if (counts.some(x => !Number.isFinite(x) || x < 0)) return;
  const total = counts.reduce((sum, x) => sum + x, 0);
  if (!Number.isFinite(total) || total < 30) return;
  const mix = style.phases.get(phase.startSec) || phaseMix();
  counts.forEach((x, i) => {
    // Smooth sparse categories before taking the square root of their share.
    const bin = Math.round(RESOLUTION * Math.sqrt((x + 3) / (total + 12)));
    const values = mix.shares[i];
    values.set(bin, (values.get(bin) || 0) + 1);
  });
  mix.games++;
  style.phases.set(phase.startSec, mix);
}

/** Give each game one vote.
 * @param {Style} style @param {Row} signature @param {unknown} facing */
function recordStyle(style, signature, facing) {
  const a = signature.actions;
  if (!(a?.activeSeconds >= 120)) return;
  recordBuild(style, facing, signature.build?.milestones);
  const use = Array.isArray(a.abilityUsage) ? a.abilityUsage.slice(0, 12).filter(
    (/** @type {Row} */ item) => item && typeof item.name === "string" && item.name.trim()
      && Number.isFinite(item.count) && item.count > 0) : [];
  if (use.length >= 2 && a.commands >= 20) {
    // Sqrt reduces the influence of ubiquitous right-clicks on the command mix.
    let total = 0;
    for (const item of use) total += Math.sqrt(item.count);
    for (const item of use) add(style.commands, item.name, Math.sqrt(item.count) / total);
    style.commandGames++;
  }
  for (const phase of Array.isArray(a.phases) ? a.phases.slice(0, 3) : []) {
    recordPhase(style, phase, a.activeSeconds);
  }
}

/** Per-game distributions are added on ingest. The overlap is in [0,1].
 * @param {Histogram} a @param {Histogram} b @param {number} n @param {number} m */
function overlap(a, b, n, m) {
  let score = 0;
  for (const [key, amount] of a) score += Math.min(amount / n, (b.get(key) || 0) / m);
  return Math.min(1, score);
}

/** @param {Matchup} a @param {Matchup} b */
function opening(a, b) {
  let timed = 0;
  for (const [step, x] of a.steps) {
    const y = b.steps.get(step);
    if (!y) continue;
    const t = (a.times.get(step) || 0) / x, u = (b.times.get(step) || 0) / y;
    const tolerance = 5 + Math.min(t, u) * 0.08;
    timed += Math.min(x / a.buildGames, y / b.buildGames) * Math.exp(-Math.abs(t - u) / tolerance);
  }
  return Math.min(1, 0.65 * timed + 0.35 * overlap(a.pairs, b.pairs, a.buildGames, b.buildGames));
}

/** @param {Style} a @param {Style} b @param {Report} out */
function compareBuilds(a, b, out) {
  let weighted = 0, total = 0, target = 0, candidate = 0;
  const races = [];
  for (const [race, x] of a.matchups) {
    const y = b.matchups.get(race);
    if (!y) continue;
    const weight = Math.sqrt(x.buildGames * y.buildGames);
    weighted += weight * opening(x, y);
    total += weight;
    target += x.buildGames;
    candidate += y.buildGames;
    races.push(race);
  }
  if (total) {
    out.build = weighted / total;
    out.targetGames = target;
    out.candidateGames = candidate;
    out.facingRaces = races.sort();
  }
}

/** @param {Profile} a @param {Profile} b @returns {Report|null} */
function openingStyleReport(a, b) {
  const x = a.style, y = b.style;
  /** @type {Report} */
  const out = {};
  compareBuilds(x, y, out);
  let activity = 0, count = 0;
  for (const [start, left] of x.phases) {
    const right = y.phases.get(start);
    if (!right) continue;
    // Average comparisons across game pairs without retaining individual games.
    let sum = 0;
    left.shares.forEach((values, i) => {
      for (const [u, n] of values) for (const [v, m] of right.shares[i]) {
        sum += n * m * SIMILARITY[Math.abs(u - v)];
      }
    });
    activity += sum / (left.shares.length * left.games * right.games);
    count++;
  }
  if (count) out.style = activity / count;
  if (x.commandGames && y.commandGames) out.commandMix = overlap(x.commands, y.commands, x.commandGames, y.commandGames);
  const n = PRESETS.reduce((v,k) => v + a.presets[k], 0);
  const m = PRESETS.reduce((v,k) => v + b.presets[k], 0);
  if (m && n) out.preset = PRESETS.reduce((v,k) => v + Math.min(a.presets[k] / n, b.presets[k] / m), 0);
  return Object.keys(out).length ? out : null;
}

const WEIGHTS = /** @type {const} */ ([["style", 0.1], ["build", 0.02], ["commandMix", 0.01], ["preset", 0.01]]);
const MAX_ADJUSTMENT = 0.01;

/** Only compare near ties. Center each signal on the measured neighbors
 * within two points of the original score, including the row itself. One
 * point per side cannot reverse a wider gap. Compute all changes before
 * applying any, so the order of candidates cannot change their neighbors.
 * @param {Row[]} scores */
function refineShortlist(scores) {
  const eligible = scores.filter(row => !row.shortOpening && row.recentRank != null && row.evidence?.openingStyle);
  const adjustments = eligible.map(row => {
    const peers = eligible.filter(other => Math.abs(other.rankScore - row.rankScore) <= 2 * MAX_ADJUSTMENT + 1e-9);
    let delta = 0;
    for (const [key, weight] of WEIGHTS) {
      const value = row.evidence.openingStyle[key];
      if (!Number.isFinite(value)) continue;
      const measured = peers.map(other => other.evidence.openingStyle[key]).filter(Number.isFinite);
      if (measured.length < 2) continue;
      const mean = measured.reduce((sum, v) => sum + v, 0) / measured.length;
      delta += weight * (value - mean);
    }
    return Math.max(-MAX_ADJUSTMENT, Math.min(MAX_ADJUSTMENT, delta));
  });
  eligible.forEach((row, i) => {
    const delta = adjustments[i];
    if (Math.abs(delta) < 0.0000005) return;
    row.mechanicsRank = row.rankScore;
    row.rankScore = Math.round(Math.max(0, Math.min(1, row.rankScore + delta)) * 1e6) / 1e6;
  });
}

module.exports = { newStyle, recordStyle, openingStyleReport, refineShortlist };
