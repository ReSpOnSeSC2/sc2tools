"use strict";

const express = require("express");
const limiter = require("express-rate-limit");
const { BoundedRateLimitStore } = require("../middleware/boundedRateLimitStore");
const { claimUserDataLease } = require("../middleware/userDataWriteFence");
const { compareStrictSemver } = require("../util/strictSemver");
const { ENGINE_FLOOR, HASH } = require("../services/replaySyncPlanner");

/** @typedef {import("../services/replaySyncPlanner").ReplaySyncPlanner} Planner */
/** @typedef {import("express").RequestHandler} Handler */
/** @typedef {Record<string,any>} Row */

/** @param {string} name @param {number} max */
function limit(name, max) {
  return (limiter.default || limiter)({
    standardHeaders: true, legacyHeaders: false, windowMs: 60_000, max,
    store: new BoundedRateLimitStore({ maxEntries: 4096 }),
    keyGenerator: (/** @type {import("express").Request} */ req) => name + ":" + req.auth?.userId,
    message: { error: { code: "rate_limited", message: "Wait before retrying replay sync." } },
  });
}

/** @param {any} body @param {string[]} fields */
function exact(body, fields) {
  if (!body || typeof body !== "object" || Array.isArray(body)
    || Object.keys(body).length !== fields.length || fields.some(key => !Object.hasOwn(body, key))) invalid();
}

function invalid() {
  throw Object.assign(new Error("Invalid replay sync request"), { status: 400, code: "replay_sync_request_invalid" });
}

/** @param {import("express").Response} res @param {unknown} error */
function sendSyncError(res, error) {
  const e = /** @type {Row} */ (error);
  if (!e?.code?.startsWith?.("replay_sync_") || ![400, 403, 404, 409, 426, 429].includes(e.status)) return false;
  if (e.retryAfterSeconds) res.set("Retry-After", String(e.retryAfterSeconds));
  res.status(e.status).set("Cache-Control", "private, no-store").json({
    error: { code: e.code, nextEligibleAt: e.nextEligibleAt ?? null, retryAfterSeconds: e.retryAfterSeconds },
  });
  return true;
}

/**
 * Keep session internals out of every response, including retries.
 * @param {Row} lease
 */
function publicLease({ runId, expiresAt, mode, nextEligibleAt, engineVersion }) {
  return { runId, expiresAt, mode, nextEligibleAt, engineVersion };
}

/** @param {(req:import("express").Request,auth:{userId:string,source:string,tokenHash?:string})=>Promise<any>} fn
 * @returns {Handler} */
function handle(fn) {
  return async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.auth) return res.sendStatus(401);
    try {
      res.json(await fn(req, req.auth));
    } catch (error) {
      if (!sendSyncError(res, error)) next(error);
    }
  };
}

/** @param {{auth:Handler,planner:Planner}} deps */
function buildReplaySyncRouter({ auth, planner }) {
  const router = express.Router();
  const sessions = planner.sessions;
  router.use(auth);
  router.get("/status", limit("sync-status", 60), handle((_req, owner) => sessions.status(owner.userId)));
  router.use((req, res, next) => {
    if (req.auth?.source === "device" && req.auth.tokenHash) return next();
    res.status(403).json({ error: { code: "replay_sync_device_required" } });
  });
  router.post("/start", limit("sync-start", 12), handle(async (req, owner) => {
    exact(req.body, ["requestId", "agentVersion", "engineVersion"]);
    const { requestId, agentVersion, engineVersion } = req.body;
    if ((compareStrictSemver(agentVersion, "0.27.7") ?? -1) < 0
      || (compareStrictSemver(engineVersion, ENGINE_FLOOR) ?? -1) < 0) {
      throw Object.assign(new Error("Update the desktop Agent"), { status: 426, code: "replay_sync_update_required" });
    }
    return publicLease(await sessions.start(owner.userId, { deviceId: String(owner.tokenHash), requestId, engineVersion }));
  }));
  router.post("/manifest", limit("sync-manifest", 120), handle(async (req, owner) => {
    exact(req.body, ["runId", "items"]);
    const { runId, items } = req.body;
    if (!Array.isArray(items) || !items.length || items.length > 200) invalid();
    const hashes = items.map((/** @type {Row} */ item) => {
      exact(item, ["sha256"]);
      if (typeof item.sha256 !== "string" || !HASH.test(item.sha256)) invalid();
      return item.sha256;
    });
    const lease = await sessions.assertActive(owner.userId, { deviceId: String(owner.tokenHash), runId });
    return { runId, items: await planner.manifest(owner.userId, lease, hashes) };
  }));
  router.post("/heartbeat", limit("sync-heartbeat", 30), handle(async (req, owner) => {
    exact(req.body, ["runId"]);
    return publicLease(await sessions.heartbeat(owner.userId, { deviceId: String(owner.tokenHash), runId: req.body.runId }));
  }));
  router.post("/finish", limit("sync-finish", 15), handle(async (req, owner) => {
    exact(req.body, ["runId", "outcome"]);
    return sessions.complete(owner.userId, {
      deviceId: String(owner.tokenHash), runId: req.body.runId, outcome: req.body.outcome,
    });
  }));
  return router;
}

/** Mounted after the existing admin guard. Admin actions also require an
 * interactive sign-in, even if a linked desktop belongs to an administrator.
 * @param {import("express").Router} router @param {Planner} planner */
function registerAdminReplaySync(router, planner) {
  const path = "/admin/users/:userId/replay-sync";
  const users = planner.db.users;
  /** @type {Handler} */
  const target = (req, res, next) => {
    try {
      const userId = String(req.params.userId);
      if (req.auth?.source !== "clerk") { res.sendStatus(403); return; }
      if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(userId)) invalid();
      users.findOne({ userId }, { projection: { _id: 1 } }).then(found => {
        if (!found) res.status(404).json({ error: { code: "user_not_found" } });
        else next();
      }).catch(next);
    } catch (error) { next(error); }
  };
  router.get(path, target, handle(req => planner.sessions.status(String(req.params.userId))));
  router.post(path + "/override", limit("sync-admin", 30), target, handle(async (req, admin) => {
    const userId = String(req.params.userId);
    const keys = ["mode", "reason"];
    if (req.body?.supersedeRunId !== undefined) keys.push("supersedeRunId");
    exact(req.body, keys);
    const { mode, reason, supersedeRunId } = req.body;
    const leases = [];
    try {
      for (const id of new Set([userId, admin.userId])) leases.push(await claimUserDataLease(users, id));
      return await planner.sessions.override(userId, { mode, reason, supersedeRunId, adminId: admin.userId });
    } finally {
      await Promise.allSettled(leases.map(lease => lease.release()));
    }
  }));
}

/** A legacy web button can ask the Agent to scan. Reject known conflicts
 * before broadcasting. The actual Agent must still acquire a run.
 * @param {Planner|undefined} planner @param {string} userId @param {import("express").Response} res */
async function blockRepeatScan(planner, userId, res) {
  if (!planner) return false;
  const { activeRun, nextEligibleAt, override } = await planner.sessions.status(userId);
  if (activeRun) return sendSyncError(res, { code: "replay_sync_active", status: 409, nextEligibleAt });
  if (override || !nextEligibleAt) return false;
  return sendSyncError(res, {
    code: "replay_sync_cooldown", status: 429, nextEligibleAt,
    retryAfterSeconds: Math.max(1, Math.ceil((Date.parse(nextEligibleAt) - Date.now()) / 1000)),
  });
}

module.exports = { buildReplaySyncRouter, registerAdminReplaySync, sendSyncError, blockRepeatScan };
