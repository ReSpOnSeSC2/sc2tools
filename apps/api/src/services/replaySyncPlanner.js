"use strict";

const { ReplaySyncSessions } = require("./replaySyncSessions");
const { MILESTONE_CATALOG } = require("./reanalysisCohorts");
const { playbackUploadDevice } = require("./replayPlaybackJobs");
const { LIMITS } = require("../config/constants");
const { SYNC_HASH_INDEXES } = require("../db/corpusIndexes");
const { compareStrictSemver } = require("../util/strictSemver");
const { isLiveGame } = require("../util/gameVisibility");

const ENGINE_FLOOR = MILESTONE_CATALOG.milestones[MILESTONE_CATALOG.milestones.length - 1].engine;
const HASH = /^[a-f0-9]{64}$/;
// Desktop 0.27.6 added both fingerprint perspectives without changing the
// parser VERSION. Bump this floor only if the desktop extraction changes.
const EXTRACTION_FLOOR = "0.27.6";
const PROJECTION = {
  _id: 0, gameId: 1, engineVersion: 1, ingestSource: 1, agentVersion: 1,
  "myPlaySignature.version": 1, "opponent.playSignature.version": 1,
  playSignatureSha256: 1, "replayFile.sha256": 1, "replayFile.sizeBytes": 1,
  "replayFile.storedAt": 1, _deleted: 1, _deletionPending: 1, excluded: 1,
  isResumedFromReplay: 1, _replaySyncRun: 1,
  _replaySyncTagPending: 1,
};

/** @typedef {Record<string,any>} Row */
/** @typedef {Awaited<ReturnType<ReplaySyncSessions["assertActive"]>>} Run */
/** @typedef {NonNullable<import("express").Request["auth"]>} Owner */
/** @param {Row} row */
function protectedRow(row) {
  return !isLiveGame(row) || row.excluded === true || row.isResumedFromReplay === true;
}

/** @param {Row} row @param {Run} run */
function current(row, run) {
  if (row._replaySyncTagPending) return false;
  if (run.runKey && row._replaySyncRun === run.runKey) return true;
  if ((compareStrictSemver(row.engineVersion, run.engineVersion) ?? -1) < 0) return false;
  if (run.mode === "force") return false;
  if (row.ingestSource === "agent") return (compareStrictSemver(row.agentVersion, EXTRACTION_FLOOR) ?? -1) >= 0;
  return row.ingestSource === "browser" && row.myPlaySignature?.version >= 3 && row.opponent?.playSignature?.version >= 3;
}

/** @param {Row} row @param {string} hash */
function archived(row, hash) {
  const file = row.replayFile;
  return file?.sha256 === hash && !!file.storedAt && Number.isSafeInteger(file.sizeBytes)
    && file.sizeBytes >= 4 && file.sizeBytes <= LIMITS.REPLAY_FILE_MAX_BYTES;
}

/**
 * A manifest is a read-only planning optimization, never permission to replace
 * game data. Re-read the actual game IDs on admission, including for clients
 * that omit the run ID. The manifest never accepts a user or game ID.
 */
class ReplaySyncPlanner {
  /** @param {import("../db/connect").DbContext} db
   * @param {{replayFiles:Pick<import("./replayFiles").ReplayFilesService,"verifyAvailableMarker">|null,
   * pairings:Pick<import("./devicePairings").DevicePairingsService,"findTokenByHash">}} opts */
  constructor(db, opts) {
    this.db = db;
    this.sessions = new ReplaySyncSessions(db);
    this.files = opts.replayFiles;
    this.inFlight = 0;
    /** @type {Map<string,number>} */
    this.verified = new Map();
    /** @type {Map<string,{issued:number[],tickets:Map<string,number>}>} */
    this.requested = new Map();
    this.pairings = opts.pairings;
  }

  /** @param {string} userId @param {string[]} hashes */
  async byHash(userId, hashes) {
    const ids = new Set(hashes);
    const query = { $exists: true, $in: [...ids] };
    /** @type {Map<string, Row|null>} */
    const rows = new Map();
    // At library scale an unhinted $or can scan the entire owner's history
    // on every page. Read the two partial indexes independently. Keep at
    // most one candidate per requested digest even for malformed duplicates.
    await Promise.all(SYNC_HASH_INDEXES.map(async ({ name, field }) => {
      const read = async (hint = "") => {
        const cursor = this.db.games.find({ userId, [field]: query },
          { projection: PROJECTION, maxTimeMS: 8000, ...(hint ? { hint } : {}) });
        for await (const row of cursor) {
          const key = field === "playSignatureSha256" ? row.playSignatureSha256 : row.replayFile?.sha256;
          if (!ids.has(key)) continue;
          const conflict = row.playSignatureSha256 && row.replayFile?.sha256
            && row.playSignatureSha256 !== row.replayFile.sha256;
          const ambiguous = rows.has(key) && rows.get(key)?.gameId !== row.gameId;
          rows.set(key, conflict || ambiguous ? null : row);
        }
      };
      try { await read(name); }
      catch (error) {
        // During a rolling deploy the background build may still be running.
        const e = /** @type {any} */ (error);
        if (!(e.code === 27 || (e.code === 2 && /hint/i.test(e.message)))) throw error;
        await read();
      }
    }));
    return rows;
  }

  /** @param {string} userId @param {Run} run @param {string[]} hashes */
  async manifest(userId, run, hashes) {
    const rows = await this.byHash(userId, hashes);
    const verified = await this.verifyArchives(userId, run, rows);
    return hashes.map(sha256 => {
      const row = rows.get(sha256);
      if (!row?.gameId) return { sha256, action: "parse" };
      if (protectedRow(row)) return { sha256, action: "excluded" };
      if (!current(row, run)) return { sha256, action: "parse" };
      const action = this.files && !verified.has(sha256) ? "archive" : "current";
      return { sha256, action, gameId: row.gameId };
    });
  }

  /** Four HEADs at most across all sessions. A missing object, outage,
   * busy lane or deadline falls back to idempotent archive repair alone.
   * Cache only verified objects within the same run and marker generation.
   * @param {string} userId @param {Run} run @param {Map<string,Row|null>} rows */
  async verifyArchives(userId, run, rows) {
    const files = this.files;
    const ok = new Set();
    if (!files) return ok;
    const pending = [...rows].filter(([hash, row]) => row && !protectedRow(row)
      && current(row, run) && archived(row, hash));
    let stopped = false;
    const worker = async () => {
      while (pending.length && !stopped && this.inFlight < 4) {
        const [hash, row] = /** @type {[string,Row]} */ (pending.pop());
        const key = JSON.stringify([userId, run.runKey, hash, row.gameId, row.replayFile.storedAt, row.replayFile.sizeBytes]);
        if ((this.verified.get(key) || 0) > Date.now()) { ok.add(hash); continue; }
        this.inFlight++;
        try {
          const valid = await files.verifyAvailableMarker(userId, row.gameId,
            { ...row.replayFile, available: true }, { clearStale: false });
          if (valid && !stopped) {
            ok.add(hash);
            if (this.verified.size >= 25000) this.verified.delete(this.verified.keys().next().value || "");
            this.verified.set(key, Date.now() + 15 * 60_000);
          }
        } catch { stopped = true; }
        finally { this.inFlight--; }
      }
    };
    /** @type {NodeJS.Timeout|undefined} */
    let timer;
    try {
      await Promise.race([Promise.all(Array.from({ length: 4 }, worker)),
        new Promise(resolve => { timer = setTimeout(resolve, 8000); })]);
    } finally { stopped = true; clearTimeout(timer); }
    return ok;
  }

  /** Browser-requested macro/build-order fixes authorize one existing
   * game on the paired Agent. Keep these short-lived like playback jobs.
   * @param {string} userId @param {string} gameId */
  requestRepair(userId, gameId) {
    const now = Date.now();
    const bucket = this.requested.get(userId) || { issued: [], tickets: new Map() };
    for (const [id, until] of bucket.tickets) if (until <= now) bucket.tickets.delete(id);
    // A rapid series of single-game repairs cannot be used to request a
    // library rewrite. Count consumed tickets too, independent of queue depth.
    bucket.issued = bucket.issued.filter(until => until > now);
    if (bucket.issued.length >= 8) return false;
    if (!this.requested.has(userId) && this.requested.size >= 2048) {
      this.requested.delete(this.requested.keys().next().value || "");
    }
    bucket.issued.push(now + 10 * 60_000);
    bucket.tickets.set(gameId, now + 10 * 60_000);
    this.requested.set(userId, bucket);
    return true;
  }

  /** A narrowly scoped re-analysis dispatched by the server is independent
   * of library re-sync. An owner-provided flag cannot imitate that dispatch.
   * @param {Owner} auth @param {string[]} ids */
  async repairs(auth, ids) {
    const allowed = new Set();
    if (!ids.length || auth.source !== "device" || !auth.tokenHash) return allowed;
    const requested = this.requested.get(auth.userId)?.tickets;
    if (requested) for (const id of ids) if ((requested.get(id) || 0) > Date.now()) allowed.add(id);
    const playback = ids.filter(id => playbackUploadDevice(auth.userId, id));
    const job = await this.db.reanalysisJobs.findOne({
      userId: auth.userId, active: true, status: "running", "batch.items.gameId": { $in: ids },
    }, { projection: { "batch.deviceId": 1, "batch.items": 1 } });
    if (!job?.batch?.deviceId && !playback.length) return allowed;
    const pairing = await this.pairings.findTokenByHash(auth.tokenHash);
    if (pairing?.userId !== auth.userId || !pairing.deviceId) return allowed;
    for (const id of playback) if (playbackUploadDevice(auth.userId, id) === pairing.deviceId) allowed.add(id);
    if (pairing.deviceId === job?.batch?.deviceId && job) {
      for (const item of job.batch.items) if (!item.outcome) allowed.add(item.gameId);
    }
    return allowed;
  }

  /** @param {Owner} auth @param {unknown} token */
  async acquire(auth, token) {
    if (token === undefined) return null;
    if (typeof token !== "string" || auth.source !== "device" || !auth.tokenHash) {
      throw Object.assign(new Error("Invalid replay sync authority"), { status: 403, code: "replay_sync_device_required" });
    }
    const lease = { deviceId: auth.tokenHash, runId: token };
    const run = await this.sessions.acquireBatch(auth.userId, lease);
    const fence = { ...lease, batchId: run.batchId };
    return { run, verify: () => this.sessions.assertActive(auth.userId, fence),
      release: () => this.sessions.releaseBatch(auth.userId, fence) };
  }

  /**
   * One projected read per upload batch. Never accept a reported version
   * or an 'admin' flag as a grant. Ordinary first uploads stay independent.
   * @param {Owner} auth @param {Run|null} run @param {Row[]} games
   */
  async admit(auth, run, games) {
    const ids = games.map(game => game?.gameId).filter(id => typeof id === "string" && id.length <= 200);
    const rows = ids.length ? await this.db.games.find(
      { userId: auth.userId, gameId: { $in: ids } },
      { projection: {
        ...PROJECTION, date: 1, startedAt: 1, durationSec: 1, matchFormat: 1, playerCount: 1,
        "opponent.pulseId": 1, "opponent.pulseCharacterId": 1, "opponent.displayName": 1,
        "opponent.mmr": 1, "opponent.leagueId": 1,
        "buildIntent.status": 1, "buildIntent.via": 1, "buildIntent.gameKey": 1,
        hasNotes: { $and: [{ $eq: [{ $type: "$buildIntent.notes" }, "string"] }, { $ne: ["$buildIntent.notes", ""] }] },
      } },
    ).toArray() : [];
    const existing = new Map(rows.map(row => [row.gameId, row]));
    const unknown = games.filter(game => !existing.has(game?.gameId) && typeof game?.playSignatureSha256 === "string"
      && HASH.test(game.playSignatureSha256)).map(game => game.playSignatureSha256);
    const knownFiles = unknown.length ? await this.byHash(auth.userId, unknown) : new Map();
    const repairs = run ? new Set() : await this.repairs(auth, [...existing.keys()]);
    const requested = this.requested.get(auth.userId)?.tickets;
    const seen = new Set();
    const seenFiles = new Set();
    /** @param {Row} game */
    function decide(game) {
      const row = existing.get(game.gameId);
      if (row && !isLiveGame(row)) return "game_deleted";
      if (seen.has(game.gameId)) return "duplicate_game";
      seen.add(game.gameId);
      // Always keep the safety quarantine for a resumed replay.
      if (game.isResumedFromReplay === true) return "write";
      if (run && (!HASH.test(game.playSignatureSha256 ?? "")
        || (compareStrictSemver(game.engineVersion, run.engineVersion) ?? -1) < 0
        || (compareStrictSemver(game.agentVersion, "0.27.7") ?? -1) < 0)) return "replay_sync_parse_invalid";
      if (!row && game.playSignatureSha256) {
        if (knownFiles.has(game.playSignatureSha256) || seenFiles.has(game.playSignatureSha256)) return "replay_sync_original_mismatch";
        seenFiles.add(game.playSignatureSha256);
      }
      if (!row) return "write";
      if (row.isResumedFromReplay) return "quarantined";
      if (row.excluded) return "excluded";
      if (run || game.playSignatureSha256) {
        if (row.replayFile?.sha256 && row.replayFile.sha256 !== game.playSignatureSha256) return "replay_sync_original_mismatch";
        if (row.playSignatureSha256 && row.playSignatureSha256 !== game.playSignatureSha256) return "replay_sync_original_mismatch";
      }
      if (run) return current(row, run) ? "skip" : "write";
      if (repairs.has(game.gameId)) return "write";
      // A failed post-ingest tag must remain retryable after the slim-row
      // write. Only the server can set or clear the pending marker.
      if (row._replaySyncTagPending) return "write";
      // The first desktop capture may replace a browser import once.
      // Identical replays skip downstream writes. A new rating or Pulse
      // identity can refresh the opponent without replacing game analysis.
      if (row.ingestSource === "browser" && auth.source === "device") return "write";
      const opp = game.opponent;
      if (opp?.pulseId && row.opponent?.pulseId === opp.pulseId && (
        (opp.pulseCharacterId && row.opponent.pulseCharacterId !== opp.pulseCharacterId)
        || (Number.isFinite(opp.mmr) && row.opponent.mmr !== opp.mmr)
        || (Number.isFinite(opp.leagueId) && row.opponent.leagueId !== opp.leagueId)
      )) return "metadata";
      return "skip";
    }
    /** @param {string} gameId */
    function committed(gameId) {
      if (repairs.has(gameId)) requested?.delete(gameId);
    }
    /** @param {string} gameId */
    function checkInGame(gameId) { return existing.get(gameId); }
    return { decide, committed, checkInGame, runKey: run?.runKey };
  }
}

module.exports = { ReplaySyncPlanner, ENGINE_FLOOR, HASH };
