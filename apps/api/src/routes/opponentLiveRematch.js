"use strict";

const rateLimit = require("express-rate-limit").rateLimit;
const { BoundedRateLimitStore } = require("../middleware/boundedRateLimitStore");
const { OpponentLiveRematch, ACTIVE_PHASES } = require("../services/opponentLiveRematch");

/** @typedef {Pick<import('../services/liveGameBroker').LiveGameBroker, 'latest'|'isTrustedDeviceGame'>} Broker */

const NOT_FOUND = Object.freeze({ error: Object.freeze({ code: "not_found" }) });

/**
 * The private "Possible rematch" hint for the caller's live game
 * (services/opponentLiveRematch.js):
 *
 *   GET /opponents/live-rematch   {status: "none"|"pending"|"unknown"|"possible", gameKey, …}
 *
 * It answers signed-in browser sessions only, and only about a game the
 * caller's own paired desktop last reported as being played: no live game, a
 * finished one, or one that did not come from that desktop, is 404. A desktop
 * that falls silent leaves its last report standing for at most 30 minutes,
 * the broker's limit. Nothing on a paired desktop or an overlay reads this,
 * so a device token gets 403. Every answer, errors included, is ``private,
 * no-store``. Register this before ``/opponents/:pulseId`` so the literal
 * ``live-rematch`` wins the match.
 *
 * The hint leaves the server here and nowhere else: this module only reads
 * the broker and never writes to the live envelope, an overlay, the chat bot
 * or a stream title.
 *
 * Example: ``registerLiveRematchRoutes(router, { liveGameBroker, accountRecords })``.
 *
 * @param {import('express').Router} router a router that already runs ``auth``
 * @param {{
 *   liveGameBroker?: Broker,
 *   liveRematch?: Pick<OpponentLiveRematch, 'check'>,
 *   accountRecords?: unknown,
 *   opponents?: unknown,
 * }} deps without ``liveRematch`` the service is built on the database the
 *   account-record service or the opponents service already holds, so the
 *   app needs no extra wiring
 */
function registerLiveRematchRoutes(router, deps) {
  const service = deps.liveRematch || serviceOn(deps.accountRecords) || serviceOn(deps.opponents);
  const limit = rateLimit({
    windowMs: 60_000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false,
    store: new BoundedRateLimitStore({ maxEntries: 4096 }),
    keyGenerator: req => req.auth?.userId || "anonymous",
    handler: (_req, res) => { res.status(429).json({ error: { code: "rate_limited" } }); },
  });
  /** @type {import('express').RequestHandler} */
  const browserOnly = (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    if (!req.auth) return next(new Error("auth_required"));
    if (req.auth.source !== "clerk") {
      res.status(403).json({ error: { code: "clerk_session_required" } });
      return;
    }
    if (!service) {
      res.status(503).json({ error: { code: "feature_unavailable" } });
      return;
    }
    next();
  };

  router.get("/opponents/live-rematch", browserOnly, limit, async (req, res, next) => {
    try {
      const userId = String(req.auth?.userId);
      const live = gameInPlay(deps.liveGameBroker, userId);
      const answer = live && await service?.check(userId, live.envelope);
      // The game can end or change while the answer is read.
      if (!answer || gameInPlay(deps.liveGameBroker, userId)?.key !== live.key) {
        res.status(404).json(NOT_FOUND);
        return;
      }
      res.json(answer);
    } catch (err) {
      next(err);
    }
  });
}

/**
 * The game the caller's own paired desktop last reported as being played.
 * @param {Broker|undefined} broker
 * @param {string} userId
 * @returns {{key: string, envelope: Record<string, any>}|null}
 */
function gameInPlay(broker, userId) {
  const envelope = /** @type {Record<string, any>|null|undefined} */ (broker?.latest(userId));
  const key = envelope?.gameKey;
  if (!broker || !envelope || typeof key !== "string" || !key || !ACTIVE_PHASES.has(envelope.phase)
    || !broker.isTrustedDeviceGame(userId, key)) return null;
  return { key, envelope };
}

/**
 * The service on the database another service was built with, or ``null``
 * when that holder has no database with the collections it reads.
 * @param {unknown} holder
 * @returns {OpponentLiveRematch|null}
 */
function serviceOn(holder) {
  const db = holder && typeof holder === "object" ? /** @type {{db?: any}} */ (holder).db : null;
  return db && db.games && db.opponents && db.communityReports && db.pulseCharacterLinks
    ? new OpponentLiveRematch(db) : null;
}

module.exports = { registerLiveRematchRoutes };
