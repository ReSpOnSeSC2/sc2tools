"use strict";

const { fingerprint } = require("../src/services/opponentRaceFingerprint");
const { shortQuery, openingSignal, openingContext, adjustOpening } = require("../src/services/opponentShortOpening");
const { assessCandidates } = require("../src/services/opponentIdentityMatcher");

// Selection, set group 4, point command, recall group 4, queued command.
const opening = [[4, 58], [20, 14], [40, 59], [65, 4], [90, 65]];
const unrelated = [[5, 63], [21, 11], [42, 60], [71, 1], [93, 61]];
const signature = { version: 3, actions: { actionIntervals: [2, 1, 4, 1, 0, 0] } };

function game(activeSeconds = 20, events = opening, cameraBin = -1) {
  const cameraPairs = Array(36).fill(0);
  if (cameraBin >= 0) cameraPairs[cameraBin] = 300;
  return { signature, timeline: { activeSeconds, opening: events, changes: [], cameraPairs } };
}

test("aligns group and command codes by time and order, using each event once", () => {
  const query = fingerprint([game()]);
  /** @param {number[][]} events */
  const score = events => openingSignal(query, fingerprint([game(600, events)]), [])?.similarity;
  expect(score(opening)).toBeCloseTo(1);
  expect(score(unrelated)).toBe(0);
  expect(score(opening.map(([frame, code]) => [frame + 70, code]))).toBeLessThan(0.5);
  expect(score(opening.map(([frame, code]) => [frame, code === 14 ? 13 : code]))).toBeLessThan(0.9);
  expect(score(opening.map(([frame, code]) => [frame, code === 59 ? 60 : code]))).toBeLessThan(0.95);
  expect(score([...opening.slice(0, 2), [21, 14], ...opening.slice(2)])).toBeLessThan(1);
  expect(score([...opening, [600, 61]])).toBeGreaterThan(0.95);
});

test("requires one game, at least five events and a duration from 10 to under 60 seconds", () => {
  for (const seconds of [10, 59]) expect(shortQuery(fingerprint([game(seconds)]))?.seconds).toBe(seconds);
  for (const seconds of [9, 60, 900]) expect(shortQuery(fingerprint([game(seconds)]))).toBeNull();
  expect(shortQuery(fingerprint([game(20, opening.slice(0, 4))]))).toBeNull();
  expect(shortQuery(fingerprint([{ signature }]))).toBeNull();
  const multiple = fingerprint([game(), { signature }]);
  expect(multiple.opening).toBeNull();
  expect(openingSignal(multiple, fingerprint([game()]), [])).toBeNull();
  expect(openingContext(multiple, [])).toBeNull();
});

test("averages three recent games for a repeated reference and skips missing sequences", () => {
  const query = fingerprint([game()]);
  const rival = fingerprint([game(300, unrelated)]);
  const history = fingerprint([game(), game(), game(300, unrelated)]);
  const missing = fingerprint([{ signature }]);
  expect(openingSignal(query, history, [query, query, rival])?.similarity).toBeCloseTo(2 / 3);
  expect(openingSignal(query, history, [query, missing, rival])?.similarity).toBeCloseTo(0.5);
  expect(openingSignal(query, rival, [query])?.similarity).toBe(0);
  const absent = openingSignal(query, history, [missing]);
  expect(absent).toEqual({ similarity: null, distance: null });
  expect(openingContext(query, [absent, openingSignal(query, query, [])])).toBeNull();
  const context = openingContext(query, [openingSignal(query, rival, []), openingSignal(query, query, [])]);
  expect(context?.average).toBeCloseTo(0.5);
  expect(adjustOpening(0.4, absent, context)).toBe(0.4);
  expect(adjustOpening(0.4, openingSignal(query, query, []), context)).toBeGreaterThan(0.4);
  expect(adjustOpening(0.4, openingSignal(query, rival, []), context)).toBeLessThan(0.4);
});

test("camera pairs can supply a bounded bonus only in a large enough comparison pool", () => {
  const query = fingerprint([game(20, opening, 2)]);
  const other = fingerprint([game(300, opening, 17)]);
  const near = openingSignal(query, query, []);
  const far = openingSignal(query, other, []);
  expect(near?.distance).toBeCloseTo(0);
  expect(far?.distance).toBeCloseTo(1);
  const pool = [near, ...Array(98).fill(far)];
  expect(adjustOpening(0.5, near, openingContext(query, pool))).toBeCloseTo(0.5);
  const context = openingContext(query, [...pool, far]);
  expect(adjustOpening(0.5, near, context)).toBeCloseTo(0.58);
  expect(adjustOpening(0.5, far, context)).toBeCloseTo(0.5);
  expect(adjustOpening(0.98, near, context)).toBe(1);
});

test("a short opening suppresses even an otherwise clear lead", () => {
  const best = {
    patternMatch: 0.95, rankScore: 0.94, recentRank: 0.93, evidenceQuality: 0.9, confidence: "high", caveats: [],
    evidence: { controlGroups: { score: 0.9, candidateSamples: 8 }, actions: { score: 0.95, candidateSamples: 8 } },
  };
  expect(assessCandidates([best], false).status).toBe("lead");
  const fragment = { ...best, shortOpening: true };
  expect(assessCandidates([fragment], false)).toMatchObject({ status: "insufficient", gap: null });
  expect(fragment.confidence).toBe("low");
});
