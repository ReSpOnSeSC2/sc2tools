"use strict";

const { createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const test = require("node:test");
const { evaluateAliases, metric, splitFor } = require("./evaluate_aliases.cjs");

// Synthetic fixtures only test the evaluation protocol. No alias evidence
// is bundled with this command or inferred from player behavior.
const hash = (value) => createHash("sha256").update(value).digest("hex");
function inFold(seed, fold = "holdout", background = false) {
  for (let i = 0; ; i++) {
    const value = hash(seed + "-" + i);
    if (splitFor((background ? "background:" : "") + value) === fold) return value;
  }
}
function link(seed, fold = "holdout") {
  return { barcode: hash("barcode-" + seed), known: hash("main-" + seed),
    player: inFold("player-" + seed, fold), source: "reviewed" };
}
function row(label, index, slot = 1, race = "Protoss") {
  const assignment = { slot, set: 5, add: 5, recall: 100, stealSet: 1, stealAdd: 0, clear: 0 };
  const intervals = [10, 20, 30, 20, 10, 9];
  return {
    label, replayHash: hash("replay-" + index), timestamp: 1_700_000_000 + index,
    durationSec: 120, race, facingRace: "Terran",
    signature: {
      version: 3, windowSec: 600,
      controlGroups: {
        activeSeconds: 120, events: 110, recallIntervals: intervals,
        slots: [{ ...assignment, doubleTap: 10, recallIntervals: intervals }],
        phases: [{ startSec: 0, endSec: 120, events: 110, slots: [assignment] }],
      },
      actions: {
        activeSeconds: 120, events: 500, cameraMoves: 100, commands: 200, selectionChanges: 90,
        repeatCommands: 0, queuedCommands: 10, actionIntervals: [100, 100, 100, 50, 30, 19],
        phases: [{ startSec: 0, endSec: 120, cameraMoves: 100, commands: 200, selectionChanges: 90, controlGroups: 110 }],
      },
    },
  };
}
const games = (label, offset, slot) => Array.from({ length: 5 }, (_, i) => row(label, offset + i, slot));
const corpus = (rows) => ({ source: "database_signatures", rows });

test("multiple aliases count as one player but the answer key cannot break a tie for a lead", () => {
  const first = link("a");
  const second = { ...link("b"), player: first.player, source: "pulse_pro" };
  const rows = [
    ...games(first.barcode, 10), ...games(second.barcode, 20),
    ...games(first.known, 30), ...games(second.known, 40),
  ];
  const report = evaluateAliases(corpus(rows), { links: [first, second, first] }, { targetGames: 5 });
  const r = report.results.holdout;
  assert.equal(r.linkedPlayers, 1);
  assert.equal(r.queries, 1);
  assert.equal(r.profiles, 2);
  assert.equal(r.known.top1.count, 1);
  assert.equal(r.known.leadCoverage.count, 0);
  assert.equal(r.known.leadPrecision.total, 0);
  assert.equal(r.informativeQueries, 0);
  assert.equal(r.unknown.noComparableProfiles, 1);
  assert.equal(r.unknown.leadRate.total, 0);
  assert.equal(r.unknown.leadRate.wilson95, null);
  const json = JSON.stringify(report);
  for (const value of [first.player, ...rows.map((x) => x.label), ...rows.map((x) => x.replayHash)]) {
    assert.ok(!json.includes(value));
  }
});

test("wrong known lead and absent-player lead are separate outcomes", () => {
  const a = link("a");
  const other = inFold("other", "holdout", true);
  const main = games(a.known, 20, 8);
  // The impostor must beat the real account on both mechanical comparisons.
  for (const g of main) g.signature.actions.actionIntervals = [0, 0, 0, 0, 0, 399];
  const rows = [...games(a.barcode, 10), ...main, ...games(other, 30)];
  const report = evaluateAliases(corpus(rows), { links: [a] }, { targetGames: 5 }).results.holdout;
  assert.equal(report.known.top1.count, 0);
  assert.equal(report.known.top5.count, 1);
  assert.equal(report.known.leadCoverage.count, 1);
  assert.equal(report.known.wrongLeadRate.rate, 1);
  assert.equal(report.known.leadPrecision.rate, 0);
  assert.equal(report.unknown.leadRate.rate, 1);
});

test("a rival with equally close action timing prevents a lead despite different groups", () => {
  const a = link("tied-actions");
  const other = inFold("contested", "holdout", true);
  const rows = [...games(a.barcode, 10), ...games(a.known, 20, 8), ...games(other, 30)];
  const report = evaluateAliases(corpus(rows), { links: [a] }, { targetGames: 5 }).results.holdout;
  assert.equal(report.known.top1.count, 0);
  assert.equal(report.known.top5.count, 1);
  assert.equal(report.known.leadCoverage.count, 0);
  assert.equal(report.known.leadPrecision.rate, null);
  assert.equal(report.unknown.leadRate.rate, 1);
});

test("identical file hashes cannot appear on both sides, including other perspectives", () => {
  const a = link("a");
  const paired = inFold("paired", "holdout", true);
  const rows = [row(a.barcode, 1), row(a.known, 1), row(a.barcode, 1)];
  const unavailable = evaluateAliases(corpus(rows), { links: [a] });
  assert.equal(unavailable.duplicateRows, 1);
  assert.equal(unavailable.results.holdout.skipped.noSameRaceReference, 1);
  rows.push(row(a.known, 2), row(paired, 2));
  const result = evaluateAliases(corpus(rows), { links: [a] }).results.holdout;
  assert.equal(result.queries, 1);
  assert.equal(result.informativeQueries, 1);
  // Removing the actual person removes the opponent's copy of game 2 too.
  assert.equal(result.unknown.noComparableProfiles, 1);
});

test("excludes every observation of an unlinked barcode and skips unrelated races", () => {
  const a = link("a");
  const anonymous = inFold("anonymous", "holdout", true);
  const rows = [row(a.barcode, 1), row(a.known, 2), row(anonymous, 3),
    { ...row(anonymous, 4, 1, "Zerg"), barcode: true }];
  const report = evaluateAliases({ source: "public_sc2_replays", rows }, { links: [a] });
  assert.equal(report.results.holdout.profiles, 1);
  rows[1].race = "Terran";
  const offRace = evaluateAliases(corpus(rows), { links: [a] }).results.holdout;
  assert.equal(offRace.skipped.noSameRaceReference, 1);
  assert.equal(offRace.queries, 0);
});

test("partitions entire players and keeps cross-fold replay hashes in only one fold", () => {
  const a = link("a"); const b = link("b", "development");
  const rows = [row(a.barcode, 1), row(a.known, 2), row(b.barcode, 3), row(b.known, 4),
    row(a.known, 5), row(b.known, 5)];
  const result = evaluateAliases({ source: "real_sc2_replays", rows }, { links: [a, b] }, { split: "all" });
  const { development, holdout } = result.results;
  assert.equal(development.excludedSharedRows + holdout.excludedSharedRows, 1);
  for (const fold of [development, holdout]) {
    assert.equal(fold.queries, 1);
    assert.equal(fold.profiles, 1);
    assert.equal(fold.unknown.noComparableProfiles, 1);
  }
  assert.deepEqual(evaluateAliases(corpus(rows.reverse()), { links: [b, a] }).results.holdout, holdout);
});

test("post-freeze pool includes all candidates but never a second copy of a query game", () => {
  const a = link("a"); const b = link("b", "development");
  const rows = [row(a.barcode, 1), row(a.known, 2), row(b.known, 1), ...games(b.barcode, 5), row(b.known, 11)];
  const options = { split: "all", targetGames: "available", fullPool: true };
  const { results } = evaluateAliases(corpus(rows), { links: [a, b] }, options);
  assert.equal(results.development.excludedSharedRows, 1);
  for (const fold of Object.values(results)) {
    assert.equal(fold.queries, 1);
    assert.equal(fold.profiles, 2);
    assert.equal(fold.informativeQueries, 1);
    assert.equal(fold.unknown.leadRate.total, 1);
  }
});

test("accepts short matches without borrowing missing target depth from another barcode", () => {
  const a = link("a"); const b = { ...link("b"), player: a.player };
  const rows = [row(a.barcode, 1), row(b.barcode, 2), row(a.known, 3)];
  rows[0].durationSec = 90;
  const result = evaluateAliases(corpus(rows), { links: [a, b] }, { targetGames: 2 }).results.holdout;
  assert.equal(result.skipped.insufficientBarcodeHistory, 1);
  assert.equal(result.known.leadCoverage.rate, null);
});

test("idle games cannot occupy a query or reference slot, but still reserve their replay hashes", () => {
  const a = link("idle");
  function idle(label, index) {
    const game = row(label, index);
    game.durationSec = 61;
    game.signature = { version: 3, windowSec: 600, actions: {
      activeSeconds: 61, events: 25, commands: 5, selectionChanges: 1, cameraMoves: 19,
      queuedCommands: 0, repeatCommands: 0, actionIntervals: [12, 4, 3, 2, 2, 1],
    } };
    return game;
  }
  const rows = [idle(a.barcode, 100), row(a.known, 100), row(a.known, 1)];
  const run = (targetGames = 1) => evaluateAliases(corpus(rows), { links: [a] },
    { fullPool: true, targetGames }).results.holdout;
  assert.equal(run().skipped.insufficientBarcodeHistory, 1);
  rows.push(row(a.barcode, 2), ...Array.from({ length: 25 }, (_, i) => idle(a.known, 10 + i)));
  const report = run();
  assert.equal(report.excludedSharedRows, 1);
  assert.equal(report.known.top1.count, 1);
  assert.equal(run(2).skipped.insufficientBarcodeHistory, 1);
  rows.splice(2, 1);
  assert.equal(run().skipped.noSameRaceReference, 1);
});

test("a 200 APM gap in either direction excludes a reference without removing the query from the audit", () => {
  const a = link("pace");
  const target = row(a.barcode, 1);
  const main = row(a.known, 2);
  const run = () => evaluateAliases(corpus([target, main]), { links: [a] }).results.holdout;
  target.signature.actions.pace = { source: "sc2", apm: 250 };
  assert.equal(run().known.top1.count, 1);
  const actions = main.signature.actions;
  actions.pace = { source: "events", apm: 450 };
  assert.equal(run().known.top1.count, 1);
  for (const apm of [50.1, 51, 147.5, 352.5, 449, 449.9]) {
    actions.pace = { source: "sc2", apm };
    assert.equal(run().known.top1.count, 1);
  }
  for (const apm of [50, 450]) {
    actions.pace = { source: "sc2", apm };
    const blocked = run();
    assert.equal(blocked.queries, 1);
    assert.equal(blocked.known.top5.total, 1);
    assert.equal(blocked.known.top5.count, 0);
  }
  actions.activeSeconds = 119;
  actions.phases[0].endSec = 119;
  assert.equal(run().known.top1.count, 1);
});

test("pace is reconsidered after removing shared games in the absent-player trial", () => {
  const a = link("absent-pace");
  const rival = inFold("pace-rival", "holdout", true);
  const rows = [row(a.barcode, 1), row(a.known, 2), row(rival, 2), row(rival, 3)];
  for (const [i, game] of rows.entries()) {
    game.signature.actions.pace = { source: "sc2", apm: i === 3 ? 350 : 150 };
  }
  // The rival's median is compatible until the shared file is removed.
  const result = evaluateAliases(corpus(rows), { links: [a] }).results.holdout;
  assert.equal(result.informativeQueries, 1);
  assert.equal(result.unknown.noComparableProfiles, 1);
});

test("one compatible source keeps a mixed-history reference eligible", () => {
  const a = link("mixed-pace");
  const rows = [row(a.barcode, 1), row(a.barcode, 2), row(a.known, 3), row(a.known, 4)];
  for (const [i, game] of rows.entries()) {
    game.signature.actions.pace = { source: i % 2 ? "events" : "sc2", apm: [400, 150, 200, 349][i] };
  }
  const run = () => evaluateAliases(corpus(rows), { links: [a] }, { targetGames: "available" }).results.holdout;
  assert.equal(run().known.top1.count, 1);
  rows[3].signature.actions.pace.apm = 350;
  assert.equal(run().known.top1.count, 0);
});

test("rejects invalid alias roles, labels, provenance, samples and conflicting player groups", () => {
  const a = link("a");
  const input = corpus([row(a.barcode, 1), row(a.known, 2)]);
  for (const bad of [
    { ...a, player: "plaintext" }, { ...a, known: a.barcode },
    { ...a, source: "inferred" }, { ...a, known: a.known.toUpperCase() },
  ]) assert.throws(() => evaluateAliases(input, { links: [bad] }), /Invalid alias/);
  assert.throws(() => evaluateAliases(input, { links: [a, { ...a, player: hash("other") }] }), /Conflicting player/);
  assert.throws(() => evaluateAliases(input, { links: [a, { ...a, barcode: a.known, known: hash("other") }] }), /Conflicting account/);
  assert.throws(() => evaluateAliases(input, { links: [a] }, { targetGames: 21 }), /query depth/);
  assert.throws(() => evaluateAliases(input, { links: [a] }, { split: "random" }), /split/);
  input.rows[0].signature.version = 4;
  assert.throws(() => evaluateAliases(input, { links: [a] }), /Invalid signatures/);
});

test("Wilson intervals remain informative for perfect and empty results", () => {
  assert.deepEqual(metric(0, 0), { count: 0, total: 0, rate: null, wilson95: null });
  assert.ok(Math.abs(metric(0, 10).wilson95[1] - 0.27753) < 0.00001);
  assert.ok(Math.abs(metric(10, 10).wilson95[0] - 0.72247) < 0.00001);
  assert.ok(Math.abs(metric(5, 10).wilson95[0] - 0.236593) < 0.00001);
});

test("a full-history run uses assignment timelines beyond the 24 most recent games", () => {
  const a = link("history");
  const rival = inFold("rival", "holdout", true);
  const timeline = slot => ({ activeSeconds: 910, truncated: false,
    changes: [{ slot, atSec: 735, action: "set", types: ["Zealot"] }] });
  const rows = [
    ...Array.from({ length: 30 }, (_, i) => ({ ...row(a.barcode, i), ...(i === 0 ? { timeline: timeline(2) } : {}) })),
    { ...row(a.known, 50), timeline: timeline(2) }, { ...row(rival, 51), timeline: timeline(5) },
  ];
  const result = evaluateAliases(corpus(rows), { links: [a] }, { targetGames: "available" });
  assert.equal(result.results.holdout.known.top1.count, 1);
  rows[0].timeline.changes[0].slot = 12;
  assert.throws(() => evaluateAliases(corpus(rows), { links: [a] }), /Invalid timeline/);
});

function timedRow(label, index, slots, gap) {
  const sample = row(label, index, slots[0]);
  const groups = sample.signature.controlGroups;
  groups.slots[0].set -= 2;
  groups.phases[0].slots[0].set -= 2;
  for (const slot of slots.slice(1)) {
    const single = { slot, set: 1, add: 0, recall: 0, stealSet: 0, stealAdd: 0, clear: 0 };
    groups.slots.push({ ...single, doubleTap: 0 });
    groups.phases[0].slots.push(single);
  }
  groups.membershipCoverage = { assignments: 10, decodedAssignments: 10, selectionErrors: 0 };
  groups.openingSequence = slots.map((slot, i) => ({
    slot, atSec: 2 + i * gap, action: "set", units: [{ name: "Probe", count: 1 }],
  }));
  const saveOrder = [0, 1, 2, 3, 4];
  sample.signature.camera = {
    activeSeconds: 120, events: 105, positionUpdates: 100, saves: 5, returns: 0, saveOrder,
    slots: saveOrder.map(slot => ({ slot, saves: 1, firstSaveSec: 4 + slot, returns: 0 })),
    phases: [{ startSec: 0, endSec: 120, saves: 5, returns: 0 }],
  };
  sample.timeline = {
    activeSeconds: 120, truncated: false,
    changes: groups.openingSequence.map(({ slot, atSec, action }) => ({ slot, atSec, action, types: ["Probe"] })),
    opening: [[20, 58], [30, 63],
      ...groups.openingSequence.map(({ slot, atSec }) => [Math.round(atSec * 22.4), 10 + slot])],
    sharedGroups: [2, 3].map(n => ({
      type: "Probe", slots: slots.slice(0, n), atSec: groups.openingSequence[n - 1].atSec,
    })),
  };
  return sample;
}

test("assignment timing uses the entire eligible race pool before the 64-profile cutoff", () => {
  const a = link("timing");
  const barcode = timedRow(a.barcode, 1, [1, 2, 3], 0.25);
  const known = timedRow(a.known, 2, [6, 7, 8], 0.25);
  const rivals = Array.from({ length: 99 }, (_, i) => timedRow(hash("timing-rival-" + i), i + 3, [1, 2, 3], 0.5));
  const run = () => evaluateAliases(corpus([barcode, known, ...rivals]), { links: [a] }, { fullPool: true }).results.holdout;
  const hit = run();
  assert.equal(hit.known.top1.count, 1);
  assert.equal(hit.known.leadCoverage.count, 0);
  assert.equal(hit.unknown.leadRate.total, 1);
  assert.equal(hit.unknown.leadRate.count, 0);
  assert.ok(!JSON.stringify(hit).includes("Probe"));
  // A pace-incompatible profile cannot help meet the minimum cohort size.
  barcode.signature.actions.pace = { source: "sc2", apm: 150 };
  rivals[0].signature.actions.pace = { source: "sc2", apm: 350 };
  assert.equal(run().known.top5.count, 0);
  delete barcode.signature.actions.pace;
  delete rivals[0].signature.actions.pace;
  // Still 100 reference profiles overall, but the other race no longer
  // counts toward the minimum. All 98 same-race rivals outrank the main.
  rivals[0].race = "Zerg";
  assert.equal(run().known.top5.count, 0);
  // A short opening follows its own scoring path even with all 100 profiles.
  rivals[0].race = "Protoss";
  barcode.durationSec = 30;
  barcode.timeline.activeSeconds = 30;
  for (const channel of ["controlGroups", "camera", "actions"]) {
    barcode.signature[channel].activeSeconds = 30;
    barcode.signature[channel].phases[0].endSec = 30;
  }
  assert.equal(run().known.top5.count, 0);
});

test("absent-player timing excludes the removed player's games from every surviving profile", () => {
  const a = link("timing-absent");
  const sample = (label, offset, slots, gap) =>
    Array.from({ length: 5 }, (_, i) => timedRow(label, offset + i, slots, gap));
  const rows = [
    ...sample(a.barcode, 1, [1, 2, 3], 0.25),
    ...sample(a.known, 10, [6, 7, 8], 0.5),
    ...sample(hash("first-rival"), 20, [1, 2, 3], 0.5),
  ];
  const rivals = Array.from({ length: 99 }, (_, i) => timedRow(hash("timing-other-" + i), 100 + i, [3, 4, 5], 0.5));
  for (const rival of rivals) rival.signature.actions.actionIntervals = [0, 0, 0, 0, 0, 399];
  const absentLeads = index => {
    const match = timedRow(rivals[0].label, index, [3, 4, 5], 0.25);
    const result = evaluateAliases(corpus([...rows, ...rivals, match]), { links: [a] },
      { fullPool: true, targetGames: "available" });
    return result.results.holdout.unknown.leadRate.count;
  };
  // The timing match blocks a lead only if its replay survives removal.
  assert.equal(absentLeads(10), 1);
  assert.equal(absentLeads(300), 0);
});

test("the CLI writes aggregates only, refuses to overwrite inputs and hides invalid manifest text", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { spawnSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "sc2-alias-test-"));
  const input = path.join(dir, "corpus.json");
  const links = path.join(dir, "links.json");
  const output = path.join(dir, "summary.json");
  const run = (file) => spawnSync(process.execPath,
    [require.resolve("./evaluate_aliases.cjs"), input, links, file, "--split", "all"], { encoding: "utf8" });
  try {
    const a = { ...link("a"), source: "pulse_account" };
    fs.writeFileSync(input, JSON.stringify(corpus([row(a.barcode, 1), row(a.known, 2)])));
    fs.writeFileSync(links, JSON.stringify({ links: [a] }));
    const result = run(output);
    assert.equal(result.status, 0);
    assert.equal(fs.readFileSync(output, "utf8"), result.stdout);
    assert.equal(JSON.parse(result.stdout).results.holdout.queries, 1);
    assert.ok(!result.stdout.includes(a.barcode));
    assert.equal(run(links).status, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(links, "utf8")), { links: [a] });
    fs.writeFileSync(links, "invalid-private-marker");
    const bad = run(output);
    assert.equal(bad.status, 1);
    assert.doesNotMatch(bad.stdout + bad.stderr, /invalid-private-marker/);
  } finally {
    for (const file of [input, links, output]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});
