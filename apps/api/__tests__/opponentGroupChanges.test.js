"use strict";

const { validGroupLayout, compareChanges } = require("../src/services/opponentGroupChanges");
/** @param {number} slot @param {number} atSec @param {string} action @param {...string} types */
const step = (slot, atSec, action, ...types) => ({ slot, atSec, action, types });
/** @param {...ReturnType<typeof step>} changes */
const trace = (...changes) => ({ activeSeconds: 1200, truncated: false, changes });

test("a shared group is not a move, resets are per game, and each change contributes once per game", () => {
  const first = trace(step(3, 0, "set", "CommandCenter"), step(4, 2, "set", "CommandCenter"),
    step(3, 720, "set", "Banshee"), step(3, 730, "set", "CommandCenter"), step(3, 754, "set", "Banshee"));
  const second = trace(step(3, 4, "set", "CommandCenter"), step(3, 740, "set", "Banshee"));
  const data = compareChanges({ target: [first, second], candidate: [second] });
  expect(data.changes).toHaveLength(4);
  expect(data.changes[0]).toMatchObject({ slot: 3, before: [], after: ["CommandCenter"], targetFirstSec: 2 });
  expect(data.changes[1]).toMatchObject({ slot: 4, before: [], after: ["CommandCenter"], targetGames: 1 });
  expect(data.changes[2]).toMatchObject({ slot: 3, before: ["CommandCenter"], after: ["Banshee"],
    targetFirstSec: 730, candidateFirstSec: 740, targetGames: 2, candidateGames: 1 });
});

test("group 0, simultaneous steals and unknown observations remain distinguishable from replacements", () => {
  const game = trace(step(0, 1, "set", "Zealot"), step(9, 6, "stealSet", "Zealot"),
    step(0, 6, "removed"), step(9, 7, "unknown"), step(9, 8, "set", "Observer"));
  const result = compareChanges({ target: [{ ...game, truncated: true }], candidate: [] });
  expect(result).toMatchObject({ gaps: 1, truncatedGames: 1, candidateSamples: 0 });
  expect(result.changes).toContainEqual(expect.objectContaining({ slot: 0, before: ["Zealot"], after: [], action: "removed" }));
  expect(result.changes.at(-1)).toMatchObject({ before: null, after: ["Observer"] });
});

test("rejects invalid decoder output before it can appear in comparisons", () => {
  for (const bad of [trace(step(10, 2, "set", "Zealot")), trace(step(1, 1201, "set", "Zealot")),
    trace(step(1, 3, "set", "Zealot"), step(2, 2, "clear")), trace(step(2, 1, "clear", "SCV")),
    trace(step(1, 3, "recall", "Banshee")), trace(step(1, 0, "set", "SCV", "SCV")),
    trace(...Array(97).fill(step(3, 2, "set", "Zealot")))]) expect(validGroupLayout(bad)).toBe(false);
});
