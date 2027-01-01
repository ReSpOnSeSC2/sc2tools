"use strict";

/**
 * Which live game a just-uploaded replay belongs to.
 *
 * The agent keys every live game as ``<sorted player names>|<start ms>``
 * (``_synthesise_game_key`` in
 * ``apps/agent/sc2tools_agent/live/client_api.py``). The start is that PC's
 * clock at the first loading poll, or the match start when the agent first
 * saw the game under way. A replay's ``date`` is the same PC's clock when
 * the game ended, cut to whole seconds.
 *
 * A replay takes the live key only when it can be that game's own replay:
 * the opponent name is the same, letter for letter, and the replay ended
 * after the live game started. A name alone is not enough. Many accounts
 * share one barcode name and a rematch repeats any name, so the previous
 * game's replay can arrive while the next game against that name is live.
 * Binding it would put the previous result on the current game's overlay
 * cards and prediction. Chat predictions also settle without a matching key,
 * so they leave out every round of a later game and of one long before
 * (verifiedPredictionSettlement.js).
 */

const { BUILD_INTENT } = require("../config/constants");
const { keyStartedAtMs } = require("./buildIntentCommon");

/**
 * Slack between the two timestamps: the replay end is cut to whole seconds
 * while the live start keeps its milliseconds. It stays far below the time
 * between one game ending and the next one loading (tens of seconds).
 */
const LIVE_START_TOLERANCE_MS = 2000;
/** How long a game is taken to have lasted when its replay does not say. */
const UNKNOWN_LENGTH_MS = 3 * 60 * 60 * 1000;

/**
 * @param {unknown} value an ISO string or a Date
 * @returns {number|null}
 */
function timeMs(value) {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * How long the live game behind ``liveKey`` had been going when the replay
 * ended, in milliseconds. Negative when it had not started yet, ``null``
 * when either time is unknown.
 *
 * @param {Record<string, any>} game the ingested game; ``date`` is its end
 * @param {unknown} liveKey
 * @returns {number|null}
 */
function playedAtReplayEnd(game, liveKey) {
  const startedAt = typeof liveKey === "string" ? keyStartedAtMs(liveKey) : null;
  const endedAt = timeMs(game && game.date);
  return startedAt === null || endedAt === null ? null : endedAt - startedAt;
}

/**
 * True when the replay ended after the live game behind ``liveKey`` started,
 * so it can be that game's own replay. False when either time is unknown.
 *
 * Example: ``replayEndedAfterLiveStart({ date: "2026-01-01T00:10:00Z" },
 * "Ann|Bob|1767225600000")`` → ``true`` (that key started at 00:00:00).
 *
 * @param {Record<string, any>} game the ingested game; ``date`` is its end
 * @param {unknown} liveKey
 * @returns {boolean}
 */
function replayEndedAfterLiveStart(game, liveKey) {
  const played = playedAtReplayEnd(game, liveKey);
  return played !== null && played > -LIVE_START_TOLERANCE_MS;
}

/**
 * True when the live game behind ``liveKey`` is known to have started only
 * after the replay ended, so it is a later game. False when either time is
 * unknown.
 *
 * Example: ``isLaterLiveGame({ date: "2025-12-31T23:59:00Z" },
 * "Ann|Bob|1767225600000")`` → ``true`` (that key started at 00:00:00).
 *
 * @param {Record<string, any>} game the ingested game; ``date`` is its end
 * @param {unknown} liveKey
 * @returns {boolean}
 */
function isLaterLiveGame(game, liveKey) {
  const played = playedAtReplayEnd(game, liveKey);
  return played !== null && played <= -LIVE_START_TOLERANCE_MS;
}

/**
 * True when the live game behind ``liveKey`` is known to have started well
 * before the replay's own game, so it is an earlier one. A key is made at the
 * loading screen, at most ``BIND_LOOKBACK_MS`` before its match starts. False
 * when either time is unknown.
 *
 * Example: ``isEarlierLiveGame({ date: "2026-01-01T01:00:00Z", durationSec: 600 },
 * "Ann|Bob|1767225600000")`` → ``true`` (that key started at 00:00:00, and the
 * replay's game at 00:50:00).
 *
 * @param {Record<string, any>} game the ingested game; ``date`` is its end
 * @param {unknown} liveKey
 * @returns {boolean}
 */
function isEarlierLiveGame(game, liveKey) {
  const played = playedAtReplayEnd(game, liveKey);
  const seconds = Number(game?.durationSec);
  const lengthMs = seconds > 0 ? seconds * 1000 : UNKNOWN_LENGTH_MS;
  return played !== null && played > lengthMs + BUILD_INTENT.BIND_LOOKBACK_MS;
}

/**
 * The gameKey to stamp on a freshly derived post-game payload: the broker's
 * current live key when the replay is that game's own, otherwise
 * ``game.gameId`` so every payload still carries a key.
 *
 * Example: with the live envelope ``{ gameKey: "Ann|Bob|1767225600000",
 * opponent: { name: "Bob" } }``, a replay against ``"Bob"`` that ended at
 * 00:10:00 gets the live key. One that ended at 23:59:00 the day before
 * (the previous game) keeps its own ``gameId``.
 *
 * @param {import('./liveGameBroker').LiveGameBroker|null} broker
 * @param {string} userId
 * @param {Record<string, any>} game
 * @param {Record<string, any>} payload carries the replay's ``oppName``
 * @returns {string}
 */
function pickGameKey(broker, userId, game, payload) {
  if (broker && typeof broker.latest === "function") {
    try {
      // ``latest()`` returns a loosely typed envelope; read the two fields
      // this correlation needs through a typed lens.
      const latest =
        /** @type {{ gameKey?: unknown, opponent?: { name?: unknown } } | null} */ (
          broker.latest(userId)
        );
      const liveKey = latest && typeof latest.gameKey === "string" ? latest.gameKey : null;
      const liveName =
        latest && latest.opponent && typeof latest.opponent.name === "string"
          ? latest.opponent.name.trim()
          : null;
      const replayName = payload && typeof payload.oppName === "string" ? payload.oppName.trim() : null;
      // Letter case is kept on purpose: lower-casing would merge "IIII" with "iiii".
      if (liveKey && liveName && liveName === replayName && replayEndedAfterLiveStart(game, liveKey)) {
        return liveKey;
      }
    } catch {
      /* fall through to gameId */
    }
  }
  return String(game.gameId);
}

module.exports = { pickGameKey, replayEndedAfterLiveStart, isLaterLiveGame, isEarlierLiveGame, LIVE_START_TOLERANCE_MS };
