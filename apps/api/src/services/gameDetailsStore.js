"use strict";

/**
 * Pluggable storage backends for the per-game heavy-field blob
 * (``buildLog`` / ``buildLogFull`` / ``buildLogSupply`` / ``oppBuildLog`` /
 * ``macroBreakdown`` / ``apmCurve`` / ``mapPlayback`` / ``playerBuildOrders``).
 *
 * The ``GameDetailsService`` (services/gameDetails.js) is the public
 * API every reader / writer talks to. Internally it delegates blob I/O
 * to one of the backends defined here:
 *
 *   - ``MongoDetailsStore``  — stores the blob inline on the
 *                              ``game_details`` Mongo collection.
 *                              Default; queryable; counts against the
 *                              Atlas storage cap.
 *   - ``R2DetailsStore``     — stores the blob as a single
 *                              gzip-compressed JSON object in
 *                              S3-compatible object storage
 *                              (Cloudflare R2 / AWS S3 /
 *                              Backblaze B2). ~50× cheaper per GB
 *                              than Atlas dedicated tiers; right
 *                              choice past ~1M games.
 *
 * Backend choice is a runtime config decision, not a code change.
 * See ``config/loader.js`` for ``GAME_DETAILS_STORE`` env var.
 *
 * Public contract every store implements:
 *
 *   async write(userId, gameId, date, blob)   // upsert
 *   async read(userId, gameId)                // returns blob | null
 *   async readMany(userId, gameIds)           // returns Map<gameId, blob>
 *   async delete(userId, gameId)
 *   async deleteAllForUser(userId)
 *
 * ``blob`` is always the JSON-serialisable subset of the heavy
 * fields. Stores are responsible for any compression / serialisation;
 * callers never touch raw bytes.
 */

const zlib = require("zlib");
const { isDeepStrictEqual, promisify } = require("util");

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
// One decoded object transiently exists as compressed bytes, gunzip output,
// a UTF-8 string, and a parsed object. Two lanes preserve useful foreground
// parallelism without letting four worst-case 6 MiB objects consume most of
// the ~259 MiB V8 heap available on the production Starter instance.
const R2_BULK_READ_MAX_ACTIVE = 2;
const R2_BULK_READ_MAX_WAITERS = 32;
// The HTTP replay body is capped at 5 MiB. Leave modest serialization
// headroom while preventing partial recompute merges or legacy objects from
// becoming an unbounded gzip/JSON allocation inside a 256 MiB V8 heap.
const R2_DETAILS_MAX_JSON_BYTES = 6 * 1024 * 1024;
const R2_DETAILS_MAX_COMPRESSED_BYTES = 7 * 1024 * 1024;
const R2_READ_CACHE_TTL_MS = 60_000;
const R2_READ_CACHE_MAX_ENTRIES = 96;
const R2_READ_CACHE_MAX_BYTES = 4 * 1024 * 1024;
const R2_READ_CACHE_MAX_OBJECT_BYTES = 256 * 1024;

const { COLLECTIONS } = require("../config/constants");
const { stampVersion } = require("../db/schemaVersioning");
const { HEAVY_FIELDS } = require("./gameDetails");
const { preserveRecordedPlayback, mongoPlaybackReplacement } = require("./playbackPreservation");
const { detailSummaryUpdate } = require("./trendsExplorerDetail");

const UNSET_HEAVY_FIELDS = Object.freeze(
  Object.fromEntries(HEAVY_FIELDS.map((field) => [field, ""])),
);
const R2_WRITE_MAX_ATTEMPTS = 5;

/**
 * Backend identifier strings. Public for tests and the config
 * loader so the env var is validated against the same set.
 */
const STORE_KINDS = Object.freeze({
  MONGO: "mongo",
  R2: "r2",
});

/**
 * Mongo-backed implementation. Persists the blob inline on the
 * ``game_details`` collection alongside the (userId, gameId, date)
 * key columns. Same schema the v0.4.3 dual-write already uses, just
 * formalised through the store interface so we can swap to R2.
 */
class MongoDetailsStore {
  /**
   * @param {{ gameDetails: import('mongodb').Collection }} db
   */
  constructor(db) {
    if (!db || !db.gameDetails) {
      throw new Error("MongoDetailsStore: db.gameDetails required");
    }
    this.db = db;
    this.kind = STORE_KINDS.MONGO;
  }

  /**
   * Upsert the blob for one game. Caller has already validated the
   * shape; we trust the inputs.
   *
   * @param {string} userId
   * @param {string} gameId
   * @param {Date} date
   * @param {Record<string, any>} blob
   * @param {{signal?: AbortSignal, assertLease?: () => Promise<void>}} [opts]
   */
  async write(userId, gameId, date, blob, opts = {}) {
    if (opts.signal && opts.signal.aborted) throw detailsAbortError();
    if (opts.assertLease) await opts.assertLease();
    /** @type {Record<string, any>} */
    const set = { userId, gameId, date, ...blob, ...detailSummaryUpdate(blob) };
    stampVersion(set, COLLECTIONS.GAME_DETAILS);
    // A legacy opponent-log upload can combine every other player. Never
    // pair it with the distinct player identities from an earlier parse.
    const clearRoster = blob.oppBuildLog !== undefined && blob.playerBuildOrders === undefined;
    // A full sync can carry tracker playback even after another computer
    // uploaded a complete recording. Evaluate preservation atomically inside
    // Mongo, while still accepting updated stats/build logs in this write.
    const update = blob.mapPlayback === undefined
      ? {
        $setOnInsert: { createdAt: new Date() },
        $set: set,
        ...(clearRoster ? { $unset: { playerBuildOrders: "" } } : {}),
      }
      : [{ $set: {
        ...Object.fromEntries(Object.entries(set).map(([key, value]) => [key, { $literal: value }])),
        createdAt: { $ifNull: ["$createdAt", { $literal: new Date() }] },
        mapPlayback: mongoPlaybackReplacement(blob.mapPlayback),
        ...(clearRoster ? { playerBuildOrders: "$$REMOVE" } : {}),
      } }];
    await this.db.gameDetails.updateOne(
      { userId, gameId },
      update,
      { upsert: true, ...(opts.signal ? { signal: opts.signal } : {}) },
    );
  }

  /**
   * Fetch one game's blob. Returns ``null`` when no detail row
   * exists (legacy v0.3.x ingest, or write failed earlier).
   *
   * @param {string} userId
   * @param {string} gameId
   * @returns {Promise<Record<string, any> | null>}
   */
  async read(userId, gameId) {
    const doc = await this.db.gameDetails.findOne(
      { userId, gameId },
      // Trim the bookkeeping fields — callers want only the heavy
      // payload, not _id/userId/gameId/date/createdAt/_schemaVersion.
      {
        projection: {
          _id: 0,
          userId: 0,
          gameId: 0,
          date: 0,
          createdAt: 0,
          _schemaVersion: 0,
          trendsExplorerDetail: 0,
          trendsExplorerRevision: 0,
          opponentListDetail: 0,
        },
      },
    );
    if (!doc) return null;
    return doc;
  }

  /**
   * Fetch blobs for many gameIds in a single round-trip. Returns a
   * Map keyed by gameId so callers can zip with their slim games
   * array in one pass.
   *
   * @param {string} userId
   * @param {string[]} gameIds
   * @param {{ fields?: string[], concurrency?: number, strict?: boolean, tolerateCorruptObjects?: boolean, signal?: AbortSignal }} [opts]
   * @returns {Promise<Map<string, Record<string, any>>>}
   */
  async readMany(userId, gameIds, opts = {}) {
    if (!Array.isArray(gameIds) || gameIds.length === 0) return new Map();
    if (opts.signal && opts.signal.aborted) throw detailsAbortError();
    const fields = normaliseReadFields(opts.fields);
    const projection = fields
      ? Object.fromEntries([["_id", 0], ["gameId", 1], ...fields.map((f) => [f, 1])])
      : { _id: 0, userId: 0, date: 0, createdAt: 0, _schemaVersion: 0, trendsExplorerDetail: 0, trendsExplorerRevision: 0, opponentListDetail: 0 };
    const cursor = this.db.gameDetails.find(
      { userId, gameId: { $in: gameIds } },
      { projection, signal: opts.signal },
    );
    const out = new Map();
    try {
      for await (const doc of cursor) {
        if (opts.signal && opts.signal.aborted) throw detailsAbortError();
        if (!doc || !doc.gameId) continue;
        const { gameId, ...rest } = doc;
        if (
          opts.tolerateCorruptObjects === true
          && hasCorruptProjectedFields(rest, fields)
        ) {
          continue;
        }
        out.set(gameId, rest);
      }
    } finally { await cursor.close(); }
    if (opts.signal && opts.signal.aborted) throw detailsAbortError();
    return out;
  }

  /**
   * @param {string} userId
   * @param {string} gameId
   */
  async delete(userId, gameId) {
    await this.db.gameDetails.deleteOne({ userId, gameId });
  }

  /**
   * @param {string} userId
   */
  async deleteAllForUser(userId) {
    await this.db.gameDetails.deleteMany({ userId });
  }
}

/**
 * R2 / S3-backed implementation. Persists the blob as a single
 * gzip-compressed JSON object at ``${prefix}/${userId}/${gameId}.json.gz``.
 *
 * Why one object per game (and not per-field) — the heavy
 * fields are always read together (per-game inspector pulls all of
 * them), so atomic write + atomic read is the natural unit. Per-field
 * objects would 4× the request count without changing what's
 * transferred.
 *
 * Why gzip — build logs are extremely repetitive ("[m:ss] Zergling"
 * 500× per game compresses to a couple of references). Measured ~6×
 * compression on real payloads, dropping per-game R2 footprint from
 * ~30 kB to ~5 kB.
 *
 * The MongoDB ``game_details`` collection is still kept in sync with
 * (userId, gameId, date) tuples even when R2 is the blob store —
 * the slim row is what GDPR delete and the spatial filter pipelines
 * reach for. Only the configured heavy fields are externalised.
 */
class R2DetailsStore {
  /**
   * @param {{
   *   client: import('@aws-sdk/client-s3').S3Client,
   *   bucket: string,
   *   prefix?: string,
   *   gameDetailsCollection: import('mongodb').Collection,
   * }} opts
   */
  constructor(opts) {
    if (!opts || !opts.client || !opts.bucket) {
      throw new Error("R2DetailsStore: client + bucket required");
    }
    if (!opts.gameDetailsCollection) {
      throw new Error(
        "R2DetailsStore: gameDetailsCollection required for slim metadata",
      );
    }
    // Lazy require so installs that don't use R2 don't pay the
    // @aws-sdk/client-s3 import cost at boot.
    const sdk = require("@aws-sdk/client-s3");
    this._sdk = sdk;
    this.client = opts.client;
    this.bucket = opts.bucket;
    this.prefix = (opts.prefix || "game-details").replace(/^\/+|\/+$/g, "");
    this.gameDetailsCollection = opts.gameDetailsCollection;
    this.kind = STORE_KINDS.R2;
    /** @type {Map<string, {etag: string, json: string, bytes: number, expires: number}>} */
    this._readCache = new Map();
    this._readCacheBytes = 0;
    this._conditionalReads = true;
    this._bulkReadActive = 0;
    /** @type {Array<{
     *   signal?: AbortSignal,
     *   resolve: () => void,
     *   reject: (err: Error) => void,
     *   onAbort: () => void,
     * }>} */
    this._bulkReadWaiters = [];
  }

  /**
   * Process-wide-for-this-store admission for bulk object reads. Every
   * readMany caller shares it, so simultaneous previews, reclassification,
   * stats, and foreground single-game requests cannot each decompress their
   * own full concurrency window.
   * @param {AbortSignal} [signal]
   * @returns {Promise<() => void>}
   */
  async _acquireBulkReadSlot(signal) {
    if (signal && signal.aborted) throw detailsAbortError();
    if (this._bulkReadActive < R2_BULK_READ_MAX_ACTIVE) {
      this._bulkReadActive += 1;
      return () => this._releaseBulkReadSlot();
    }
    if (this._bulkReadWaiters.length >= R2_BULK_READ_MAX_WAITERS) {
      const err = /** @type {any} */ (
        new Error("game detail reads are temporarily busy")
      );
      err.code = "game_details_busy";
      err.status = 503;
      err.retryAfterMs = 1000;
      throw err;
    }
    // A release hands its existing slot directly to this waiter. Do not
    // increment after waking: a new caller could otherwise claim the briefly
    // decremented slot first and push active work above the global limit.
    await new Promise(
      /**
       * @param {(value: any) => void} resolve
       * @param {(err: Error) => void} reject
       */
      (resolve, reject) => {
      /** @type {any} */
      const waiter = {
        signal,
        resolve: () => {
          if (signal) signal.removeEventListener("abort", waiter.onAbort);
          resolve(undefined);
        },
        reject,
        onAbort: () => {
          const index = this._bulkReadWaiters.indexOf(waiter);
          if (index >= 0) this._bulkReadWaiters.splice(index, 1);
          if (signal) signal.removeEventListener("abort", waiter.onAbort);
          reject(detailsAbortError());
        },
      };
      this._bulkReadWaiters.push(waiter);
      if (signal) signal.addEventListener("abort", waiter.onAbort, { once: true });
      if (signal && signal.aborted) waiter.onAbort();
      },
    );
    return () => this._releaseBulkReadSlot();
  }

  _releaseBulkReadSlot() {
    while (this._bulkReadWaiters.length > 0) {
      const next = this._bulkReadWaiters.shift();
      if (!next) continue;
      if (next.signal && next.signal.aborted) {
        next.onAbort();
        continue;
      }
      next.resolve();
      return;
    }
    this._bulkReadActive = Math.max(0, this._bulkReadActive - 1);
  }

  /**
   * Identifier-free occupancy for the process-wide R2 bulk-read lane.
   * @returns {{
   *   active: number,
   *   queued: number,
   *   maxActive: number,
   *   maxWaiters: number,
   * }}
   */
  bulkReadCapacitySnapshot() {
    return {
      active: this._bulkReadActive,
      queued: this._bulkReadWaiters.length,
      maxActive: R2_BULK_READ_MAX_ACTIVE,
      maxWaiters: R2_BULK_READ_MAX_WAITERS,
    };
  }

  /**
   * Build the canonical object key for one game. Public so the
   * migration script can compute keys without instantiating the
   * store with a client.
   *
   * @param {string} userId
   * @param {string} gameId
   * @returns {string}
   */
  keyFor(userId, gameId) {
    // Encode the gameId — it can contain ``|`` and ``:`` because the
    // agent builds it as ``date|opp|map|len``. S3 accepts those, but
    // any URL-bearing tooling (signed URLs, browser preview) breaks
    // on them. encodeURIComponent is overkill for the common case
    // but cheap and never wrong.
    const encGameId = encodeURIComponent(gameId);
    return `${this.prefix}/${userId}/${encGameId}.json.gz`;
  }

  /**
   * @param {string} userId
   * @param {string} gameId
   * @param {Date} date
   * @param {Record<string, any>} blob
   * @param {{signal?: AbortSignal, assertLease?: () => Promise<void>}} [opts]
   */
  async write(userId, gameId, date, blob, opts = {}) {
    // A write first decodes the current object, then retains current + merged
    // + serialized + gzip representations through the conditional PUT. Share
    // the exact same two-object memory lane as readers for the whole retry
    // sequence so one agent upload cannot become an uncounted third decode.
    const release = await this._acquireBulkReadSlot(opts.signal);
    try {
      return await this._writeWithRetries(userId, gameId, date, blob, opts);
    } finally {
      release();
    }
  }

  /**
   * @private
   * @param {string} userId
   * @param {string} gameId
   * @param {Date} date
   * @param {Record<string, any>} blob
   * @param {{signal?: AbortSignal, assertLease?: () => Promise<void>}} opts
   */
  async _writeWithRetries(userId, gameId, date, blob, opts) {
    const key = this.keyFor(userId, gameId);
    for (let attempt = 0; attempt < R2_WRITE_MAX_ATTEMPTS; attempt += 1) {
      if (opts.signal && opts.signal.aborted) throw detailsAbortError();
      if (opts.assertLease) await opts.assertLease();
      // Recompute routes intentionally send only the field they updated.
      // Mirror Mongo's $set behavior by preserving the rest of the object.
      // The ETag precondition makes this read/merge/write safe even when two
      // Render instances update different fields on the same replay.
      const current = await this._readVersioned(userId, gameId, opts);
      // A backend cutover can leave older blobs in Mongo. Seed a first R2
      // object from those fields before the successful write removes them
      // from Mongo metadata; a partial recompute must not erase analytics.
      const previous = current?.blob
        || await this._readLegacyMongo(userId, gameId, opts)
        || {};
      if (opts.assertLease) await opts.assertLease();
      const merged = { ...previous, ...blob };
      // Mirror Mongo's invalidation of stale multiplayer log attribution.
      if (blob.oppBuildLog !== undefined && blob.playerBuildOrders === undefined) delete merged.playerBuildOrders;
      // Re-evaluate on every ETag retry: a concurrent engine upload may have
      // upgraded playback since the preceding read/conditional PUT failed.
      if (blob.mapPlayback !== undefined && preserveRecordedPlayback(previous.mapPlayback, blob.mapPlayback)) {
        merged.mapPlayback = previous.mapPlayback;
      }
      if (current && isDeepStrictEqual(current.blob, merged)) {
        // A Full Re-sync commonly sends a byte-for-byte equivalent analysis
        // blob. Preserve the optimistic-write contract without paying for
        // another gzip + R2 PUT: a conditional HEAD proves the ETag observed
        // by _readVersioned is still current. A concurrent writer produces a
        // 412 and retries the merge just like the conditional PUT path.
        try {
          if (opts.assertLease) await opts.assertLease();
          await this.client.send(
            new this._sdk.HeadObjectCommand({
              Bucket: this.bucket,
              Key: key,
              IfMatch: current.etag,
            }),
            opts.signal ? { abortSignal: opts.signal } : undefined,
          );
        } catch (err) {
          if (opts.signal && opts.signal.aborted) throw detailsAbortError();
          if (
            (isConditionalWriteConflict(err) || isNotFoundError(err))
            && attempt + 1 < R2_WRITE_MAX_ATTEMPTS
          ) {
            continue;
          }
          throw err;
        }
        await this._writeMetadata(userId, gameId, date, opts, detailSummaryUpdate({
          buildLog: merged.buildLog, macroBreakdown: merged.macroBreakdown,
          ...(Object.prototype.hasOwnProperty.call(merged, "oppBuildLog") ? { oppBuildLog: merged.oppBuildLog } : {}),
        }), current.etag);
        return;
      }
      const serialized = JSON.stringify(merged);
      if (Buffer.byteLength(serialized, "utf8") > R2_DETAILS_MAX_JSON_BYTES) {
        throw detailsObjectTooLargeError();
      }
      const body = await gzip(Buffer.from(serialized, "utf8"));
      if (body.length > R2_DETAILS_MAX_COMPRESSED_BYTES) {
        throw detailsObjectTooLargeError();
      }
      /** @type {import('@aws-sdk/client-s3').PutObjectCommandInput} */
      const put = {
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: "application/json",
        ContentEncoding: "gzip",
        // Cache hint for any future signed-URL / CDN flow. Detail
        // blobs are write-once-per-recompute, so a long max-age is
        // safe — the agent re-uploads under the same key on
        // recompute, which invalidates the CDN entry naturally.
        CacheControl: "private, max-age=86400",
      };
      if (current) put.IfMatch = current.etag;
      else put.IfNoneMatch = "*";
      let writtenEtag;
      try {
        if (opts.assertLease) await opts.assertLease();
        const written = await this.client.send(
          new this._sdk.PutObjectCommand(put),
          opts.signal ? { abortSignal: opts.signal } : undefined,
        );
        writtenEtag = written.ETag;
        this._forgetRead(key);
      } catch (err) {
        if (opts.signal && opts.signal.aborted) throw detailsAbortError();
        if (
          isConditionalWriteConflict(err)
          && attempt + 1 < R2_WRITE_MAX_ATTEMPTS
        ) {
          continue;
        }
        throw err;
      }
      // Maintain the slim metadata row in Mongo so GDPR delete and
      // any future $lookup-style queries still have an authoritative
      // (userId, gameId, date) tuple per game.
      if (opts.signal && opts.signal.aborted) throw detailsAbortError();
      if (opts.assertLease) await opts.assertLease();
      if (!writtenEtag) throw new Error("r2_details_missing_write_etag");
      await this._writeMetadata(userId, gameId, date, opts, detailSummaryUpdate({
        buildLog: merged.buildLog, macroBreakdown: merged.macroBreakdown,
        ...(Object.prototype.hasOwnProperty.call(merged, "oppBuildLog") ? { oppBuildLog: merged.oppBuildLog } : {}),
      }), writtenEtag);
      return;
    }
    throw new Error("r2_details_write_conflict");
  }

  /** @param {string} userId @param {string} gameId @param {Date} date @param {{signal?: AbortSignal, assertLease?: () => Promise<void>}} [opts] @param {Record<string, any>} [summaryUpdate] @param {string} [expectedEtag] */
  async _writeMetadata(userId, gameId, date, opts = {}, summaryUpdate = {}, expectedEtag) {
    if (opts.signal && opts.signal.aborted) throw detailsAbortError();
    if (opts.assertLease) await opts.assertLease();
    /** @type {Record<string, any>} */
    const meta = { userId, gameId, date, storedIn: STORE_KINDS.R2 };
    stampVersion(meta, COLLECTIONS.GAME_DETAILS);
    await this.gameDetailsCollection.updateOne(
      { userId, gameId },
      {
        $setOnInsert: { createdAt: new Date() },
        $set: meta,
        $unset: UNSET_HEAVY_FIELDS,
      },
      { upsert: true, ...(opts.signal ? { signal: opts.signal } : {}) },
    );
    if (!expectedEtag || Object.keys(summaryUpdate).length === 0) return;
    // Object PUTs are ETag-serialized, but their later Mongo metadata writes
    // can arrive out of order. A same-object HEAD plus Mongo revision CAS
    // prevents a delayed writer from replacing newer compact facts. Derive
    // from the full merged object so a newer partial writer carries every
    // earlier source branch even when that earlier metadata write is skipped.
    for (let attempt = 0; attempt < R2_WRITE_MAX_ATTEMPTS; attempt += 1) {
      const previous = await this.gameDetailsCollection.findOne(
        { userId, gameId }, { projection: { _id: 1, trendsExplorerRevision: 1 } },
      );
      if (!previous) return; // An account/game deletion won the race.
      try {
        if (opts.assertLease) await opts.assertLease();
        await this.client.send(new this._sdk.HeadObjectCommand({
          Bucket: this.bucket, Key: this.keyFor(userId, gameId), IfMatch: expectedEtag,
        }), opts.signal ? { abortSignal: opts.signal } : undefined);
      } catch (error) {
        if (isConditionalWriteConflict(error) || isNotFoundError(error)) return;
        throw error;
      }
      const updated = await this.gameDetailsCollection.updateOne({
        _id: previous._id,
        trendsExplorerRevision: previous.trendsExplorerRevision ?? { $exists: false },
      }, { $set: summaryUpdate });
      if (updated.matchedCount) return;
    }
    throw new Error("r2_details_summary_write_conflict");
  }

  /**
   * @param {string} userId
   * @param {string} gameId
   * @param {{fields?: string[], signal?: AbortSignal, cache?: boolean}} [opts]
   * @returns {Promise<Record<string, any> | null>}
   */
  async read(userId, gameId, opts = {}) {
    const versioned = await this._readVersioned(userId, gameId, { ...opts, cache: opts.cache !== false });
    return versioned ? versioned.blob : this._readLegacyMongo(userId, gameId, opts);
  }

  /**
   * Read unmigrated Mongo details only after a genuine R2 miss. Metadata
   * already marked R2 must never resurrect an obsolete inline copy, and
   * provider failures must never reach this fallback. Reads do not migrate
   * or mutate data; the next successful normal write performs the cutover.
   *
   * @param {string} userId
   * @param {string} gameId
   * @param {{fields?: string[], signal?: AbortSignal}} [opts]
   * @returns {Promise<Record<string, any>|null>}
   */
  async _readLegacyMongo(userId, gameId, opts = {}) {
    if (opts.signal && opts.signal.aborted) throw detailsAbortError();
    const fields = normaliseReadFields(opts.fields) || [...HEAVY_FIELDS];
    if (fields.length === 0) return null;
    const legacy = await this.gameDetailsCollection.findOne(
      { userId, gameId, storedIn: { $ne: STORE_KINDS.R2 } },
      {
        projection: Object.fromEntries([["_id", 0], ...fields.map((field) => [field, 1])]),
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
    );
    if (opts.signal && opts.signal.aborted) throw detailsAbortError();
    if (!legacy) return null;
    const blob = selectReadFields(legacy, fields);
    if (!Object.values(blob).some((value) => value !== null && value !== undefined)) return null;
    if (Buffer.byteLength(JSON.stringify(blob), "utf8") > R2_DETAILS_MAX_JSON_BYTES) {
      throw detailsObjectTooLargeError();
    }
    return blob;
  }

  /** @param {string} key */
  _forgetRead(key) {
    const entry = this._readCache.get(key);
    if (!entry) return;
    this._readCache.delete(key);
    this._readCacheBytes -= entry.bytes;
  }

  /** @param {string} key @param {string} etag @param {string} json */
  _rememberRead(key, etag, json) {
    this._forgetRead(key);
    // Store text to avoid sharing mutable nested objects with callers. Count
    // two bytes per UTF-16 code unit, even if V8 uses a one-byte string.
    const bytes = json.length * 2;
    if (!/^"[^"\r\n]+"$/.test(etag) || bytes > R2_READ_CACHE_MAX_OBJECT_BYTES) return;
    this._readCache.set(key, { etag, json, bytes, expires: Date.now() + R2_READ_CACHE_TTL_MS });
    this._readCacheBytes += bytes;
    while (this._readCache.size > R2_READ_CACHE_MAX_ENTRIES || this._readCacheBytes > R2_READ_CACHE_MAX_BYTES) {
      const oldest = this._readCache.keys().next().value;
      if (oldest === undefined) break;
      this._forgetRead(oldest);
    }
  }

  /**
   * Read both the JSON value and its object version for an optimistic merge.
   * R2 returns a strong ETag for GET; refusing a missing ETag is safer than
   * silently falling back to an unconditional overwrite.
   *
   * @param {string} userId
   * @param {string} gameId
   * @param {{signal?: AbortSignal, cache?: boolean}} [opts]
   * @returns {Promise<{blob: Record<string, any>, etag: string}|null>}
   */
  async _readVersioned(userId, gameId, opts = {}) {
    if (opts.signal && opts.signal.aborted) throw detailsAbortError();
    const key = this.keyFor(userId, gameId);
    const cache = opts.cache === true && this._conditionalReads;
    let cached = cache ? this._readCache.get(key) : undefined;
    if (cached && cached.expires <= Date.now()) {
      this._forgetRead(key);
      cached = undefined;
    }
    let resp;
    try {
      resp = await this.client.send(
        new this._sdk.GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          ...(cached ? { IfNoneMatch: cached.etag } : {}),
        }),
        opts.signal ? { abortSignal: opts.signal } : undefined,
      );
    } catch (err) {
      if (opts.signal?.aborted) throw detailsAbortError();
      const status = /** @type {{ $metadata?: { httpStatusCode?: number } } | null} */ (err)?.$metadata?.httpStatusCode;
      // The object store must validate the current revision on every hit,
      // including writes made by another API instance and explicit deletions.
      if (cached && status === 304) {
        if (this._readCache.get(key) !== cached) return this._readVersioned(userId, gameId, { signal: opts.signal });
        this._readCache.delete(key);
        this._readCache.set(key, cached);
        return { blob: JSON.parse(cached.json), etag: cached.etag };
      }
      if (cached && status === 501) {
        this._conditionalReads = false;
        this._readCache.clear();
        this._readCacheBytes = 0;
        return this._readVersioned(userId, gameId, { signal: opts.signal });
      }
      if (isNotFoundError(err)) {
        if (this._readCache.get(key) === cached) this._forgetRead(key);
        return null;
      }
      throw err;
    }
    const etag = typeof resp.ETag === "string" ? resp.ETag.trim() : "";
    if (!etag) throw corruptDetailsObjectError(
      new Error("r2_details_etag_missing"),
    );
    const { blob, json } = await decodeDetailsResponse(resp);
    if (opts.signal?.aborted) throw detailsAbortError();
    if (cache && this._conditionalReads && this._readCache.get(key) === cached) this._rememberRead(key, etag, json);
    return { blob, etag };
  }

  /**
   * Fetch many in parallel. R2 doesn't support a batch-get RPC, so
   * we fan out N GETs with a hard concurrency cap to avoid blowing
   * the per-region request budget. 16 is a comfortable middle ground
   * — high enough to amortise round-trip latency on a list of 1000+
   * games (typical ML training scan), low enough to leave headroom
   * for foreground request handlers running concurrently.
   *
   * @param {string} userId
   * @param {string[]} gameIds
   * @param {{ fields?: string[], concurrency?: number, strict?: boolean, tolerateCorruptObjects?: boolean, signal?: AbortSignal }} [opts]
   * @returns {Promise<Map<string, Record<string, any>>>}
   */
  async readMany(userId, gameIds, opts = {}) {
    if (!Array.isArray(gameIds) || gameIds.length === 0) return new Map();
    if (opts.signal && opts.signal.aborted) throw detailsAbortError();
    const concurrency = Math.max(1, Math.min(64, opts.concurrency || 16));
    const fields = normaliseReadFields(opts.fields);
    const strict = opts.strict === true;
    const out = new Map();
    let i = 0;
    /** @type {any} */
    let strictError = null;
    const worker = async () => {
      for (;;) {
        if (strictError || (opts.signal && opts.signal.aborted)) return;
        const idx = i;
        i += 1;
        if (idx >= gameIds.length) return;
        const gid = gameIds[idx];
        let release;
        try {
          release = await this._acquireBulkReadSlot(opts.signal);
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") return;
          throw err;
        }
        if (strictError || (opts.signal && opts.signal.aborted)) {
          release();
          return;
        }
        try {
          const blob = await this.read(userId, gid, { fields: fields || undefined, signal: opts.signal, cache: gameIds.length === 1 });
          if (blob !== null) {
            const selected = selectReadFields(blob, fields);
            if (
              opts.tolerateCorruptObjects === true
              && hasCorruptProjectedFields(selected, fields)
            ) {
              continue;
            }
            out.set(gid, selected);
          }
        } catch (/** @type {any} */ err) {
          // One failed object shouldn't fail the whole batch — the
          // caller's per-game logic empty-states for missing details.
          // Surface enough context that a real failure is debuggable.
          if ((opts.signal && opts.signal.aborted) || err?.name === "AbortError") {
            strictError = detailsAbortError();
            return;
          }
          if (strict && !(
            opts.tolerateCorruptObjects === true
            && isCorruptDetailsObjectError(err)
          )) {
            strictError = err;
            return;
          }
          if (
            opts.tolerateCorruptObjects === true
            && isCorruptDetailsObjectError(err)
          ) {
            continue;
          }
          // eslint-disable-next-line no-console
          console.warn(
            `R2DetailsStore.readMany: ${this.keyFor(userId, gid)} failed`,
            err && err.message,
          );
        } finally {
          release();
        }
      }
    };
    const workers = [];
    for (let w = 0; w < concurrency; w += 1) workers.push(worker());
    await Promise.all(workers);
    if (strictError) throw strictError;
    if (opts.signal && opts.signal.aborted) throw detailsAbortError();
    return out;
  }

  /**
   * @param {string} userId
   * @param {string} gameId
   */
  async delete(userId, gameId) {
    const key = this.keyFor(userId, gameId);
    try {
      await this.client.send(
        new this._sdk.DeleteObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
    } catch (err) {
      if (!isNotFoundError(err)) throw err;
    }
    this._forgetRead(key);
    await this.gameDetailsCollection.deleteOne({ userId, gameId });
  }

  /**
   * Bulk delete every blob for a user. R2 has no "delete by prefix"
   * RPC; we list-then-delete in chunks of 1000 (the S3
   * DeleteObjects per-call max).
   *
   * @param {string} userId
   */
  async deleteAllForUser(userId) {
    const prefix = `${this.prefix}/${userId}/`;
    let continuationToken;
    do {
      /** @type {any} */
      const listResp = await this.client.send(
        new this._sdk.ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      const contents = listResp.Contents || [];
      if (contents.length > 0) {
        const deleteResp = await this.client.send(
          new this._sdk.DeleteObjectsCommand({
            Bucket: this.bucket,
            Delete: {
              Objects: contents.map(/** @param {any} c */ (c) => ({ Key: c.Key })),
              Quiet: true,
            },
          }),
        );
        assertDeleteObjectsSucceeded(deleteResp);
      }
      continuationToken = listResp.IsTruncated
        ? listResp.NextContinuationToken
        : undefined;
    } while (continuationToken);
    for (const key of this._readCache.keys()) if (key.startsWith(prefix)) this._forgetRead(key);
    await this.gameDetailsCollection.deleteMany({ userId });
  }
}

/** @param {import('@aws-sdk/client-s3').GetObjectCommandOutput} response */
async function decodeDetailsResponse(response) {
  const body = /** @type {any} */ (response.Body);
  const contentLength = Number(response.ContentLength);
  if (Number.isFinite(contentLength) && contentLength > R2_DETAILS_MAX_COMPRESSED_BYTES) {
    if (typeof body?.destroy === "function") body.destroy();
    throw detailsObjectTooLargeError();
  }
  const buf = await streamToBuffer(body, R2_DETAILS_MAX_COMPRESSED_BYTES);
  try {
    const json = (await gunzip(buf, { maxOutputLength: R2_DETAILS_MAX_JSON_BYTES })).toString("utf8");
    const blob = JSON.parse(json);
    if (!blob || typeof blob !== "object" || Array.isArray(blob)) {
      throw new TypeError("detail object must be a JSON object");
    }
    return { blob, json };
  } catch (err) {
    if (err && typeof err === "object" && "code" in err
      && (err.code === "ERR_BUFFER_TOO_LARGE" || err.code === "ERR_OUT_OF_RANGE")) {
      throw detailsObjectTooLargeError();
    }
    throw corruptDetailsObjectError(err);
  }
}

/**
 * Restrict bulk detail reads to known heavy fields. Mongo can project these
 * server-side; object stores still download one compressed object, but trim it
 * immediately while the caller's small page is live.
 * @param {unknown} raw
 * @returns {string[]|null}
 */
function normaliseReadFields(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const allowed = new Set([...HEAVY_FIELDS,
    "macroBreakdown.bases", "macroBreakdown.stats_events", "macroBreakdown.opp_stats_events",
    "macroBreakdown.player_stats",
  ]);
  const fields = new Set(raw.filter((f) => typeof f === "string" && allowed.has(f)));
  return [...fields].filter((field) => !field.includes(".") || !fields.has(field.split(".")[0]));
}

/** @param {Record<string, any>} blob @param {string[]|null} fields */
function selectReadFields(blob, fields) {
  if (!fields) return blob;
  /** @type {Record<string, any>} */
  const out = {};
  for (const field of fields) {
    if (field.includes(".")) {
      const [parent, child] = field.split(".");
      if (blob[parent]?.[child] !== undefined) {
        if (!out[parent]) out[parent] = {};
        out[parent][child] = blob[parent][child];
      }
    } else if (blob[field] !== undefined) out[field] = blob[field];
  }
  return out;
}

/**
 * Validate only explicitly projected fields. A missing field is a legitimate
 * legacy/no-detail case; a present field with an impossible top-level type is
 * permanent object-specific corruption and can be omitted by opted-in scans.
 * @param {Record<string, any>} blob
 * @param {string[]|null} fields
 */
function hasCorruptProjectedFields(blob, fields) {
  if (!fields || !blob || typeof blob !== "object" || Array.isArray(blob)) {
    return false;
  }
  for (const field of fields) {
    if (field.includes(".")) {
      const [parent, child] = field.split(".");
      if (blob[parent] === undefined) continue;
      if (!blob[parent] || typeof blob[parent] !== "object" || Array.isArray(blob[parent])) return true;
      const value = blob[parent][child];
      if (value !== undefined && (child === "player_stats"
        ? !value || typeof value !== "object" || Array.isArray(value)
        : !Array.isArray(value))) return true;
      continue;
    }
    if (blob[field] === undefined) continue;
    if (field === "buildLog" || field === "buildLogFull" || field === "buildLogSupply"
      || field === "oppBuildLog" || field === "playerBuildOrders") {
      if (!Array.isArray(blob[field])) return true;
      continue;
    }
    if (
      !blob[field]
      || typeof blob[field] !== "object"
      || Array.isArray(blob[field])
    ) return true;
  }
  return false;
}

/** @param {unknown} cause */
function corruptDetailsObjectError(cause) {
  const err = new Error("game_details_object_corrupt");
  err.name = "CorruptGameDetailsObjectError";
  // @ts-expect-error application error metadata
  err.code = "game_details_object_corrupt";
  err.cause = cause;
  return err;
}

/** @param {unknown} err */
function isCorruptDetailsObjectError(err) {
  return !!(
    err && typeof err === "object" && "code" in err
    && ["game_details_object_corrupt", "game_details_object_too_large"]
      .includes(String(/** @type {{code?: unknown}} */ (err).code || ""))
  );
}

function detailsObjectTooLargeError() {
  const err = /** @type {any} */ (
    new Error("game detail object exceeds the safe byte limit")
  );
  err.code = "game_details_object_too_large";
  err.status = 413;
  return err;
}

/**
 * S3-compatible bulk deletion can return HTTP 200 while individual object
 * deletes failed. Never remove the Mongo index rows in that state: retaining
 * them keeps the failed keys discoverable and makes the whole cleanup
 * retryable instead of silently orphaning private R2 data.
 *
 * @param {any} response
 */
function assertDeleteObjectsSucceeded(response) {
  if (!Array.isArray(response?.Errors) || response.Errors.length === 0) return;
  const first = response.Errors[0] || {};
  const err = new Error(
    `game_details_object_delete_failed:${first.Code || "unknown"}`,
  );
  /** @type {any} */ (err).code = "game_details_object_delete_failed";
  /** @type {any} */ (err).objects = response.Errors;
  throw err;
}

/**
 * Read a Node.js Readable stream (or an SDK Body) to a single
 * Buffer. The SDK returns a stream subclass that doesn't expose
 * .toArray on Node 18; concatenating chunks ourselves keeps us
 * portable across SDK versions.
 *
 * @param {NodeJS.ReadableStream} stream
 * @param {number} maxBytes
 */
async function streamToBuffer(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let total = 0;
    let settled = false;
    stream.on("data", (chunk) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        settled = true;
        const err = detailsObjectTooLargeError();
        const destroyable = /** @type {any} */ (stream);
        if (typeof destroyable.destroy === "function") destroyable.destroy(err);
        reject(err);
        return;
      }
      chunks.push(buffer);
    });
    stream.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    stream.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

/**
 * Identify a 404-equivalent S3 error. Both R2 and AWS S3 surface
 * "object missing" via different mechanisms depending on whether
 * the error came from the SDK's HEAD path (status code on the
 * underlying response) or the GET path (NoSuchKey error name).
 * Normalise both so callers don't care which.
 *
 * @param {any} err
 */
function isNotFoundError(err) {
  if (!err) return false;
  // A missing bucket is a provider/configuration failure, not a missing
  // replay object. Do not conceal it with the legacy Mongo fallback.
  if (err.name === "NoSuchBucket" || err.Code === "NoSuchBucket") return false;
  if (err.name === "NoSuchKey") return true;
  if (err.Code === "NoSuchKey") return true;
  if (err.$metadata && err.$metadata.httpStatusCode === 404) return true;
  return false;
}

/** @param {any} err */
function isConditionalWriteConflict(err) {
  if (!err) return false;
  return err.name === "PreconditionFailed"
    || err.name === "ConditionalRequestConflict"
    || err.Code === "PreconditionFailed"
    || err.$metadata?.httpStatusCode === 409
    || err.$metadata?.httpStatusCode === 412;
}

function detailsAbortError() {
  const err = new Error("game_details_read_aborted");
  err.name = "AbortError";
  return err;
}

/**
 * Build the configured store from a runtime config block. Falls
 * back to the Mongo backend when no R2 endpoint is configured —
 * the safe default during development and the trivially-cheapest
 * setup at low scale.
 *
 * @param {{
 *   db: { gameDetails: import('mongodb').Collection },
 *   config: {
 *     gameDetailsStore: 'mongo' | 'r2',
 *     r2: {
 *       endpoint?: string,
 *       region?: string,
 *       bucket?: string,
 *       accessKeyId?: string,
 *       secretAccessKey?: string,
 *       prefix?: string,
 *     } | null,
 *   },
 * }} ctx
 * @returns {MongoDetailsStore | R2DetailsStore}
 */
function buildStoreFromConfig(ctx) {
  const kind = (ctx && ctx.config && ctx.config.gameDetailsStore) || STORE_KINDS.MONGO;
  if (kind === STORE_KINDS.R2) {
    const r2 = ctx.config.r2;
    if (!r2 || !r2.endpoint || !r2.bucket || !r2.accessKeyId || !r2.secretAccessKey) {
      throw new Error(
        "GAME_DETAILS_STORE=r2 requires R2_ENDPOINT, R2_BUCKET, "
          + "R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY",
      );
    }
    const sdk = require("@aws-sdk/client-s3");
    const client = new sdk.S3Client({
      // R2 mandates ``auto`` for region; AWS S3 wants the real
      // region; B2 accepts either. Pass through whatever the user
      // configured.
      region: r2.region || "auto",
      endpoint: r2.endpoint,
      // Forces path-style addressing — required by R2/B2 and
      // safe for AWS S3 in all current API regions.
      forcePathStyle: true,
      credentials: {
        accessKeyId: r2.accessKeyId,
        secretAccessKey: r2.secretAccessKey,
      },
    });
    return new R2DetailsStore({
      client,
      bucket: r2.bucket,
      prefix: r2.prefix,
      gameDetailsCollection: ctx.db.gameDetails,
    });
  }
  return new MongoDetailsStore(ctx.db);
}

module.exports = {
  STORE_KINDS,
  MongoDetailsStore,
  R2DetailsStore,
  buildStoreFromConfig,
  // Internal helpers exported for tests:
  _internals: {
    streamToBuffer,
    isNotFoundError,
    isConditionalWriteConflict,
  },
};
