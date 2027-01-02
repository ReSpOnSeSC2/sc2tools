// @ts-nocheck
"use strict";

/**
 * Constructed replay rows for the gameplay comparison suites. Every handle,
 * name, account number and rating in this file is made up.
 */

const { createHash } = require("node:crypto");

const OWNER = "private-owner";
const BARCODE = "lIlIIllI";

/** One game's measured habits: a single control group, steady actions. */
function signature() {
  return {
    version: 3, windowSec: 600,
    controlGroups: {
      activeSeconds: 600, events: 210, recallIntervals: [60, 50, 30, 25, 20, 14],
      slots: [{ slot: 2, set: 9, add: 1, recall: 200, doubleTap: 20, firstUseSec: 5,
        stealSet: 1, stealAdd: 0, clear: 0, recallIntervals: [60, 50, 30, 25, 20, 14] }],
      commandFollowup: [{ slot: 2, commands: 70, rapidRepeat: 2, queued: 8,
        abilities: [{ name: "TrainProbe", count: 60 }] }],
      membershipCoverage: { assignments: 10, decodedAssignments: 10, selectionErrors: 0 },
      unitAssignments: [{ slot: 2, assignments: 10, unitTypes: [{ name: "Nexus", count: 10 }],
        firstAssignment: { atSec: 5, action: "set", units: [{ name: "Nexus", count: 1 }] } }],
      openingSequence: [{ slot: 2, action: "set", atSec: 5, units: [{ name: "Nexus", count: 1 }] }],
      phases: [{ startSec: 0, endSec: 120, events: 40, slots: [{ slot: 2, set: 2, recall: 38 }] }],
    },
    actions: {
      activeSeconds: 600, events: 1420, cameraMoves: 400, commands: 600,
      selectionChanges: 210, repeatCommands: 110, queuedCommands: 20,
      actionIntervals: [200, 150, 120, 110, 100, 129], cameraIntervals: [80, 75, 70, 30, 50, 94],
      phases: [{ startSec: 0, endSec: 120, commands: 120, selectionChanges: 40, cameraMoves: 80, controlGroups: 40 }],
      pace: { apm: 176, source: "sc2", spm: 21 },
      targetCommands: { none: 100, point: 300, unit: 90, data: 0 },
      targeting: { point: 360, unit: 100, updates: 70, intervals: [110, 100, 90, 80, 40, 39],
        burstDistances: [50, 50, 40, 30, 20, 20] },
      abilityUsage: [{ name: "TrainProbe", count: 60 }],
    },
    build: { milestones: [{ name: "Pylon", atSec: 55 }] },
  };
}

/** A Protoss opponent seen by one uploader. Example: game("1-S2-1-7301002", 3, "Quillon"). */
function game(pulseId, i, name = BARCODE, userId = `private-contributor-${i}`) {
  const gameId = `private-replay-${pulseId}-${userId}-${i}`;
  return {
    userId, gameId, date: new Date(Date.UTC(2026, 5, 1, 0, i)),
    replayFile: { sha256: createHash("sha256").update(gameId).digest("hex") },
    playerCount: 2, matchFormat: "1v1", durationSec: 600, myRace: "Zerg",
    opponent: { pulseId, race: "Protoss", displayName: name,
      pulseCharacterId: pulseId.split("-").at(-1), playSignature: signature() },
  };
}

/** Five games of one named character from five different uploaders. */
function contributions(pulseId, name, count = 5) {
  return Array.from({ length: count }, (_, i) => game(pulseId, i, name));
}

/** The caller's own dossier for a character, with their games against it. */
async function owned(db, pulseId, name = BARCODE, count = 4) {
  await db.opponents.insertOne({ userId: OWNER, pulseId, pulseCharacterId: pulseId.split("-").at(-1),
    displayNameSample: name, race: "Protoss", gameCount: count });
  if (count) await db.games.insertMany(Array.from({ length: count }, (_, i) => game(pulseId, i, name, OWNER)));
}

/** Put a game's only control group on another key, which lowers its match. */
function moveControlGroup(row, slot) {
  const controls = row.opponent.playSignature.controlGroups;
  controls.slots[0].slot = slot;
  controls.unitAssignments[0].slot = slot;
  controls.commandFollowup[0].slot = slot;
  controls.openingSequence[0].slot = slot;
  controls.phases[0].slots[0].slot = slot;
  return row;
}

function withPace(row, apm) {
  row.opponent.playSignature.actions.pace.apm = apm;
  return row;
}

/** A sighting that carries a name and no measured gameplay. */
function pastName(pulseId, name, minute) {
  const row = game(pulseId, minute, name);
  row.opponent.race = "Terran";
  delete row.opponent.playSignature;
  return row;
}

/** A cached SC2Pulse character row. Example: link("1-S2-1-7301002", "9101"). */
function link(toonHandle, accountId, proId = null) {
  return { toonHandle, pulseCharacterId: toonHandle.split("-").at(-1), accountId, proId, fetchedAt: new Date() };
}

/** An approved identity that says the source character is the target player. */
function approval(source, target) {
  return { active: true, sourceKeys: ["toon:" + source], targetKeys: ["toon:" + target],
    groupKey: "identity:toon:" + target, target: { toonHandle: target, displayName: "private-dossier" } };
}

async function clear(db) {
  await Promise.all([db.opponents, db.games, db.communityReports, db.pulseCharacterLinks,
    db.playerIdentities, db.pulseAccounts].map(collection => collection.deleteMany({})));
}

module.exports = { OWNER, BARCODE, signature, game, contributions, owned, moveControlGroup,
  withPace, pastName, link, approval, clear };
