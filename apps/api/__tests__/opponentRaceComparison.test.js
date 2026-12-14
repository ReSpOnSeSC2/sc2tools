"use strict";

const { fingerprint, population, layoutReport } = require("../src/services/opponentRaceFingerprint");
const { crossMatch, measurements } = require("../src/services/opponentRaceComparison");

// Hold the action rhythm fixed to isolate changes to the layout.
const signature = { version: 3, actions: { actionIntervals: [2, 1, 4, 1, 0, 0] } };
function change(slot = 4, type = "CommandCenter", atSec = 8, action = "set") {
  return { slot, types: [type], atSec, action };
}

/** @param {ReturnType<typeof change>[]} changes */
function game(...changes) {
  return { signature, timeline: { changes } };
}

/** @param {number|null} value */
function score(value) {
  if (value === null) throw new Error("Expected comparable profiles");
  return value;
}

test("distinguishes conflicting slots from a type absent in the reference games", () => {
  const query = fingerprint([game(change())]);
  const correct = fingerprint([game(change(4))]);
  const conflict = fingerprint([game(change(3))]);
  const other = fingerprint([game(change(4, "Barracks"))]);
  const freq = population([correct, conflict, other]);
  expect(measurements(query, correct, freq).layout).toBe(1);
  expect(measurements(query, conflict, freq).layout).toBe(0);
  expect(measurements(query, other, freq)).not.toHaveProperty("layout");
  expect(crossMatch(query, correct, [], freq)).toBeGreaterThan(score(crossMatch(query, conflict, [], freq)));
  expect(crossMatch(query, fingerprint([]), [], freq)).toBeNull();
});

test("counts the first assignment per game, then scores median timing and late switches", () => {
  const start = change(7, "Reaper", 90);
  const late = change(7, "Banshee", 700, "stealSet");
  const query = fingerprint([
    game(start, late, change(7, "Banshee", 900, "add")),
    game(start, change(7, "Banshee", 650, "stealSet")),
  ]);
  const close = fingerprint([game(start, late)]);
  const delayed = fingerprint([game(start, change(7, "Banshee", 1200, "stealSet"))]);
  const different = fingerprint([game(start, change(7, "VikingFighter", 700, "stealSet"))]);
  const freq = population([close, delayed, different]);
  const row = layoutReport(query, close, freq).rows.find(r => r.unitType === "Banshee");
  expect(row?.slots).toMatchObject([{ slot: 7, targetGames: 2, targetTimedGames: 2, targetFirstSec: 675 }]);
  const match = measurements(query, close, freq);
  expect(match.timing).toBeGreaterThan(measurements(query, delayed, freq).timing);
  expect(match.swaps).toBeCloseTo(1);
  expect(measurements(query, different, freq).swaps).toBe(0);
  const gap = fingerprint([game(start, change(7, "Reaper", 400, "unknown"), late)]);
  expect(measurements(query, gap, freq)).not.toHaveProperty("swaps");
});

test("recalls cannot timestamp aggregate types or invent assignments, and low coverage is ignored", () => {
  const groups = {
    activeSeconds: 600, membershipCoverage: { decodedAssignments: 4, assignments: 5 },
    unitAssignments: [{ slot: 3, unitTypes: [{ name: "SCV", count: 2 }] }],
    openingSequence: [{ slot: 3, action: "recall", atSec: 12, units: [{ name: "SCV" }, { name: "Marine" }] }],
  };
  const replay = { signature: { ...signature, controlGroups: groups } };
  const eligible = fingerprint([replay]);
  expect(eligible.layout.get("SCV")?.get(3)).toEqual({ games: 1, times: [], timed: 0 });
  expect(eligible.layout.has("Marine")).toBe(false);
  expect(eligible.setup.size).toBe(0);
  groups.membershipCoverage.decodedAssignments = 3;
  expect(fingerprint([replay]).measured).toBe(0);
});

test("rarity counts each profile once and only among players assigning that unit", () => {
  const rareGame = game(change(7, "Banshee", 300));
  const rare = fingerprint([rareGame, rareGame]);
  const common = Array.from({ length: 9 }, () => fingerprint([game(change(1, "Banshee", 300))]));
  const freq = population([rare, ...common, fingerprint([game(change())])]);
  expect(freq.get("Banshee")?.players).toBe(10);
  expect(layoutReport(rare, rare, freq).rows[0].slots[0]).toMatchObject({ slot: 7, frequency: 0.1 });
  expect(measurements(rare, rare, freq).distinctive)
    .toBeGreaterThan(measurements(common[0], common[0], freq).distinctive);
});

test("checks recent games individually without double counting a singleton reference", () => {
  const match = game(change(4)), mismatch = game(change(3));
  const query = fingerprint([match]), rival = fingerprint([mismatch]);
  const history = fingerprint([match, mismatch]);
  const freq = population([history]);
  expect(crossMatch(query, history, [query], freq)).toBeGreaterThan(score(crossMatch(query, history, [rival], freq)));
  expect(crossMatch(query, query, [rival], freq)).toBe(crossMatch(query, query, [], freq));
});
