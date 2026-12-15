"use strict";

const { OpponentSampleCache } = require("../src/services/opponentSampleCache");

function example() {
  return {
    gameId: "replay", myRace: "Z", myToonHandle: "1-S2-1-111", date: new Date(2026, 2, 4),
    opponent: { pulseId: "1-S2-1-222", race: "P", opening: "expand", strategy: "pressure",
      playSignature: { version: 3, actions: { pace: { apm: 201.011 } } } },
  };
}

const calculate = () => ({ patternMatch: 0.7, evidence: {
  controlGroups: { openingExamples: { target: ["private"] }, score: 0.65 },
} });

test("live ordered samples can reuse only detached gameplay calculations without replay examples", () => {
  const cache = new OpponentSampleCache();
  const score = jest.fn(calculate);
  const compare = cache.scorer([example()], "Z", score);
  const first = compare([example()], true);
  expect(first?.evidence.controlGroups).toEqual({ score: 0.65 });
  if (!first) throw new Error("missing result");
  first.evidence.controlGroups.score = 0;
  first.evidence.layout = "mutated";
  first.owner = "private";
  // Node deserializes outside the Jest VM. Compare the full response
  // values independently of the realm's Object prototype.
  const hit = cache.scorer([example()], "Z", score)([example()], true);
  expect(hit).toEqual({
    patternMatch: 0.7, evidence: { controlGroups: { score: 0.65 } },
  });
  expect(hit).not.toHaveProperty("owner");
  expect(hit).not.toHaveProperty("evidence.controlGroups.openingExamples");
  expect(score).toHaveBeenCalledTimes(1);
  expect(compare([example()], false)).toStrictEqual(calculate());
  expect(score).toHaveBeenCalledTimes(2);
  expect([...cache.pairs.values()][0].includes("private")).toBe(false);
});

test("same-version repairs, deduplication keys, matchup, order and detector labels are part of the key", () => {
  const cache = new OpponentSampleCache();
  const score = jest.fn(calculate);
  const one = example(), two = { ...example(), gameId: "other" };
  const compare = cache.scorer([one], "Z", score);
  compare([one, two], true);
  compare([one, two], true);
  expect(score).toHaveBeenCalledTimes(1);
  compare([two, one], true);
  compare([one], true);
  compare([two], true);
  const next = example();
  next.opponent.playSignature.actions.pace.apm = 201.012;
  compare([next], true);
  cache.scorer([one], "T", score)([one], true);
  cache.scorer([next], "Z", score)([one], true);
  next.opponent.strategy = "new";
  compare([next], true);
  next.opponent.opening = "different";
  compare([next], true);
  expect(score).toHaveBeenCalledTimes(9);
});

test("memory limits skip a report or evict old pairs without dropping the result", () => {
  const score = jest.fn(calculate);
  const tiny = new OpponentSampleCache(1);
  expect(tiny.scorer([example()], "P", score)([example()], true)?.patternMatch).toBe(0.7);
  expect(tiny.bytes).toBe(0);
  const cache = new OpponentSampleCache();
  const compare = cache.scorer([example()], "P", score);
  compare([example()], true);
  cache.budget = cache.bytes;
  for (let i = 0; i < 4; i++) {
    expect(compare([{ ...example(), gameId: "unique-" + i }], true)?.patternMatch).toBe(0.7);
    expect(cache.pairs.size).toBe(1);
    expect(cache.bytes).toBe(cache.budget);
  }
});
