"use strict";

/**
 * GameDetailsService — owns the per-game heavy-field blob.
 *
 * Why split the collection
 * ------------------------
 * Pre-v0.4.3, every ``games`` row carried four large arrays inline:
 *
 *   - ``buildLog`` / ``oppBuildLog``        ~10 kB each
 *   - ``macroBreakdown.stats_events`` /
 *     ``macroBreakdown.opp_stats_events``   ~6 kB each (after the
 *                                            v0.4.3 30 s downsample)
 *   - ``apmCurve``                          ~2 kB
 *
 * The Recent Games table, aggregation $facets, BuildsService stats
 * pipelines, and OpponentsService profile loader all read from
 * ``games`` but only need slim metadata (gameId, date, result, race,
 * map, durationSec, macroScore, apm, spq, opponent block). Yet
 * Mongo's working-set behaviour means a list scan of N games has to
 * pull each full document into RAM to pluck out the projection. At
 * 30 k+ games that's an extra ~1 GB of disk I/O per cold list query
 * for fields the route doesn't return.
 *
 * Service pattern
 * ---------------
 * ``GameDetailsService`` is the public API every reader and writer
 * touches. Internally it delegates blob I/O to a backend implementing
 * the contract from ``services/gameDetailsStore.js``:
 *
 *   - ``MongoDetailsStore``  — default, queryable, in-database.
 *   - ``R2DetailsStore``     — Cloudflare R2 / AWS S3 / Backblaze B2.
 *                              ~50× cheaper per GB; right choice
 *                              past ~1M games. Selected via
 *                              ``GAME_DETAILS_STORE=r2`` env var.
 *
 * Spatial extracts deliberately stay inline on ``games`` and are
 * NOT routed through this service — they're small (~5 kB) and the
 * heatmap aggregations in ``services/spatial.js`` require Mongo-side
 * filtering on ``spatial.*`` fields that R2 can't serve.
 */

/**
 * Field names that belong on the detail blob, NOT on the slim
 * ``games`` row. Single source of truth — the ingest path, the read
 * path, and the migration scripts all import this.
 */
const HEAVY_FIELDS = Object.freeze([
  "buildLog",
  "buildLogFull",
  "buildLogSupply",
  "oppBuildLog",
  "macroBreakdown",
  "apmCurve",
  "mapPlayback",
  "playerBuildOrders",
]);

class GameDetailsService {
  /**
   * @param {{
   *   kind?: string,
   *   write: (userId: string, gameId: string, date: Date, blob: object, opts?: {signal?: AbortSignal, assertLease?: () => Promise<void>}) => Promise<void>,
   *   read: (userId: string, gameId: string) => Promise<object | null>,
   *   readMany: (userId: string, gameIds: string[], opts?: object) => Promise<Map<string, object>>,
   *   delete: (userId: string, gameId: string) => Promise<void>,
   *   deleteAllForUser: (userId: string) => Promise<void>,
   *   bulkReadCapacitySnapshot?: () => {active: number, queued: number, maxActive: number, maxWaiters: number},
   * }} store  Backend that satisfies the gameDetailsStore contract.
   * @param {{deletedGameIds?:(userId:string,gameIds:string[])=>Promise<Set<string>>}} [opts]
   */
  constructor(store, opts = {}) {
    if (!store) throw new Error("GameDetailsService: store required");
    this.store = store;
    this.deletedGameIds = opts.deletedGameIds;
    /** @type {((userId:string,gameId:string)=>void)|null} */
    this.onBuildLogsChanged = null;
  }

  /**
   * Persist the heavy blob for one game. Called by the games ingest
   * path after the slim row is upserted, plus by the per-game
   * recompute writers (writeMacroBreakdown / writeApmCurve /
   * writeOpponentBuildOrder).
   *
   * Detail-write failures are best-effort: a missing blob degrades
   * the per-game inspector to its empty state but never breaks the
   * list views. Callers may wrap this in their own try/catch when
   * they want to log; this method itself doesn't suppress, so a
   * test harness can assert the failure path explicitly.
   *
   * @param {string} userId
   * @param {string} gameId
   * @param {Date} date  duplicated onto the detail row so GDPR
   *                     date-range deletes can match without a join.
   * @param {Record<string, any>} fields  pre-validated heavy fields;
   *                                     any extras are passed through.
   * @param {{signal?: AbortSignal, assertLease?: () => Promise<void>}} [opts]
   */
  async upsert(userId, gameId, date, fields, opts = {}) {
    if (!userId) throw new Error("userId required");
    if (!gameId) throw new Error("gameId required");
    const isDeleted = async () => this.deletedGameIds && (await this.deletedGameIds(userId, [gameId])).has(gameId);
    if (await isDeleted()) throw require("../util/deletedGames").gameDeletedError();
    /** @type {Record<string, any>} */
    const blob = {};
    let any = false;
    for (const k of HEAVY_FIELDS) {
      if (fields[k] !== undefined) {
        blob[k] = fields[k];
        any = true;
      }
    }
    // A fresh multiplayer roster and its two primary logs are one parse.
    // Do not inherit old combined logs if a new parse had no steps.
    if (blob.playerBuildOrders !== undefined) {
      blob.buildLog ??= [];
      blob.oppBuildLog ??= [];
    }
    if (!any) {
      // Nothing heavy to persist (legacy v0.3.x agent, or AI game).
      // Skip the write so we don't store an empty blob.
      return;
    }
    try {
      await this.store.write(userId, gameId, date, blob, opts);
    } finally {
      // A backend can commit before its acknowledgement/metadata write fails.
      // Retire cached log evidence after every attempted log write; observers
      // are advisory and must never replace the write's result or error.
      if (blob.buildLog !== undefined || blob.oppBuildLog !== undefined) {
        try { void Promise.resolve(this.onBuildLogsChanged?.(userId, gameId)).catch(() => {}); }
        catch { /* Preserve the store outcome when an observer fails. */ }
      }
    }
    if (await isDeleted()) {
      await this.store.delete(userId, gameId);
      throw require("../util/deletedGames").gameDeletedError();
    }
  }

  /**
   * Fetch the blob for one game. Returns ``null`` when no detail
   * row exists.
   *
   * @param {string} userId
   * @param {string} gameId
   * @param {{fields?: string[], signal?: AbortSignal}} [opts]
   * @returns {Promise<Record<string, any> | null>}
   */
  async findOne(userId, gameId, opts = {}) {
    if (this.deletedGameIds && (await this.deletedGameIds(userId, [gameId])).has(gameId)) return null;
    // Always use the bulk-reader's process-wide admission gate, even for a
    // single unprojected legacy caller. This prevents several panels/tabs from
    // bypassing the R2 concurrency and waiter limits through `store.read()`.
    const one = await this.store.readMany(userId, [gameId], {
      fields: Array.isArray(opts.fields) && opts.fields.length > 0
        ? opts.fields
        : undefined,
      concurrency: 1,
      // A single replay inspector must distinguish a missing object from a
      // failed read. Bulk scans may skip failed objects; foreground reads
      // must propagate them so the UI can offer a retry instead of claiming
      // that the agent never uploaded these details.
      strict: true,
      signal: opts.signal,
    });
    return one.get(gameId) || null;
  }

  /**
   * Bulk fetch — used by the opponent profile loader, ML training
   * NDJSON writer, and customBuilds preview cursor. Returns a Map
   * keyed by gameId so callers can merge with their slim games array
   * in O(N).
   *
   * @param {string} userId
   * @param {string[]} gameIds
   * @param {{ fields?: string[], concurrency?: number, strict?: boolean, tolerateCorruptObjects?: boolean, signal?: AbortSignal }} [opts]
   * @returns {Promise<Map<string, Record<string, any>>>}
   */
  async findMany(userId, gameIds, opts = {}) {
    const deleted = this.deletedGameIds ? await this.deletedGameIds(userId, gameIds) : new Set();
    return this.store.readMany(userId, gameIds.filter(id => !deleted.has(id)), opts);
  }

  /**
   * Identifier-free occupancy for the optional external-store read lane.
   * Mongo-backed installs do not need admission and therefore report zeros.
   */
  bulkReadCapacitySnapshot() {
    if (typeof this.store.bulkReadCapacitySnapshot === "function") {
      return this.store.bulkReadCapacitySnapshot();
    }
    return { active: 0, queued: 0, maxActive: 0, maxWaiters: 0 };
  }

  /**
   * @param {string} userId
   * @param {string} gameId
   */
  async delete(userId, gameId) {
    await this.store.delete(userId, gameId);
  }

  /**
   * Bulk delete every detail row for a user. Used by GDPR
   * delete-account.
   *
   * @param {string} userId
   */
  async deleteAllForUser(userId) {
    await this.store.deleteAllForUser(userId);
  }
}

module.exports = { GameDetailsService, HEAVY_FIELDS };
