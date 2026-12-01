"use strict";

const express = require("express");
const { ObjectId } = require("mongodb");
const { rateLimit } = require("express-rate-limit");
const { isPublicReplayReference } = require("../util/publicReplayReference");

const WATCH_QUEUE_LIMIT = 20;
const WATCH_QUEUE_TTL_MS = 7 * 86400000;
const DEVICE_ID = /^[a-f0-9]{24}$/;
const PUBLIC_HANDLE = /^[a-z0-9-]{1,64}$/;
const ACK_CODES = new Set(["opened", "saved", "version_missing", "install_unknown", "open_failed",
  "not_found", "invalid_original", "download_failed", "folder_unavailable", "owner_changed", "busy"]);

/** @typedef {{deviceTokens: Pick<import('mongodb').Collection, 'findOne'|'updateOne'>}} QueueStore */
/** @typedef {{kind?: string, userId?: string} & (
 *   {replayWatchVersion: number, deviceId: string} | {replayWatchVersion?: 0, deviceId?: string}
 * )} ReplayWatchSocketData */
/** @typedef {{id: string, gameId: string, handle: string|null}} ReplayRequest */
/** @typedef {{code: string, build?: number}} ReplayAck */
/** @typedef {{
 *   data: ReplayWatchSocketData,
 *   timeout(milliseconds: number): {emitWithAck(event: 'replay-watch:open', replay: ReplayRequest): Promise<ReplayAck>},
 * }} ReplayWatchSocket */
/** @typedef {{in(room: Parameters<import('socket.io').Server['in']>[0]): {fetchSockets(): Promise<ReplayWatchSocket[]>}}} ReplayWatchServer */

/** @param {number} status @param {string} code */
function fail(status, code) {
  return Object.assign(new Error(code), { status, code });
}

/** @param {unknown} body */
function target(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw fail(400, "invalid_replay_watch");
  const { gameId, handle, deviceId, action } = /** @type {Record<string, unknown>} */ (body);
  if (
    typeof gameId !== "string" || gameId.length > 200 || !gameId || gameId.trim() !== gameId
    || /[\u0000-\u001f\u007f]/.test(gameId) || typeof deviceId !== "string" || !DEVICE_ID.test(deviceId)
    || (action !== "open" && action !== "save")
  ) throw fail(400, "invalid_replay_watch");
  if (handle === undefined) return { gameId, deviceId, action, handle: null };
  if (typeof handle !== "string" || !PUBLIC_HANDLE.test(handle) || !isPublicReplayReference(gameId)) {
    throw fail(400, "invalid_replay_watch");
  }
  return { gameId, deviceId, action, handle };
}

/** @param {ReplayWatchServer|undefined} io @param {string} userId */
async function onlineDevices(io, userId) {
  /** @type {Map<string, ReplayWatchSocket>} */
  const devices = new Map();
  const sockets = await io?.in(`user:${userId}`).fetchSockets() ?? [];
  for (const socket of sockets) {
    if (socket.data?.kind === "device" && String(socket.data.userId) === userId
      && socket.data.replayWatchVersion === 1 && DEVICE_ID.test(socket.data.deviceId)) {
      devices.set(socket.data.deviceId, socket);
    }
  }
  return devices;
}

/** @param {ReplayWatchSocket|undefined} socket @param {ReplayRequest} replay */
async function openReplay(socket, replay) {
  if (!socket) throw fail(409, "agent_offline");
  let reply;
  try { reply = await socket.timeout(40000).emitWithAck("replay-watch:open", replay); }
  catch { throw fail(504, "agent_ack_unknown"); }
  if (!ACK_CODES.has(reply?.code)) throw fail(502, "invalid_agent_reply");
  return { code: reply.code,
    ...((/** @type {(value: unknown) => value is number} */ (Number.isSafeInteger))(reply.build) && reply.build > 0
      ? { build: reply.build } : {}) };
}

/** @param {QueueStore} deps @param {import('mongodb').Filter<import('mongodb').Document>} scope
 * @param {ReplayRequest} replay */
async function queueReplay(deps, scope, replay) {
  const now = new Date();
  const queued = { ...replay, expiresAt: new Date(now.getTime() + WATCH_QUEUE_TTL_MS), readyAt: now };
  // The paired device's existing record participates in revocation and account erasure.
  const active = {
    $filter: { input: { $ifNull: ["$replayWatchQueue", []] }, cond: { $gt: ["$$this.expiresAt", now] } },
  };
  const update = await deps.deviceTokens.updateOne({
    ...scope, $expr: { $lt: [{ $size: active }, WATCH_QUEUE_LIMIT] },
  }, [{ $set: { replayWatchQueue: { $concatArrays: [active, { $literal: [queued] }] } } }]);
  if (!update.matchedCount) throw fail(409, "replay_watch_queue_full");
  return { code: "queued" };
}

/** @param {QueueStore & {auth: import('express').RequestHandler,
 * pairings: Pick<import('../services/devicePairings').DevicePairingsService, 'listDevices'>, io?: ReplayWatchServer}} deps */
function buildReplayWatchRouter(deps) {
  const router = express.Router();
  const limit = rateLimit({ windowMs: 60000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false,
    keyGenerator: (req) => String(req.auth?.tokenHash || req.auth?.userId) });
  router.use(deps.auth, limit, (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });

  router.get("/", async (req, res, next) => {
    try {
      const userId = owner(req);
      const [paired, online] = await Promise.all([deps.pairings.listDevices(userId), onlineDevices(deps.io, userId)]);
      res.json({ devices: paired.map(({ deviceId, label, hostname }, index) => ({
        id: deviceId, label: label || hostname || `Desktop PC ${index + 1}`, online: online.has(deviceId),
      })) });
    } catch (error) { next(error); }
  });

  router.post("/", async (req, res, next) => {
    try {
      const userId = owner(req);
      const { deviceId, action, handle, gameId } = target(req.body);
      const scope = { userId, _id: new ObjectId(deviceId), revokedAt: null };
      if (!await deps.deviceTokens.findOne(scope, { projection: { _id: 1 } })) throw fail(404, "device_unavailable");
      const replay = { id: new ObjectId().toHexString(), gameId, handle };
      if (action === "open") {
        const devices = await onlineDevices(deps.io, userId);
        res.json(await openReplay(devices.get(deviceId), replay));
        return;
      }
      res.status(202).json(await queueReplay(deps, scope, replay));
    } catch (error) { next(error); }
  });

  router.get("/next", async (req, res, next) => {
    try {
      const scope = deviceScope(req);
      const now = new Date();
      const row = await deps.deviceTokens.findOne({ ...scope, replayWatchQueue: { $elemMatch: { expiresAt: { $gt: now }, readyAt: { $lte: now } } } },
        { projection: { _id: 0, "replayWatchQueue.$": 1 } });
      const replay = row?.replayWatchQueue?.[0];
      res.json({ replay: replay ? { id: replay.id, gameId: replay.gameId, handle: replay.handle } : null });
    } catch (error) { next(error); }
  });

  router.post("/complete", async (req, res, next) => {
    try {
      const scope = deviceScope(req);
      const { id, retry } = req.body ?? {};
      if (typeof id !== "string" || !DEVICE_ID.test(id) || typeof retry !== "boolean") throw fail(400, "invalid_replay_watch");
      if (retry) {
        const readyAt = new Date(Date.now() + 15 * 60000);
        await deps.deviceTokens.updateOne({ ...scope, "replayWatchQueue.id": id }, { $set: { "replayWatchQueue.$.readyAt": readyAt } });
      } else {
        const pending = { $filter: { input: "$replayWatchQueue", cond: { $ne: ["$$this.id", id] } } };
        await deps.deviceTokens.updateOne({ ...scope, "replayWatchQueue.id": id }, [{ $set: { replayWatchQueue: pending } }]);
      }
      res.json({ ok: true });
    } catch (error) { next(error); }
  });

  return router;
}

/** @param {import('express').Request} req */
function owner(req) {
  if (req.auth?.source !== "clerk") throw fail(403, "replay_watch_owner_required");
  return String(req.auth.userId);
}

/** @param {import('express').Request} req */
function deviceScope(req) {
  if (req.auth?.source !== "device" || typeof req.auth.tokenHash !== "string") {
    throw fail(403, "replay_watch_device_required");
  }
  return { userId: req.auth.userId, tokenHash: req.auth.tokenHash, revokedAt: null };
}

module.exports = { buildReplayWatchRouter };
