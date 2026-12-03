"use strict";

/**
 * Between-game ad breaks' HTTP surface, mounted on the Twitch automation
 * router so it shares that router's rate limiter and no-store headers.
 *
 *   GET /me/twitch-ad-breaks    Settings: gates, permission, options, last receipt (Clerk only)
 *   PUT /me/twitch-ad-breaks    Settings: { enabled, lengthSec, minGapMin, delaySec }
 *
 * There is no route that starts a break: only a game the server just ingested does.
 */

/** @typedef {import('express').RequestHandler} Handler */

/**
 * @param {import('express').Router} router
 * @param {{ ads: import('../services/twitchAdBreaks').TwitchAdBreaksService, auth: Handler,
 *   limiter: (lane: string, max: number, windowMs: number) => Handler }} deps
 */
function mountAdBreakRoutes(router, { ads, auth, limiter }) {
  /** @type {Handler} */
  const clerkOnly = (req, res, next) => {
    if (req.auth?.source !== "clerk") { res.status(403).json({ error: { code: "clerk_required" } }); return; }
    next();
  };
  router.get("/me/twitch-ad-breaks", auth, clerkOnly, limiter("ad-settings", 12, 60_000), async (req, res, next) => {
    try { res.json(await ads.settingsView(String(req.auth?.userId))); } catch (error) { next(error); }
  });
  router.put("/me/twitch-ad-breaks", auth, clerkOnly, limiter("ad-settings-save", 8, 60_000), async (req, res, next) => {
    try { res.json(await ads.saveSettings(String(req.auth?.userId), req.body)); } catch (error) { next(error); }
  });
}

module.exports = { mountAdBreakRoutes };
