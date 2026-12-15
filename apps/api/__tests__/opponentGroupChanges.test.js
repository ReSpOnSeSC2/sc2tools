"use strict";

const { validGroupLayout, layoutEvidence, compareChanges } = require("../src/services/opponentGroupChanges");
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

test("accepts old archives and bounded optional timing without exposing it through examples", () => {
  const plain = trace(step(3, 1, "set", "CommandCenter"));
  const opening = [[0, 0], [0, 49], [4, 58], ...Array(77).fill([1344, 65])];
  const cameraPairs = [1_000_000, ...Array(35).fill(0)];
  const enriched = { ...plain, opening, cameraPairs, unrelated: "private" };
  for (const row of [plain, { ...plain, opening }, { ...plain, cameraPairs }, enriched]) {
    expect(validGroupLayout(row, 512)).toBe(true);
  }
  expect(layoutEvidence(enriched, true)).toEqual({ ...plain, opening, cameraPairs });
  expect(layoutEvidence(enriched)).toEqual(plain);
  expect(compareChanges({ target: [enriched], candidate: [] }))
    .toEqual(compareChanges({ target: [plain], candidate: [] }));
});

test("rejects malformed, unsorted or overlong archive timings", () => {
  const plain = trace(step(3, 1, "set", "CommandCenter"));
  for (const opening of [null, undefined, [], {}, Array(81).fill([1, 5]), [null], [[1]], [[1, 0, 5]],
    [[4, 3], [3, 3]], [[-1, 2]], [[1345, 63]], [[1.1, 1]], [["0", 1]], [[0, 2.5]], [[0, false]],
    [[0, -1]], [[0, 50]], [[0, 57]], [[0, 66]]]) {
    expect(validGroupLayout({ ...plain, opening }, 512)).toBe(false);
  }
  for (const cameraPairs of [null, undefined, Array(36), Array(35).fill(0), Array(37).fill(0), {},
    ...[-1, 1.5, 1_000_001, "4", true, null].map(n => [n, ...Array(35).fill(0)])]) {
    expect(validGroupLayout({ ...plain, cameraPairs }, 512)).toBe(false);
  }
});
