"use strict";

/**
 * /v1/admin/* — operational admin routes.
 *
 * Every endpoint here is gated by ``isAdmin(req)`` (Clerk user ID
 * matched against ``SC2TOOLS_ADMIN_USER_IDS``). Non-admins get a 403
 * with no body — the SPA hides the Admin link entirely for those
 * users via ``/v1/me.isAdmin``, so a 403 here only fires on direct
 * URL access.
 *
 * Endpoints
 * ---------
 *
 *   GET  /admin/storage-stats       per-collection size + total
 *   GET  /admin/infrastructure      provider costs + capacity advisories
 *   GET  /admin/backups             Atlas snapshot health + in-app snapshot
 *                                    counts (Health page backups card)
 *   GET  /admin/users               paginated user list w/ activity
 *   GET  /admin/users/:userId       per-user detail snapshot
 *   POST /admin/users/:userId/rebuild-opponents
 *                                    drop + re-derive opponents from games
 *   POST /admin/users/:userId/wipe-games
 *                                    GDPR wipe (delegates to GdprService)
 *   POST /admin/me/rebuild-opponents
 *                                    convenience for the calling admin's
 *                                    own opponents row — drives the
 *                                    "Fix my counters" button on /admin
 *   GET  /admin/health              Mongo ping, uptime, runtime info
 *   POST /admin/events/mark-read    all unread events read, or one {type}
 *   POST /admin/events/:eventId/read | /unread
 *                                    one event's read state (idempotent)
 *   /admin/classifier/*             check-in correction aggregates
 *                                    (routes/adminClassifier.js)
 *   /admin/guides/*                 SC2 Tools Guides: coach's notes, stats
 *                                    runs, samples backfill, channel videos
 *                                    (routes/adminGuides.js)
 */

const express = require("express");
const { buildAdminUsersRouter } = require("./adminUsers");
const { registerAdminReplaySync } = require("./replaySync");
const { readPersonalChartCache } = require("../util/adminCacheHealth");
const { buildAdminOpsRouter, requireKnownUser } = require("./adminOps");
const { analyticsRange } = require("../services/analytics");
const { buildAdminGlobalTrendsRouter } = require("./adminGlobalTrends");
const { buildAdminGuidesRouter } = require("./adminGuides");
const { buildAdminBuildStudioRouter } = require("./adminBuildStudio");
const { buildAdminClassifierRouter } = require("./adminClassifier");
const { EVENT_ID_RE } = require("../services/adminEvents");
const { parseExactText, parseResultFilter } = require("../util/gameResultClass");
const {
  ADMIN_STATUS_MAX_AGE_MS,
  browserUploadStatusOf,
} = require("../services/replayFilesCors");

/**
 * @param {{
 *   buildStudio?: Parameters<typeof buildAdminBuildStudioRouter>[0],
 *   classifierQuality?: import("../services/classifierQuality").ClassifierQualityService,
 *   jobLedger?: import("../util/jobLedger").JobLedger,
 *   adminAudit?: import("../services/adminAudit").AdminAuditService,
 *   pairings?: import("../services/devicePairings").DevicePairingsService,
 *   agentVersion?: Pick<import("../services/agentVersion").AgentVersionService, "latest">,
 *   userCache?: import("../middleware/userCache").UserCache,
 *   outboundBandwidth?: Pick<import("../services/outboundBandwidth").OutboundBandwidth, "snapshot">,
 *   replayArchiveEnabled?: boolean,
 *   replaySync?: import("../services/replaySyncPlanner").ReplaySyncPlanner,
 *   protectedAdminIds?: string[],
 *   protectedAdminEmails?: string[],
 *   onAdminRevoked?: (id:string)=>void,
 *   admin: import('../services/admin').AdminService,
 *   adminGlobal: import('../services/adminGlobal').AdminGlobalService,
 *   adminGlobalTrends: import('../services/adminGlobalTrends').AdminGlobalTrendsService,
 *   supportMessages?: import('../services/supportMessages').SupportMessagesService,
 *   announcements?: import('../services/announcements').AnnouncementsService,
 *   humdingers?: import('../services/humdingers').HumdingersService,
 *   adminEvents: import('../services/adminEvents').AdminEventsService,
 *   backupStatus?: import('../services/backupStatus').BackupStatusService,
 *   analytics: import('../services/analytics').AnalyticsService,
 *   gdpr: import('../services/gdpr').GdprService,
 *   games: import('../services/games').GamesService,
 *   opponents: import('../services/types').OpponentsService,
 *   perGame: import('../services/types').PerGameComputeService,
 *   users: import('../services/users').UsersService,
 *   auth: import('express').RequestHandler,
 *   isAdmin: (req: any) => boolean,
 *   onAdminGranted?: (clerkUserId: string) => void,
 *   gameDetailsStoreKind?: string,
 *   replayFilesStoreKind?: string,
 *   browserUploadCors?: import('../services/replayFilesCors').BrowserUploadCorsStatus|null,
 *   guideNotes?: import('../services/guideNotes').GuideNotesService,
 *   guides?: import('../services/guides').GuidesService,
 *   guideStats?: import('../services/guideStats').GuideStatsService,
 *   guideStatsJob?: import('./adminGuides').AdminGuidesDeps["guideStatsJob"],
 *   revalidateGuides?: import('./adminGuides').AdminGuidesDeps["revalidate"],
 *   guideSamplesBackfill?: import('../jobs/guideSamplesBackfillJob').GuideSamplesBackfillJob,
 *   guideVideos?: import('../services/guideVideos').GuideVideosService,
 * }} deps
 */
function buildAdminRouter(deps) {
  const router = express.Router();
  // Scope the auth + admin gate to ``/admin/*`` only. ``router.use(...)``
  // without a path argument runs for every request that reaches this
  // router — including non-admin ``/v1/*`` requests that just happen
  // to pass through this router on the way to a downstream handler
  // — which would 403 unrelated traffic.
  router.use("/admin", deps.auth);
  router.use("/admin", (req, res, next) => {
    if (!deps.isAdmin(req)) {
      res.status(403).json({ error: { code: "admin_only" } });
      return;
    }
    next();
  });

  if (deps.jobLedger && deps.adminAudit) router.use("/admin", buildAdminOpsRouter(deps));
  if (deps.replaySync) registerAdminReplaySync(router, deps.replaySync);
  if (deps.buildStudio) router.use("/admin/build-studio", buildAdminBuildStudioRouter(deps.buildStudio));
  if (deps.classifierQuality) router.use("/admin/classifier", buildAdminClassifierRouter({ classifierQuality: deps.classifierQuality }));

  router.use("/admin/global-trends", buildAdminGlobalTrendsRouter(deps.adminGlobalTrends));
  // SC2 Tools Guides admin (notes, runs, backfill, videos). Mounted
  // whether or not GUIDES_ENABLED is on, so an admin can prepare notes
  // and data before the public pages launch.
  if (deps.guideNotes && deps.guides && deps.guideStats && deps.guideStatsJob && deps.guideVideos) {
    router.use("/admin/guides", buildAdminGuidesRouter({
      guideNotes: deps.guideNotes,
      guides: deps.guides,
      guideStats: deps.guideStats,
      guideStatsJob: deps.guideStatsJob,
      revalidate: deps.revalidateGuides,
      guideSamplesBackfill: deps.guideSamplesBackfill || null,
      guideVideos: deps.guideVideos,
    }));
  }

  router.get("/admin/storage-stats", async (_req, res, next) => {
    try {
      res.json(await deps.admin.storageStats());
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/infrastructure", async (_req, res, next) => {
    try {
      // Capacity is operator-only and changes independently of the web build;
      // never let a browser or shared CDN cache the response.
      res.set("Cache-Control", "private, no-store").json(
        await deps.admin.infrastructureSnapshot(),
      );
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/backups", async (_req, res, next) => {
    try {
      if (!deps.backupStatus) {
        res.status(503).json({ error: { code: "backup_status_unavailable" } });
        return;
      }
      // Same rule as /admin/infrastructure: operator-only, never cached by
      // a browser or a shared CDN.
      res.set("Cache-Control", "private, no-store").json(
        await deps.backupStatus.adminSnapshot(),
      );
    } catch (err) {
      next(err);
    }
  });

  // Global tracking — platform-wide aggregates across every user.
  router.get("/admin/global/summary", async (_req, res, next) => {
    try {
      res.json(await deps.adminGlobal.summary());
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/global/players", async (req, res, next) => {
    try {
      res.json(
        await deps.adminGlobal.listPlayers({
          limit: parseLimit(req.query.limit),
          page: parsePage(req.query.page),
          search: typeof req.query.search === "string" ? req.query.search : undefined,
          race: typeof req.query.race === "string" ? req.query.race : undefined,
          minGames: parseNonNegInt(req.query.minGames),
          sort: typeof req.query.sort === "string" ? req.query.sort : undefined,
          order: typeof req.query.order === "string" ? req.query.order : undefined,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/global/breakdowns", async (_req, res, next) => {
    try {
      res.json(await deps.adminGlobal.breakdowns());
    } catch (err) {
      next(err);
    }
  });

  // Every game any user played vs one global player, newest first.
  // Registered before the bare ``:pulseId`` profile route for clarity;
  // the two never collide (this path carries an extra ``/games``
  // segment), and ``:pulseId`` matches a single segment so a toon
  // handle (``region-S2-realm-id``, no slashes) maps cleanly.
  router.get("/admin/global/players/:pulseId/games", async (req, res, next) => {
    try {
      res.json(
        await deps.adminGlobal.listPlayerGames(String(req.params.pulseId), {
          limit: parseLimit(req.query.limit),
          before: parseDate(req.query.before),
          ...parseGameFilters(req.query),
          userId: parseExactText(req.query.userId, "invalid_user_filter", 64),
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  // Operator-facing profile for one global player — merged stats,
  // per-user breakdown, and the strategies/maps seen against them.
  router.get("/admin/global/players/:pulseId", async (req, res, next) => {
    try {
      const profile = await deps.adminGlobal.playerProfile(
        String(req.params.pulseId),
      );
      if (!profile) {
        res.status(404).json({ error: { code: "player_not_found" } });
        return;
      }
      res.json(profile);
    } catch (err) {
      next(err);
    }
  });

  router.use(buildAdminUsersRouter(deps));

  router.get("/admin/users/:userId", async (req, res, next) => {
    try {
      const detail = await deps.admin.userDetail(String(req.params.userId));
      res.json(detail);
    } catch (err) {
      next(err);
    }
  });

  // Promote another user to admin. The whole router is already gated on
  // ``isAdmin``, so only an existing admin can reach this — that's the
  // "only an admin can add other admins" rule. On success we push the
  // grantee's Clerk id straight into the live allowlist so their next
  // request is admin-authorized without a restart.
  router.post("/admin/users/:userId/grant-admin", async (req, res, next) => {
    try {
      const grantedBy = req.auth && req.auth.clerkUserId;
      const granted = await deps.users.grantAdmin(
        String(req.params.userId),
        typeof grantedBy === "string" ? grantedBy : "",
      );
      if (!granted) {
        res.status(404).json({ error: { code: "user_not_grantable" } });
        return;
      }
      if (typeof deps.onAdminGranted === "function") {
        deps.onAdminGranted(granted.clerkUserId);
      }
      res.json({ ok: true, userId: granted.userId });
    } catch (err) {
      next(err);
    }
  });

  // Full opponent history for one user — the "see all opponents"
  // browser. ``:userId`` matches a single path segment, so this more
  // specific route never collides with ``/admin/users/:userId`` above.
  router.get("/admin/users/:userId/opponents", async (req, res, next) => {
    try {
      const limit = parseLimit(req.query.limit);
      const page = parsePage(req.query.page);
      const search =
        typeof req.query.search === "string" ? req.query.search : undefined;
      const race =
        typeof req.query.race === "string" ? req.query.race : undefined;
      const minGames = parseNonNegInt(req.query.minGames);
      const sort =
        typeof req.query.sort === "string" ? req.query.sort : undefined;
      const order =
        typeof req.query.order === "string" ? req.query.order : undefined;
      res.json(
        await deps.admin.listOpponents(String(req.params.userId), {
          limit,
          page,
          search,
          race,
          minGames,
          sort,
          order,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  // Games one user played vs a single opponent — drill-down from the
  // opponents browser. Cursor-paginated by date (``before``).
  router.get(
    "/admin/users/:userId/opponents/:pulseId/games",
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit);
        const before = parseDate(req.query.before);
        const result = await deps.admin.listGamesVsOpponent(
          String(req.params.userId),
          String(req.params.pulseId),
          { limit, before, ...parseGameFilters(req.query) },
        );
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Identity / MMR diagnostics for a single opponent — "why is the
  // Pulse ID or MMR missing?". Read-only; inferred from stored fields,
  // no SC2Pulse traffic.
  router.get(
    "/admin/users/:userId/opponents/:pulseId/diagnostics",
    async (req, res, next) => {
      try {
        const result = await deps.opponents.diagnoseIdentity(
          String(req.params.userId),
          String(req.params.pulseId),
        );
        if (!result) {
          res.status(404).json({ error: { code: "opponent_not_found" } });
          return;
        }
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Force a fresh SC2Pulse resolve + MMR refetch for one opponent,
  // bypassing the throttle windows. Powers the debug panel's "Retry".
  router.post(
    "/admin/users/:userId/opponents/:pulseId/retry-pulse",
    async (req, res, next) => {
      try {
        const result = await deps.opponents.retryPulseResolution(
          String(req.params.userId),
          String(req.params.pulseId),
        );
        if (!result) {
          res.status(404).json({ error: { code: "opponent_not_found" } });
          return;
        }
        res.locals.auditResult = result;
        res.status(202).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Use the owner's replay events with the same detected labels as the
  // global admin reports, even when the owner corrected either build.
  router.get(
    "/admin/users/:userId/games/:gameId/build-order",
    async (req, res, next) => {
      try {
        const out = await deps.perGame.buildOrder(
          String(req.params.userId),
          String(req.params.gameId),
          { admin: true },
        );
        if (!out) {
          res.status(404).json({ error: { code: "game_not_found" } });
          return;
        }
        res.json(out);
      } catch (err) {
        next(err);
      }
    },
  );

  // APM/SPM curve for an arbitrary user's game. Mirrors the
  // not-computed handling of the user-facing /apm-curve route.
  router.get(
    "/admin/users/:userId/games/:gameId/apm-curve",
    async (req, res, next) => {
      try {
        const out = /** @type {any} */ (
          await deps.perGame.apmCurve(
            String(req.params.userId),
            String(req.params.gameId),
          )
        );
        if (!out) {
          res.status(404).json({ error: { code: "game_not_found" } });
          return;
        }
        if (out.ok === false && out.code === "not_computed") {
          res.status(404).json({ error: { code: "apm_not_computed" } });
          return;
        }
        res.json(out);
      } catch (err) {
        next(err);
      }
    },
  );

  // Macro breakdown (leaks, economy/army samples, unit timeline) for an
  // arbitrary user's game. Mirrors the user-facing /macro-breakdown
  // route's not-computed handling.
  router.get(
    "/admin/users/:userId/games/:gameId/macro-breakdown",
    async (req, res, next) => {
      try {
        const out = /** @type {any} */ (
          await deps.perGame.macroBreakdown(
            String(req.params.userId),
            String(req.params.gameId),
          )
        );
        if (!out) {
          res.status(404).json({ error: { code: "game_not_found" } });
          return;
        }
        if (out.ok === false && out.code === "not_computed") {
          res.status(404).json({ error: { code: "macro_not_computed" } });
          return;
        }
        res.json(out);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/admin/users/:userId/rebuild-opponents",
    async (req, res, next) => {
      try {
        await requireKnownUser(deps, String(req.params.userId));
        res.locals.auditAction = "user.rebuild-opponents"; res.locals.auditTarget = String(req.params.userId);
        const result = await deps.admin.rebuildOpponentsForUser(
          String(req.params.userId),
        );
        res.locals.auditResult = result;
        res.status(202).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/admin/users/:userId/wipe-games",
    async (req, res, next) => {
      try {
        await requireKnownUser(deps, String(req.params.userId));
        res.locals.auditAction = "user.wipe-games"; res.locals.auditTarget = String(req.params.userId);
        // GDPR.wipeGames is the single source of truth for cascading
        // a user's data delete (games + game_details + opponents
        // re-derive + macroJobs). The admin route just delegates.
        const expectedGames = req.body?.expectedGames;
        if (expectedGames !== undefined && (!Number.isSafeInteger(expectedGames) || expectedGames < 0)) {
          res.status(400).json({ error: { code: "bad_request" } }); return;
        }
        const result = await deps.gdpr.wipeGames(String(req.params.userId), expectedGames === undefined ? {} : { expectedGames });
        res.locals.auditResult = result;
        res.status(202).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * "Rebuild MY opponents" — the most common single-button action
   * for the admin themselves after a buggy re-sync. We pull the
   * caller's userId off ``req.auth`` (set by the auth middleware)
   * so the SPA doesn't have to round-trip /v1/me first.
   */
  router.post("/admin/me/rebuild-opponents", async (req, res, next) => {
    try {
      const userId = req.auth && req.auth.userId;
      if (!userId) {
        res.status(401).json({ error: { code: "auth_required" } });
        return;
      }
      const result = await deps.admin.rebuildOpponentsForUser(userId);
      res.status(202).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/health", async (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const health = await deps.admin.health({
        gameDetailsStoreKind: deps.gameDetailsStoreKind,
        replayFilesStoreKind: deps.replayFilesStoreKind,
        replayFilesBrowserUpload: browserUploadStatusOf(
          deps.browserUploadCors,
          { maxAgeMs: ADMIN_STATUS_MAX_AGE_MS },
        ),
      });
      res.json({
        ...health,
        personalChartCache: readPersonalChartCache(deps.userCache),
        outboundBandwidth: deps.outboundBandwidth?.snapshot(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/admin/messages/:eventId", async (req, res, next) => {
    try {
      if (!deps.supportMessages) throw Object.assign(new Error("unavailable"), { status: 503 });
      res.json(await deps.supportMessages.update(req.params.eventId, req.body));
    } catch (err) { next(err); }
  });

  router.get("/admin/announcements", async (_req, res, next) => {
    try { res.set("Cache-Control", "private, no-store"); res.json({ banner: await deps.announcements?.current() || null }); }
    catch (error) { next(error); }
  });
  router.put("/admin/announcements", async (req, res, next) => {
    try {
      if (!deps.announcements) throw Object.assign(new Error("unavailable"), { status: 503 });
      res.json({ banner: await deps.announcements.save(req.body) });
    } catch (error) { next(error); }
  });
  router.delete("/admin/announcements", async (req, res, next) => {
    try {
      if (!deps.announcements) throw Object.assign(new Error("unavailable"), { status: 503 });
      res.json({ banner: await deps.announcements.end(req.body?.expectedRevision) });
    } catch (error) { next(error); }
  });
  router.get("/admin/events", async (req, res, next) => {
    try {
      const limit = parseLimit(req.query.limit);
      // Keep new keyset cursors opaque; the service also accepts old ISO dates.
      const before = typeof req.query.before === "string" ? req.query.before : undefined;
      const typeRaw = req.query.type;
      const type = typeof typeRaw === "string" && typeRaw.length > 0
        ? typeRaw
        : undefined;
      const userId = req.query.userId;
      if (userId !== undefined && (typeof userId !== "string" || !userId.trim() || userId.trim() !== userId || userId.length > 64 || /[\u0000-\u001f\u007f]/.test(userId))) throw Object.assign(new Error("invalid_user_filter"), { status: 400, code: "invalid_user_filter" });
      res.set("Cache-Control", "private, no-store").json(await deps.adminEvents.list({ limit, before, type, userId, unread: req.query.unread === "true" }));
    } catch (err) {
      next(err);
    }
  });

  // Google Analytics 4 — dashboard payload for the Analytics tab.
  // When GA isn't configured we return ``{ configured: false }`` with a
  // 200 so the UI renders a setup hint rather than treating it as an
  // error. ``days`` selects the trailing window (default 28, clamped
  // service-side to 1..365).
  router.get("/admin/analytics/summary", async (req, res, next) => {
    try {
      const options = { days: parseLimit(req.query.days), from: req.query.from, to: req.query.to };
      analyticsRange(options);
      if (!deps.analytics.isEnabled()) {
        res.json({ configured: false });
        return;
      }
      res.json(await deps.analytics.summary(options));
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/analytics/realtime", async (_req, res, next) => {
    try {
      if (!deps.analytics.isEnabled()) {
        res.json({ configured: false });
        return;
      }
      res.json(await deps.analytics.realtime());
    } catch (err) {
      next(err);
    }
  });

  // Humdingers daily play totals (ADR 0102) and the accounts that played,
  // with their sessions (ADR 0103) and each session's tape totals (ADR 0113).
  router.get("/admin/humdingers/stats", async (req, res, next) => {
    try {
      if (!deps.humdingers) throw Object.assign(new Error("unavailable"), { status: 503 });
      res.set("Cache-Control", "private, no-store").json(await deps.humdingers.stats(req.query.days));
    } catch (err) {
      next(err);
    }
  });

  // One visit's Humdingers run tape, for the admin replay (ADR 0113).
  router.get("/admin/humdingers/tapes/:userId/:session", async (req, res, next) => {
    try {
      if (!deps.humdingers) throw Object.assign(new Error("unavailable"), { status: 503 });
      res.set("Cache-Control", "private, no-store");
      res.json({ tape: await deps.humdingers.tape(req.params.userId, req.params.session) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/admin/events/counts", async (_req, res, next) => {
    try {
      res.json(await deps.adminEvents.counts());
    } catch (err) {
      next(err);
    }
  });

  registerAdminTriageRoutes(router, deps);
  registerEventReadRoutes(router, deps.adminEvents);

  return router;
}

/** @param {import("express").Router} router
 * @param {Pick<Parameters<typeof buildAdminRouter>[0],"admin"|"adminEvents">} deps */
function registerAdminTriageRoutes(router, deps) {
  /** @type {Record<string,(req:import("express").Request)=>Promise<unknown>>} */
  const reads = {
    "/admin/attention": () => deps.admin.attention(),
    "/admin/events/daily": (req) => deps.adminEvents.daily(req.query.days),
    "/admin/storage-summary": () => deps.admin.storageSummary(),
  };
  for (const [path, read] of Object.entries(reads)) {
    router.get(path, async (req, res, next) => {
      res.set("Cache-Control", "private, no-store");
      try { res.json(await read(req)); } catch (error) { next(error); }
    });
  }
}

/** @param {unknown} raw */
function parseLimit(raw) {
  if (raw === undefined) return undefined;
  const n = Number.parseInt(String(raw), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** @param {unknown} raw — 0-based page index; negatives/garbage → 0. */
function parsePage(raw) {
  if (raw === undefined) return undefined;
  const n = Number.parseInt(String(raw), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** @param {unknown} raw — non-negative integer filter; garbage → undefined. */
function parseNonNegInt(raw) {
  if (raw === undefined) return undefined;
  const n = Number.parseInt(String(raw), 10);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * ``result`` (win|loss|tie) and exact ``map`` filters shared by both admin
 * game lists; malformed values are a 400 rather than an unfiltered list.
 * @param {Record<string, unknown>} query
 */
function parseGameFilters(query) {
  return {
    result: parseResultFilter(query.result),
    map: parseExactText(query.map, "invalid_map_filter", 200),
  };
}

/** @param {import('express').Router} router
 * @param {import('../services/adminEvents').AdminEventsService} adminEvents */
function registerEventReadRoutes(router, adminEvents) {
  // Mark every unread event read, or only one type's with ``{type}`` (the
  // Notifications page's active filter chip). An unknown type is a 400, never
  // a silent mark-everything.
  router.post("/admin/events/mark-read", async (req, res, next) => {
    try {
      const type = parseMarkReadScope(req.body);
      res.locals.auditAction = "events.mark-read";
      if (type) res.locals.auditTarget = type;
      res.json(await adminEvents.markAllRead(type ? { type } : {}));
    } catch (err) {
      next(err);
    }
  });

  // Per-event read state. Both directions are idempotent; an id that does
  // not exist is a 404 so a stale row never looks updated.
  for (const [suffix, read] of /** @type {const} */ ([["read", true], ["unread", false]])) {
    router.post(`/admin/events/:eventId/${suffix}`, async (req, res, next) => {
      try {
        const eventId = String(req.params.eventId);
        res.locals.auditAction = `event.${suffix}`;
        if (!EVENT_ID_RE.test(eventId)) {
          res.status(400).json({ error: { code: "invalid_event_id" } });
          return;
        }
        res.locals.auditTarget = eventId;
        const event = await adminEvents.setRead(eventId, read);
        if (!event) {
          res.status(404).json({ error: { code: "event_not_found" } });
          return;
        }
        res.set("Cache-Control", "private, no-store").json({ event });
      } catch (err) {
        next(err);
      }
    });
  }
}

/** An absent or empty object means all activity. @param {any} body */
function parseMarkReadScope(body) {
  if (body === undefined) return undefined;
  const valid = body && typeof body === "object" && !Array.isArray(body)
    && Object.keys(body).every((key) => key === "type")
    && (body.type === undefined || (typeof body.type === "string" && body.type.length > 0));
  if (!valid) throw Object.assign(new Error("invalid_event_type"), { status: 400, code: "invalid_event_type" });
  return /** @type {string|undefined} */ (body.type);
}

/** @param {unknown} raw */
function parseDate(raw) {
  if (!raw || typeof raw !== "string") return undefined;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

module.exports = { buildAdminRouter };
