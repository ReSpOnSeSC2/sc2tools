"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateCorpus, partition, prepareGroups, summarize } = require("./evaluate_corpus.cjs");

// Tiny protocol fixtures exercise the audit mechanics only. These tests
// contain no player evidence and never contribute to the evaluation corpus.
const digest = (n) => n.toString(16).padStart(64, "0");
const corpus = (rows) => ({ source: "real_sc2_replays", rows });
function row(account, replay, race = "Terran") {
  return {
    label: digest(account), replayHash: digest(replay), timestamp: 1_700_000_000 + replay,
    durationSec: 600, race, facingRace: "Terran",
    signature: {
      version: 1, windowSec: 600,
      controlGroups: {
        activeSeconds: 600, events: 100,
        slots: [{ slot: 1, set: 1, add: 0, recall: 99, doubleTap: 3 }],
      },
    },
  };
}

test("excludes held-out hashes globally, even from the other player's profile", () => {
  const rows = [row(1, 30), row(1, 2), row(2, 30), row(2, 40), row(3, 1)];
  const { groups } = prepareGroups(rows);
  const { queries, references, heldout } = partition(groups, 1);
  assert.equal(queries.length, 2);
  assert.deepEqual(heldout, new Set([digest(30), digest(40)]));
  assert.deepEqual([...references.values()].flat().map((game) => game.gameId), [digest(2), digest(1)]);
  const report = evaluateCorpus(corpus(rows));
  assert.equal(report.queriesWithoutDisjointReference, 1);
  assert.equal(report.evaluatedQueries, 1);
});

test("multi-replay holdout uses newest targets, caps references and separates races", () => {
  const rows = Array.from({ length: 30 }, (_, i) => row(1, i + 1));
  rows.push(row(1, 31, "Zerg"), row(2, 32, "Zerg"));
  const { groups } = prepareGroups(rows);
  const { queries } = partition(groups, 3);
  assert.deepEqual(queries[0].targets.map((target) => target.replayHash), [30, 29, 28].map(digest));
  const report = evaluateCorpus(corpus(rows), 3);
  assert.equal(report.results[0].referenceGames, 24);
  assert.equal(report.byRace.Terran.evaluatedQueries, 1);
  assert.equal(report.byRace.Zerg.evaluatedQueries, 0);
  assert.equal(report.results[0].sameRaceProfiles, 1);
  assert.equal(report.results[0].unknown, null);
  assert.equal(report.unknownLeadRate, null);
});

test("low activity is removed before choosing the newest game and counting references", () => {
  const idle = replay => ({ ...row(1, replay), signature: { version: 3, windowSec: 600, actions: {
    activeSeconds: 600, events: 25, commands: 5, selectionChanges: 1, cameraMoves: 19,
    repeatCommands: 0, queuedCommands: 0,
  } } });
  const rows = [row(1, 1), idle(2), row(1, 3), idle(4)];
  const { groups } = prepareGroups(rows);
  const { queries, references } = partition(groups, 1);
  assert.equal(queries[0].targets[0].replayHash, digest(3));
  assert.deepEqual(references.get(queries[0].label).map(g => g.gameId), [digest(1)]);
  assert.equal(evaluateCorpus(corpus(rows), 2).evaluatedQueries, 0);
});

test("temporal comparison excludes future opponents before capping each profile", () => {
  const rows = [
    row(1, 2), row(1, 3), row(2, 1), row(3, 4),
    ...Array.from({ length: 30 }, (_, i) => row(2, i + 5)),
  ];
  const all = evaluateCorpus(corpus(rows));
  const earlier = evaluateCorpus(corpus(rows), 1, true);
  assert.equal(all.results[0].sameRaceProfiles, 3);
  assert.equal(all.results[0].unknown.best.referenceGames, 24);
  assert.equal(earlier.results[0].sameRaceProfiles, 2);
  assert.equal(earlier.results[0].unknown.best.referenceGames, 1);
});

test("runs the production scorer with and without the known profile", () => {
  const rows = [row(1, 3), row(1, 2), row(1, 1), row(2, 4)];
  const report = evaluateCorpus(corpus(rows));
  assert.equal(report.evaluatedQueries, 1);
  assert.equal(report.byReferenceGames.two.evaluatedQueries, 1);
  assert.equal(report.unknownQueries, 1);
  assert.equal(report.unknownLeads, 0);
  assert.equal(report.knownLeads, 0);
  assert.equal(report.leadPrecision, null);
  const [result] = report.results;
  assert.equal(result.known.best.referenceGames, 2);
  assert.equal(result.known.gap, 0);
  assert.equal(result.unknown.best.referenceGames, 1);
  assert.equal(result.unknown.gap, null);
  assert.equal(result.unknown.best.components.controlGroups, 1);
  assert.equal(report.screenRecallAt64, 1); // The production screen maps v1 slots to its common format.
});

test("first-stage recall uses same-race screens independently of display ranking", () => {
  const rows = [row(1, 1), row(1, 2), row(2, 3), row(3, 4, "Zerg")];
  for (const item of rows) item.signature.version = 2;
  rows[2].signature.controlGroups.slots[0].slot = 8;
  const report = evaluateCorpus(corpus(rows));
  assert.equal(report.screenRecallAt1, 1);
  assert.equal(report.screenRecallAt64, 1);
  assert.equal(report.results[0].screenedProfiles, 2);
  assert.equal(report.poolsOver64, 0);
});

test("screens every reference before capping the detailed scoring history", () => {
  const rows = Array.from({ length: 55 }, (_, index) => row(1, index + 1));
  // Older games and the target favor slot 1, the latest 24 references slot 8.
  for (const item of rows.slice(30, 54)) item.signature.controlGroups.slots[0].slot = 8;
  const mixed = row(2, 1_000);
  mixed.signature.controlGroups.slots = [
    { slot: 1, set: 1, add: 0, recall: 49, doubleTap: 1 },
    { slot: 8, set: 1, add: 0, recall: 49, doubleTap: 1 },
  ];
  const [result] = evaluateCorpus(corpus([...rows, mixed])).results;
  assert.equal(result.referenceGames, 24);
  assert.equal(result.screenedProfiles, 2);
  assert.equal(result.screenRank, 1);
});

test("counts retrieval, lead precision, coverage and unknown leads independently", () => {
  const lead = { status: "lead" };
  const abstain = { status: "insufficient" };
  const metrics = summarize([
    { rank: 1, known: lead, unknown: abstain },
    { rank: 2, known: lead, unknown: lead },
    { rank: 1, known: abstain, unknown: null },
    { rank: null, known: abstain, unknown: { status: "no_candidates" } },
  ]);
  assert.equal(metrics.top1, 2);
  assert.equal(metrics.top5, 3);
  assert.equal(metrics.knownLeads, 2);
  assert.equal(metrics.wrongLeads, 1);
  assert.equal(metrics.leadPrecision, 0.5);
  assert.equal(metrics.leadCoverage, 0.5);
  assert.equal(metrics.unknownLeadRate, 1 / 3);
});

test("duplicate copies and invalid signatures never create a reference", () => {
  const invalid = row(1, 2);
  invalid.signature.nonContractField = true;
  const report = evaluateCorpus(corpus([row(1, 1), row(1, 1), invalid]));
  assert.equal(report.duplicateRows, 1);
  assert.equal(report.invalidSignatures, 1);
  assert.equal(report.validRows, 1);
  assert.equal(report.evaluatedQueries, 0);
  assert.equal(report.top1RetrievalRate, null);
});

test("rejects ambiguous account timestamps, inconsistent hashes and malformed labels", () => {
  const base = row(1, 2);
  assert.throws(() => prepareGroups([base, { ...base, replayHash: digest(3) }]), /duplicate match/);
  assert.throws(() => prepareGroups([base, { ...base, race: "Zerg" }]), /Conflicting rows/);
  assert.throws(() => prepareGroups([base, { ...row(2, 2), timestamp: 42 }]), /Conflicting timestamps/);
  assert.throws(() => prepareGroups([{ ...base, label: "" }]), /Invalid replay metadata/);
  assert.throws(() => evaluateCorpus(corpus([base]), 0), /target-games/);
  assert.throws(() => evaluateCorpus(corpus([base]), 21), /target-games/);
});
