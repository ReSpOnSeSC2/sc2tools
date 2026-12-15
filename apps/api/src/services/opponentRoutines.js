"use strict";

// A routine is observed in one game. Per-slot totals from separate games
// cannot establish an opening, shared unit, or reassignment.
/** @typedef {Record<string,any>} Row */
/** @typedef {{slot:number,type:string,types?:string[]}} Step */
/** @typedef {{kind:"opening"|"camera"|"shared"|"switch", steps:Step[], cameras:number[], opening?:Step[]}} Routine */
/** @typedef {{games:number, times:number[], together?:number[]}} Observation */
/** @typedef {{samples:Map<string,number>, records:Map<string,Observation>}} Routines */
/** @typedef {{routines:Routines}} Profile */
const ASSIGN = new Set(["set", "add", "stealSet", "stealAdd"]);

/** @returns {Routines} */
function newRoutines() {
  return { samples: new Map(), records: new Map() };
}

/** @param {number} slot @param {string[]} types @returns {Step} */
function step(slot, types) {
  if (types.length === 1) return { slot, type: types[0] };
  const sorted = [...types].sort();
  return { slot, type: sorted[0], types: sorted };
}

/** Keep same-frame replay order. A recall or a repeated assignment
 * supplies no additional step. @param {Row} signature @param {Row|null} timeline */
function firstAssignments(signature, timeline) {
  const groups = signature.controlGroups;
  const coverage = groups?.membershipCoverage;
  const usable = signature.version === 3 && coverage?.assignments > 0 &&
    coverage.decodedAssignments / coverage.assignments >= 0.8;
  const fromSummary = !timeline && usable && groups.openingSequence?.length;
  const rows = fromSummary ? groups.openingSequence : timeline?.changes;
  if (!rows) return null;
  /** @type {Step[]} */
  const steps = [];
  /** @type {number[]} */
  const times = [];
  const seen = new Set();
  for (const row of rows) {
    if (row.atSec > 60 || row.action === "unknown") break;
    if (!ASSIGN.has(row.action)) continue;
    const types = fromSummary ? row.units.map((/** @type {Row} */ u) => u.name) : row.types;
    if (!types.length) continue;
    const item = step(row.slot, types);
    const key = JSON.stringify(item);
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push(item);
    times.push(row.atSec);
    if (steps.length === 4) break;
  }
  return { steps, times };
}

/** Only compare successive known compositions on a slot, never bridge
 * a clear, a steal from that slot or a gap in the decoder.
 * @param {Row} timeline */
function switches(timeline) {
  /** @type {Map<number,Step>} */
  const previous = new Map();
  const seen = new Set();
  const out = [];
  let gap = false;
  for (const { slot, types, atSec, action } of timeline.changes) {
    if (action === "unknown") gap = true;
    if (!ASSIGN.has(action) || !types.length) {
      previous.delete(slot);
      continue;
    }
    const before = previous.get(slot);
    const after = step(slot, types);
    previous.set(slot, after);
    if (!before || JSON.stringify(before) === JSON.stringify(after)) continue;
    const steps = [before, after];
    const key = JSON.stringify(steps);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ steps, atSec, gap });
    if (out.length === 12) break;
  }
  return out;
}

/** @param {Routines} state @param {Row} signature @param {Row|null} timeline */
function recordRoutines(state, signature, timeline) {
  const camera = signature.camera;
  const saves = camera?.events > 0 && Array.isArray(camera.saveOrder) ? camera.saveOrder : null;
  const start = firstAssignments(signature, timeline);
  const shared = timeline?.sharedGroups;
  /** @param {string} field */
  function measure(field) {
    state.samples.set(field, (state.samples.get(field) || 0) + 1);
  }
  // Count only games with both measurements for compound routines.
  if (saves) measure("camera");
  if (start) {
    measure("opening");
    if (saves) measure("paired");
  }
  if (shared) measure("shared");
  if (timeline) measure("switch");
  if (timeline && start) measure("change");
  const seen = new Set();
  /** @param {Routine} routine @param {number} at */
  function mark(routine, at) {
    const key = JSON.stringify(routine);
    if (seen.has(key)) return;
    seen.add(key);
    /** @type {Observation} */
    const record = state.records.get(key) || { games: 0, times: [] };
    record.games++;
    // A local ordinal only. This prevents joining two changes across
    // different games and is discarded from the public comparison.
    if (routine.opening) (record.together ??= []).push(state.samples.get("change") || 0);
    if (Number.isFinite(at)) record.times.push(at);
    state.records.set(key, record);
  }
  for (let n = 2; saves && n <= Math.min(saves.length, 4); n++) {
    const cameras = saves.slice(0, n);
    const at = camera.slots?.find((/** @type {Row} */ s) => s.slot === cameras[n - 1])?.firstSaveSec;
    mark({ kind: "camera", steps: [], cameras }, at);
  }
  if (start) for (let i = 1; i <= start.steps.length; i++) {
    const steps = start.steps.slice(0, i);
    const at = start.times[i - 1];
    if (i >= 2) mark({ kind: "opening", steps, cameras: [] }, at);
    for (let n = 2; saves && n <= Math.min(saves.length, 4); n++) {
      mark({ kind: "opening", steps, cameras: saves.slice(0, n) }, at);
    }
  }
  // Only the archive has per-unit, simultaneous membership. Three pair
  // observations in an older summary need not concern the same unit.
  for (const item of shared || []) {
    const steps = item.slots.map((/** @type {number} */ slot) => step(slot, [item.type]));
    mark({ kind: "shared", steps, cameras: [] }, item.atSec);
  }
  if (timeline) for (const { steps, atSec, gap } of switches(timeline)) {
    mark({ kind: "switch", steps, cameras: [] }, atSec);
    if (!gap && start && start.steps.length >= 2 && atSec > start.times[1]) {
      mark({ kind: "switch", steps, cameras: [], opening: start.steps.slice(0, 2) }, atSec);
    }
  }
}

/** @param {Routines} state */
function finishRoutines(state) {
  for (const { times } of state.records.values()) {
    if (times.length < 2) continue;
    times.sort((a, b) => a - b);
    const median = (times[times.length >> 1] + times[(times.length - 1) >> 1]) / 2;
    times.length = 1;
    times[0] = median;
  }
}

/** @param {Routine} routine */
function family(routine) {
  if (routine.opening) return "change";
  if (routine.kind === "opening" && routine.cameras.length) return "paired";
  return routine.kind;
}

/** Pick the barcode's repeatable routines BEFORE comparing any candidate.
 * Limit the number of lookups per profile, even for years of openings.
 * @param {Routines} query */
function shortlist(query) {
  /** @type {Map<string,{key:string, kind:string, routine:Routine, support:number, complexity:number}[]>} */
  const groups = new Map();
  for (const [key, observation] of query.records) {
    const routine = /** @type {Routine} */ (JSON.parse(key));
    const kind = family(routine);
    const samples = query.samples.get(kind) || 1;
    if (samples >= 3 && observation.games < 2) continue;
    const support = observation.games / (samples + 1);
    const complexity = routine.steps.length + routine.cameras.length + (routine.opening?.length || 0);
    const group = groups.get(kind) || [];
    group.push({ key, kind, routine, support, complexity });
    groups.set(kind, group);
  }
  return [...groups.values()].flatMap(group => group.sort((a, b) =>
    b.support - a.support || b.complexity - a.complexity || a.key.localeCompare(b.key)).slice(0, 12));
}

/** Each named profile has one vote. A game without a measurement cannot
 * count as a competing observation or as evidence against a candidate.
 * @param {Profile} query @param {Profile[]} profiles */
function identifyRoutines(query, profiles) {
  const options = shortlist(query.routines);
  const ranked = options.map(option => {
    const { key, kind, support, complexity } = option;
    let compared = 0, hits = 0;
    let owner;
    for (const p of profiles) {
      if (!p.routines.samples.has(kind)) continue;
      compared++;
      if (p.routines.records.has(key)) { hits++; owner = p; }
    }
    // Prefer useful, repeatable combinations with an observed counterpart.
    // Smoothing limits the apparent rarity of a new or sparsely measured feature.
    const rarity = Math.log((compared + 4) / (hits + 2));
    const value = support * (1 + rarity) * (hits ? 1 : 0.4) * (1 + 0.08 * complexity);
    const unique = kind === "change" && hits === 1 && compared >= Math.max(100, profiles.length / 2)
      && !routineStartsMixed(option.routine) ? owner : undefined;
    return { ...option, compared, profiles: hits, value, unique };
  }).sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
  const pair = matchingPair(query, ranked);
  // Avoid filling every row with overlapping prefixes of the same opening.
  const distinct = new Set();
  const selected = ranked.filter(row => {
    if (pair && (row.kind === "change" || row.kind === "switch")) return false;
    if (distinct.has(row.kind)) return false;
    distinct.add(row.kind);
    return true;
  });
  return [...(pair || []), ...selected].slice(0, 5).map(({ unique: _unique, ...row }) =>
    ({ ...row, paired: !!pair && pair.some(item => item.key === row.key) }));
}

/** @param {Routine} routine */
function routineStartsMixed(routine) {
  return routine.opening?.some(item => item.types) ?? false;
}

/** Both changes must actually co-occur in at least half of measured games.
 * @param {Profile} profile @param {string} a @param {string} b @param {number} minimum */
function repeated(profile, a, b, minimum) {
  const first = profile.routines.records.get(a)?.together;
  const second = profile.routines.records.get(b)?.together;
  if (!first || !second) return false;
  const common = new Set(first);
  const matches = second.reduce((n, game) => n + Number(common.has(game)), 0);
  return matches >= Math.max(minimum, (profile.routines.samples.get("change") || 0) / 2);
}

/** Require one unambiguous profile across the entire measured pool, before
 * looking at name links or numeric ranks. A switch and its reversal can
 * describe a single habit and never establish an independent live lead.
 * @template {{unique?: Profile, key:string}} T
 * @param {Profile} query @param {T[]} rows */
function matchingPair(query, rows) {
  const rare = rows.filter(r => r.unique);
  let winner, pair;
  for (const [i, a] of rare.entries()) {
    if (!a.unique) continue;
    for (const b of rare.slice(i + 1)) {
      if (a.unique !== b.unique || !repeated(query, a.key, b.key, 1)
        || !repeated(a.unique, a.key, b.key, 2)) continue;
      if (winner && winner !== a.unique) return null;
      winner = a.unique;
      pair ??= [a, b];
    }
  }
  return pair;
}

/** @param {Profile} profile @param {ReturnType<typeof identifyRoutines>} selected */
function routineMatch(profile, selected) {
  return !!selected[0]?.paired && repeated(profile, selected[0].key, selected[1].key, 2);
}

// A combined routine already includes its components. For example, a
// group prefix with camera saves cannot corroborate the same saves again.
/** @type {Record<string,number>} */
const CHANNELS = { opening: 1, camera: 2, paired: 3, shared: 4, switch: 8, change: 9 };

/** Compare the barcode's selected habits with every eligible character.
 * A single matching pattern contributes at most two points. A second
 * channel can help only when at least one pattern has been repeated.
 * @param {Profile} a @param {Profile} b
 * @param {ReturnType<typeof identifyRoutines>} selected */
function routineBonus(a, b, selected) {
  let peak = 0, pair = 0;
  const matches = [];
  for (const { key, kind, profiles, compared } of selected) {
    const left = a.routines.records.get(key), right = b.routines.records.get(key);
    if (!left || !right || !profiles || !compared) continue;
    const x = a.routines.samples.get(kind), y = b.routines.samples.get(kind);
    if (!x || !y) continue;
    const frequency = Math.sqrt((left.games * right.games) / ((x + 1) * (y + 1)));
    const rarity = Math.min(1, Math.log((compared + 4) / (profiles + 2)) / 4);
    const [t] = left.times, [u] = right.times;
    const timing = t == null || u == null ? 1 : Math.exp(-Math.abs(t - u) / (2 + 0.2 * Math.min(t, u)));
    const strength = frequency * rarity * (0.75 + 0.25 * timing);
    const recurring = left.games >= 2 || right.games >= 2;
    const mask = CHANNELS[kind];
    peak = Math.max(peak, strength);
    for (const prior of matches) {
      if ((prior.mask & mask) || !(prior.recurring || recurring)) continue;
      pair = Math.max(pair, Math.sqrt(prior.strength * strength));
    }
    matches.push({ mask, recurring, strength });
  }
  return 0.06 * Math.min(1, peak / 3 + pair);
}

/** Preserve the actual similarity scores. This only orders the five closest
 * matches and any disagreement blocks a live recommendation.
 * @param {Row[]} scores */
function preferRoutine(scores) {
  const matches = scores.slice(0, 5).filter(row => row.routineMatch);
  if (matches.length !== 1 || matches[0] === scores[0] || scores[0].shortOpening) return;
  const [winner] = scores.splice(scores.indexOf(matches[0]), 1);
  winner.routinePriority = true;
  scores.unshift(winner);
}

/** @param {Profile} a @param {Profile} b @param {ReturnType<typeof identifyRoutines>} selected */
function routineReport(a, b, selected) {
  return selected.map(({ key, kind, routine, profiles, compared }) => {
    /** @param {Routines} p */
    function stats(p) {
      const row = p.records.get(key);
      return { games: row?.games || 0, samples: p.samples.get(kind) || 0, atSec: row?.times[0] ?? null };
    }
    return { ...routine, profiles, compared, target: stats(a.routines), candidate: stats(b.routines) };
  });
}

module.exports = { newRoutines, recordRoutines, finishRoutines, identifyRoutines, routineReport, routineBonus,
  routineMatch, preferRoutine };
