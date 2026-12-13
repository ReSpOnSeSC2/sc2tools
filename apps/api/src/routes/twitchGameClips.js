"use strict";

const express = require("express");
const rateLimitModule = require("express-rate-limit");
const { sha256 } = require("../util/hash");
const { BoundedRateLimitStore } = require("../middleware/boundedRateLimitStore");

/** @param {{auth: import('express').RequestHandler, clips: import('../services/twitchGameClips').TwitchGameClips,
 * tokens: import('../services/overlayTokens').OverlayTokensService}} deps */
function buildTwitchGameClipsRouter({ auth, clips, tokens }) {
  const router = express.Router();
  const paths = ["/overlay/multichat/:token/twitch-clips", "/multichat/:token/twitch-clips"];
  const downloads = paths.map(path => path + "/:clipId/download");
  const owner = "/me/twitch-clips";
  const limited = (rateLimitModule.default || rateLimitModule)({ windowMs: 60_000, max: 30, standardHeaders: true, legacyHeaders: false,
    store: new BoundedRateLimitStore({ maxEntries: 2048 }),
    /** @param {import('express').Request} req */
    keyGenerator: req => sha256(String(req.params.token || req.auth?.userId || req.ip)) });
  /** @type {import('express').RequestHandler} */
  const privateResponse = (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    res.vary("Authorization");
    next();
  };
  /** @type {import('express').RequestHandler} */
  const clerkOnly = (req, res, next) => {
    if (req.auth?.source !== "clerk") { res.status(403).json({ error: { code: "clerk_required" } }); return; }
    res.locals.clipOwner = req.auth.userId;
    next();
  };
  /** @type {import('express').RequestHandler} */
  const tokenAuth = async (req, res, next) => {
    try {
      const match = await tokens.resolve(String(req.params.token));
      if (!match) { res.status(401).json({ error: { code: "invalid_overlay_token" } }); return; }
      res.locals.clipOwner = match.userId;
      next();
    } catch (error) { next(error); }
  };
  router.get("/game-clips", limited, async (_req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      res.json(await clips.publicList());
    } catch (error) { next(error); }
  });
  router.get(owner, privateResponse, auth, clerkOnly, limited, async (_req, res, next) => {
    try { res.json(await clips.settingsView(res.locals.clipOwner)); } catch (error) { next(error); }
  });
  router.put(owner, privateResponse, auth, clerkOnly, limited, async (req, res, next) => {
    try { res.json(await clips.saveSettings(res.locals.clipOwner, req.body)); } catch (error) { next(error); }
  });
  router.get(owner + "/recent", privateResponse, auth, clerkOnly, limited, async (_req, res, next) => {
    try { res.json(await clips.recent(res.locals.clipOwner)); } catch (error) { next(error); }
  });
  router.get(owner + "/wall", privateResponse, auth, clerkOnly, limited, async (_req, res, next) => {
    try { res.json(await clips.ownerWall(res.locals.clipOwner)); } catch (error) { next(error); }
  });
  router.post(owner + "/wall", privateResponse, auth, clerkOnly, limited, async (req, res, next) => {
    try { res.json(await clips.share(res.locals.clipOwner, req.body)); } catch (error) { next(error); }
  });
  router.delete(owner + "/wall", privateResponse, auth, clerkOnly, limited, async (req, res, next) => {
    try { res.json(await clips.unshare(res.locals.clipOwner, req.body)); } catch (error) { next(error); }
  });
  router.get(paths, privateResponse, limited, tokenAuth, async (_req, res, next) => {
    try { res.json(await clips.list(res.locals.clipOwner)); } catch (error) { next(error); }
  });
  router.get(downloads, privateResponse, limited, tokenAuth, async (req, res, next) => {
    try { res.json(await clips.downloads(res.locals.clipOwner, String(req.params.clipId))); } catch (error) { next(error); }
  });
  return router;
}

module.exports = { buildTwitchGameClipsRouter };
