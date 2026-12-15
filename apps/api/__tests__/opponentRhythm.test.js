"use strict";

const {
  newRhythm, recordRhythm, finishRhythm, compareRhythm, rhythmDistances, rhythmKeys,
} = require("../src/services/opponentRhythm");

function replay(slot = 3) {
  const slots = [{ slot, set: 5, add: 3, stealSet: 2, stealAdd: 1, recall: 30,
    doubleTap: 5, firstUseSec: 10, recallIntervals: [5, 4, 3, 8, 1, 9] }];
  return {
    version: 3,
    actions: {
      activeSeconds: 300, actionIntervals: [10, 5, 4, 3, 3, 5],
      rapidIntervals: [1, 20, 3, 1, 20, 4, 1, 20, 5, 1, 20, 3],
      commands: 100, queuedCommands: 10, repeatCommands: 3, flow: Array(25).fill(2),
    },
    controlGroups: {
      slots, phases: [{ endSec: 120, slots }], openingSequence: [{ action: "set", slot }],
      transitions: [{ from: 1, to: slot, count: 4 }], commandFollowup: [{ slot, commands: 5 }],
    },
    camera: { events: 5, saves: 2, saveOrder: [0, 2], screenIntervals: [3, 5, 2, 1, 3, 6] },
  };
}

/** @param {...Record<string, any>} rows */
function profile(...rows) {
  const state = newRhythm();
  for (const row of rows) recordRhythm(state, row);
  return finishRhythm(state);
}

test("separates fast input peaks, queued orders, group habits and camera save order", () => {
  const a = profile(replay());
  const changed = replay();
  changed.actions.rapidIntervals.reverse();
  changed.actions.queuedCommands = 80;
  changed.camera.saveOrder.reverse();
  const b = profile(changed), c = profile(replay(5));
  const dist = rhythmDistances(a, b);
  for (const key of ["rapid", "burstShape", "queued", "saveOrder"]) {
    expect(dist[rhythmKeys.indexOf(key)]).toBeGreaterThan(0);
  }
  const shifted = rhythmDistances(a, c);
  expect(shifted[rhythmKeys.indexOf("slotIntervals")]).toBeCloseTo(1);
  expect(shifted[rhythmKeys.indexOf("sorted")]).toBe(0);
  expect(compareRhythm(a, b)).toEqual(compareRhythm(b, a));
  expect(compareRhythm(a, b)).toBeLessThan(compareRhythm(a, a) ?? 0);
  expect(compareRhythm(a, c)).toBeLessThan(compareRhythm(a, a) ?? 0);
});

test("ignores identity, build, replay metadata and unsupported or empty observations", () => {
  const a = profile(replay());
  expect(profile({ ...replay(), name: "name", account: 1, timestamp: 42, build: { milestones: [] } })).toEqual(a);
  const missing = profile({}, { ...replay(), version: 2 },
    { version: 3, actions: { activeSeconds: 20, rapidIntervals: Array(12).fill(0) } });
  expect(compareRhythm(missing, a)).toBeNull();
  expect(compareRhythm(newRhythm(), a)).toBeNull();
  expect(compareRhythm(a, a)).toBeLessThan(1);
});

test("distinguishes a measured game without camera saves from missing camera evidence", () => {
  const noSaves = profile({ version: 3, camera: { activeSeconds: 300, events: 100, saves: 0 } });
  const unseen = profile({ version: 3, camera: { activeSeconds: 300, events: 0, saves: 0 } });
  expect(compareRhythm(noSaves, unseen)).toBeNull();
  expect(compareRhythm(noSaves, noSaves)).toBeGreaterThan(0);
});

test("normalizes per game, bounds memory and seals a profile only once", () => {
  const state = newRhythm();
  const left = replay(), right = replay();
  left.actions.actionIntervals = [1, 0, 0, 0, 0, 0];
  right.actions.actionIntervals = [0, 8000, 0, 0, 0, 0];
  for (let i = 0; i < 100; i++) {
    recordRhythm(state, left);
    recordRhythm(state, right);
  }
  const done = finishRhythm(state);
  const mixed = replay();
  mixed.actions.actionIntervals = [1, 1, 0, 0, 0, 0];
  expect(rhythmDistances(done, profile(mixed))[rhythmKeys.indexOf("cadence")]).toBeCloseTo(0, 8);
  const copy = done.slice();
  recordRhythm(state, replay(4));
  expect(finishRhythm(state)).toEqual(copy);
  expect(state.byteLength).toBeLessThan(4096);
});
