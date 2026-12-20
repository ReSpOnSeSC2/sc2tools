"use strict";

const { validateGameRecord } = require("../src/validation/gameRecord");

describe("multiplayer replay details", () => {
  const me = { pid: 3, side: "me", name: "Owner", race: "Terran", teamId: 1 };
  const opp = { pid: 2, side: "opp", name: "Rival", race: "Zerg", teamId: 2 };
  const other = { pid: 1, side: "other", name: "Ally", race: "Protoss", teamId: 1, buildLog: ["[0:15] Pylon"] };
  const game = {
    gameId: "team", date: "2026-12-01T12:00:00Z", result: "Victory", myRace: "Terran", map: "Arena",
    playerCount: 3, matchFormat: "team", playerBuildOrders: [me, opp, other],
  };

  test("accepts a complete roster in any slot order, including a free-for-all without team IDs", () => {
    expect(validateGameRecord(game).valid).toBe(true);
    const ffa = game.playerBuildOrders.map(({ teamId: _teamId, ...row }) => row);
    expect(validateGameRecord({ ...game, matchFormat: "ffa", playerBuildOrders: ffa }).valid).toBe(true);
  });

  test.each([
    { playerCount: 4 },
    { matchFormat: "1v1" },
    { playerBuildOrders: [me, opp, { ...other, pid: me.pid }] },
    { playerBuildOrders: [me, opp, { ...me, pid: 1 }] },
    { playerBuildOrders: [me, { ...other, pid: 2 }, other] },
    { playerBuildOrders: [me, { ...opp, teamId: 1 }, other] },
    { playerBuildOrders: [me, { ...opp, buildLog: [] }, other] },
    { macroBreakdown: { player_stats: { opponent: { pid: 1 } } } },
  ])("rejects ambiguous player attribution %#", (extra) => {
    expect(validateGameRecord({ ...game, ...extra }).valid).toBe(false);
  });

  test.each([
    { pid: 17 }, { name: " " }, { teamId: 0 },
    { buildLog: Array(5001).fill("Marine") }, { buildLog: ["x".repeat(257)] },
    { stats_events: [{ time: -1 }] }, { stats_events: [{ time: 0, unknown: "private" }] },
    { unit_timeline: [{ time: 0, my: { Drone: -1 } }] },
    { unit_timeline: [{ time: 0, my: { ["x".repeat(65)]: 1 } }] },
    { production_buildings: [{ name: "Nexus", born_time: 0, died_time: null }] },
  ])("rejects unbounded or malformed additional player evidence %#", (extra) => {
    const playerBuildOrders = [me, opp, { ...other, ...extra }];
    expect(validateGameRecord({ ...game, playerBuildOrders }).valid).toBe(false);
  });
});

describe("validateGameRecord", () => {
  test.each([
    [{ mmr: 4200, mmrSource: "replay" }, true],
    [{ mmrSource: "unavailable" }, true],
    [{ mmr: 4200 }, true],
    [{ mmrSource: "replay" }, false],
    [{ mmr: 4200, mmrSource: "unavailable" }, false],
    [{ mmr: 4200, mmrSource: "pulse" }, false],
    [{ mmr: 4200, mmrSource: "unverified" }, false],
  ])("validates opponent replay provenance %p", (opponent, expected) => {
    expect(validateGameRecord({ gameId: "provenance", date: "2026-09-01T12:00:00Z",
      result: "Victory", myRace: "Protoss", map: "Arena", opponent }).valid).toBe(expected);
  });

  test("validates in place instead of cloning heavy replay payloads", () => {
    const raw = {
      gameId: "memory-bounded",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      buildLog: ["[0:00] Nexus"],
    };
    const r = validateGameRecord(raw);
    expect(r.valid).toBe(true);
    if (r.valid) expect(r.value).toBe(raw);
  });

  test("accepts a minimal real-shaped record", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
    });
    expect(r.valid).toBe(true);
  });

  test("accepts a bounded opponent behavioral signature", () => {
    const r = validateGameRecord({
      gameId: "identity-signature",
      date: "2026-09-01T12:00:00.000Z",
      result: "Defeat",
      myRace: "Terran",
      map: "Ultralove",
      opponent: {
        race: "Protoss",
        playSignature: {
          version: 1,
          windowSec: 600,
          controlGroups: {
            events: 42,
            activeSeconds: 600,
            slots: [
              { slot: 1, set: 3, add: 1, recall: 30, doubleTap: 4 },
            ],
            transitions: [{ from: 1, to: 4, count: 7 }],
          },
          build: {
            milestones: [
              { atSec: 70, name: "Gateway" },
              { atSec: 105, name: "CyberneticsCore" },
            ],
          },
        },
      },
    });

    expect(r.valid).toBe(true);
  });

  test.each([
    { version: 99, windowSec: 600, build: { milestones: [{ atSec: 70, name: "Gateway" }] } },
    { version: 1, windowSec: 600 },
    {
      version: 1,
      windowSec: 600,
      controlGroups: { events: 1, activeSeconds: 60, slots: [] },
    },
    {
      version: 1,
      windowSec: 600,
      controlGroups: {
        events: 1,
        activeSeconds: 600,
        slots: Array.from({ length: 11 }, (_, slot) => ({
          slot: slot % 10,
          set: 1,
          add: 0,
          recall: 0,
          doubleTap: 0,
        })),
      },
    },
    {
      version: 1,
      windowSec: 600,
      build: { milestones: [{ atSec: 601, name: "Gateway" }] },
    },
  ])("rejects an invalid or unbounded behavioral signature: %#", (playSignature) => {
    const r = validateGameRecord({
      gameId: "bad-identity-signature",
      date: "2026-09-01T12:00:00.000Z",
      result: "Defeat",
      myRace: "Terran",
      map: "Ultralove",
      opponent: { race: "Protoss", playSignature },
    });

    expect(r.valid).toBe(false);
  });

  test("fails fast without retaining one error per invalid heavy-array item", () => {
    const r = validateGameRecord({
      gameId: "bounded-validation-errors",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      buildLog: Array.from({ length: 5000 }, () => 123),
      oppBuildLog: Array.from({ length: 5000 }, () => ({ invalid: true })),
    });
    expect(r.valid).toBe(false);
    if (!r.valid) expect(r.errors.length).toBeLessThanOrEqual(1);
  });

  test.each([
    { top3Leaks: [{ name: "X".repeat(121) }] },
    { top3Leaks: Array.from({ length: 4 }, () => ({ name: "Supply block" })) },
    { duration: { giant: true } },
    { macro_score: { giant: true } },
    { oppMmr: { giant: true } },
    { oppPulseId: { giant: true } },
    { oppRace: { giant: true } },
    { opp_strategy: { giant: true } },
  ])("rejects an unbounded allow-listed slim value", (extra) => {
    const r = validateGameRecord({
      gameId: "bounded-slim-alias",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      ...extra,
    });
    expect(r.valid).toBe(false);
  });

  test("accepts unit timeline side maps at the memory-safety boundaries", () => {
    const my = Object.fromEntries(Array.from({ length: 256 }, (_, i) => [
      `SyntheticUnit${String(i).padStart(3, "0")}`,
      1,
    ]));
    my["X".repeat(64)] = 1;
    delete my.SyntheticUnit000;
    const r = validateGameRecord({
      gameId: "timeline-boundary",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      macroBreakdown: {
        unit_timeline: [{ time: 100, my, opp: { Stalker: 4 } }],
      },
    });
    expect(r.valid).toBe(true);
  });

  describe("exact casualty ledger", () => {
    const event = { time: 123.45, owner: "opp", killer: "me", category: "workers", name: "Drone" };
    /** @param {unknown} casualty_events */
    const record = (casualty_events) => ({
      gameId: "casualties", date: "2026-10-18T12:00:00Z", result: "Victory",
      myRace: "Protoss", map: "Rainfall LE", macroBreakdown: { casualty_events },
    });

    test("accepts exact events, unattributed losses and explicit zero casualties in place", () => {
      for (const events of [[], [event, { ...event, owner: "me", killer: null, category: "units", name: "Stalker" }],
        [{ ...event, category: "buildings", name: "Hatchery", time: 86_400 }]]) {
        const raw = record(events);
        const result = validateGameRecord(raw);
        expect(result.valid).toBe(true);
        if (result.valid) expect(result.value).toBe(raw);
      }
    });

    test.each(["time", "owner", "killer", "category", "name"])("requires event %s", (key) => {
      const incomplete = /** @type {Record<string, any>} */ ({ ...event });
      delete incomplete[key];
      expect(validateGameRecord(record([incomplete])).valid).toBe(false);
    });

    test.each([
      { time: -0.01 }, { time: 86_400.01 }, { time: Infinity }, { time: NaN }, { time: "123" },
      { owner: "opponent" }, { owner: null }, { killer: "unknown" }, { category: "army" },
      { name: "" }, { name: "X".repeat(65) },
    ])("rejects malformed casualty fields: %p", (invalid) => {
      expect(validateGameRecord(record([{ ...event, ...invalid }])).valid).toBe(false);
    });

    test("bounds the ledger without truncating it", () => {
      expect(validateGameRecord(record(Array(20000).fill(event))).valid).toBe(true);
      expect(validateGameRecord(record(Array(20001).fill(event))).valid).toBe(false);
      expect(validateGameRecord(record(null)).valid).toBe(false);
    });
  });

  test.each([
    { ["X".repeat(65)]: 1 },
    Object.fromEntries(Array.from({ length: 257 }, (_, i) => [
      `SyntheticUnit${String(i).padStart(3, "0")}`,
      1,
    ])),
  ])("rejects an unbounded unit timeline side map", (my) => {
    const r = validateGameRecord({
      gameId: "timeline-unbounded",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      macroBreakdown: { unit_timeline: [{ time: 100, my, opp: {} }] },
    });
    expect(r.valid).toBe(false);
  });

  test("bounds every uploaded build-log line", () => {
    const base = {
      gameId: "bounded-log-line",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
    };
    expect(validateGameRecord({
      ...base,
      buildLog: ["X".repeat(256)],
      earlyBuildLog: ["X".repeat(256)],
      oppBuildLog: ["X".repeat(256)],
      oppEarlyBuildLog: ["X".repeat(256)],
    }).valid).toBe(true);
    for (const field of [
      "buildLog", "earlyBuildLog", "oppBuildLog", "oppEarlyBuildLog",
    ]) {
      expect(validateGameRecord({
        ...base,
        [field]: ["X".repeat(257)],
      }).valid).toBe(false);
    }
  });

  test("accepts a bounded resume marker with unique game-id aliases", () => {
    const r = validateGameRecord({
      gameId: "resume-3",
      date: "2026-08-10T03:57:19.000Z",
      result: "Victory",
      myRace: "Zerg",
      map: "Old Sun Temple LE",
      isResumedFromReplay: true,
      resumedReplayGameIds: ["resume-1", "resume-2"],
    });
    expect(r.valid).toBe(true);
  });

  test.each([
    { isResumedFromReplay: "true" },
    { resumedReplayGameIds: ["same", "same"] },
    { resumedReplayGameIds: Array.from({ length: 51 }, (_, i) => `g-${i}`) },
    { resumedReplayGameIds: [""] },
  ])("rejects malformed resume marker fields: %j", (fields) => {
    const r = validateGameRecord({
      gameId: "resume-invalid",
      date: "2026-08-10T03:57:19.000Z",
      result: "Victory",
      myRace: "Zerg",
      map: "Old Sun Temple LE",
      ...fields,
    });
    expect(r.valid).toBe(false);
  });

  test.each(["1v1", "team", "ffa", "other"])(
    "accepts and preserves matchFormat=%s",
    (matchFormat) => {
      const r = validateGameRecord({
        gameId: `format-${matchFormat}`,
        date: "2026-05-04T12:00:00.000Z",
        result: "Victory",
        myRace: "Protoss",
        map: "Goldenaura",
        matchFormat,
      });
      expect(r.valid).toBe(true);
      if (r.valid) {
        expect(/** @type {any} */ (r.value).matchFormat).toBe(matchFormat);
      }
    },
  );

  test("rejects an unknown matchFormat", () => {
    const r = validateGameRecord({
      gameId: "format-unknown",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      matchFormat: "8-player",
    });
    expect(r.valid).toBe(false);
  });

  test("accepts and preserves an optional selected ladder race", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      myLadderRace: "Random",
      map: "Goldenaura",
    });
    expect(r.valid).toBe(true);
    if (r.valid) {
      expect(/** @type {any} */ (r.value).myLadderRace).toBe("Random");
    }
  });

  test("rejects a non-string selected ladder race", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      myLadderRace: true,
      map: "Goldenaura",
    });
    expect(r.valid).toBe(false);
  });

  test("rejects bad result enum", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      result: "Win",
      myRace: "Protoss",
      map: "Goldenaura",
    });
    expect(r.valid).toBe(false);
  });

  test("rejects missing gameId", () => {
    const r = validateGameRecord({
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
    });
    expect(r.valid).toBe(false);
  });

  test("rejects non-ISO date", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "May 4 2026",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
    });
    expect(r.valid).toBe(false);
  });

  test("accepts and preserves an optional exact replay start time", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      startedAt: "2026-05-04T11:50:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
    });
    expect(r.valid).toBe(true);
    if (r.valid) {
      expect(/** @type {any} */ (r.value).startedAt).toBe(
        "2026-05-04T11:50:00.000Z",
      );
    }
  });

  test("rejects a non-ISO replay start time", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      startedAt: "ten minutes ago",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
    });
    expect(r.valid).toBe(false);
  });

  test("accepts and preserves replay game version/build provenance", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-07-01T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      gameVersion: "5.0.16.97425",
      gameBuild: 97425,
    });
    expect(r.valid).toBe(true);
    if (r.valid) {
      const value = /** @type {any} */ (r.value);
      expect(value.gameVersion).toBe("5.0.16.97425");
      expect(value.gameBuild).toBe(97425);
    }
  });

  test.each([
    { gameVersion: "5.0.16" },
    { gameVersion: "5.0.16-beta.97425" },
    { gameBuild: "97425" },
    { gameBuild: 0 },
  ])("rejects malformed replay version/build provenance: %j", (fields) => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-07-01T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      ...fields,
    });
    expect(r.valid).toBe(false);
  });

  test.each([
    ["replay", 5378],
    ["unavailable", undefined],
  ])("accepts myMmrSource=%s", (myMmrSource, myMmr) => {
    const raw = /** @type {any} */ ({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      myMmrSource,
    });
    if (myMmr !== undefined) raw.myMmr = myMmr;
    const r = validateGameRecord(raw);
    expect(r.valid).toBe(true);
  });

  test("rejects an unknown myMmrSource", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      myMmrSource: "pulse_current",
    });
    expect(r.valid).toBe(false);
  });

  test.each([
    { myMmrSource: "replay" },
    { myMmrSource: "unavailable", myMmr: 5378 },
  ])("rejects contradictory MMR provenance: %j", (mmrFields) => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      ...mmrFields,
    });
    expect(r.valid).toBe(false);
  });

  test("accepts opponent block when present", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      result: "Defeat",
      myRace: "Zerg",
      map: "Site Delta",
      opponent: {
        pulseId: "1234",
        displayName: "Foo#1",
        race: "Protoss",
        mmr: 4500,
        opening: "Pool first",
      },
    });
    expect(r.valid).toBe(true);
    if (r.valid) {
      expect(/** @type {any} */ (r.value).opponent.mmr).toBe(4500);
    }
  });

  test("accepts toonHandle and pulseCharacterId on opponent", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      opponent: {
        pulseId: "1-S2-1-716965",
        toonHandle: "1-S2-1-716965",
        pulseCharacterId: "994428",
        displayName: "BrenMcBash",
        race: "Terran",
      },
    });
    expect(r.valid).toBe(true);
    if (r.valid) {
      const opp = /** @type {any} */ (r.value).opponent;
      expect(opp.toonHandle).toBe("1-S2-1-716965");
      expect(opp.pulseCharacterId).toBe("994428");
    }
  });

  test.each([true, false])(
    "accepts opponent.mmrLookupAttempted=%s",
    (mmrLookupAttempted) => {
      const r = validateGameRecord({
        gameId: "abc-123",
        date: "2026-05-04T12:00:00.000Z",
        result: "Victory",
        myRace: "Protoss",
        map: "Goldenaura",
        opponent: {
          pulseCharacterId: "994428",
          race: "Terran",
          mmrLookupAttempted,
        },
      });
      expect(r.valid).toBe(true);
      if (r.valid) {
        expect(/** @type {any} */ (r.value).opponent.mmrLookupAttempted).toBe(
          mmrLookupAttempted,
        );
      }
    },
  );

  test("rejects a non-boolean opponent.mmrLookupAttempted", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      opponent: {
        pulseCharacterId: "994428",
        race: "Terran",
        mmrLookupAttempted: "true",
      },
    });
    expect(r.valid).toBe(false);
  });

  test("rejects non-numeric pulseCharacterId", () => {
    const r = validateGameRecord({
      gameId: "abc-123",
      date: "2026-05-04T12:00:00.000Z",
      result: "Victory",
      myRace: "Protoss",
      map: "Goldenaura",
      opponent: {
        pulseId: "1-S2-1-716965",
        pulseCharacterId: "not-a-number",
        displayName: "x",
        race: "Terran",
      },
    });
    expect(r.valid).toBe(false);
  });

  // Locks down the shape the agent v0.4.0+ ships on every replay
  // upload. Without these passing through, the SPA's MacroBreakdown
  // drilldown and dual-build timeline render their empty states
  // ("Macro breakdown not available" / "No opponent build extracted
  // yet") even on freshly uploaded games, because the cloud doesn't
  // store the .SC2Replay binary and can't recompute later.
  test("preserves macroBreakdown + oppBuildLog from a v0.4 agent payload", () => {
    const r = validateGameRecord({
      gameId: "2026-05-06T17:48:32|Hunter|White Rabbit LE|522",
      date: "2026-05-06T17:48:32Z",
      result: "Victory",
      myRace: "Protoss",
      map: "White Rabbit LE",
      durationSec: 522,
      myBuild: "PvP - AlphaStar (4 Adept/Oracle)",
      macroScore: 78,
      apm: 200,
      spq: 80,
      opponent: {
        displayName: "Hunter",
        race: "P",
        toonHandle: "1-S2-2-690921",
        pulseId: "1-S2-2-690921",
        strategy: "Protoss - Standard Expand",
      },
      buildLog: ["[0:00] Nexus", "[0:26] Pylon", "[0:53] Gateway"],
      earlyBuildLog: ["[0:00] Nexus", "[0:26] Pylon"],
      oppBuildLog: [
        "[0:00] Nexus",
        "[0:30] Pylon",
        "[2:00] Gateway",
        "[3:30] RoboticsFacility",
      ],
      oppEarlyBuildLog: ["[0:00] Nexus", "[0:30] Pylon"],
      macroBreakdown: {
        raw: { sq: 80, base_score: 75 },
        all_leaks: [
          { name: "Chrono", detail: "5/8", penalty: 2, mineral_cost: 200 },
        ],
        top_3_leaks: [
          { name: "Chrono", detail: "5/8", penalty: 2, mineral_cost: 200 },
        ],
        stats_events: [
          { time: 0, food_used: 12, minerals_current: 50 },
          { time: 60, food_used: 22, minerals_current: 250 },
        ],
        opp_stats_events: [{ time: 0, food_used: 12 }],
      },
      apmCurve: {
        window_sec: 30,
        has_data: true,
        players: [
          { pid: 1, name: "Me", race: "Protoss", samples: [] },
          { pid: 2, name: "Opp", race: "Zerg", samples: [] },
        ],
      },
      // Exercises the additionalProperties: true escape hatch — newer
      // agents may add fields (e.g. spatial extracts for Map Intel)
      // that weren't in the schema when an older API was deployed.
      // These must pass through unchanged.
      spatial: {
        map_bounds: { minX: 0, minY: 0, maxX: 200, maxY: 200 },
        buildings: [{ x: 100, y: 100 }],
      },
    });
    expect(r.valid).toBe(true);
    if (r.valid) {
      const v = /** @type {any} */ (r.value);
      expect(Array.isArray(v.oppBuildLog)).toBe(true);
      expect(v.oppBuildLog.length).toBe(4);
      expect(v.macroBreakdown).toBeDefined();
      expect(v.macroBreakdown.top_3_leaks.length).toBe(1);
      expect(v.macroBreakdown.stats_events.length).toBe(2);
      expect(v.apmCurve.has_data).toBe(true);
      // Forward-compat: spatial isn't in the schema yet but must
      // round-trip via additionalProperties: true.
      expect(v.spatial.map_bounds.maxX).toBe(200);
    }
  });
});

/** @param {any} mapPlayback */
const withPlayback = (mapPlayback) => ({
  gameId: "casts-1",
  date: "2026-05-04T12:00:00.000Z",
  result: "Victory",
  myRace: "Protoss",
  map: "Goldenaura",
  mapPlayback,
});

const BASE_PLAYBACK = {
  v: 5,
  mapName: "Goldenaura",
  gameLength: 900,
  bounds: { minX: 0, minY: 0, maxX: 200, maxY: 200 },
  spawns: [],
  battles: [],
  buildings: [],
  units: [],
  resources: [],
  stats: { me: [], opp: [] },
};

describe("validateGameRecord — mapPlayback casts (v5)", () => {
  test("accepts a v5 payload carrying casts", () => {
    const r = validateGameRecord(
      withPlayback({
        ...BASE_PLAYBACK,
        casts: [
          { o: 0, a: "PsiStorm", t: 301.4, x: 100.1, y: 90.2 },
          { o: 1, a: "FungalGrowth", t: 305, x: 101, y: 91 },
          // Self-cast the engine could not place: x/y omitted entirely.
          { o: 0, a: "Stim", t: 310 },
        ],
      }),
    );
    expect(r.valid).toBe(true);
    if (r.valid) {
      const v = /** @type {any} */ (r.value);
      expect(v.mapPlayback.casts.length).toBe(3);
      expect(v.mapPlayback.casts[2].x).toBeUndefined();
    }
  });

  test("casts stay optional — v4 and older payloads are untouched", () => {
    // The API has no recompute path, so almost every stored game will
    // never gain a casts array. Absence must remain valid forever.
    const r = validateGameRecord(withPlayback({ ...BASE_PLAYBACK, v: 4 }));
    expect(r.valid).toBe(true);
  });

  test("rejects casts with the wrong field types", () => {
    const r = validateGameRecord(
      withPlayback({ ...BASE_PLAYBACK, casts: [{ o: "me", a: "PsiStorm", t: 5 }] }),
    );
    expect(r.valid).toBe(false);
    if (!r.valid) expect(r.errors.join(" ")).toMatch(/casts/);
  });

  test("bounds the casts array", () => {
    const tooMany = Array.from({ length: 2001 }, () => ({
      o: 0,
      a: "ChronoBoost",
      t: 1,
    }));
    const r = validateGameRecord(withPlayback({ ...BASE_PLAYBACK, casts: tooMany }));
    expect(r.valid).toBe(false);

    const atCap = Array.from({ length: 2000 }, () => ({
      o: 0,
      a: "ChronoBoost",
      t: 1,
    }));
    expect(validateGameRecord(withPlayback({ ...BASE_PLAYBACK, casts: atCap })).valid).toBe(
      true,
    );
  });
});

describe("validateGameRecord observed replay payloads", () => {
  test("preserves observed attacks on units and defensive structures", () => {
    const mapPlayback = {
      ...BASE_PLAYBACK, v: 6,
      fidelity: { positions: "engine", attacks: "observed", complete: true },
      units: [{ id: "4294967301", name: "Marine", attacks: [10.125, 11.375], aim: [10.125, 20, 30] }],
      buildings: [{ id: "4294967302", name: "PhotonCannon", attacks: [10.75], aim: [10.75, 40, 50] }],
    };
    const result = validateGameRecord(withPlayback(mapPlayback));
    expect(result.valid).toBe(true);
    if (result.valid) expect(/** @type {any} */ (result.value).mapPlayback).toEqual(mapPlayback);
  });

  test.each([
    { attacks: ["10.5"] },
    { attacks: [-1] },
    { attacks: Array.from({ length: 16385 }, () => 10) },
    { aim: [10, "unknown", 20] },
  ])("rejects malformed or oversized observed attacks: %j", (unit) => {
    expect(validateGameRecord(withPlayback({ ...BASE_PLAYBACK, units: [unit] })).valid).toBe(false);
  });

  test("preserves v6 observation identities, forms and spell references", () => {
    const mapPlayback = {
      ...BASE_PLAYBACK,
      v: 6,
      fidelity: { positions: "engine", paths: "observed", creep: "observed", complete: true },
      units: [{ id: "18446744073709551615", owner: "me", name: "Zergling", born: 0.045,
        died: null, wp: [0.045, 20, 30, 0.089, 21, 30],
        forms: [{ t: 10.2, name: "Baneling" }], hidden: [3, 4] }],
      casts: [{ o: 0, a: "Stim", t: 1.234, casterUnitIds: [4194305] }],
      creep: { width: 2, height: 2, encoding: "rle", frames: [{ t: 0, runs: [1, 2] }] },
    };
    const result = validateGameRecord(withPlayback(mapPlayback));
    expect(result.valid).toBe(true);
    if (result.valid) expect(/** @type {any} */ (result.value).mapPlayback).toEqual(mapPlayback);
  });

  test("accepts the v6 unit budget and rejects overflow", () => {
    const units = Array.from({ length: 4000 }, (_, i) => ({ id: i + 1, wp: [0, 20, 30] }));
    expect(validateGameRecord(withPlayback({ ...BASE_PLAYBACK, v: 6, units })).valid).toBe(true);
    units.push({ id: 4001, wp: [0, 20, 30] });
    expect(validateGameRecord(withPlayback({ ...BASE_PLAYBACK, v: 6, units })).valid).toBe(false);
  });
});

describe("validateGameRecord - upload provenance", () => {
  const base = {
    gameId: "provenance-fields",
    date: "2026-09-27T12:00:00.000Z",
    result: "Victory",
    myRace: "Protoss",
    map: "Site Delta LE",
  };

  test.each([
    ["1.6.3", true],
    ["1.6.3-rc.1", true],
    ["1.6.3+build.5", true],
    ["1.6.3-rc.1+build.5", true],
    ["10.0.0", true],
    ["1.6", false],
    ["v1.6.3", false],
    ["1.6.3-", false],
    ["1.6.3+", false],
    ["1.6.3-rc..1", false],
    ["1.6.3 ", false],
    [`1.6.3-${"a".repeat(35)}`, false],
    [163, false],
  ])("engineVersion %p valid=%p", (engineVersion, expected) => {
    expect(validateGameRecord({ ...base, engineVersion }).valid).toBe(expected);
  });

  test.each([
    ["agent", true],
    ["browser", true],
    ["desktop", false],
    ["", false],
    [true, false],
  ])("ingestSource %p valid=%p", (ingestSource, expected) => {
    expect(validateGameRecord({ ...base, ingestSource }).valid).toBe(expected);
  });
});

describe("validateGameRecord - reported agent parse version", () => {
  const base = { gameId: "agent-provenance", date: "2026-09-27T12:00:00.000Z", result: "Victory", myRace: "Protoss", map: "Site Delta LE" };
  test.each([
    ["0.24.9", true],
    ["0.24.9-rc.1+build.7", true],
    [`0.24.9-${"a".repeat(33)}`, true],
    [`0.24.9-${"a".repeat(34)}`, false],
    ["latest", false],
    ["v0.24.9", false],
    ["0.24", false],
    ["0.24.9-", false],
    ["0.24.9-rc..1", false],
    ["0.24.9 ", false],
    [249, false],
    [null, false],
    [{ version: "0.24.9" }, false],
    [["0.24.9"], false],
  ])("agentVersion %p valid=%p", (agentVersion, expected) => {
    const result = validateGameRecord({ ...base, agentVersion });
    expect(result.valid).toBe(expected);
    if (expected) {
      if (!result.valid) throw new Error("expected valid agent parse version");
      expect(result.value).toHaveProperty("agentVersion", agentVersion);
    }
  });

  test("versions are optional and unrelated future fields remain forward compatible", () => {
    const value = { ...base, futureAnalyzerField: { enabled: true } };
    const result = validateGameRecord(value);
    expect(result.valid).toBe(true);
    if (!result.valid) throw new Error("expected valid optional parse provenance");
    expect(result.value).toBe(value);
    expect(result.value).not.toHaveProperty("engineVersion");
    expect(result.value).not.toHaveProperty("agentVersion");
    expect(result.value).toHaveProperty("futureAnalyzerField", { enabled: true });
  });
});


test("accepts the optional heavy engine fields and rejects misaligned supply or unbounded mechanics", () => {
  const game = { gameId: "new-engine", date: "2026-11-11T10:00:00Z", result: "Victory",
    myRace: "Protoss", map: "Arena", buildLog: ["[0:00] Nexus", "[0:15] Pylon"],
    buildLogFull: ["[0:00] Probe", "[0:00] Nexus", "[0:15] Pylon"], buildLogSupply: [12, null],
    groupsUsed: 1, cameraReturnsPerMin: 0,
    macroBreakdown: { myMechanics: { activeSeconds: 120, phases: [{ startSec: 0, endSec: 120 }],
      groups: [{ slot: 2, sets: 1, recalls: 5, recallsPerMin: 2.5 }] } },
  };
  expect(validateGameRecord(game).valid).toBe(true);
  expect(validateGameRecord({ ...game, buildLogSupply: [12] }).valid).toBe(false);
  expect(validateGameRecord({ ...game, groupsUsed: 11 }).valid).toBe(false);
  game.macroBreakdown.myMechanics.groups[0].slot = 10;
  expect(validateGameRecord(game).valid).toBe(false);
});
