"use strict";

const { fingerprint } = require("../src/services/opponentRaceFingerprint");
const { openingStyleReport, refineShortlist } = require("../src/services/opponentOpeningStyle");
const { assessCandidates } = require("../src/services/opponentIdentityMatcher");
const { fromGames } = require("../src/services/communityFingerprints");

const opening = [
  { name: "Pylon", atSec: 20 }, { name: "Gateway", atSec: 40 },
  { name: "Assimilator", atSec: 55 }, { name: "Nexus", atSec: 90 },
  { name: "CyberneticsCore", atSec: 90 }, { name: "Gateway", atSec: 120 },
];
const abilities = [{ name: "TrainProbe", count: 16 }, { name: "BuildPylon", count: 4 }];
const phase = { startSec: 120, endSec: 240, commands: 80, selectionChanges: 40, cameraMoves: 120, controlGroups: 60 };

/** @param {Record<string,any>} [options] */
function game({ facingRace, milestones, preset, ...actions } = {}) {
  return {
    facingRace,
    signature: {
      version: 3, windowSec: 600, build: milestones && { milestones },
      actions: { activeSeconds: 300, events: 200, commands: 80, actionIntervals: [10, 10, 10, 10, 10, 10], ...actions },
    },
    timeline: preset && { hotkeyPreset: preset, changes: [] },
  };
}

test("only shared opposing races contribute to the build comparison", () => {
  const asOpponent = (myRace = "") => ({
    myRace, opponent: { race: "Protoss", playSignature: game({ milestones: opening }).signature },
  });
  const target = fromGames(["Terran", "t", "Zerg", "Random", ""].map(asOpponent));
  const reference = fromGames(["T", "z", "Zerg", "Protoss"].map(asOpponent));
  expect(target.style.buildGames).toBe(3);
  expect(openingStyleReport(target, reference)).toMatchObject({
    targetGames: 3, candidateGames: 3, facingRaces: ["T", "Z"],
  });
  expect(openingStyleReport(target, fromGames([asOpponent("Protoss")]))).toBeNull();
});

test("timed builds preserve repeated structures and ignore ordering within a tie", () => {
  /** @param {typeof opening} milestones */
  const build = milestones => fingerprint([game({ facingRace: "Z", milestones })]);
  const target = build(opening);
  /** @param {typeof opening} milestones */
  const similarity = milestones => openingStyleReport(target, build(milestones))?.build;
  expect(similarity([...opening].reverse())).toBeCloseTo(1);
  expect(similarity([{ name: "Probe", atSec: 10 }, ...opening.map(r => ({ ...r, name: "Build" + r.name }))]))
    .toBeCloseTo(1);
  const swapped = opening.map((row, i) => ({ ...row, name: i === 1 ? "Assimilator" : i === 2 ? "Gateway" : row.name }));
  expect(similarity(swapped)).toBeLessThan(1);
  const delayed = opening.map((row, i) => i === 5 ? { ...row, atSec: 210 } : row);
  expect(similarity(delayed)).toBeLessThan(1);
  expect(similarity(delayed)).toBeGreaterThan(0);
  const other = ["Forge", "PhotonCannon", "ShieldBattery", "Stargate"];
  expect(similarity(opening.slice(0, 4).map((row, i) => ({ ...row, name: other[i] })))).toBe(0);
});

test("a sparse or untimed opening, unknown matchup or short measurement supplies no build score", () => {
  const build = { facingRace: "Terran", milestones: opening.slice(0, 4), activeSeconds: 120 };
  const eligible = fingerprint([game(build)]);
  expect(eligible.style.buildGames).toBe(1);
  const tooShort = game({ ...build, activeSeconds: 119, abilityUsage: abilities, phases: [{ ...phase, endSec: 119 }] });
  const missing = fingerprint([
    tooShort, game(), game({ milestones: opening }), game({ ...build, facingRace: "Team" }),
    game({ ...build, milestones: opening.slice(0, 3) }),
    game({ ...build, milestones: opening.map(row => ({ ...row, atSec: 40 })) }),
    game({ ...build, milestones: [...opening.slice(0, 3), { name: "Zealot", atSec: 361 }] }),
  ]);
  expect(missing.style.buildGames).toBe(0);
  expect(missing.style.commandGames).toBe(0);
  expect(missing.style.phases.size).toBe(0);
  expect(openingStyleReport(eligible, missing)).toBeNull();
});

test("named commands compare distributions with one vote per eligible replay", () => {
  const a = game({ abilityUsage: abilities, commands: 20 });
  const b = game({ abilityUsage: [{ name: "TrainZealot", count: 800 }, { name: "BuildGateway", count: 200 }],
    commands: 1000 });
  const target = fingerprint([a]);
  expect(openingStyleReport(target, fingerprint([b]))?.commandMix).toBe(0);
  expect(openingStyleReport(target, fingerprint([a, b]))?.commandMix).toBeCloseTo(0.5);
  const more = abilities.map(item => ({ ...item, count: item.count * 4 })).reverse();
  expect(openingStyleReport(target, fingerprint([game({ abilityUsage: more })]))?.commandMix).toBeCloseTo(1);
  const sparse = fingerprint([game({ abilityUsage: abilities, commands: 19 }), game({ abilityUsage: [abilities[0]] })]);
  expect(openingStyleReport(target, sparse)).toBeNull();
});

test("activity shares compare corresponding phases after the opening and skip sparse measurements", () => {
  /** @param {Record<string,number>} row */
  const profile = row => fingerprint([game({ phases: [row] })]);
  const target = profile(phase);
  const shorter = { ...phase, endSec: 150, commands: 60, selectionChanges: 30, cameraMoves: 90, controlGroups: 45 };
  expect(openingStyleReport(target, profile(shorter))?.style).toBeCloseTo(1);
  expect(openingStyleReport(target, profile({ ...phase, commands: 10 }))?.style).toBeLessThan(1);
  for (const row of [
    { ...phase, endSec: 149 }, { ...phase, startSec: 0, endSec: 120 },
    { ...phase, commands: 5, cameraMoves: 4, selectionChanges: 10, controlGroups: 10 },
    { ...phase, endSec: 301 }, { ...phase, commands: -1, cameraMoves: NaN },
  ]) expect(openingStyleReport(target, profile(row))).toBeNull();
});

test("only known preset categories are compared and lone measurements cannot change the rank", () => {
  /** @param {...string} presets */
  const keys = (...presets) => fingerprint(presets.map(preset => game({ preset })));
  const custom = keys("custom");
  expect(openingStyleReport(custom, keys("private-name"))).toBeNull();
  expect(openingStyleReport(custom, keys("custom", "gridLeft", "private-name"))).toEqual({ preset: 0.5 });
  expect(openingStyleReport(keys("default"), keys("usDefault"))).toEqual({ preset: 0 });
  const same = candidate(0.8, openingStyleReport(custom, custom));
  const different = candidate(0.8, openingStyleReport(custom, keys("gridLeft")));
  refineShortlist([same, candidate(0.9, null)]);
  expect(same.rankScore).toBe(0.8);
  refineShortlist([same, different]);
  expect(same.rankScore).toBeGreaterThan(0.8);
  expect(different.rankScore).toBeLessThan(same.rankScore);
});

/** @param {number} rankScore @param {ReturnType<typeof openingStyleReport>} openingStyle */
function candidate(rankScore, openingStyle) {
  return {
    rankScore, recentRank: 0.93, patternMatch: 0.95, evidenceQuality: 0.9, confidence: "high", caveats: [],
    evidence: { openingStyle, controlGroups: { score: 0.94, candidateSamples: 8 },
      actions: { score: 0.95, candidateSamples: 8 } },
  };
}

const similar = { build: 1, style: 1 };
const distinct = { build: 0, style: 0, preset: 0 };

test("style can reorder close mechanics but preserves distant rankings and skips ineligible rows", () => {
  const high = candidate(0.9, distinct), low = candidate(0.5, similar);
  const missing = candidate(0.8, null);
  const short = { ...candidate(0.8, similar), shortOpening: true };
  const local = { ...candidate(0.8, distinct), recentRank: undefined };
  refineShortlist([high, low, missing, short, local]);
  expect(high.rankScore).toBe(0.9);
  expect(low.rankScore).toBe(0.5);
  for (const row of [missing, short, local]) expect(row.rankScore).toBe(0.8);
});

test("a two-point window uses the original scores regardless of input order", () => {
  function ranked(reverse = false) {
    const rows = [candidate(0.82, distinct), candidate(0.81, similar), candidate(0.799, distinct)];
    refineShortlist(reverse ? [...rows].reverse() : rows);
    return rows.map(r => r.rankScore);
  }
  expect(ranked()).toEqual([0.81, 0.82, 0.789]);
  expect(ranked(true)).toEqual(ranked());
  const a = candidate(0.82, distinct), b = candidate(0.799999, similar);
  refineShortlist([a, b]);
  expect([a.rankScore, b.rankScore]).toEqual([0.82, 0.799999]);
});

test("a style winner that lost on original mechanics cannot become a confident live lead", () => {
  const winner = candidate(0.88, similar);
  const rival = candidate(0.89, distinct);
  rival.recentRank = 0.7;
  rival.evidence.actions.score = rival.evidence.controlGroups.score = 0.7;
  refineShortlist([rival, winner]);
  expect(winner.rankScore).toBeGreaterThan(rival.rankScore);
  expect(winner.rankScore).toBe(0.89);
  expect(rival.rankScore).toBe(0.88);
  expect(assessCandidates([winner, rival], false).status).toBe("ambiguous");
  expect(winner.confidence).not.toBe("high");
});
