"use strict";

const express = require("express");
const rateLimitModule = require("express-rate-limit");
const { BoundedRateLimitStore } = require("../middleware/boundedRateLimitStore");
const rateLimit = /** @type {any} */ (rateLimitModule).default || rateLimitModule;

/**
 * Owner-only reports (docs/notifications.md).
 *
 *   GET /reports/weekly?week=YYYY-Www&tz=Zone   — one local ISO week next to the week before
 *   GET /reports/streams?before=&limit=         — the newest stream reports first
 *   GET /reports/streams/:id                    — one stream report
 *   PATCH /reports/streams/:id/sharing          — publish or revoke a report
 *   PUT /reports/streams/:id/vod                — attach or remove a recording
 *   GET /public/players/:slug/streams/:id       — published aggregate report
 *
 * @param {{
 *   weekly: import('../services/weeklyReport').WeeklyReportService,
 *   streams: import('../services/streamReports').StreamReportsService,
 *   clips?: import('../services/twitchGameClips').TwitchGameClips|null,
 *   discord?: import('../services/discordWebhooks').DiscordWebhooksService,
 *   auth: import('express').RequestHandler,
 * }} deps
 */
function buildReportsRouter(deps) {
  const router = express.Router();
  router.get("/reports/weekly", deps.auth, async (req, res, next) => {
    try {
      res.set("Cache-Control", "private, no-store");
      res.json(await deps.weekly.report(owner(req), { week: req.query.week, tz: req.query.tz }));
    } catch (err) { next(err); }
  });
  router.get("/reports/streams", deps.auth, async (req, res, next) => {
    try {
      res.set("Cache-Control", "private, no-store");
      res.json(await deps.streams.list(owner(req), { before: req.query.before, limit: req.query.limit }));
    } catch (err) { next(err); }
  });
  router.get("/reports/streams/:id", deps.auth, async (req, res, next) => {
    try {
      res.set("Cache-Control", "private, no-store");
      const userId = owner(req);
      const report = await deps.streams.get(userId, req.params.id);
      if (!report) { res.status(404).json({ error: { code: "stream_report_not_found", message: "That stream report doesn't exist or was replaced by newer ones." } }); return; }
      const twitchClips = deps.clips ? await streamClips(deps.clips, userId, report).catch(() => []) : [];
      res.json(twitchClips.length ? { ...report, twitchClips } : report);
    } catch (err) { next(err); }
  });
  if (deps.clips && deps.discord) mountClipPosting(router, deps.clips, deps.discord, deps.streams, deps.auth);
  router.put("/reports/streams/:id/vod", deps.auth, async (req, res, next) => {
    try {
      res.set("Cache-Control", "private, no-store");
      if (req.auth?.source !== "clerk") throw Object.assign(new Error("Sign in on the website to edit the recording."), { status: 403, code: "browser_session_required" });
      res.json(await deps.streams.setVod(owner(req), req.params.id, req.body?.url));
    } catch (error) { next(error); }
  });
  mountStreamPublication(router, deps);
  return router;
}

/** @typedef {import('../services/twitchGameClips').TwitchGameClips} Clips */
/** @param {Clips} clips @param {string} userId @param {{startAt:string,endAt:string}} report */
function streamClips(clips, userId, report) {
  return clips.confirmedForSession(userId, Date.parse(report.startAt), Date.parse(report.endAt));
}

/** @param {import('express').Router} router @param {Clips} clips
 * @param {import('../services/discordWebhooks').DiscordWebhooksService} discord
 * @param {import('../services/streamReports').StreamReportsService} streams @param {import('express').RequestHandler} auth */
function mountClipPosting(router, clips, discord, streams, auth) {
  router.post("/reports/streams/:id/clips/discord", auth, async (req, res, next) => {
    try {
      res.set("Cache-Control", "private, no-store");
      if (req.auth?.source !== "clerk") throw Object.assign(new Error("Sign in on the website to post a clip."), { status: 403, code: "browser_session_required" });
      const userId = owner(req);
      const { clipId, hookId } = req.body ?? {};
      if (!boundedId(clipId) || !boundedId(hookId)) throw Object.assign(new Error("Choose a clip and a Discord channel."), { status: 400, code: "discord_clip_invalid" });
      const report = await streams.get(userId, req.params.id);
      if (!report || !(await streamClips(clips, userId, report)).some(clip => clip.id === clipId)) {
        throw Object.assign(new Error("This clip is unavailable in the stream report."), { status: 404, code: "stream_clip_not_found" });
      }
      res.json(await discord.queueTwitchClip(userId, hookId, clipId));
    } catch (err) { next(err); }
  });
}

/** @param {unknown} value @returns {value is string} */
const boundedId = value => typeof value === "string" && /^[a-z0-9_-]{1,128}$/i.test(value);

/** @param {import('express').Router} router @param {Parameters<typeof buildReportsRouter>[0]} deps */
function mountStreamPublication(router, deps) {
  router.patch("/reports/streams/:id/sharing", deps.auth, async (req, res, next) => {
    try {
      res.set("Cache-Control", "private, no-store");
      if (req.auth?.source !== "clerk") throw Object.assign(new Error("Sign in on the website to share a report."), { status: 403, code: "browser_session_required" });
      res.json(await deps.streams.publication.update(owner(req), req.params.id, req.body?.enabled));
    } catch (error) { next(error); }
  });
  const limit = rateLimit({
    windowMs: 60_000, max: 60, standardHeaders: true, legacyHeaders: false,
    store: new BoundedRateLimitStore({ maxEntries: 4096 }),
    keyGenerator: (/** @type {import('express').Request} */ req) => `${req.ip}:${String(req.params.slug).slice(0, 64)}`,
    message: { error: { code: "rate_limited", message: "Too many requests. Try again in a minute." } },
  });
  router.get("/public/players/:slug/streams/:id", limit, async (req, res, next) => {
    try {
      res.set({ "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" });
      const report = await deps.streams.publication.read(req.params.slug, req.params.id);
      if (!report) { res.status(404).json({ error: { code: "stream_report_not_found", message: "This stream report is unavailable." } }); return; }
      res.json(report);
    } catch (error) { next(error); }
  });
}

/** @param {import('express').Request} req */
function owner(req) {
  if (!req.auth || !req.auth.userId) throw Object.assign(new Error("auth_required"), { status: 401, code: "auth_required" });
  return req.auth.userId;
}

module.exports = { buildReportsRouter };
