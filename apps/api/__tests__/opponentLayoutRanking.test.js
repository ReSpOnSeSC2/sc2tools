"use strict";

const { layoutRank } = require("../src/services/opponentLayoutRanking");
const { assessCandidates } = require("../src/services/opponentIdentityMatcher");

function replay(unit = "Probe", time = 4, reverse = false) {
  const steps = [unit, "Nexus"].map((name, slot) => ({
    slot, action: "set", atSec: time + slot, units: [{ name, count: 1 }],
  }));
  return { opponent: { playSignature: { version: 3, controlGroups: {
    membershipCoverage: { assignments: 2, decodedAssignments: 2 },
    unitAssignments: steps.map(s => ({ slot: s.slot, firstAssignment: s, unitTypes: s.units })),
    openingSequence: [...steps],
  }, camera: {
    events: 40, saveOrder: reverse ? [1, 0] : [0, 1],
    slots: steps.map(s => ({ slot: s.slot, firstSaveSec: s.atSec, firstReturnSec: s.atSec + 10 })),
  } } } };
}

/** @param {ReturnType<typeof replay>} game */
function rank(game, n = 2) {
  return layoutRank(0.48, 0.5, null, null, [replay()], Array(n).fill(game));
}

test("compares unit types, assignment timing, group order and camera setup independently", () => {
  const match = rank(replay());
  expect(match).toBeCloseTo(0.48 + 0.01 * (7 + 1 / 3), 8);
  expect(rank(replay("Zealot"))).toBeLessThan(match);
  expect(rank(replay("Probe", 40))).toBeLessThan(match);
  expect(rank(replay("Probe", 4, true))).toBeLessThan(match);
  const reordered = replay();
  reordered.opponent.playSignature.controlGroups.openingSequence.reverse();
  expect(rank(reordered)).toBeLessThan(match);
});

test("ignores recalls, unreliable membership and identity metadata", () => {
  const game = replay();
  const groups = game.opponent.playSignature.controlGroups;
  groups.openingSequence.unshift({ ...groups.openingSequence[0], action: "recall", atSec: 1 });
  Object.assign(game.opponent, { displayName: "Unrelated", pulseId: "another" });
  expect(rank(game)).toEqual(rank(replay()));
  groups.membershipCoverage.decodedAssignments = 1;
  expect(rank(game)).toBeCloseTo(0.5, 8); // Only the two camera families remain.
});

test("keeps missing data neutral and limits repetition and the maximum profile size", () => {
  expect(layoutRank(0.48, 0.5, null, null, [{}], [{}, {}])).toBe(0.48);
  expect(rank(replay(), 1)).toBe(0.48);
  expect(rank(replay(), 4)).toBeCloseTo(0.48 + 0.75 * (rank(replay()) - 0.48), 8);
  expect(rank(replay(), 25)).toEqual(rank(replay(), 24));
});

test("retains measured zero, ignores unmeasured dimensions, and scales interval overlap", () => {
  const actions = { dimensions: [{ key: "flow", score: 0.9 }, { key: "apm", score: 0 }, { key: "spm", score: null }] };
  const expected = 0.48 + 0.02 * ((0.7 - 0.5) / 6 - 0.5 / 5);
  expect(layoutRank(0.48, 0.5, null, actions, [{}], [{}])).toBeCloseTo(expected, 9);
});

test.each([
  [0.93, 0.78, "lead"],
  [0.83, 0.82, "ambiguous"],
  [0.81, 0.83, "ambiguous"],
  [0.78, 0.70, "insufficient"],
])("a rank adjustment cannot create a lead from original scores %f and %f", (a, b, expected) => {
  const best = {
    patternMatch: 0.92, rankScore: 0.87, baseRankScore: a, evidenceQuality: 0.9, confidence: "high", caveats: [],
    evidence: { controlGroups: { score: 0.88, candidateSamples: 5 }, actions: { score: 0.95, candidateSamples: 5 } },
  };
  const rival = { ...best, caveats: [], rankScore: 0.77, baseRankScore: b,
    evidence: { controlGroups: { score: 0.75, candidateSamples: 5 }, actions: { score: 0.85, candidateSamples: 5 } } };
  expect(assessCandidates([best, rival], false)).toMatchObject({ status: expected, gap: 0.1 });
  if (expected === "ambiguous") {
    expect(best.confidence).toBe("medium");
    expect(best.caveats).toEqual(["ambiguous_candidates"]);
  }
});
