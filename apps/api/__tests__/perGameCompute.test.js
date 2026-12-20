// @ts-nocheck
"use strict";

const {
  parseBuildLogLines,
  eventsToStartTime,
  PerGameComputeService,
  MacroBackfillService,
} = require("../src/services/perGameCompute");
const { original } = require("./helpers/corpusStamp");

/** Fields the caller's own stages set in a stamped games update (the change stamp issues a pipeline). */
const setFields = (update) => original(update).flatMap((stage) => Object.keys(stage.$set ?? {}));

describe("services/perGameCompute", () => {
  test("ownership-only polling reads a projected slim row without the detail store", async () => {
    const findOne = jest.fn().mockResolvedValue({ _id: "owned" });
    const detailRead = jest.fn();
    const service = new PerGameComputeService({ games: { findOne } }, { gameDetails: { findOne: detailRead } });
    expect(await service.hasGame("u", "g")).toBe(true);
    expect(findOne).toHaveBeenCalledWith(expect.objectContaining({ userId: "u", gameId: "g" }), { projection: { _id: 1 } });
    expect(detailRead).not.toHaveBeenCalled();
    findOne.mockResolvedValue(null);
    expect(await service.hasGame("other", "g")).toBe(false);
  });

  describe("foreground replay details", () => {
    test("stamps both sides from the existing detail read using start-time supply", async () => {
      const detailRead = jest.fn().mockResolvedValue({
        buildLog: ["[0:17] Pylon", "[0:45] Marine"], oppBuildLog: ["[0:00] Hatchery"],
        macroBreakdown: { stats_events: [{ time: 0, food_used: 12 }, { time: 20, food_used: 16 }, { time: 44, food_used: 30 }], opp_stats_events: [{ time: 0, food_used: 13 }] },
      });
      const service = new PerGameComputeService({ games: { findOne: async () => ({ gameId: "g", myRace: "Protoss" }) } }, { gameDetails: { findOne: detailRead } });
      const result = await service.buildOrder("owner", "g");
      expect(result.events.find(event => event.name === "Pylon")).toMatchObject({ supply: 12, supplyApprox: true });
      // Marine's recorded completion is45; construction start precedes44.
      expect(result.events.find(event => event.name === "Marine")).toMatchObject({ supply: 16, supplyApprox: true, complete_time: 45 });
      expect(result.opp_events[0]).toMatchObject({ supply: 13, supplyApprox: true });
      expect(detailRead).toHaveBeenCalledTimes(1);
    });
    const stored = {
      buildLog: ["[0:00] Nexus", "[0:17] Pylon"],
      oppBuildLog: ["[0:00] Hatchery"],
      macroBreakdown: { raw: { sq: 74 }, stats_events: [{ t: 0 }], casualty_events: [
        { time: 110.25, owner: "opp", killer: "me", category: "workers", name: "Drone" },
        { time: 240, owner: "me", killer: null, category: "units", name: "Marine" },
      ] },
      apmCurve: { window_sec: 30, has_data: true, players: [{ name: "You", samples: [] }] },
    };

    test.each(["legacy inline", "detail store"])("serves %s analytics using the game's owner", async (location) => {
      const row = { gameId: "g", myRace: "Protoss", macroScore: 74, durationSec: 548 };
      if (location === "legacy inline") Object.assign(row, stored);
      const findOne = jest.fn(async ({ userId, gameId }) => (
        userId === "owner" && gameId === "g" ? row : null
      ));
      const detailRead = jest.fn().mockResolvedValue(location === "detail store" ? stored : null);
      const service = new PerGameComputeService({ games: { findOne } }, { gameDetails: { findOne: detailRead } });

      expect(await service.buildOrder("owner", "g")).toMatchObject({
        my_status: "ok", opp_status: "ok", events: [{ name: "Nexus" }, { name: "Pylon" }],
      });
      expect(await service.macroBreakdown("owner", "g")).toMatchObject({ ok: true, macro_score: 74, ...stored.macroBreakdown });
      expect(await service.apmCurve("owner", "g")).toMatchObject({ ok: true, ...stored.apmCurve });
      expect(detailRead).toHaveBeenCalledWith("owner", "g", expect.objectContaining({
        fields: ["buildLog", "buildLogFull", "buildLogSupply", "oppBuildLog", "macroBreakdown"],
      }));
      detailRead.mockClear();
      expect(await service.buildOrder("other", "g")).toBeNull();
      expect(await service.macroBreakdown("other", "g")).toBeNull();
      expect(await service.apmCurve("other", "g")).toBeNull();
      expect(detailRead).not.toHaveBeenCalled();
    });

    test("authoritative details replace empty or stale inline fields with a per-field legacy fallback", async () => {
      const service = new PerGameComputeService({ games: { findOne: async () => ({
        gameId: "g", buildLog: [], oppBuildLog: ["[0:00] Hatchery"],
        macroBreakdown: null, apmCurve: { has_data: false },
      }) } }, { gameDetails: { findOne: async () => ({
        buildLog: stored.buildLog, macroBreakdown: stored.macroBreakdown, apmCurve: stored.apmCurve,
      }) } });
      expect(await service.buildOrder("u", "g")).toMatchObject({ my_status: "ok", opp_status: "ok" });
      expect(await service.macroBreakdown("u", "g")).toMatchObject({ ok: true, ...stored.macroBreakdown });
      expect(await service.apmCurve("u", "g")).toMatchObject({ ok: true, ...stored.apmCurve });
    });

    test.each(["buildOrder", "macroBreakdown", "apmCurve"])("%s reports read failure instead of absent analytics", async (method) => {
      const cause = Object.assign(new Error("storage access denied"), { statusCode: 403 });
      const service = new PerGameComputeService({ games: { findOne: async () => ({ gameId: "g" }) } }, {
        gameDetails: { findOne: async () => { throw cause; } },
      });
      await expect(service[method]("u", "g")).rejects.toMatchObject({
        status: 503, code: "game_details_unavailable", cause,
      });
    });

    test("apmCurve echoes the curve version so clients can skip pre-v2 curves", async () => {
      const serve = (apmCurve) => new PerGameComputeService(
        { games: { findOne: async () => ({ gameId: "g", durationSec: 470 }) } },
        { gameDetails: { findOne: async () => ({ apmCurve }) } },
      ).apmCurve("u", "g");
      const players = [{ pid: 1, is_me: true, avg_apm: 189.7, samples: [{ t: 0, apm: 150, spm: 20 }] }];
      expect(await serve({ v: 2, window_sec: 30, has_data: true, players }))
        .toMatchObject({ ok: true, v: 2, players });
      expect(await serve({ window_sec: 30, has_data: true, players: [] }))
        .toMatchObject({ ok: true, v: 1 });
      expect(await serve({ v: "2", window_sec: 30, has_data: true, players: [] }))
        .toMatchObject({ v: 1 });
    });

    test("a genuine absence keeps the not-computed response", async () => {
      const service = new PerGameComputeService({ games: { findOne: async () => ({ gameId: "g", macroScore: 74 }) } }, {
        gameDetails: { findOne: async () => null },
      });
      expect(await service.buildOrder("u", "g")).toMatchObject({ my_status: "not_extracted", opp_status: "not_extracted", events: [] });
      expect(await service.macroBreakdown("u", "g")).toEqual({ ok: false, code: "not_computed" });
    });

    test.each([undefined, []])("preserves casualty availability (%p) without fetching map playback", async (events) => {
      const macroBreakdown = { unit_timeline: [{ time: 10, my: { Probe: 8 }, opp: {} }] };
      if (events !== undefined) macroBreakdown.casualty_events = events;
      const findOne = jest.fn().mockResolvedValue({ gameId: "g" });
      const detailRead = jest.fn().mockResolvedValue({ macroBreakdown });
      const service = new PerGameComputeService({ games: { findOne } }, { gameDetails: { findOne: detailRead } });
      const result = await service.macroBreakdown("owner", "g");
      if (events === undefined) expect(result).not.toHaveProperty("casualty_events");
      else expect(result.casualty_events).toEqual([]);
      expect(detailRead).toHaveBeenCalledTimes(1);
      expect(detailRead).toHaveBeenCalledWith("owner", "g", expect.objectContaining({ fields: ["macroBreakdown"] }));
      expect(findOne.mock.calls[0][1].projection).not.toHaveProperty("mapPlayback");
    });

    test("a macro recompute persists the exact ledger to the detail store", async () => {
      const date = new Date("2026-10-18T12:00:00Z");
      const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
      const upsert = jest.fn();
      const service = new PerGameComputeService({ games: { updateOne, findOne: async () => ({ date }) } }, {
        gameDetails: { upsert },
      });
      await service.writeMacroBreakdown("owner", "g", { macroScore: 74, breakdown: stored.macroBreakdown });
      expect(upsert).toHaveBeenCalledWith("owner", "g", date, { macroBreakdown: stored.macroBreakdown });
      expect(setFields(updateOne.mock.calls[0][1]).filter((field) => field.startsWith("macro"))).toEqual(["macroScore"]);
    });

    test.each([null, [{ time: -1 }], Array(20001).fill(stored.macroBreakdown.casualty_events[0])])(
      "rejects a malformed recomputed casualty ledger before writing", async (casualty_events) => {
        const updateOne = jest.fn();
        const upsert = jest.fn();
        const service = new PerGameComputeService({ games: { updateOne } }, { gameDetails: { upsert } });
        await expect(service.writeMacroBreakdown("owner", "g", {
          macroScore: 74, breakdown: { casualty_events },
        })).rejects.toMatchObject({ status: 400, code: "invalid_casualty_events" });
        expect(updateOne).not.toHaveBeenCalled();
        expect(upsert).not.toHaveBeenCalled();
      },
    );
  });

  describe("parseBuildLogLines", () => {
    test("returns [] for non-array input", () => {
      expect(parseBuildLogLines(null)).toEqual([]);
      expect(parseBuildLogLines(undefined)).toEqual([]);
      expect(parseBuildLogLines("[1:23] Pylon")).toEqual([]);
    });

    test("parses [m:ss] Name lines and sorts chronologically", () => {
      const events = parseBuildLogLines([
        "[2:14] Stalker",
        "[1:23] Pylon",
        "[3:45] Stargate",
      ]);
      expect(events).toHaveLength(3);
      // Pylon is recognised as a building via the local known-buildings
      // fallback even with no catalog supplied — keeps the macro
      // breakdown's Buildings roster populated for cold-start requests
      // and deployments without the JSON catalog file on disk.
      expect(events[0]).toMatchObject({
        time: 83,
        time_display: "1:23",
        name: "Pylon",
        display: "Pylon",
        race: "Neutral",
        category: "building",
        tier: 0,
        is_building: true,
      });
      expect(events.map((e) => e.name)).toEqual(["Pylon", "Stalker", "Stargate"]);
    });

    test("uses local known-buildings fallback when catalog is null", () => {
      // Without the catalog file available, parseBuildLogLines used to
      // tag every event with is_building: false. The new fallback set
      // keeps the classification correct for the common buildings.
      const events = parseBuildLogLines([
        "[0:30] Stalker",
        "[1:00] Pylon",
        "[1:15] Hatchery",
        "[1:30] CommandCenter",
        "[2:00] WarpGate",
      ]);
      const byName = new Map(events.map((e) => [e.name, e]));
      expect(byName.get("Stalker")?.is_building).toBe(false);
      expect(byName.get("Pylon")?.is_building).toBe(true);
      expect(byName.get("Hatchery")?.is_building).toBe(true);
      expect(byName.get("CommandCenter")?.is_building).toBe(true);
      expect(byName.get("WarpGate")?.is_building).toBe(true);
    });

    test("tags upgrade events with category=upgrade via the catalog-independent fallback", () => {
      // Without the catalog JSON on disk, ``parseBuildLogLines`` used
      // to set ``category: "unknown"`` for every research event — the
      // macro-breakdown Upgrades chip row, the BuildOrderTimeline
      // upgrade tier, the Save-as-Build flow, and the custom-build
      // editor all key on ``category === "upgrade"`` and dropped them.
      // The new known-upgrade fallback restores the tagging end-to-end.
      const events = parseBuildLogLines([
        "[0:30] Stalker",            // unit, category=unknown is OK
        "[1:00] WarpGateResearch",   // upgrade
        "[2:30] BlinkTech",          // upgrade
        "[3:00] AdeptPiercingAttack",// upgrade
        "[4:00] ProtossGroundWeaponsLevel1",// upgrade
        "[5:00] Charge",             // upgrade
        "[1:30] CyberneticsCore",    // building
      ]);
      const byName = new Map(events.map((e) => [e.name, e]));
      expect(byName.get("WarpGateResearch")?.category).toBe("upgrade");
      expect(byName.get("WarpGateResearch")?.is_building).toBe(false);
      expect(byName.get("BlinkTech")?.category).toBe("upgrade");
      expect(byName.get("AdeptPiercingAttack")?.category).toBe("upgrade");
      expect(byName.get("AdeptPiercingAttack")?.name).toBe(
        "AdeptPiercingAttack",
      );
      expect(byName.get("AdeptPiercingAttack")?.display).toBe(
        "Resonating Glaives",
      );
      expect(byName.get("ProtossGroundWeaponsLevel1")?.category).toBe("upgrade");
      expect(byName.get("Charge")?.category).toBe("upgrade");
      // Buildings and units stay correctly classified — upgrade fallback
      // never overrides a positive building match.
      expect(byName.get("CyberneticsCore")?.is_building).toBe(true);
      expect(byName.get("CyberneticsCore")?.category).toBe("building");
      expect(byName.get("Stalker")?.is_building).toBe(false);
    });

    test("upgrade fallback recognises Terran and Zerg research names", () => {
      const events = parseBuildLogLines([
        "[3:00] Stimpack",
        "[3:30] ShieldWall",
        "[4:00] PunisherGrenades",
        "[5:00] ZerglingMovementSpeed",
        "[6:00] CentrifugalHooks",
        "[7:00] GlialReconstitution",
        "[8:00] NeuralParasite",
      ]);
      for (const ev of events) {
        expect(ev.category).toBe("upgrade");
        expect(ev.is_building).toBe(false);
      }
    });

    test("upgrade variant patterns tag every sc2reader spelling of the tiered families", () => {
      // sc2reader's tiered weapons/armor names drift across SC2
      // expansions and commander modes. The regex fallback in
      // ``isKnownUpgrade`` catches every variant the production corpus
      // has ever produced — singular vs plural Armor, HotS combined
      // ``TerranVehicleAndShipArmors``, lowercase-and
      // ``TerranVehicleandShipPlating``, Mengsk co-op
      // VanadiumPlating/UltraCapacitors suffixes, Zerg Weapons vs
      // Attacks drift, Zerg Armor/Carapace drift.
      const lines = [
        // Protoss singular + plural Armor.
        "[4:00] ProtossGroundArmorLevel2",
        "[4:01] ProtossGroundArmorsLevel2",
        "[4:02] ProtossAirArmorLevel3",
        "[4:03] ProtossAirArmorsLevel3",
        // Terran armor variants.
        "[5:00] TerranInfantryArmorLevel1",
        "[5:01] TerranInfantryArmorsLevel1",
        "[5:02] TerranInfantryArmorsVanadiumPlatingLevel2",
        // Terran weapons + commander-mode tag.
        "[5:10] TerranInfantryWeaponsUltraCapacitorsLevel3",
        // Terran combined vehicle/ship armor — every spelling.
        "[6:00] TerranVehicleAndShipArmorsLevel1",
        "[6:01] TerranVehicleArmorsLevel2",
        "[6:02] TerranShipArmorsLevel3",
        "[6:03] TerranVehicleandShipPlatingLevel1",
        "[6:04] TerranVehicleArmorsVanadiumPlatingLevel2",
        // Zerg Weapons/Attacks drift.
        "[7:00] ZergMeleeAttacksLevel1",
        "[7:01] ZergMeleeWeaponsLevel1",
        "[7:02] ZergMissileAttacksLevel2",
        "[7:03] ZergFlyerAttacksLevel3",
        // Zerg Armor/Carapace drift.
        "[8:00] ZergGroundArmorsLevel1",
        "[8:01] ZergGroundCarapaceLevel1",
        "[8:02] ZergFlyerCarapaceLevel2",
        "[8:03] ZergFlyerArmorsLevel2",
      ];
      const events = parseBuildLogLines(lines);
      expect(events.length).toBe(lines.length);
      for (const ev of events) {
        expect(ev.category).toBe("upgrade");
        expect(ev.is_building).toBe(false);
      }
    });

    test("strips noise lines (Beacon, Reward, Spray)", () => {
      const events = parseBuildLogLines([
        "[0:00] Beacon (Place)",
        "[0:00] Reward",
        "[0:00] Spray",
        "[1:00] Pylon",
      ]);
      expect(events).toHaveLength(1);
      expect(events[0].name).toBe("Pylon");
    });

    test("uses the catalog when supplied", () => {
      const catalog = {
        lookup: (n) => {
          if (n === "Pylon") {
            return {
              display: "Pylon (Building)",
              race: "Protoss",
              category: "supply",
              tier: 1,
              isBuilding: true,
              comp: { food: 8 },
            };
          }
          return null;
        },
      };
      const events = parseBuildLogLines(["[1:00] Pylon"], catalog);
      expect(events[0]).toMatchObject({
        display: "Pylon (Building)",
        race: "Protoss",
        category: "supply",
        tier: 1,
        is_building: true,
        comp: { food: 8 },
      });
    });

    test("correlates named/timed proxy evidence one-to-one", () => {
      const events = parseBuildLogLines(
        ["[1:00] Barracks", "[1:30] Barracks", "[1:40] Marine"],
        null,
        [
          { name: "Barracks", time: 90.8, x: 80, y: 80 },
        ],
        true,
      );
      expect(events[0].is_proxy).toBe(false);
      expect(events[1].is_proxy).toBe(true);
      expect(events[2].is_proxy).toBeUndefined();
    });

    test("same-name correlation chooses the globally closest event", () => {
      const events = parseBuildLogLines(
        ["[1:30] Barracks", "[1:31] Barracks"],
        null,
        [{ name: "Barracks", time: 91.1, x: 80, y: 80 }],
        true,
      );
      expect(events[0].is_proxy).toBe(false);
      expect(events[1].is_proxy).toBe(true);
    });

    test("same-name correlation maximizes cardinality before timestamp cost", () => {
      const events = parseBuildLogLines(
        ["[1:30] Barracks", "[1:32] Barracks"],
        null,
        [
          // Greedy closest-edge matching consumes 91.9 on the 92s event and
          // strands 93.9. The complete assignment is 90↔91.9, 92↔93.9.
          { name: "Barracks", time: 91.9, x: 80, y: 80 },
          { name: "Barracks", time: 93.9, x: 81, y: 80 },
        ],
        true,
      );
      expect(events.map((event) => event.is_proxy)).toEqual([true, true]);
    });

    test("coverage stamp marks home structures false; legacy rows stay unknown", () => {
      const classified = parseBuildLogLines(
        ["[1:30] Barracks"], null, [], true,
      );
      expect(classified[0]).toMatchObject({
        is_proxy: false,
        proxy_classification_known: true,
      });

      const legacy = parseBuildLogLines(
        ["[1:30] Barracks"], null, [{ x: 80, y: 80 }], false,
      );
      expect(legacy[0].is_proxy).toBeUndefined();
      expect(legacy[0].proxy_classification_known).toBeUndefined();
    });

    test("unstamped legacy and incomplete stamped candidates stay unknown", () => {
      const legacyNamed = parseBuildLogLines(
        ["[1:30] Barracks"],
        null,
        [{ name: "Barracks", time: 90, x: 80, y: 80 }],
        false,
      );
      expect(legacyNamed[0].proxy_classification_known).toBeUndefined();

      for (const candidates of [
        [{ name: "Barracks", time: 90, x: 80 }],
        [{ name: "Barracks", time: 200, x: 80, y: 80 }],
      ]) {
        const incomplete = parseBuildLogLines(
          ["[1:30] Barracks"], null, candidates, true,
        );
        expect(incomplete[0].is_proxy).toBeUndefined();
        expect(incomplete[0].proxy_classification_known).toBeUndefined();
      }
    });

    test("ignores lines that don't match the [m:ss] regex", () => {
      const events = parseBuildLogLines([
        "garbage",
        "[abc] thing",
        "[1:00] Pylon",
      ]);
      expect(events).toHaveLength(1);
    });

    test("survives a catalog lookup that throws", () => {
      const catalog = {
        lookup: () => {
          throw new Error("boom");
        },
      };
      const events = parseBuildLogLines(["[1:00] Pylon"], catalog);
      expect(events[0].display).toBe("Pylon");
    });

    test("preserves recorded times — rule evaluator depends on this", () => {
      // The build-rule evaluator and ML training surface are calibrated
      // against the timestamps the agent recorded (start for non-morph
      // structures, finish for units / morphs / upgrades). Display
      // surfaces apply a separate ``eventsToStartTime`` normalization.
      // If parseBuildLogLines starts shifting times silently, every
      // user-saved custom build's ``time_lt`` thresholds would
      // change semantics overnight. Lock this in.
      const events = parseBuildLogLines([
        "[1:23] Pylon",
        "[2:14] Stalker",
        "[5:00] Lair",
        "[7:00] WarpGateResearch",
      ]);
      const byName = new Map(events.map((e) => [e.name, e.time]));
      expect(byName.get("Pylon")).toBe(83);
      expect(byName.get("Stalker")).toBe(134);
      expect(byName.get("Lair")).toBe(300);
      expect(byName.get("WarpGateResearch")).toBe(420);
    });
  });

  test("a Prism completed after the drop deadline stays late despite its earlier display start", () => {
    const recorded = parseBuildLogLines(["[6:01] WarpPrism"]);
    const [display] = eventsToStartTime(recorded);
    expect(display.time).toBeLessThan(360);
    expect(display.complete_time).toBe(361);
    // Display projection must leave the raw classifier clock untouched.
    expect(recorded[0].time).toBe(361);
  });

  describe("eventsToStartTime", () => {
    test("rewinds finish-time events using the build-duration table", () => {
      const recorded = parseBuildLogLines([
        "[1:23] Pylon",
        "[3:00] Stalker",
        "[5:00] Lair",
        "[5:30] OrbitalCommand",
        "[7:00] WarpGateResearch",
      ]);
      const adjusted = eventsToStartTime(recorded);
      const byName = new Map(adjusted.map((e) => [e.name, e.time]));
      // Pylon (UnitInitEvent) is already a start time — unchanged.
      expect(byName.get("Pylon")).toBe(83);
      // Stalker trains in 30s — 3:00 finish ⇒ 2:30 start.
      expect(byName.get("Stalker")).toBe(150);
      // Lair morphs in 57s — 5:00 finish ⇒ 4:03 start.
      expect(byName.get("Lair")).toBe(243);
      // Orbital morphs in 25s — 5:30 finish ⇒ 5:05 start.
      expect(byName.get("OrbitalCommand")).toBe(305);
      // WarpGate research takes 100s — 7:00 finish ⇒ 5:20 start.
      expect(byName.get("WarpGateResearch")).toBe(320);
    });

    test("does not mutate the input array", () => {
      const events = parseBuildLogLines(["[5:00] Lair"]);
      const beforeTime = events[0].time;
      const out = eventsToStartTime(events);
      expect(events[0].time).toBe(beforeTime);
      expect(out[0].time).toBe(243);
    });

    test("re-sorts by adjusted time so the timeline reads chronologically", () => {
      // With recorded times these come back as [Cyber 110, Lair 360].
      // After conversion Lair starts at 303, Cyber stays at 110 — but
      // the rule evaluator already saw the recorded order. The display
      // path needs a re-sort so events that started earlier appear
      // earlier in the timeline.
      const recorded = parseBuildLogLines([
        "[6:00] Lair",
        "[1:50] CyberneticsCore",
      ]);
      const adjusted = eventsToStartTime(recorded);
      expect(adjusted.map((e) => e.name)).toEqual([
        "CyberneticsCore",
        "Lair",
      ]);
      // Cyber (UnitInit, already start) at 1:50, Lair (morph) rewound
      // from 6:00 finish to ~5:03 start.
      expect(adjusted[0].time).toBe(110);
      expect(adjusted[1].time).toBe(303);
    });

    test("handles empty / non-array inputs without throwing", () => {
      expect(eventsToStartTime([])).toEqual([]);
      expect(eventsToStartTime(null)).toEqual([]);
      expect(eventsToStartTime(undefined)).toEqual([]);
    });

    test("attaches complete_time to finish-time events", () => {
      // The macro-breakdown Upgrades chip row (countUpgradesAt in
      // compositionAt.ts) reads ``complete_time`` to filter out
      // research that is still in-progress at the hovered tick.
      // Without it, an upgrade pops into the roster the instant the
      // player clicked Research instead of when the buff actually
      // applies. Units and structure morphs get the same field for
      // consistency; plain structures (UnitInitEvent — already a
      // start time) leave ``complete_time`` absent.
      const recorded = parseBuildLogLines([
        "[1:23] Pylon",
        "[3:00] Stalker",
        "[5:00] Lair",
        "[7:00] WarpGateResearch",
      ]);
      const adjusted = eventsToStartTime(recorded);
      const byName = new Map(adjusted.map((e) => [e.name, e]));
      // Plain Protoss structure (UnitInit, already start) — no
      // completion timestamp on the wire.
      expect(byName.get("Pylon").complete_time).toBeUndefined();
      // Unit (UnitBornEvent → finish): completion is the recorded
      // 3:00 = 180s.
      expect(byName.get("Stalker").complete_time).toBe(180);
      // Structure morph (UnitTypeChangeEvent → finish): completion is
      // the recorded 5:00 = 300s.
      expect(byName.get("Lair").complete_time).toBe(300);
      // Upgrade (UpgradeCompleteEvent → finish): completion is the
      // recorded 7:00 = 420s, even though ``time`` was rewound to 320.
      expect(byName.get("WarpGateResearch").complete_time).toBe(420);
      expect(byName.get("WarpGateResearch").time).toBe(320);
    });
  });

  describe("PerGameComputeService.mapPlayback", () => {
    const PLAYBACK = {
      v: 1,
      mapName: "Alcyone LE",
      gameLength: 700,
      bounds: { minX: 10, minY: 20, maxX: 190, maxY: 160 },
      spawns: [{ owner: "me", x: 30, y: 40 }],
      battles: [],
      buildings: [{ owner: "me", name: "Nexus", t: 0, x: 30, y: 40 }],
      units: [
        { owner: "me", name: "Stalker", born: 120, died: 300, wp: [120, 30, 40] },
      ],
      stats: { me: [[0, 0, 12, 12]], opp: [] },
    };

    test("returns the detail-store payload with ok:true", async () => {
      const svc = new PerGameComputeService(
        { games: { findOne: async () => ({ gameId: "g1" }) } },
        {
          gameDetails: {
            findOne: async () => ({ mapPlayback: PLAYBACK }),
          },
        },
      );
      const out = await svc.mapPlayback("u1", "g1");
      expect(out.ok).toBe(true);
      expect(out.mapName).toBe("Alcyone LE");
      expect(out.units).toHaveLength(1);
    });

    test("games without playback report not_computed; missing game null", async () => {
      const svc = new PerGameComputeService(
        { games: { findOne: async () => ({ gameId: "g1" }) } },
        { gameDetails: { findOne: async () => ({}) } },
      );
      expect(await svc.mapPlayback("u1", "g1")).toEqual({
        ok: false,
        code: "not_computed",
      });
      const missing = new PerGameComputeService(
        { games: { findOne: async () => null } },
        { gameDetails: { findOne: async () => null } },
      );
      expect(await missing.mapPlayback("u1", "nope")).toBeNull();
    });
  });

  describe("PerGameComputeService.buildOrder", () => {
    function buildService(game) {
      const games = {
        async findOne() {
          return game;
        },
      };
      return new PerGameComputeService({ games });
    }

    test("returns null when game is missing", async () => {
      const svc = buildService(null);
      expect(await svc.buildOrder("u1", "g1")).toBeNull();
    });

    test("admin includes observed Depot and Battery starts for their own players only", async () => {
      const svc = buildService({
        gameId: "g1", buildLog: ["[0:41] Barracks"], oppBuildLog: ["[0:14] Pylon"],
        buildLogSupply: [17], buildLogFull: ["[0:00] SCV", "[0:12] SCV"],
        macroBreakdown: {
          production_buildings: [
            { name: "SupplyDepotLowered", started_time: 16, born_time: 37 },
            { name: "SupplyDepot", born_time: 130 },
            { name: "SupplyDepot", started_time: 330, born_time: 351 },
          ],
          opp_production_buildings: [{ name: "ShieldBattery", started_time: 89, born_time: 118 }],
          stats_events: [{ time: 14, food_used: 13 }],
          opp_stats_events: [{ time: 80, food_used: 24 }],
        },
      });
      svc.catalog = { lookup: name => name === "SCV" ? { category: "unit" } : null };
      const out = await svc.buildOrder("u1", "g1", { admin: true });
      expect(out.recorded_units_built).toEqual({ SCV: 2 });
      expect(out.events).toMatchObject([
        { time: 16, name: "SupplyDepot", supply: 13, is_building: true },
        { time: 41, name: "Barracks", supply: 17, supplyApprox: false },
        { time: 330, name: "SupplyDepot" },
      ]);
      expect(out.early_events).toEqual(out.events.slice(0, 2));
      expect(out.opp_events).toMatchObject([
        { time: 14, name: "Pylon" }, { time: 89, name: "ShieldBattery", supply: 24 },
      ]);
      const personal = await svc.buildOrder("u1", "g1");
      expect(personal.events).toHaveLength(1);
      expect(personal.opp_events).toHaveLength(1);
    });

    test("parses every stored build log array", async () => {
      const svc = buildService({
        gameId: "g1",
        myBuild: "P - Stargate Rush",
        myRace: "Protoss",
        opponent: { strategy: "Cheese", displayName: "Foo", race: "Z" },
        map: "Goldenaura",
        result: "Victory",
        buildLog: ["[1:00] Pylon"],
        earlyBuildLog: ["[0:30] Probe"],
        oppBuildLog: ["[1:30] Drone"],
        oppEarlyBuildLog: ["[0:30] Hatchery"],
      });
      const out = await svc.buildOrder("u1", "g1");
      expect(out.events).toHaveLength(1);
      expect(out.early_events).toHaveLength(1);
      expect(out.opp_events).toHaveLength(1);
      expect(out.opp_early_events).toHaveLength(1);
      expect(out.opponent).toBe("Foo");
    });

    test("serves events at construction-START time", async () => {
      // The build log carries recorded times (Lair @ finish=5:00, Probe
      // @ finish=0:30). The /v1/games/:id/build-order endpoint applies
      // ``eventsToStartTime`` so the timeline UI shows when the player
      // *issued* each command instead of when sc2reader noticed the
      // unit/morph.
      const svc = buildService({
        gameId: "g1",
        myRace: "Zerg",
        opponent: { race: "T" },
        buildLog: ["[5:00] Lair", "[1:00] SpawningPool"],
        oppBuildLog: ["[3:00] Stalker"],
      });
      const out = await svc.buildOrder("u1", "g1");
      const me = new Map(out.events.map((e) => [e.name, e.time]));
      // SpawningPool is a Zerg structure (already start) — unchanged.
      expect(me.get("SpawningPool")).toBe(60);
      // Lair morphs in 57s — 5:00 finish ⇒ 4:03 start.
      expect(me.get("Lair")).toBe(243);
      // Opp Stalker (Protoss unit, 30s build) — 3:00 finish ⇒ 2:30 start.
      const opp = new Map(out.opp_events.map((e) => [e.name, e.time]));
      expect(opp.get("Stalker")).toBe(150);
    });
  });

  describe("patch-era back-dating (8-worker 5.0.16 vs the 12-worker game)", () => {
    test("eventsToStartTime rewinds by the game's patch balance", () => {
      const recorded = parseBuildLogLines(["[3:00] Adept", "[4:00] WarpGate"]);
      const byName = (game) => new Map(
        eventsToStartTime(recorded, game).map((e) => [e.name, e.time_display]),
      );
      // 5.0.16: Adept trains in 33s, WarpGate morphs in 4s.
      const eight = byName({ gameVersion: "5.0.16.97425" });
      expect(eight.get("Adept")).toBe("2:27");
      expect(eight.get("WarpGate")).toBe("3:56");
      // 12-worker game (5.0.17 on, pre-5.0.16, or no game): 27s / 7s.
      for (const game of [{ gameVersion: "5.0.17.98000" }, { gameBuild: 96883 }, undefined]) {
        const twelve = byName(game);
        expect(twelve.get("Adept")).toBe("2:33");
        expect(twelve.get("WarpGate")).toBe("3:53");
      }
    });

    test("buildOrder projects the era fields and back-dates by them", async () => {
      let projection = null;
      const row = (gameVersion) => ({
        gameId: "g1",
        myRace: "Protoss",
        gameVersion,
        date: new Date("2026-09-30T12:00:00Z"),
        buildLog: ["[3:00] Adept"],
        oppBuildLog: ["[3:00] Reaper"],
      });
      const svcFor = (game) => new PerGameComputeService({
        games: {
          async findOne(_filter, opts) {
            projection = opts.projection;
            return game;
          },
        },
      });
      const eight = await svcFor(row("5.0.16.97425")).buildOrder("u1", "g1");
      expect(projection).toEqual(expect.objectContaining({ gameVersion: 1, gameBuild: 1, date: 1 }));
      expect(eight.events[0].time_display).toBe("2:27");
      expect(eight.opp_events[0].time_display).toBe("2:26");
      const twelve = await svcFor(row("5.0.17.98000")).buildOrder("u1", "g1");
      expect(twelve.events[0].time_display).toBe("2:33");
      expect(twelve.opp_events[0].time_display).toBe("2:28");
    });
  });

  describe("listForRulePreview — save→match coherence", () => {
    // Regression guard: when the user saves a custom build off the
    // start-time timeline, the saved ``time_lt`` is calibrated against
    // start times. ``listForRulePreview`` is the rule evaluator's only
    // event-source, so it must serve start-time events too — otherwise
    // the saved rule would silently match the wrong games.
    function buildSvc(games, capture) {
      const collection = {
        find(match) {
          if (capture) capture.match = match;
          return {
            sort() {
              return {
                limit() {
                  return { toArray: () => Promise.resolve(games) };
                },
              };
            },
          };
        },
      };
      return new PerGameComputeService({ games: collection });
    }

    test("filters are applied to the Mongo $match when present", async () => {
      // Regression guard: the StrategiesTab build × strategy phase
      // panels were ignoring the global filter bar (timeframe / race /
      // map / mmr / region). ``listForRulePreview`` now accepts a
      // pre-parsed filter object and builds the $match via
      // ``gamesMatchStage`` — same primitive the "All games" list uses
      // — so the two surfaces describe the same game set.
      const capture = {};
      const svc = buildSvc([], capture);
      await svc.listForRulePreview("u1", {
        filters: {
          since: new Date("2026-01-01"),
          race: "P",
          oppRace: "Z",
          map: "ghost river",
        },
      });
      expect(capture.match.userId).toBe("u1");
      expect(capture.match.date.$gte).toEqual(new Date("2026-01-01"));
      // raceMatcher returns a regex — assert the source rather than
      // pinning the exact RegExp instance.
      expect(capture.match.myRace).toBeInstanceOf(RegExp);
      expect(capture.match.myRace.source).toBe("^P");
      expect(capture.match["opponent.race"]).toBeInstanceOf(RegExp);
      expect(capture.match["opponent.race"].source).toBe("^Z");
      expect(capture.match.map).toBeInstanceOf(RegExp);
      expect(capture.match.map.source).toBe("ghost river");
    });

    test("no filters still excludes resumed replay artifacts", async () => {
      const capture = {};
      const svc = buildSvc([], capture);
      await svc.listForRulePreview("u1", {});
      expect(capture.match).toEqual({
        userId: "u1",
        excluded: { $ne: true },
        _deleted: { $ne: true },
        _deletionPending: { $ne: true },
        isResumedFromReplay: { $ne: true },
      });
    });

    test("returns events at start time so saved rules fire on the right games", async () => {
      const svc = buildSvc([
        {
          gameId: "g1",
          myBuild: null,
          myRace: "Zerg",
          opponent: { race: "T" },
          buildLog: ["[5:00] Lair", "[2:00] Zergling"],
          oppBuildLog: ["[3:00] Stalker"],
          result: "Victory",
          date: new Date("2026-04-01"),
          map: "Goldenaura",
        },
      ]);
      const [g] = await svc.listForRulePreview("u1", { limit: 10 });
      const me = new Map(g.events.map((e) => [e.name, e.time]));
      // Lair: morphs in 57s — finish 5:00 ⇒ start 4:03 (243s).
      expect(me.get("Lair")).toBe(243);
      // Zergling: 17s morph — finish 2:00 ⇒ start 1:43 (103s).
      expect(me.get("Zergling")).toBe(103);
      // Opponent Stalker: 30s build — finish 3:00 ⇒ start 2:30 (150s).
      const opp = new Map(g.oppEvents.map((e) => [e.name, e.time]));
      expect(opp.get("Stalker")).toBe(150);
    });

    test("projects spatial and annotates both preview perspectives", async () => {
      let projection = null;
      const collection = {
        find(_match, opts) {
          projection = opts.projection;
          return {
            sort: () => ({
              limit: () => ({
                toArray: async () => [{
                  gameId: "proxy-preview",
                  buildLog: ["[1:30] Barracks"],
                  oppBuildLog: ["[1:40] Gateway"],
                  spatial: {
                    my_proxy_classification_v: 1,
                    opp_proxy_classification_v: 1,
                    my_proxies: [{ name: "Barracks", time: 90, x: 80, y: 80 }],
                    opp_proxies: [{ name: "Gateway", time: 100, x: 20, y: 20 }],
                  },
                }],
              }),
            }),
          };
        },
      };
      const svc = new PerGameComputeService({ games: collection });
      const [game] = await svc.listForRulePreview("u1");
      expect(projection.spatial).toBe(1);
      expect(game.events[0].is_proxy).toBe(true);
      expect(game.oppEvents[0].is_proxy).toBe(true);
    });

    test("pushes the optional ``match`` predicate into the Mongo find so the limit caps matching games", async () => {
      // Regression guard for the "265 games in DB but only 13 in
      // analysis" report: when the caller already knows the matchup
      // (e.g. the StrategiesTab build × strategy drill-down), the
      // ``match`` option merges into the find filter so the recency
      // cap is applied AFTER the match — not before.
      let observedFilter = null;
      let observedLimit = null;
      const collection = {
        find(filter) {
          observedFilter = filter;
          return {
            sort() {
              return {
                limit(n) {
                  observedLimit = n;
                  return { toArray: () => Promise.resolve([]) };
                },
              };
            },
          };
        },
      };
      const svc = new PerGameComputeService({ games: collection });
      await svc.listForRulePreview("u1", {
        limit: 1000,
        match: {
          myBuild: "PvZ - AlphaStar Style (Oracle/Robo)",
          "opponent.strategy": "Zerg - 3 Base Macro (Hatch First)",
        },
      });
      expect(observedFilter).toEqual({
        userId: "u1",
        excluded: { $ne: true },
        _deleted: { $ne: true },
        _deletionPending: { $ne: true },
        isResumedFromReplay: { $ne: true },
        myBuild: "PvZ - AlphaStar Style (Oracle/Robo)",
        "opponent.strategy": "Zerg - 3 Base Macro (Hatch First)",
      });
      expect(observedLimit).toBe(1000);
    });

    test("ignores a non-object ``match`` option without throwing", async () => {
      // Defensive: bad ``match`` shapes (null/array/string) fall back
      // to the default competitive-user find so a typo in a
      // future caller can't 404 the user's whole analysis.
      let observedFilter = null;
      const collection = {
        find(filter) {
          observedFilter = filter;
          return {
            sort() {
              return {
                limit() {
                  return { toArray: () => Promise.resolve([]) };
                },
              };
            },
          };
        },
      };
      const svc = new PerGameComputeService({ games: collection });
      // @ts-expect-error — exercising the defensive path
      await svc.listForRulePreview("u1", { limit: 10, match: "bogus" });
      expect(observedFilter).toEqual({
        userId: "u1",
        excluded: { $ne: true },
        _deleted: { $ne: true },
        _deletionPending: { $ne: true },
        isResumedFromReplay: { $ne: true },
      });
      // @ts-expect-error — exercising the defensive path
      await svc.listForRulePreview("u1", { limit: 10, match: [1, 2] });
      expect(observedFilter).toEqual({
        userId: "u1",
        excluded: { $ne: true },
        _deleted: { $ne: true },
        _deletionPending: { $ne: true },
        isResumedFromReplay: { $ne: true },
      });
      await svc.listForRulePreview("u1", { limit: 10, match: null });
      expect(observedFilter).toEqual({
        userId: "u1",
        excluded: { $ne: true },
        _deleted: { $ne: true },
        _deletionPending: { $ne: true },
        isResumedFromReplay: { $ne: true },
      });
    });

    test("rule-eval events use each game's patch era; the era fields are projected", async () => {
      const rows = [
        { gameId: "eight", gameVersion: "5.0.16.97425", buildLog: ["[3:00] Adept"], oppBuildLog: [] },
        { gameId: "twelve", gameVersion: "5.0.17.98000", buildLog: ["[3:00] Adept"], oppBuildLog: [] },
      ];
      let projection = null;
      const games = {
        find(_filter, opts) {
          projection = opts.projection;
          return {
            sort: () => ({ limit: () => ({ toArray: async () => rows }) }),
          };
        },
      };
      const svc = new PerGameComputeService({ games });
      const listed = await svc.listForRulePreview("u1");
      expect(projection).toEqual(expect.objectContaining({ gameVersion: 1, gameBuild: 1, date: 1 }));
      expect(listed.map((g) => g.events[0].time)).toEqual([147, 153]);

      // The paged form reads each replay's logs one row at a time.
      const findOne = async (filter) => rows.find((r) => r.gameId === filter.gameId);
      const paged = new PerGameComputeService({ games: { ...games, findOne } });
      const times = [];
      for await (const page of paged.iterateRulePreviewPages("u1")) {
        for (const g of page.games) times.push(g.events[0].time);
      }
      expect(projection).toEqual(expect.objectContaining({ gameVersion: 1, gameBuild: 1, date: 1 }));
      expect(times).toEqual([147, 153]);
    });

    test("a rule saved as 'Lair before 4:30 (start)' matches a game that completed Lair at 5:00", async () => {
      const { evaluateRules } = require("../src/services/buildRulesEvaluator");
      const svc = buildSvc([
        {
          gameId: "g1",
          myRace: "Zerg",
          opponent: { race: "T" },
          buildLog: ["[5:00] Lair"],
          oppBuildLog: [],
          date: new Date("2026-04-01"),
        },
      ]);
      const [g] = await svc.listForRulePreview("u1", { limit: 10 });
      // Saved-from-timeline rule: "Lair started before 4:30".
      // The user reads "4:03 Lair" off the start-time timeline and
      // commits a 4:30 threshold. The evaluator must agree.
      const rule = { type: "before", name: "BuildLair", time_lt: 270 };
      const result = evaluateRules([rule], g.events);
      expect(result.pass).toBe(true);

      // And tighter than the morph-start time fails — no spurious match.
      const tight = { type: "before", name: "BuildLair", time_lt: 240 };
      expect(evaluateRules([tight], g.events).pass).toBe(false);
    });
  });

  describe("MacroBackfillService.start", () => {
    test("emits a recompute request and returns the job id", async () => {
      const docs = [{ gameId: "g1" }, { gameId: "g2" }];
      let inserted = null;
      const games = {
        find: () => ({
          sort: () => ({
            limit: () => ({
              toArray: () => Promise.resolve(docs),
            }),
            toArray: () => Promise.resolve(docs),
          }),
        }),
      };
      const macroJobs = {
        async insertOne(doc) {
          inserted = doc;
          return { insertedId: "abc123" };
        },
      };
      const emitted = [];
      const io = {
        to: (room) => ({
          emit: (event, payload) => emitted.push({ room, event, payload }),
        }),
      };
      const svc = new MacroBackfillService({ games, macroJobs }, { io });
      const out = await svc.start("user-1");
      expect(out.total).toBe(2);
      expect(out.status).toBe("pending");
      expect(emitted[0].room).toBe("user:user-1");
      expect(emitted[0].event).toBe("macro:recompute_request");
      expect(emitted[0].payload.gameIds).toEqual(["g1", "g2"]);
      expect(inserted.total).toBe(2);
    });

    test("immediately marks done when no games need recompute", async () => {
      const games = {
        find: () => ({
          sort: () => ({ toArray: () => Promise.resolve([]) }),
        }),
      };
      const macroJobs = {
        async insertOne() {
          return { insertedId: "x" };
        },
      };
      const svc = new MacroBackfillService({ games, macroJobs });
      const out = await svc.start("user-1");
      expect(out.total).toBe(0);
      expect(out.status).toBe("done");
    });

    test("force=true also emits the dedicated resync:request event", async () => {
      // Map Intel's "Request resync" path. Per-game `macro:recompute_request`
      // alone misses agents whose path_by_game_id index is empty (older
      // state files), so the API piggy-backs a dedicated full-resync
      // event whenever the caller passes force: true. Targeted recomputes
      // (force omitted / false) deliberately don't fire it.
      const docs = [{ gameId: "g1" }, { gameId: "g2" }];
      const games = {
        find: () => ({
          sort: () => ({
            limit: () => ({
              toArray: () => Promise.resolve(docs),
            }),
            toArray: () => Promise.resolve(docs),
          }),
        }),
      };
      const macroJobs = {
        async insertOne() {
          return { insertedId: "abc123" };
        },
      };
      const emitted = [];
      const io = {
        to: (room) => ({
          emit: (event, payload) => emitted.push({ room, event, payload }),
        }),
      };
      const svc = new MacroBackfillService({ games, macroJobs }, { io });
      await svc.start("user-1", {
        force: true,
        reason: "map_intel_request_resync",
      });
      const events = emitted.map((e) => e.event);
      expect(events).toContain("macro:recompute_request");
      expect(events).toContain("resync:request");
      const resyncEvt = emitted.find((e) => e.event === "resync:request");
      expect(resyncEvt.room).toBe("user:user-1");
      expect(resyncEvt.payload.reason).toBe("map_intel_request_resync");
      expect(typeof resyncEvt.payload.jobId).toBe("string");
    });

    test("targeted recompute (force=false) does NOT emit resync:request", async () => {
      const docs = [{ gameId: "g1" }];
      const games = {
        find: () => ({
          sort: () => ({
            limit: () => ({
              toArray: () => Promise.resolve(docs),
            }),
            toArray: () => Promise.resolve(docs),
          }),
        }),
      };
      const macroJobs = {
        async insertOne() {
          return { insertedId: "abc123" };
        },
      };
      const emitted = [];
      const io = {
        to: () => ({
          emit: (event, payload) => emitted.push({ event, payload }),
        }),
      };
      const svc = new MacroBackfillService({ games, macroJobs }, { io });
      await svc.start("user-1");
      const events = emitted.map((e) => e.event);
      expect(events).toContain("macro:recompute_request");
      expect(events).not.toContain("resync:request");
    });
  });
});
