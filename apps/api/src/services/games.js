"use strict";
const { gameWrite, gameWriteBatch } = require("../util/userRevision");
const { gameStatsWritesFor, sessionArgs } = require("./gameStatsWrites");
const { LIVE_GAME_MATCH, STATS_GAME_MATCH } = require("../util/gameVisibility");
const { withUpdatedAt } = require("../util/corpusUpdatedAt");
const crypto = require("crypto");
const { sanitizePlaySignature } = require("../validation/playSignature");
const { enrichUploadedPlaySignature } = require("./opponentSignatureUpload");
const { STALE_FINGERPRINT, fingerprintRefreshOperation } = require("./gameFingerprintRefresh");
const { FINGERPRINT_SEATS, markFingerprintUpload, markFingerprintGames, markFingerprintChanges } = require("./fingerprintChanges");
const { ObjectId } = require("mongodb");
const { LIMITS, COLLECTIONS, INGEST_PROVENANCE } = require("../config/constants");
const { expectedVersion, stampVersion } = require("../db/schemaVersioning");
const { HEAVY_FIELDS } = require("./gameDetails");
const { validPlayerBuildOrders } = require("../validation/playerBuildOrders");
const { OpponentRecount } = require("./opponentRecount");
const { ladderRegionFromToonHandle } = require("../util/regionFromToonHandle");
const { opponentBuildOrderBusyError } = require("./opponentBuildOrderFence");
const { PROXY_CLASSIFICATION_VERSION } = require("./proxyClassification");
const { SessionResolutionGate } = require("./sessionResolutionGate");
const { ordered } = require("./sessions");
const {
  BUILD_INTENT_LABEL_PROJECTION,
  OPP_INTENT_LABEL_PROJECTION,
} = require("./buildIntentShape");
const { withOwnerBuildFlags } = require("./buildIntentReaders");
const { ownedGameNeighbors } = require("./gameNeighbors");
const { ANALYSIS_PROVENANCE_PROJECTION } = require("./analysisProvenance");

/** @param {number} ms */
function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Exact field contract shared by the dashboard Daily Pulse and Arcade.  A
// normal slim game row is still roughly 3 kB and grows whenever another
// feature adds metadata.  Keeping this allow-list next to the query prevents
// those unrelated additions from silently inflating complete-history reads.
const ANALYSIS_GAME_PROJECTION = Object.freeze({
  _id: 1,
  gameId: 1,
  date: 1,
  result: 1,
  myToonHandle: 1,
  myRace: 1,
  myMmr: 1,
  durationSec: 1,
  map: 1,
  myBuild: 1,
  macroScore: 1,
  "opponent.displayName": 1,
  "opponent.toonHandle": 1,
  "opponent.mmr": 1,
  "opponent.race": 1,
  "opponent.pulseCharacterId": 1,
  "opponent.pulseId": 1,
  "opponent.strategy": 1,
});

// Keep agent-controlled opponent metadata genuinely slim. Unknown top-level
// game fields remain forward-compatible, but an arbitrary nested opponent
// payload must not turn every opponent projection into a multi-megabyte row.
const OPPONENT_SLIM_FIELDS = new Set([
  "pulseId",
  "toonHandle",
  "pulseCharacterId",
  "pulseLookupAttempted",
  "mmrLookupAttempted",
  "leagueLookupAttempted",
  "displayName",
  "race",
  "mmr",
  "mmrSource",
  "leagueId",
  "opening",
  "strategy",
  // Compact, versioned opponent control-group/build signature. It remains
  // queryable on the slim row so identity matching never fans out to R2.
  "playSignature",
]);

// The agent payload is forward-compatible at validation time, but the slim
// collection is a high-fan-out query surface. Persisting arbitrary top-level
// fields would let one otherwise-valid replay turn every list response into a
// multi-megabyte row. New heavy fields belong in game_details; new slim fields
// must be reviewed and added here deliberately.
const GAME_SLIM_FIELDS = new Set([
  "gameId",
  "userId",
  "date",
  "startedAt",
  "result",
  "myRace",
  "myLadderRace",
  "myBuild",
  "map",
  "playerCount",
  "matchFormat",
  "isLadderGame",
  "gameVersion",
  "gameBuild",
  "durationSec",
  "macroScore",
  "apm",
  "spq",
  "myMmr",
  "myMmrSource",
  "myLeagueId",
  "myToonHandle",
  // Private matching fields, intentionally excluded from list projections.
  "myDisplayName",
  "myPlaySignature",
  "playSignatureSha256",
  "top3Leaks",
  "groupsUsed",
  "cameraReturnsPerMin",
  // Small, Mongo-queryable Map Intel samples. Kept inline so heatmaps and
  // proxy-aware custom-build reclassification can project them without a
  // detail-store round trip.
  "spatial",
  "_schemaVersion",
  // Reported parse provenance: auth-derived source plus bounded versions.
  // These optional stamps live on the slim row (not game_details): support
  // and rollout monitoring select analysis cohorts by reported engine version
  // (e.g. "re-parse every row produced by engine 1.6.3") without an R2
  // round-trip per game. All are enum/pattern-bounded by the ingest schema
  // and re-bounded in normalizeSlimField below.
  "ingestSource",
  "engineVersion",
  "agentVersion",
  // Pre-nested-agent aliases retained for upload/backfill compatibility.
  "duration",
  "macro_score",
  "oppMmr",
  "oppPulseId",
  "oppRace",
  "opp_strategy",
]);

// Exact client-facing slim-row contract. Inclusion projection is essential:
// it protects current reads from legacy rows written before the storage
// allowlist existed, not just future writes.
const PUBLIC_GAME_PROJECTION = Object.freeze({
  excluded: 1,
  exclusionReason: 1,
  _id: 0,
  gameId: 1,
  date: 1,
  startedAt: 1,
  result: 1,
  myRace: 1,
  myLadderRace: 1,
  myBuild: 1,
  map: 1,
  playerCount: 1,
  matchFormat: 1,
  isLadderGame: 1,
  gameVersion: 1,
  gameBuild: 1,
  ...ANALYSIS_PROVENANCE_PROJECTION,
  durationSec: 1,
  macroScore: 1,
  apm: 1,
  spq: 1,
  myMmr: 1,
  myMmrSource: 1,
  myToonHandle: 1,
  // Per-game leak details are served by the bounded macro/detail endpoints.
  // Do not hydrate this legacy array in generic 2,000-row list reads: rows
  // written before validation bounds may contain arbitrarily large values.
  "opponent.pulseId": 1,
  "opponent.toonHandle": 1,
  "opponent.pulseCharacterId": 1,
  "opponent.displayName": 1,
  "opponent.race": 1,
  "opponent.mmr": 1,
  "opponent.leagueId": 1,
  "opponent.opening": 1,
  "opponent.strategy": 1,
  "replayFile.storedAt": 1,
  "replayFile.sizeBytes": 1,
  "replayFile.sha256": 1,
  isResumedFromReplay: 1,
  resumedReplayGameIds: 1,
  // Read only to derive the owner flags ``buildPlanned`` / ``detectedBuild``
  // and ``oppStrategyPlanned`` / ``detectedOppStrategy``
  // (services/buildIntentReaders.js); the subdocument is dropped before the
  // row leaves the service, so check-in notes are never listed here.
  ...BUILD_INTENT_LABEL_PROJECTION,
  ...OPP_INTENT_LABEL_PROJECTION,
  // Owner-only review queue state and the private game-note count. Written
  // only by NotesService (never an upload: they are not GAME_SLIM_FIELDS, so
  // a re-upload's $set patch cannot clobber them). Public and review
  // surfaces use their own allowlists and never copy these.
  "review.state": 1,
  "review.tags": 1,
  "review.updatedAt": 1,
  noteCount: 1,
});

/**
 * Games service. One document per (userId, gameId). Idempotent on
 * insert: if the agent re-uploads after a retry, we update existing
 * record rather than duplicate.
 */
class GamesService {
  /**
   * @param {import('../db/connect').DbContext} db
   * @param {{
   *   gameDetails?: import('./gameDetails').GameDetailsService,
   *   users?: {
   *     getProfile(userId: string): Promise<{
   *       region?: string,
   *       pulseId?: string,
   *     }>,
   *   },
   *   pulseMmr?: {
   *     getCurrentMmr(pulseId: string): Promise<{
   *       mmr: number,
   *       region: string | null,
   *       league?: string | null,
   *     } | null>,
   *     getCurrentMmrByToon?(toonHandle: string): Promise<{
   *       mmr: number,
   *       region: string | null,
   *       league?: string | null,
   *     } | null>,
   *     getCurrentMmrForAny?(
   *       ids: string[],
   *       opts?: { preferredRegion?: string, forceRefresh?: boolean },
   *     ): Promise<{
   *       mmr: number,
   *       region: string | null,
   *       league?: string | null,
   *     } | null>,
   *   },
   *   logger?: { info: (obj: Record<string, unknown>, msg: string) => void },
   *   userRevision?: import("../util/userRevision").UserRevision,
   * }} [opts]
   */
  constructor(db, opts = {}) {
    this.userRevision = opts.userRevision || null;
    this.gameStatsWrites = gameStatsWritesFor(db, opts.logger);
    this.db = db;
    // Optional dep so unit tests that only need the slim-row code
    // path can still construct GamesService without a details stub.
    // The ingest path checks for presence before forwarding.
    this.gameDetails = opts.gameDetails || null;
    // Optional UsersService so todaySession can stamp the streamer's
    // region onto the session payload (e.g. "NA 5343" on the SPA's
    // session widget). When unavailable, the region field stays unset
    // and the widget falls back to MMR-only.
    this.users = opts.users || null;
    // Optional PulseMmrService. Stored ``myMmr`` values are historical
    // game-time anchors; Pulse supplies the current 1v1 rating displayed
    // by the session widget and falls through to those anchors on a miss.
    // Unavailable in slim unit tests; every call remains fail-soft.
    this.pulseMmr = opts.pulseMmr || null;
    // Optional pino-style logger so todaySession can emit a single
    // structured trace line per resolution attempt. The session
    // widget has five fallback tiers; without a per-tier line a
    // streamer who sees "—" on the overlay can't tell whether the
    // games-row scan missed, the toon-handle SC2Pulse search missed,
    // or there's no profile.pulseId. Defaults to a no-op so unit
    // tests don't have to plumb a logger through.
    this.logger = opts.logger || null;
    // One process-wide-per-service lane for the overlay session widget.
    // OBS can reconnect many Browser Sources together; they all ask for the
    // same Mongo + SC2Pulse snapshot and must share that work.
    this._sessionResolutionGate = new SessionResolutionGate();
    /** @type {import('./sessionPolicy').SessionPolicyService|null} */ this.sessionPolicy = null;
  }

  /** @param {string} userId */
  invalidateForUser(userId) { this._sessionResolutionGate.invalidate(userId); }

  /** A manual reset must fence the result delivered to existing subscribers too.
   * @param {string} userId
   */
  invalidateSessionForReset(userId) {
    this._sessionResolutionGate.invalidate(userId, { discardPending: true });
  }

  /** @param {string|null} owner */
  invalidateSessionPolicy(owner) {
    if (owner !== null) this.invalidateSessionForReset(owner);
    else for (const key of this._sessionResolutionGate.lanes.keys()) this.invalidateSessionForReset(key);
  }

  /**
   * Insert or update a game record. Returns true if it was new.
   *
   * Heavy fields (build logs, macroBreakdown, apmCurve, mapPlayback) are
   * peeled off the input and persisted into ``game_details`` via the
   * injected GameDetailsService. The slim row that lands in
   * ``games`` is roughly 3 kB instead of ~48 kB, which is what makes
   * list/aggregation queries scan-cheap at scale (the v0.4.3 split
   * — see ``services/gameDetails.js`` for the rationale).
   *
   * @param {string} userId
   * @param {{gameId: string, date: string | Date} & Record<string, unknown>} game
   * @param {import('./gameStatsWrites').GameStatsOwner} [admissionOwner]
   * @param {{replaceAnalysis?: boolean}} [options] Explicit full-parse replacement; otherwise provenance is preserved.
   * @returns {Promise<boolean>}
   */
  async upsert(userId, game, admissionOwner, options) {
    const result = await this.upsertWithRevision(userId, game, admissionOwner, options);
    return result.created;
  }

  /**
   * Route-facing variant that carries the opaque payload revision into the
   * custom-build tag CAS. Public/internal callers that only need the legacy
   * boolean continue to use `upsert` above.
   * @param {string} userId
   * @param {{gameId: string, date: string | Date} & Record<string, unknown>} game
   * @param {import('./gameStatsWrites').GameStatsOwner} [admissionOwner]
   * @param {{replaceAnalysis?: boolean,replaySyncRun?:string,needsTag?:boolean,fingerprintBatch?:import("./fingerprintChanges").FingerprintChanges}} [options] Set only by a full-analysis writer, never inferred from payload shape.
   * @returns {Promise<{created: boolean, customBuildRevision: string, spatial?: Record<string, any>, excluded?: boolean}>}
   */
  async upsertWithRevision(userId, game, admissionOwner, options) {
    if (!game || !game.gameId) throw new Error("gameId required");
    const statsOwner = admissionOwner || await this.gameStatsWrites.capture(userId);
    if (statsOwner.userId !== userId) throw Object.assign(new Error("game_stats_owner_unavailable"), { code: "game_stats_owner_unavailable", status: 503 });
    const teamRoster = game.matchFormat === "team" && validPlayerBuildOrders(game);
    const controls = await this.db.games.findOne({ userId, gameId: game.gameId }, {
      projection: { _id: 0, _deleted: 1, _deletionPending: 1, excluded: 1,
        ...(teamRoster && !game.macroBreakdown ? { "opponent.pulseId": 1, macroBreakdown: 1 } : {}) },
    });
    if (controls?._deleted || controls?._deletionPending) throw require("../util/deletedGames").gameDeletedError();
    const date = game.date instanceof Date ? game.date : new Date(game.date);
    if (Number.isNaN(date.getTime())) throw new Error("invalid game.date");
    /** @type {Record<string, any>} */
    const doc = { ...game, userId, date };
    // Uploads cannot forge, undo, or replace owner-authored visibility/deletion.
    for (const key of Object.keys(doc)) {
      if (["excluded", "excludedAt", "exclusionReason", "_deleted", "deletedAt", "_deletionPending", "_cleanupRequired"].some(field => key === field || key.startsWith(`${field}.`))) delete doc[key];
    }
    // Raw policy evidence is evaluated by ingest only, never a slim-row field.
    delete doc.presetEvidence;
    delete doc._id;
    delete doc._schemaVersion;
    // Reclassification staging is server-owned and invalidated by any fresh
    // replay upload. A staged stale verdict must never clear a newly parsed
    // game at the end of an older background run.
    for (const key of Object.keys(doc)) {
      if (
        key === "_customBuildReclassify"
        || key.startsWith("_customBuildReclassify.")
        || key === "_customBuildRevision"
        || key.startsWith("_customBuildRevision.")
        || key === "_customBuildClassificationSequence"
        || key.startsWith("_customBuildClassificationSequence.")
        || key === "_customBuildSlug"
        || key.startsWith("_customBuildSlug.")
        || key === "_customOpponentStrategySlug"
        || key.startsWith("_customOpponentStrategySlug.")
        || key === "_opponentBuildOrderWriteLease"
        || key.startsWith("_opponentBuildOrderWriteLease.")
      ) {
        delete doc[key];
      }
    }
    // Resume markers are sticky, server-owned quarantine state. A normal
    // replay upload (including an old client that explicitly sends false)
    // must never clear a marker that was set by the resume detector.
    for (const key of Object.keys(doc)) {
      if (key === "isResumedFromReplay" || key.startsWith("resumedReplay")) {
        delete doc[key];
      }
    }
    // ``replayFile`` is server-owned proof that the private object store
    // contains a verified original replay; ``replayUpload`` is its short-
    // lived signed-upload intent. Agent JSON is intentionally patch-like, so
    // accepting either field here would let a paired device forge or erase
    // state without completing the upload flow. Strip parent and defensive
    // dotted-key variants while leaving existing Mongo values untouched.
    for (const key of Object.keys(doc)) {
      if (
        key === "replayFile"
        || key.startsWith("replayFile.")
        || key === "replayUpload"
        || key.startsWith("replayUpload.")
      ) {
        delete doc[key];
      }
    }
    // A build check-in (``buildIntent``) is written only by the check-in
    // routes and the ingest bind. An upload can neither forge nor erase one.
    for (const key of Object.keys(doc)) {
      if (key === "buildIntent" || key.startsWith("buildIntent.")) {
        delete doc[key];
      }
    }
    // Older agents did not report provenance and could substitute the
    // account's *current* Pulse rating for every historical replay. A
    // bare numeric value is therefore unverified, not replay-authored.
    // Treat it as unavailable: this clears legacy pollution while the
    // conditional update still preserves an existing proven replay value.
    if (doc.myMmrSource === undefined && Number.isFinite(doc.myMmr)) {
      doc.myMmrSource = "unavailable";
      delete doc.myMmr;
    }
    // Agent 0.13.8+ explicitly reports when a replay carries no
    // game-time MMR. Older APIs filled that gap from current Pulse,
    // flattening historical charts after a resync. The conditional
    // update below clears unverified legacy values but preserves a
    // value already proven to be replay-authored.
    const clearUnavailableMyMmr = doc.myMmrSource === "unavailable";
    if (clearUnavailableMyMmr) delete doc.myMmr;
    // Capture heavy fields BEFORE the slim doc is finalised so we
    // can hand them to GameDetailsService. The slim row that lands
    // in ``games`` is then stripped of every heavy field plus the
    // legacy early-log fields. Total slim size: ~3 kB / doc instead
    // of ~30 kB.
    //
    // Why we $unset every heavy field on the slim row even though
    // we already deleted it from ``doc``: pre-cutover documents
    // that already exist in ``games`` carry the heavy fields inline.
    // The $set patch alone would leave them sitting on disk
    // indefinitely. The $unset clears them as part of the same
    // upsert — incremental cutover happens naturally as users
    // re-upload.
    /** @type {Record<string, any>} */
    const heavy = {};
    for (const k of HEAVY_FIELDS) {
      if (doc[k] !== undefined) heavy[k] = doc[k];
      delete doc[k];
    }
    // Surface the top-3 leaks on the slim row. The full breakdown
    // lives in the detail store (possibly R2, not Mongo-queryable),
    // but the Macro tab's aggregate leak summary and the Recent Games
    // hover cards need leak names + mineral costs in an aggregation
    // pipeline. ~300 bytes per row. The recompute write-back path
    // (perGameCompute.writeMacroBreakdown) stamps the same field.
    const leaks = sanitizeTopLeaks(heavy.macroBreakdown);
    if (leaks) doc.top3Leaks = leaks;
    delete doc.earlyBuildLog;
    delete doc.oppEarlyBuildLog;
    stampVersion(doc, COLLECTIONS.GAMES);
    /** @type {Record<string, string>} */
    const unset = {
      earlyBuildLog: "",
      oppEarlyBuildLog: "",
      _customBuildReclassify: "",
      _customBuildClassificationSequence: "",
      _opponentBuildOrderWriteLease: "",
    };
    for (const k of HEAVY_FIELDS) unset[k] = "";
    // Patch opponent fields individually: server-owned enrichment fields (notably mmrLookupAttempted) are absent from
    // agent re-uploads and must survive them, or Pulse misses are retried forever. A league that is sent is the
    // replay's own, and no longer one that was looked up.
    const slimSet = buildSlimSet(doc), leagueMark = "opponent.leagueLookupAttempted";
    if (slimSet["opponent.leagueId"] !== undefined && slimSet[leagueMark] === undefined) unset[leagueMark] = "";
    // Older team parsers picked the first other slot, sometimes a teammate.
    // A new parse keeps that gameId but can now identify the real opponent.
    const teamPulseId = teamRoster ? slimSet["opponent.pulseId"] : null;
    // The receipt is written atomically with the successful slim-row update.
    // buildSlimSet deliberately has no mapping for client-provided receipts.
    if (options?.replaySyncRun) slimSet._replaySyncRun = options.replaySyncRun;
    if (options?.needsTag) slimSet._replaySyncTagPending = true;
    enrichUploadedPlaySignature(slimSet, heavy);
    applyAnalysisProvenance(slimSet, unset, options?.replaceAnalysis === true);
    const protectOpponentMmr = normalizeOpponentMmrProvenance(slimSet);
    if (
      Object.prototype.hasOwnProperty.call(doc, "spatial")
      && !Object.prototype.hasOwnProperty.call(slimSet, "spatial")
    ) {
      // A fresh malformed/empty classifier payload must not leave an older
      // positive coverage stamp attached to the new replay parse.
      unset.spatial = "";
    }
    // A fresh replay parse invalidates any background decision made from the
    // previous payload. Reclassification staging compares this opaque,
    // server-owned token before recording a decision.
    const customBuildRevision = crypto.randomUUID();
    slimSet._customBuildRevision = customBuildRevision;
    let update = clearUnavailableMyMmr
      ? buildUnavailableMmrUpdate(slimSet, unset)
      : {
        $setOnInsert: { createdAt: new Date() },
        $set: slimSet,
        $unset: unset,
      };
    if (protectOpponentMmr) update = protectStoredOpponentMmr(update, slimSet);
    if (this.gameDetails && Object.keys(heavy).length > 0) {
      if (teamPulseId && controls?.opponent?.pulseId && controls.opponent.pulseId !== teamPulseId && !heavy.macroBreakdown) {
        // A partial reparse must not pair a fresh roster with the teammate's
        // old macro PID or stamp their supply on the new opponent's events.
        const old = await this.gameDetails.findOne(userId, game.gameId, { fields: ["macroBreakdown"] });
        const previous = old?.macroBreakdown || controls.macroBreakdown;
        if (previous) heavy.macroBreakdown = ownerMacroOnly(previous);
      }
      // Commit the detail payload before creating the slim row. The route
      // uses the slim-row insert result as the exactly-once gate for
      // OpponentsService.recordGame. If a transient detail-store failure
      // happened after that insert, a retry would see ``created=false`` and
      // permanently skip the opponent aggregate. Detail upserts are
      // idempotent, so doing this first also makes a later Mongo retry safe.
      // Failures propagate to the ingest route, which marks only this game
      // retryable and continues the rest of the batch.
      await this.gameDetails.upsert(userId, game.gameId, date, heavy);
    }
    // Do not tear down an active opponent-detail writer's lease/fence. The
    // full replay upsert waits for that short serialized critical section,
    // then atomically invalidates classification state with its fresh row.
    return gameWriteBatch(this.userRevision, userId, async fence => {
      let res;
      let excluded = controls?.excluded === true;
      const leaseDeadline = Date.now() + 1_000;
      for (;;) {
        const now = new Date();
        const attempt = await this.gameStatsWrites.write(statsOwner, async session => {
          const current = await this.db.games.findOne({ userId, gameId: game.gameId }, {
            projection: { _id: 1, _deleted: 1, _deletionPending: 1, excluded: 1, ...FINGERPRINT_SEATS,
              ...(teamPulseId ? { isResumedFromReplay: 1 } : {}) }, ...(session ? { session } : {}),
          });
          if (current?._deleted || current?._deletionPending) throw require("../util/deletedGames").gameDeletedError();
          const previousId = current?.opponent?.pulseId;
          const corrected = teamPulseId && typeof previousId === "string" && previousId && previousId !== teamPulseId;
          const updated = await this.db.games.updateOne(
            {
              userId,
              gameId: game.gameId,
              ...(corrected ? { "opponent.pulseId": previousId } : {}),
              _deleted: { $ne: true },
              _deletionPending: { $ne: true },
              $or: [
                { _opponentBuildOrderWriteLease: { $exists: false } },
                { "_opponentBuildOrderWriteLease.leaseUntil": { $lte: now } },
                { "_opponentBuildOrderWriteLease.leaseUntil": { $exists: false } },
              ],
            },
            withUpdatedAt(corrected ? replaceTeamOpponent(update) : update),
            ...sessionArgs(session),
          );
          if (corrected && updated.matchedCount > 0 && !current?.excluded && !current?.isResumedFromReplay) {
            // Read our own game change and repair both derived rows in the
            // same transaction. Ordinary retries still only refresh metadata.
            const opponents = new OpponentRecount(this.db, fence);
            await opponents.recount(userId, previousId, session);
            await opponents.recount(userId, teamPulseId, session);
          }
          if (updated.matchedCount > 0 || updated.upsertedCount > 0) return { result: updated, current, excluded: current?.excluded === true };
          const existing = await this.db.games.findOne(
            { userId, gameId: game.gameId },
            { projection: { _id: 1, _deleted: 1, _deletionPending: 1 }, ...(session ? { session } : {}) },
          );
          if (existing?._deleted || existing?._deletionPending) throw require("../util/deletedGames").gameDeletedError();
          if (!existing) {
            const inserted = await this.db.games.updateOne(
              { userId, gameId: game.gameId },
              withUpdatedAt(update),
              { upsert: true, ...(session ? { session } : {}) },
            );
            return { result: inserted, current, excluded: false };
          }
          return null;
        }, { selection: { gameIds: [game.gameId] } });
        if (attempt) {
          res = attempt.result;
          excluded = attempt.excluded;
          if (!excluded) await markFingerprintUpload(this.db, attempt.current, slimSet, options?.fingerprintBatch);
          break;
        }
        if (Date.now() >= leaseDeadline) throw opponentBuildOrderBusyError();
        await wait(50);
      }
      this._sessionResolutionGate.invalidate(userId);
      return {
        created: res.upsertedCount === 1,
        customBuildRevision,
        excluded,
        spatial: slimSet.spatial,
      };
    });
  }

  /**
   * Quarantine a replay produced by SC2's "resume from replay" feature.
   * Existing rows are patched in place so their original display metadata is
   * preserved. Alias ids are marked only when they already belong to this
   * user; the current marker row is the sole id that may be inserted.
   *
   * @param {string} userId
   * @param {{gameId: string, date: string | Date, resumedReplayGameIds?: string[]} & Record<string, any>} game
   * @param {import('./gameStatsWrites').GameStatsOwner} [admissionOwner]
   * @returns {Promise<{
   *   created: boolean,
   *   newlyFlaggedExisting: number,
   *   gameIds: string[],
   * }>}
   */
  async quarantineResumedReplay(userId, game, admissionOwner) {
    const statsOwner = admissionOwner || await this.gameStatsWrites.capture(userId);
    if (statsOwner.userId !== userId) throw Object.assign(new Error("game_stats_owner_unavailable"), { code: "game_stats_owner_unavailable", status: 503 });
    const deleted = await this.db.games.findOne({ userId, gameId: String(game.gameId), $or: [{ _deleted: true }, { _deletionPending: true }] }, { projection: { _id: 1 } });
    if (deleted) throw require("../util/deletedGames").gameDeletedError();
    if (!game || !game.gameId) throw new Error("gameId required");
    const date = game.date instanceof Date ? game.date : new Date(game.date);
    if (Number.isNaN(date.getTime())) throw new Error("invalid game.date");

    const currentId = String(game.gameId);
    const aliases = Array.isArray(game.resumedReplayGameIds)
      ? game.resumedReplayGameIds
      : [];
    const gameIds = Array.from(
      new Set(
        [currentId, ...aliases]
          .map((id) => String(id || "").trim().slice(0, 200))
          .filter(Boolean),
      ),
    ).slice(0, 51);

    /** @type {Record<string, any>} */
    const insert = { userId, gameId: currentId, date };
    for (const key of [
      "startedAt",
      "result",
      "myRace",
      "myLadderRace",
      "myBuild",
      "map",
      "durationSec",
      "macroScore",
      "apm",
      "spq",
      "myToonHandle",
      "playerCount",
      "matchFormat",
      "isLadderGame",
      "gameVersion",
      "gameBuild",
      "opponent",
    ]) {
      if (game[key] !== undefined) insert[key] = game[key];
    }
    // Layouts are generated from verified backups on the server only.
    if (insert.opponent && typeof insert.opponent === "object") {
      insert.opponent = { ...insert.opponent };
      delete insert.opponent.fullGroupLayout;
    }
    // A marker is not an analysis replacement. Existing stamps survive via
    // $setOnInsert, and a new marker must not manufacture parse provenance.
    // A brand-new marker was never counted competitively, so it must not
    // generate a compensating decrement. Existing rows were marked pending
    // by the transition below and $setOnInsert leaves that state untouched.
    insert.isResumedFromReplay = true;
    insert.resumedReplayCounterRepairPending = false;
    insert.resumedReplayMmrRepairPending = false;
    insert.resumedReplayBoundaryRepairPending = false;
    insert._customBuildRevision = crypto.randomUUID();
    stampVersion(insert, COLLECTIONS.GAMES);
    // Ensure the current id exists before transitioning competitive rows. If
    // an old agent races this marker and inserts the same id first, its row is
    // now visible to the transition below. If this upsert wins, the inserted
    // audit-only row is already quarantined and correctly has no repair work.
    return gameWrite(this.userRevision, userId, async () => {
      const result = await this.gameStatsWrites.write(statsOwner, async session => {
      const current = await this.db.games.findOne({ userId, gameId: currentId, $or: [{ _deleted: true }, { _deletionPending: true }] }, { projection: { _id: 1 }, ...(session ? { session } : {}) });
      if (current) throw require("../util/deletedGames").gameDeletedError();
      const ensured = await this.db.games.updateOne(
        { userId, gameId: currentId },
        {
          $setOnInsert: { ...insert, createdAt: new Date() },
        },
        { upsert: true, ...(session ? { session } : {}) },
      );

      // Existing competitive rows need durable repair work for three cached
      // surfaces. Persist every work item on the game in the SAME transition
      // that makes the quarantine flag sticky. A retry can therefore finish a
      // partially-completed repair without relying on an in-memory date list.
      const mmrRepairToken = crypto.randomUUID();
      const marked = await this.db.games.updateMany(
        {
          userId,
          gameId: { $in: gameIds },
          isResumedFromReplay: { $ne: true },
        },
        withUpdatedAt({
          $set: {
            isResumedFromReplay: true,
            _schemaVersion: expectedVersion(COLLECTIONS.GAMES),
            _customBuildRevision: crypto.randomUUID(),
            resumedReplayCounterRepairPending: true,
            resumedReplayMmrRepairPending: true,
            resumedReplayMmrRepairToken: mmrRepairToken,
            resumedReplayBoundaryRepairPending: true,
          },
          $unset: {
            _customBuildReclassify: "",
            _customBuildClassificationSequence: "",
            _customBuildSlug: "",
            _customOpponentStrategySlug: "",
            _opponentBuildOrderWriteLease: "",
            resumedReplayCounterRepairedAt: "",
            resumedReplayMmrRepairedAt: "",
            resumedReplayBoundaryRepairedAt: "",
          },
        }),
        ...sessionArgs(session),
      );

      return {
        created: ensured.upsertedCount === 1,
        newlyFlaggedExisting: Number(marked.matchedCount || 0),
        gameIds,
      };
      }, { selection: { gameIds } });
      this._sessionResolutionGate.invalidate(userId);
      if (result.newlyFlaggedExisting) await markFingerprintGames(this.db, userId, gameIds);
      return result;
    });
  }

  /**
   * Page games by date, newest first. Optional opponent filter.
   *
   * @param {string} userId
   * @param {{limit?: number, before?: Date, oppPulseId?: string}} [opts]
   */
  async list(userId, opts = {}) {
    const limit = clampLimit(opts.limit, LIMITS.GAMES_LIST_DEFAULT);
    /** @type {Record<string, any>} */
    const filter = { userId, ...STATS_GAME_MATCH, isResumedFromReplay: { $ne: true } };
    if (opts.oppPulseId) filter.oppPulseId = opts.oppPulseId;
    if (opts.before instanceof Date && !Number.isNaN(opts.before.getTime())) {
      filter.date = { $lt: opts.before };
    }
    const items = await this.db.games
      .find(filter, {
        projection: PUBLIC_GAME_PROJECTION,
      })
      .sort({ date: -1 })
      .limit(limit + 1)
      .toArray();
    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    const nextBefore = hasMore ? page[page.length - 1].date : null;
    return { items: page.map(withOwnerBuildFlags), nextBefore };
  }

  /** @param {string} userId @param {string} gameId
   * @param {Parameters<typeof ownedGameNeighbors>[3]} [opts] */
  async neighbors(userId, gameId, opts = {}) {
    return ownedGameNeighbors(this.db, userId, gameId, opts);
  }

  /**
   * Cursor-page the complete-history rows consumed by Daily Pulse and Arcade.
   *
   * This intentionally does not reuse `list()`: that endpoint returns every
   * slim-row field and historically allowed a 20,000-row response. During a
   * Full Resync, one dashboard visit could therefore make Node hold the Mongo
   * result, the JSON string and ingest bodies at the same time. Here each
   * response is capped at 2,000 rows and projected to the exact analysis
   * fields. The browser follows the opaque cursor up to the existing 20,000
   * corpus ceiling, preserving every current card/Arcade calculation while
   * bounding API memory for each concurrent user.
   *
   * The cursor preserves the raw BSON date type/value and includes `_id` as a
   * deterministic tie-breaker. Historical imports may carry ISO strings,
   * numeric epochs, or null instead of BSON Dates; pagination follows Mongo's
   * Date -> string -> number -> null descending type order without coercion.
   *
   * @param {string} userId
   * @param {{limit?: number, cursor?: string, signal?: AbortSignal}} [opts]
   * @returns {Promise<{items: object[], nextCursor: string|null}>}
   */
  async listAnalysisCorpus(userId, opts = {}) {
    if (opts.signal && opts.signal.aborted) throw analysisCorpusAbortError();
    const limit = clampAnalysisLimit(opts.limit);
    const cursor = decodeAnalysisCursor(opts.cursor);
    /** @type {Record<string, any>} */
    const filter = { userId, ...STATS_GAME_MATCH, isResumedFromReplay: { $ne: true } };
    if (cursor) {
      filter.$or = analysisCursorLowerBranches(cursor);
    }

    /** @type {Array<Record<string, any>>} */
    const rows = await this.db.games
      .find(filter, {
        projection: ANALYSIS_GAME_PROJECTION,
        ...(opts.signal ? { signal: opts.signal } : {}),
      })
      .sort({ date: -1, _id: -1 })
      .limit(limit + 1)
      .toArray();
    if (opts.signal && opts.signal.aborted) throw analysisCorpusAbortError();
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map(serializeAnalysisGame),
      nextCursor: hasMore && last
        ? encodeAnalysisCursor(last.date, last._id)
        : null,
    };
  }

  /**
   * @param {string} userId
   * @param {string} gameId
   */
  async get(userId, gameId) {
    const row = await this.db.games.findOne(
      { userId, gameId, _deleted: { $ne: true }, _deletionPending: { $ne: true } },
      {
        projection: PUBLIC_GAME_PROJECTION,
      },
    );
    return row ? withOwnerBuildFlags(row) : null;
  }

  /**
   * Fetch a bounded, explicit set of games in the caller's order.
   *
   * The opponent dossier can merge several SC2Pulse identities into one
   * visible history, so filtering that history by one opponent id is not
   * sufficient.  A single `$in` query keeps the VOD batch endpoint exact
   * without turning a 1,000-row dossier into 1,000 database round trips.
   *
   * @param {string} userId
   * @param {string[]} gameIds
   * @returns {Promise<Array<Record<string, any>>>}
   */
  async findMany(userId, gameIds) {
    const ids = Array.from(
      new Set(
        (Array.isArray(gameIds) ? gameIds : [])
          .map((id) => String(id || "").trim().slice(0, 200))
          .filter(Boolean),
      ),
    ).slice(0, 1000);
    if (ids.length === 0) return [];

    const rows = await this.db.games
      .find(
        {
          userId,
          gameId: { $in: ids },
          ...LIVE_GAME_MATCH,
          isResumedFromReplay: { $ne: true },
        },
        {
          projection: PUBLIC_GAME_PROJECTION,
        },
      )
      .toArray();
    const byId = new Map(rows.map((row) => [String(row.gameId), row]));
    /** @type {Array<Record<string, any>>} */
    const ordered = [];
    for (const id of ids) {
      const row = byId.get(id);
      if (row) ordered.push(withOwnerBuildFlags(row));
    }
    return ordered;
  }

  /**
   * Which of ``gameIds`` already have a row for this user.
   *
   * Upload clients (the in-browser importer) ask this before parsing so a
   * re-selected replay folder skips work the server already holds. Unlike
   * ``findMany`` it deliberately INCLUDES quarantined resume-from-replay rows:
   * those are stored too, and re-uploading them would only repeat the
   * quarantine. The query is covered by the unique ``{userId, gameId}``
   * index and projects nothing but the id. Callers bound and dedupe the
   * input (the route caps it at ``LIMITS.GAMES_EXISTS_MAX_IDS``).
   *
   * Example:
   *   await games.existingGameIds("u1", ["a", "b"]) // -> ["b"] when only b exists
   *
   * @param {string} userId
   * @param {string[]} gameIds
   * @returns {Promise<string[]>} matching ids, in no particular order
   */
  async existingGameIds(userId, gameIds) {
    const ids = Array.isArray(gameIds)
      ? gameIds.filter((id) => typeof id === "string" && id.length > 0)
      : [];
    if (ids.length === 0) return [];
    const rows = await this.db.games
      .find(
        { userId, gameId: { $in: ids } },
        { projection: { _id: 0, gameId: 1 } },
      )
      .toArray();
    return rows.map((row) => String(row.gameId));
  }

  /** Signed-in browser opt-in only. The ordinary existence check remains
   * covered by the userId/gameId index.
   * @param {string} userId @param {string[]} gameIds */
  async staleFingerprintIds(userId, gameIds) {
    if (!gameIds.length) return [];
    const rows = await this.db.games.find({
      ...STALE_FINGERPRINT, userId, gameId: { $in: gameIds },
      myToonHandle: { $type: "string" }, "opponent.pulseId": { $type: "string" },
    }, { projection: { _id: 0, gameId: 1 }, maxTimeMS: 2000 }).toArray();
    return rows.map((row) => String(row.gameId));
  }

  /** Metadata repair only. The caller validates the batch before dispatch.
   * Keep owner deletion fences, revision and stats transactions intact.
   * @param {string} userId @param {Record<string,any>[]} games */
  async refreshFingerprints(userId, games) {
    const owner = await this.gameStatsWrites.capture(userId);
    const gameIds = games.map((game) => game.gameId);
    const ops = games.map((game) => fingerprintRefreshOperation(userId, game));
    const result = await gameWrite(this.userRevision, userId, () =>
      this.gameStatsWrites.write(owner, (session) =>
        this.db.games.bulkWrite(ops, { ...(session ? { session } : {}), ordered: true }),
      { selection: { gameIds } }), (write) => write.modifiedCount > 0);
    // All seats are pinned by the update filters. On a partial match,
    // recover them from the owner's records rather than unmodified inputs.
    if (result.modifiedCount === games.length && games.length) {
      await markFingerprintChanges(this.db, ...games.map(row => ({
        myToonHandle: row.myToonHandle, myRace: row.myRace,
        opponent: { race: row.opponent.race, pulseId: row.opponent.toonHandle },
      })));
    } else if (result.modifiedCount > 0) await markFingerprintGames(this.db, userId, gameIds);
    return result.modifiedCount;
  }

  /**
   * @param {string} userId
   * @returns {Promise<{total: number, latest: Date|null}>}
   */
  async stats(userId) {
    const competitive = { userId, ...STATS_GAME_MATCH, isResumedFromReplay: { $ne: true } };
    const total = await this.db.games.countDocuments(competitive);
    const latest = await this.db.games
      .find(competitive, { projection: { date: 1, _id: 0 } })
      .sort({ date: -1 })
      .limit(1)
      .toArray();
    return { total, latest: latest[0]?.date || null };
  }

  /**
   * Progress for the one-time original-replay archive backfill.
   *
   * Parsed game rows existed before SC2 Tools retained the source
   * ``.SC2Replay`` file.  A completed archive upload stamps the
   * server-owned ``replayFile.storedAt`` marker on that same row.  Keeping
   * this query in GamesService gives both the dashboard doctor and the
   * desktop agent one authoritative answer without listing game IDs or
   * exposing object-store details.
   *
   * @param {string} userId
   * @returns {Promise<{
   *   totalGames: number,
   *   archivedGames: number,
   *   missingGames: number,
   *   archiveComplete: boolean,
   * }>}
   */
  async replayArchiveStatus(userId) {
    const [totalGames, archivedGames] = await Promise.all([
      this.db.games.countDocuments({
        userId,
        isResumedFromReplay: { $ne: true },
      }),
      this.db.games.countDocuments({
        userId,
        isResumedFromReplay: { $ne: true },
        "replayFile.storedAt": { $exists: true },
      }),
    ]);
    const missingGames = Math.max(0, totalGames - archivedGames);
    return {
      totalGames,
      archivedGames,
      missingGames,
      archiveComplete: missingGames === 0,
    };
  }

  /**
   * Return the server-owned original-replay marker for a bounded set of
   * accepted game IDs. The ingest route attaches these identities to its
   * response so an agent performing a Full Re-sync can skip the per-file
   * prepare round trip after the route verifies that the R2 object exists.
   *
   * This is deliberately one projected query for the whole accepted batch.
   * Object keys, upload nonces, and credentials never leave the service; the
   * hash and size are the same safe identity fields used by prepareUpload.
   * A malformed legacy marker is treated as unavailable so the normal
   * prepare/verify flow repairs it.
   *
   * @param {string} userId
   * @param {string[]} gameIds
   * @returns {Promise<Map<string, {
   *   available: boolean,
   *   sizeBytes?: number,
   *   sha256?: string,
   *   storedAt?: Date|string,
   * }>>}
   */
  async replayArchiveMarkers(userId, gameIds) {
    const ids = Array.from(
      new Set(
        (Array.isArray(gameIds) ? gameIds : [])
          .filter((gameId) => typeof gameId === "string" && gameId),
      ),
    );
    /** @type {Map<string, {
     *   available: boolean,
     *   sizeBytes?: number,
     *   sha256?: string,
     *   storedAt?: Date|string,
     * }>} */
    const markers = new Map(
      ids.map((gameId) => [gameId, { available: false }]),
    );
    if (ids.length === 0) return markers;

    const rows = await this.db.games.find(
      { userId, gameId: { $in: ids } },
      {
        projection: {
          _id: 0,
          gameId: 1,
          "replayFile.storedAt": 1,
          "replayFile.sizeBytes": 1,
          "replayFile.sha256": 1,
        },
      },
    ).toArray();
    for (const row of rows) {
      const marker = row && row.replayFile;
      const sizeBytes = Number(marker && marker.sizeBytes);
      const sha256 = String((marker && marker.sha256) || "").toLowerCase();
      if (
        !row
        || typeof row.gameId !== "string"
        || !marker
        || !marker.storedAt
        || !Number.isSafeInteger(sizeBytes)
        || sizeBytes < 4
        || !/^[0-9a-f]{64}$/.test(sha256)
      ) {
        continue;
      }
      markers.set(row.gameId, {
        available: true,
        sizeBytes,
        sha256,
        storedAt: marker.storedAt,
      });
    }
    return markers;
  }

  /**
   * Distinct ``myToonHandle`` values across every game the user has
   * uploaded — i.e. every SC2 ladder identity the agent has seen them
   * play on. Used by the Settings → Profile UI to surface "auto-
   * detected" pulse IDs the user can one-click add to their profile,
   * and by the games-ingest path to backfill ``users.pulseIds``
   * automatically.
   *
   * Sorted by most-recent-use first so the streamer's currently-active
   * ladder identity is at the top of the suggestions list. Capped at
   * ``limit`` (default 20) to match the user-doc array bound.
   *
   * @param {string} userId
   * @param {number} [limit=20]
   * @returns {Promise<string[]>}
   */
  async distinctMyToonHandles(userId, limit = 20) {
    const pipeline = [
      {
        $match: {
          userId,
          ...LIVE_GAME_MATCH,
          isResumedFromReplay: { $ne: true },
          myToonHandle: { $exists: true, $type: "string", $ne: "" },
        },
      },
      {
        $group: {
          _id: "$myToonHandle",
          lastSeen: { $max: "$date" },
        },
      },
      { $sort: { lastSeen: -1 } },
      { $limit: Math.max(1, Math.min(limit, 50)) },
    ];
    const rows = await this.db.games.aggregate(pipeline).toArray();
    return rows
      .map((r) => (typeof r._id === "string" ? r._id.trim() : ""))
      .filter((s) => s.length > 0);
  }

  /**
   * Active session aggregate — wins, losses, total game count, and an
   * MMR delta when the agent has populated ``myMmr`` on the game rows.
   *
   * Used by the hosted OBS overlay's session-record widget. The widget
   * must work whether or not the local agent is currently posting
   * pre/post-game live events: as long as games are landing in the
   * cloud (via the agent's normal upload path) we can derive the
   * session card directly here.
   *
   * A session is the most recent play burst, ending after more than
   * four hours without a recorded game. It survives midnight in every
   * timezone so an active stream keeps its W-L, streak and MMR anchor.
   * The legacy method name and timezone argument remain compatible
   * with overlay clients; timezone no longer defines a reset boundary.
   *
   * The candidate query stays bounded to 14 days, also supplying the
   * recent-MMR fallback when the active session has no ranked games.
   *
   * @param {string} userId
   * @param {string} [timezone] IANA tz, defaults to UTC
   * @param {{refreshCurrentMmr?: boolean, reuseRecent?: boolean}} [opts]
   * @returns {Promise<{
   *   wins: number,
   *   losses: number,
   *   games: number,
   *   mmrStart?: number,
   *   mmrCurrent?: number,
   *   league?: string,
   *   region?: string,
   *   sessionStartedAt?: string,
   *   streak?: { kind: 'win'|'loss', count: number },
   * }>}
   */
  async todaySession(userId, timezone, opts = {}) {
    const tz = pickTimezone(timezone);
    const lease = this.sessionPolicy?.lease(userId);
    const result = await this._sessionResolutionGate.resolve(
      userId,
      tz,
      opts,
      () => this._computeTodaySession(userId, tz, opts),
    );
    if (lease) this.sessionPolicy?.assertCurrent(lease);
    return result;
  }

  /** Private process lease, captured before resolution and asserted by emitters.
   * No lease or callback is attached to the public session DTO.
   * @param {string} userId @returns {(()=>void)|null} */
  sessionPublicationGuard(userId) {
    const policy = this.sessionPolicy;
    if (!policy) return null;
    const lease = policy.lease(userId);
    return () => policy.assertCurrent(lease);
  }

  /** Capacity-only view used by the process runtime monitor. */
  capacitySnapshot() {
    return this._sessionResolutionGate.capacitySnapshot();
  }

  /**
   * Uncached implementation behind the bounded session-resolution gate.
   * @private
   * @param {string} userId
   * @param {string} _timezone retained for compatibility
   * @param {{refreshCurrentMmr?: boolean, reuseRecent?: boolean}} [opts]
   */
  async _computeTodaySession(userId, _timezone, opts = {}) {
    // Read the user profile up front so we can use ``region``,
    // ``pulseId``, AND the agent-pinged ``lastKnownMmr`` in the same
    // flow — the SC2Pulse fallbacks below depend on ``pulseId`` being
    // present, and the sticky-MMR tier just below depends on
    // ``lastKnownMmr``.
    /**
     * @type {{
     *   region?: string,
     *   pulseId?: string,
     *   pulseIds?: string[],
     *   lastKnownMmr?: number,
     *   lastKnownMmrRegion?: string,
     *   sessionAnchorAt?: string,
     *   sessionGapMinutes?: number|null,
     * }}
     */
    let profile = {};
    if (this.users) {
      try {
        profile = (await this.users.getProfile(userId)) || {};
      } catch (error) {
        // The persisted session reset anchor is authoritative. A failed read
        // cannot safely fall back to a pre-reset record.
        throw error;
      }
    }
    const policy = this.sessionPolicy ? await this.sessionPolicy.resolve(userId, {
      storedGapMinutes: profile.sessionGapMinutes,
      ownerKnown: Object.prototype.hasOwnProperty.call(profile, "sessionGapMinutes"),
    }) : null;
    // Use one clock snapshot for both the query and inactivity walk.
    // A future-dated replay must not keep a session alive or replace
    // the current play burst with games that have not happened yet.
    const nowMs = Date.now();
    const anchorMs = typeof profile.sessionAnchorAt === "string" ? Date.parse(profile.sessionAnchorAt) : NaN;
    const sessionAnchor = Number.isFinite(anchorMs) ? anchorMs : null;
    const now = new Date(nowMs);
    const cutoff = new Date(nowMs - 14 * 24 * 60 * 60 * 1000);
    const rows = await this.db.games
      .find(
        {
          userId,
          ...STATS_GAME_MATCH,
          date: { $gte: cutoff, $lte: now },
          isResumedFromReplay: { $ne: true },
        },
        {
          projection: {
            _id: 0,
            result: 1,
            date: 1,
            gameId: 1,
            "opponent.race": 1,
            myMmr: 1,
            // Streamer's own toon handle. Lets the Tier-3 SC2Pulse
            // fallback resolve their CURRENT 1v1 ladder rating when no
            // game in their history carries `myMmr` and they haven't
            // pasted a numeric pulseId into Settings → Profile.
            myToonHandle: 1,
            // ``opponent.toonHandle`` is "<region>-S<season>-<realm>-<id>".
            // The first segment (1=NA, 2=EU, 3=KR/TW, 5=CN, 6=SEA) is
            // a reliable region hint when the user profile hasn't been
            // filled in.
            "opponent.toonHandle": 1,
          },
        },
      )
      .sort({ date: 1 })
      .toArray();
    let wins = 0;
    let losses = 0;
    let games = 0;
    /** @type {number|undefined} */
    let mmrStart;
    /** @type {number|undefined} */
    let mmrCurrent;
    /** @type {string|undefined} */
    let currentLeague;
    /** @type {number|undefined} */
    let lastKnownMmr;
    /** @type {string|undefined} */
    let sessionStartedAt;
    /** @type {string|undefined} */
    let lastKnownToonHandle;
    /** @type {string|undefined} */
    let lastKnownMyToonHandle;
    /** @type {string|undefined} */
    let lastKnownMmrToonHandle;
    /** @type {Array<'win'|'loss'>} */
    const sessionResults = [];
    /**
     * Recent games, in chronological order, captured as a list before
     * the W-L roll-up. We can't accumulate stats inline because the
     * 4-hour-inactivity reset below has to look at the LAST game's
     * timestamp to decide whether the active session is empty (streamer
     * walked away) or runs back through earlier games (continuous
     * grind). The lastKnownMmr / toon-handle fallbacks below still need
     * a single pass over the full 14-day window though, so the loop
     * itself stays — we collect the candidate matches before the gap walk
     * instead of folding them into wins/losses immediately.
     *
     * ``region`` is the ladder the game was played on, inferred from the
     * streamer's own toon handle (falling back to the opponent's — both
     * players sit on the same regional ladder in matchmade games), or
     * ``null`` for legacy rows that carry neither handle and for PTR
     * games (no SC2Pulse ladder). It feeds the cross-region MMR guard
     * below.
     *
     * @type {Array<{ ts: Date, result: string, myMmr: number, region: string|null }>}
     */
    const sessionCandidates = [];
    for (const { game: row } of ordered(rows)) {
      const date = row.date instanceof Date ? row.date : new Date(row.date);
      if (Number.isNaN(date.getTime())) continue;
      const my = Number(row.myMmr);
      const myToon = row.myToonHandle;
      // Track the most recent known MMR across the whole window so the
      // session widget can render a meaningful number even on days
      // where the streamer hasn't queued yet. Rows are pre-sorted asc
      // so the last assignment wins. Snap the row's myToonHandle alongside
      // so the region label downstream matches the MMR source — without
      // this, a multi-region streamer whose latest game is on NA but
      // whose latest MMR-bearing game was on EU would see "NA <EU MMR>".
      if (Number.isFinite(my)) {
        lastKnownMmr = my;
        if (typeof myToon === "string" && myToon.length > 0) {
          lastKnownMmrToonHandle = myToon;
        }
      }
      const toon = row.opponent && row.opponent.toonHandle;
      if (typeof toon === "string" && toon.length > 0) {
        lastKnownToonHandle = toon;
      }
      if (typeof myToon === "string" && myToon.length > 0) {
        lastKnownMyToonHandle = myToon;
      }
      if (sessionAnchor !== null && date.getTime() < sessionAnchor) continue;
      sessionCandidates.push({
        ts: date,
        result: String(row.result || ""),
        myMmr: my,
        region:
          (typeof myToon === "string" ? ladderRegionFromToonHandle(myToon) : null) ||
          (typeof toon === "string" ? ladderRegionFromToonHandle(toon) : null) ||
          null,
      });
    }
    // 4-hour-inactivity reset. The active session is the most recent
    // contiguous run of games where no game-to-game gap exceeds
    // INACTIVITY_THRESHOLD_MS. If the streamer's most recent game is
    // itself older than the threshold the active session is empty —
    // the widget should not keep showing late-evening W-L past dawn
    // when the streamer has clearly stepped away. A long break
    // (e.g. morning warm-up, 5h pause, afternoon grind) splits the
    // same way: only the post-break games count.
    //
    // Midnight is not a break: include the previous day's games when
    // play continues, even before the first post-midnight replay arrives.
    const INACTIVITY_THRESHOLD_MS = (policy?.gapMinutes ?? 240) * 60_000;
    let activeStart = sessionCandidates.length;
    if (sessionCandidates.length > 0) {
      const lastTs = sessionCandidates[sessionCandidates.length - 1].ts.getTime();
      if (nowMs - lastTs <= INACTIVITY_THRESHOLD_MS) {
        activeStart = sessionCandidates.length - 1;
        for (let i = sessionCandidates.length - 2; i >= 0; i -= 1) {
          const gap =
            sessionCandidates[i + 1].ts.getTime() - sessionCandidates[i].ts.getTime();
          if (gap > INACTIVITY_THRESHOLD_MS) break;
          activeStart = i;
        }
      }
    }
    // Cross-region MMR guard. MMR is per-ladder: a streamer who plays
    // EU in the morning and switches to NA in the afternoon has TWO
    // independent ratings, and diffing "first EU MMR → last NA MMR"
    // produced nonsense deltas (a real report: "+400 MMR" that was
    // entirely a server switch). The session's net MMR must therefore
    // be computed within a single ladder: the one the streamer is
    // playing NOW, i.e. the region of the LATEST MMR-bearing game in
    // the active session. mmrStart re-anchors to the first game of the
    // active session ON THAT REGION, and games on any other known
    // region can neither anchor nor update the pair. Unknown-region
    // rows (legacy data with no toon handles) are excluded too when
    // the current region IS known — a possibly-foreign baseline is
    // worse than a conservative ±0. Only when the latest MMR-bearing
    // game itself has no region info (pure-legacy data) does the old
    // region-blind behavior apply, so pre-handle history keeps working.
    // W-L/streak stay region-blind on purpose: the streamer did play
    // those games in this session, whatever the server.
    /** @type {string|null} */
    let mmrRegion = null;
    for (let i = sessionCandidates.length - 1; i >= activeStart; i -= 1) {
      const g = sessionCandidates[i];
      if (Number.isFinite(g.myMmr)) {
        mmrRegion = g.region;
        break;
      }
    }
    for (let i = activeStart; i < sessionCandidates.length; i += 1) {
      const g = sessionCandidates[i];
      games += 1;
      if (sessionStartedAt === undefined) sessionStartedAt = g.ts.toISOString();
      const r = g.result.toLowerCase();
      if (r === "victory" || r === "win") {
        wins += 1;
        sessionResults.push("win");
      } else if (r === "defeat" || r === "loss") {
        losses += 1;
        sessionResults.push("loss");
      }
      if (
        Number.isFinite(g.myMmr) &&
        (mmrRegion === null || g.region === mmrRegion)
      ) {
        if (mmrStart === undefined) mmrStart = g.myMmr;
        mmrCurrent = g.myMmr;
      }
    }
    /**
     * Resolution path — tagged so logs and tests can compare without
     * scraping a free-text reason field.
     *
     *   ``games_today``     — active-session MMR (legacy diagnostic label).
     *   ``games_window``    — 14-day in-memory fallback hit.
     *   ``games_anytime``   — unbounded findOne fallback hit.
     *   ``profile_sticky``  — agent's last-known-MMR ping on the user
     *                         profile. Sits between ``games_anytime``
     *                         and the SC2Pulse network calls because
     *                         it's fast (one row read) and survives
     *                         the games collection being wiped.
     *   ``pulse_multi``     — SC2Pulse queried with the union of every
     *                         id on the streamer's profile (``pulseIds``
     *                         array + the legacy single-string ``pulseId``
     *                         + the most recent game's ``myToonHandle``)
     *                         in one batched call; the most-recently-
     *                         played team across the union wins. This
     *                         current rating overrides stored game-time
     *                         MMR when it resolves.
     *   ``pulse_pulseid`` / ``pulse_toon`` — single-id legacy paths.
     *                         Only fire when the injected pulseMmr
     *                         service hasn't been upgraded to
     *                         ``getCurrentMmrForAny`` (older unit-test
     *                         stubs); production always takes the
     *                         ``pulse_multi`` branch.
     *   ``unresolved``      — every tier missed; widget paints ``—``.
     *
     * @type {'games_today'|'games_window'|'games_anytime'|'profile_sticky'|'pulse_multi'|'pulse_pulseid'|'pulse_toon'|'unresolved'|'none'}
     */
    let mmrSource = mmrCurrent !== undefined ? "games_today" : "none";
    // Tier-1 fallback: no active-session game carried MMR — surface
    // the most recent MMR from the 14-day window.
    if (mmrCurrent === undefined && lastKnownMmr !== undefined) {
      mmrCurrent = lastKnownMmr;
      mmrSource = "games_window";
    }
    // Tier-2 fallback: nothing in the last 14 days carried MMR. Reach
    // back to the most recent game ever that did so the session widget
    // still renders a number for streamers whose recent week was
    // unranked. Cheap one-row lookup; only runs when the in-memory
    // pass missed.
    if (mmrCurrent === undefined) {
      try {
        const newest = await this.db.games.findOne(
          {
            userId,
            isResumedFromReplay: { $ne: true },
            myMmr: { $exists: true, $type: "number" },
            date: { $lte: now },
          },
          {
            projection: { _id: 0, myMmr: 1 },
            sort: { date: -1 },
          },
        );
        const m = newest ? Number(newest.myMmr) : NaN;
        if (Number.isFinite(m)) {
          mmrCurrent = m;
          mmrSource = "games_anytime";
        }
      } catch {
        // findOne failure is non-fatal — leave mmrCurrent undefined
        // and let the renderer fall back to its placeholder.
      }
    }
    // Sticky-MMR tier: the agent pings a focused
    // ``POST /v1/me/last-mmr`` on every successfully-parsed replay,
    // so this profile field carries the most recent MMR even when
    // the games collection has nothing usable (e.g. all 18 of a
    // streamer's lifetime rows pre-date the v0.5.6 extraction fix).
    // Cheaper than SC2Pulse (no network round-trip) so it sits
    // before the pulse_* tiers in the fallback chain.
    if (
      mmrCurrent === undefined &&
      typeof profile.lastKnownMmr === "number" &&
      Number.isFinite(profile.lastKnownMmr)
    ) {
      mmrCurrent = profile.lastKnownMmr;
      mmrSource = "profile_sticky";
    }
    /** @type {string|undefined} */
    let pulseRegion;
    // Build the union of every pulse identifier we know about for this
    // user: every chip from ``users.pulseIds`` (multi-region accounts,
    // historical toons), the legacy single-string ``pulseId`` field
    // (mirrored to ``pulseIds[0]`` but kept for unmigrated docs), and
    // the streamer's own ``myToonHandle`` from the most recent game
    // (so a streamer who has zero saved chips still resolves).
    /** @type {string[]} */
    const pulseIdsUnion = [];
    const pulseIdsSeen = new Set();
    /** @type {(raw: unknown) => void} */
    const pushPulseId = (raw) => {
      if (typeof raw !== "string") return;
      const trimmed = raw.trim();
      if (!trimmed || pulseIdsSeen.has(trimmed)) return;
      pulseIdsSeen.add(trimmed);
      pulseIdsUnion.push(trimmed);
    };
    if (Array.isArray(profile.pulseIds)) {
      for (const id of profile.pulseIds) pushPulseId(id);
    }
    pushPulseId(profile.pulseId);
    pushPulseId(lastKnownMyToonHandle);
    // Pin SC2Pulse's region selection to wherever the streamer actually
    // played most recently. The toon-handle byte from the most recent
    // game (1=NA, 2=EU, 3=KR/TW, 5=CN, 6=SEA) is the strongest signal
    // — it's "where the last replay landed" — and stops a multi-region
    // profile from pinning to a stale account on the wrong ladder when
    // SC2Pulse's lastPlayed for that account happens to be more recent
    // than the streamer's current grind. Profile.region (what the user
    // typed into Settings) is the next-best fallback. As a last resort
    // before letting SC2Pulse's global lastPlayed sort decide, we scan
    // the user's pulseIds union for any toon-handle entry — that gives
    // a cold-start lookup (right after API restart, no recent game seen
    // yet) a region anchor instead of letting a long-stale KR account
    // win on raw timestamp. A PTR handle (``98-``) is never an anchor:
    // SC2Pulse has no PTR ladder, so a PTR game falls through to the
    // next signal instead of pulling the pin off the streamer's ladder.
    /** @type {string|undefined} */
    let preferredRegion;
    if (lastKnownMyToonHandle) {
      const inferred = ladderRegionFromToonHandle(lastKnownMyToonHandle);
      if (inferred) preferredRegion = inferred;
    }
    if (!preferredRegion && typeof profile.region === "string" && profile.region) {
      preferredRegion = normaliseRegionLabel(profile.region);
    }
    if (!preferredRegion) {
      for (const candidate of pulseIdsUnion) {
        const inferred = ladderRegionFromToonHandle(candidate);
        if (inferred) {
          preferredRegion = inferred;
          break;
        }
      }
    }
    // Current-rating tier. Query SC2Pulse with the FULL union of saved
    // + auto-detected pulse ids in a single batched
    // call. The service picks whichever team SC2Pulse says was played
    // most recently across the entire union, biased to the streamer's
    // last-played region — so a multi-region streamer who pasted a NA
    // toon plus two stale numeric chips still sees "NA 5377" when their
    // most recent replay was on NA, instead of "KR 5377" because some
    // other Pulse account on KR was touched yesterday.
    //
    // This deliberately runs even when a stored ``myMmr`` was found.
    // Replay MMR is a historical game-time anchor; treating it as the
    // current value made the widget lag one game and permanently skipped
    // the only post-match source of truth. When Pulse misses, the stored
    // value remains as the fail-soft fallback.
    if (
      this.pulseMmr &&
      typeof this.pulseMmr.getCurrentMmrForAny === "function" &&
      pulseIdsUnion.length > 0
    ) {
      try {
        const pulseOpts = {
          ...(preferredRegion ? { preferredRegion } : {}),
          ...(opts.refreshCurrentMmr ? { forceRefresh: true } : {}),
        };
        const pulse = await this.pulseMmr.getCurrentMmrForAny(
          pulseIdsUnion,
          Object.keys(pulseOpts).length > 0 ? pulseOpts : undefined,
        );
        if (pulse && Number.isFinite(pulse.mmr)) {
          mmrCurrent = pulse.mmr;
          currentLeague = typeof pulse.league === "string" ? pulse.league : undefined;
          mmrSource = "pulse_multi";
          if (typeof pulse.region === "string" && pulse.region) {
            pulseRegion = pulse.region;
          }
        }
      } catch {
        // SC2Pulse outages or transient timeouts are non-fatal — the
        // PulseMmrService already swallows network errors and returns
        // null; this catch is belt-and-braces against a thrown error
        // bubbling out of an unfamiliar fetch implementation.
      }
    }
    // Legacy single-id current-rating path: only fires when the injected
    // pulseMmr service is a slim test stub that doesn't expose the new
    // ``getCurrentMmrForAny`` API. Production always takes the multi-id
    // branch above; this preserves the contract for older tests that
    // mock just the single-id methods.
    if (
      this.pulseMmr &&
      typeof this.pulseMmr.getCurrentMmrForAny !== "function" &&
      profile &&
      typeof profile.pulseId === "string" &&
      profile.pulseId
    ) {
      try {
        const pulse = await this.pulseMmr.getCurrentMmr(profile.pulseId);
        if (pulse && Number.isFinite(pulse.mmr)) {
          mmrCurrent = pulse.mmr;
          currentLeague = typeof pulse.league === "string" ? pulse.league : undefined;
          mmrSource = "pulse_pulseid";
          if (typeof pulse.region === "string" && pulse.region) {
            pulseRegion = pulse.region;
          }
        }
      } catch {
        // Best-effort — same fail-soft contract.
      }
    }
    if (
      this.pulseMmr &&
      mmrSource !== "pulse_pulseid" &&
      typeof this.pulseMmr.getCurrentMmrForAny !== "function" &&
      typeof this.pulseMmr.getCurrentMmrByToon === "function" &&
      lastKnownMyToonHandle
    ) {
      try {
        const pulse = await this.pulseMmr.getCurrentMmrByToon(
          lastKnownMyToonHandle,
        );
        if (pulse && Number.isFinite(pulse.mmr)) {
          mmrCurrent = pulse.mmr;
          currentLeague = typeof pulse.league === "string" ? pulse.league : undefined;
          mmrSource = "pulse_toon";
          if (typeof pulse.region === "string" && pulse.region) {
            pulseRegion = pulse.region;
          }
        }
      } catch {
        // Same fail-soft contract as the profile-pulseId branch above —
        // a SC2Pulse hiccup must never block the session payload from
        // emitting.
      }
    }
    if (mmrCurrent === undefined && mmrSource === "none") {
      mmrSource = "unresolved";
    }
    // Second layer of the cross-region guard: the pulse_* tiers above
    // can override ``mmrCurrent`` with the streamer's live ladder
    // rating. When that rating belongs to a different region than the
    // games that anchored ``mmrStart`` (preferred-region miss on a
    // multi-region profile), a delta across the pair would mix ladders
    // again — drop the anchor so consumers render the current MMR
    // without a bogus ±.
    if (
      mmrStart !== undefined &&
      mmrRegion !== null &&
      pulseRegion &&
      normaliseRegionLabel(pulseRegion) !== mmrRegion
    ) {
      mmrStart = undefined;
    }
    // One INFO line per todaySession resolve so an operator (or a
    // streamer who escalates) can grep the API log to see exactly why
    // the session widget paints "—". The cardinality is bounded by
    // (overlay sockets × ingest events × distinct timezones) so this
    // shouldn't dominate the log volume on a healthy instance.
    if (this.logger && typeof this.logger.info === "function") {
      try {
        this.logger.info(
          {
            event: "session_mmr_resolved",
            userId,
            mmrSource,
            mmrCurrent: mmrCurrent ?? null,
            hadPulseId: typeof profile.pulseId === "string" && !!profile.pulseId,
            pulseIdsCount: pulseIdsUnion.length,
            hadMyToonHandle: !!lastKnownMyToonHandle,
            todayGames: games,
          },
          "session widget MMR resolution",
        );
      } catch {
        // A misbehaving logger must never block the session emit.
      }
    }
    /**
     * @type {{
     *   wins: number, losses: number, games: number,
     *   mmrStart?: number, mmrCurrent?: number, league?: string,
     *   region?: string, sessionStartedAt?: string, sessionAnchorAt?: string,
     *   streak?: { kind: 'win'|'loss', count: number },
     * }}
     */
    const out = { wins, losses, games };
    if (sessionAnchor !== null) out.sessionAnchorAt = new Date(sessionAnchor).toISOString();
    if (mmrStart !== undefined) out.mmrStart = mmrStart;
    if (mmrCurrent !== undefined) out.mmrCurrent = mmrCurrent;
    if (currentLeague !== undefined) out.league = currentLeague;
    if (sessionStartedAt !== undefined) out.sessionStartedAt = sessionStartedAt;
    if (policy) Object.assign(out, { sessionGapMinutes: policy.gapMinutes, sessionPolicySource: policy.source, storedSessionGapMinutes: policy.storedGapMinutes });
    // Current run = consecutive same-result trail at the end of the session's
    // game list. Surfaces the SPA's "W4" / "L2" streak chip on the
    // session widget without requiring a second collection lookup.
    if (sessionResults.length > 0) {
      const last = sessionResults[sessionResults.length - 1];
      let count = 1;
      for (let i = sessionResults.length - 2; i >= 0; i -= 1) {
        if (sessionResults[i] !== last) break;
        count += 1;
      }
      if (count >= 2) out.streak = { kind: last, count };
    }
    // Region resolution — walks from "most authoritative for the
    // displayed MMR" down to "least authoritative" so the widget never
    // paints a region label that contradicts the MMR source. Earlier
    // versions put profile.region (the Settings dropdown) at the top,
    // which let a stale "kr" preference paint over an obviously-NA
    // play once SC2Pulse had already returned the NA team's rating —
    // streamers saw "KR 5326" with their NA MMR. profile.region is
    // still consulted, just as a fallback hint when no actual-play
    // signal is available.
    //
    //   1. pulseRegion — when SC2Pulse fired (any pulse_* tier), this
    //      IS the region of the team whose MMR we're displaying. The
    //      MMR and region come back as a pair; splitting them lets the
    //      widget lie.
    //   2. lastKnownMmrToonHandle — when MMR came from a stored game,
    //      the toon handle of THAT specific row is the source of truth.
    //      A multi-region streamer's stored myMmr belongs to a specific
    //      account, not "the most recent game" generically.
    //   3. profile.lastKnownMmrRegion — when MMR came from the agent's
    //      sticky-MMR ping, it stamped the region alongside.
    //   4. lastKnownMyToonHandle — most recent game's region, even if
    //      that row didn't carry MMR. Better than profile.region as a
    //      fallback because it reflects current play, not a setting
    //      typed in months ago.
    //   5. profile.region — user's Settings dropdown. Final fallback.
    //   6. lastKnownToonHandle — opponent's toon handle. Last resort,
    //      since the opponent and streamer aren't always on the same
    //      ladder (cross-region matchmaking, custom games).
    //
    // The widget labels ladder MMR, so a PTR handle never names the
    // region: it falls through to the next tier, as it always has.
    if (pulseRegion) {
      out.region = pulseRegion;
    }
    if (out.region === undefined && lastKnownMmrToonHandle) {
      const inferred = ladderRegionFromToonHandle(lastKnownMmrToonHandle);
      if (inferred) out.region = inferred;
    }
    if (
      out.region === undefined &&
      typeof profile.lastKnownMmrRegion === "string" &&
      profile.lastKnownMmrRegion
    ) {
      out.region = normaliseRegionLabel(profile.lastKnownMmrRegion);
    }
    if (out.region === undefined && lastKnownMyToonHandle) {
      const inferred = ladderRegionFromToonHandle(lastKnownMyToonHandle);
      if (inferred) out.region = inferred;
    }
    if (out.region === undefined && typeof profile.region === "string" && profile.region) {
      out.region = normaliseRegionLabel(profile.region);
    }
    if (out.region === undefined && lastKnownToonHandle) {
      const inferred = ladderRegionFromToonHandle(lastKnownToonHandle);
      if (inferred) out.region = inferred;
    }
    return out;
  }
}

/**
 * Normalise a region string into the canonical Blizzard-region label
 * (``NA`` / ``EU`` / ``KR`` / ``CN`` / ``SEA``) the rest of the session
 * widget pipeline uses. The Settings dropdown stores ``us`` / ``eu`` /
 * ``kr`` / ``cn`` (Battle.net subdomain convention), the agent ping
 * stamps whatever the toon-handle inference returned, and SC2Pulse
 * returns its own labels — without this mapping the widget can paint
 * "US 5326" alongside an "NA"-derived MMR. Anything we don't recognise
 * is upper-cased and returned as-is so a future region (or an upstream
 * label we haven't enumerated yet) still renders something rather than
 * vanishing.
 *
 * @param {string} raw
 * @returns {string}
 */
function normaliseRegionLabel(raw) {
  const upper = String(raw).trim().toUpperCase();
  if (upper === "US") return "NA";
  return upper;
}

/**
 * Validate an IANA timezone, falling back to UTC.
 * @param {unknown} raw
 * @returns {string}
 */
function pickTimezone(raw) {
  if (typeof raw !== "string" || !raw) return "UTC";
  const s = raw.trim();
  if (!s) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: s });
    return s;
  } catch {
    return "UTC";
  }
}

/**
 * Clamp a caller-supplied `limit`. Falls back to `fallback` when the
 * input is missing or invalid; otherwise caps at `LIMITS.GAMES_LIST_MAX`.
 * This legacy full-document route is deliberately one safe general page;
 * complete-history analysis follows the projected cursor route above.
 *
 * @param {unknown} raw
 * @param {number} fallback
 * @returns {number}
 */
function clampLimit(raw, fallback) {
  const n = typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  const ceiling = LIMITS.GAMES_LIST_MAX || fallback;
  return Math.min(n, ceiling);
}

/** @param {unknown} raw @returns {number} */
function clampAnalysisLimit(raw) {
  const fallback = LIMITS.GAMES_ANALYSIS_PAGE_SIZE || 2000;
  const ceiling = LIMITS.GAMES_ANALYSIS_PAGE_MAX || fallback;
  const n = typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, ceiling);
}

/**
 * @param {unknown} raw
 * @returns {{dateType: "date"|"string"|"number"|"null", date: Date|string|number|null, id: import('mongodb').ObjectId}|null}
 */
function decodeAnalysisCursor(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || raw.length > 512) {
    throw invalidAnalysisCursor();
  }
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const idText = typeof parsed.i === "string" ? parsed.i.toLowerCase() : "";
    if (!ObjectId.isValid(idText) || new ObjectId(idText).toHexString() !== idText) {
      throw invalidAnalysisCursor();
    }
    // v1 was Date-only. Keep accepting it so an in-progress browser scan can
    // cross a deploy without restarting or duplicating its first pages.
    if (parsed && parsed.v === 1 && typeof parsed.d === "string") {
      const date = new Date(parsed.d);
      if (Number.isNaN(date.getTime())) throw invalidAnalysisCursor();
      return { dateType: "date", date, id: new ObjectId(idText) };
    }
    if (!parsed || parsed.v !== 2) throw invalidAnalysisCursor();
    const date = decodeAnalysisCursorDate(parsed.t, parsed.d);
    return { ...date, id: new ObjectId(idText) };
  } catch (err) {
    const known = /** @type {{code?: unknown}|null} */ (err);
    if (known && known.code === "bad_request") throw err;
    throw invalidAnalysisCursor();
  }
}

/** @param {unknown} date @param {unknown} id @returns {string} */
function encodeAnalysisCursor(date, id) {
  const encodedDate = encodeAnalysisCursorDate(date);
  const objectId = id instanceof ObjectId ? id : new ObjectId(String(id));
  return Buffer.from(
    JSON.stringify({
      v: 2,
      t: encodedDate.dateType,
      d: encodedDate.value,
      i: objectId.toHexString(),
    }),
    "utf8",
  ).toString("base64url");
}

/**
 * Build the exclusive descending continuation predicate for the cursor's raw
 * BSON date type. Mongo comparison operators are type-bracketed, so explicit
 * lower-type branches are required when a page crosses from Date to string,
 * string to number, or number to null.
 *
 * @param {{dateType: "date"|"string"|"number"|"null", date: Date|string|number|null, id: import('mongodb').ObjectId}} cursor
 * @returns {Array<Record<string, any>>}
 */
function analysisCursorLowerBranches(cursor) {
  if (cursor.dateType === "null") {
    return [{ date: null, _id: { $lt: cursor.id } }];
  }
  return [
    { date: { $lt: cursor.date } },
    { date: cursor.date, _id: { $lt: cursor.id } },
    ...lowerAnalysisDateTypeBranches(cursor.dateType),
    { date: null },
  ];
}

/**
 * @param {"date"|"string"|"number"} dateType
 * @returns {Array<Record<string, any>>}
 */
function lowerAnalysisDateTypeBranches(dateType) {
  const numbers = { date: { $type: ["double", "int", "long", "decimal"] } };
  if (dateType === "date") {
    return [{ date: { $type: "string" } }, numbers];
  }
  if (dateType === "string") return [numbers];
  return [];
}

/**
 * @param {unknown} rawType
 * @param {unknown} rawValue
 * @returns {{dateType: "date"|"string"|"number"|"null", date: Date|string|number|null}}
 */
function decodeAnalysisCursorDate(rawType, rawValue) {
  if (rawType === "date" && typeof rawValue === "string") {
    const date = new Date(rawValue);
    if (!Number.isNaN(date.getTime())) return { dateType: "date", date };
  } else if (rawType === "string" && typeof rawValue === "string") {
    return { dateType: "string", date: rawValue };
  } else if (rawType === "number" && Number.isFinite(rawValue)) {
    return { dateType: "number", date: Number(rawValue) };
  } else if (rawType === "null" && rawValue === null) {
    return { dateType: "null", date: null };
  }
  throw invalidAnalysisCursor();
}

/**
 * @param {unknown} raw
 * @returns {{dateType: "date"|"string"|"number"|"null", value: string|number|null}}
 */
function encodeAnalysisCursorDate(raw) {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return { dateType: "date", value: raw.toISOString() };
  }
  if (typeof raw === "string") return { dateType: "string", value: raw };
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return { dateType: "number", value: raw };
  }
  if (raw === null || raw === undefined) {
    return { dateType: "null", value: null };
  }
  throw new Error("analysis_games_cursor_date_invalid");
}

/** @returns {Error & {status?: number, code?: string}} */
function invalidAnalysisCursor() {
  const err = /** @type {Error & {status: number, code: string}} */ (
    new Error("invalid analysis games cursor")
  );
  err.status = 400;
  err.code = "bad_request";
  return err;
}

function analysisCorpusAbortError() {
  const err = new Error("analysis corpus request aborted");
  err.name = "AbortError";
  return err;
}

/**
 * Drop the internal pagination id and serialize dates explicitly. Everything
 * else is safe to spread because the Mongo query above uses a strict
 * projection rather than an exclusion list.
 *
 * @param {Record<string, any>} row
 * @returns {Record<string, any>}
 */
function serializeAnalysisGame(row) {
  const out = { ...row };
  delete out._id;
  if (out.date instanceof Date) out.date = out.date.toISOString();
  return out;
}

/**
 * Extract a bounded, primitives-only copy of the breakdown's
 * ``top_3_leaks`` for the slim games row. Returns null when the
 * breakdown carries no usable leak array so the caller can skip the
 * field entirely (older agents, AI games).
 *
 * @param {any} breakdown  incoming ``macroBreakdown`` payload
 * @returns {Array<Record<string, any>> | null}
 */
function sanitizeTopLeaks(breakdown) {
  const raw = breakdown && breakdown.top_3_leaks;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out = [];
  for (const item of raw.slice(0, 3)) {
    if (!item || typeof item !== "object") continue;
    /** @type {Record<string, any>} */
    const leak = {};
    if (typeof item.name === "string") leak.name = item.name.slice(0, 120);
    if (typeof item.detail === "string") leak.detail = item.detail.slice(0, 300);
    if (typeof item.quantity === "number") leak.quantity = item.quantity;
    if (typeof item.mineral_cost === "number") leak.mineral_cost = item.mineral_cost;
    if (typeof item.penalty === "number") leak.penalty = item.penalty;
    if (Object.keys(leak).length > 0) out.push(leak);
  }
  return out.length > 0 ? out : null;
}

/**
 * Build an atomic update that removes an unverified historical MMR
 * while retaining a value already marked as replay-authored. Update
 * pipelines are required here because a classic ``$unset`` cannot
 * inspect the existing row before deciding whether to remove a field.
 *
 * @param {Record<string, any>} slimSet
 * @param {Record<string, string>} unset
 * @returns {Record<string, any>[]}
 */
function buildUnavailableMmrUpdate(slimSet, unset) {
  /** @type {Record<string, any>} */
  const set = {};
  for (const [field, value] of Object.entries(slimSet)) {
    if (field !== "myMmrSource") set[field] = { $literal: value };
  }
  const keepReplayMmr = {
    $and: [
      { $eq: ["$myMmrSource", "replay"] },
      { $isNumber: "$myMmr" },
    ],
  };
  set.createdAt = { $ifNull: ["$createdAt", new Date()] };
  set.myMmr = { $cond: [keepReplayMmr, "$myMmr", "$$REMOVE"] };
  set.myMmrSource = {
    $cond: [keepReplayMmr, "replay", "unavailable"],
  };
  return [
    { $set: set },
    { $unset: Object.keys(unset) },
  ];
}

/**
 * Build the atomic slim-row $set patch while preserving server-owned
 * fields inside ``opponent`` that an agent does not send back on a
 * re-upload. Top-level fields already have patch semantics; expanding
 * the opponent object to dotted paths gives its children the same
 * behavior without a read-before-write race.
 *
 * @param {Record<string, any>} doc
 * @returns {Record<string, any>}
 */
function buildSlimSet(doc) {
  /** @type {Record<string, any>} */
  const set = {};
  for (const [key, value] of Object.entries(doc)) {
    if (GAME_SLIM_FIELDS.has(key)) {
      const normalized = normalizeSlimField(key, value);
      if (normalized !== undefined) set[key] = normalized;
      continue;
    }
    if (key.startsWith("opponent.")) {
      const child = key.slice("opponent.".length);
      if (OPPONENT_SLIM_FIELDS.has(child)) {
        const normalized = normalizeOpponentField(child, value);
        if (normalized !== undefined) set[key] = normalized;
      }
    }
  }
  const opponent = doc.opponent;
  if (!opponent || typeof opponent !== "object" || Array.isArray(opponent)) {
    return set;
  }
  for (const [key, value] of Object.entries(opponent)) {
    if (!OPPONENT_SLIM_FIELDS.has(key)) continue;
    const normalized = normalizeOpponentField(key, value);
    if (normalized !== undefined) set[`opponent.${key}`] = normalized;
  }
  return set;
}

/** Prevent a legacy numeric upload from inheriting an unrelated old replay
 * marker. Missing incoming data preserves any already proven replay rating.
 * @param {Record<string, any>} set */
function normalizeOpponentMmrProvenance(set) {
  const source = set["opponent.mmrSource"];
  const value = set["opponent.mmr"];
  if (source === "replay" && Number.isInteger(value) && value >= 500 && value <= 9999) return false;
  if (source === "unavailable" || source === "replay") {
    delete set["opponent.mmr"];
    set["opponent.mmrSource"] = "unavailable";
    return true;
  }
  if (typeof value === "number") {
    set["opponent.mmrSource"] = "unverified";
    return true;
  }
  return false;
}

/** @param {Record<string, any> | Record<string, any>[]} update
 * @returns {Record<string, any>[]} */
function gameUpdatePipeline(update) {
  return Array.isArray(update) ? update : [
    { $set: { ...Object.fromEntries(Object.entries(update.$set).map(([key, value]) => [key, { $literal: value }])),
      createdAt: { $ifNull: ["$createdAt", new Date()] } } },
    { $unset: Object.keys(update.$unset) },
  ];
}

/** Keep the owner's data from an older two-player projection. Casualties
 * encode both sides, so they require a fresh parse as well.
 * @param {Record<string, any>} macro */
function ownerMacroOnly(macro) {
  const own = { ...macro };
  for (const key of Object.keys(own)) {
    if (key.startsWith("opp_") || key === "casualty_events") delete own[key];
  }
  if (own.raw) own.raw = Object.fromEntries(Object.entries(own.raw).filter(([key]) => !key.startsWith("opp_")));
  if (own.player_stats) own.player_stats = { me: own.player_stats.me };
  if (Array.isArray(own.unit_timeline)) {
    own.unit_timeline = own.unit_timeline.map((/** @type {any} */ row) => ({ time: row.time, my: row.my }));
  }
  return own;
}

/** Discard the former player's derived fields before applying the normal
 * patch and MMR provenance rules. Keep the owner's check-in and notes.
 * @param {Record<string, any> | Record<string, any>[]} update */
function replaceTeamOpponent(update) {
  return [
    { $unset: ["opponent", "oppPulseId", "oppMmr", "oppRace", "opp_strategy",
      "_customOpponentStrategySlug", "buildIntent.opponent.detected", "spatial"] },
    ...gameUpdatePipeline(update),
  ];
}

/** Keep provenance and its numeric value atomic under concurrent resyncs.
 * The existing approximate opponent rating remains available to older views;
 * only verified replay evidence participates in historical MMR comparisons.
 * @param {Record<string, any> | Record<string, any>[]} update
 * @param {Record<string, any>} incoming
 * @returns {Record<string, any>[]} */
function protectStoredOpponentMmr(update, incoming) {
  const pipeline = gameUpdatePipeline(update);
  const knownNumber = { $and: [{ $isNumber: "$opponent.mmr" }, { $gte: ["$opponent.mmr", 500] }, { $lte: ["$opponent.mmr", 9999] }] };
  const keepReplay = { $and: [knownNumber, { $eq: ["$opponent.mmrSource", "replay"] }] };
  const set = pipeline[0].$set;
  if (typeof incoming["opponent.mmr"] === "number") {
    set["opponent.mmr"] = { $cond: [keepReplay, "$opponent.mmr", { $literal: incoming["opponent.mmr"] }] };
    set["opponent.mmrSource"] = { $cond: [keepReplay, "replay", "unverified"] };
  } else {
    set["opponent.mmrSource"] = { $cond: [keepReplay, "replay", { $cond: [
      { $and: [knownNumber, { $eq: ["$opponent.mmrSource", "pulse"] }] }, "pulse",
      { $cond: [{ $isNumber: "$opponent.mmr" }, "unverified", "unavailable"] },
    ] }] };
  }
  return pipeline;
}

/**
 * Normalize every legacy/high-fan-out allow-listed field even when an
 * internal caller bypasses HTTP validation. Returning undefined drops an
 * invalid value instead of persisting it into the slim games collection.
 * @param {string} key
 * @param {unknown} value
 */
function normalizeSlimField(key, value) {
  const normalize = SLIM_FIELD_NORMALIZERS.get(key);
  return normalize ? normalize(value) : value;
}

/** @type {Array<[string, (value: unknown) => unknown]>} */
const SLIM_FIELD_NORMALIZER_ENTRIES = [
  ["myPlaySignature", sanitizePlaySignature],
  ["myDisplayName", (value) => typeof value === "string" && value.trim() && value.length <= 80
    && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : undefined],
  ["playSignatureSha256", (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
    ? value : undefined],
  ["spatial", sanitizeSpatial],
  ["top3Leaks", sanitizeTopLeakArray],
  ["groupsUsed", (value) => boundedInteger(value, 0, 10)],
  ["cameraReturnsPerMin", (value) => boundedNumber(value, 0, 599940)],
  ["duration", (value) => boundedNumber(value, 0, 24 * 60 * 60)],
  ["macro_score", (value) => boundedNumber(value, 0, 100)],
  ["myLeagueId", (value) => boundedInteger(value, 0, 6)],
  ["oppMmr", (value) => boundedInteger(value, 0, 9999)],
  ["oppPulseId", (value) => boundedString(value, 200)],
  ["oppRace", (value) => boundedString(value, 24)],
  ["opp_strategy", (value) => boundedString(value, 200)],
  ["ingestSource", normalizeIngestSource],
  ["engineVersion", normalizeEngineVersion],
  ["agentVersion", normalizeAgentVersion],
];
const SLIM_FIELD_NORMALIZERS = new Map(SLIM_FIELD_NORMALIZER_ENTRIES);

const ENGINE_VERSION_REGEX = new RegExp(INGEST_PROVENANCE.ENGINE_VERSION_PATTERN);
const AGENT_VERSION_REGEX = new RegExp(INGEST_PROVENANCE.AGENT_VERSION_PATTERN);

/**
 * Keep only a known provenance label.
 * Example: normalizeIngestSource("browser") === "browser";
 *          normalizeIngestSource("desktop") === undefined
 * @param {unknown} value
 * @returns {string|undefined}
 */
function normalizeIngestSource(value) {
  return typeof value === "string" && INGEST_PROVENANCE.SOURCES.includes(value)
    ? value
    : undefined;
}

/**
 * Keep only a bounded semver engine version.
 * Example: normalizeEngineVersion("1.6.3-rc.1") === "1.6.3-rc.1";
 *          normalizeEngineVersion("latest") === undefined
 * @param {unknown} value
 * @returns {string|undefined}
 */
function normalizeEngineVersion(value) {
  if (typeof value !== "string") return undefined;
  if (value.length > INGEST_PROVENANCE.ENGINE_VERSION_MAX_LENGTH) return undefined;
  return ENGINE_VERSION_REGEX.test(value) ? value : undefined;
}

/**
 * Bound reported native version even for direct storage callers.
 * @param {unknown} value
 * @returns {string|undefined}
 */
function normalizeAgentVersion(value) {
  if (typeof value !== "string") return undefined;
  if (value.length > INGEST_PROVENANCE.AGENT_VERSION_MAX_LENGTH) return undefined;
  return AGENT_VERSION_REGEX.test(value) ? value : undefined;
}

/**
 * Only explicit full-analysis replacements can replace or clear stamps.
 * Metadata patches cannot manufacture provenance, even if their shape looks
 * like a complete replay. Missing stamps on an actual replacement are unknown
 * and must not inherit an older parse's engine/agent identity.
 * @param {Record<string, any>} slimSet
 * @param {Record<string, string>} unset
 * @param {boolean} replaceAnalysis
 */
function applyAnalysisProvenance(slimSet, unset, replaceAnalysis) {
  const fields = ["ingestSource", "engineVersion", "agentVersion"];
  if (!replaceAnalysis) {
    for (const field of fields) delete slimSet[field];
    return;
  }
  if (slimSet.ingestSource !== INGEST_PROVENANCE.SOURCE_AGENT) delete slimSet.agentVersion;
  if (slimSet.ingestSource === undefined) delete slimSet.engineVersion;
  for (const field of fields) if (slimSet[field] === undefined) unset[field] = "";
}

/**
 * Bound the agent's queryable spatial extract before it reaches the slim row.
 * Unknown children are dropped so forward-compatible HTTP validation cannot
 * turn a high-fan-out Mongo document into an unbounded payload.
 * @param {unknown} value
 * @returns {Record<string, any>|undefined}
 */
function sanitizeSpatial(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  /** @type {Record<string, any>} */
  const out = {};
  const raw = /** @type {Record<string, any>} */ (value);
  const invalidProxyEvidence = { my: false, opp: false };
  const bounds = raw.map_bounds;
  if (bounds && typeof bounds === "object" && !Array.isArray(bounds)) {
    const minX = boundedNumber(bounds.minX, -10_000, 10_000);
    const minY = boundedNumber(bounds.minY, -10_000, 10_000);
    const maxX = boundedNumber(bounds.maxX, -10_000, 10_000);
    const maxY = boundedNumber(bounds.maxY, -10_000, 10_000);
    if (
      minX !== undefined && minY !== undefined
      && maxX !== undefined && maxY !== undefined
      && maxX > minX && maxY > minY
    ) {
      out.map_bounds = { minX, minY, maxX, maxY };
    }
  }
  for (const field of [
    "buildings", "my_proxies", "opp_proxies", "battles", "deaths",
  ]) {
    const proxySide = field === "my_proxies"
      ? "my" : (field === "opp_proxies" ? "opp" : null);
    if (!Array.isArray(raw[field])) {
      if (
        proxySide
        && Object.prototype.hasOwnProperty.call(raw, field)
      ) invalidProxyEvidence[proxySide] = true;
      continue;
    }
    if (proxySide && raw[field].length > 2_000) {
      invalidProxyEvidence[proxySide] = true;
    }
    const rows = [];
    for (const item of raw[field].slice(0, 2_000)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        if (proxySide) invalidProxyEvidence[proxySide] = true;
        continue;
      }
      const x = boundedNumber(item.x, -10_000, 10_000);
      const y = boundedNumber(item.y, -10_000, 10_000);
      const proxyGeometryOutOfRange = proxySide && (
        x === undefined || y === undefined
        || x !== item.x || y !== item.y
      );
      if (x === undefined || y === undefined || proxyGeometryOutOfRange) {
        if (proxySide) invalidProxyEvidence[proxySide] = true;
        continue;
      }
      /** @type {Record<string, any>} */
      const row = { x, y };
      const time = boundedNumber(item.time, 0, 24 * 60 * 60);
      const weight = boundedNumber(item.weight, 0, 1_000_000_000);
      const name = boundedString(item.name, 80);
      if (proxySide && (
        time === undefined
        || time !== item.time
        || name === undefined
        || !name.trim()
        || name.length !== item.name.length
      )) {
        invalidProxyEvidence[proxySide] = true;
        continue;
      }
      if (time !== undefined) row.time = time;
      if (weight !== undefined) row.weight = weight;
      if (name !== undefined) row.name = name;
      rows.push(row);
    }
    out[field] = rows;
  }
  // Keep the stamp's version: 2 is the per-structure radius, 1 the flat
  // 50 units older agents used (services/proxyClassification.js re-tests
  // those rows when they are read).
  for (const side of /** @type {const} */ (["my", "opp"])) {
    const version = raw[`${side}_proxy_classification_v`];
    if (
      (version === 1 || version === PROXY_CLASSIFICATION_VERSION)
      && !invalidProxyEvidence[side]
    ) {
      out[`${side}_proxy_classification_v`] = version;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** @param {string} key @param {unknown} value */
function normalizeOpponentField(key, value) {
  if (key === "pulseId") return boundedString(value, 200);
  if (key === "toonHandle") return boundedString(value, 64);
  if (key === "pulseCharacterId") return boundedString(value, 32);
  if (key === "displayName") return boundedString(value, 80);
  if (key === "race") return boundedString(value, 24);
  if (key === "opening") return boundedString(value, 80);
  if (key === "strategy") return boundedString(value, 200);
  if (key === "playSignature") return sanitizePlaySignature(value);
  if (key === "mmr") return boundedInteger(value, 0, 9999);
  if (key === "mmrSource") return value === "replay" || value === "unavailable" ? value : undefined;
  if (key === "leagueId") return boundedInteger(value, 0, 100);
  if (
    key === "pulseLookupAttempted"
    || key === "mmrLookupAttempted"
    || key === "leagueLookupAttempted"
  ) {
    return typeof value === "boolean" ? value : undefined;
  }
  return undefined;
}

/** @param {unknown} value @param {number} max */
function boundedString(value, max) {
  return typeof value === "string" ? value.slice(0, max) : undefined;
}

/** @param {unknown} value @param {number} min @param {number} max */
function boundedNumber(value, min, max) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : undefined;
}

/** @param {unknown} value @param {number} min @param {number} max */
function boundedInteger(value, min, max) {
  const number = boundedNumber(value, min, max);
  return number === undefined ? undefined : Math.trunc(number);
}

/** @param {unknown} value */
function sanitizeTopLeakArray(value) {
  if (!Array.isArray(value)) return undefined;
  const out = [];
  for (const item of value.slice(0, 3)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    /** @type {Record<string, unknown>} */
    const leak = {};
    const row = /** @type {Record<string, unknown>} */ (item);
    const name = boundedString(row.name, 120);
    const detail = boundedString(row.detail, 300);
    const quantity = boundedNumber(row.quantity, 0, 1000000);
    const mineralCost = boundedNumber(row.mineral_cost, 0, 100000000);
    const penalty = boundedNumber(row.penalty, 0, 100000000);
    if (name !== undefined) leak.name = name;
    if (detail !== undefined) leak.detail = detail;
    if (quantity !== undefined) leak.quantity = quantity;
    if (mineralCost !== undefined) leak.mineral_cost = mineralCost;
    if (penalty !== undefined) leak.penalty = penalty;
    if (Object.keys(leak).length > 0) out.push(leak);
  }
  return out.length > 0 ? out : undefined;
}

module.exports = { GamesService, ANALYSIS_GAME_PROJECTION, serializeAnalysisGame };
