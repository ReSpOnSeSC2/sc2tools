"use strict";

const { registerAccountRecordRoutes } = require("./opponentAccountRecords");
const { registerLiveRematchRoutes } = require("./opponentLiveRematch");

const BARCODE_PATHS = ["/opponents/account-labels", "/opponents/:pulseId/account-record", "/opponents/live-rematch"];

/**
 * Marks an answer private. Mounted on ``BARCODE_PATHS`` in front of ``auth``
 * it also covers the request that ``auth`` refuses.
 *
 * Example: ``express.Router().use(BARCODE_PATHS, privateAnswer).use(deps.auth)``.
 *
 * @type {import('express').RequestHandler}
 */
const privateAnswer = (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
};

/**
 * The private routes about the caller's barcode opponents, so the opponents
 * router mounts them with one call:
 *
 *   GET /opponents/account-labels            routes/opponentAccountRecords.js
 *   GET /opponents/:pulseId/account-record   routes/opponentAccountRecords.js
 *   GET /opponents/live-rematch              routes/opponentLiveRematch.js
 *
 * Call it before ``/opponents/:pulseId`` is registered, so the literal paths
 * win the match.
 *
 * Example: ``registerBarcodeRoutes(express.Router().use(deps.auth), deps)``.
 *
 * @param {import('express').Router} router a router that already runs ``auth``
 * @param {Parameters<typeof registerAccountRecordRoutes>[1] & Parameters<typeof registerLiveRematchRoutes>[1]} deps
 */
function registerBarcodeRoutes(router, deps) {
  registerAccountRecordRoutes(router, deps);
  registerLiveRematchRoutes(router, deps);
}

module.exports = { registerBarcodeRoutes, privateAnswer, BARCODE_PATHS };
