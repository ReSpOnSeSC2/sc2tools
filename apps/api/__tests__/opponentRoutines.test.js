"use strict";

const { newRoutines, recordRoutines, finishRoutines, identifyRoutines, routineReport,
  routineMatch, preferRoutine, routineBonus } = require("../src/services/opponentRoutines");
const { assessCandidates } = require("../src/services/opponentIdentityMatcher");

/** @param {number} slot @param {number} atSec @param {...string} types */
const set = (slot, atSec, ...types) => ({ slot, atSec, types, action: "set" });
const start = [set(3, 2, "Nexus"), set(5, 2, "Nexus"), set(0, 3, "Nexus")];
const saves = [1, 2, 3, 0];
const pair = [set(7, 99, "Marine"), set(7, 120, "Marine", "Marauder"), set(7, 200, "Marine")];

/** @param {typeof start} [changes] @param {number[]} [camera]
 * @param {{type:string, atSec:number, slots:number[]}[]} [sharedGroups] */
function game(changes = start, camera = saves, sharedGroups) {
  return {
    signature: { camera: { events: 11, saveOrder: camera,
      slots: camera.map((slot, i) => ({ slot, firstSaveSec: i + 4 })) } },
    timeline: { changes, sharedGroups },
  };
}

/** @param {...{signature:object,timeline:object|null}} games */
function profile(...games) {
  const routines = newRoutines();
  for (const g of games) recordRoutines(routines, g.signature, g.timeline);
  finishRoutines(routines);
  return { routines };
}

test("assignments and camera saves must occur in order in one game, with one vote per profile", () => {
  const q = profile(game(), game([...start.slice(0, 2), set(0, 4, "Nexus")]));
  const mixed = profile(game(start, []), game([...start].reverse()));
  const other = profile(game([set(4, 5, "Nexus")]));
  const unknown = profile({ signature: {}, timeline: null });
  const selected = identifyRoutines(q, [q, mixed, other, unknown]);
  const evidence = routineReport(q, mixed, selected);
  const hit = evidence.find(r => r.kind === "opening" && r.cameras.length);
  expect(hit).toMatchObject({ steps: start.map(s => ({ type: "Nexus", slot: s.slot })),
    cameras: saves, profiles: 1, compared: 3, target: { games: 2, samples: 2, atSec: 3.5 },
    candidate: { games: 0, samples: 2, atSec: null } });
  expect(routineReport(q, unknown, selected).every(r => !r.candidate.samples)).toBe(true);
  expect(JSON.stringify(evidence)).not.toMatch(/"key"|"records"|"together"|"unique"/);
});

test("v3 summaries allow a distinct opening but never establish simultaneous triples", () => {
  const controls = { membershipCoverage: { assignments: 4, decodedAssignments: 4 },
    sharedAssignments: [[0, 3], [3, 5], [0, 5]].map(slots => ({ slots, unitTypes: [{ name: "Nexus" }] })),
    openingSequence: [start[0], start[0], { ...start[1], action: "recall" }, ...start.slice(1)]
      .map(s => ({ ...s, units: [{ name: "Nexus" }] })) };
  const summary = profile({ signature: { version: 3, controlGroups: controls }, timeline: null });
  const verified = profile(game(start, saves, [{ slots: [0, 3, 5], type: "Nexus", atSec: 3 }]));
  const evidence = routineReport(verified, summary, identifyRoutines(verified, [summary, verified]));
  expect(evidence.find(r => r.kind === "shared")).toMatchObject({ profiles: 1, compared: 1,
    candidate: { games: 0, samples: 0 }, target: { games: 1, atSec: 3 } });
  expect(evidence.find(r => r.kind === "opening" && !r.cameras.length)?.candidate.games).toBe(1);
  expect(identifyRoutines(summary, [verified]).some(r => r.kind === "shared")).toBe(false);
});

test("camera-only profiles need no assignments and missing group data is never a mismatch", () => {
  const camera = profile({ ...game(), timeline: null });
  const rows = routineReport(camera, camera, identifyRoutines(camera, [camera]));
  expect(rows).toMatchObject([{ kind: "camera", cameras: saves, target: { games: 1, atSec: 7 } }]);
});

test.each(["clear", "removed", "unknown"])("a %s breaks switch evidence", action => {
  const gap = { slot: 7, types: [], action, atSec: 100 };
  const q = profile(game([...start, pair[0], gap, pair[1]]));
  expect(identifyRoutines(q, [q]).some(r => r.routine.kind === "switch")).toBe(false);
});

const full = game([...start, ...pair]);
const barcode = profile(full);
const reference = profile(full, full);
const pool = Array.from({ length: 100 }, () => profile(game()));

test("rarity and timing improve the routine score across all candidates, without counting overlapping prefixes twice", () => {
  const reference = profile(game(), game());
  const uncommon = identifyRoutines(reference, [reference, ...pool.map(() => profile(game([...start].reverse(), [])))]);
  const common = identifyRoutines(reference, pool);
  const paired = uncommon.filter(r => r.kind === "paired");
  const nested = uncommon.filter(r => r.kind === "paired" || r.kind === "opening");
  const later = profile(game(start.map(r => ({ ...r, atSec: r.atSec + 20 }))));
  const exact = routineBonus(reference, reference, paired);
  expect(exact).toBeGreaterThan(0);
  expect(exact).toBeLessThanOrEqual(0.02);
  expect(routineBonus(reference, reference, nested)).toBeCloseTo(exact);
  expect(routineBonus(reference, later, paired)).toBeLessThan(exact);
  expect(routineBonus(reference, reference, common)).toBeLessThan(exact);
  expect(routineBonus(reference, reference, uncommon)).toBeGreaterThan(exact);
  expect(routineBonus(reference, reference, uncommon)).toBeLessThanOrEqual(0.06);
  expect(routineBonus(reference, profile(game([], [])), uncommon)).toBe(0);
  expect(routineBonus(barcode, barcode, uncommon)).toBeLessThanOrEqual(0.02);
});

test("a routine bonus cannot on its own create enough separation for a live lead", () => {
  const rows = [0.87, 0.81].map((rankScore, i) => ({
    rankScore, patternMatch: 0.92, recentRank: i ? 0.7 : 0.88, routineBonus: i ? 0 : 0.05,
    confidence: "high", caveats: [], sample: {}, evidence: {},
  }));
  expect(assessCandidates(rows, false)).toMatchObject({ status: "ambiguous" });
});

test("a distinctive opening and two changes can resolve a shortlist, never issue a live lead", () => {
  const selected = identifyRoutines(barcode, [reference, ...pool]);
  expect(routineMatch(reference, selected)).toBe(true);
  const report = routineReport(barcode, reference, selected);
  expect(report.slice(0, 2).every(r => r.opening?.length === 2 && r.profiles === 1)).toBe(true);
  expect(report[0].steps.some(s => s.types?.length === 2)).toBe(true);
  const scores = [{ rankScore: 0.82 }, { rankScore: 0.8, routineMatch: true }];
  preferRoutine(scores);
  expect(scores[0]).toMatchObject({ routinePriority: true, rankScore: 0.8 });
  expect(assessCandidates(scores, false)).toMatchObject({ status: "ambiguous", gap: null });
});

test("no preference from a singleton, small pool, duplicate matches or changes in different games", () => {
  const separate = profile(...Array(2).fill([game([...start, ...pair.slice(0, 2)]),
    game([...start, ...pair.slice(1)])]).flat());
  for (const refs of [[reference], [barcode, ...pool], [reference, reference, ...pool], [separate, ...pool]]) {
    expect(routineMatch(reference, identifyRoutines(barcode, refs))).toBe(false);
  }
  expect(routineMatch(reference, identifyRoutines(separate, [reference, ...pool]))).toBe(false);
  for (const scores of [[{ shortOpening: true }, { routineMatch: true }],
    [{}, {}, {}, {}, {}, { routineMatch: true }], [{}, { routineMatch: true }, { routineMatch: true }]]) {
    const original = scores[0];
    preferRoutine(scores);
    expect(scores[0]).toBe(original);
  }
});
