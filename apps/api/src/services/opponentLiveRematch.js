"use strict";

/**
 * OpponentLiveRematch: the private "Possible rematch" hint for a live game
 * against a barcode opponent.
 *
 * While a game is live the SC2 client gives only the opponent's name and
 * race, and many accounts share one barcode name. One comparison is still
 * worth making. Measured on uploaded replays: when the opponent has exactly
 * the same name string (a clan tag aside) and the same race as the opponent
 * of the player's immediately preceding 1v1 game, and that game ended at most
 * five minutes before this one started, it was the same account about 94
 * times in 100. Between five and thirty minutes it was about 79, so the hint
 * stops at five.
 *
 * It is a hint and never an identification, and it belongs to the owner:
 *   - it is worked out on request from the caller's own newest game, live
 *     envelope and live-game records, and nothing is written
 *   - it never goes on the live envelope, so no overlay, chat bot, stream
 *     title or paired desktop receives it (routes/opponentLiveRematch.js is
 *     the only reader)
 *   - apart from the live game's key, which holds both players' in-game
 *     names, the answer carries no name, account record, note or gameplay
 *     candidate, and no SC2Pulse request is made
 *   - a previous opponent gives no hint when their profile, or that of any
 *     character known to be on their account, was removed after a report, and
 *     neither does a removal check that fails
 *
 * Times are compared on the player's own clock: the live game's start is the
 * trailing milliseconds of its game key and the previous game's end is its
 * replay date, both written by the same PC.
 */

const { accountStanding } = require("./accountStanding");
const { keyStartedAtMs, normalizeRace, playerNamesFromKey } = require("./buildIntentCommon");
const { isBarcodeName, readablePlayerName } = require("../util/barcodeName");
const { barePlayerName } = require("../util/playerName");

const MINUTE_MS = 60_000;
/** Longest gap between the previous game's end and this game's start. */
const REMATCH_WINDOW_MS = 5 * MINUTE_MS;
/** How far into a live game a late replay of the game before is still awaited. */
const PENDING_WINDOW_MS = 5 * MINUTE_MS;
/**
 * The desktop app keys a match again after losing sight of it for a moment:
 * at another look at the loading screen, or at the match's own start when it
 * found it under way. The two keys start at most this far apart, which also
 * covers a slow loading screen.
 */
const REKEY_MS = 2 * MINUTE_MS;
const LIVE_RECORDS_READ = 8;
const READ_MAX_TIME_MS = 2000;
const ACTIVE_PHASES = new Set(["match_loading", "match_started", "match_in_progress"]);
const TOON_RE = /^\d+-S2-\d+-\d+$/;
const RECORD_PROJECTION = Object.freeze({
  _id: 0, gameKey: 1, keyStartedAtMs: 1, oppName: 1, endedAt: 1, gameId: 1,
});
const GAME_PROJECTION = Object.freeze({
  _id: 0, date: 1, matchFormat: 1, playerCount: 1, isResumedFromReplay: 1, _deleted: 1, _deletionPending: 1,
  "opponent.displayName": 1, "opponent.race": 1, "opponent.pulseId": 1, "opponent.toonHandle": 1,
});

/**
 * @typedef {Pick<import("../db/connect").DbContext, "games"|"opponents"|"communityReports"|"pulseCharacterLinks"|"pulseAccounts">
 *   & {buildIntentLive?: import("mongodb").Collection<any>}} RematchDatabase
 *   without ``buildIntentLive`` a replay that is still on its way cannot be told from no game at
 *   all, so "pending" is never answered and the five-minute window decides alone
 * @typedef {{status: "possible", gameKey: string, minutesAgo: number, pulseId?: string}} PossibleRematch
 *   ``minutesAgo``: whole minutes between the previous game's end and this game's start;
 *   ``pulseId``: the caller's own dossier id for that previous opponent
 * @typedef {{status: "none"|"pending"|"unknown", gameKey: string} | PossibleRematch} RematchAnswer
 *   ``pending``: the replay of the game before is still on its way; ``unknown``: it never came,
 *   so nothing was compared
 * @typedef {{gameKey: string, startedAtMs: number, name: string, race: string, ageMs: number}} LiveGame
 * @typedef {{gameKey: string, keyStartedAtMs: number, oppName?: string|null,
 *   endedAt?: Date|null, gameId?: string|null}} LiveRecord a row of ``build_intent_live``
 * @typedef {Record<string, any>} GameRow
 */

class OpponentLiveRematch {
  /**
   * @param {RematchDatabase} db
   * @param {{now?: () => number}} [options] ``now``: the server clock, in milliseconds
   */
  constructor(db, options = {}) {
    this.db = db;
    this.now = options.now || Date.now;
  }

  /**
   * The answer for the caller's live game.
   *
   * Example: ``check("user_1", broker.latest("user_1"))`` →
   * ``{status: "possible", gameKey: "IIIIIIIIIIII|Owner|1798653600000", minutesAgo: 2, pulseId: "2-S2-1-5550001"}``.
   *
   * @param {string} userId
   * @param {unknown} envelope the caller's current live envelope
   * @returns {Promise<RematchAnswer>}
   */
  async check(userId, envelope) {
    const live = liveGame(envelope, this.now());
    if (!live) return { status: "none", gameKey: gameKeyOf(envelope) };
    const { gameKey } = live;
    const [game, previousLiveStart] = await Promise.all([
      this._newestGame(userId), this._previousLiveStart(userId, live),
    ]);
    const endedAtMs = game && game.date instanceof Date ? game.date.getTime() : null;
    if (previousLiveStart !== null && (endedAtMs === null || endedAtMs <= previousLiveStart)) {
      // A game after the newest stored one is on record as played, so its
      // replay is still on its way. Stop waiting once this game is old.
      return { status: live.ageMs <= PENDING_WINDOW_MS ? "pending" : "unknown", gameKey };
    }
    const gapMs = endedAtMs === null ? -1 : live.startedAtMs - endedAtMs;
    if (!game || gapMs < 0 || gapMs > REMATCH_WINDOW_MS || !sameOpponent(game, live)) {
      return { status: "none", gameKey };
    }
    const dossier = await this._dossier(userId, game.opponent);
    if (dossier.removed) return { status: "none", gameKey };
    /** @type {PossibleRematch} */
    const answer = { status: "possible", gameKey, minutesAgo: Math.floor(gapMs / MINUTE_MS) };
    if (dossier.pulseId) answer.pulseId = dossier.pulseId;
    return answer;
  }

  /**
   * The caller's newest stored game of any kind.
   * @param {string} userId
   * @returns {Promise<GameRow|null>}
   */
  async _newestGame(userId) {
    const rows = await this.db.games
      .find({ userId, date: { $type: "date" } }, { projection: GAME_PROJECTION, maxTimeMS: READ_MAX_TIME_MS })
      .sort({ date: -1, _id: -1 }).limit(1).toArray();
    return rows[0] || null;
  }

  /**
   * When the caller's last live game before this one started, read from the
   * records the desktop's envelopes leave behind. ``null`` when none is on
   * record, which leaves the five-minute window to decide alone.
   * @param {string} userId
   * @param {LiveGame} live
   * @returns {Promise<number|null>}
   */
  async _previousLiveStart(userId, live) {
    const records = this.db.buildIntentLive;
    if (!records) return null;
    const rows = await records
      .find(
        { userId, keyStartedAtMs: { $type: "number", $lte: live.startedAtMs } },
        { projection: RECORD_PROJECTION, maxTimeMS: READ_MAX_TIME_MS },
      )
      .sort({ keyStartedAtMs: -1 }).limit(LIVE_RECORDS_READ).toArray();
    // From each key of this match back to the one before it.
    let key = rows.find((row) => row.gameKey === live.gameKey) || { gameKey: live.gameKey, keyStartedAtMs: live.startedAtMs };
    for (const row of rows.filter((other) => other.gameKey !== live.gameKey)) {
      if (!isSameMatch(row, key, live)) return row.keyStartedAtMs;
      key = row;
    }
    return null;
  }

  /**
   * Whether the previous opponent's profile, or another character of the
   * same account, was removed after a report, and the caller's own dossier id
   * for that opponent when there is one to link. A check that fails counts as
   * removed.
   * @param {string} userId
   * @param {Record<string, any>} opponent the stored game's opponent
   * @returns {Promise<{removed: boolean, pulseId: string|null}>}
   */
  async _dossier(userId, opponent) {
    const ids = [...new Set([opponent.pulseId, opponent.toonHandle].filter(isToon))];
    if (ids.length === 0) return { removed: false, pulseId: null };
    try {
      if ((await accountStanding(this.db, ids)).removed.size > 0) return { removed: true, pulseId: null };
      const pulseId = isToon(opponent.pulseId) ? opponent.pulseId : null;
      const own = pulseId && await this.db.opponents.findOne(
        { userId, pulseId },
        { projection: { _id: 0, pulseId: 1 }, maxTimeMS: READ_MAX_TIME_MS },
      );
      return { removed: false, pulseId: own ? pulseId : null };
    } catch {
      return { removed: true, pulseId: null };
    }
  }
}

/**
 * The live game the hint can be about: a human 1v1 in play against a barcode
 * whose account the envelope does not name. ``null`` for anything else.
 * @param {unknown} envelope
 * @param {number} now
 * @returns {LiveGame|null}
 */
function liveGame(envelope, now) {
  const gameKey = gameKeyOf(envelope);
  const startedAtMs = gameKey ? keyStartedAtMs(gameKey) : null;
  if (startedAtMs === null) return null;
  const live = /** @type {Record<string, any>} */ (envelope);
  const opponent = live.opponent && typeof live.opponent === "object" ? live.opponent : {};
  const race = concreteRace(opponent.race);
  // The client shows a clan tag before the name. A stored replay name has none.
  const name = barePlayerName(opponent.name);
  if (!ACTIVE_PHASES.has(live.phase) || live.isReplay || live.isObserver || live.synthetic
    || !twoHumans(live.players) || !race || !isBarcodeName(name)) return null;
  // With a handle or a revealed name the account is known, and with the
  // player's own name the two sides cannot be told apart: nothing to guess.
  const [one, two] = live.players.map((/** @type {{name?: unknown}} */ player) => barePlayerName(player.name));
  if (opponent.toonHandle || readablePlayerName(opponent.revealedName)
    || name === barePlayerName(live.user?.name) || one === two) return null;
  return { gameKey, startedAtMs, name, race, ageMs: liveAgeMs(live, startedAtMs, now) };
}

/** @param {unknown} envelope @returns {string} */
function gameKeyOf(envelope) {
  const key = envelope && typeof envelope === "object"
    ? /** @type {Record<string, unknown>} */ (envelope).gameKey
    : null;
  return typeof key === "string" ? key : "";
}

/**
 * Whether a live record is this very match under an earlier key, and not a
 * game before it: nobody had won, the two players can be the same, and the
 * match's next key started just after.
 * @param {LiveRecord} record
 * @param {LiveRecord} next the match's next key
 * @param {LiveGame} live
 */
function isSameMatch(record, next, live) {
  return !record.endedAt && !record.gameId && isSamePair(record, live)
    && next.keyStartedAtMs - record.keyStartedAtMs <= REKEY_MS;
}

/**
 * Whether a record can be about the live game's two players. The app may key
 * a match before it knows both names. Then the opponent's name can have
 * followed under the same key, and a key that never got one rules nobody out.
 * @param {LiveRecord} record
 * @param {LiveGame} live
 */
function isSamePair(record, live) {
  /** @param {string} key */
  const names = (key) => key.slice(0, key.lastIndexOf("|"));
  if (names(record.gameKey) === names(live.gameKey)) return true;
  const opponent = barePlayerName(record.oppName);
  return opponent ? opponent === live.name : playerNamesFromKey(record.gameKey).length < 2;
}

/** @param {unknown} players */
function twoHumans(players) {
  return Array.isArray(players) && players.length === 2 && players.every((player) => player?.type === "user");
}

/**
 * How long the live game has been going: on the player's clock up to the
 * last envelope, then on the server's clock since that envelope arrived.
 * @param {Record<string, any>} live
 * @param {number} startedAtMs
 * @param {number} now
 */
function liveAgeMs(live, startedAtMs, now) {
  const played = Number.isFinite(live.capturedAt) ? live.capturedAt * 1000 - startedAtMs : 0;
  const waited = Number.isFinite(live.receivedAt) ? now - live.receivedAt : 0;
  return Math.max(0, played) + Math.max(0, waited);
}

/**
 * True when the stored game is a plain 1v1 whose opponent has exactly the
 * live opponent's name string and the same race. Without a clan tag, a
 * ``#1234`` and the spaces around them the two names are compared as they
 * are: no case folding and no Unicode normalisation.
 * @param {GameRow} game
 * @param {LiveGame} live
 */
function sameOpponent(game, live) {
  const opponent = game.opponent && typeof game.opponent === "object" ? game.opponent : null;
  if (!opponent || game._deleted || game._deletionPending || game.isResumedFromReplay
    || !isOneVersusOne(game)) return false;
  return barePlayerName(opponent.displayName) === live.name && concreteRace(opponent.race) === live.race;
}

/**
 * Rows from before ``matchFormat`` existed count when they hold two players.
 * @param {GameRow} game
 */
function isOneVersusOne(game) {
  if (game.playerCount != null && game.playerCount !== 2) return false;
  return game.matchFormat === "1v1" || (game.matchFormat == null && game.playerCount === 2);
}

/**
 * "Protoss", "Terran" or "Zerg"; ``null`` for Random and anything unknown.
 * @param {unknown} value
 * @returns {string|null}
 */
function concreteRace(value) {
  const race = normalizeRace(value);
  return race === "Random" ? null : race;
}

/** @param {unknown} value @returns {value is string} */
function isToon(value) {
  return typeof value === "string" && value.length <= 80 && TOON_RE.test(value);
}

module.exports = { OpponentLiveRematch, ACTIVE_PHASES };
