"use strict";

// Offline only. node tools/identity/train_rhythm.cjs roster.json games.jsonl
// Supply the public roster snapshot described in roster.md and one JSON array
// of perspective rows per replay (evaluate_corpus.cjs schema + barcode bool).
// Prints aggregate parameters. Never writes replay data or updates the model.
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { linkPublicRoster } = require("./link_public_roster.cjs");
const {
  newRhythm, recordRhythm, finishRhythm, rhythmDistances, rhythmKeys, rhythmWidths,
} = require("../../apps/api/src/services/opponentRhythm");
const count = rhythmKeys.length;

function profile(rows) {
  const state = newRhythm();
  for (const row of rows) recordRhythm(state, row.signature);
  return finishRhythm(state);
}

// Exclude all public roster characters, any character observed as a barcode
// and both perspectives of all linked players' evaluation replay files.
// Retain a quarter of the remaining characters for independent testing.
function split(roster, rows) {
  if (!roster.length || rows.some(r => typeof r.barcode !== "boolean")) throw new Error("Incomplete input");
  const omitted = new Set(roster.map(r => createHash("sha256").update(r.toonHandle).digest("hex")));
  for (const r of rows) if (r.barcode) omitted.add(r.label);
  const index = rows.map(({ label, race, replayHash, timestamp, barcode }) =>
    ({ label, race, replayHash, timestamp, isBarcode: barcode, inCorpus: true }));
  const { manifest } = linkPublicRoster(roster, { source: "real_sc2_replays", rows }, index);
  const linked = new Set(manifest.links.flatMap(link => [link.barcode, link.known]));
  const files = new Set(rows.filter(r => linked.has(r.label)).map(r => r.replayHash));
  const groups = new Map();
  for (const r of rows) {
    if (omitted.has(r.label) || files.has(r.replayHash) || r.signature.version !== 3) continue;
    const key = r.label + ":" + r.race;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  for (const group of groups.values()) group.sort((a, b) => b.timestamp - a.timestamp);
  const entries = [...groups].sort(([a], [b]) => a.localeCompare(b));
  const queries = [], references = [], reserved = new Set();
  const training = label => parseInt(label.slice(0, 8), 16) % 4 !== 0;
  for (const [key, games] of entries) {
    const game = games[0];
    // Suppress overrepresented recording accounts and duplicate query files.
    if (games.length < 2 || games.length > 500 || reserved.has(game.replayHash)) continue;
    reserved.add(game.replayHash);
    if (training(game.label)) queries.push({ key, race: game.race, p: profile([game]) });
  }
  for (const [key, games] of entries) {
    if (!training(games[0].label)) continue;
    const rows = games.filter(g => !reserved.has(g.replayHash)).slice(0, 24);
    if (rows.length) references.push({ key, race: rows[0].race, p: profile(rows) });
  }
  return { queries, references };
}

// For each query, retain the true earlier profile and up to 54 nearest
// same-race distractors by unweighted distance. Never use fitted coefficients.
function pairs({ queries, references }) {
  const sets = [];
  for (const q of queries) {
    const candidates = [];
    for (const ref of references) {
      if (q.race !== ref.race) continue;
      const d = rhythmDistances(q.p, ref.p);
      let distance = 0;
      for (const value of d) distance += value < 0 ? 0.4 : Math.sqrt(value);
      candidates.push({ d, distance, match: q.key === ref.key });
    }
    candidates.sort((a, b) => Number(b.match) - Number(a.match) || a.distance - b.distance);
    if (candidates.length > 1 && candidates[0].match) sets.push(candidates.slice(0, 55).map(c => c.d));
  }
  return sets;
}

function median(values) {
  if (!values.length) throw new Error("Insufficient observations");
  return values.sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];
}

// Center each distance kernel at the typical distractor score. A missing
// dimension therefore contributes no positive or negative ranking evidence.
function normalize(sets) {
  return rhythmKeys.map((_, k) => {
    const pos = [], neg = [];
    for (const set of sets) {
      for (const d of set) if (d[k] >= 0) (d === set[0] ? pos : neg).push(d[k]);
    }
    const baseline = median(neg);
    const scale = Math.max(0.00002, 0.05 * baseline, 0.5 * median(pos));
    const prior = scale / (scale + baseline);
    for (const set of sets) {
      for (const d of set) d[k] = d[k] < 0 ? 0 : scale / (scale + d[k]) - prior;
    }
    return { scale, prior };
  });
}

// Regularized softmax ranking with nonnegative coefficients. Full-batch
// gradients, fixed optimizer steps and no random initialization.
function fit(sets) {
  const w = new Float64Array(count), g = new Float64Array(count);
  const m = new Float64Array(count), v = new Float64Array(count);
  const odds = new Float64Array(55);
  for (let epoch = 0; epoch < 125; epoch++) {
    g.fill(0);
    for (const set of sets) {
      let denominator = 1;
      for (let i = 1; i < set.length; i++) {
        let delta = 0;
        for (let j = 0; j < count; j++) delta += w[j] * (set[i][j] - set[0][j]);
        odds[i] = Math.exp(Math.min(40, delta));
        denominator += odds[i];
      }
      for (let i = 1; i < set.length; i++) {
        const probability = odds[i] / denominator;
        if (probability < 1e-7) continue;
        for (let j = 0; j < count; j++) g[j] += probability * (set[0][j] - set[i][j]);
      }
    }
    for (let j = 0; j < count; j++) {
      const gradient = g[j] / sets.length - 0.03 * w[j];
      m[j] = 0.9 * m[j] + 0.1 * gradient;
      v[j] = 0.98 * v[j] + 0.02 * gradient ** 2;
      w[j] = Math.max(0, w[j] + 0.07 * m[j] / Math.sqrt(v[j] + 1e-12));
    }
  }
  const total = w.reduce((a, b) => a + b);
  if (!(total > 0)) throw new Error("No usable weights");
  return w.map(value => value / total);
}

if (require.main === module) {
  try {
    const [rosterFile, inputFile] = process.argv.slice(2);
    const roster = JSON.parse(fs.readFileSync(rosterFile, "utf8"));
    const rows = fs.readFileSync(inputFile, "utf8").trim().split("\n").flatMap(line => JSON.parse(line));
    const data = split(roster, rows);
    const sets = pairs(data);
    const params = normalize(sets), weights = fit(sets);
    process.stderr.write(`Training queries ${sets.length}, reference profiles ${data.references.length}\n`);
    rhythmKeys.forEach((key, k) => {
      const row = [rhythmWidths[k], params[k].scale, params[k].prior, weights[k]];
      process.stdout.write(`  ${key}: [${row.map(z => +z.toPrecision(6)).join(", ")}],\n`);
    });
  } catch {
    process.stderr.write("Training failed. Check roster, replay rows, signatures and sample size.\n");
    process.exitCode = 1;
  }
}

module.exports = { split, pairs, normalize, fit };
