// @ts-nocheck
"use strict";

const { controlGroupComponent, actionComponent } = require("../src/services/opponentBehavior");
const { scoreCandidate, candidateScorer, assessCandidates, attachOpenSetLikelihoods, candidateSort } = require("../src/services/opponentIdentityMatcher");
const { sanitizePlaySignature } = require("../src/validation/playSignature");

// Constructed protocol summaries exercise isolated edge cases. Application
// features use only replay-extracted data; real corpus evaluation is separate.
function replay(id, options = {}) {
  const { slot = 1, firstUse = 4, events = 500, version = 2, duration = 600 } = options;
  const operations = { slot, set: 15, add: 5, recall: 480, stealSet: 10, stealAdd: 3, clear: 2 };
  const intervals = [20, 60, 200, 100, 70, 29];
  return { gameId: id, myRace: "Terran", opponent: {
    race: "Protoss", strategy: "Gateway Expand", opening: "Gateway Expand",
    playSignature: { version, windowSec: 600, controlGroups: {
      events, activeSeconds: duration,
      slots: [{ ...operations, doubleTap: 90, firstUseSec: firstUse, recallIntervals: intervals }],
      transitions: [{ from: slot, to: (slot + 1) % 10, count: 50 }],
      recallIntervals: intervals,
      phases: [{ startSec: 0, endSec: Math.min(120, duration), events: 100, slots: [{ ...operations, recall: 80 }] },
        ...(duration > 120 ? [{ startSec: 120, endSec: Math.min(300, duration), events: 400, slots: [operations] }] : [])],
      commandFollowup: [{ slot, commands: 200, queued: 10, rapidRepeat: 30, abilities: [{ name: "TrainProbe", count: 150 }] }],
    }, actions: { activeSeconds: duration, events: 2500, commands: 1500,
      selectionChanges: 300, cameraMoves: 200, queuedCommands: 200, repeatCommands: 400,
      targetCommands: { none: 1000, point: 350, unit: 140, data: 10 },
      actionIntervals: [500, 200, 100, 100, 50, 50], cameraIntervals: [10, 20, 60, 70, 20, 19],
      phases: [{ startSec: 0, endSec: Math.min(120, duration), commands: 500, selectionChanges: 100, cameraMoves: 30, controlGroups: 100 }],
      abilityUsage: [{ name: "TrainProbe", count: 1200 }, { name: "Move", count: 300 }],
    }, build: { milestones: Array.from({ length: 10 }, (_, i) => ({ name: `Tech${i}`, atSec: i * 30 + 30 })) } },
  } };
}
function dimension(component, key) { return component.dimensions.find((row) => row.key === key); }

function richReplay(id, slot = 1) {
  const game = replay(id, { version: 3, slot });
  const sig = game.opponent.playSignature;
  const controls = sig.controlGroups;
  controls.slots[0].clear = 0;
  controls.phases[0].slots[0].clear = 0;
  controls.phases[1].slots[0] = { slot, set: 0, add: 0, recall: 400, stealSet: 0, stealAdd: 0, clear: 0 };
  Object.assign(sig.actions, {
    pace: { source: "sc2", apm: 246, spm: 30 },
    targetCommands: { none: 600, point: 350, unit: 140, data: 10 },
    targeting: { point: 420, unit: 140, updates: 70, intervals: [120, 170, 100, 60, 45, 64],
      burstDistances: [60, 30, 25, 5, 5, 5] },
    flow: [100, ...Array(24).fill(0)], rapidIntervals: [100, ...Array(11).fill(0)],
  });
  sig.camera = {
    activeSeconds: 600, events: 200, positionUpdates: 199, saves: 1, returns: 10,
    slots: [{ slot: 1, saves: 1, firstSaveSec: 5, returns: 10 }], saveOrder: [1],
    phases: [{ startSec: 0, endSec: 120, saves: 1, returns: 10 }],
    screenJumps: 101, screenIntervals: [10, 20, 30, 20, 10, 10],
  };
  return game;
}

function profile(prefix, count, slot = 1) {
  return Array.from({ length: count }, (_, i) => richReplay(prefix + i, slot));
}

function layoutGame(id, slot, time, decoded = 20, types = ["Nexus", "Probe"]) {
  const game = richReplay(id, slot);
  const controls = game.opponent.playSignature.controlGroups;
  controls.membershipCoverage = { assignments: 20, decodedAssignments: decoded, selectionErrors: 0 };
  controls.unitAssignments = [{
    slot, assignments: decoded,
    unitTypes: types.map((name, index) => ({ name, count: index === 0 ? decoded : 2 })),
    firstAssignment: { action: "stealSet", atSec: time, units: [{ name: types[0], count: 1 }] },
  }];
  return game;
}

describe("reusing a target across detailed comparisons", () => {
  test("isolates legacy exclusion, pace clocks, deduplication and candidate-only abilities", () => {
    const legacy = replay("legacy");
    const old = replay("old", { version: 1 });
    const sc2 = layoutGame("reported", 1, 8);
    const events = layoutGame("estimated", 2, 23);
    events.opponent.playSignature.actions.pace = { source: "events", apm: 171, spm: 23 };
    const other = layoutGame("other", 6, 34, 20, ["Gateway", "Stalker"]);
    other.opponent.playSignature.actions.abilityUsage = [{ name: "Blink", count: 19 }];
    const estimate = structuredClone(events);
    estimate.gameId = "separate";
    const pool = [[legacy, old], [sc2, events, old], [legacy, sc2]];
    const candidates = [[replay("r1")], [other, estimate], [old, other], [estimate], [replay("r1")]];
    for (const target of pool) {
      const before = JSON.stringify(target);
      const compare = candidateScorer(target, "T");
      for (const games of candidates) {
        expect(compare(games)).toStrictEqual(scoreCandidate(target, games, "T"));
      }
      expect(JSON.stringify(target)).toBe(before);
    }
  });

  test("keeps repeated opening steps ordered and normalizes sparse ability counts per game", () => {
    const make = (id, sequence, abilities) => {
      const game = layoutGame(id, 3, 5);
      const sig = game.opponent.playSignature;
      sig.controlGroups.openingSequence = sequence.map((slot, i) =>
        ({ slot, action: "set", atSec: 5 + 5 * i, units: [{ name: "Nexus", count: 1 }] }));
      sig.actions.abilityUsage = abilities.map(([name, count]) => ({ name, count }));
      return game;
    };
    const target = [make("a", [3, 3], [["Probe", 500]]), make("b", [3], [["Boost", 1]])];
    const compare = candidateScorer(target, "T");
    const candidate = [make("c", [3], [["Boost", 1], ["Warp", 3]])];
    const { controlGroups, actions } = compare(candidate).evidence;
    const first = 1 / (1 + 5 / 40), second = 1 / (1 + 10 / 40);
    const expected = (1 + 2 * first / (2 * first + second)) / 2;
    expect(dimension(controlGroups, "opening_group_sequence").score).toBe(Math.round(expected * 10000) / 10000);
    expect(dimension(actions, "abilities").score).toBe(0.25);
    expect(dimension(compare([make("d", [3], [["Probe", 1]])]).evidence.actions, "abilities").score).toBe(0.5);
  });
});

describe("observed unit and building layouts", () => {
  test("counts a type once per replay and slot, ignoring missing and poorly decoded games", () => {
    const first = layoutGame("one", 0, 0, 16);
    const target = [first, first, layoutGame("two", 0, 5), layoutGame("three", 9, 8),
      layoutGame("partial", 4, 1, 15), richReplay("unknown")];
    const candidate = [layoutGame("other", 0, 2.34, 20, ["Nexus"])];
    const controls = scoreCandidate(target, candidate, "T").evidence.controlGroups;
    expect(controls.layoutHabits).toEqual({
      targetSamples: 3, candidateSamples: 1,
      rows: [
        { unitType: "Nexus", slots: [
          { slot: 0, targetGames: 2, candidateGames: 1, targetTimedGames: 2, candidateTimedGames: 1,
            targetFirstSec: 2.5, candidateFirstSec: 2.34 },
          { slot: 9, targetGames: 1, candidateGames: 0, targetTimedGames: 1, candidateTimedGames: 0,
            targetFirstSec: 8 },
        ] },
        { unitType: "Probe", slots: [
          { slot: 0, targetGames: 2, candidateGames: 0, targetTimedGames: 0, candidateTimedGames: 0 },
          { slot: 9, targetGames: 1, candidateGames: 0, targetTimedGames: 0, candidateTimedGames: 0 },
        ] },
      ],
    });
  });

  test("uses only the earliest observed assignment of that type in that slot, never a recall", () => {
    const a = layoutGame("a", 2, 0);
    const b = layoutGame("b", 2, 4);
    const c = layoutGame("c", 2, 2);
    const inputs = (action, slot, atSec) => ({ slot, atSec, action, units: [{ name: "Probe", count: 1 }] });
    a.opponent.playSignature.controlGroups.openingSequence = [
      inputs("recall", 2, 1), inputs("add", 3, 4), inputs("stealAdd", 2, 8.125), inputs("add", 2, 12),
    ];
    b.opponent.playSignature.controlGroups.openingSequence = [inputs("set", 2, 60)];
    c.opponent.playSignature.controlGroups.openingSequence = [inputs("recall", 2, 10)];
    for (const game of [a, b, c]) expect(sanitizePlaySignature(game.opponent.playSignature)).toEqual(game.opponent.playSignature);
    const layout = controlGroupComponent([a, b, c], [richReplay("noMembership")]).layoutHabits;
    expect(layout).toMatchObject({ targetSamples: 3, candidateSamples: 0 });
    expect(layout.rows.find(row => row.unitType === "Probe").slots).toEqual([
      { slot: 2, targetGames: 3, candidateGames: 0, targetTimedGames: 2, candidateTimedGames: 0, targetFirstSec: 34.0625 },
    ]);
    expect(layout.rows.find(row => row.unitType === "Nexus").slots[0]).toMatchObject({ targetFirstSec: 2 });
  });

  test("retains more than the membership examples and prioritizes recurring shared slots in bounded rows", () => {
    const names = i => Array.from({ length: 8 }, (_, j) => "Type" + (8 * i + j));
    const target = Array.from({ length: 10 }, (_, i) => layoutGame("a" + i, i, i, 20, names(i)));
    const match = layoutGame("b", 9, 8, 20, ["Type79"]);
    const result = controlGroupComponent(target, [match]);
    expect(result.membershipHabits).toHaveLength(24);
    expect(result.layoutHabits.rows).toHaveLength(64);
    expect(result.layoutHabits.rows[0]).toMatchObject({ unitType: "Type79", slots: [
      { slot: 9, targetGames: 1, candidateGames: 1, targetTimedGames: 0, candidateTimedGames: 1 },
    ] });
    expect(controlGroupComponent([richReplay("a")], [richReplay("b")]).layoutHabits)
      .toEqual({ targetSamples: 0, candidateSamples: 0, rows: [] });
  });
});

test("counts types only seen in timed assignments outside the eight most frequent types", () => {
  const game = layoutGame("many", 2, 3, 20, Array.from({ length: 8 }, (_, i) => "Type" + i));
  const sig = game.opponent.playSignature;
  const controls = sig.controlGroups;
  const entry = controls.unitAssignments[0];
  entry.unitTypes[0].count = 17;
  entry.firstAssignment.units = [{ name: "Nexus", count: 1 }];
  controls.openingSequence = [
    { slot: 2, atSec: 9, action: "add", units: [{ name: "Probe", count: 1 }] },
    { slot: 2, atSec: 10, action: "set", units: [{ name: "Probe", count: 2 }] },
    { slot: 2, atSec: 11, action: "recall", units: [{ name: "Observer", count: 1 }] },
  ];
  expect(sanitizePlaySignature(sig)).toEqual(sig);
  const { rows } = controlGroupComponent([game], [richReplay("unknown")]).layoutHabits;
  expect(rows).toHaveLength(10);
  for (const [type, time] of [["Nexus", 3], ["Probe", 9]]) {
    expect(rows.find(row => row.unitType === type).slots).toMatchObject([
      { slot: 2, targetGames: 1, targetTimedGames: 1, targetFirstSec: time },
    ]);
  }
  expect(rows.some(row => row.unitType === "Observer")).toBe(false);
});

describe("v4 fingerprint ranking", () => {
  test.each([
    ["apm", (s) => { s.actions.pace.apm = 85; }],
    ["spm", (s) => { s.actions.pace.spm = 5; }],
    ["flow", (s) => { s.actions.flow.reverse(); }],
    ["rapid_intervals", (s) => { s.actions.rapidIntervals.reverse(); }],
    ["target_intervals", (s) => { s.actions.targeting.intervals = [500, 50, 9, 0, 0, 0]; }],
    ["target_updates", (s) => {
      Object.assign(s.actions.targeting, { point: 350, updates: 0, intervals: [120, 170, 30, 60, 45, 64] });
    }],
    ["burst_distances", (s) => { s.actions.targeting.burstDistances.reverse(); }],
    ["screen_rate", (s) => { s.camera.screenJumps = 21; s.camera.screenIntervals = [2, 4, 6, 4, 2, 2]; }],
    ["screen_intervals", (s) => { s.camera.screenIntervals = [100, 0, 0, 0, 0, 0]; }],
    ["camera_saved_slots", (s) => { s.camera.slots[0].slot = 4; s.camera.saveOrder = [4]; }],
    ["input_phase_0", (s) => { s.actions.phases[0].commands = 50; }],
    ["steal_share", (s) => {
      for (const row of [s.controlGroups.slots[0], s.controlGroups.phases[0].slots[0]]) {
        row.stealSet = row.stealAdd = 0;
      }
    }],
  ])("changing %s lowers measured similarity and actual rank", (key, alter) => {
    const query = [richReplay("query")];
    const close = scoreCandidate(query, [richReplay("same")], "T");
    const other = richReplay("other");
    const sig = other.opponent.playSignature;
    alter(sig);
    expect(sanitizePlaySignature(sig)).toEqual(sig);
    const changed = scoreCandidate(query, [other], "T");
    const family = key === "steal_share" ? "controlGroups" : "actions";
    expect(dimension(close.evidence[family], key).score).toBe(1);
    expect(dimension(changed.evidence[family], key).score).toBeLessThan(1);
    expect(changed.rankScore).toBeLessThan(close.rankScore);
    expect([changed, close].sort(candidateSort)[0]).toBe(close);
  });

  test("counts full orders and updates separately and measures pace on the correct clock", () => {
    const a = richReplay("a"); const b = richReplay("b");
    a.apm = 999; b.apm = 1;
    const actions = actionComponent([a], [b]);
    const expected = {
      apm: 246, spm: 30, input_rate: 230, selection_rate: 30, target_command_rate: 49,
      target_rate: 56, target_updates: 0.125, screen_rate: 10.1, input_phase_0: 350,
    };
    for (const [key, value] of Object.entries(expected)) {
      expect(dimension(actions, key)).toMatchObject({ targetValue: value, candidateValue: value, score: 1 });
    }
    expect(dimension(controlGroupComponent([a], [b]), "steal_share")).toMatchObject({
      targetValue: 0.65, candidateValue: 0.65, unit: "ratio",
    });
  });
});

describe("v4 measurement availability", () => {
  test("incompatible whole-game clocks preserve only the selected source and cannot match", () => {
    const a = richReplay("a"); const b = richReplay("b");
    b.opponent.playSignature.actions.pace.source = "events";
    const result = actionComponent([a], [b]);
    for (const key of ["apm", "spm"]) {
      expect(dimension(result, key)).toMatchObject({ score: null, targetSamples: 1, candidateSamples: 0 });
      expect(dimension(result, key)).not.toHaveProperty("candidateValue");
    }
    delete b.opponent.playSignature.actions.pace;
    b.apm = 246;
    expect(dimension(actionComponent([a], [b]), "apm")).toMatchObject({
      score: null, targetSamples: 1, candidateSamples: 0, targetValue: 246,
    });
    expect(dimension(actionComponent([b], [a]), "apm")).toMatchObject({
      score: null, targetSamples: 0, candidateSamples: 1, candidateValue: 246,
    });
  });

  test("prefers comparable SC2 measurements then falls back to comparable event estimates", () => {
    const a = richReplay("a"); const b = richReplay("b");
    const left = richReplay("left"); const right = richReplay("right");
    left.opponent.playSignature.actions.pace = { source: "events", apm: 160, spm: 18 };
    right.opponent.playSignature.actions.pace = { source: "events", apm: 180, spm: 20 };
    expect(dimension(actionComponent([left, a], [b, right]), "apm")).toMatchObject({
      score: 1, targetSamples: 1, candidateSamples: 1, targetValue: 246, candidateValue: 246,
    });
    expect(dimension(actionComponent([left, a], [right]), "apm")).toMatchObject({
      targetSamples: 1, candidateSamples: 1, targetValue: 160, candidateValue: 180,
    });
  });
});

describe("v4 sample thresholds", () => {
  test("observed zeroes differ from absent measurements and an incomplete phase", () => {
    const a = richReplay("a"); const b = richReplay("b");
    const s = b.opponent.playSignature;
    s.actions.pace.spm = 0;
    s.camera.screenJumps = 0;
    s.camera.screenIntervals.fill(0);
    Object.assign(s.actions.phases[0], { commands: 0, selectionChanges: 0, controlGroups: 0 });
    const zero = actionComponent([a], [b]);
    expect(dimension(zero, "screen_intervals").score).toBeNull();
    delete s.actions.pace.spm;
    delete s.camera.screenJumps;
    delete s.camera.screenIntervals;
    s.actions.phases[0].endSec = 119;
    const absent = actionComponent([a], [b]);
    for (const key of ["spm", "screen_rate", "input_phase_0"]) {
      expect(dimension(zero, key)).toMatchObject({ candidateSamples: 1, candidateValue: 0 });
      expect(dimension(zero, key).score).toBeLessThan(0.01);
      expect(dimension(absent, key)).toMatchObject({ score: null, targetSamples: 1, candidateSamples: 0 });
    }
  });

  test("insufficient pairs or assignments cannot masquerade as a matching habit", () => {
    const a = richReplay("a"); const b = richReplay("b");
    const { actions, controlGroups } = b.opponent.playSignature;
    actions.flow[0] = actions.rapidIntervals[0] = 39;
    actions.targeting.burstDistances = [9, 0, 0, 0, 0, 0];
    Object.assign(controlGroups.slots[0], { set: 1, add: 1, stealSet: 0, stealAdd: 0 });
    const result = actionComponent([a], [b]);
    for (const key of ["flow", "rapid_intervals", "burst_distances"]) {
      expect(dimension(result, key)).toMatchObject({ targetSamples: 1, candidateSamples: 0, score: null });
    }
    expect(dimension(controlGroupComponent([a], [b]), "steal_share").score).toBeNull();
  });

  test.each([[120, 300], [300, 600]])("requires a complete input phase starting at %i seconds", (startSec, endSec) => {
    const a = richReplay("a"); const b = richReplay("b");
    const phase = { startSec, endSec, commands: 200, selectionChanges: 60, controlGroups: 40, cameraMoves: 25 };
    a.opponent.playSignature.actions.phases.push(phase);
    b.opponent.playSignature.actions.phases.push({ ...phase, endSec: endSec - 1 });
    const key = `input_phase_${startSec}`;
    expect(dimension(actionComponent([a], [b]), key)).toMatchObject({
      targetSamples: 1, candidateSamples: 0, score: null,
      targetValue: 300 * 60 / (endSec - startSec),
    });
    b.opponent.playSignature.actions.phases[1].endSec = endSec;
    expect(dimension(actionComponent([a], [b]), key).score).toBe(1);
  });
});

describe("v4 identity evidence and abstention", () => {
  test("a single target needs a repeated candidate and separated alternatives for a tentative lead", () => {
    const query = [richReplay("target")];
    const best = scoreCandidate(query, profile("known", 5), "T");
    const alternatives = [5, 6].map((slot) => {
      const rows = profile("other" + slot, 5, slot);
      for (const row of rows) row.opponent.playSignature.actions.flow.reverse();
      return scoreCandidate(query, rows, "T");
    });
    expect(assessCandidates([best], false).status).toBe("insufficient");
    expect(assessCandidates([best, alternatives[0]], false).status).toBe("insufficient");
    const ranked = [...alternatives, best].sort(candidateSort);
    expect(assessCandidates(ranked, false).status).toBe("lead");
    expect(best.confidence).toBe("low");
    expect(best.caveats).toContain("single_target_replay");
    const single = scoreCandidate(query, [richReplay("other-single")], "T");
    expect(single.caveats).toContain("single_candidate_replay");
    expect(assessCandidates([single, ...alternatives], false).status).toBe("insufficient");
  });

  test.each([[0.86, 0.71], [0.58, 0.935], [0.58, 0.98]])(
    "a contender beyond the displayed five can contest one habit (%f, %f)", (controls, actions) => {
      const candidate = (rankScore, groups, rhythm) => ({
        patternMatch: 0.93, rankScore, evidenceQuality: 0.86, confidence: "high", caveats: [],
        evidence: { controlGroups: { score: groups, candidateSamples: 6 }, actions: { score: rhythm, candidateSamples: 6 } },
      });
      const best = candidate(0.9, 0.88, 0.94);
      const others = [0.84, 0.82, 0.78, 0.75].map((score) => candidate(score, 0.8, 0.88));
      const rival = candidate(0.7, controls, actions);
      expect(assessCandidates([best, ...others], false).status).toBe("lead");
      const partial = { ...rival, caveats: ["partial_mechanics"] };
      expect(assessCandidates([best, ...others, partial], false).status).toBe("lead");
      expect(assessCandidates([best, ...others, rival], false)).toMatchObject({ status: "ambiguous", gap: 0.06 });
      expect(best.confidence).toBe("medium");
      expect(best.caveats).toContain("ambiguous_candidates");
    });

  test("two contradictory rhythms prevent a lead even with high overall similarity", () => {
    const a = profile("query", 5); const b = profile("reference", 8);
    for (const game of b) {
      const { flow } = game.opponent.playSignature.actions;
      flow[0] = 65;
      flow[12] = 35;
    }
    const one = scoreCandidate(a, b, "T");
    expect(one.caveats).not.toContain("conflicting_habits");
    expect(assessCandidates([one], false).status).toBe("lead");
    for (const game of b) {
      const { rapidIntervals } = game.opponent.playSignature.actions;
      rapidIntervals[0] = 75;
      rapidIntervals[10] = 25;
    }
    const two = scoreCandidate(a, b, "T");
    expect(two.rankScore).toBeGreaterThan(0.9);
    expect(two.caveats).toContain("conflicting_habits");
    expect(assessCandidates([two], false).status).toBe("insufficient");
    expect(two.confidence).not.toBe("high");
  });

  test("missing cadence withholds a lead without counting absent data as a disagreement", () => {
    const a = profile("q", 5); const b = profile("r", 8);
    for (const game of b) delete game.opponent.playSignature.actions.actionIntervals;
    const candidate = scoreCandidate(a, b, "T");
    expect(candidate.rankScore).toBeGreaterThan(0.9);
    expect(candidate.caveats).toContain("partial_mechanics");
    expect(candidate.caveats).not.toContain("conflicting_habits");
    expect(assessCandidates([candidate], false).status).toBe("insufficient");
  });
});

describe("v4 matchup and replay isolation", () => {
  test("cosmetics, workers, temporary units and starting structures cannot supply timed evidence", () => {
    const a = richReplay("a"); const b = richReplay("b");
    for (const row of [a, b]) {
      delete row.opponent.strategy;
      delete row.opponent.opening;
      row.opponent.playSignature.build.milestones = [
        { name: "Gateway", atSec: 0 }, { name: "Nexus", atSec: 15 }, { name: "TrainProbe", atSec: 20 },
        { name: "BeaconArmy", atSec: 30 }, { name: "RewardEmote", atSec: 32 },
        { name: "Spray", atSec: 42 }, { name: "RavagerCocoon", atSec: 80 }, { name: "ForceField", atSec: 90 },
      ];
    }
    expect(scoreCandidate([a], [b], "T").evidence.buildOrders).toBeNull();
    a.opponent.playSignature.build.milestones.push({ name: "BuildNexus", atSec: 115 });
    b.opponent.playSignature.build.milestones.push({ name: "Nexus", atSec: 115 });
    expect(scoreCandidate([a], [b], "T").evidence.buildOrders).toMatchObject({
      detailLevel: "timed_milestones", score: 1,
      sharedMilestones: [expect.objectContaining({ deltaSec: 0 })],
    });
    b.myRace = "Zerg";
    expect(scoreCandidate([a], [b], "T").evidence.buildOrders).toBeNull();
  });

  test("identical builds cannot outrank matching controls and actions with a different opening", () => {
    const a = richReplay("a"); const b = richReplay("b"); const c = richReplay("c", 8);
    b.opponent.playSignature.build.milestones = [{ name: "Stargate", atSec: 200 }];
    b.opponent.opening = b.opponent.strategy = "Different opening";
    const mechanics = scoreCandidate([a], [b], "T");
    const build = scoreCandidate([a], [c], "T");
    expect(build.evidence.buildOrders.score).toBe(1);
    expect(mechanics.evidence.buildOrders.score).toBeLessThan(1);
    expect(mechanics.rankScore).toBeGreaterThan(build.rankScore);
  });

  test("removes other races and cross-perspective replay duplicates before both profiles are scored", () => {
    const query = richReplay("target"); const copy = richReplay("renamed-target", 9);
    const reference = richReplay("reference"); const duplicate = richReplay("duplicate", 5);
    query.playSignatureSha256 = "ab".repeat(32);
    copy.replayFile = { sha256: query.playSignatureSha256.toUpperCase() };
    reference.replayFile = { sha256: "cd".repeat(32) };
    duplicate.playSignatureSha256 = reference.replayFile.sha256;
    reference.opponent.race = "p";
    const offRace = richReplay("other-race", 4);
    offRace.opponent.race = "Zerg";
    const unknown = richReplay("unknown", 3);
    unknown.opponent.race = "Random";
    const result = scoreCandidate([query, offRace], [copy, reference, duplicate, offRace, unknown], "T");
    expect(result.sample).toMatchObject({ targetGames: 1, candidateGames: 1 });
    expect(result.patternMatch).toBe(1);
    expect(scoreCandidate([query], [copy, offRace, unknown], "T")).toBeNull();
  });
});

describe("detailed replay behavior", () => {
  test("distinguishes when groups are first used despite identical totals", () => {
    const a = replay("a"); const b = replay("b", { firstUse: 95 });
    const result = controlGroupComponent([a], [b]);
    expect(dimension(result, "recall_slots").score).toBe(1);
    expect(dimension(result, "first_use_1")).toMatchObject({ targetValue: 4, candidateValue: 95, unit: "seconds" });
    expect(dimension(result, "first_use_1").score).toBeLessThan(0.1);
    expect(result.score).toBeLessThan(1);
  });

  test("distinguishes group usage by game phase", () => {
    const a = replay("a"); const b = replay("b");
    b.opponent.playSignature.controlGroups.phases[0].slots[0].slot = 8;
    const result = controlGroupComponent([a], [b]);
    expect(dimension(result, "phase_0").score).toBe(0);
    expect(dimension(result, "recall_slots").score).toBe(1);
  });

  test("short games do not invent an unseen full phase", () => {
    const result = controlGroupComponent([replay("short", { duration: 50 })], [replay("long")]);
    expect(dimension(result, "phase_0").score).toBeNull();
    expect(dimension(result, "phase_120").score).toBeNull();
    expect(dimension(result, "phase_0")).toMatchObject({ targetSamples: 0, candidateSamples: 1 });
  });

  test("fully observed inactivity is compared to actual phase activity", () => {
    const a = replay("a"); const b = replay("b");
    b.opponent.playSignature.controlGroups.phases[0].slots = [];
    b.opponent.playSignature.controlGroups.phases[0].events = 0;
    expect(dimension(controlGroupComponent([a], [b]), "phase_0").score).toBe(0);
  });

  test("compares command meaning after recall, not just which slots occur", () => {
    const a = replay("a"); const b = replay("b");
    b.opponent.playSignature.controlGroups.commandFollowup[0].abilities[0].name = "Attack";
    const result = controlGroupComponent([a], [b]);
    expect(dimension(result, "group_abilities").score).toBe(0);
    expect(dimension(result, "group_commands").score).toBe(1);
    expect(result.highlights).toContain("Group 1 commands after recall: target TrainProbe; candidate Attack");
  });

  test("weights normalized replay observations equally despite a spam-heavy game", () => {
    const a = replay("a"); const b = replay("b"); const spam = replay("spam", { slot: 8 });
    spam.opponent.playSignature.controlGroups.slots[0].recall *= 100;
    const result = controlGroupComponent([a], [b, spam]);
    expect(dimension(result, "recall_slots").score).toBe(0.5);
    expect(result.consistency.candidate).toBe(0);
  });

  test("legacy and incomplete rich signatures do not invent advanced matches", () => {
    const a = replay("a"); const b = replay("b", { version: 1 });
    expect(actionComponent([a], [b])).toBeNull();
    const result = controlGroupComponent([a], [b]);
    expect(result.advancedSamples).toEqual({ target: 1, candidate: 0 });
    expect(dimension(result, "group_abilities").score).toBeNull();
    expect(dimension(result, "transitions").score).toBeNull();
    expect(dimension(result, "double_tap").score).toBeNull();
    const legacy = replay("legacy");
    legacy.opponent.playSignature.controlGroups = { events: 500, activeSeconds: 600,
      slots: [{ slot: 1, set: 15, add: 5, recall: 480, doubleTap: 90 }] };
    const partial = controlGroupComponent([a], [legacy]);
    expect(dimension(partial, "group_updates").score).toBeNull();
    expect(partial.advancedSamples.candidate).toBe(0);
  });

  test("empty or unsupported signatures remain unavailable", () => {
    const a = replay("a"); const b = replay("b", { version: 4 });
    expect(controlGroupComponent([a], [b])).toBeNull();
    b.opponent.playSignature.version = 2;
    b.opponent.playSignature.controlGroups.slots = [{ slot: 99, recall: 999 }];
    expect(controlGroupComponent([a], [b])).toBeNull();
    b.opponent.playSignature.actions = { activeSeconds: 600, events: 30, commands: 0, selectionChanges: 0, cameraMoves: 0 };
    expect(actionComponent([a], [b])).toBeNull();
  });

  test("action rhythm includes queued and repeat shares without claiming keys", () => {
    const result = actionComponent([replay("a")], [replay("b")]);
    expect(result.score).toBe(1);
    expect(dimension(result, "queued_commands")).toMatchObject({ unit: "ratio", targetValue: 0.1333, candidateValue: 0.1333 });
    expect(dimension(result, "command_rate")).toMatchObject({ unit: "per_minute", targetValue: 150 });
    expect(JSON.stringify(result)).not.toMatch(/key binding|keystroke/i);
  });

  test("identical detail from one replay still has low evidence strength", () => {
    const result = scoreCandidate([replay("a")], [replay("b")], "T");
    expect(result.patternMatch).toBe(1);
    expect(result.confidence).toBe("low");
    expect(result.evidenceQuality).toBeLessThan(0.2);
  });

  test("repeated well-observed independent replays can establish strong evidence", () => {
    const result = scoreCandidate(Array.from({ length: 5 }, (_, i) => replay(`a${i}`)),
      Array.from({ length: 8 }, (_, i) => replay(`b${i}`)), "T");
    expect(result.confidence).toBe("high");
    expect(result.evidenceQuality).toBeGreaterThan(0.8);
  });

  test("duplicate replay ids cannot inflate sample strength or compare to themselves", () => {
    const a = replay("a"); const b = replay("b");
    const result = scoreCandidate(Array(8).fill(a), [a, ...Array(8).fill(b)], "T");
    expect(result.sample).toMatchObject({ targetGames: 1, candidateGames: 1 });
    expect(result.confidence).toBe("low");
  });

  test("many very sparse control traces do not become high quality", () => {
    const target = Array.from({ length: 5 }, (_, i) => replay(`a${i}`, { events: 1, duration: 10 }));
    const candidate = Array.from({ length: 8 }, (_, i) => replay(`b${i}`, { events: 1, duration: 10 }));
    for (const row of [...target, ...candidate]) {
      delete row.opponent.playSignature.actions;
      delete row.opponent.playSignature.build;
      delete row.opponent.strategy; delete row.opponent.opening;
    }
    const result = scoreCandidate(target, candidate, "T");
    expect(result.confidence).toBe("low");
    expect(result.caveats).toContain("sparse_control_group_events");
  });

  test("a single rich replay beside many legacy rows cannot supply high confidence", () => {
    const target = Array.from({ length: 5 }, (_, i) => replay(`a${i}`, { version: i ? 1 : 2 }));
    const candidate = Array.from({ length: 8 }, (_, i) => replay(`b${i}`, { version: i ? 1 : 2 }));
    const result = scoreCandidate(target, candidate, "T");
    expect(result.confidence).not.toBe("high");
    expect(result.evidence.actions.targetSamples).toBe(1);
  });

  test("actions-only leads do not claim nonexistent build or control evidence", () => {
    const a = replay("a"); const b = replay("b");
    for (const row of [a, b]) {
      delete row.opponent.playSignature.build; delete row.opponent.playSignature.controlGroups;
      delete row.opponent.strategy; delete row.opponent.opening;
    }
    const result = scoreCandidate([a], [b], "T");
    expect(result.evidence.actions).not.toBeNull();
    expect(result.caveats).not.toContain("build_only_reprocess_for_control_groups");
    expect(result.caveats).not.toContain("control_groups_only_no_build_match");
  });

  test("shared classifier labels are capped even with many games", () => {
    const a = Array.from({ length: 8 }, (_, i) => replay(`a${i}`));
    const b = Array.from({ length: 8 }, (_, i) => replay(`b${i}`));
    for (const row of [...a, ...b]) delete row.opponent.playSignature;
    const result = scoreCandidate(a, b, "T");
    expect(result.patternMatch).toBe(0.55);
    expect(result.confidence).toBe("low");
    expect(result.caveats).toContain("labels_only_build_evidence");
  });

  test("more samples cannot push a poorer fit above a closer well-observed replay", () => {
    const query = [replay("query")];
    const close = scoreCandidate(query, [replay("close")], "T");
    const familiar = scoreCandidate(query, Array.from({ length: 12 }, (_, i) => replay(`other${i}`, { slot: 7 })), "T");
    expect(close.rankScore).toBeGreaterThan(familiar.rankScore);
    expect(close.confidence).toBe("low");
  });

  test("depth alone does not turn a dissimilar player into a lead", () => {
    const candidate = { rankScore: 0.44, patternMatch: 0.44, evidenceQuality: 0.95, confidence: "medium", caveats: [] };
    expect(assessCandidates([candidate], false).status).toBe("insufficient");
  });

  test("close competing candidates downgrade high evidence and explain ambiguity", () => {
    const candidates = [0.86, 0.85].map((rankScore) => ({ rankScore, patternMatch: 0.9, evidenceQuality: 0.9, confidence: "high", caveats: [] }));
    expect(assessCandidates(candidates, false).status).toBe("ambiguous");
    expect(candidates.every((c) => c.confidence === "medium" && c.caveats.includes("ambiguous_candidates"))).toBe(true);
  });

  test("large pools preserve unknown mass and exact aggregation before display rounding", () => {
    const target = { buildGames: 1, controlGroupGames: 1, actionGames: 1 };
    const candidates = Array.from({ length: 499 }, () => ({ rankScore: 0.54, evidenceQuality: 0.1 }));
    const { unknownLikelihood } = attachOpenSetLikelihoods(candidates, target);
    expect(unknownLikelihood).toBeGreaterThan(0.7);
    const known = candidates.reduce((sum, c) => sum + c.likelihood, 0);
    expect(known + unknownLikelihood).toBeCloseTo(1, 4);
    const one = [{ rankScore: 0.54, evidenceQuality: 0.1 }];
    expect(attachOpenSetLikelihoods(one, target).unknownLikelihood).toBe(unknownLikelihood);
  });
});
