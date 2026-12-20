"use strict";
const { gameWrite } = require("../util/userRevision");
const { LIVE_GAME_MATCH } = require("../util/gameVisibility");
const { gameStatsWritesFor } = require("./gameStatsWrites");
const { immutableMacroSurface } = require("./gameStatsCountNeutral");

const { randomUUID } = require("crypto");
const { COLLECTIONS, LIMITS } = require("../config/constants");
const { expectedVersion, stampVersion } = require("../db/schemaVersioning");
const { HEAVY_FIELDS } = require("./gameDetails");
const {
  OPPONENT_BUILD_ORDER_WRITE_LEASE_FIELD,
  OPPONENT_BUILD_ORDER_WRITE_LEASE_MS,
  OPPONENT_BUILD_ORDER_WRITE_RENEW_MS,
  OPPONENT_BUILD_ORDER_WRITE_RETRY_MS,
  OPPONENT_BUILD_ORDER_WRITE_ACQUIRE_TIMEOUT_MS,
  CLASSIFIER_WRITE_SENTINEL,
  opponentBuildOrderBusyError,
  opponentBuildOrderClassificationQueueError,
} = require("./opponentBuildOrderFence");
const { toStartSeconds, isFinishTimeEvent } = require("./buildDurations");
const { proxyEvidence } = require("./proxyClassification");
const { stampBuildSupply } = require("./buildOrderSupply");
const { gamesMatchStage } = require("../util/parseQuery");
const { validateMyMechanics } = require("../validation/myMechanics");
const { validateCasualtyEvents } = require("../validation/casualtyEvents");
const { validPlayerBuildOrders } = require("../validation/playerBuildOrders");
const {
  AGREES_WITH_DETECTOR_MATCH,
  BUILD_INTENT_LABEL_PROJECTION,
  OPP_AGREES_WITH_DETECTOR_MATCH,
  OPP_INTENT_LABEL_PROJECTION,
  withDetectorLabels,
} = require("./buildIntentShape");

const {
  KNOWN_BUILDING_NAMES,
  isKnownBuilding,
  isKnownUpgrade,
  knownUpgradeDisplayName,
} = require("./knownBuildings");

const BUILD_LOG_LINE_RE = /^\[(\d+):(\d{2})\]\s+(.+?)\s*$/;
const BUILD_LOG_NOISE_RE = /^(Beacon|Reward|Spray)/;
const ADMIN_BUILD_ORDER_PROJECTION = Object.freeze({
  myDisplayName: 1,
  playerCount: 1,
  matchFormat: 1,
  ...BUILD_INTENT_LABEL_PROJECTION,
  ...OPP_INTENT_LABEL_PROJECTION,
});

// Spatial lifecycle timestamps retain fractions while buildLog lines are
// formatted to whole seconds. This covers that quantization without letting
// normally distinct structure starts bleed together.
const PROXY_EVENT_TIME_TOLERANCE_SEC = 2;

/** @param {number} ms */
function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requestAbortError() {
  const err = new Error("request_aborted");
  err.name = "AbortError";
  return err;
}

/**
 * Cutoff (inclusive, in seconds) the agent used when it shipped a
 * separate ``earlyBuildLog`` field. Now that the agent (v0.4.3+)
 * stops sending the early variant — see the storage trim in the
 * v0.4.3 CHANGELOG — services derive the same window from the full
 * log on read using this cutoff. Kept module-level so the value is
 * defined exactly once and matches the agent's
 * ``build_log_lines(events, cutoff_seconds=300)``.
 */
const EARLY_BUILD_LOG_CUTOFF_SEC = 300;

/**
 * Filter a stored build-log to its first 5 minutes. Mirrors what the
 * agent used to compute and send as ``earlyBuildLog`` / ``oppEarlyBuildLog``
 * before v0.4.3.
 *
 * @param {string[] | undefined | null} fullLog
 * @returns {string[]}
 */
function deriveEarlyBuildLog(fullLog) {
  if (!Array.isArray(fullLog) || fullLog.length === 0) return [];
  const out = [];
  for (const line of fullLog) {
    const m = BUILD_LOG_LINE_RE.exec(String(line || ""));
    if (!m) continue;
    const sec = Number.parseInt(m[1], 10) * 60 + Number.parseInt(m[2], 10);
    if (sec > EARLY_BUILD_LOG_CUTOFF_SEC) break;
    out.push(line);
  }
  return out;
}

/**
 * Read the early build-log from the game doc if v0.4.x stored it,
 * else derive from the full log. Lets us drop the redundant field
 * from new uploads without breaking older docs.
 *
 * @param {{ buildLog?: string[], earlyBuildLog?: string[] }} game
 * @returns {string[]}
 */
function readEarlyBuildLog(game) {
  if (!game) return [];
  if (Array.isArray(game.earlyBuildLog) && game.earlyBuildLog.length > 0) {
    return game.earlyBuildLog;
  }
  return deriveEarlyBuildLog(game.buildLog);
}

/**
 * Same logic, opponent perspective.
 *
 * @param {{ oppBuildLog?: string[], oppEarlyBuildLog?: string[] }} game
 * @returns {string[]}
 */
function readOppEarlyBuildLog(game) {
  if (!game) return [];
  if (
    Array.isArray(game.oppEarlyBuildLog)
    && game.oppEarlyBuildLog.length > 0
  ) {
    return game.oppEarlyBuildLog;
  }
  return deriveEarlyBuildLog(game.oppBuildLog);
}

/**
 * Classifier logs omit Depots and Batteries. Recover only observed starts
 * from this player's structure records for the admin display. A structure's
 * born_time is normally its completion, and lowering a Depot is not a build.
 * Leave a missing/suppressed log missing, and never change detector inputs.
 * @param {ReturnType<typeof parseBuildLogLines>} events
 * @param {unknown} buildings
 * @param {Parameters<typeof parseBuildLogLines>[1]} catalog
 * @param {ReturnType<typeof parseBuildLogLines>} [early]
 */
function addRecordedStarts(events, buildings, catalog, early) {
  if (!events.length || !Array.isArray(buildings)) return;
  const logged = new Set(events.map(e => e.name === "SupplyDepotLowered" ? "SupplyDepot" : e.name));
  const lines = [];
  for (const b of buildings) {
    const name = b?.name === "SupplyDepotLowered" ? "SupplyDepot" : b?.name;
    if ((name !== "SupplyDepot" && name !== "ShieldBattery") || logged.has(name)) continue;
    const t = b.started_time;
    if (!Number.isInteger(t) || t < 0 || t > 86400 || t > b.born_time) continue;
    lines.push(`[${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}] ${name}`);
  }
  // eventsToStartTime sorts the merged events before stamping supply.
  for (const event of parseBuildLogLines(lines, catalog)) {
    events.push(event);
    if (early && event.time <= EARLY_BUILD_LOG_CUTOFF_SEC) early.push(event);
  }
}

/**
 * The primary two players already have separate log and macro fields.
 * Every other player gets the same clock conversion, using their own
 * supply samples and never the primary opponent's spatial annotations.
 * @param {Record<string, any>} game
 * @param {Parameters<typeof parseBuildLogLines>[1]} catalog
 */
function adminBuildMetadata(game, catalog) {
  const players = validPlayerBuildOrders(game)
    ? game.playerBuildOrders.map((/** @type {Record<string, any>} */ player) => {
      const { pid, teamId, name, race, side, stats_events, unit_timeline, production_buildings } = player;
      const identity = { pid, teamId, name, race, side };
      if (side !== "other") return identity;
      const raw = parseBuildLogLines(player.buildLog || [], catalog);
      addRecordedStarts(raw, production_buildings, catalog);
      return {
        ...identity,
        events: stampBuildSupply(eventsToStartTime(raw, game), stats_events),
        stats_events, unit_timeline, production_buildings,
      };
    })
    : undefined;
  return {
    players,
    my_name: typeof game.myDisplayName === "string" ? game.myDisplayName.trim() || null : null,
    player_count: Number.isInteger(game.playerCount) ? game.playerCount : null,
    match_format: typeof game.matchFormat === "string" ? game.matchFormat : null,
    game_version: typeof game.gameVersion === "string" ? game.gameVersion : null,
    game_build: typeof game.gameBuild === "number" ? game.gameBuild : null,
    date: game.date instanceof Date || typeof game.date === "string" ? game.date : null,
  };
}

/**
 * PerGameComputeService — operates on a single stored game document.
 *
 * Build-order parsing is pure JavaScript so it never needs Python on
 * the server: the agent already uploaded `buildLog`, `oppBuildLog`,
 * etc. as part of the game record. APM curves and macro breakdowns
 * are stored alongside the game when the agent computed them locally;
 * if absent, the route handler can request a recompute via Socket.io
 * (see `requestAgentRecompute`).
 *
 * Reasoning:
 *   - We never store the .SC2Replay binary in Mongo — too expensive
 *     and a privacy footgun. The agent has the file, so it owns the
 *     "recompute" path.
 *   - When the agent uploads a game, it sends the structured outputs
 *     (build log lines + macro breakdown JSON if available). The
 *     server only ever serves what's already in the document.
 */
class PerGameComputeService {
  /**
   * @param {{games: import('mongodb').Collection}} db
   * @param {{
   *   catalog?: { lookup: (name: string) => object | null },
   *   gameDetails?: import('./gameDetails').GameDetailsService,
   *   onOpponentBuildOrderWritten?: (userId: string, gameId: string) => void|Promise<void>,
   *   users?: import('mongodb').Collection,
   *   userRevision?: import("../util/userRevision").UserRevision,
   * }} [opts]
   */
  constructor(db, opts = {}) {
    this.userRevision = opts.userRevision || null;
    this.gameStatsWrites = gameStatsWritesFor(/** @type {import('../db/connect').DbContext} */ (db));
    this.db = db;
    this.catalog = opts.catalog || null;
    // ``gameDetails`` may be omitted in narrow unit tests that only
    // care about the catalog lookup or the rule-preview cursor.
    // Production wiring (see ``app.js``) always provides it.
    this.gameDetails = opts.gameDetails || null;
    this.onOpponentBuildOrderWritten = opts.onOpponentBuildOrderWritten || null;
    this.users = opts.users || null;
  }

  /**
   * Ownership check for status polling; never hydrates heavy replay data.
   * @param {string} userId
   * @param {string} gameId
   */
  async hasGame(userId, gameId) {
    return !!await this.db.games.findOne({ userId, gameId, ...LIVE_GAME_MATCH }, { projection: { _id: 1 } });
  }

  /**
   * Read a game's heavy blob from the gameDetails store with a
   * back-compat fallback to the inline copy on the games doc. While
   * the v0.4.3 cutover migration is in flight, some legacy games
   * still have ``buildLog`` / ``oppBuildLog`` / ``macroBreakdown`` /
   * ``apmCurve`` inline; reading the slim row gives us those for
   * free. Once the $unset cleanup migration runs, the inline copies
   * are gone and this method serves entirely from the store.
   *
   * @private
   * @param {string} userId
   * @param {string} gameId
   * @param {{ slim?: object | null, fields?: string[], signal?: AbortSignal, adminBuildOrder?: boolean }} [opts]
   *        when the caller already loaded the slim games doc, pass
   *        it through to avoid a second findOne.
   * @returns {Promise<{ slim: any | null, blob: Record<string, any> }>}
   */
  async _readGameWithDetails(userId, gameId, opts = {}) {
    /** @type {string[]} */
    const fields = Array.isArray(opts.fields) && opts.fields.length > 0
      ? opts.fields.filter((field) => HEAVY_FIELDS.includes(field))
      : [...HEAVY_FIELDS];
    /** @type {Record<string, 0|1>} */
    const slimProjection = {
      _id: 0,
      gameId: 1,
      myBuild: 1,
      myRace: 1,
      map: 1,
      result: 1,
      "opponent.displayName": 1,
      "opponent.race": 1,
      "opponent.strategy": 1,
      ...(opts.adminBuildOrder ? ADMIN_BUILD_ORDER_PROJECTION : {}),
      spatial: 1,
      // Patch era (util/patchEra): 8- vs 12-worker build durations.
      gameVersion: 1,
      gameBuild: 1,
      date: 1,
    };
    for (const field of fields) slimProjection[field] = 1;
    const slim = opts.slim !== undefined
      ? opts.slim
      : await this.db.games.findOne(
        { userId, gameId, ...LIVE_GAME_MATCH },
        { projection: slimProjection },
      );
    // Check ownership/existence before storage I/O. An unrelated or deleted
    // game stays a 404 even when the detail store is unavailable.
    if (!slim) return { slim: null, blob: {} };
    let fromStore = null;
    if (this.gameDetails) {
      try {
        fromStore = await this.gameDetails.findOne(userId, gameId, {
          fields,
          signal: opts.signal,
        });
      } catch (cause) {
        if (cause instanceof Error && cause.name === "AbortError") throw cause;
        const err = /** @type {Error & {code: string, status: number}} */ (
          new Error("game_details_unavailable", { cause })
        );
        err.code = "game_details_unavailable";
        err.status = 503;
        throw err;
      }
    }
    /** @type {Record<string, any>} */
    const blob = {};
    // Detail-store wins when it has a value (it's authoritative
    // post-cutover); the slim row supplies the legacy fallback.
    /** @type {Array<any>} */
    const sources = [fromStore, slim];
    for (const k of fields) {
      for (const src of sources) {
        if (src && src[k] !== undefined) {
          blob[k] = src[k];
          break;
        }
      }
    }
    return { slim, blob };
  }

  /** Narrow owner-only evidence reader. Shares the exact parser, proxy
   * annotation and era-aware construction clock used by rule classification.
   * @param {string} userId @param {string} gameId
   * @param {{signal?:AbortSignal}} [options] */
  async buildExecutionEvents(userId, gameId, options = {}) {
    const { slim, blob } = await this._readGameWithDetails(userId, gameId, { fields: ["buildLog"], signal: options.signal });
    if (!slim) return null;
    const hasLog = Array.isArray(blob.buildLog) && blob.buildLog.length > 0;
    const events = hasLog ? eventsToStartTime(parseBuildLogWithProxies(blob.buildLog, this.catalog, slim.spatial, "my"), slim) : null;
    return { available: !!events?.length, events };
  }

  /**
   * Return the parsed build-order timeline for a single game.
   *
   * @param {string} userId
   * @param {string} gameId
   * @param {{ admin?: boolean }} [opts] Admin reads use detected labels
   *   (ADR 0025) and include player and patch metadata for off-page links.
   * @returns {Promise<object | null>}
   */
  async buildOrder(userId, gameId, { admin = false } = {}) {
    const { slim, blob } = await this._readGameWithDetails(userId, gameId, {
      adminBuildOrder: admin,
      fields: ["buildLog", "buildLogFull", "buildLogSupply", "oppBuildLog", "macroBreakdown", ...(admin ? ["playerBuildOrders"] : [])],
    });
    if (!slim) return null;
    const labels = admin ? withDetectorLabels(slim) : slim;
    // Merge so ``readEarlyBuildLog`` / ``readOppEarlyBuildLog`` see
    // a single object with the build-log fields populated, regardless
    // of whether they came from the slim row or the detail store.
    const merged = { ...slim, ...blob };
    const metadata = admin ? adminBuildMetadata(merged, this.catalog) : null;
    const mixedOpponent = admin && !metadata?.players
      && (slim.playerCount > 2 || slim.matchFormat === "team" || slim.matchFormat === "ffa");
    // Older multiplayer logs combine every other player's events. A
    // single player's build and strategy cannot be recovered from them.
    if (mixedOpponent) {
      delete merged.oppBuildLog;
      delete merged.oppEarlyBuildLog;
    }
    // The agent stores recorded times — start for non-morph
    // structures, finish for units / morphs / upgrades. The
    // BuildOrderTimeline UI presents construction-START times
    // ("the moment the player commanded this") which is what
    // players naturally reason about. ``eventsToStartTime`` rewinds
    // the finish-time entries using the build-duration catalog (the
    // game's own patch balance: 8-worker 5.0.16 or the 12-worker game)
    // so every row in the timeline answers the same question.
    //
    // The raw events are NOT modified for ML or rule evaluation
    // surfaces — those continue to operate on recorded timestamps
    // so existing user-saved custom builds and built-in detection
    // rules keep their calibration.
    const buildLogPresent = Array.isArray(merged.buildLog)
      && merged.buildLog.length > 0;
    const oppBuildLogPresent = Array.isArray(merged.oppBuildLog)
      && merged.oppBuildLog.length > 0;
    const myProxy = proxyEvidence(merged.spatial, "my");
    const oppProxy = proxyEvidence(merged.spatial, "opp");
    const rawEvents = parseBuildLogLines(
      merged.buildLog || [], this.catalog, myProxy.rows, myProxy.known, merged.buildLogSupply,
    );
    const rawEarly = Array.isArray(merged.buildLogSupply) && !merged.earlyBuildLog?.length
      ? rawEvents.filter(event => event.time <= EARLY_BUILD_LOG_CUTOFF_SEC)
      : parseBuildLogLines(readEarlyBuildLog(merged), this.catalog, myProxy.rows, myProxy.known);
    const rawOpp = parseBuildLogLines(
      merged.oppBuildLog || [], this.catalog, oppProxy.rows, oppProxy.known,
    );
    const rawOppEarly = parseBuildLogLines(
      readOppEarlyBuildLog(merged),
      this.catalog,
      oppProxy.rows,
      oppProxy.known,
    );
    if (admin) {
      addRecordedStarts(rawEvents, merged.macroBreakdown?.production_buildings, this.catalog, rawEarly);
      addRecordedStarts(rawOpp, merged.macroBreakdown?.opp_production_buildings, this.catalog, rawOppEarly);
    }
    // Diagnostic reason codes for the UI's empty state. ``not_extracted``
    // = the agent hasn't uploaded a build log for this side yet (the
    // common case when the user is on an older agent for opponent
    // builds, or hasn't Resync'd at all). ``empty`` = the agent
    // uploaded a buildLog but parsing produced zero events — almost
    // always a malformed / pre-game-only replay. ``ok`` = events
    // present.
    return {
      ok: true,
      game_id: slim.gameId,
      ...metadata,
      my_build: labels.myBuild || null,
      my_race: slim.myRace || null,
      opp_strategy: mixedOpponent ? null : labels.opponent?.strategy || null,
      opponent: slim.opponent?.displayName || null,
      opp_race: slim.opponent?.race || null,
      map: slim.map || null,
      result: slim.result || null,
      events: stampBuildSupply(eventsToStartTime(rawEvents, slim), merged.macroBreakdown?.stats_events),
      early_events: stampBuildSupply(eventsToStartTime(rawEarly, slim), merged.macroBreakdown?.stats_events),
      opp_events: stampBuildSupply(eventsToStartTime(rawOpp, slim), merged.macroBreakdown?.opp_stats_events),
      opp_early_events: stampBuildSupply(eventsToStartTime(rawOppEarly, slim), merged.macroBreakdown?.opp_stats_events),
      ...(Array.isArray(merged.buildLogFull) ? { recorded_units_built: recordedBuildCounts(merged.buildLogFull, this.catalog) } : {}),
      my_status: diagBuildStatus(buildLogPresent, rawEvents.length),
      opp_status: diagBuildStatus(oppBuildLogPresent, rawOpp.length),
    };
  }

  /**
   * Return the stored macro breakdown for a game. Returns null when
   * the agent hasn't uploaded one yet — caller decides whether to
   * 404 or queue a recompute request.
   *
   * @param {string} userId
   * @param {string} gameId
   */
  /**
   * Map-playback payload for the vespene-style replayer. Lives in the
   * per-game detail blob (uploaded by agents that compute it); games
   * from older agents 404 with ``not_computed`` so the SPA can show a
   * "re-sync with the latest agent" hint instead of an empty canvas.
   *
   * @param {string} userId
   * @param {string} gameId
   */
  async mapPlayback(userId, gameId) {
    const slim = await this.db.games.findOne(
      { userId, gameId, ...LIVE_GAME_MATCH },
      { projection: { _id: 0, gameId: 1, map: 1, durationSec: 1, myRace: 1 } },
    );
    if (!slim) return null;
    const { blob } = await this._readGameWithDetails(userId, gameId, {
      slim,
      fields: ["mapPlayback"],
    });
    const playback = blob.mapPlayback || null;
    if (!playback) return { ok: false, code: "not_computed" };
    return { ok: true, ...playback };
  }

  /**
   * @param {string} userId
   * @param {string} gameId
   */
  async macroBreakdown(userId, gameId) {
    // The slim row carries macroScore + race + durationSec; the
    // detail blob carries the macroBreakdown payload itself. Fetch
    // both — the projection on the slim row keeps Mongo's network
    // cost minimal even though _readGameWithDetails normally pulls
    // the full doc.
    const slim = await this.db.games.findOne(
      { userId, gameId, ...LIVE_GAME_MATCH },
      {
        projection: {
          _id: 0,
          macroBreakdown: 1,
          macroScore: 1,
          myRace: 1,
          durationSec: 1,
          gameId: 1,
        },
      },
    );
    if (!slim) return null;
    const { blob } = await this._readGameWithDetails(userId, gameId, {
      slim,
      fields: ["macroBreakdown"],
    });
    const breakdown = blob.macroBreakdown || null;
    if (!breakdown) return { ok: false, code: "not_computed" };
    return {
      ok: true,
      macro_score: slim.macroScore || null,
      race: slim.myRace || null,
      game_length_sec: slim.durationSec || 0,
      ...breakdown,
    };
  }

  /**
   * Return the stored APM curve. Schema:
   *   apmCurve: {
   *     v?: number,
   *     window_sec: number,
   *     has_data: boolean,
   *     players: Array<{ name, race, avg_apm?, samples: Array<{t, apm, spm}> }>
   *   }
   * ``v`` is echoed (1 when absent) because only v2+ curves (agent
   * 0.17.2) credit each player's own actions; clients must not display
   * older curves. From v3 (agent 0.17.3) ``avg_apm`` is the APM
   * StarCraft II recorded in the replay.
   *
   * @param {string} userId
   * @param {string} gameId
   */
  async apmCurve(userId, gameId) {
    const slim = await this.db.games.findOne(
      { userId, gameId, ...LIVE_GAME_MATCH },
      {
        projection: {
          _id: 0,
          apmCurve: 1,
          gameId: 1,
          durationSec: 1,
        },
      },
    );
    if (!slim) return null;
    const { blob } = await this._readGameWithDetails(userId, gameId, {
      slim,
      fields: ["apmCurve"],
    });
    const curve = blob.apmCurve || null;
    if (!curve) return { ok: false, code: "not_computed" };
    return {
      ok: true,
      game_id: slim.gameId,
      game_length_sec: slim.durationSec || 0,
      v: Number.isInteger(curve.v) ? curve.v : 1,
      window_sec: curve.window_sec || 30,
      has_data: !!curve.has_data,
      players: Array.isArray(curve.players) ? curve.players : [],
    };
  }

  /**
   * Persist a recomputed macro breakdown (called after the agent
   * re-uploads). Updates `macroScore`, `top_3_leaks`, and the slim
   * breakdown blob.
   *
   * @param {string} userId
   * @param {string} gameId
   * @param {{
   *   macroScore: number,
   *   top3Leaks?: object[],
   *   breakdown: object,
   * }} payload
   */
  async writeMacroBreakdown(userId, gameId, payload) {
    if (!payload || typeof payload.macroScore !== "number") {
      throw new Error("macroScore required");
    }
    if (payload.breakdown && typeof payload.breakdown === "object"
      && "casualty_events" in payload.breakdown
      && !validateCasualtyEvents(payload.breakdown.casualty_events)) {
      const err = /** @type {Error & {code: string, status: number}} */ (
        new Error("invalid_casualty_events")
      );
      err.code = "invalid_casualty_events";
      err.status = 400;
      throw err;
    }
    if (payload.breakdown && "myMechanics" in payload.breakdown && !validateMyMechanics(payload.breakdown.myMechanics)) {
      throw Object.assign(new Error("invalid_my_mechanics"), { code: "invalid_my_mechanics", status: 400 });
    }
    // Slim-row update keeps the surface fields the Recent Games table
    // and aggregations read directly: macroScore + top3Leaks for
    // hover cards. The macroBreakdown blob itself goes to the detail
    // store. ``$unset`` removes any legacy inline copy from games
    // — the cutover is incremental: each recompute flips one game.
    const mutation = immutableMacroSurface({ kind: "macroSurface", gameId, macroScore: payload.macroScore,
      ...(Array.isArray(payload.top3Leaks) ? { top3Leaks: payload.top3Leaks } : {}) });
    const owner = await this.gameStatsWrites.capture(userId);
    await gameWrite(this.userRevision, userId, () => this.gameStatsWrites.write(owner, mutation));
    if (this.gameDetails) {
      const slim = await this.db.games.findOne(
        { userId, gameId, ...LIVE_GAME_MATCH },
        { projection: { _id: 0, date: 1 } },
      );
      const date = slim && slim.date instanceof Date
        ? slim.date
        : new Date();
      await this.gameDetails.upsert(userId, gameId, date, {
        macroBreakdown: payload.breakdown || {},
      });
    }
  }

  /**
   * Persist a recomputed APM curve.
   *
   * @param {string} userId
   * @param {string} gameId
   * @param {object} curve
   */
  async writeApmCurve(userId, gameId, curve) {
    if (!curve || typeof curve !== "object") throw new Error("curve required");
    // Bump the slim row's _schemaVersion + $unset any legacy inline
    // apmCurve so the on-disk row shrinks the next time WiredTiger
    // compacts. The curve itself moves to the detail store.
    /** @type {Record<string, any>} */
    const set = {};
    stampVersion(set, COLLECTIONS.GAMES);
    await this.db.games.updateOne(
      { userId, gameId, ...LIVE_GAME_MATCH },
      { $set: set, $unset: { apmCurve: "" } },
    );
    if (this.gameDetails) {
      const slim = await this.db.games.findOne(
        { userId, gameId, ...LIVE_GAME_MATCH },
        { projection: { _id: 0, date: 1 } },
      );
      const date = slim && slim.date instanceof Date
        ? slim.date
        : new Date();
      await this.gameDetails.upsert(userId, gameId, date, { apmCurve: curve });
    }
  }

  /**
   * Persist a recomputed opponent build log (mirrors the legacy
   * POST /games/:gameId/opp-build-order endpoint).
   *
   * @param {string} userId
   * @param {string} gameId
   * @param {{ oppBuildLog: string[], oppEarlyBuildLog?: string[] }} payload
   * @param {{signal?: AbortSignal}} [opts]
   */
  async writeOpponentBuildOrder(userId, gameId, payload, opts = {}) {
    if (!payload || !Array.isArray(payload.oppBuildLog)) {
      throw new Error("oppBuildLog required");
    }
    const oppBuildLog = payload.oppBuildLog.slice(0, 5000);
    const writeToken = randomUUID();
    const leasePath = OPPONENT_BUILD_ORDER_WRITE_LEASE_FIELD;
    const acquireDeadline = Date.now()
      + OPPONENT_BUILD_ORDER_WRITE_ACQUIRE_TIMEOUT_MS;
    let acquired = null;
    // Serialize writers for one game across every API process. Waiting here
    // avoids two R2 optimistic merges racing to replace the same field, while
    // the expiry lets a later request recover a process that died mid-write.
    while (!acquired) {
      if (this.users) {
        const user = await this.users.findOne(
          { userId, _gdprMutation: { $exists: false } },
          { projection: { _id: 1 } },
        );
        if (!user) throw opponentBuildOrderBusyError();
      }
      const now = new Date();
      acquired = await this.db.games.findOneAndUpdate(
        {
          userId,
          gameId,
          ...LIVE_GAME_MATCH,
          $or: [
            { [leasePath]: { $exists: false } },
            { [`${leasePath}.leaseUntil`]: { $lte: now } },
            { [`${leasePath}.leaseUntil`]: { $exists: false } },
          ],
        },
        {
          $set: {
            _schemaVersion: expectedVersion(COLLECTIONS.GAMES),
            _customBuildRevision: randomUUID(),
            _customBuildClassificationSequence: CLASSIFIER_WRITE_SENTINEL,
            [leasePath]: {
              id: writeToken,
              leaseUntil: new Date(
                now.getTime() + OPPONENT_BUILD_ORDER_WRITE_LEASE_MS,
              ),
            },
          },
          $unset: {
            oppBuildLog: "",
            oppEarlyBuildLog: "",
            _customBuildReclassify: "",
          },
        },
        {
          projection: { _id: 0, date: 1 },
          returnDocument: "after",
        },
      );
      if (acquired) break;
      if (opts.signal && opts.signal.aborted) throw requestAbortError();
      const existing = await this.db.games.findOne(
        { userId, gameId, ...LIVE_GAME_MATCH },
        { projection: { _id: 1 } },
      );
      if (!existing) throw new Error("game_not_found");
      if (Date.now() >= acquireDeadline) throw opponentBuildOrderBusyError();
      await wait(OPPONENT_BUILD_ORDER_WRITE_RETRY_MS);
    }

    // Close the check/acquire race: a GDPR operation may claim its durable
    // user fence immediately after our first lookup. Release this lease and
    // refuse external detail I/O in that case.
    if (this.users) {
      const stillAllowed = await this.users.findOne(
        { userId, _gdprMutation: { $exists: false } },
        { projection: { _id: 1 } },
      );
      if (!stillAllowed) {
        await this.db.games.updateOne(
          { userId, gameId,
          ...LIVE_GAME_MATCH, [`${leasePath}.id`]: writeToken },
          { $set: { _customBuildRevision: randomUUID() }, $unset: {
            [leasePath]: "",
            _customBuildClassificationSequence: "",
            _customBuildReclassify: "",
          } },
        );
        throw opponentBuildOrderBusyError();
      }
    }

    const detailController = new AbortController();
    const abortDetails = () => detailController.abort();
    if (opts.signal) opts.signal.addEventListener("abort", abortDetails, { once: true });
    /** @type {Promise<void>|null} */
    let renewalPromise = null;
    let leaseLost = false;
    const renew = () => {
      if (renewalPromise) return renewalPromise;
      renewalPromise = (async () => {
        const renewed = await this.db.games.updateOne(
          { userId, gameId,
          ...LIVE_GAME_MATCH, [`${leasePath}.id`]: writeToken },
          {
            $set: {
              [`${leasePath}.leaseUntil`]: new Date(
                Date.now() + OPPONENT_BUILD_ORDER_WRITE_LEASE_MS,
              ),
            },
          },
        );
        if (renewed.matchedCount === 0) {
          leaseLost = true;
          detailController.abort();
        }
      })().finally(() => {
        renewalPromise = null;
      });
      return renewalPromise;
    };
    const assertDetailLease = async () => {
      await renew();
      if (leaseLost || detailController.signal.aborted) {
        throw opponentBuildOrderBusyError();
      }
    };
    const renewTimer = setInterval(() => {
      void renew().catch(() => {
        // External detail I/O is allowed only while ownership is provable.
        // Aborting on a transient Mongo failure is safer than letting an old
        // writer outlive its lease and overwrite a successor's R2 object.
        leaseLost = true;
        detailController.abort();
      });
    }, OPPONENT_BUILD_ORDER_WRITE_RENEW_MS);
    if (typeof renewTimer.unref === "function") renewTimer.unref();
    try {
      if (this.gameDetails) {
        const date = acquired.date instanceof Date
          ? acquired.date
          : new Date();
        await this.gameDetails.upsert(
          userId,
          gameId,
          date,
          { oppBuildLog },
          { signal: detailController.signal, assertLease: assertDetailLease },
        );
        if (leaseLost) throw opponentBuildOrderBusyError();
        const stillOwner = await this.db.games.findOne(
          { userId, gameId,
          ...LIVE_GAME_MATCH, [`${leasePath}.id`]: writeToken },
          { projection: { _id: 1 } },
        );
        if (!stillOwner) throw opponentBuildOrderBusyError();
      }
    } finally {
      clearInterval(renewTimer);
      if (opts.signal) opts.signal.removeEventListener("abort", abortDetails);
      // Owner-CAS is critical after expiry: a delayed old writer may finish
      // after another process has acquired the row, but it cannot release the
      // new owner's fence or rotate its revision.
      const released = await this.db.games.updateOne(
        { userId, gameId,
          ...LIVE_GAME_MATCH, [`${leasePath}.id`]: writeToken },
        {
          $set: {
            _schemaVersion: expectedVersion(COLLECTIONS.GAMES),
            _customBuildRevision: randomUUID(),
          },
          $unset: {
            oppBuildLog: "",
            oppEarlyBuildLog: "",
            _customBuildReclassify: "",
            _customBuildClassificationSequence: "",
            [leasePath]: "",
          },
        },
      );
      if (released.matchedCount === 0) throw opponentBuildOrderBusyError();
    }
    if (this.onOpponentBuildOrderWritten) {
      try {
        await this.onOpponentBuildOrderWritten(userId, gameId);
      } catch (err) {
        // Detail upserts are idempotent. Tell the agent to retry until the
        // durable all-build job is successfully coalesced; returning success
        // here could leave the new opponent log classified with stale rules.
        throw opponentBuildOrderClassificationQueueError(err);
      }
    }
  }

  /**
   * Iterate the user's games for rule-based preview matching. Returns
   * lightweight {gameId, parsedEvents, myBuild, myRace, oppRace, ...}
   * tuples suitable for a server-side rules evaluator. Pulls only the
   * fields the evaluator needs (buildLog, oppBuildLog, race, current
   * bucket).
   *
   * Filtering is intentionally permissive: we always return up to
   * `limit` of the user's most recent games and let the route layer
   * decide which ones the rules apply to. The previous implementation
   * used a strict regex on `myRace` / `opponent.race`, which silently
   * excluded games where those fields were missing or stored in a
   * different shape (legacy imports, older agent versions). Returning
   * both my-events AND opp-events lets the route honour the build's
   * perspective without a second query.
   *
   * ``filters`` — optional global-filter-bar object (since / until /
   * race / oppRace / map / mmr range / regions / excludeTooShort).
   * When present, the userId-scoped Mongo $match is built via
   * ``gamesMatchStage`` so the caller honours the same time-frame /
   * matchup / region scoping the "All games" list uses. Unscoped
   * callers (legacy preview, dossier) keep the userId-only behaviour
   * by omitting it.
   *
   * ``match`` is an optional cohort push-down merged on top of the
   * filter-bar match. Callers that already know the matchup — the
   * StrategiesTab build × strategy drill-down passes ``myBuild`` and
   * ``opponent.strategy`` for example — push their predicate down
   * here so the ``limit`` cap applies to the *matching* set instead
   * of the user's full recent window. Without push-down, a user with
   * more than ``limit`` games would see the analysis cohort silently
   * shrink to whichever fraction of their most-recent ``limit`` games
   * happened to satisfy the post-filter, even if many more matching
   * games exist further back.
   *
   * @param {string} userId
   * @param {{
   *   limit?: number,
   *   includeMacroBreakdown?: boolean,
   *   filters?: ReturnType<typeof import('../util/parseQuery').parseFilters>,
   *   match?: Record<string, any>,
   *   view?: "detector"|"agreeing",
   *   agreeOn?: "you"|"opponent"|"both",
   * }} [opts] ``view: "detector"`` reports a build check-in row's classifier
   *   labels on both axes (``myBuild`` + an explicit ``customBuildSlug``,
   *   ``opponent.strategy`` + an explicit ``customOpponentStrategySlug``)
   *   instead of the declared builds; only the custom-build classifier asks
   *   for it. ``view: "agreeing"`` keeps only rows whose effective label
   *   agrees with the detector on the ``agreeOn`` axis (default "you";
   *   build-shape cohorts: phases, compositions, transitions)
   * @returns {Promise<Array<{
   *   gameId: string,
   *   myBuild: string|null,
   *   myRace: string|null,
   *   oppRace: string|null,
   *   opponent: { displayName?: string, race?: string, strategy?: string }|null,
   *   durationSec: number|null,
   *   events: any[],
   *   oppEvents: any[],
   *   result: string|null,
   *   date: Date|null,
   *   map: string|null,
   *   macroBreakdown?: object|null,
   * }>>}
   */
  async listForRulePreview(userId, opts = {}) {
    const limit = Math.max(1, Math.min(2000, Number(opts.limit) || 600));
    const includeMacroBreakdown = !!opts.includeMacroBreakdown;
    // Build the base match from the global filter bar (if any), then
    // merge the optional cohort push-down on top. The two are
    // orthogonal: filters narrow by timeframe / race / map / region;
    // match narrows by build / opponent.strategy. Combined, the
    // ``limit`` cap applies to games that satisfy both — which is what
    // the StrategiesTab build × strategy comparison view needs.
    const baseMatch = gamesMatchStage(userId, opts.filters || {});
    const extraMatch =
      opts.match && typeof opts.match === "object" && !Array.isArray(opts.match)
        ? opts.match
        : null;
    /** @type {Record<string, number>} */
    const projection = {
      _id: 0,
      gameId: 1,
      myBuild: 1,
      myRace: 1,
      "opponent.displayName": 1,
      "opponent.race": 1,
      "opponent.strategy": 1,
      // Legacy fallback: pre-v0.4.3 docs still have these
      // inline. Once the cleanup migration runs, the projection
      // returns ``undefined`` and we serve from the detail
      // store via the readMany call below.
      buildLog: 1,
      oppBuildLog: 1,
      result: 1,
      date: 1,
      // Patch era, with ``date`` (util/patchEra): 8- vs 12-worker build durations.
      gameVersion: 1,
      gameBuild: 1,
      map: 1,
      durationSec: 1,
      macroScore: 1,
      apm: 1,
      spq: 1,
      spatial: 1,
      _customBuildSlug: 1,
      _customOpponentStrategySlug: 1,
      ...BUILD_INTENT_LABEL_PROJECTION,
      ...OPP_INTENT_LABEL_PROJECTION,
    };
    if (includeMacroBreakdown) {
      // Legacy fallback: a few pre-v0.4.3 docs still carry
      // ``macroBreakdown`` inline. Project it so we can hand it back
      // without a detail-store round trip when present. Post-migration
      // it's ``undefined`` and the value comes from the detail blob.
      projection.macroBreakdown = 1;
    }
    // Slim metadata first — needed for both legacy fallback and the
    // gameId list we'll batch-fetch detail blobs for. ``userId`` is
    // always the most selective predicate; extra match keys are merged
    // on top so a downstream {myBuild, "opponent.strategy"} pair gets
    // pushed into the same indexed find rather than filtered in memory.
    const filter = rulePreviewViewMatch(
      extraMatch ? mergeRulePreviewMatch(baseMatch, extraMatch) : baseMatch,
      opts.view,
      opts.agreeOn,
    );
    const detectorLabels = opts.view === "detector";
    const fetched = await this.db.games
      .find(filter, { projection })
      .sort({ date: -1 })
      .limit(limit)
      .toArray();
    const games = detectorLabels ? fetched.map(withDetectorLabels) : fetched;
    // Identify games that need a detail-store lookup — anything
    // missing buildLog/oppBuildLog inline (or, when the caller asked
    // for macroBreakdown, missing that too). With the slim-only schema
    // this will be every game; with legacy docs still on disk it's
    // the post-migration ones.
    const needDetails = [];
    for (const g of games) {
      const missingLogs =
        !Array.isArray(g.buildLog) || !Array.isArray(g.oppBuildLog);
      const missingMacro =
        includeMacroBreakdown && !g.macroBreakdown;
      if (missingLogs || missingMacro) {
        needDetails.push(String(g.gameId || ""));
      }
    }
    const detailFields = ["buildLog", "oppBuildLog"];
    if (includeMacroBreakdown) detailFields.push("macroBreakdown");
    const blobs = this.gameDetails && needDetails.length > 0
      ? await this.gameDetails.findMany(userId, needDetails.filter(Boolean), {
        fields: detailFields,
        concurrency: 4,
      })
      : new Map();
    return games.map(
      /** @param {any} g @returns {any} */ (g) => {
        const gid = String(g.gameId || "");
        const blob = blobs.get(gid) || {};
        const buildLog = Array.isArray(g.buildLog)
          ? g.buildLog
          : Array.isArray(blob.buildLog) ? blob.buildLog : [];
        const oppBuildLog = Array.isArray(g.oppBuildLog)
          ? g.oppBuildLog
          : Array.isArray(blob.oppBuildLog) ? blob.oppBuildLog : [];
        /** @type {Record<string, any>} */
        const out = {
          gameId: gid,
          myBuild: g.myBuild || null,
          myRace: g.myRace || null,
          oppRace: g.opponent ? g.opponent.race || null : null,
          opponent: g.opponent || null,
          durationSec: typeof g.durationSec === "number" ? g.durationSec : null,
          macroScore: typeof g.macroScore === "number" ? g.macroScore : null,
          apm: typeof g.apm === "number" ? g.apm : null,
          spq: typeof g.spq === "number" ? g.spq : null,
          buildLog,
          oppBuildLog,
          // Custom-build rules are authored against the start-time
          // timeline the user sees, so the preview / reclassify rule
          // evaluator must match against start-time events too. We
          // apply ``eventsToStartTime`` here (the single rule-eval
          // event source) so every downstream caller automatically
          // sees the right semantic.
          events: eventsToStartTime(
            parseBuildLogWithProxies(buildLog, this.catalog, g.spatial, "my"),
            g,
          ),
          oppEvents: eventsToStartTime(
            parseBuildLogWithProxies(oppBuildLog, this.catalog, g.spatial, "opp"),
            g,
          ),
          result: g.result || null,
          date: g.date || null,
          map: g.map || null,
        };
        if (detectorLabels) {
          out.customBuildSlug = typeof g._customBuildSlug === "string"
            ? g._customBuildSlug
            : null;
          out.customOpponentStrategySlug =
            typeof g._customOpponentStrategySlug === "string"
              ? g._customOpponentStrategySlug
              : null;
        }
        if (includeMacroBreakdown) {
          out.macroBreakdown = g.macroBreakdown || blob.macroBreakdown || null;
        }
        return out;
      },
    );
  }

  /**
   * Cursor-page rule-evaluation inputs while retaining only one small detail
   * page. The metadata predicate runs before detail hydration; perspective
   * selects the sole build-log side a caller needs.
   *
   * ``view: "detector"`` (custom-build classifier only) hands a build
   * check-in row to ``metadataFilter`` and the caller with the detector's
   * labels on both axes: ``myBuild``/``customBuildSlug`` and
   * ``opponent.strategy``/``customOpponentStrategySlug`` are what the
   * classifier last decided, never a declared build. ``view: "agreeing"``
   * (build-shape cohorts) skips check-in rows whose replay was classified as
   * something else on the ``agreeOn`` axis (default "you").
   *
   * @param {string} userId
   * @param {{limit?: number, pageSize?: number, perspective?: "you"|"opponent"|"both", includeMacroBreakdown?: boolean, filters?: object, match?: Record<string, any>, metadataFilter?: (game: any) => boolean, signal?: AbortSignal, strictDetails?: boolean, tolerateCorruptDetails?: boolean, view?: "detector"|"agreeing", agreeOn?: "you"|"opponent"|"both"}} [opts]
   * @returns {AsyncGenerator<{games: any[], candidates: number, hasMore: boolean}>}
   */
  async *iterateRulePreviewPages(userId, opts = {}) {
    const requestedLimit = Number(opts.limit);
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.floor(requestedLimit)
      : Number.POSITIVE_INFINITY;
    // Metadata rows are slim, so a moderate cursor page keeps Mongo efficient.
    // Heavy detail is intentionally hydrated one replay at a time below; a
    // count-only page bound is not a memory bound when one valid replay body
    // can approach the ingest limit.
    const pageSize = Math.max(1, Math.min(50, Number(opts.pageSize) || 50));
    const perspective = opts.perspective === "opponent"
      ? "opponent"
      : opts.perspective === "both" ? "both" : "you";
    const includeMacroBreakdown = !!opts.includeMacroBreakdown;
    const baseMatch = gamesMatchStage(userId, opts.filters || {});
    const extraMatch = opts.match && typeof opts.match === "object"
      && !Array.isArray(opts.match) ? opts.match : null;
    const filter = rulePreviewViewMatch(
      extraMatch ? mergeRulePreviewMatch(baseMatch, extraMatch) : baseMatch,
      opts.view,
      opts.agreeOn,
    );
    const detectorLabels = opts.view === "detector";
    const logFields = perspective === "both"
      ? ["buildLog", "oppBuildLog"]
      : [perspective === "opponent" ? "oppBuildLog" : "buildLog"];
    /** @type {Record<string, number>} */
    const projection = {
      _id: 1,
      gameId: 1,
      myBuild: 1,
      _customBuildRevision: 1,
      _customBuildSlug: 1,
      _customOpponentStrategySlug: 1,
      _opponentBuildOrderWriteLease: 1,
      spatial: 1,
      myRace: 1,
      "opponent.displayName": 1,
      "opponent.race": 1,
      "opponent.strategy": 1,
      result: 1,
      date: 1,
      // Patch era, with ``date`` (util/patchEra): 8- vs 12-worker build durations.
      gameVersion: 1,
      gameBuild: 1,
      map: 1,
      durationSec: 1,
      macroScore: 1,
      apm: 1,
      spq: 1,
      ...BUILD_INTENT_LABEL_PROJECTION,
      ...OPP_INTENT_LABEL_PROJECTION,
    };
    // Do not include legacy inline heavy fields in the metadata page. They are
    // read as a one-row fallback below only when the detail store lacks that
    // replay, preventing N large inline logs from being retained together.

    let consumed = 0;
    /** @type {{date: Date|null, id: any}|null} */
    let cursor = null;
    while (consumed < limit) {
      if (opts.signal && opts.signal.aborted) return;
      const take = Math.min(pageSize, limit - consumed);
      /** @type {Record<string, any>} */
      let pageFilter = filter;
      if (cursor) {
        const before = cursor.date !== null
          ? { $or: [
            { date: { $lt: cursor.date } },
            { date: cursor.date, _id: { $lt: cursor.id } },
            ...lowerLegacyDateTypeBranches(cursor.date),
            { date: null },
          ] }
          : { date: null, _id: { $lt: cursor.id } };
        pageFilter = { $and: [filter, before] };
      }
      const fetched = await this.db.games
        .find(pageFilter, { projection })
        .sort({ date: -1, _id: -1 })
        .limit(take + 1)
        .toArray();
      if (opts.signal && opts.signal.aborted) return;
      const hasMore = fetched.length > take;
      const rows = fetched.slice(0, take);
      if (rows.length === 0) return;
      consumed += rows.length;
      const tail = rows[rows.length - 1];
      cursor = {
        // Preserve the raw BSON value. Old imports may carry an ISO string;
        // Mongo's comparison order is deterministic across BSON types, while
        // coercing a string to null would skip the rest of that cohort.
        date: tail.date === undefined ? null : tail.date,
        id: tail._id,
      };
      const metadataFilter = opts.metadataFilter;
      const viewed = detectorLabels ? rows.map(withDetectorLabels) : rows;
      const gated = typeof metadataFilter === "function"
        ? viewed.filter((g) => metadataFilter(g))
        : viewed;
      const detailFields = [...logFields];
      if (includeMacroBreakdown) detailFields.push("macroBreakdown");
      if (gated.length === 0) {
        yield { games: [], candidates: rows.length, hasMore };
      }
      for (let index = 0; index < gated.length; index += 1) {
        if (opts.signal && opts.signal.aborted) return;
        const g = gated[index];
        const gid = String(g.gameId || "");
        /** @type {Record<string, any>} */
        let blob = {};
        if (this.gameDetails && gid) {
          const one = await this.gameDetails.findMany(userId, [gid], {
            fields: detailFields,
            concurrency: 1,
            strict: opts.strictDetails === true,
            tolerateCorruptObjects: opts.tolerateCorruptDetails === true,
            signal: opts.signal,
          });
          blob = one.get(gid) || {};
        }
        if (opts.signal && opts.signal.aborted) return;
        // Pre-cutover games may carry the selected fields only on the slim
        // document. Fetch that fallback one row at a time and only when the
        // detail store did not provide every required field.
        const needsLegacy = detailFields.some((field) => (
          field === "macroBreakdown"
            ? !blob[field] || typeof blob[field] !== "object"
            : !Array.isArray(blob[field])
        ));
        /** @type {Record<string, any>} */
        let legacy = {};
        if (needsLegacy && gid) {
          /** @type {Record<string, number>} */
          const legacyProjection = { _id: 0 };
          for (const field of detailFields) legacyProjection[field] = 1;
          legacy = await this.db.games.findOne(
            { userId, gameId: gid },
            {
              projection: legacyProjection,
              ...(opts.signal ? { signal: opts.signal } : {}),
            },
          ) || {};
        }
        if (opts.signal && opts.signal.aborted) return;
        const buildLog = Array.isArray(blob.buildLog)
          ? blob.buildLog
          : Array.isArray(legacy.buildLog) ? legacy.buildLog : [];
        const oppBuildLog = Array.isArray(blob.oppBuildLog)
          ? blob.oppBuildLog
          : Array.isArray(legacy.oppBuildLog) ? legacy.oppBuildLog : [];
        const detailAvailableYou = Array.isArray(blob.buildLog)
          || Array.isArray(legacy.buildLog);
        const detailAvailableOpponent = Array.isArray(blob.oppBuildLog)
          || Array.isArray(legacy.oppBuildLog);
        /** @type {Record<string, any>} */
        const out = {
          gameId: gid,
          myBuild: g.myBuild || null,
          customBuildRevision: typeof g._customBuildRevision === "string"
            ? g._customBuildRevision
            : null,
          customBuildSlug: typeof g._customBuildSlug === "string"
            ? g._customBuildSlug
            : null,
          customOpponentStrategySlug:
            typeof g._customOpponentStrategySlug === "string"
              ? g._customOpponentStrategySlug
              : null,
          opponentBuildOrderWriteLease:
            g._opponentBuildOrderWriteLease
              && typeof g._opponentBuildOrderWriteLease === "object"
              ? {
                  id: String(g._opponentBuildOrderWriteLease.id || ""),
                  leaseUntil: g._opponentBuildOrderWriteLease.leaseUntil || null,
                }
              : null,
          myRace: g.myRace || null,
          oppRace: g.opponent ? g.opponent.race || null : null,
          opponent: g.opponent || null,
          durationSec: typeof g.durationSec === "number" ? g.durationSec : null,
          macroScore: typeof g.macroScore === "number" ? g.macroScore : null,
          apm: typeof g.apm === "number" ? g.apm : null,
          spq: typeof g.spq === "number" ? g.spq : null,
          buildLog,
          oppBuildLog,
          events: perspective === "opponent" ? []
            : eventsToStartTime(
              parseBuildLogWithProxies(buildLog, this.catalog, g.spatial, "my"),
              g,
            ),
          oppEvents: perspective === "you" ? []
            : eventsToStartTime(
              parseBuildLogWithProxies(oppBuildLog, this.catalog, g.spatial, "opp"),
              g,
            ),
          result: g.result || null,
          date: g.date || null,
          map: g.map || null,
          detailAvailableYou,
          detailAvailableOpponent,
        };
        out.detailAvailable = perspective === "both"
          ? detailAvailableYou && detailAvailableOpponent
          : perspective === "you" ? detailAvailableYou : detailAvailableOpponent;
        if (includeMacroBreakdown) {
          out.macroBreakdown = blob.macroBreakdown
            || legacy.macroBreakdown
            || null;
        }
        // Attribute the slim metadata page's candidate count exactly once;
        // callers can retain their existing progress math while each yielded
        // page owns at most one replay's raw logs and parsed event arrays.
        yield {
          games: [out],
          candidates: index === 0 ? rows.length : 0,
          hasMore: hasMore || index < gated.length - 1,
        };
      }
      if (!hasMore) return;
    }
  }
}

/**
 * Merge a caller's cohort push-down over the filter-bar match. Keys in
 * ``extraMatch`` win, except ``$and`` clauses, which are concatenated so a
 * push-down predicate can never drop the filter bar's own ``$and`` clauses
 * (patch era, ranked/custom, game size).
 * @param {Record<string, any>} baseMatch
 * @param {Record<string, any>} extraMatch
 * @returns {Record<string, any>}
 */
function mergeRulePreviewMatch(baseMatch, extraMatch) {
  /** @type {Record<string, any>} */
  const merged = { ...baseMatch, ...extraMatch, isResumedFromReplay: { $ne: true } };
  if (Array.isArray(baseMatch.$and) && Array.isArray(extraMatch.$and)) {
    merged.$and = [...baseMatch.$and, ...extraMatch.$and];
  }
  return merged;
}

/**
 * Apply the rule-preview ``view``: "agreeing" appends the build check-in
 * agreement clause of each ``agreeOn`` axis ("you" by default, "opponent",
 * or "both") to ``$and`` (beside the filter bar's region ``$or``). The
 * clauses are ``$or`` fragments, so they are never spread into one object.
 * @param {Record<string, any>} match
 * @param {unknown} view
 * @param {unknown} [agreeOn]
 * @returns {Record<string, any>}
 */
function rulePreviewViewMatch(match, view, agreeOn) {
  if (view !== "agreeing") return match;
  const clauses = agreeOn === "opponent"
    ? [OPP_AGREES_WITH_DETECTOR_MATCH]
    : agreeOn === "both"
      ? [AGREES_WITH_DETECTOR_MATCH, OPP_AGREES_WITH_DETECTOR_MATCH]
      : [AGREES_WITH_DETECTOR_MATCH];
  return {
    ...match,
    $and: [...(Array.isArray(match.$and) ? match.$and : []), ...clauses],
  };
}

/**
 * Mongo range predicates compare only within the cursor value's BSON type.
 * Historical imports may store ISO date strings (or numeric epochs), while
 * current rows use BSON Date. Descending scans therefore need explicit lower
 * BSON-type branches when crossing from Date -> string -> number -> null.
 * @param {unknown} value
 * @returns {Array<Record<string, any>>}
 */
function lowerLegacyDateTypeBranches(value) {
  if (value instanceof Date) {
    return [
      { date: { $type: "string" } },
      { date: { $type: ["double", "int", "long", "decimal"] } },
    ];
  }
  if (typeof value === "string") {
    return [{ date: { $type: ["double", "int", "long", "decimal"] } }];
  }
  return [];
}

/**
 * MacroBackfillService — coordinates a per-user "recompute macro for
 * games missing it" pass. The cloud doesn't own the .SC2Replay files
 * so the actual computation happens on the agent: this service
 * (a) finds the games that still need a breakdown, and (b) emits a
 * Socket.io request asking the user's agent to recompute and
 * re-upload them.
 */
class MacroBackfillService {
  /**
   * @param {{
   *   games: import('mongodb').Collection,
   *   macroJobs: import('mongodb').Collection,
   * }} db
   * @param {{ io?: import('socket.io').Server }} [opts]
   */
  constructor(db, opts = {}) {
    this.db = db;
    this.io = opts.io || null;
  }

  /**
   * @param {string} userId
   * @param {{ limit?: number, force?: boolean, reason?: string }} [opts]
   */
  async start(userId, opts = {}) {
    const force = !!opts.force;
    const limit = clampPositive(opts.limit, 0);
    /** @type {Record<string, any>} */
    const filter = { userId, ...LIVE_GAME_MATCH, isResumedFromReplay: { $ne: true } };
    // "Needs macro" is detected via the slim row's macroScore — score
    // and breakdown travel together, and post-v0.4.3 the breakdown
    // blob never sits on the slim row (it's $unset on every upsert),
    // so the old `macroBreakdown: {$exists: false}` filter matched
    // EVERY game and a non-force backfill recomputed the whole
    // history.
    if (!force) filter.macroScore = { $exists: false };
    const candidatesCursor = this.db.games
      .find(filter, { projection: { _id: 0, gameId: 1 } })
      .sort({ date: -1 });
    if (limit > 0) candidatesCursor.limit(limit);
    const gameIds = (await candidatesCursor.toArray()).map(
      /** @param {any} g */ (g) => g.gameId,
    );
    const job = {
      userId,
      kind: "macro",
      status: gameIds.length === 0 ? "done" : "pending",
      total: gameIds.length,
      done: 0,
      updated: 0,
      errors: 0,
      remaining: gameIds.slice(),
      startedAt: new Date(),
      finishedAt: gameIds.length === 0 ? new Date() : null,
      lastMessage: gameIds.length === 0 ? "no_games_need_recompute" : "",
    };
    stampVersion(job, COLLECTIONS.MACRO_JOBS);
    const res = await this.db.macroJobs.insertOne(job);
    const jobId = String(res.insertedId);
    if (gameIds.length > 0 && this.io) {
      this.io.to(`user:${userId}`).emit("macro:recompute_request", {
        jobId,
        gameIds,
      });
      // When the user explicitly forces a backfill (e.g. clicked
      // "Request resync" on a Map Intel surface to populate spatial
      // extracts), ALSO emit the dedicated full-resync event. The
      // per-game request only acts on the agent's path_by_game_id
      // index — which is empty on agent state files written before
      // v0.4 and so silently no-ops for users with older uploads.
      // The full-resync event drops the agent's uploaded cursor and
      // re-walks every watched replay folder, ensuring the next
      // sweep re-uploads with the latest extracts attached. Targeted
      // recomputes (force=false) still flow through the per-game
      // path so a single missing macroBreakdown doesn't trigger a
      // multi-thousand-replay walk.
      if (force) {
        this.io.to(`user:${userId}`).emit("resync:request", {
          jobId,
          reason:
            typeof opts.reason === "string" && opts.reason
              ? opts.reason
              : "macro_backfill_force",
        });
      }
    }
    return { jobId, total: gameIds.length, status: job.status };
  }

  /**
   * Mark progress reported by the agent (one game at a time).
   *
   * @param {string} userId
   * @param {string} jobId
   * @param {{ gameId: string, ok: boolean, message?: string }} payload
   */
  async reportProgress(userId, jobId, payload) {
    const { ObjectId } = require("mongodb");
    let _id;
    try {
      _id = new ObjectId(jobId);
    } catch (_e) {
      throw new Error("invalid_job_id");
    }
    /** @type {Record<string, any>} */
    const update = {
      $inc: { done: 1, ...(payload.ok ? { updated: 1 } : { errors: 1 }) },
      $pull: { remaining: payload.gameId },
      $set: {
        lastMessage:
          (payload.ok ? "ok " : "err ") + (payload.message || payload.gameId),
      },
    };
    const before = await this.db.macroJobs.findOne({ _id, userId });
    if (!before) throw new Error("job_not_found");
    const remainingAfter = (before.remaining || []).filter(
      /** @param {string} g */ (g) => g !== payload.gameId,
    );
    if (remainingAfter.length === 0) {
      update.$set.status = "done";
      update.$set.finishedAt = new Date();
    }
    await this.db.macroJobs.updateOne({ _id, userId }, update);
  }

  /**
   * @param {string} userId
   * @param {string} jobId
   */
  async status(userId, jobId) {
    const { ObjectId } = require("mongodb");
    let _id;
    try {
      _id = new ObjectId(jobId);
    } catch (_e) {
      return null;
    }
    return this.db.macroJobs.findOne(
      { _id, userId },
      { projection: { _id: 0, remaining: 0 } },
    );
  }

  /**
   * @param {string} userId
   */
  async latest(userId) {
    return this.db.macroJobs
      .find({ userId }, { projection: { _id: 0, remaining: 0 } })
      .sort({ startedAt: -1 })
      .limit(LIMITS.MACRO_JOB_HISTORY)
      .toArray();
  }

}

/**
 * Strip noisy lines (sprays, rewards, beacons) and parse each
 * `[m:ss] Name` line into a structured event. Mirrors
 * `parseBuildLogLines` from the legacy analyzer.js so the SPA's
 * BuildOrderTimeline component renders identical data.
 *
 * Returns events at their **recorded** time (the timestamp the agent
 * stored). Most surfaces use this as-is for rule evaluation and ML
 * training. Display surfaces that want construction-START times call
 * ``eventsToStartTime`` to remap ``time``/``time_display`` without
 * re-parsing — this keeps the rule evaluator semantics rock-stable
 * across the start-time UI rollout.
 *
 * @param {string[]} lines
 * @param {{ lookup: (name: string) => object | null } | null} [catalog]
 * @param {unknown} [proxyBuildings] Named/timed entries from the agent's
 *   canonical spatial.my_proxies or spatial.opp_proxies list, as resolved by
 *   ``proxyEvidence`` (which understands the stamp's version).
 * @param {boolean} [proxyClassificationKnown]
 * @param {unknown} [alignedSupply]
 */
function parseBuildLogLines(
  lines,
  catalog,
  proxyBuildings,
  proxyClassificationKnown = false,
  alignedSupply,
) {
  /** @type {Array<{supply?: number, supplyApprox?: boolean, time: number, time_display: string, name: string, display: string, race: string, category: string, tier: number, is_building: boolean, is_proxy?: boolean, comp: any}>} */
  const events = [];
  if (!Array.isArray(lines)) return events;
  const supplies = Array.isArray(alignedSupply) && alignedSupply.length === lines.length ? alignedSupply : [];
  for (const [index, line] of lines.entries()) {
    const m = BUILD_LOG_LINE_RE.exec(String(line || ""));
    if (!m) continue;
    const minutes = Number.parseInt(m[1], 10);
    const seconds = Number.parseInt(m[2], 10);
    const rawName = m[3].trim();
    if (BUILD_LOG_NOISE_RE.test(rawName)) continue;
    /** @type {any} */
    let entry = null;
    if (catalog && typeof catalog.lookup === "function") {
      try {
        entry = catalog.lookup(rawName);
      } catch (_e) {
        entry = null;
      }
    }
    // Buildings classification falls back to the local known-buildings
    // set when the catalog file isn't loaded or doesn't recognise the
    // name. Without this, the macro-breakdown Buildings roster reads
    // empty for cold-start requests and for any deployment where the
    // ``data/sc2_catalog.json`` file isn't on disk.
    const isBuilding = entry && entry.isBuilding != null
      ? !!entry.isBuilding
      : isKnownBuilding(rawName);
    // Upgrades fall back to the same catalog-independent path so the
    // macro-breakdown Upgrades chip row, the BuildOrderTimeline upgrade
    // tier, the "Save as new build order" flow, and the custom-build
    // editor all see ``category: "upgrade"`` on every research event —
    // even when the catalog JSON is absent. Without this, every upgrade
    // event got tagged ``category: "unknown"`` and the downstream
    // ``ev.category === "upgrade"`` filters silently dropped them.
    const isUpgradeFallback = !isBuilding && isKnownUpgrade(rawName);
    const category = entry
      ? entry.category
      : (isBuilding ? "building" : (isUpgradeFallback ? "upgrade" : "unknown"));
    const supply = supplies[index];
    events.push({
      ...(typeof supply === "number" && Number.isFinite(supply) && supply >= 0 && supply <= 2000 ? { supply, supplyApprox: false } : {}),
      time: minutes * 60 + seconds,
      time_display: `${minutes}:${String(seconds).padStart(2, "0")}`,
      name: rawName,
      display: entry
        ? entry.display
        : (isUpgradeFallback ? knownUpgradeDisplayName(rawName) : rawName),
      race: entry ? entry.race : "Neutral",
      category,
      tier: entry ? entry.tier : 0,
      is_building: isBuilding,
      comp: entry ? entry.comp || null : null,
    });
  }
  events.sort((a, b) => a.time - b.time);
  return annotateProxyBuildings(
    events,
    proxyBuildings,
    proxyClassificationKnown,
  );
}

/** @param {string[]} lines @param {Parameters<typeof parseBuildLogLines>[1]} catalog */
function recordedBuildCounts(lines, catalog) {
  const counts = new Map();
  for (const event of parseBuildLogLines(lines, catalog)) {
    if (event.is_building || ["upgrade", "unknown"].includes(event.category)) continue;
    if (counts.size < 128 || counts.has(event.name)) counts.set(event.name, (counts.get(event.name) || 0) + 1);
  }
  return Object.fromEntries(counts);
}

/**
 * Correlate canonical proxy classifications onto parsed build-order events.
 * Proxy rows carry structure name + lifecycle time; one-to-one matching keeps
 * a single forward Barracks from marking every Barracks in the replay. Older
 * spatial rows without either field remain unclassified instead of guessed.
 *
 * A row ``proxyEvidence`` marked ``ambiguous`` (a town hall, gas or crawler
 * a version-1 stamp listed, on a side whose main is not stored) leaves its
 * event without ``is_proxy``; the rule evaluator treats a proxy rule that
 * needs that event as unavailable.
 *
 * @param {ReadonlyArray<any>} events
 * @param {unknown} proxyBuildings
 * @param {boolean} [proxyClassificationKnown]
 * @returns {Array<any>}
 */
function annotateProxyBuildings(
  events,
  proxyBuildings,
  proxyClassificationKnown = false,
) {
  if (!Array.isArray(events) || events.length === 0) return [];
  // The agent's stamp is the sole proof that this side was classified with
  // the owner-main distance test. Pre-0.16 spatial rows can already contain
  // names/times, but were generated with a different heuristic and must
  // remain unknown (especially for negative/count-zero rules).
  if (proxyClassificationKnown !== true) return [...events];
  if (proxyBuildings != null && !Array.isArray(proxyBuildings)) {
    return [...events];
  }
  const rawCandidates = Array.isArray(proxyBuildings) ? proxyBuildings : [];
  const candidates = /** @type {Array<{name:string,time:number,x:number,y:number,ambiguous:boolean}>} */ (rawCandidates
    .map((row) => {
      if (!row || typeof row !== "object") return null;
      const name = typeof row.name === "string" ? row.name.trim() : "";
      const time = row.time ?? row.born ?? row.born_t ?? row.t;
      const x = row.x;
      const y = row.y;
      if (
        !name || typeof time !== "number" || !Number.isFinite(time)
        || typeof x !== "number" || !Number.isFinite(x)
        || typeof y !== "number" || !Number.isFinite(y)
      ) return null;
      return { name, time, x, y, ambiguous: row.ambiguous === true };
    })
    .filter(Boolean));
  // A stamped side is only complete when every positive proxy row survived
  // sanitization and correlates to the exact build-log source. Otherwise we
  // cannot safely label all unmatched structures "home", so fail closed.
  if (candidates.length !== rawCandidates.length) return [...events];

  const matchedEvents = new Set();
  const ambiguousEvents = new Set();
  const matchedCandidates = new Set();
  const candidatesByName = new Map();
  candidates.forEach((candidate, candidateIndex) => {
    const group = candidatesByName.get(candidate.name) || [];
    group.push({ ...candidate, candidateIndex });
    candidatesByName.set(candidate.name, group);
  });
  for (const [name, candidateGroup] of candidatesByName) {
    /** @type {Array<{time:number,eventIndex:number}>} */
    const eventGroup = [];
    events.forEach((event, eventIndex) => {
      const time = Number(event?.time);
      if (
        event?.is_building
        && event.name === name
        && Number.isFinite(time)
      ) {
        eventGroup.push({ time, eventIndex });
      }
    });
    for (const pair of optimalProxyPairs(eventGroup, candidateGroup)) {
      matchedEvents.add(pair.eventIndex);
      matchedCandidates.add(pair.candidateIndex);
      if (candidates[pair.candidateIndex].ambiguous) {
        ambiguousEvents.add(pair.eventIndex);
      }
    }
  }

  if (matchedCandidates.size !== candidates.length) return [...events];
  const classifiedEvents = events.map((event) => ({
    ...event,
    proxy_classification_known: true,
    ...(event?.is_building ? { is_proxy: false } : {}),
  }));
  return classifiedEvents.map((event, index) => {
    if (ambiguousEvents.has(index)) {
      const undecided = { ...event };
      delete undecided.is_proxy;
      return undecided;
    }
    return matchedEvents.has(index) ? { ...event, is_proxy: true } : event;
  });
}

/**
 * ``parseBuildLogLines`` for one side of a stored game, with that side's
 * proxy evidence resolved from the game's ``spatial`` block.
 *
 * Example: parseBuildLogWithProxies(g.buildLog, catalog, g.spatial, "my")
 *
 * @param {string[]} lines
 * @param {{ lookup: (name: string) => object | null } | null | undefined} catalog
 * @param {Record<string, any> | null | undefined} spatial
 * @param {"my" | "opp"} side
 */
function parseBuildLogWithProxies(lines, catalog, spatial, side) {
  const evidence = proxyEvidence(spatial, side);
  return parseBuildLogLines(lines, catalog, evidence.rows, evidence.known);
}

/**
 * Maximum-cardinality, minimum-total-delta assignment for one structure name.
 *
 * Both timelines are one-dimensional and sorted by time, so an optimal
 * assignment is non-crossing. Dynamic programming therefore avoids the
 * greedy edge case where two adjacent candidates compete for one event even
 * though a complete valid assignment exists. Only the direction matrix is
 * retained (one byte/cell); score rows are reused to keep reclassification
 * memory bounded.
 *
 * @param {Array<{time:number,eventIndex:number}>} rawEvents
 * @param {Array<{time:number,candidateIndex:number}>} rawCandidates
 * @returns {Array<{eventIndex:number,candidateIndex:number}>}
 */
function optimalProxyPairs(rawEvents, rawCandidates) {
  if (!rawEvents.length || !rawCandidates.length) return [];
  const eventRows = [...rawEvents].sort((a, b) => (
    a.time - b.time || a.eventIndex - b.eventIndex
  ));
  const candidateRows = [...rawCandidates].sort((a, b) => (
    a.time - b.time || a.candidateIndex - b.candidateIndex
  ));
  const n = eventRows.length;
  const m = candidateRows.length;
  const width = m + 1;
  const directions = new Uint8Array((n + 1) * width);
  for (let j = 1; j <= m; j += 1) directions[j] = 2;

  let previousCounts = new Uint16Array(width);
  let previousCosts = new Float64Array(width);
  for (let i = 1; i <= n; i += 1) {
    const counts = new Uint16Array(width);
    const costs = new Float64Array(width);
    directions[i * width] = 1;
    for (let j = 1; j <= m; j += 1) {
      let bestCount = previousCounts[j];
      let bestCost = previousCosts[j];
      let direction = 1;
      const leftCount = counts[j - 1];
      const leftCost = costs[j - 1];
      if (
        leftCount > bestCount
        || (leftCount === bestCount && leftCost < bestCost)
      ) {
        bestCount = leftCount;
        bestCost = leftCost;
        direction = 2;
      }
      const delta = Math.abs(
        eventRows[i - 1].time - candidateRows[j - 1].time,
      );
      if (delta <= PROXY_EVENT_TIME_TOLERANCE_SEC) {
        const matchCount = previousCounts[j - 1] + 1;
        const matchCost = previousCosts[j - 1] + delta;
        if (
          matchCount > bestCount
          || (
            matchCount === bestCount
            && matchCost <= bestCost + Number.EPSILON
          )
        ) {
          bestCount = matchCount;
          bestCost = matchCost;
          direction = 3;
        }
      }
      counts[j] = bestCount;
      costs[j] = bestCost;
      directions[i * width + j] = direction;
    }
    previousCounts = counts;
    previousCosts = costs;
  }

  const pairs = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const direction = directions[i * width + j];
    if (direction === 3) {
      pairs.push({
        eventIndex: eventRows[i - 1].eventIndex,
        candidateIndex: candidateRows[j - 1].candidateIndex,
      });
      i -= 1;
      j -= 1;
    } else if (direction === 2) {
      j -= 1;
    } else {
      i -= 1;
    }
  }
  return pairs.reverse();
}

/**
 * Map a list of parsed events into construction-start time. Re-uses
 * the same ``buildDurations`` lookup ``firstOccurrenceSeconds`` does,
 * so display surfaces (build-order timeline, dossier preview) stay
 * consistent without duplicating the offset table.
 *
 * For finish-time events (upgrades, units, structure morphs) the
 * recorded ``time`` IS the completion timestamp, so it's preserved on
 * the output as ``complete_time``. The macro-breakdown roster
 * (``countUpgradesAt`` in compositionAt.ts) needs this to only show an
 * upgrade once its research has actually completed — using the rewound
 * start time made every upgrade pop into the chip row at the moment
 * the player clicked Research, well before the buff actually applied.
 *
 * ``game`` (the stored row, or anything carrying its ``gameVersion`` /
 * ``gameBuild`` / ``date``) picks the balance: an 8-worker patch 5.0.16
 * game rewinds by that patch's durations, every other game — and a
 * call without one — by the 12-worker game's (see buildDurations).
 *
 * Pure: input is unchanged, output is a fresh array sorted by the
 * adjusted time.
 *
 * @param {Array<ReturnType<typeof parseBuildLogLines>[number]>} events
 * @param {import("./buildDurations").EraGame | null} [game]
 */
function eventsToStartTime(events, game) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const out = events.map((ev) => {
    const hints = {
      isBuilding: !!ev.is_building,
      category: ev.category,
      game,
    };
    const startSec = Math.round(toStartSeconds(ev.name, ev.time, hints));
    const m = Math.floor(startSec / 60);
    const s = startSec - m * 60;
    const completeTime = isFinishTimeEvent(ev.name, hints) ? ev.time : undefined;
    const { supply, supplyApprox, ...step } = ev;
    return {
      ...step,
      ...(startSec === ev.time && supply !== undefined ? { supply, supplyApprox } : {}),
      time: startSec,
      time_display: `${m}:${String(s).padStart(2, "0")}`,
      ...(completeTime != null ? { complete_time: completeTime } : {}),
    };
  });
  out.sort((a, b) => a.time - b.time);
  return out;
}

/**
 * @param {unknown} raw
 * @param {number} fallback
 */
function clampPositive(raw, fallback) {
  const n = typeof raw === "number" ? raw : Number.parseInt(String(raw || ""), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

/**
 * Reason code for the build-order UI's empty state. Lets the frontend
 * distinguish "agent never uploaded this side's build log" from
 * "uploaded but parsed to zero events" so the help text in each empty
 * card can be specific instead of the same generic "no build" line.
 *
 * @param {boolean} hadLog
 * @param {number} eventCount
 * @returns {"ok" | "empty" | "not_extracted"}
 */
function diagBuildStatus(hadLog, eventCount) {
  if (eventCount > 0) return "ok";
  if (hadLog) return "empty";
  return "not_extracted";
}

module.exports = {
  PerGameComputeService,
  MacroBackfillService,
  parseBuildLogLines,
  parseBuildLogWithProxies,
  annotateProxyBuildings,
  eventsToStartTime,
  // Exported so other services (dnaTimings) consume the same
  // derivation logic instead of each rolling their own filter.
  deriveEarlyBuildLog,
  readEarlyBuildLog,
  readOppEarlyBuildLog,
  // Exported for tests + cross-service reuse — the macro/build flow
  // wants the same fallback classification regardless of catalog state.
  isKnownBuilding,
  KNOWN_BUILDING_NAMES,
  EARLY_BUILD_LOG_CUTOFF_SEC,
};
