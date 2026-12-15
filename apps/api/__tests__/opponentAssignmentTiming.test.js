"use strict";

const { recordAssignmentTiming, newAssignmentTiming, findAssignmentTiming,
  preferAssignmentTiming } = require("../src/services/opponentAssignmentTiming");
const { assessCandidates } = require("../src/services/opponentIdentityMatcher");

/** @param {number[]} [slots] @param {number[]} [frames] @param {number[]} [camera]
 * @param {string} [type] */
function example(slots = [1, 3, 0], frames = [89, 93, 96], camera = [4, 0, 1, 2, 5, 6], type = "SCV") {
  const changes = slots.map((slot, i) => ({
    slot, action: "set", atSec: Math.round(frames[i] / 22.4 * 1000) / 1000, types: [type],
  }));
  const openingSequence = changes.map(({ slot, action, atSec }) =>
    ({ slot, action, atSec, units: [{ name: type, count: 1 }] }));
  return {
    signature: { version: 3, camera: { events: 20, saveOrder: camera },
      controlGroups: { openingSequence, membershipCoverage: {
        selectionErrors: 0, assignments: 3, decodedAssignments: 3,
      } } },
    timeline: {
      opening: frames.map((frame, i) => [frame, 10 + slots[i]]), changes,
      sharedGroups: [2, 3].map(n => ({ type, atSec: changes[n - 1].atSec, slots: slots.slice(0, n).sort() })),
    },
  };
}

/** @param {...ReturnType<typeof example>} games */
function profile(...games) {
  const assignmentTiming = newAssignmentTiming();
  for (const g of games) recordAssignmentTiming(assignmentTiming, g.signature, g.timeline);
  return { assignmentTiming };
}

const target = profile(example());
const moved = example([9, 6, 2], [120, 125, 127], [7, 0, 1, 2, 5, 6]);
const different = example([9, 6, 2], [120, 126, 129]);
const filler = Array.from({ length: 99 }, () => profile(different));
const reference = profile(moved, moved);

test("the same verified unit can move to other slots with both gaps within a frame", () => {
  const match = findAssignmentTiming(target, [...filler, reference]);
  expect(match?.profile).toBe(reference);
  expect(match?.evidence).toEqual({
    profiles: 1, compared: 100, unitType: "SCV",
    target: { slots: [1, 3, 0], gapsMs: [179, 134], cameraOrder: [4, 0, 1, 2, 5, 6], games: 1 },
    candidate: { slots: [9, 6, 2], gapsMs: [223, 90], cameraOrder: [7, 0, 1, 2, 5, 6], games: 2 },
  });
});

test("another unit, missing coverage, contradictory timing or different cameras do not qualify", () => {
  const noTimeline = newAssignmentTiming();
  recordAssignmentTiming(noTimeline, moved.signature, null);
  expect(noTimeline.measured).toBe(0);
  for (const game of [
    different, example(undefined, undefined, undefined, "Marine"),
    example(undefined, [12, 13, 40]), example(undefined, [12, 12, 15]),
    example(undefined, [1343, 1347, 1350]), example([8, 1, 8]),
    example(undefined, undefined, [7, 3, 1, 2, 5, 6]), example(undefined, undefined, [4, 0, 1, 2, 5]),
    example(undefined, undefined, [7, 7, 1, 2, 5, 6]),
  ]) expect(findAssignmentTiming(target, [...filler, profile(game)])).toBeNull();
});

test("a pair, late triple, mixed selection, unknown gap, or different logical input breaks proof", () => {
  const cases = Array.from({ length: 10 }, () => example());
  cases[0].timeline.sharedGroups.pop();
  cases[1].timeline.sharedGroups[1].atSec += 1;
  cases[2].signature.controlGroups.openingSequence[1].units[0].count++;
  cases[3].timeline.changes[1].types.push("Marine");
  cases[4].timeline.opening.splice(1, 0, [90, 58]);
  cases[5].timeline.changes.splice(1, 0, { slot: 7, action: "unknown", atSec: 4.05, types: [] });
  cases[6].signature.controlGroups.openingSequence[1].action = "recall";
  cases[7].signature.controlGroups.membershipCoverage.selectionErrors++;
  cases[8].timeline.sharedGroups[0].type = "Probe";
  cases[9].timeline.opening[0][0]--;
  for (const sample of cases) expect(profile(sample).assignmentTiming.patterns.size).toBe(0);
});

test("rejects collisions, small samples, rare outliers and cross-game combinations", () => {
  const opposite = example(undefined, undefined, [0, 2, 4, 6, 5]);
  for (const refs of [
    [reference], [...filler, reference, profile(moved)], [...filler, reference, ...Array(101).fill(profile())],
    [...filler, profile(opposite, different)], [...filler, profile(moved, different, different)],
  ]) expect(findAssignmentTiming(target, refs)).toBeNull();
  expect(findAssignmentTiming(profile(example(), different, different), [...filler, reference])).toBeNull();
});

test("promotion preserves scores, respects competing rules and withholds a live lead", () => {
  const match = { rankScore: 0.5, evidence: { assignmentTiming: {} } };
  const rows = [{ rankScore: 0.9, evidence: {} }, match];
  preferAssignmentTiming(rows);
  expect(rows[0]).toMatchObject({ assignmentTimingPriority: true, rankScore: 0.5 });
  expect(assessCandidates(rows, false)).toMatchObject({ status: "ambiguous", gap: null });
  for (const top of [{ routinePriority: true }, { shortOpening: true }, { evidence: { assignmentTiming: {} } }]) {
    const candidates = [top, match];
    preferAssignmentTiming(candidates);
    expect(candidates[0]).toBe(top);
  }
});
