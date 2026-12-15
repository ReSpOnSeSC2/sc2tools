// @ts-nocheck
"use strict";

const { assessMatchQuality } = require("../src/services/opponentMatchQuality");

function report(rankScore = 0.48, patternMatch = 0.71) {
  return {
    rankScore, patternMatch, confidence: "medium", caveats: [],
    evidence: {
      controlGroups: { targetSamples: 2, candidateSamples: 3, score: 0.65 },
      actions: { targetSamples: 2, candidateSamples: 3, score: 0.80 },
    },
  };
}

const tie = { status: "ambiguous", gap: 0.028, reason: "Several players have similar habits." };
function assess(rows, separation = tie, ranks = rows.map(row => row.rankScore), games = 2) {
  return assessMatchQuality(rows, separation, new Map(ranks.map((score, i) => [String(i), score])), games);
}

test("the same 2.8 point separation can be a close tie or a list of weak matches", () => {
  const close = [report(0.60, 0.75), report(0.572, 0.76)];
  expect(assess(close)).toEqual({ ...tie, matchQuality: "close" });
  const weak = [report(0.49), report(0.462), report(0.43), report(0.4), report(0.39)];
  expect(assess(weak)).toMatchObject({ status: "insufficient", gap: null, matchQuality: "unlikely",
    reason: expect.stringContaining("likely has no other recognizable account") });
  expect(weak.map(row => row.rankScore)).toEqual([0.49, 0.462, 0.43, 0.4, 0.39]);
  expect(weak.every(row => row.confidence === "low")).toBe(true);
});

test("an MMR and replay-date tie-break cannot make a borderline score close", () => {
  const row = { ...report(0.605, 0.80), gameplayRank: 0.595, contextBonus: 0.01 };
  expect(assess([row]).matchQuality).toBe("inconclusive");
});

test("even a hidden or unadjusted comparison vetoes a likely missing account", () => {
  const rows = Array.from({ length: 6 }, () => report());
  expect(assess(rows, tie, [0.50]).matchQuality).toBe("inconclusive");
  expect(assess(rows, tie, []).matchQuality).toBe("inconclusive");
  rows[5].patternMatch = 0.75;
  expect(assess(rows).matchQuality).toBe("inconclusive");
});

test.each([
  ["borderline rank", r => { r.rankScore = 0.50; }],
  ["short opening", r => { r.shortOpening = true; }],
  ["routine", r => { r.routineMatch = true; }],
  ["promoted routine", r => { r.routinePriority = true; }],
  ["timing", r => { r.evidence.assignmentTiming = {}; }],
  ["missing actions", r => { delete r.evidence.actions; }],
  ["only one assignment game", r => { r.evidence.controlGroups.targetSamples = 1; }],
  ["only one action game", r => { r.evidence.actions.targetSamples = 1; }],
  ["partial comparison", r => r.caveats.push("partial_mechanics")],
  ["sparse actions", r => r.caveats.push("sparse_action_events")],
])("%s cannot justify an absence verdict", (_, change) => {
  const row = report();
  change(row);
  expect(assess([row])).toMatchObject({ matchQuality: "inconclusive" });
});

test("a relative lead cannot compensate for low absolute similarity or missing measurements", () => {
  const lead = { status: "lead", gap: 0.16 };
  const winner = report(0.60, 0.75);
  expect(assess([winner], lead)).toMatchObject({ matchQuality: "close", status: "lead" });
  expect(assess([winner], lead, [0.60], 1)).toMatchObject({ matchQuality: "inconclusive", status: "insufficient" });
  for (const row of [report(0.599, 0.85), report(0.72, 0.749)]) {
    expect(assess([row], lead)).toMatchObject({ matchQuality: "inconclusive", status: "insufficient" });
  }
  winner.evidence.controlGroups.score = 0.649;
  expect(assess([winner], lead).status).toBe("insufficient");
  winner.evidence.controlGroups.score = 0.75;
  winner.evidence.actions.score = 0.799;
  expect(assess([winner], lead).status).toBe("insufficient");
});
