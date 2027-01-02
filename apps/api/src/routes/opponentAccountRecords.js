"use strict";

const rateLimit = require("express-rate-limit").rateLimit;
const { BoundedRateLimitStore } = require("../middleware/boundedRateLimitStore");

/**
 * Account records for the caller's own barcode opponents
 * (services/opponentAccountRecord.js):
 *
 *   GET /opponents/account-labels            one name per barcode row, for lists
 *   GET /opponents/:pulseId/account-record   every fact on record, for the dossier
 *
 * Both answer signed-in browser sessions only: nothing on a paired desktop
 * or an overlay reads them, so a device token gets 403. Every answer,
 * errors included, is ``private, no-store``. Register this before
 * ``/opponents/:pulseId`` so the literal ``account-labels`` wins the match.
 *
 * @param {import('express').Router} router a router that already runs ``auth``
 * @param {{accountRecords?: Pick<import('../services/opponentAccountRecord').OpponentAccountRecordService, 'recordFor'|'labelsFor'>}} deps
 */
function registerAccountRecordRoutes(router, deps) {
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
    if (!deps.accountRecords) {
      res.status(503).json({ error: { code: "feature_unavailable" } });
      return;
    }
    next();
  };

  router.get("/opponents/account-labels", browserOnly, limit, async (req, res, next) => {
    try {
      res.json(await deps.accountRecords?.labelsFor(String(req.auth?.userId)));
    } catch (err) {
      next(err);
    }
  });

  router.get("/opponents/:pulseId/account-record", browserOnly, limit, async (req, res, next) => {
    try {
      const record = await deps.accountRecords?.recordFor(String(req.auth?.userId), String(req.params.pulseId));
      if (!record) {
        res.status(404).json({ error: { code: "not_found" } });
        return;
      }
      res.json(record);
    } catch (err) {
      next(err);
    }
  });
}

module.exports = { registerAccountRecordRoutes };
