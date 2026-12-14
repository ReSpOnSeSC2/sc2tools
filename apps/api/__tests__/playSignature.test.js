// @ts-nocheck
"use strict";

const { sanitizePlaySignature } = require("../src/validation/playSignature");
const { validateGameRecord } = require("../src/validation/gameRecord");

// Deliberately small protocol-boundary examples, never player evidence.
function signature() {
  const slot = { slot: 4, set: 1, add: 1, recall: 3, doubleTap: 1,
    stealSet: 1, stealAdd: 0, clear: 0, firstUseSec: 4,
    recallIntervals: [1, 0, 0, 1, 0, 0] };
  const phaseSlot = { slot: 4, set: 1, add: 1, recall: 3,
    stealSet: 1, stealAdd: 0, clear: 0 };
  return {
    version: 2, windowSec: 600,
    controlGroups: {
      events: 5, activeSeconds: 170, slots: [slot],
      transitions: [{ from: 4, to: 4, count: 2 }],
      recallIntervals: [1, 0, 0, 1, 0, 0],
      phases: [{ startSec: 0, endSec: 120, events: 5, slots: [phaseSlot] }],
      commandFollowup: [{ slot: 4, commands: 2, queued: 1, rapidRepeat: 1,
        abilities: [{ name: "TrainMarine", count: 2 }] }],
    },
    actions: {
      activeSeconds: 170, events: 11, commands: 3, selectionChanges: 1,
      cameraMoves: 2, queuedCommands: 1, repeatCommands: 1,
      targetCommands: { none: 3, point: 0, unit: 0, data: 0 },
      actionIntervals: [1, 2, 2, 1, 2, 2], cameraIntervals: [0, 0, 0, 0, 0, 1],
      phases: [{ startSec: 0, endSec: 120, commands: 3,
        selectionChanges: 1, cameraMoves: 2, controlGroups: 5 }],
      abilityUsage: [{ name: "TrainMarine", count: 2 }],
    },
    build: { milestones: [{ name: "Barracks", atSec: 50 }] },
  };
}
function record(playSignature) {
  return { gameId: "boundary-test", date: "2026-09-05T00:00:00.000Z",
    result: "Victory", myRace: "Protoss", map: "Ultralove",
    opponent: { playSignature } };
}

test("version 2 survives both HTTP validation and private storage without loss", () => {
  const raw = signature();
  expect(validateGameRecord(record(raw)).valid).toBe(true);
  expect(sanitizePlaySignature(raw)).toEqual(raw);
  expect(sanitizePlaySignature(raw)).not.toBe(raw);
});

test("version 1 and optional version 2 evidence families remain supported", () => {
  for (const version of [1, 2]) {
    const value = { version, windowSec: 600, build: signature().build };
    expect(validateGameRecord(record(value)).valid).toBe(true);
    expect(sanitizePlaySignature(value)).toEqual(value);
  }
  const value = { version: 2, windowSec: 600, actions: signature().actions };
  expect(validateGameRecord(record(value)).valid).toBe(true);
  expect(sanitizePlaySignature(value)).toEqual(value);
});

test.each([-1, 0.5, 100000, NaN, Infinity, "5", null])(
  "invalid counts never become plausible evidence through clamping: %s", (value) => {
    const raw = signature();
    raw.actions.commands = value;
    expect(validateGameRecord(record(raw)).valid).toBe(false);
    expect(sanitizePlaySignature(raw)).toBeUndefined();
  },
);

test.each([
  (raw) => { raw.controlGroups.slots[0].slot = 10; },
  (raw) => { raw.controlGroups.slots[0].firstUseSec = 601; },
  (raw) => { raw.controlGroups.slots[0].stealSet = -1; },
  (raw) => { raw.actions.actionIntervals.push(0); },
  (raw) => { raw.actions.actionIntervals.pop(); },
  (raw) => { raw.actions.phases[0].startSec = 119; },
  (raw) => { raw.actions.abilityUsage[0].name = "X".repeat(65); },
  (raw) => { raw.controlGroups.phases = Array(4).fill(raw.controlGroups.phases[0]); },
  (raw) => { raw.controlGroups.commandFollowup = Array(11).fill(raw.controlGroups.commandFollowup[0]); },
  (raw) => { raw.controlGroups.commandFollowup[0].abilities = Array(7).fill({ name: "Attack", count: 1 }); },
  (raw) => { raw.controlGroups.slots.push({ ...raw.controlGroups.slots[0], set: 2 }); },
  (raw) => { raw.controlGroups.slots[0].stealSet = 2; },
  (raw) => { raw.controlGroups.events += 1; },
  (raw) => { raw.controlGroups.phases[0].endSec = 121; },
  (raw) => { raw.controlGroups.phases[0].events += 1; },
  (raw) => { raw.actions.repeatCommands = 4; },
])("bounds every nested evidence family: %#", (mutate) => {
  const raw = signature();
  mutate(raw);
  expect(validateGameRecord(record(raw)).valid).toBe(false);
  expect(sanitizePlaySignature(raw)).toBeUndefined();
});

test("direct import drops unknown properties without mutating known evidence", () => {
  const raw = signature();
  raw.actions.unbounded = "X".repeat(100000);
  raw.controlGroups.slots[0].physicalKey = "unknown";
  expect(validateGameRecord(record(raw)).valid).toBe(false);
  expect(sanitizePlaySignature(raw)).toEqual(signature());
  expect(raw.actions.unbounded).toHaveLength(100000);
});

function detailedSignature() {
  // Recall → targeted order → update → active selection → other command.
  return {
    version: 3, windowSec: 600,
    actions: {
      activeSeconds: 170, events: 9, commands: 3, repeatCommands: 1,
      cameraMoves: 4, queuedCommands: 0, selectionChanges: 1,
      targetCommands: { none: 1, point: 1, unit: 0, data: 0 },
      pace: { apm: 209.6, spm: 31.1, source: "sc2" },
      targeting: {
        point: 1, unit: 1, updates: 1, intervals: [1, 0, 0, 0, 0, 0],
        burstDistances: [0, 0, 1, 0, 0, 0],
      },
      flow: Array.from({ length: 25 }, (_, i) => Number([3, 18, 17, 14].includes(i))),
      rapidIntervals: [1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 1],
    },
    camera: {
      activeSeconds: 170, events: 4, saves: 0, returns: 0, positionUpdates: 4,
      slots: [], saveOrder: [], phases: [],
      screenJumps: 2, screenIntervals: [0, 0, 1, 0, 0, 0],
    },
  };
}

test("v3 pace, targeting, action flow and screen intervals survive both ingestion paths", () => {
  const value = detailedSignature();
  for (const pace of [value.actions.pace, { apm: 100, source: "events", spm: 0 }, { apm: 200, source: "sc2" }]) {
    value.actions.pace = pace;
    expect(validateGameRecord(record(value)).valid).toBe(true);
    expect(sanitizePlaySignature(value)).toEqual(value);
  }
  value.camera.screenJumps = 0;
  value.camera.screenIntervals.fill(0);
  expect(sanitizePlaySignature(value)).toEqual(value);
  value.actions.targeting.positions = [{ x: 1, y: 2 }];
  expect(validateGameRecord(record(value)).valid).toBe(false);
  expect(sanitizePlaySignature(value).actions.targeting).not.toHaveProperty("positions");
});

test("the uploader perspective uses the same validated contract, including semantic checks", () => {
  const game = { ...record(signature()), myPlaySignature: detailedSignature(),
    myDisplayName: "ExamplePlayer", playSignatureSha256: "a".repeat(64) };
  expect(validateGameRecord(game)).toEqual({ valid: true, value: game });
  for (const patch of [
    { myDisplayName: "a".repeat(81) }, { myDisplayName: "a\nb" },
    { playSignatureSha256: "not-an-archive-hash" }, { myPlaySignature: { arbitrary: true } },
  ]) expect(validateGameRecord({ ...game, ...patch }).valid).toBe(false);
  game.myPlaySignature.actions.targeting.updates = 2;
  const rejected = validateGameRecord(game);
  expect(rejected.valid).toBe(false);
  expect(rejected.errors[0]).toContain("/myPlaySignature");
});

test.each([
  ["unsupported pace source", (a) => { a.pace.source = "uploader"; }],
  ["zero APM", (a) => { a.pace.apm = 0; }],
  ["unbounded APM", (a) => { a.pace.apm = 5001; }],
  ["negative SPM", (a) => { a.pace.spm = -1; }],
  ["nonfinite SPM", (a) => { a.pace.spm = Infinity; }],
  ["missing target totals", (a) => { delete a.targetCommands; }],
  ["missing full point order", (a) => { a.targeting.point = 0; a.targeting.unit = 2; }],
  ["too many full commands", (a) => { a.targetCommands.none = 2; }],
  ["update count mismatch", (a) => { a.targeting.updates = 2; }],
  ["invalid target rhythm", (a) => { a.targeting.intervals[0] = 2; }],
  ["distance without rapid gap", (a) => { a.targeting.intervals.reverse(); }],
  ["unbounded distance bins", (a) => { a.targeting.burstDistances.push(1); }],
  ["missing logical transitions", (a) => { delete a.flow; }],
  ["missing rapid intervals", (a) => { delete a.rapidIntervals; }],
  ["unbounded transition matrix", (a) => { a.flow.push(0); }],
  ["incomplete timing bins", (a) => { a.rapidIntervals.pop(); }],
  ["excess rapid intervals", (a) => { a.rapidIntervals[0] = 2; }],
  ["impossible transition count", (a) => { a.flow[0] = 1; }],
  ["impossible incoming order count", (a) => { a.flow[17] = 0; a.flow[19] = 1; }],
  ["impossible outgoing order count", (a) => { a.flow[17] = 0; a.flow[12] = 1; }],
  ["missing screen count", (_, c) => { delete c.screenJumps; }],
  ["missing screen intervals", (_, c) => { delete c.screenIntervals; }],
  ["impossible screen count", (_, c) => { c.screenJumps = 4; c.screenIntervals[2] = 3; }],
  ["impossible screen intervals", (_, c) => { c.screenIntervals[1] = 1; }],
])("rejects invalid detailed evidence: %s", (_label, mutate) => {
  const value = detailedSignature();
  mutate(value.actions, value.camera);
  expect(validateGameRecord(record(value)).valid).toBe(false);
  expect(sanitizePlaySignature(value)).toBeUndefined();
});
