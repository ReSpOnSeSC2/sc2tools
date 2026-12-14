"use strict";

const {
  screenVector, centerVectors, screenDistance,
} = require("../src/services/opponentFingerprintScreen");

// Minimal channel fixtures, not game records or user evidence.
function signature(slot = 2, scale = 1) {
  return {
    version: 3,
    controlGroups: {
      activeSeconds: 240,
      slots: [{
        slot, recall: scale * 80, set: scale * 2, add: scale, stealSet: 0,
        recallIntervals: [10, 20, 30, 10, 5, 4].map((n) => n * scale),
      }],
      phases: [{ startSec: 0, endSec: 120, slots: [{ slot, recall: scale * 44 }] }],
    },
    camera: {
      events: scale * 200, saves: 1, slots: [{ slot: 1, saves: 1, returns: scale * 10 }],
      screenIntervals: [0, 0, 2, 3, 4, 0],
    },
    actions: {
      actionIntervals: [0, 40, 10, 6, 2, 1],
      cameraIntervals: [10, 30, 40, 2, 1, 0],
      flow: [10, ...Array(24).fill(0)],
      rapidIntervals: [...Array(11).fill(0), 10],
      targeting: { intervals: [0, 10, 4, 2, 1, 0] },
    },
  };
}

/** @param {Record<string, any>} input */
function vector(input) {
  const result = screenVector(input);
  if (!result) throw new Error("Expected a measured vector");
  return result;
}

test("normalizes each replay and weights low-volume and high-volume games equally", () => {
  const a = vector(signature(2));
  const b = vector(signature(5, 20));
  expect(a).toHaveLength(168);
  expect(a).toEqual(vector(signature(2, 20)));
  const center = centerVectors([a, b]);
  if (!center) throw new Error("Expected two measured replays");
  expect(center[2]).toBe(0.5);
  expect(center[5]).toBe(0.5);
  expect(screenDistance(a, a)).toBe(0);
  expect(screenDistance(a, b)).toBeGreaterThan(0.5);
  expect(screenDistance(a, center)).toBeCloseTo(screenDistance(center, b));
});

test("distinguishes recall rhythm, bookmark choices, flow and target timing", () => {
  const base = vector(signature());
  const rhythm = signature();
  rhythm.controlGroups.slots[0].recallIntervals.reverse();
  const camera = signature();
  camera.camera.slots[0].slot = 4;
  const flow = signature();
  flow.actions.flow.reverse();
  const targeting = signature();
  targeting.actions.targeting.intervals.reverse();
  for (const altered of [rhythm, camera, flow, targeting]) {
    expect(screenDistance(base, vector(altered))).toBeGreaterThan(0);
  }
});

test("separates absent channels from observed zero saves and discounts sparse lookalikes", () => {
  const a = signature();
  const complete = vector(a);
  const sparse = vector({ version: 2, actions: { actionIntervals: a.actions.actionIntervals } });
  const noSaves = vector({ ...a, camera: { ...a.camera, slots: [], saves: 0 } });
  const legacy = vector({ version: 2, controlGroups: a.controlGroups, actions: a.actions });
  expect(sparse).toContain(-1);
  expect(centerVectors([complete, sparse])).toEqual(complete);
  expect(screenDistance(complete, noSaves)).toBeGreaterThan(0);
  expect(screenDistance(complete, legacy)).toBe(0);
  expect(screenDistance(complete, sparse)).toBeGreaterThan(0.3);
  expect(screenDistance(sparse, complete)).toBe(screenDistance(complete, sparse));
});

test("excludes unsafe v2 steals, build-only data, malformed channels and unmeasured profiles", () => {
  const a = signature();
  a.controlGroups.slots[0].stealSet = 1;
  expect(screenVector(a)).not.toBeNull();
  expect(screenVector({ ...a, version: 2 })).toBeNull();
  expect(screenVector({ ...a, version: 1 })).toBeNull();
  expect(screenVector({ version: 3, build: {} })).toBeNull();
  expect(screenVector({ version: 3, actions: { flow: [3, 4] } })).toBeNull();
  expect(screenVector({ version: 3, controlGroups: { slots: [null, { slot: 12, set: 1 }] } })).toBeNull();
  expect(centerVectors([])).toBeNull();
  expect(centerVectors([Array(168).fill(-1)])).toBeNull();
  expect(centerVectors([Array(168).fill(0)])).toBeNull();
});

test("rejects incompatible vectors and non-overlapping channels", () => {
  const a = signature();
  const actions = vector({ version: 3, actions: a.actions });
  const groups = vector({ version: 3, controlGroups: a.controlGroups });
  expect(screenDistance(actions, groups)).toBe(Infinity);
  expect(screenDistance(groups, [1])).toBe(Infinity);
  expect(screenDistance(groups, Array(168).fill(0))).toBe(Infinity);
  const invalid = [...groups];
  invalid[0] = NaN;
  expect(screenDistance(groups, invalid)).toBe(Infinity);
});
