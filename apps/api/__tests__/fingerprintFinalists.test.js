// @ts-nocheck
"use strict";

/**
 * Who goes on from the first pass of a site-wide gameplay comparison.
 *
 * Invariants:
 *   - the best 64 go on, best first, and equal scores are ordered by handle
 *   - the one profile whose assignment timing matched always goes on
 *   - taking somebody out changes no other score and lets the next profile
 *     move up; the saved pass that other requests share is never edited
 */

const { REPORTS, finalists, leaveOut } = require("../src/services/fingerprintFinalists");

const id = (i) => `1-S2-1-${1000 + i}`;
/** Profiles 0, 1, 2 … with falling scores. */
const falling = (count) => new Map(Array.from({ length: count }, (_, i) => [id(i), 1 - i / 1000]));
const pool = (count) => Array.from({ length: count }, (_, i) => ({ pulseId: id(i), named: true, games: 10 + i }));

function screenOf(count, matched = null) {
  const ranks = falling(count);
  return { ranks, bonuses: new Map([...ranks.keys()].map((key) => [key, 0.01])), paceExcluded: new Set(),
    shortlist: Object.freeze(finalists(ranks, matched?.id)), matched, profiles: count, games: 500, frequencies: {} };
}

test("the best 64 go on, and equal scores are ordered by handle", () => {
  expect(REPORTS).toBe(64);
  expect(finalists(falling(70))).toEqual(Array.from({ length: 64 }, (_, i) => id(i)));
  expect(finalists(new Map([[id(3), 0.5], [id(1), 0.5], [id(2), 0.9]]))).toEqual([id(2), id(1), id(3)]);
  expect(finalists(new Map())).toEqual([]);
});

test("the profile whose timing matched takes the last place when its score would not reach one", () => {
  const list = finalists(falling(70), id(69));
  expect(list).toHaveLength(64);
  expect([list[62], list[63]]).toEqual([id(62), id(69)]);
  // In the list already, or with no score at all, it changes nothing.
  expect(finalists(falling(70), id(5))).toEqual(finalists(falling(70)));
  expect(finalists(falling(70), "1-S2-1-9")).toEqual(finalists(falling(70)));
});

test("with nobody to take out, the pass stays as it is", () => {
  const screen = screenOf(5);
  const result = leaveOut(screen, pool(5), new Set());
  expect(result).toEqual(screen);
  expect(result.shortlist).toBe(screen.shortlist);
});

test("taking profiles out lets the next one move up and changes no other score", () => {
  const screen = screenOf(66);
  const before = new Map(screen.ranks);
  screen.paceExcluded.add(id(2));
  const shared = screen.shortlist;
  const result = leaveOut(screen, pool(66), new Set([id(0), id(2), "1-S2-1-7"]));
  expect(result).toMatchObject({ profiles: 64, games: 500 - 10 - 12 });
  expect([...result.ranks]).toEqual([...before].filter(([key]) => key !== id(0) && key !== id(2)));
  expect(result.bonuses.has(id(0))).toBe(false);
  expect([...result.paceExcluded]).toEqual([]);
  expect(result.shortlist).toEqual(Array.from({ length: 66 }, (_, i) => id(i)).filter((key) => key !== id(0) && key !== id(2)));
  // The saved list still belongs to the next request.
  expect(shared).toHaveLength(64);
  expect(shared[0]).toBe(id(0));
});

test("an unnamed profile was never compared, so it is not counted out", () => {
  const entries = pool(5);
  entries[1].named = false;
  expect(leaveOut(screenOf(5), entries, new Set([id(1)]))).toMatchObject({ profiles: 5, games: 500 });
});

test("a timing match is kept unless it is the one taken out", () => {
  const matched = { id: id(69), evidence: {} };
  const kept = leaveOut(screenOf(70, matched), pool(70), new Set([id(0)]));
  expect(kept.matched).toBe(matched);
  expect(kept.shortlist.at(-1)).toBe(id(69));
  const dropped = leaveOut(screenOf(70, matched), pool(70), new Set([id(69)]));
  expect(dropped.matched).toBeNull();
  expect(dropped.shortlist).toEqual(Array.from({ length: 64 }, (_, i) => id(i)));
});
