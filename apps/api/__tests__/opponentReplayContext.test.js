"use strict";

const { replayRating, ratingPeriods, replayContextBonus, breakReplayTies } = require("../src/services/opponentReplayContext");

const base = {
  date: new Date("2022-02-20T10:00:00Z"), isLadderGame: true, matchFormat: "1v1", playerCount: 2,
  myMmr: 5250, myMmrSource: "replay", myRace: "Terran", myLadderRace: "Terran",
  opponent: { mmr: 4199, mmrSource: "replay" },
};
const target = { pulseId: "1-S2-1-11", periods: [{ day: 18000, mmr: 5100, games: 5 }] };
/** @param {number} days @param {number} diff @param {string} [region] */
function candidate(days, diff, region = "1") {
  return { pulseId: region + "-S2-1-22", periods: [{ day: 18000 + days, mmr: 5100 + diff, games: 2 }] };
}

test("only replay-time ladder MMR of the measured side counts", () => {
  expect(replayRating(base, true)?.mmr).toBe(5250);
  expect(replayRating(base, false)?.mmr).toBe(4199);
  expect(replayRating({ ...base, matchFormat: null }, true)?.mmr).toBe(5250);
  for (const fields of [
    { isLadderGame: false }, { isLadderGame: null }, { playerCount: 4 }, { matchFormat: "2v2" },
    { playerCount: null, matchFormat: null }, { date: null }, { date: "2022-01-01" },
    { date: new Date(NaN) }, { date: new Date(0) }, { myMmrSource: "unavailable" }, { myLadderRace: "Random" },
    ...[null, 499, -5, 10000, NaN, 4000.1, "4100"].map(myMmr => ({ myMmr })),
  ]) expect(replayRating({ ...base, ...fields }, true)).toBeNull();
  expect(replayRating({ ...base, opponent: { mmr: 4199, mmrSource: "pulse" } }, false)).toBeNull();
  expect(replayRating({ ...base, opponent: { mmr: 4199 } }, false)).toBeNull();
});

test("monthly medians resist outliers and stay separate across years", () => {
  const samples = [
    { month: 101, day: 40, mmr: 8000 }, { month: 113, day: 403, mmr: 4000 },
    { month: 101, day: 31, mmr: 5500 }, { month: 101, day: 44, mmr: 5400 },
  ];
  expect(ratingPeriods(samples)).toEqual([
    { day: 40, mmr: 5500, games: 3 }, { day: 403, mmr: 4000, games: 1 },
  ]);
  expect(ratingPeriods([...samples].reverse())).toEqual(ratingPeriods(samples));
});

test("uses the barcode date in either direction and requires similar MMR in that same period", () => {
  for (const direction of [-1, 1]) {
    expect(replayContextBonus(target, candidate(direction * 30, direction * 100))).toBe(0.01);
    expect(replayContextBonus(target, candidate(direction * 197.5, direction * 300))).toBeCloseTo(0.0025);
    expect(replayContextBonus(target, candidate(direction * 365, 0))).toBe(0);
    expect(replayContextBonus(target, candidate(0, direction * 500))).toBe(0);
  }
  // No credit for a matching rating from a different month when the
  // nearest period supplies contradictory evidence.
  const ref = { ...candidate(0, 0), periods: [...candidate(-50, 0).periods, ...candidate(2, 600).periods] };
  expect(replayContextBonus(target, ref)).toBe(0);
  expect(replayContextBonus(target, candidate(0, 0, "2"))).toBe(0);
  expect(replayContextBonus(candidate(0, 0, "98"), candidate(0, 0, "98"))).toBe(0);
  expect(replayContextBonus(undefined, ref)).toBe(0);
  expect(replayContextBonus(target, { ...ref, periods: [] })).toBe(0);
  const single = { ...target, periods: [{ ...target.periods[0], games: 1 }] };
  expect(replayContextBonus(single, candidate(0, 0))).toBe(0.005);
});

test("weights by barcode games and finds older overlap beyond the recent-game cap", () => {
  const query = { ...target, periods: [{ day: 17500, mmr: 5100, games: 1 }, ...target.periods] };
  const ref = candidate(-5, -20);
  ref.periods.push({ day: 19111, mmr: 5600, games: 200 });
  expect(replayContextBonus(query, ref)).toBeCloseTo(0.01 * 5 / 6);
});

test("a small tie-break can reverse 79.4 vs 79.1, with the original strength retained", () => {
  const a = { rankScore: 0.794 }, b = { rankScore: 0.791 };
  expect(breakReplayTies([a,b], new Map([[b, 0.009]]))).toBe(true);
  expect(a).toEqual({ rankScore: 0.794 });
  expect(b).toEqual({ gameplayRank: 0.791, rankScore: 0.80, contextBonus: 0.009 });
  const c = { rankScore: 0.998 };
  breakReplayTies([c, { rankScore: 0.99 }], new Map([[c, 0.01]]));
  expect(c).toMatchObject({ rankScore: 1, contextBonus: 0.002 });
});

test("skip clear gaps, weak fields, missing bonuses and special gameplay decisions", () => {
  for (const field of [{}, { shortOpening: true }, { routinePriority: true }, { routineMatch: true },
    { evidence: { assignmentTiming: {} } }]) {
    const a = { rankScore: 0.70, ...field }, b = { rankScore: Object.keys(field).length ? 0.699 : 0.65 };
    expect(breakReplayTies([a,b], new Map([[b, 0.01]]))).toBe(false);
  }
  const a = { rankScore: 0.499 }, b = { rankScore: 0.498 };
  expect(breakReplayTies([a,b], new Map([[a, 0.01]]))).toBe(false);
  expect(breakReplayTies([a,b], new Map())).toBe(false);
});
