"use strict";

/**
 * Pure rules for between-game Twitch ad breaks: the streamer's saved options,
 * whether a game that just ended may start a break, and what a stored receipt
 * shows. Nothing here touches Twitch or the database.
 */

/** The lengths Twitch's Start Commercial accepts, in seconds. */
const LENGTHS = Object.freeze([30, 60, 90, 120, 150, 180]);
const DEFAULTS = Object.freeze({ enabled: false, lengthSec: 60, minGapMin: 20, delaySec: 15 });
/** Twitch's own cooldown between breaks is 8 minutes, so the shortest gap sits above it. */
const LIMITS = Object.freeze({ minGapMin: Object.freeze([10, 120]), delaySec: Object.freeze([5, 60]) });
/** A replay that arrives this long after its game ended is history, not a gap between games. */
const FRESH_MS = 5 * 60_000;
const FUTURE_SKEW_MS = 30_000;
/** A receipt still "pending" this long after it was written never got its answer. */
const PENDING_GRACE_MS = 3 * 60_000;
/** Twitch may serve a different length than the one asked for; anything past this is not a receipt. */
const MAX_SERVED_SEC = 600;
const STATES = Object.freeze(["pending", "started", "skipped", "failed", "unconfirmed"]);
const REASONS = Object.freeze(["min_gap", "server_not_enabled", "connect_twitch", "ad_permission_required", "switch_off", "busy",
  "next_game_started", "channel_offline", "twitch_cooldown", "twitch_no_ad", "reconnect_required", "grant_unavailable",
  "provider_rejected", "provider_unconfirmed", "worker_expired"]);

/** @typedef {{ enabled: boolean, lengthSec: number, minGapMin: number, delaySec: number }} AdBreakSettings */
/** @typedef {"pending" | "started" | "skipped" | "failed" | "unconfirmed"} AdBreakState */

/** @param {unknown} value @returns {Record<string, unknown>} */
const object = value => (value && typeof value === "object" && !Array.isArray(value) ? /** @type {Record<string, unknown>} */ (value) : {});

/** @param {string} message @param {number} status @param {string} code */
const adError = (message, status, code) => Object.assign(new Error(message), { status, code });

/** @param {unknown} value @returns {value is number} */
const isLength = value => typeof value === "number" && LENGTHS.includes(value);

/** @param {unknown} value @param {readonly number[]} range @returns {value is number} */
const inRange = (value, range) => typeof value === "number" && Number.isInteger(value) && value >= range[0] && value <= range[1];

/**
 * Stored settings are read leniently, with the defaults for anything missing.
 * A save must carry all four options and nothing else.
 *
 * @param {unknown} raw @param {boolean} [strict] @returns {AdBreakSettings}
 */
function adSettings(raw, strict = false) {
  const source = object(raw);
  const valid = { enabled: typeof source.enabled === "boolean", lengthSec: isLength(source.lengthSec),
    minGapMin: inRange(source.minGapMin, LIMITS.minGapMin), delaySec: inRange(source.delaySec, LIMITS.delaySec) };
  if (strict && (Object.keys(source).length !== 4 || Object.values(valid).includes(false))) {
    throw adError("Save the ad break switch, a supported length, a gap of 10 to 120 minutes and a wait of 5 to 60 seconds.", 400, "invalid_ad_break_settings");
  }
  return { enabled: source.enabled === true,
    lengthSec: isLength(source.lengthSec) ? source.lengthSec : DEFAULTS.lengthSec,
    minGapMin: inRange(source.minGapMin, LIMITS.minGapMin) ? source.minGapMin : DEFAULTS.minGapMin,
    delaySec: inRange(source.delaySec, LIMITS.delaySec) ? source.delaySec : DEFAULTS.delaySec };
}

/**
 * The game a break may follow, or null. An old replay being imported or a
 * game without an id never starts one. The upload route diverts resumed games
 * before this is reached, and a game uploaded twice is not "newly inserted".
 *
 * @param {unknown} game @param {number} now @returns {{ gameId: string, endedAt: number } | null}
 */
function gameEnd(game, now) {
  const row = object(game);
  const gameId = typeof row.gameId === "string" ? row.gameId : "";
  const endedAt = typeof row.date === "string" || row.date instanceof Date ? new Date(row.date).getTime() : NaN;
  if (!gameId || gameId.length > 200) return null;
  if (!Number.isFinite(endedAt) || endedAt > now + FUTURE_SKEW_MS || now - endedAt > FRESH_MS) return null;
  return { gameId, endedAt };
}

/**
 * What Settings shows for the last game: never the game id, and a receipt
 * whose worker went away reads as failed instead of pending forever.
 *
 * @param {unknown} raw @param {number} now
 */
function receiptView(raw, now) {
  const row = object(raw);
  if (typeof row.state !== "string" || !STATES.includes(row.state) || typeof row.at !== "number" || !Number.isFinite(row.at)) return null;
  const expired = row.state === "pending" && now - row.at > PENDING_GRACE_MS;
  const served = typeof row.lengthSec === "number" && Number.isInteger(row.lengthSec) && row.lengthSec > 0 && row.lengthSec <= MAX_SERVED_SEC;
  return { state: /** @type {AdBreakState} */ (expired ? "failed" : row.state),
    reason: expired ? "worker_expired" : typeof row.reason === "string" && REASONS.includes(row.reason) ? row.reason : null,
    at: row.at, lengthSec: served ? /** @type {number} */ (row.lengthSec) : null };
}

/**
 * What a provider failure means for the receipt. An answer Twitch did not
 * confirm is recorded as possibly running and is never sent again.
 *
 * @param {unknown} error @param {boolean} starting true for the Start Commercial call itself
 * @returns {{ state: AdBreakState, reason: string }}
 */
function failureOutcome(error, starting) {
  const failure = /** @type {{ status?: number, uncertain?: boolean }} */ (object(error));
  if (starting && failure.uncertain !== false) return { state: "unconfirmed", reason: "provider_unconfirmed" };
  if (failure.status === 401 || failure.status === 403) return { state: "failed", reason: "reconnect_required" };
  if (starting && failure.status === 429) return { state: "skipped", reason: "twitch_cooldown" };
  return { state: "failed", reason: "provider_rejected" };
}

module.exports = { LENGTHS, DEFAULTS, LIMITS, FRESH_MS, PENDING_GRACE_MS, MAX_SERVED_SEC, REASONS,
  adError, adSettings, gameEnd, receiptView, failureOutcome };
