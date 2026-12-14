"use strict";

const { randomUUID } = require("node:crypto");
const { COLLECTIONS } = require("../config/constants");
const { stampVersion } = require("../db/schemaVersioning");
const { sha256 } = require("../util/hash");
const { parseStrictSemver, compareStrictSemver } = require("../util/strictSemver");

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const DEVICE_LEASE_MS = 15 * 60_000;
const BATCH_MS = 4 * 60_000;
const REQUEST = /^[a-zA-Z0-9._:-]{1,128}$/;
const OUTCOMES = new Set(["completed", "failed", "cancelled"]);

/** @typedef {Record<string, any>} Row */
/** @typedef {{deviceId:string,runId:string,batchId?:string}} Lease */
/** @typedef {{adminId:string,mode:"incremental"|"force",reason:string,supersedeRunId?:string}} Override */

/** @param {number} status @param {string} code @param {Date|null} [next] @param {number} [waitMs] */
function reject(status, code, next = null, waitMs = 0) {
  return Object.assign(new Error(code), {
    status, code, nextEligibleAt: next?.toISOString() ?? null,
    ...(waitMs > 0 ? { retryAfterSeconds: Math.ceil(waitMs / 1000) } : {}),
  });
}

/** @param {unknown} value @returns {string} */
function token(value) {
  if (typeof value !== "string" || !REQUEST.test(value)) throw reject(400, "replay_sync_request_invalid");
  return value;
}

/** @param {Row|null} row @param {Date} now */
function view(row, now) {
  const next = row?.nextEligibleAt > now ? row?.nextEligibleAt : null;
  // The cooldown limits *starts*. A live device can keep its current run
  // beyond that date. A silent device only reserves recovery until then.
  const run = row?.run && !row.run.outcome && (next || row.run.expiresAt > now) ? row.run : null;
  const grant = row?.override?.expiresAt > now ? row?.override : null;
  return {
    nextEligibleAt: next?.toISOString() ?? null,
    activeRun: run ? {
      id: run.id, startedAt: run.startedAt.toISOString(), updatedAt: run.updatedAt.toISOString(),
      stalled: run.expiresAt <= now,
    } : null,
    override: grant ? { mode: grant.mode, expiresAt: grant.expiresAt.toISOString() } : null,
  };
}

/** @param {Row} row */
function leaseView(row) {
  return {
    runId: row.run.id, runKey: row.run.key, mode: row.run.mode,
    engineVersion: row.run.engineVersion, expiresAt: row.run.expiresAt.toISOString(),
    nextEligibleAt: row.nextEligibleAt.toISOString(),
  };
}

/** @param {Row|null} row @param {Date} now @param {string|undefined} supersedeRunId */
function checkOverride(row, now, supersedeRunId) {
  const state = view(row, now);
  if (state.override) throw reject(409, "replay_sync_override_pending", row?.nextEligibleAt, row?.override.expiresAt - +now);
  if (state.activeRun && state.activeRun.id !== supersedeRunId) {
    throw reject(409, "replay_sync_active", row?.nextEligibleAt);
  }
  if (supersedeRunId && !state.activeRun) throw reject(409, "replay_sync_inactive", row?.nextEligibleAt);
}

/**
 * One row per account. A start, recovery or admin grant compares the version
 * read before the decision. A new document competes on Mongo's unique _id.
 * Only heartbeats for the exact (owner, device, run) extend a live lease.
 * Mongo TTL is housekeeping, never admission control.
 */
class ReplaySyncSessions {
  /**
   * @param {{replaySyncSessions:import("mongodb").Collection,replaySyncAudit:import("mongodb").Collection}} db
   * @param {{now?:()=>number|Date,leaseMs?:number,cooldownMs?:number}} [options]
   */
  constructor(db, options = {}) {
    /** @type {import("mongodb").Collection<any>} */
    this.sessions = db.replaySyncSessions;
    /** @type {import("mongodb").Collection<any>} */
    this.audit = db.replaySyncAudit;
    this.clock = options.now ?? Date.now;
    this.customClock = !!options.now;
    this.leaseMs = options.leaseMs ?? DEVICE_LEASE_MS;
    this.cooldownMs = options.cooldownMs ?? DAY;
    if (![this.leaseMs, this.cooldownMs].every(ms => Number.isSafeInteger(ms) && ms > 0 && ms <= DAY)) {
      throw new RangeError("Invalid replay sync duration");
    }
  }

  /** @param {string} userId */
  async status(userId) {
    const row = await this.sessions.findOne({ _id: token(userId) }, { projection: { requests: 0 } });
    return view(row, new Date(this.clock()));
  }

  /**
   * A conflicting first insert or a stale version loses without changing
   * the winner. The optional deadline prevents an expired grant being spent
   * by a request that sat in a driver queue.
   * @param {string} userId @param {Row|null} previous @param {Row} fields @param {Date} now
   * @param {string|Row} [deadline] @param {string} [supersedeRunId]
   */
  async claim(userId, previous, fields, now, deadline, supersedeRunId) {
    const state = stampVersion({
      ...fields, userId, revision: randomUUID(),
      expireAt: new Date(+now + Math.max(this.cooldownMs, HOUR) + DAY),
    }, COLLECTIONS.REPLAY_SYNC_SESSIONS);
    if (!previous) {
      try {
        await this.sessions.insertOne({ _id: userId, ...state });
        return true;
      } catch (error) {
        if (/** @type {any} */ (error)?.code === 11000) return false;
        throw error;
      }
    }
    // Check time again at the write, after any audit I/O. A fast API
    // clock must not displace a lease that Mongo still considers live.
    const at = this.customClock ? new Date(this.clock()) : "$$NOW";
    const rules = [];
    if (deadline) rules.push({ $gt: [deadline, at] });
    if (!supersedeRunId && previous.run && !previous.run.outcome) {
      rules.push({ $lte: ["$run.expiresAt", at] });
    }
    if (fields.run && !deadline && previous.nextEligibleAt) {
      rules.push({ $lte: ["$nextEligibleAt", at] });
    }
    const result = await this.sessions.updateOne({
      _id: userId,
      // A heartbeat can race a deliberate admin revocation. Only a different
      // run or a terminal outcome invalidates that precise precondition.
      ...(supersedeRunId ? { "run.id": supersedeRunId, "run.outcome": null } : { revision: previous.revision }),
      ...(rules.length ? { $expr: { $and: rules } } : {}),
    }, { $set: state });
    return result.matchedCount === 1;
  }

  /**
   * Only a server-issued override can request full processing. Expiry of a
   * device lease permits recovery of that same request with a fresh fence.
   * @param {string} userId @param {{deviceId:string,requestId:string,engineVersion?:string}} input
   */
  async start(userId, input) {
    token(userId);
    const device = sha256(token(input?.deviceId));
    const request = sha256(token(input?.requestId));
    const engineVersion = input.engineVersion === undefined ? "1.6.13" : input.engineVersion;
    if (Object.hasOwn(input, "mode") || !parseStrictSemver(engineVersion)) throw reject(400, "replay_sync_request_invalid");
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await this.sessions.findOne({ _id: userId });
      const now = new Date(this.clock());
      const state = view(row, now);
      const resume = !!state.activeRun && row?.run.device === device && row?.run.request === request;
      if (resume && compareStrictSemver(engineVersion, row?.run.engineVersion) === -1) {
        throw reject(409, "replay_sync_engine_downgrade", row?.nextEligibleAt);
      }
      if (state.activeRun && !state.activeRun.stalled) {
        if (resume) return leaseView(/** @type {Row} */ (row));
        throw reject(409, "replay_sync_active", state.nextEligibleAt ? row?.nextEligibleAt : null, row?.run.expiresAt - +now);
      }
      if (!resume && !state.override && state.nextEligibleAt) {
        throw reject(429, "replay_sync_cooldown", row?.nextEligibleAt, row?.nextEligibleAt - +now);
      }
      // Keep accepted request digests until TTL removes the account record.
      // A delayed terminal retry must not spend a grant after the cooldown.
      const receipts = row?.requests ?? [];
      if (!resume && receipts.includes(request)) {
        throw reject(409, "replay_sync_inactive", row?.nextEligibleAt);
      }
      const nextEligibleAt = resume ? row?.nextEligibleAt : new Date(+now + this.cooldownMs);
      const run = {
        // Internal per-game idempotency key across lease rotations.
        key: resume ? row?.run.key : randomUUID(),
        id: randomUUID(), device, request, engineVersion, startedAt: resume ? row?.run.startedAt : now, updatedAt: now,
        expiresAt: new Date(+now + this.leaseMs),
        mode: resume ? row?.run.mode : state.override?.mode ?? "incremental",
        auditId: resume ? row?.run.auditId : state.override ? row?.override.auditId : null,
      };
      const fields = { run, nextEligibleAt, override: null,
        requests: resume ? receipts : [...receipts, request] };
      const deadline = resume ? "$nextEligibleAt" : state.override ? "$override.expiresAt" : undefined;
      if (!await this.claim(userId, row, fields, now, deadline)) continue;
      if (run.auditId && !resume) await this.annotate(run.auditId, { consumedAt: now, runId: run.id });
      return leaseView(fields);
    }
    throw reject(409, "replay_sync_active");
  }

  /** @param {string} userId @param {Lease} input @param {Date} now @param {boolean} [idle] */
  activeFilter(userId, input, now, idle = false) {
    const at = this.customClock ? now : "$$NOW";
    /** @type {Row[]} */
    const rules = [{ $gt: ["$run.expiresAt", at] }];
    if (idle) rules.push({ $lte: [{ $ifNull: ["$run.batch.expiresAt", new Date(0)] }, at] });
    if (input?.batchId !== undefined) rules.push({ $gt: ["$run.batch.expiresAt", at] });
    return {
      _id: token(userId), "run.device": sha256(token(input?.deviceId)), "run.id": token(input?.runId),
      ...(input.batchId === undefined ? {} : { "run.batch.id": token(input.batchId) }),
      "run.outcome": null, $expr: { $and: rules },
    };
  }

  /** Check each upload or manifest without extending the lease.
   * @param {string} userId @param {Lease} input */
  async assertActive(userId, input) {
    const row = await this.sessions.findOne(this.activeFilter(userId, input, new Date(this.clock())),
      { projection: { run: 1, nextEligibleAt: 1 } });
    if (!row) throw reject(409, "replay_sync_inactive");
    return leaseView(row);
  }

  /**
   * Process-local ingest admission cannot coordinate two API workers. This
   * shorter fence covers one upload batch. Heartbeats renew only the run,
   * so a crashed worker cannot hold the account while the desktop retries.
   * @param {string} userId @param {Lease} input
   */
  async acquireBatch(userId, input) {
    const now = new Date(this.clock());
    const at = this.customClock ? now : "$$NOW";
    const batchId = randomUUID();
    const row = await this.sessions.findOneAndUpdate(this.activeFilter(userId, input, now, true), [
      { $set: { "run.batch": {
        id: batchId, expiresAt: { $min: ["$run.expiresAt", { $add: [at, BATCH_MS] }] },
      } } },
    ], { returnDocument: "after", projection: { run: 1, nextEligibleAt: 1 } });
    if (!row) {
      const active = await this.assertActive(userId, input);
      throw reject(429, "replay_sync_batch_busy", new Date(active.nextEligibleAt), 3000);
    }
    return { ...leaseView(row), batchId };
  }

  /** A late finally block never releases a newer worker's batch.
   * @param {string} userId @param {{runId:string,batchId:string}} input */
  async releaseBatch(userId, input) {
    await this.sessions.updateOne({
      _id: token(userId), "run.id": token(input?.runId), "run.batch.id": token(input?.batchId),
    }, { $unset: { "run.batch": "" } });
  }

  /** @param {string} userId @param {Lease} input */
  async heartbeat(userId, input) {
    const now = new Date(this.clock());
    const at = this.customClock ? now : "$$NOW";
    const row = await this.sessions.findOneAndUpdate(this.activeFilter(userId, input, now), [
      { $set: {
        revision: randomUUID(), "run.updatedAt": { $max: ["$run.updatedAt", at] },
        "run.expiresAt": { $max: ["$run.expiresAt", { $add: [at, this.leaseMs] }] },
        // Keep the session and its replay-protection receipts off the TTL
        // queue even when a large library takes several days to finish.
        expireAt: { $max: ["$expireAt", { $add: [at, this.leaseMs + DAY] }] },
      } },
    ], { returnDocument: "after" });
    if (!row) throw reject(409, "replay_sync_inactive");
    return leaseView(row);
  }

  /** Terminal outcomes retain the whole cooldown, even on cancellation.
   * @param {string} userId @param {Lease & {outcome:string}} input */
  async complete(userId, input) {
    if (!OUTCOMES.has(input?.outcome)) throw reject(400, "replay_sync_request_invalid");
    const now = new Date(this.clock());
    const filter = this.activeFilter(userId, input, now, true);
    const row = await this.sessions.findOneAndUpdate(filter, { $set: {
      revision: randomUUID(), "run.outcome": input.outcome, "run.updatedAt": now,
    } }, { returnDocument: "after" });
    if (row) return view(row, now);
    const receipt = await this.sessions.findOne({
      _id: userId, "run.id": input.runId, "run.device": filter["run.device"], "run.outcome": input.outcome,
    });
    if (!receipt) {
      const active = await this.assertActive(userId, input);
      throw reject(429, "replay_sync_batch_busy", new Date(active.nextEligibleAt), 3000);
    }
    return view(receipt, now);
  }

  /** A durable request record is mandatory before the account changes.
   * Subsequent annotations cannot roll back a successful grant or start.
   * @param {string} id @param {Row} fields */
  async annotate(id, fields) {
    try { await this.audit.updateOne({ _id: id }, { $set: fields }); }
    catch { /* The audit request and account-side auditId are already durable. */ }
  }

  /** @param {string} userId @param {Override} input */
  async override(userId, input) {
    token(userId);
    const adminId = token(input?.adminId);
    const { mode, supersedeRunId } = input;
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (!["incremental", "force"].includes(mode) || reason.length < 5 || reason.length > 300
      || /[\u0000-\u001f\u007f]/.test(reason)) throw reject(400, "replay_sync_request_invalid");
    if (supersedeRunId !== undefined) token(supersedeRunId);
    const row = await this.sessions.findOne({ _id: userId });
    const now = new Date(this.clock());
    checkOverride(row, now, supersedeRunId);
    const auditId = randomUUID();
    const expiresAt = new Date(+now + HOUR);
    await this.audit.insertOne(stampVersion({
      _id: auditId, userId, adminId, mode, reason, supersedeRunId: supersedeRunId ?? null, createdAt: now, expiresAt,
    }, COLLECTIONS.REPLAY_SYNC_AUDIT));
    const fields = {
      override: { auditId, mode, expiresAt },
      ...(supersedeRunId ? { run: { ...row?.run, outcome: "superseded", updatedAt: now } } : {}),
    };
    // Mirror view() at commit time. The exact run is supersedable while
    // either its live lease or its stalled recovery window still exists.
    const deadline = supersedeRunId ? { $max: ["$nextEligibleAt", "$run.expiresAt"] } : undefined;
    const granted = await this.claim(userId, row, fields, now, deadline, supersedeRunId);
    await this.annotate(auditId, { granted });
    if (!granted) {
      const current = await this.sessions.findOne({ _id: userId });
      checkOverride(current, new Date(this.clock()), supersedeRunId);
      throw reject(409, "replay_sync_inactive", current?.nextEligibleAt);
    }
    return view({ ...row, ...fields }, now);
  }
}

module.exports = { ReplaySyncSessions };
