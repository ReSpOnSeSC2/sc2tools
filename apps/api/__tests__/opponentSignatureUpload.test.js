// @ts-nocheck
"use strict";

const { canonicalBuildMilestone, enrichUploadedPlaySignature } = require("../src/services/opponentSignatureUpload");
const { sanitizePlaySignature } = require("../src/validation/playSignature");

function upload() {
  const signature = {
    version: 3, windowSec: 600,
    actions: { activeSeconds: 50, events: 42, commands: 20, selectionChanges: 10,
      cameraMoves: 12, queuedCommands: 3, repeatCommands: 2 },
    build: { milestones: [{ atSec: 0, name: "RewardDanceOracle" }, { atSec: 0, name: "BeaconArmy" }] },
  };
  const slim = { durationSec: 50, playerCount: 2, apm: 432, "opponent.playSignature": signature };
  const heavy = {
    oppBuildLog: [
      "[0:00] Overlord", "[0:01] Nexus", "[0:13] BeaconScout", "[0:15] SCV", "[0:18] SprayProtoss",
      "[0:21] Pylon", "[0:28] Pylon", "[0:31] Pylon", "[0:41] Gateway", "[0:61] Invalid",
      "[10:01] VoidRay",
    ],
    apmCurve: { v: 3, has_data: true, window_sec: 30, players: [
      { pid: 2, is_me: false, avg_apm_source: "sc2", avg_apm: 200, samples: [
        { t: 0, apm: 300, spm: 50 }, { t: 30, apm: 100, spm: 15 },
      ] },
      { pid: 1, is_me: true, avg_apm_source: "sc2", avg_apm: 432 },
    ] },
  };
  return { signature, slim, heavy };
}

test("recovers old v3 evidence from this upload without copying player names, samples or coordinates", () => {
  const { slim, heavy, signature } = upload();
  const original = structuredClone(heavy);
  enrichUploadedPlaySignature(slim, heavy);
  expect(signature.actions.pace).toEqual({ apm: 200, spm: 32.7, source: "sc2" });
  expect(signature.build.milestones).toEqual([
    { atSec: 20, name: "Pylon" }, { atSec: 30, name: "Pylon" }, { atSec: 40, name: "Gateway" },
  ]);
  expect(signature.actions.targeting).toBeUndefined();
  expect(sanitizePlaySignature(signature)).toEqual(signature);
  expect(heavy).toEqual(original);
});

test("retains usable agent evidence and accepts supported build prefixes", () => {
  const { slim, heavy, signature } = upload();
  signature.actions.pace = { apm: 134, source: "events" };
  signature.build = { milestones: [{ atSec: 40, name: "BuildFleetBeacon" }] };
  const before = structuredClone(signature);
  enrichUploadedPlaySignature(slim, heavy);
  expect(signature).toEqual(before);
  expect(canonicalBuildMilestone("BuildFleetBeacon", 40)).toBe("fleetbeacon");
  expect(canonicalBuildMilestone("TrainProbe", 40)).toBe("");
  expect(canonicalBuildMilestone("BeaconArmy", 40)).toBe("");
});

test.each([
  (curve) => { curve.v = 1; },
  (curve) => { curve.has_data = false; },
  (curve) => { curve.players[0].is_me = true; },
  (curve) => { curve.players[0].pid = 1; },
  (curve) => { curve.players[0].avg_apm_source = "user"; },
  (curve) => { curve.players[0].avg_apm = 5001; },
  (curve) => { curve.players[0].avg_apm = Infinity; },
  (curve) => { curve.players[1] = null; },
  (curve) => { curve.players.push(curve.players[1]); },
])("never guesses an opponent pace from ambiguous or untrusted input %#", (mutate) => {
  const { slim, heavy, signature } = upload();
  mutate(heavy.apmCurve);
  enrichUploadedPlaySignature(slim, heavy);
  expect(signature.actions.pace).toBeUndefined();
  expect(signature.build.milestones[0].name).toBe("Pylon");
});

test.each([
  (row) => { row.samples[0].spm = null; },
  (row) => { row.samples[1].spm = Infinity; },
  (row) => { row.samples[1].t = 0; },
  (row) => { row.samples.pop(); },
  (row) => { row.samples = [42]; },
  (row) => { row.samples = Array(2881).fill({}); },
])("missing or broken selection windows never fabricate SPM %#", (mutate) => {
  const { slim, heavy, signature } = upload();
  mutate(heavy.apmCurve.players[0]);
  enrichUploadedPlaySignature(slim, heavy);
  expect(signature.actions.pace).toEqual({ apm: 200, source: "sc2" });
});

test("keeps earlier versions, non-1v1 uploads and unknown evidence unchanged", () => {
  for (const overrides of [{ playerCount: 4 }, { playerCount: 2 }]) {
    const { slim, heavy, signature } = upload();
    if (overrides.playerCount === 2) signature.version = 2;
    const before = structuredClone(signature);
    enrichUploadedPlaySignature({ ...slim, ...overrides }, heavy);
    expect(signature).toEqual(before);
  }
  const { slim, signature } = upload();
  const before = structuredClone(signature);
  enrichUploadedPlaySignature(slim, { oppBuildLog: Array(5001).fill("[0:35] Barracks") });
  expect(signature).toEqual(before);
});
