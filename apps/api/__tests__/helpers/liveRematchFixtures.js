// @ts-nocheck
"use strict";

/**
 * Made-up data for the live rematch suites: one live 1v1 against a barcode
 * and the game its owner played just before it. No name, handle or game
 * here belongs to a real player.
 */

const MINUTE_MS = 60_000;
const BARCODE = "IIIIIIIIIIII";
/** When the live game started, on the player's own clock. */
const START_MS = Date.UTC(2026, 11, 30, 18, 0, 0);
/** The previous opponent's handle, which is also the owner's dossier id for it. */
const PREVIOUS_ID = "2-S2-1-5550001";

/**
 * A game key as the desktop app writes it: sorted names, then the start in ms.
 * Example: ``keyFor(1000)`` → ``"IIIIIIIIIIII|Owner|1000"``.
 * @param {number} startedAtMs @param {string} [name] the opponent's name
 */
const keyFor = (startedAtMs, name = BARCODE) => `${name}|Owner|${startedAtMs}`;
const GAME_KEY = keyFor(START_MS);

/**
 * The live envelope of a human 1v1 at its loading screen.
 * Example: ``liveEnvelope({ phase: "match_started" })``.
 * @param {Record<string, unknown>} [over] top-level fields to replace
 */
function liveEnvelope(over = {}) {
  return {
    type: "liveGameState", phase: "match_loading", capturedAt: START_MS / 1000, gameKey: GAME_KEY,
    displayTime: 0, isReplay: false,
    players: [
      { name: "Owner", type: "user", race: "Terran", result: "Undecided" },
      { name: BARCODE, type: "user", race: "Zerg", result: "Undecided" },
    ],
    opponent: { name: BARCODE, race: "Zerg" },
    user: { name: "Owner", race: "Terran" },
    ...over,
  };
}

/**
 * The same live game against an opponent with another name or race.
 * Example: ``liveAgainst("IIIIIIIIIIIl", "Protoss")``.
 * @param {string} name @param {string|null} [race]
 */
function liveAgainst(name, race = "Zerg") {
  const base = liveEnvelope();
  return {
    ...base, gameKey: keyFor(START_MS, name),
    players: [base.players[0], { ...base.players[1], name, race }],
    opponent: { name, race },
  };
}

/**
 * The opponent of the stored game.
 * Example: ``storedOpponent({ race: "Protoss" })``.
 * @param {Record<string, unknown>} [over] opponent fields to replace
 */
function storedOpponent(over = {}) {
  return { displayName: BARCODE, race: "Zerg", pulseId: PREVIOUS_ID, toonHandle: PREVIOUS_ID, ...over };
}

/**
 * A stored 1v1 that ended two minutes before the live game started.
 * Example: ``storedGame("user_1", { matchFormat: "team", playerCount: 4 })``.
 * @param {string} userId @param {Record<string, unknown>} [over] row fields to replace
 */
function storedGame(userId, over = {}) {
  return {
    userId, gameId: "previous-game", date: new Date(START_MS - 2 * MINUTE_MS), durationSec: 540,
    matchFormat: "1v1", playerCount: 2, myRace: "Terran", result: "Victory", map: "Made Up LE",
    opponent: storedOpponent(), ...over,
  };
}

/**
 * The record a live game's envelopes leave behind.
 * Example: ``liveRecord("user_1", START_MS - 3 * MINUTE_MS)``.
 * @param {string} userId @param {number} startedAtMs @param {Record<string, unknown>} [over]
 */
function liveRecord(userId, startedAtMs, over = {}) {
  return { userId, gameKey: keyFor(startedAtMs), keyStartedAtMs: startedAtMs, gameId: null, ...over };
}

module.exports = {
  MINUTE_MS, BARCODE, START_MS, PREVIOUS_ID, GAME_KEY,
  keyFor, liveEnvelope, liveAgainst, storedOpponent, storedGame, liveRecord,
};
